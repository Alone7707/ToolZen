/**
 * AI 对话平台服务：服务端持有上游密钥，代已登录用户调用 OpenAI 兼容接口，并按天计量。
 *
 * 三条设计线：
 *  1. **密钥不出服务端**。上游地址与 API Key 只在这里读，客户端拿到的只有模型清单与额度，
 *     抓包最多看到本服务器的地址，看不到上游是谁、用什么密钥。
 *     （指**客户端那条线**；管理后台要 ai.settings 权限，那条接口回全量明文供管理员编辑——
 *      能看的人本来就能改，回掩码只会让增删改变得别扭。）
 *  2. **抓到的包用不了第二次**。登录令牌不能直接调这个接口：客户端先换一张 30 分钟的票据
 *     和一把一次性签名密钥，之后每个请求都要用它对「时间戳 + nonce + 请求体摘要」签名。
 *     服务端校验签名、要求时间戳落在 60 秒窗口内、并拒绝重复 nonce——抓到的那一份请求
 *     既出不了这个窗口，也重放不了第二次。
 *  3. **额度在服务端算**。计数落在 ai_chat_usage 表并按 (user_id, usage_date) 唯一，
 *     占位是 `count < ?` 条件的原子 UPDATE，并发的多个请求不会一起挤过限流线。
 *
 * 票据与 nonce 都放在进程内存里：单实例部署够用，重启后客户端重新换一张即可
 * （与 createRateLimiter 同一取舍，多副本部署时需要换成共享存储）。
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Express, NextFunction, Request, Response } from 'express'
import type { AdminPermission } from './admin-permissions'
import type { DbClient } from './db'
import { buildInsert, buildInClause } from './db/sql'
import { getSettingBoolean, getSettingList, getSettingNumber, getSettingString } from './settings'

/** 票据有效期：够一次连续对话，又不至于让抓到的凭证长期有效。 */
const TICKET_TTL_MS = 30 * 60 * 1000

/** 签名允许的时间偏差。 */
const SIGNATURE_WINDOW_MS = 60 * 1000

/** 单张票据最多保留的 nonce 数，超过就按时间清掉最旧的一批。 */
const MAX_NONCES_PER_TICKET = 512

/** 上游请求超时；推理模型偶尔很慢，给足 5 分钟。 */
const UPSTREAM_TIMEOUT_MS = 5 * 60 * 1000

/** 生图的上游超时。出图比出字慢一个量级，排队加推理几分钟是常态。 */
const IMAGE_TIMEOUT_MS = 3 * 60 * 1000

/** 单次请求携带的历史消息条数上限（与客户端上下文窗口同量级，防畸形请求）。 */
const MAX_MESSAGES = 200

/** 一条助手消息里最多带几个工具调用。 */
const MAX_TOOL_CALLS_PER_MESSAGE = 16

/** 单次请求最多带几个工具定义。 */
const MAX_TOOLS = 32

/** 单个工具参数 JSON 的字符上限。 */
const MAX_TOOL_ARGUMENT_CHARS = 64 * 1024

/** 单个工具描述的字符上限。 */
const MAX_TOOL_DESCRIPTION_CHARS = 4096

/** 单个工具参数 schema 的字符上限。 */
const MAX_TOOL_SCHEMA_CHARS = 32 * 1024

/** 票据表。键是票据串，值是这张票据的签名密钥与用量状态。 */
const tickets = new Map<string, AiTicket>()

/** 每用户每分钟的请求计数，固定窗口。 */
const minuteWindows = new Map<number, { count: number; resetAt: number }>()

/**
 * 一张签名票据。
 *
 * 与翻译接口共用：票据只认「哪一个账号」，不认「用来调哪个接口」，
 * 所以两个接口签发的票据是同一批（见 authenticateSignedRequest）。
 */
export type AiTicket = {
  userId: number
  /** 一次性签名密钥，只在换票时下发一次，之后服务端也只在内存里留着做校验。 */
  signKey: string
  expiresAt: number
  /** 已经用过的 nonce → 首次见到的时间，用于拒绝重放。 */
  nonces: Map<string, number>
}

/** AI 对话接口所需的主服务依赖。 */
export type AiChatRouteDependencies = {
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  getDb: () => DbClient
  getAuthenticatedUser: (authorization: string | undefined) => { id: number; username: string } | null
  requireAdminPermission: (
    request: Request,
    response: Response,
    permission: AdminPermission
  ) => { id: number; username: string } | null
}

/** 平台服务的可用状态与额度快照，下发给已登录用户。 */
export type AiChatConfigPayload = {
  enabled: boolean
  /** 不可用时的原因，直接展示给用户。 */
  reason: string
  /**
   * 后台配好的模型清单，每条都带上这个账号今天在它上面的额度。
   *
   * 额度是**按模型**算的，所以不在这里另给一个总数——客户端按用户当下选中的那个模型
   * 去清单里取它自己的剩余次数即可。
   */
  models: AiChatModelStat[]
  defaultModel: string
  /**
   * 插件 AI 调用的今日额度（与 models 里那份对话额度是两回事）。
   *
   * 插件走单独一张表单独一档额度，好让循环调用的插件吃不掉用户内置对话的次数；
   * 插件侧要显示「今天插件额度还剩几次」，就得从这条通道拿。
   */
  pluginQuota: AiPluginQuota
  ticket: string
  signKey: string
  expiresAt: number
}

/** 插件 AI 调用的今日额度快照。 */
type AiPluginQuota = {
  /** 今天的额度上限；负数表示不限量。 */
  dailyLimit: number
  /** 今天所有插件加起来已经用掉的次数。 */
  usedToday: number
  /** 还能用几次；不限量时为 0（含义由 unlimited 决定）。 */
  remaining: number
  /** 是否不限量（limit < 0）。 */
  unlimited: boolean
}

/** 后台用量表的一行。 */
/** 某个账号今天在某个模型上的用量，后台悬停看明细用。 */
export type AiChatUsageModelRow = {
  providerId: number
  providerName: string
  modelId: string
  label: string
  count: number
}

export type AiChatUsageRow = {
  userId: number
  username: string
  count: number
  lastIp: string
  updatedAt: string
  /** 逐模型的明细，按次数倒序。 */
  models: AiChatUsageModelRow[]
}

/** 当前用量日期，按服务器本地时区取自然日。 */
export function currentUsageDate(): string {
  const now = new Date()
  // 本地时区的年月日。
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 模型的用途。 */
export type AiChatModelKind = 'chat' | 'image' | 'video'

/**
 * 把存下来的 kind 收敛成合法取值。
 *
 * 认不出来的（含老数据里压根没有这个字段的）一律当对话模型——这是唯一「怎么都不至于出错」
 * 的兜底：当成生图或生视频会让用户选中它之后报一句莫名其妙的上游错。
 */
function normalizeModelKind(raw: unknown): AiChatModelKind {
  const value = String(raw ?? '').trim()
  return value === 'image' || value === 'video' ? value : 'chat'
}

/** 模型清单里的一项。 */
export type AiChatModelOption = {
  /** 发给调用方的标识。对外的清单里它是 `p{服务商ID}:{上游模型名}` 的复合形式。 */
  id: string
  /** 界面上展示的名字，没单独配就是上游模型名。 */
  label: string
  /**
   * 这个模型是拿来对话还是生图。
   *
   * 生图模型走的是另一条上游路径（/images/generations），界面上也是另一个入口，
   * 所以清单里必须分得开——不然用户选中一个生图模型发消息，只会拿到一句看不懂的上游报错。
   */
  kind: AiChatModelKind
  /**
   * 这个模型每天免费几次。三态：不填跟随全局的「每个模型每日免费次数」，-1 不限量，>=0 是具体次数。
   *
   * 成本差异大的模型靠它分开给量：贵的少给几次，便宜的敞开用。
   */
  dailyLimit?: number
}

/** 下发给客户端的模型，带这个账号今天在这个模型上的额度。 */
export type AiChatModelStat = AiChatModelOption & {
  dailyFreeLimit: number
  usedToday: number
  remaining: number
  /** 这个模型不限量（模型自己设了 -1，或两层都不限）。 */
  unlimited: boolean
}

/** 后台看到的一行「这个账号在这个模型上给几次」。 */
export type AiChatUserModelLimitRow = {
  /** 复合标识 `p{服务商ID}:{上游模型名}`，提交时原样回传。 */
  id: string
  providerId: number
  providerName: string
  /** 服务商是否启用。停用的也列出来，但后台要标出来，免得配了半天发现没生效。 */
  providerEnabled: boolean
  modelId: string
  label: string
  kind: AiChatModelKind
  /** 模型那一层的次数（模型没单独设就是全局那个默认值）。-1 不限量。 */
  modelLimit: number
  /** 不单独设时会落到多少（模型层 ∩ 账号层，取更严的）。-1 不限量。 */
  fallbackLimit: number
  /** 这个账号在这个模型上单独设的次数；null 表示没设过。 */
  limit: number | null
  /** 三层定下来的最终次数。-1 不限量。 */
  effectiveLimit: number
  /** 今天已经用掉几次。 */
  usedToday: number
}

/** 一条平台服务商。 */
export type AiChatProvider = {
  id: number
  name: string
  baseUrl: string
  apiKey: string
  /** 密钥清单（按顺序轮询/故障转移）；至少一项，旧数据由 api_key 单值兜底。 */
  apiKeys: string[]
  models: AiChatModelOption[]
  enabled: boolean
  sortOrder: number
}

/**
 * 后台看到的一条服务商：带完整密钥清单，供管理员直接编辑。
 *
 * 这里回明文是刻意的：`api_keys` 只在**管理后台**（要 ai.settings 权限）出现，
 * 客户端那条线走的是 /api/user/ai-chat/config，只给模型清单与额度、从不带密钥。
 * 管理员本来就能改这些密钥，回掩码只会让「加一把、改一把」变得别扭
 * （早先版本回掩码 + 勾选保留，实测很难用），所以后台直接给全量、手动改。
 */
export type AiChatProviderView = Omit<AiChatProvider, 'apiKey'> & { hasKey: boolean; keyCount: number }

/** 转成后台可看的样子。 */
function toProviderView(provider: AiChatProvider): AiChatProviderView {
  const { apiKey, ...rest } = provider
  // 去掉冗余的单值字段：清单已经在 apiKeys 里，前端只用清单。
  return { ...rest, hasKey: Boolean(apiKey || provider.apiKeys.length), keyCount: provider.apiKeys.length }
}

/**
 * 归一化一份密钥清单：去掉空白与重复，保持用户填写的顺序。
 *
 * 顺序有意义——轮询与故障转移都按这个顺序走，用户把「主力 key」放前面是常见诉求。
 */
function normalizeApiKeys(value: unknown): string[] {
  const list = Array.isArray(value) ? value : []
  const keys: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const key = String(item || '').trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  return keys
}

/**
 * 解析库里存的密钥清单。
 *
 * 兼容三种历史形态：新的 api_keys 数组、只有 api_key 单值、两者都有（以数组为准，
 * 单值列只是数组第一项的镜像，方便旧备份与手工查库时还能看到第一个）。
 */
function resolveApiKeys(rawApiKeys: unknown, rawApiKey: unknown): string[] {
  let parsed: unknown = []
  try {
    parsed = JSON.parse(String(rawApiKeys || '[]'))
  } catch {
    parsed = []
  }
  const keys = normalizeApiKeys(parsed)
  if (keys.length) return keys
  const single = String(rawApiKey || '').trim()
  return single ? [single] : []
}

/** 从上游 /models 的响应里取出模型名清单，兼容常见的几种包装。 */
function normalizeUpstreamModels(payload: unknown): string[] {
  const container = payload as { data?: unknown; models?: unknown } | null
  // 上游响应体，按可能的几种包装依次试探。
  const candidates = Array.isArray(payload)
    ? payload
    : Array.isArray(container?.data)
      ? container.data
      : Array.isArray(container?.models)
        ? container.models
        : []
  // 候选条目数组。
  const ids = candidates
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      if (item && typeof item === 'object') return String((item as { id?: unknown }).id || '').trim()
      return ''
    })
    .filter((id) => id.length > 0)
  // 去重后按字典序排，候选池的顺序才稳定。
  return [...new Set(ids)].sort()
}

