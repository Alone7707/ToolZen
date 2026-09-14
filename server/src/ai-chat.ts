/**
 * AI 对话平台服务：服务端持有上游密钥，代已登录用户调用 OpenAI 兼容接口，并按天计量。
 *
 * 三条设计线：
 *  1. **密钥不出服务端**。上游地址与 API Key 只在这里读，客户端拿到的只有模型清单与额度，
 *     抓包最多看到本服务器的地址，看不到上游是谁、用什么密钥。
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
import { buildInsert } from './db/sql'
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

/** 票据表。键是票据串，值是这张票据的签名密钥与用量状态。 */
const tickets = new Map<string, AiTicket>()

/** 每用户每分钟的请求计数，固定窗口。 */
const minuteWindows = new Map<number, { count: number; resetAt: number }>()

type AiTicket = {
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
  /** 后台配好的模型清单，带显示名；客户端只在这里挑，挑不中清单外的会被服务端拒掉。 */
  models: AiChatModelOption[]
  defaultModel: string
  dailyFreeLimit: number
  usedToday: number
  remaining: number
  /** 该账号不受每日次数限制（后台单独给开的）。为真时上面三个数字只作参考。 */
  unlimited: boolean
  ticket: string
  signKey: string
  expiresAt: number
}

/** 后台用量表的一行。 */
export type AiChatUsageRow = {
  userId: number
  username: string
  count: number
  lastIp: string
  updatedAt: string
}

/** 当前用量日期，按服务器本地时区取自然日。 */
function currentUsageDate(): string {
  const now = new Date()
  // 本地时区的年月日。
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 模型的用途。 */
export type AiChatModelKind = 'chat' | 'image'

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
}

/** 一条平台服务商。 */
export type AiChatProvider = {
  id: number
  name: string
  baseUrl: string
  apiKey: string
  models: AiChatModelOption[]
  enabled: boolean
  sortOrder: number
}

/** 后台看到的一条服务商：密钥只回「配没配」，值本身不出服务端。 */
export type AiChatProviderView = Omit<AiChatProvider, 'apiKey'> & { hasKey: boolean }

/** 转成后台可看的样子。 */
function toProviderView(provider: AiChatProvider): AiChatProviderView {
  const { apiKey, ...rest } = provider
  // 去掉密钥后的字段。
  return { ...rest, hasKey: Boolean(apiKey) }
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
  apiKey: string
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
  return {
    name,
    baseUrl,
    apiKey: String(body.apiKey || '').trim(),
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
      // 用途；老数据没有这个字段，一律按对话模型算。
      return { id, label: label || id, kind: kind === 'image' ? ('image' as const) : ('chat' as const) }
    })
    .filter((item): item is AiChatModelOption => Boolean(item))
}