/** 用给定地址与密钥向上游拉一次模型清单；失败抛带可读原因的错。 */
async function fetchUpstreamModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const controller = new AbortController()
  // 上游请求的中断控制器。
  const timer = setTimeout(() => controller.abort(), 20000)
  // 拉取超时定时器。
  try {
    const upstream = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal
    })
    if (!upstream.ok) throw new Error(`上游返回 HTTP ${upstream.status}，请检查服务地址与密钥`)
    const payload = await upstream.json().catch(() => null)
    // 上游响应体。
    const models = normalizeUpstreamModels(payload)
    // 取出的模型名清单。
    if (!models.length) throw new Error('上游没有返回任何模型。可能这个地址不支持 /models，手动填写即可')
    return models
  } finally {
    clearTimeout(timer)
  }
}

/** 从上游 /images/generations 的响应里取出图片，兼容 base64 与临时链接两种回法。 */
function extractUpstreamImages(payload: unknown): { dataUrl: string }[] {
  const container = payload as { data?: unknown } | null
  // 上游响应体。
  const items = Array.isArray(container?.data) ? container.data : []
  // 图片条目。
  return items
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const base64 = String((item as { b64_json?: unknown }).b64_json || '').trim()
      // base64 内容。
      if (base64) return { dataUrl: `data:image/png;base64,${base64}` }
      const url = String((item as { url?: unknown }).url || '').trim()
      // 临时链接。
      return url ? { dataUrl: url } : null
    })
    .filter((item): item is { dataUrl: string } => Boolean(item))
}

/** 收窄后台提交的服务商内容；缺名称、缺地址、模型不成形时返回 null。 */
function normalizeProviderInput(raw: unknown, requireBaseUrl: boolean): {
  name: string
  baseUrl: string
  apiKeys: string[]
  models: AiChatModelOption[]
  enabled: boolean
  sortOrder: number
} | null {
  if (!raw || typeof raw !== 'object') return null
  const body = raw as Record<string, unknown>
  const name = String(body.name || '').trim().slice(0, 100)
  // 服务商展示名。
  const baseUrl = String(body.baseUrl || '').trim().slice(0, 512)
  // 上游地址。
  if (!name) return null
  if (requireBaseUrl && !baseUrl) return null
  const models = Array.isArray(body.models)
    ? parseStoredModels(JSON.stringify(body.models))
    : []
  // 模型清单，按库里那套规则收窄一遍。
  const sortOrder = Number(body.sortOrder)
  // 展示顺序。
  // 密钥清单：后台回的是全量明文，所以这里就是「所见即所存」——传什么就存什么。
  // 只给了单个 apiKey 时当成长度为 1 的清单（兼容旧调用方）。
  const apiKeys = normalizeApiKeys(Array.isArray(body.apiKeys) ? body.apiKeys : body.apiKey ? [body.apiKey] : [])
  return {
    name,
    baseUrl,
    apiKeys,
    models,
    enabled: body.enabled === undefined ? true : Boolean(body.enabled),
    sortOrder: Number.isFinite(sortOrder) ? Math.floor(sortOrder) : 0
  }
}

/** 数据库里的一行服务商。 */
type AiChatProviderRow = {
  id: number
  name: string | null
  base_url: string | null
  api_key: string | null
  api_keys: string | null
  models: string | null
  enabled: number | null
  sort_order: number | null
}

/** 解析库里存的模型清单 JSON；坏数据一律当空清单，不让一条脏记录把整页打挂。 */
function parseStoredModels(raw: unknown): AiChatModelOption[] {
  let parsed: unknown = []
  try {
    parsed = JSON.parse(String(raw || '[]'))
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const id = String((item as { id?: unknown }).id || '').trim()
      // 上游模型名。
      if (!id) return null
      const label = String((item as { label?: unknown }).label || '').trim()
      // 显示名。
      const kind = String((item as { kind?: unknown }).kind || '').trim()
      // 用途；老数据没有这个字段，一律按对话模型算（见 normalizeModelKind）。
      const limit = Number((item as { dailyLimit?: unknown }).dailyLimit)
      // 这个模型自己的每日次数；非数字表示没设过。
      return {
        id,
        label: label || id,
        kind: normalizeModelKind(kind),
        ...(Number.isFinite(limit) ? { dailyLimit: Math.trunc(limit) } : {})
      }
    })
    .filter((item): item is AiChatModelOption => Boolean(item))
}

/** 读出服务商；onlyEnabled 为真时只回启用的那些。 */
export async function readProviders(db: DbClient, onlyEnabled = false): Promise<AiChatProvider[]> {
  const rows = await db.query<AiChatProviderRow>(
    `SELECT id, name, base_url, api_key, api_keys, models, enabled, sort_order
       FROM ai_chat_providers
      ${onlyEnabled ? 'WHERE enabled = 1' : ''}
      ORDER BY sort_order ASC, id ASC`
  )
  return rows.map((row) => {
    const apiKeys = resolveApiKeys(row.api_keys, row.api_key)
    // 有效密钥清单：新列优先，旧单值兜底。
    return {
      id: Number(row.id),
      name: String(row.name || ''),
      baseUrl: String(row.base_url || ''),
      // apiKey 保留「首个」的语义：流式与图片那几处仍在用单值，读它等价于读清单第一项。
      apiKey: apiKeys[0] || '',
      apiKeys,
      models: parseStoredModels(row.models),
      enabled: Number(row.enabled ?? 1) !== 0,
      sortOrder: Number(row.sort_order || 0)
    }
  })
}

/**
 * 对外的模型 ID：把服务商编号藏进去，客户端只当它是一个不透明字符串。
 *
 * 非要藏的原因是重名：两家服务商完全可能都提供 `deepseek-chat`，而客户端看到的是一个
 * 平铺的清单，光凭模型名反查不出该往哪家发。
 */
function publicModelId(providerId: number, modelId: string): string {
  return `p${providerId}:${modelId}`
}

/** 从对外 ID 里解析出服务商与模型；格式不对返回 null。 */
export function parsePublicModelId(value: string): { providerId: number; modelId: string } | null {
  const matched = /^p(\d+):(.+)$/.exec(String(value || '').trim())
  // 形如 p3:deepseek-chat 的标识。
  if (!matched) return null
  const providerId = Number(matched[1])
  // 服务商编号。
  const modelId = matched[2].trim()
  // 上游模型名。
  if (!Number.isFinite(providerId) || !modelId) return null
  return { providerId, modelId }
}

/** 把启用的服务商摊平成客户端看到的那一份平铺清单。 */
function flattenModels(providers: AiChatProvider[]): AiChatModelOption[] {
  const options: AiChatModelOption[] = []
  for (const provider of providers) {
    for (const model of provider.models) {
      options.push({ id: publicModelId(provider.id, model.id), label: model.label, kind: model.kind })
    }
  }
  return options
}

/** 客户端可选的模型清单：跨所有启用的服务商。 */
async function readModelList(db: DbClient): Promise<AiChatModelOption[]> {
  return flattenModels(await readProviders(db, true))
}

/** 默认模型 ID：配置项为空或不在清单里时回落到第一项。 */
function readDefaultModel(models: AiChatModelOption[]): string {
  const configured = getSettingString('AI_CHAT_DEFAULT_MODEL')
  if (configured && models.some((item) => item.id === configured)) return configured
  return models[0] ? models[0].id : ''
}

/**
 * 把旧的单服务商配置迁移成第一条服务商记录。
 *
 * 只在新表还是空的、且旧配置里确实填过地址时才动手，是一次性动作。跑完之后
 * AI_CHAT_BASE_URL / AI_CHAT_API_KEY / AI_CHAT_MODELS 就不再参与任何判断了——
 * 保留它们的定义只为这一趟迁移读得出来。
 */
export async function migrateAiChatProviders(db: DbClient): Promise<void> {
  const counted = await db.query<{ total: number }>('SELECT COUNT(*) AS total FROM ai_chat_providers')
  // 已有的服务商条数。
  if (Number(counted[0]?.total || 0) > 0) return

  const baseUrl = getSettingString('AI_CHAT_BASE_URL').trim()
  // 旧配置里的上游地址；没配过就没什么可迁的。
  if (!baseUrl) return

  const models: AiChatModelOption[] = getSettingList('AI_CHAT_MODELS')
    .map((item): AiChatModelOption | null => {
      const raw = item.trim()
      // 旧清单里的一项。
      if (!raw) return null
      const separator = raw.indexOf('=')
      // 分隔模型名与显示名的等号。
      if (separator < 0) return { id: raw, label: raw, kind: 'chat' }
      const id = raw.slice(0, separator).trim()
      // 上游模型名。
      const label = raw.slice(separator + 1).trim()
      // 显示名。
      return id ? { id, label: label || id, kind: 'chat' } : null
    })
    .filter((item): item is AiChatModelOption => Boolean(item))

  const statement = buildInsert('ai_chat_providers', {
    name: '默认服务商',
    base_url: baseUrl.replace(/\/+$/, ''),
    api_key: getSettingString('AI_CHAT_API_KEY'),
    // 种子只给一个 key：api_keys 与单值列保持一致，后台之后可以再加。
    api_keys: JSON.stringify(normalizeApiKeys([getSettingString('AI_CHAT_API_KEY')])),
    models: JSON.stringify(models),
    enabled: 1,
    sort_order: 0
  })
  await db.exec(statement.sql, statement.params)
}

/** 清理过期票据，顺带丢掉超出窗口的 nonce。 */
function sweepTickets(now: number): void {
  for (const [value, ticket] of tickets) {
    if (ticket.expiresAt <= now) {
      tickets.delete(value)
      continue
    }
    if (ticket.nonces.size <= MAX_NONCES_PER_TICKET) continue
    // 只在超量时整理一次，按时间从旧到新丢。
    const entries = [...ticket.nonces.entries()].sort((left, right) => left[1] - right[1])
    // 超量的 nonce 记录。
    const surplus = entries.length - MAX_NONCES_PER_TICKET
    for (let index = 0; index < surplus; index += 1) ticket.nonces.delete(entries[index][0])
  }
}

/** 签发一张新票据。同一个用户重复调用时旧票继续有效，客户端换票不影响进行中的请求。 */
export function issueTicket(userId: number, now: number): { value: string; ticket: AiTicket } {
  sweepTickets(now)
  // 票据串与签名密钥都是 32 字节随机数，职责分开：前者是身份索引，后者只用于签名。
  const value = randomBytes(32).toString('base64url')
  // 新建票据。
  const ticket: AiTicket = {
    userId,
    signKey: randomBytes(32).toString('base64url'),
    expiresAt: now + TICKET_TTL_MS,
    nonces: new Map()
  }
  tickets.set(value, ticket)
  return { value, ticket }
}

/** 计算请求签名：时间戳、nonce 与请求体摘要一起进 HMAC，任何一项被改动都会对不上。 */
function signRequest(signKey: string, timestamp: string, nonce: string, bodyHash: string): string {
  return createHmac('sha256', signKey).update(`${timestamp}.${nonce}.${bodyHash}`).digest('hex')
}

/** 定长比较，避免按字节比较泄露签名前缀。 */
function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8')
  // 左侧字节。
  const rightBuffer = Buffer.from(right, 'utf8')
  // 右侧字节。
  if (leftBuffer.length !== rightBuffer.length) return false
  return timingSafeEqual(leftBuffer, rightBuffer)
}

/** 每用户每分钟的请求频率。 */
export function takeMinuteSlot(userId: number, limit: number): boolean {
  const now = Date.now()
  // 当前时间。
  const window = minuteWindows.get(userId)
  // 当前用户所在窗口。
  if (!window || window.resetAt <= now) {
    minuteWindows.set(userId, { count: 1, resetAt: now + 60 * 1000 })
    return true
  }
  if (window.count >= limit) return false
  window.count += 1
  return true
}

/** 读取某账号某天在某个模型上的已用次数。 */
async function readUsageCount(db: DbClient, userId: number, date: string, providerId: number, modelId: string): Promise<number> {
  const rows = await db.query<{ count: number }>(
    'SELECT count FROM ai_chat_usage WHERE user_id = ? AND usage_date = ? AND provider_id = ? AND model_id = ?',
    [userId, date, providerId, modelId]
  )
  // 当天的用量行。
  return Number(rows[0]?.count || 0)
}

/** 一次读出某账号某天各模型的已用次数，键是 `服务商ID:模型名`。 */
async function readUsageMap(db: DbClient, userId: number, date: string): Promise<Map<string, number>> {
  const rows = await db.query<{ provider_id: number; model_id: string; count: number }>(
    'SELECT provider_id, model_id, count FROM ai_chat_usage WHERE user_id = ? AND usage_date = ?',
    [userId, date]
  )
  const map = new Map<string, number>()
  // 按模型索引的用量。
  for (const row of rows) map.set(`${Number(row.provider_id)}:${String(row.model_id || '')}`, Number(row.count || 0))
  return map
}

/**
 * 读账号自己那一层的额度。返回 null 表示这个账号没单独设过，不参与取严。
 *
 * 刻意不在这里回落到全局配置：全局那个值是**模型**那一层的默认值（见 resolveDailyLimit），
 * 两层都拿它兜底的话，全局值会被算两遍——后台把某个模型设成 -1（不限量）时，
 * 账号那一层仍会拿全局值来收紧它，那个 -1 就永远生效不了。
 */
async function readAccountLimit(db: DbClient, userId: number): Promise<number | null> {
  const rows = await db.query<{ ai_chat_daily_limit: number | null }>(
    'SELECT ai_chat_daily_limit FROM users WHERE id = ?',
    [userId]
  )
  const raw = rows[0] ? rows[0].ai_chat_daily_limit : null
  // 账号自己的额度；没设过是 null。
  return raw === null || raw === undefined ? null : Number(raw)
}

/**
 * 读这个账号单独设过的「某个模型给几次」，一次查完。
 *
 * 键是 `${服务商ID}:${上游模型名}`，与用量表那边同一套口径。没设过的模型压根不在表里，
 * 交回给模型与账号那两层去算。
 */
async function readUserModelLimits(db: DbClient, userId: number): Promise<Map<string, number>> {
  const rows = await db.query<{ provider_id: number; model_id: string; daily_limit: number }>(
    'SELECT provider_id, model_id, daily_limit FROM ai_chat_user_model_limits WHERE user_id = ?',
    [userId]
  )
  const map = new Map<string, number>()
  // 这个账号单独设过的那些模型。
  for (const row of rows) map.set(`${Number(row.provider_id)}:${String(row.model_id || '')}`, Number(row.daily_limit))
  return map
}

/** 读单个模型上的单独设定。没设过返回 null。 */
async function readUserModelLimit(db: DbClient, userId: number, providerId: number, modelId: string): Promise<number | null> {
  const rows = await db.query<{ daily_limit: number }>(
    'SELECT daily_limit FROM ai_chat_user_model_limits WHERE user_id = ? AND provider_id = ? AND model_id = ?',
    [userId, providerId, modelId]
  )
  return rows[0] ? Number(rows[0].daily_limit) : null
}

/**
 * 两层取更严的。
 *
 * 不参与取严的有两种：账号那一层没设过（null），以及某一层填了负数（不限量）。
 * 两层都不设限才真不限量，返回 -1。
 */
function strictestLimit(accountLimit: number | null, modelLimit: number): number {
  const candidates = [accountLimit, modelLimit].filter(
    (value): value is number => value !== null && Number.isFinite(value) && value >= 0
  )
  // 参与取严的层。
  return candidates.length ? Math.min(...candidates) : -1
}

/**
 * 定下这个账号今天在这个模型上能用几次。-1 表示不限量。
 *
 * 三层，越具体越优先：
 *   1. 账号 × 模型的单独设定（后台用户管理里逐个模型填的那些）——填了就以它为准；
 *   2. 没填过才轮到「模型那一层 ∩ 账号那一层」取更严的。
 *
 * 第一层刻意盖掉账号总上限，而不是一起取严：不然「给某个人的某个贵模型多放几次」
 * 这件事永远做不到，最细的那层就只剩收紧一个用途了。想卡死某人某个模型时填 0 即可。
 */
function effectiveLimit(override: number | null, accountLimit: number | null, modelLimit: number): number {
  if (override !== null && Number.isFinite(override)) return override < 0 ? -1 : Math.trunc(override)
  return strictestLimit(accountLimit, modelLimit)
}

/** 算出这个账号今天在这个模型上能用几次；三层的取舍见 effectiveLimit。 */
export async function resolveDailyLimit(
  db: DbClient,
  userId: number,
  providerId: number,
  modelId: string,
  model: AiChatModelOption | null
): Promise<number> {
  const fallback = getSettingNumber('AI_CHAT_DAILY_FREE_LIMIT')
  // 模型那一层没单独设过时的默认值。
  const override = await readUserModelLimit(db, userId, providerId, modelId)
  // 账号 × 模型那一层；null 表示没设过。
  const accountLimit = await readAccountLimit(db, userId)
  // 账号那一层；null 表示没设过。
  const modelLimit = model && typeof model.dailyLimit === 'number' ? model.dailyLimit : fallback
  // 模型那一层。
  return effectiveLimit(override, accountLimit, modelLimit)
}

/**
 * 原子占用一次额度。
 *
 * 返回 false 表示已经用满。写成带 `count < ?` 条件的 UPDATE 而不是「先读再写」，
 * 是因为后者在并发下会让多个请求同时看到「还剩 1 次」而一起放行。
 * limit 为负数表示这个账号在这个模型上不限量：照常计数（后台要看得到用量），但不设上限。
 */