/** 读出服务商；onlyEnabled 为真时只回启用的那些。 */
async function readProviders(db: DbClient, onlyEnabled = false): Promise<AiChatProvider[]> {
  const rows = await db.query<AiChatProviderRow>(
    `SELECT id, name, base_url, api_key, models, enabled, sort_order
       FROM ai_chat_providers
      ${onlyEnabled ? 'WHERE enabled = 1' : ''}
      ORDER BY sort_order ASC, id ASC`
  )
  return rows.map((row) => ({
    id: Number(row.id),
    name: String(row.name || ''),
    baseUrl: String(row.base_url || ''),
    apiKey: String(row.api_key || ''),
    models: parseStoredModels(row.models),
    enabled: Number(row.enabled ?? 1) !== 0,
    sortOrder: Number(row.sort_order || 0)
  }))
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
function parsePublicModelId(value: string): { providerId: number; modelId: string } | null {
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
function issueTicket(userId: number, now: number): { value: string; ticket: AiTicket } {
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
function takeMinuteSlot(userId: number, limit: number): boolean {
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

/** 读取某用户某天的已用次数。 */
async function readUsageCount(db: DbClient, userId: number, date: string): Promise<number> {
  const rows = await db.query<{ count: number }>(
    'SELECT count FROM ai_chat_usage WHERE user_id = ? AND usage_date = ?',
    [userId, date]
  )
  // 当天的用量行。
  return Number(rows[0]?.count || 0)
}

/**
 * 读某个账号当天的可用次数。
 *
 * 三态：库里单独设过就用它的（-1 表示不限量），没设过才回落到全局配置。
 */
async function resolveDailyLimit(db: DbClient, userId: number): Promise<number> {
  const rows = await db.query<{ ai_chat_daily_limit: number | null }>(
    'SELECT ai_chat_daily_limit FROM users WHERE id = ?',
    [userId]
  )
  const raw = rows[0] ? rows[0].ai_chat_daily_limit : null
  // 该账号自己的上限；没设过是 null。
  if (raw !== null && raw !== undefined) return Number(raw)
  return getSettingNumber('AI_CHAT_DAILY_FREE_LIMIT')
}

/**
 * 原子占用一次额度。
 *
 * 返回 false 表示已经用满。写成带 `count < ?` 条件的 UPDATE 而不是「先读再写」，
 * 是因为后者在并发下会让多个请求同时看到「还剩 1 次」而一起放行。
 * limit 为负数表示这个账号不限量：照常计数（后台要看得到用量），但不设上限。
 */
async function reserveUsage(db: DbClient, userId: number, date: string, limit: number, ip: string): Promise<boolean> {
  await db.exec(
    'INSERT INTO ai_chat_usage (user_id, usage_date, count, last_ip) VALUES (?, ?, 0, ?) ON CONFLICT(user_id, usage_date) DO NOTHING',
    [userId, date, ip]
  )
  if (limit < 0) {
    await db.exec(
      'UPDATE ai_chat_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ?',
      [ip, userId, date]
    )
    return true
  }
  const result = await db.exec(
    'UPDATE ai_chat_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ? AND count < ?',
    [ip, userId, date, limit]
  )
  return Number(result.affectedRows || 0) > 0
}

/** 上游调用失败时把占用的额度退回去，避免用户为一次失败请求买单。 */
async function releaseUsage(db: DbClient, userId: number, date: string): Promise<void> {
  await db.exec(
    'UPDATE ai_chat_usage SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END WHERE user_id = ? AND usage_date = ?',
    [userId, date]
  )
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
function authenticateSignedRequest(request: Request, response: Response): AiTicket | null {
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

/** 收窄客户端提交的消息数组。 */
function normalizeMessages(raw: unknown): { role: string; content: unknown }[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) return null
  const normalized: { role: string; content: unknown }[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const role = String((item as { role?: unknown }).role || '')
    // 单条消息的角色。
    const content = (item as { content?: unknown }).content
    if (role !== 'user' && role !== 'assistant' && role !== 'system') return null
    if (typeof content !== 'string' && !Array.isArray(content)) return null
    normalized.push({ role, content })
  }
  return normalized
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

      const dailyLimit = await resolveDailyLimit(db, user.id)
      // 这个账号今天的可用次数；负数表示不限量。
      const unlimited = dailyLimit < 0
      // 是否不限量。

      const payload: AiChatConfigPayload = {
        enabled: false,
        reason: '',
        models: usableModels,
        defaultModel: readDefaultModel(chatModels),
        dailyFreeLimit: unlimited ? 0 : dailyLimit,
        usedToday: 0,
        remaining: 0,
        unlimited,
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

      const date = currentUsageDate()
      // 今天的用量日期。
      payload.usedToday = await readUsageCount(db, user.id, date)
      payload.remaining = unlimited ? 0 : Math.max(0, dailyLimit - payload.usedToday)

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
      const usedToday = await readUsageCount(db, user.id, currentUsageDate())
      // 今天的已用次数。
      const dailyLimit = await resolveDailyLimit(db, user.id)
      // 这个账号今天的可用次数；负数表示不限量。
      const unlimited = dailyLimit < 0
      // 是否不限量。
      response.json(ok({
        dailyFreeLimit: unlimited ? 0 : dailyLimit,
        usedToday,
        remaining: unlimited ? 0 : Math.max(0, dailyLimit - usedToday),
        unlimited,
        enabled: getSettingBoolean('AI_CHAT_ENABLED')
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

    const rateLimit = getSettingNumber('AI_CHAT_RATE_LIMIT_PER_MINUTE')
    // 每分钟请求上限。
    if (!takeMinuteSlot(ticket.userId, rateLimit)) {
      response.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试', data: null })
      return
    }

    const date = currentUsageDate()
    // 今天的用量日期。
    const dailyLimit = await resolveDailyLimit(db, ticket.userId)
    // 这个账号今天的可用次数；负数表示后台给开了不限量。
    const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, 512)
    // 经过代理解析后的来源地址链。

    if (!(await reserveUsage(db, ticket.userId, date, dailyLimit, ip))) {
      response.status(429).json({
        code: 429,
        message: `今日免费次数已用完（${dailyLimit} 次），可在插件里改用自备密钥的服务商`,
        data: null
      })
      return
    }

    const model = parsedModel.modelId
    // 真正发给上游的模型名：对外那个复合标识到此为止，不下传给上游。
    const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`
    // 这家服务商自己的对话接口地址。
    const apiKey = provider.apiKey
    // 这家服务商自己的密钥。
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
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          ...readSamplingParams(body)
        }),
        signal: abortController.signal
      })

      if (!upstream.ok || !upstream.body) {
        const detail = await upstream.text().catch(() => '')
        // 上游返回的错误正文。
        await releaseUsage(db, ticket.userId, date)
        reserved = false
        response.status(502).json({
          code: 502,
          message: `上游服务返回异常（HTTP ${upstream.status}）${detail ? '：' + detail.slice(0, 300) : ''}`,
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

      for await (const chunk of upstream.body) {
        response.write(chunk)
      }
      response.end()
    } catch (error) {
      // 用户主动停止不算失败：上游请求已经中断，这一轮不该把额度扣掉。
      const aborted = abortController.signal.aborted || (error instanceof Error && error.name === 'AbortError')
      if (reserved && !response.headersSent) {
        await releaseUsage(db, ticket.userId, date)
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
    const dailyLimit = await resolveDailyLimit(db, ticket.userId)
    // 这个账号今天的可用次数；负数表示后台给开了不限量。
    const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, 512)
    // 经过代理解析后的来源地址链。
    if (!(await reserveUsage(db, ticket.userId, date, dailyLimit, ip))) {
      response.status(429).json({
        code: 429,
        message: `今日免费次数已用完（${dailyLimit} 次），可在插件里改用自备密钥的服务商`,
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
      const upstream = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/images/generations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`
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
      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => '')
        // 上游返回的错误正文。
        await releaseUsage(db, ticket.userId, date)
        response.status(502).json({
          code: 502,
          message: `上游服务返回异常（HTTP ${upstream.status}）${detail ? '：' + detail.slice(0, 300) : ''}`,
          data: null
        })
        return
      }
      const payload = await upstream.json().catch(() => null)
      // 上游响应体。
      const images = extractUpstreamImages(payload)
      // 取出的图片。
      if (!images.length) {
        await releaseUsage(db, ticket.userId, date)
        response.status(502).json({ code: 502, message: '上游没有返回图片', data: null })
        return
      }
      response.json(ok({ images }))
    } catch (error) {
      await releaseUsage(db, ticket.userId, date)
      response.status(502).json({
        code: 502,
        message: `生图失败：${error instanceof Error ? error.message : String(error)}`,
        data: null
      })
    } finally {
      clearTimeout(timer)
    }
  })

  /** 后台：读出全部服务商（密钥只回「配没配」）。 */  app.get('/api/admin/ai-chat/providers', async (request, response, next: NextFunction) => {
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
        api_key: input.apiKey,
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
      await db.exec(
        `UPDATE ai_chat_providers
            SET name = ?, base_url = ?, api_key = ?, models = ?, enabled = ?, sort_order = ?
          WHERE id = ?`,
        [
          input.name,
          (input.baseUrl || existing.baseUrl).replace(/\/+$/, ''),
          input.apiKey || existing.apiKey,
          JSON.stringify(input.models),
          input.enabled ? 1 : 0,
          input.sortOrder,
          id
        ]
      )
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
      let apiKey = String(body.apiKey || '').trim()
      if (Number.isFinite(providerId) && providerId > 0) {
        const saved = (await readProviders(getDb())).find((item) => item.id === providerId)
        // 库里那条服务商。
        if (!saved) {
          response.status(404).json({ code: 404, message: '服务商不存在', data: null })
          return
        }
        baseUrl = baseUrl || saved.baseUrl
        apiKey = apiKey || saved.apiKey
      }
      if (!baseUrl || !apiKey) {
        response.status(400).json({ code: 400, message: '服务地址与密钥尚未配齐，填好之后再拉取', data: null })
        return
      }
      const models = await fetchUpstreamModels(baseUrl, apiKey)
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
      const rows = await db.query<{ user_id: number; count: number; last_ip: string | null; updated_at: string; username: string | null }>(
        `SELECT u.user_id, u.count, u.last_ip, u.updated_at, s.username
           FROM ai_chat_usage u
           LEFT JOIN users s ON s.id = u.user_id
          WHERE u.usage_date = ?
          ORDER BY u.count DESC
          LIMIT 100`,
        [date]
      )
      const items: AiChatUsageRow[] = rows.map((row) => ({
        userId: Number(row.user_id),
        username: row.username || `#${row.user_id}`,
        count: Number(row.count || 0),
        lastIp: row.last_ip || '',
        updatedAt: String(row.updated_at || '')
      }))
      const totalUsed = items.reduce((sum, item) => sum + item.count, 0)
      // 当天总调用次数。
      response.json(ok({
        date,
        items,
        totalUsed,
        userCount: items.length,
        dailyFreeLimit: getSettingNumber('AI_CHAT_DAILY_FREE_LIMIT')
      }))
    } catch (error) {
      next(error)
    }
  })
}