export async function reserveUsage(
  db: DbClient,
  userId: number,
  date: string,
  providerId: number,
  modelId: string,
  limit: number,
  ip: string
): Promise<boolean> {
  await db.exec(
    `INSERT INTO ai_chat_usage (user_id, usage_date, provider_id, model_id, count, last_ip)
     VALUES (?, ?, ?, ?, 0, ?)
     ON CONFLICT(user_id, usage_date, provider_id, model_id) DO NOTHING`,
    [userId, date, providerId, modelId, ip]
  )
  if (limit < 0) {
    await db.exec(
      'UPDATE ai_chat_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ? AND provider_id = ? AND model_id = ?',
      [ip, userId, date, providerId, modelId]
    )
    return true
  }
  const result = await db.exec(
    'UPDATE ai_chat_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ? AND provider_id = ? AND model_id = ? AND count < ?',
    [ip, userId, date, providerId, modelId, limit]
  )
  return Number(result.affectedRows || 0) > 0
}

/** 上游调用失败时把占用的额度退回去，避免用户为一次失败请求买单。 */
export async function releaseUsage(db: DbClient, userId: number, date: string, providerId: number, modelId: string): Promise<void> {
  await db.exec(
    'UPDATE ai_chat_usage SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END WHERE user_id = ? AND usage_date = ? AND provider_id = ? AND model_id = ?',
    [userId, date, providerId, modelId]
  )
}

/**
 * 原子占用一次插件额度。返回 false 表示今天已经用满。
 *
 * 与 reserveUsage 同一套写法与理由：带 `count < ?` 条件的原子 UPDATE 而不是「先读再写」，
 * 后者在并发下会让多个插件请求同时看到「还剩 1 次」而一起放行。
 * 额度按 (user_id, usage_date) 汇总、不区分模型——插件不按模型分档，见 ai_plugin_usage 表定义。
 * limit 为负数表示不限量：照常计数（后台要看得到用量），但不设上限。
 */
async function reservePluginUsage(db: DbClient, userId: number, date: string, limit: number, ip: string): Promise<boolean> {
  await db.exec(
    `INSERT INTO ai_plugin_usage (user_id, usage_date, count, last_ip)
     VALUES (?, ?, 0, ?)
     ON CONFLICT(user_id, usage_date) DO NOTHING`,
    [userId, date, ip]
  )
  if (limit < 0) {
    await db.exec(
      'UPDATE ai_plugin_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ?',
      [ip, userId, date]
    )
    return true
  }
  const result = await db.exec(
    'UPDATE ai_plugin_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ? AND count < ?',
    [ip, userId, date, limit]
  )
  return Number(result.affectedRows || 0) > 0
}

/** 上游调用失败时把占用的插件额度退回去，避免用户为一次失败请求买单。 */
async function releasePluginUsage(db: DbClient, userId: number, date: string): Promise<void> {
  await db.exec(
    'UPDATE ai_plugin_usage SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END WHERE user_id = ? AND usage_date = ?',
    [userId, date]
  )
}

/** 读插件额度今天的快照，供 config 下发给插件侧显示剩余次数。 */
async function readPluginQuota(db: DbClient, userId: number, date: string): Promise<AiPluginQuota> {
  const rows = await db.query<{ count: number }>(
    'SELECT count FROM ai_plugin_usage WHERE user_id = ? AND usage_date = ?',
    [userId, date]
  )
  const used = Number(rows[0]?.count || 0)
  // 今天所有插件加起来已经用掉的次数。
  const limit = getSettingNumber('AI_PLUGIN_DAILY_FREE_LIMIT')
  // 今天的插件额度上限；负数表示不限量。
  return {
    dailyLimit: limit < 0 ? -1 : limit,
    usedToday: used,
    remaining: limit < 0 ? 0 : Math.max(0, limit - used),
    unlimited: limit < 0
  }
}

/** 从请求头里取签名凭证。 */
function readSignatureHeaders(request: Request): { ticket: string; timestamp: string; nonce: string; signature: string; bodyHash: string } {
  return {
    ticket: String(request.get('x-ai-ticket') || ''),
    timestamp: String(request.get('x-ai-timestamp') || ''),
    nonce: String(request.get('x-ai-nonce') || ''),
    signature: String(request.get('x-ai-signature') || ''),
    bodyHash: String(request.get('x-ai-body-hash') || '')
  }
}

/** 校验签名凭证，通过时返回票据。失败时已经写好响应。 */
export function authenticateSignedRequest(request: Request, response: Response): AiTicket | null {
  const headers = readSignatureHeaders(request)
  // 本次请求携带的签名凭证。
  const reject = (status: number, message: string): null => {
    response.status(status).json({ code: status, message, data: null })
    return null
  }

  if (!headers.ticket || !headers.timestamp || !headers.nonce || !headers.signature || !headers.bodyHash) {
    return reject(401, '缺少签名凭证，请重新获取 AI 服务票据')
  }

  const ticket = tickets.get(headers.ticket)
  // 票据对应的服务端状态。
  const now = Date.now()
  if (!ticket || ticket.expiresAt <= now) {
    if (ticket) tickets.delete(headers.ticket)
    return reject(401, 'AI 服务票据已失效，请重新获取')
  }

  const timestamp = Number(headers.timestamp)
  // 请求声明的发起时间。
  if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > SIGNATURE_WINDOW_MS) {
    return reject(401, '请求时间超出允许范围，请检查本机时间是否准确')
  }

  // 请求体摘要要对得上：签名只覆盖摘要，摘要覆盖正文，改一个字都会断链。
  const expectedBodyHash = createHashOfBody(request.body)
  if (!safeEqual(expectedBodyHash, headers.bodyHash)) {
    return reject(400, '请求体校验失败')
  }

  if (!safeEqual(signRequest(ticket.signKey, headers.timestamp, headers.nonce, headers.bodyHash), headers.signature)) {
    return reject(401, '签名校验失败')
  }

  if (ticket.nonces.has(headers.nonce)) {
    return reject(409, '重复的请求标识，请勿重放请求')
  }
  ticket.nonces.set(headers.nonce, now)
  return ticket
}

/** 请求体摘要。客户端发来的必须是 JSON.stringify 的紧凑结果，两端算法才对得上。 */
function createHashOfBody(body: unknown): string {
  const raw = typeof body === 'undefined' ? '' : JSON.stringify(body)
  // 序列化后的请求体。
  return createHash('sha256').update(raw).digest('hex')
}

/** 收窄后的单条消息。工具往返会额外带上 tool_calls / tool_call_id，两者都原样透传给上游。 */
type NormalizedMessage = {
  role: string
  content: unknown
  tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}

/**
 * 收窄客户端提交的消息数组。
 *
 * 除了 user/assistant/system，还要放行两类工具相关的形状：
 *  - assistant 消息带 tool_calls（模型要求调用工具）；
 *  - role 为 tool 的结果消息（带 tool_call_id）。
 * 这两样是 function calling 往返的必要组成，缺一样上游就会拒掉整轮请求。
 */
function normalizeMessages(raw: unknown): NormalizedMessage[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) return null
  const normalized: NormalizedMessage[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const role = String((item as { role?: unknown }).role || '')
    // 单条消息的角色。
    const content = (item as { content?: unknown }).content
    if (role === 'tool') {
      // 工具结果：正文必须是字符串（上游只认字符串），tool_call_id 要对得上前面那条调用。
      const toolCallId = String((item as { tool_call_id?: unknown }).tool_call_id || '').trim()
      if (!toolCallId || typeof content !== 'string') return null
      normalized.push({ role, content, tool_call_id: toolCallId })
      continue
    }
    if (role !== 'user' && role !== 'assistant' && role !== 'system') return null
    if (typeof content !== 'string' && !Array.isArray(content) && content !== null) return null
    // 助手消息上的工具调用：逐条收窄成 { id, type, function:{ name, arguments } }。
    const rawToolCalls = (item as { tool_calls?: unknown }).tool_calls
    if (rawToolCalls !== undefined && rawToolCalls !== null) {
      const toolCalls = normalizeToolCalls(rawToolCalls)
      // 给了 tool_calls 但形状不对时直接拒，而不是把它丢掉：
      // 丢掉之后后面那条 role=tool 的结果就成了找不到归属的孤儿，上游会报一个更难懂的错误。
      if (!toolCalls) return null
      normalized.push({ role, content, tool_calls: toolCalls })
      continue
    }
    normalized.push({ role, content })
  }
  return normalized
}

/** 收窄助手消息上的 tool_calls；没有这个字段返回 null，形状不对也返回 null。 */
function normalizeToolCalls(raw: unknown): { id: string; type: string; function: { name: string; arguments: string } }[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  if (raw.length > MAX_TOOL_CALLS_PER_MESSAGE) return null
  const calls: { id: string; type: string; function: { name: string; arguments: string } }[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const entry = item as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }
    const id = String(entry.id || '').trim().slice(0, 128)
    const name = String((entry.function && entry.function.name) || '').trim().slice(0, 128)
    const args = entry.function ? entry.function.arguments : ''
    // arguments 上游要求是字符串；已经是对象的少数网关这里也兜一下。
    const argsText = typeof args === 'string' ? args : JSON.stringify(args || {})
    if (!id || !name) return null
    if (argsText.length > MAX_TOOL_ARGUMENT_CHARS) return null
    calls.push({ id, type: 'function', function: { name, arguments: argsText } })
  }
  return calls
}

/**
 * 收窄客户端提交的工具清单。
 *
 * 只透传「名字 + 描述 + 参数 schema」，并且给 schema 一个体积上限：工具定义是客户端写的，
 * 服务端在这里挡一道，免得有人拿它当上传通道。工具本身跑在客户端，服务端只负责转发。
 */
function normalizeTools(raw: unknown): { type: string; function: Record<string, unknown> }[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  if (raw.length > MAX_TOOLS) return null
  const tools: { type: string; function: Record<string, unknown> }[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const fn = (item as { function?: unknown }).function
    if (!fn || typeof fn !== 'object') return null
    const name = String((fn as { name?: unknown }).name || '').trim().slice(0, 128)
    // 函数名要能当标识符用，上游普遍这么校验。
    if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(name)) return null
    const description = String((fn as { description?: unknown }).description || '').slice(0, MAX_TOOL_DESCRIPTION_CHARS)
    const parameters = (fn as { parameters?: unknown }).parameters
    const schema = parameters && typeof parameters === 'object' && !Array.isArray(parameters) ? parameters : { type: 'object', properties: {} }
    // 序列化一次量体积，顺便确认它真的能进 JSON。
    const serialized = JSON.stringify(schema)
    if (!serialized || serialized.length > MAX_TOOL_SCHEMA_CHARS) return null
    tools.push({ type: 'function', function: { name, description, parameters: JSON.parse(serialized) } })
  }
  return tools
}

/** 透传给上游的可选采样参数。 */
function readSamplingParams(body: Record<string, unknown>): Record<string, unknown> {
  const params: Record<string, unknown> = {}
  // 采样温度。
  const temperature = Number(body.temperature)
  if (Number.isFinite(temperature) && temperature >= 0 && temperature <= 2) params.temperature = temperature
  // 核采样。
  const topP = Number(body.top_p)
  if (Number.isFinite(topP) && topP > 0 && topP <= 1) params.top_p = topP
  // 输出长度上限。按「不限制单次」的口径透传：客户端不传就交给上游默认，
  // 传了就照传，只做正整数校验，不在服务端另设一道上限。
  const maxTokens = Number(body.max_tokens)
  if (Number.isFinite(maxTokens) && maxTokens > 0) params.max_tokens = Math.floor(maxTokens)
  return params
}

/**
 * 算出这批模型在这个账号上的额度与今日用量。
 *
 * config 与 usage 两个接口共用：前者顺带换票、后者只刷数字，但两者给出的额度必须是同一份，
 * 否则用户在「换了票」和「刚聊完一轮」这两个时刻看到的剩余次数会不一样。
 */
async function buildModelStats(
  db: DbClient,
  userId: number,
  providers: AiChatProvider[],
  models: AiChatModelOption[]
): Promise<AiChatModelStat[]> {
  const usageMap = await readUsageMap(db, userId, currentUsageDate())
  // 这个账号今天各模型的已用次数，一次查完。
  const accountLimit = await readAccountLimit(db, userId)
  // 账号那一层的额度；null 表示没设过，循环里不用反复查库。
  const overrides = await readUserModelLimits(db, userId)
  // 这个账号逐个模型单独设过的次数，同样一次查完。
  const globalLimit = getSettingNumber('AI_CHAT_DAILY_FREE_LIMIT')
  // 模型那一层没单独设过时的默认值。

  return models.map((model) => {
    const parsed = parsePublicModelId(model.id)
    // 这个对外标识对应的服务商与上游模型名。
    const provider = parsed ? providers.find((item) => item.id === parsed.providerId) : null
    // 它属于哪家服务商。
    const option = provider && parsed ? provider.models.find((item) => item.id === parsed.modelId) || null : null
    // 清单里这个模型自己的配置（含它设的每日次数）。
    const key = parsed ? `${parsed.providerId}:${parsed.modelId}` : ''
    // 这个模型在覆盖表与用量表里的键。
    const override = overrides.has(key) ? Number(overrides.get(key)) : null
    // 账号 × 模型那一层；null 表示没设过。
    const limit = effectiveLimit(override, accountLimit, option && typeof option.dailyLimit === 'number' ? option.dailyLimit : globalLimit)
    // 三层定下来之后，这个模型今天还能用几次。
    const used = key ? Number(usageMap.get(key) || 0) : 0
    // 今天在这个模型上用掉的次数。
    return {
      ...model,
      dailyFreeLimit: limit < 0 ? 0 : limit,
      usedToday: used,
      remaining: limit < 0 ? 0 : Math.max(0, limit - used),
      unlimited: limit < 0
    }
  })
}

/** 注册平台 AI 服务接口。 */
export function registerAiChatRoutes(app: Express, dependencies: AiChatRouteDependencies): void {
  const { ok, getDb, getAuthenticatedUser, requireAdminPermission } = dependencies
  // 主服务提供的响应、数据库与鉴权依赖。

  /** 读取平台服务配置与今日额度，同时下发一张签名票据。 */
  app.get('/api/user/ai-chat/config', async (request, response, next: NextFunction) => {
    try {
      const user = getAuthenticatedUser(request.headers.authorization)
      // 当前登录用户。
      if (!user) {
        response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
        return
      }

      const db = getDb()
      // 当前数据库客户端。
      const enabled = getSettingBoolean('AI_CHAT_ENABLED')
      // 平台服务开关。
      const providers = await readProviders(db, true)
      // 启用的服务商。
      const models = flattenModels(providers)
      // 摊平给客户端的那份清单：所有启用服务商的模型，客户端只看到「平台内置服务」一个分组。
      // 地址与密钥配齐的服务商才算数：只填了一半的那些在这里就被滤掉，
      // 免得它的模型出现在清单里、用户一点却报「服务未配置」。
      const usable = providers.filter((provider) => provider.baseUrl && provider.apiKey)
      // 配置齐全的服务商。
      const usableModels = flattenModels(usable)
      // 真正能用的模型清单。
      const chatModels = usableModels.filter((model) => model.kind === 'chat')
      // 其中的对话模型。默认模型只能从这里挑——生图模型不走会话，把它设成默认会让新会话一开口就失败。

      const stats = await buildModelStats(db, user.id, usable, usableModels)
      // 每个模型带上它自己的额度与今日用量。
      const pluginQuota = await readPluginQuota(db, user.id, currentUsageDate())
      // 插件那一档的今日额度，与上面的对话额度分开算。

      const payload: AiChatConfigPayload = {
        enabled: false,
        reason: '',
        models: stats,
        defaultModel: readDefaultModel(chatModels),
        pluginQuota,
        ticket: '',
        signKey: '',
        expiresAt: 0
      }

      if (!enabled) {
        payload.reason = '管理员尚未开启平台 AI 服务'
      } else if (!providers.length) {
        payload.reason = '管理员尚未配置服务商'
      } else if (!usableModels.length) {
        payload.reason = models.length
          ? '服务商的地址或密钥还没填齐'
          : '管理员尚未在服务商里配置模型'
      }

      if (!payload.reason) {
        const issued = issueTicket(user.id, Date.now())
        // 新签发的票据。
        payload.enabled = true
        payload.ticket = issued.value
        payload.signKey = issued.ticket.signKey
        payload.expiresAt = issued.ticket.expiresAt
      }

      response.json(ok(payload))
    } catch (error) {
      next(error)
    }
  })

  /** 只读今日额度，供插件在用量变化后刷新显示（不重新换票）。 */
  app.get('/api/user/ai-chat/usage', async (request, response, next: NextFunction) => {
    try {
      const user = getAuthenticatedUser(request.headers.authorization)
      // 当前登录用户。
      if (!user) {
        response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
        return
      }
      const db = getDb()
      // 当前数据库客户端。
      const usable = (await readProviders(db, true)).filter((provider) => provider.baseUrl && provider.apiKey)
      // 配置齐全的服务商。
      const stats = await buildModelStats(db, user.id, usable, flattenModels(usable))
      // 每个模型各自的额度与今日用量。
      response.json(ok({
        enabled: getSettingBoolean('AI_CHAT_ENABLED'),
        models: stats
      }))
    } catch (error) {
      next(error)
    }
  })

  /**
   * 流式对话代理。
   *
   * 上游返回的是 SSE，这里原样转发字节而不是解析后重组：客户端那条链路（主进程 → 渲染进程）
   * 也按 SSE 解析，中间少一层翻译就少一处协议漂移。
   */
  app.post('/api/user/ai-chat/stream', async (request, response, next: NextFunction) => {
    const ticket = authenticateSignedRequest(request, response)
    // 通过签名校验的票据；失败时响应已经写好。
    if (!ticket) return

    const body = (request.body || {}) as Record<string, unknown>
    // 请求体。
    const requestedModel = String(body.model || '')
    // 客户端回传的模型标识。
    const parsedModel = parsePublicModelId(requestedModel)
    // 解析出的服务商与上游模型名。
    if (!parsedModel) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }

    const db = getDb()
    // 当前数据库客户端。
    const provider = (await readProviders(db, true)).find((item) => item.id === parsedModel.providerId)
    // 这个模型属于哪家服务商。
    if (!provider || !provider.baseUrl || !provider.apiKey) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }
    if (!provider.models.some((item) => item.id === parsedModel.modelId)) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }

    const messages = normalizeMessages(body.messages)
    // 规范化后的消息数组。
    if (!messages) {
      response.status(400).json({ code: 400, message: '消息内容不合法', data: null })
      return
    }

    // 客户端带来的工具清单（可为空）。工具的执行发生在客户端，服务端只把它转给上游，
    // 上游于是会回 tool_calls；客户端执行完再把结果作为一条 role=tool 的消息发回来。
    const rawTools = normalizeTools(body.tools)
    if (body.tools !== undefined && body.tools !== null && !rawTools) {
      response.status(400).json({ code: 400, message: '工具定义不合法', data: null })
      return
    }

    const rateLimit = getSettingNumber('AI_CHAT_RATE_LIMIT_PER_MINUTE')
    // 每分钟请求上限。
    if (!takeMinuteSlot(ticket.userId, rateLimit)) {
      response.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试', data: null })
      return
    }

    const date = currentUsageDate()
    // 今天的用量日期。
    const modelLimit = provider.models.find((item) => item.id === parsedModel.modelId) || null
    // 清单里这个模型自己的配置，含它设的每日次数。
    const dailyLimit = await resolveDailyLimit(db, ticket.userId, provider.id, parsedModel.modelId, modelLimit)
    // 这个账号在这个模型上的可用次数；负数表示不限量。
    const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, 512)
    // 经过代理解析后的来源地址链。

    if (!(await reserveUsage(db, ticket.userId, date, provider.id, parsedModel.modelId, dailyLimit, ip))) {
      response.status(429).json({
        code: 429,
        message: `「${modelLimit ? modelLimit.label : parsedModel.modelId}」今日免费次数已用完（${dailyLimit} 次），可以换个模型，或在插件里改用自备密钥的服务商`,
        data: null
      })
      return
    }

    const model = parsedModel.modelId
    // 真正发给上游的模型名：对外那个复合标识到此为止，不下传给上游。
    const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`
    // 这家服务商自己的对话接口地址。
    const apiKeys = provider.apiKeys
    // 这家服务商自己的密钥清单（按顺序轮询/故障转移）。
    const abortController = new AbortController()
    // 上游请求的中断控制器。
    // 超时与客户端断开都收敛到这一个控制器上，省得给 fetch 传两个 signal。
    const timeoutTimer = setTimeout(() => abortController.abort(), UPSTREAM_TIMEOUT_MS)
    // 上游超时定时器。
    let reserved = true
    // 是否已经占用了额度，用于失败时回滚。

    // 客户端断开（用户点了停止、窗口关了）时立刻放弃上游请求，不让它在后台白跑。
    const onClientClose = (): void => abortController.abort()
    response.on('close', onClientClose)

    try {
      // 逐个密钥试：某个 key 被限流 / 失效（429、401、403、5xx）就换下一个，
      // 全都不行才把最后一个的错误如实报给客户端。已经往 response 写过字节就不再换，
      // 否则会把两段流拼在一起。
      let upstream: Awaited<ReturnType<typeof fetch>> | null = null
      let lastStatus = 0
      let lastDetail = ''
      for (const candidate of apiKeys) {
        const attempt = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${candidate}`
          },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            ...(rawTools ? { tools: rawTools } : {}),
            ...readSamplingParams(body)
          }),
          signal: abortController.signal
        })
        if (attempt.ok && attempt.body) {
          upstream = attempt
          break
        }
        // 记下这次的状态与正文，供全部失败时回报。
        lastStatus = attempt.status
        lastDetail = await attempt.text().catch(() => '')
        // 客户端已经断开（用户点了停止）就没必要再换 key 重试了。
        if (abortController.signal.aborted) break
      }

      if (!upstream) {
        await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
        reserved = false
        response.status(502).json({
          code: 502,
          message: `上游服务返回异常（HTTP ${lastStatus}）${lastDetail ? '：' + lastDetail.slice(0, 300) : ''}`,
          data: null
        })
        return
      }

      response.status(200)
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      response.setHeader('Cache-Control', 'no-cache, no-transform')
      response.setHeader('Connection', 'keep-alive')
      // 反代（nginx 之类）默认会缓冲响应，不关掉的话流式会被攒成一坨再吐出来。
      response.setHeader('X-Accel-Buffering', 'no')
      response.flushHeaders()

      // 收成局部常量并显式判空：upstream 是 let，TS 不会把 body 的非空收窄带过 for await。
      const upstreamBody = upstream.body
      if (!upstreamBody) throw new Error('上游没有返回响应体')
      for await (const chunk of upstreamBody) {
        response.write(chunk)
      }
      response.end()
    } catch (error) {
      // 用户主动停止不算失败：上游请求已经中断，这一轮不该把额度扣掉。
      const aborted = abortController.signal.aborted || (error instanceof Error && error.name === 'AbortError')
      if (reserved && !response.headersSent) {
        await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
        response.status(aborted ? 499 : 502).json({
          code: aborted ? 499 : 502,
          message: aborted ? '请求已取消' : '上游服务连接失败',
          data: null
        })
        return
      }
      if (aborted) {
        if (!response.writableEnded) response.end()
        return
      }
      next(error)
    } finally {
      clearTimeout(timeoutTimer)
      response.off('close', onClientClose)
    }
  })

  /**
   * 插件流式对话代理。
   *
   * 与 /api/user/ai-chat/stream 走完全相同的鉴权、模型校验、分钟限流与上游转发，
   * 只有额度那一段换成插件那一档（ai_plugin_usage + AI_PLUGIN_DAILY_FREE_LIMIT）：
   * 插件可以循环调用，和内置对话共用一份额度的话，一个跑飞的插件就能把用户当天的
   * 对话次数吃光。两条通道的计数表与配额互不影响，插件额度算错也波及不到内置对话。
   */
  app.post('/api/user/ai-chat/plugin-stream', async (request, response, next: NextFunction) => {
    const ticket = authenticateSignedRequest(request, response)
    // 通过签名校验的票据；失败时响应已经写好。
    if (!ticket) return

    const body = (request.body || {}) as Record<string, unknown>
    // 请求体。
    const requestedModel = String(body.model || '')
    // 客户端回传的模型标识。
    const parsedModel = parsePublicModelId(requestedModel)
    // 解析出的服务商与上游模型名。
    if (!parsedModel) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }

    const db = getDb()
    // 当前数据库客户端。
    const provider = (await readProviders(db, true)).find((item) => item.id === parsedModel.providerId)
    // 这个模型属于哪家服务商。
    if (!provider || !provider.baseUrl || !provider.apiKey) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }
    if (!provider.models.some((item) => item.id === parsedModel.modelId)) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }

    const messages = normalizeMessages(body.messages)
    // 规范化后的消息数组。
    if (!messages) {
      response.status(400).json({ code: 400, message: '消息内容不合法', data: null })
      return
    }

    // 客户端带来的工具清单（可为空）。工具的执行发生在客户端，服务端只把它转给上游，
    // 上游于是会回 tool_calls；客户端执行完再把结果作为一条 role=tool 的消息发回来。
    const rawTools = normalizeTools(body.tools)
    if (body.tools !== undefined && body.tools !== null && !rawTools) {
      response.status(400).json({ code: 400, message: '工具定义不合法', data: null })
      return
    }

    const rateLimit = getSettingNumber('AI_CHAT_RATE_LIMIT_PER_MINUTE')
    // 每分钟请求上限。
    if (!takeMinuteSlot(ticket.userId, rateLimit)) {
      response.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试', data: null })
      return
    }

    const date = currentUsageDate()
    // 今天的用量日期。
    const limit = getSettingNumber('AI_PLUGIN_DAILY_FREE_LIMIT')
    // 插件这一档的每日上限；负数表示不限量。与对话额度（resolveDailyLimit）无关。
    const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, 512)
    // 经过代理解析后的来源地址链。

    if (!(await reservePluginUsage(db, ticket.userId, date, limit, ip))) {
      // 文案必须点明这是插件额度、且不影响内置对话——否则用户会以为自己的对话额度没了。
      response.status(429).json({
        code: 429,
        message: `今日插件 AI 调用次数已用完（${limit} 次），明天恢复；内置 AI 对话的额度不受影响`,
        data: null
      })
      return
    }

    const model = parsedModel.modelId
    // 真正发给上游的模型名：对外那个复合标识到此为止，不下传给上游。
    const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`
    // 这家服务商自己的对话接口地址。
    const apiKeys = provider.apiKeys
    // 这家服务商自己的密钥清单（按顺序轮询/故障转移）。
    const abortController = new AbortController()
    // 上游请求的中断控制器。
    // 超时与客户端断开都收敛到这一个控制器上，省得给 fetch 传两个 signal。
    const timeoutTimer = setTimeout(() => abortController.abort(), UPSTREAM_TIMEOUT_MS)
    // 上游超时定时器。
    let reserved = true
    // 是否已经占用了额度，用于失败时回滚。

    // 客户端断开（用户点了停止、窗口关了）时立刻放弃上游请求，不让它在后台白跑。
    const onClientClose = (): void => abortController.abort()
    response.on('close', onClientClose)

    try {
      // 逐个密钥试：某个 key 被限流 / 失效（429、401、403、5xx）就换下一个，
      // 全都不行才把最后一个的错误如实报给客户端。已经往 response 写过字节就不再换，
      // 否则会把两段流拼在一起。
      let upstream: Awaited<ReturnType<typeof fetch>> | null = null
      let lastStatus = 0
      let lastDetail = ''
      for (const candidate of apiKeys) {
        const attempt = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${candidate}`
          },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            ...(rawTools ? { tools: rawTools } : {}),
            ...readSamplingParams(body)
          }),
          signal: abortController.signal
        })
        if (attempt.ok && attempt.body) {
          upstream = attempt
          break
        }
        // 记下这次的状态与正文，供全部失败时回报。
        lastStatus = attempt.status
        lastDetail = await attempt.text().catch(() => '')
        // 客户端已经断开（用户点了停止）就没必要再换 key 重试了。
        if (abortController.signal.aborted) break
      }

      if (!upstream) {
        await releasePluginUsage(db, ticket.userId, date)
        reserved = false
        response.status(502).json({
          code: 502,
          message: `上游服务返回异常（HTTP ${lastStatus}）${lastDetail ? '：' + lastDetail.slice(0, 300) : ''}`,
          data: null
        })
        return
      }

      response.status(200)
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      response.setHeader('Cache-Control', 'no-cache, no-transform')
      response.setHeader('Connection', 'keep-alive')
      // 反代（nginx 之类）默认会缓冲响应，不关掉的话流式会被攒成一坨再吐出来。
      response.setHeader('X-Accel-Buffering', 'no')
      response.flushHeaders()

      // 收成局部常量并显式判空：upstream 是 let，TS 不会把 body 的非空收窄带过 for await。
      const upstreamBody = upstream.body
      if (!upstreamBody) throw new Error('上游没有返回响应体')
      for await (const chunk of upstreamBody) {
        response.write(chunk)
      }
      response.end()
    } catch (error) {
      // 用户主动停止不算失败：上游请求已经中断，这一轮不该把额度扣掉。
      const aborted = abortController.signal.aborted || (error instanceof Error && error.name === 'AbortError')
      if (reserved && !response.headersSent) {
        await releasePluginUsage(db, ticket.userId, date)
        response.status(aborted ? 499 : 502).json({
          code: aborted ? 499 : 502,
          message: aborted ? '请求已取消' : '上游服务连接失败',
          data: null
        })
        return
      }
      if (aborted) {
        if (!response.writableEnded) response.end()
        return
      }
      next(error)
    } finally {
      clearTimeout(timeoutTimer)
      response.off('close', onClientClose)
    }
  })

  /**
   * 生图。
   *
   * 与对话不同，这条链路是一次性的：上游把图算完才回，中间没有流可转。所以它返回 JSON
   * 而不是 SSE，客户端那边也只需要一个「等待 — 出图」的交互。
   */
  app.post('/api/user/ai-chat/images', async (request, response, next: NextFunction) => {
    const ticket = authenticateSignedRequest(request, response)
    // 通过签名校验的票据；失败时响应已经写好。
    if (!ticket) return

    const body = (request.body || {}) as Record<string, unknown>
    // 请求体。
    const parsedModel = parsePublicModelId(String(body.model || ''))
    // 解析出的服务商与上游模型名。
    if (!parsedModel) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }

    const prompt = String(body.prompt || '').trim().slice(0, 4000)
    // 提示词；给个长度上限，免得有人拿它当文件传输。
    if (!prompt) {
      response.status(400).json({ code: 400, message: '请填写提示词', data: null })
      return
    }

    const db = getDb()
    // 当前数据库客户端。
    const provider = (await readProviders(db, true)).find((item) => item.id === parsedModel.providerId)
    // 这个模型属于哪家服务商。
    const modelConfig = provider ? provider.models.find((item) => item.id === parsedModel.modelId) : null
    // 清单里对应的那一项。
    if (!provider || !provider.baseUrl || !provider.apiKey || !modelConfig || modelConfig.kind !== 'image') {
      response.status(400).json({ code: 400, message: '请求的模型不是可用的生图模型', data: null })
      return
    }

    const rateLimit = getSettingNumber('AI_CHAT_RATE_LIMIT_PER_MINUTE')
    // 每分钟请求上限。
    if (!takeMinuteSlot(ticket.userId, rateLimit)) {
      response.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试', data: null })
      return
    }

    const date = currentUsageDate()
    // 今天的用量日期。
    const dailyLimit = await resolveDailyLimit(db, ticket.userId, provider.id, parsedModel.modelId, modelConfig)
    // 这个账号在这个生图模型上的可用次数；负数表示不限量。
    const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, 512)
    // 经过代理解析后的来源地址链。
    if (!(await reserveUsage(db, ticket.userId, date, provider.id, parsedModel.modelId, dailyLimit, ip))) {
      response.status(429).json({
        code: 429,
        message: `「${modelConfig.label}」今日免费次数已用完（${dailyLimit} 次），可以换个模型，或在插件里改用自备密钥的服务商`,
        data: null
      })
      return
    }

    const size = String(body.size || '').trim()
    // 尺寸；不填就交给上游的默认值。
    const controller = new AbortController()
    // 上游请求的中断控制器。
    const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS)
    // 生图超时定时器。
    try {
      // 生图同样逐个密钥试：某个 key 被限流 / 失效就换下一个，全失败才回报。
      let upstream: Awaited<ReturnType<typeof fetch>> | null = null
      let lastStatus = 0
      let lastDetail = ''
      for (const candidate of provider.apiKeys) {
        const attempt = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/images/generations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${candidate}`
          },
          body: JSON.stringify({
            model: parsedModel.modelId,
            prompt,
            n: 1,
            // 要 base64 而不是临时链接：上游给的 URL 大多一小时就失效，
            // 不管是存进会话还是转发给别人，回头都会变成坏图。
            response_format: 'b64_json',
            ...(size ? { size } : {})
          }),
          signal: controller.signal
        })
        if (attempt.ok) {
          upstream = attempt
          break
        }
        lastStatus = attempt.status
        lastDetail = await attempt.text().catch(() => '')
        if (controller.signal.aborted) break
      }
      if (!upstream) {
        await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
        response.status(502).json({
          code: 502,
          message: `上游服务返回异常（HTTP ${lastStatus}）${lastDetail ? '：' + lastDetail.slice(0, 300) : ''}`,
          data: null
        })
        return
      }
      const payload = await upstream.json().catch(() => null)
      // 上游响应体。
      const images = extractUpstreamImages(payload)
      // 取出的图片。
      if (!images.length) {
        await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
        response.status(502).json({ code: 502, message: '上游没有返回图片', data: null })
        return
      }
      response.json(ok({ images }))
    } catch (error) {
      await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
      response.status(502).json({
        code: 502,
        message: `生图失败：${error instanceof Error ? error.message : String(error)}`,
        data: null
      })
    } finally {
      clearTimeout(timer)
    }
  })

  /** 后台：读出全部服务商（密钥只回「配没配」）。 */
  app.get('/api/admin/ai-chat/providers', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'ai.settings')
    // 具备 AI 配置权限的管理员。
    if (!admin) return
    try {
      const providers = await readProviders(getDb())
      // 全部服务商，含未启用的。
      response.json(ok({ items: providers.map(toProviderView) }))
    } catch (error) {
      next(error)
    }
  })

  /** 后台：新增服务商。 */
  app.post('/api/admin/ai-chat/providers', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'ai.settings')
    if (!admin) return
    try {
      const input = normalizeProviderInput(request.body, true)
      // 收窄后的提交内容。
      if (!input) {
        response.status(400).json({ code: 400, message: '请填写服务商名称与接口地址', data: null })
        return
      }
      const statement = buildInsert('ai_chat_providers', {
        name: input.name,
        base_url: input.baseUrl.replace(/\/+$/, ''),
        api_key: input.apiKeys[0] || '',
        // 单值列存首个，兼容旧备份与手工查库。
        api_keys: JSON.stringify(input.apiKeys),
        models: JSON.stringify(input.models),
        enabled: input.enabled ? 1 : 0,
        sort_order: input.sortOrder
      })
      const result = await getDb().exec(statement.sql, statement.params)
      response.status(201).json(ok({ id: Number(result.insertId) }, '已新增服务商'))
    } catch (error) {
      next(error)
    }
  })

  /** 后台：更新服务商；密钥留空表示沿用原来的，不会被顺手清掉。 */
  app.put('/api/admin/ai-chat/providers/:id', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'ai.settings')
    if (!admin) return
    try {
      const id = Number(request.params.id)
      // 目标服务商编号。
      const db = getDb()
      // 当前数据库客户端。
      const existing = (await readProviders(db)).find((item) => item.id === id)
      // 库里已有的那条。
      if (!existing) {
        response.status(404).json({ code: 404, message: '服务商不存在', data: null })
        return
      }
      const input = normalizeProviderInput(request.body, false)
      // 收窄后的提交内容。
      if (!input) {
        response.status(400).json({ code: 400, message: '请填写服务商名称', data: null })
        return
      }
      // 密钥所见即所存：后台回的是全量明文清单，提交什么就存什么。
      // 空数组就是「清空密钥」（后台表单把已有密钥都显示出来了，清空是明确的用户意图，
      // 不是「没填」——留空会被 normalizeApiKeys 收成空数组）。
      const nextApiKeys = input.apiKeys
      await db.exec(
        `UPDATE ai_chat_providers
            SET name = ?, base_url = ?, api_key = ?, api_keys = ?, models = ?, enabled = ?, sort_order = ?
          WHERE id = ?`,
        [
          input.name,
          (input.baseUrl || existing.baseUrl).replace(/\/+$/, ''),
          nextApiKeys[0] || '',
          JSON.stringify(nextApiKeys),
          JSON.stringify(input.models),
          input.enabled ? 1 : 0,
          input.sortOrder,
          id
        ]
      )
      // 模型清单里被删掉的那些，顺手清掉它们在「按账号按模型」表里的设定：
      // 留着也永远不会再命中，只会在后台查这张表时看见一堆认不出来的行。
      const keptIds = input.models.map((item) => item.id)
      // 这次保留下来的模型名。
      if (keptIds.length) {
        const kept = buildInClause('model_id', keptIds)
        await db.exec(
          `DELETE FROM ai_chat_user_model_limits WHERE provider_id = ? AND NOT ${kept.sql}`,
          [id, ...kept.params]
        )
      } else {
        await db.exec('DELETE FROM ai_chat_user_model_limits WHERE provider_id = ?', [id])
      }
      response.json(ok({ id }, '已保存服务商'))
    } catch (error) {
      next(error)
    }
  })

  /** 后台：删除服务商。 */
  app.delete('/api/admin/ai-chat/providers/:id', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'ai.settings')
    if (!admin) return
    try {
      const id = Number(request.params.id)
      // 目标服务商编号。
      const result = await getDb().exec('DELETE FROM ai_chat_providers WHERE id = ?', [id])
      if (!Number(result.affectedRows || 0)) {
        response.status(404).json({ code: 404, message: '服务商不存在', data: null })
        return
      }
      // 这家没了，它下面按账号设的额度也一并清掉。
      await getDb().exec('DELETE FROM ai_chat_user_model_limits WHERE provider_id = ?', [id])
      response.json(ok({ id }, '已删除服务商'))
    } catch (error) {
      next(error)
    }
  })

  /**
   * 后台：拉取某个服务商的模型清单。
   *
   * 既认已保存的服务商（传 providerId，密钥从库里取、不经过浏览器），也认还没保存的
   * （内联传 baseUrl + apiKey）——新建时总得先拉一次，才知道有什么模型可挑。
   */
  app.post('/api/admin/ai-chat/models', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'ai.settings')
    if (!admin) return
    try {
      const body = (request.body || {}) as Record<string, unknown>
      // 请求体。
      const providerId = Number(body.providerId)
      // 已保存的服务商编号；新建时为空。
      let baseUrl = String(body.baseUrl || '').trim()
      // 内联提交的密钥清单（新建、或刚改完还没保存时用）。
      let inlineKeys = normalizeApiKeys(Array.isArray(body.apiKeys) ? body.apiKeys : body.apiKey ? [body.apiKey] : [])
      if (Number.isFinite(providerId) && providerId > 0) {
        const saved = (await readProviders(getDb())).find((item) => item.id === providerId)
        // 库里那条服务商。
        if (!saved) {
          response.status(404).json({ code: 404, message: '服务商不存在', data: null })
          return
        }
        baseUrl = baseUrl || saved.baseUrl
        inlineKeys = inlineKeys.length ? inlineKeys : saved.apiKeys
      }
      if (!baseUrl || !inlineKeys.length) {
        response.status(400).json({ code: 400, message: '服务地址与密钥尚未配齐，填好之后再拉取', data: null })
        return
      }
      // 逐个密钥试：第一个不行就换下一个，全都拉不到才报最后一个的错。
      let models: string[] = []
      let lastError: unknown = null
      for (const candidate of inlineKeys) {
        try {
          models = await fetchUpstreamModels(baseUrl, candidate)
          lastError = null
          break
        } catch (error) {
          lastError = error
        }
      }
      if (lastError) throw lastError
      // 上游返回的模型名。
      response.json(ok({ models }, `拉到 ${models.length} 个模型`))
    } catch (error) {
      response.status(502).json({
        code: 502,
        message: error instanceof Error ? error.message : '拉取模型失败',
        data: null
      })
    }
  })

  /** 后台查看某个自然日的用量。 */
  app.get('/api/admin/ai-chat/usage', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'ai.settings')
    // 具备 AI 配置权限的管理员。
    if (!admin) return
    try {
      const query = request.query as Record<string, unknown>
      // 查询参数。
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(query.date || '')) ? String(query.date) : currentUsageDate()
      // 要查询的日期，缺省是今天。
      const db = getDb()
      // 当前数据库客户端。
      // 用量表是按 (账号, 日期, 服务商, 模型) 存的，同一账号用了几个模型就有几行。
      // 这里连同服务商与模型一起取出来，按账号合并成一条，逐模型明细挂到 models 上给悬停看。
      const rows = await db.query<{ user_id: number; provider_id: number; model_id: string; count: number; last_ip: string | null; updated_at: string; username: string | null }>(
        `SELECT u.user_id, u.provider_id, u.model_id, u.count, u.last_ip, u.updated_at, s.username
           FROM ai_chat_usage u
           LEFT JOIN users s ON s.id = u.user_id
          WHERE u.usage_date = ?`,
        [date]
      )
      // 用量表只存模型 ID，显示名得回服务商配置里取。停用的服务商也一起取：
      // 它名下的调用确实发生过，不该在明细里变成一个光秃秃的 ID。
      const providers = await readProviders(db)
      const names = new Map<string, { providerName: string; label: string }>()
      for (const provider of providers) {
        for (const model of provider.models) {
          names.set(`${provider.id}:${model.id}`, { providerName: provider.name, label: model.label || model.id })
        }
      }

      const merged = new Map<number, AiChatUsageRow>()
      // 按账号合并后的用量。
      for (const row of rows) {
        const userId = Number(row.user_id)
        // 这一行的账号。
        const current = merged.get(userId) || { userId, username: row.username || `#${userId}`, count: 0, lastIp: '', updatedAt: '', models: [] }
        // 该账号已累计的用量。
        const count = Number(row.count || 0)
        current.count += count
        // 「最后使用」取这个账号名下最晚的那一次，IP 跟着那一次走。
        const updatedAt = String(row.updated_at || '')
        if (updatedAt > current.updatedAt) {
          current.updatedAt = updatedAt
          current.lastIp = row.last_ip || ''
        }
        const key = `${Number(row.provider_id)}:${String(row.model_id || '')}`
        // 服务商与模型名；配置里已经删掉的那个会取不到，退回原始 ID。
        const named = names.get(key)
        current.models.push({
          providerId: Number(row.provider_id),
          providerName: named ? named.providerName : '',
          modelId: String(row.model_id || ''),
          label: named ? named.label : String(row.model_id || ''),
          count
        })
        merged.set(userId, current)
      }

      const all = [...merged.values()]
      // 合并后的全部账号。
      const items = all
        .map((item) => ({ ...item, models: [...item.models].sort((a, b) => b.count - a.count) }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 100)
      const totalUsed = all.reduce((sum, item) => sum + item.count, 0)
      // 当天总调用次数（按全部账号算，不受上面那 100 条展示上限影响）。
      response.json(ok({
        date,
        items,
        totalUsed,
        userCount: all.length,
        dailyFreeLimit: getSettingNumber('AI_CHAT_DAILY_FREE_LIMIT')
      }))
    } catch (error) {
      next(error)
    }
  })

  /**
   * 后台：读某个账号逐个模型的次数设定。
   *
   * 除了它自己设过的那些，还一并给出「不单独设时会落到多少」与今天已用多少，
   * 否则后台只能看见一堆空输入框，不知道留空到底等于几次。
   */
  app.get('/api/admin/ai-chat/users/:id/limits', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'users.manage')
    // 具备用户编辑权限的管理员。
    if (!admin) return
    try {
      const userId = Number(request.params.id)
      // 目标账号。
      if (!Number.isFinite(userId) || userId <= 0) {
        response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
        return
      }
      const db = getDb()
      // 当前数据库客户端。
      // 连未启用的服务商一起列出来：后台常常是先把额度配好，再把服务商打开。
      const providers = await readProviders(db)
      const accountLimit = await readAccountLimit(db, userId)
      // 账号那一层。
      const overrides = await readUserModelLimits(db, userId)
      // 这个账号逐个模型单独设过的次数。
      const usageMap = await readUsageMap(db, userId, currentUsageDate())
      // 今天各模型已用次数。
      const globalLimit = getSettingNumber('AI_CHAT_DAILY_FREE_LIMIT')
      // 模型那一层没设过时的默认值。

      const items: AiChatUserModelLimitRow[] = []
      for (const provider of providers) {
        for (const model of provider.models) {
          const key = `${provider.id}:${model.id}`
          // 覆盖表与用量表共用的键。
          const modelLimit = typeof model.dailyLimit === 'number' ? model.dailyLimit : globalLimit
          // 模型那一层。
          const override = overrides.has(key) ? Number(overrides.get(key)) : null
          // 账号 × 模型那一层；null 表示没设过。
          items.push({
            id: publicModelId(provider.id, model.id),
            providerId: provider.id,
            providerName: provider.name,
            providerEnabled: provider.enabled,
            modelId: model.id,
            label: model.label || model.id,
            kind: model.kind,
            modelLimit,
            fallbackLimit: strictestLimit(accountLimit, modelLimit),
            limit: override,
            effectiveLimit: effectiveLimit(override, accountLimit, modelLimit),
            usedToday: Number(usageMap.get(key) || 0)
          })
        }
      }
      response.json(ok({ accountLimit, globalLimit, items }))
    } catch (error) {
      next(error)
    }
  })

  /**
   * 后台：改某个账号逐个模型的次数。
   *
   * 只动提交上来的那几个模型，没提到的保持原样；limit 传 null 表示清掉单独设定、
   * 交回给模型与账号那两层。整批先校验完再落库，避免中途报错留下改了一半的状态。
   */
  app.put('/api/admin/ai-chat/users/:id/limits', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'users.manage')
    if (!admin) return
    try {
      const userId = Number(request.params.id)
      // 目标账号。
      if (!Number.isFinite(userId) || userId <= 0) {
        response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
        return
      }
      const db = getDb()
      // 当前数据库客户端。
      const exists = await db.query<{ id: number }>('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', [userId])
      if (!exists.length) {
        response.status(404).json({ code: 404, message: '用户不存在', data: null })
        return
      }

      const body = (request.body || {}) as { items?: unknown }
      // 提交上来的内容。
      const list = Array.isArray(body.items) ? body.items : []
      // 待处理的条目。
      const known = new Set<string>()
      // 当前确实存在的模型，用来挡下写向不存在模型的脏数据。
      for (const provider of await readProviders(db)) {
        for (const model of provider.models) known.add(`${provider.id}:${model.id}`)
      }

      const pending: { providerId: number; modelId: string; limit: number | null }[] = []
      // 校验通过、待落库的改动。
      for (const raw of list) {
        const item = (raw || {}) as { id?: unknown; limit?: unknown }
        const parsed = parsePublicModelId(String(item.id || ''))
        // 复合标识拆出来的服务商与模型名。
        if (!parsed) {
          response.status(400).json({ code: 400, message: `模型标识不合法：${String(item.id || '')}`, data: null })
          return
        }
        if (!known.has(`${parsed.providerId}:${parsed.modelId}`)) {
          response.status(400).json({ code: 400, message: `模型不存在：${String(item.id || '')}`, data: null })
          return
        }
        const value = item.limit
        // 填的次数；空值表示清掉。
        if (value === null || value === undefined || value === '') {
          pending.push({ providerId: parsed.providerId, modelId: parsed.modelId, limit: null })
          continue
        }
        const limit = Math.trunc(Number(value))
        // 收窄成整数后的次数。
        if (!Number.isFinite(limit) || limit < -1 || limit > 100000) {
          response.status(400).json({ code: 400, message: '每日次数需在 -1（不限量）到 100000 之间', data: null })
          return
        }
        pending.push({ providerId: parsed.providerId, modelId: parsed.modelId, limit })
      }

      for (const item of pending) {
        if (item.limit === null) {
          await db.exec(
            'DELETE FROM ai_chat_user_model_limits WHERE user_id = ? AND provider_id = ? AND model_id = ?',
            [userId, item.providerId, item.modelId]
          )
          continue
        }
        await db.exec(
          `INSERT INTO ai_chat_user_model_limits (user_id, provider_id, model_id, daily_limit)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, provider_id, model_id)
           DO UPDATE SET daily_limit = excluded.daily_limit, updated_at = CURRENT_TIMESTAMP`,
          [userId, item.providerId, item.modelId, item.limit]
        )
      }
      response.json(ok({ changed: pending.length }, '已保存'))
    } catch (error) {
      next(error)
    }
  })
}
