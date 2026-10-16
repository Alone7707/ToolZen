// 应用状态与业务逻辑(reactive 单例)。
//
// 职责:加载/保存设置与会话;会话增删改选;把用户消息发给模型并流式写入;
// 全部持久化到宿主隔离存储(api.db)。api 不存在时(浏览器预览)自动退 localStorage。

import { reactive } from 'vue'
import { initStorage, loadValue, saveValue, KEYS } from './storage'
import { setToastApi, toast } from './toast'
import { streamChat, AIError, isAbortError } from './providers'
import { buildToolSchema, executeTool, parseToolArguments, DEFAULT_ENABLED_TOOLS, newToolCallId } from './tools'
import { genId, ts, autoTitle, estimateTokens, estimateContextLimit } from './util'
import {
  armPendingHandoff,
  clearPendingHandoff,
  isHandoffError,
  onStreamHandoffCommitted,
  peekHandoff
} from '../../../../../utils/streamHandoff'
// 跨窗口的流交接：分离独立窗口时，正在跑的那一轮要跟着走，不能停在分离那一刻。

const DEFAULTS = { systemPrompt: '', temperature: 0.7, maxTokens: null }
const CONTEXT_WINDOW = 24 // 每次请求携带的最近消息数

/**
 * 一轮提问里最多让模型调用几轮工具。
 *
 * 不设上限的话，模型有可能「抓一个页面、再抓一个、再抓一个」停不下来，
 * 而每一次都要真发一次请求、真花一次额度。到顶之后不再给它工具，让它用手上已有的信息作答。
 */
export const MAX_TOOL_ROUNDS = 5

// 显式标注 any：这份 state 由 JS 推断出来的类型里含 never，宿主模板一引用就会让整份 SFC 的
// 类型声明生成失败（表现为引用方报「找不到模块」），标注成 any 是最省事也最诚实的写法。
export const state = reactive({
  api: null,
  ready: false,
  view: 'chat', // 'chat' | 'settings'
  settings: {
    defaultProviderId: null,
    providers: [],
    defaults: { ...DEFAULTS },
    // 上次用过的模型（{ providerId, modelId }）：新会话接着用它，除非服务商或模型已经没了。
    lastModel: null,
    /**
     * 内置工具的开关（工具名数组）。
     *
     * 存的是「开着哪些」而不是「关掉了哪些」：以后新增工具时，老配置里没有它，
     * 按这里的语义就是没开——想让它默认开就得同时改 DEFAULT_ENABLED_TOOLS 与迁移逻辑，
     * 所以下面 init 里对「从没存过」和「存过空数组」是区别对待的。
     */
    tools: { enabled: [...DEFAULT_ENABLED_TOOLS], configured: false }
  },
  sessions: [],
  activeId: null,
  // 输入框草稿(宿主进入事件会往里追加文本)
  draftText: '',
  draftTick: 0,
  // 待发送的附件(图片 / 文本文件),发送成功后清空
  pendingAttachments: [],
  // 排队待发的消息:生成期间又提交的内容按序排在这里,当前这轮结束后依次发出。
  // 每条形如 { id, sessionId, text, attachments }——附件在入队时就复制一份快照,
  // 之后改输入框或删待发附件都不影响已经排进去的那一条。
  queue: [],
  generating: false,
  generatingSessionId: null,
  abortController: null,
  // 平台内置服务商的可用状态；额度是按**模型**算的，逐条挂在 models 里
  platform: {
    loaded: false,
    enabled: false,
    reason: '',
    // 每项形如 { id, label, kind, dailyFreeLimit, usedToday, remaining, unlimited }。
    models: [],
    defaultModel: ''
  },
  // 登录态:这个插件要求登录才能用,未登录时界面只给登录引导
  account: {
    loggedIn: false
  },
  // 是否已经跑在独立窗口里（由宿主传入的 props 决定）
  detached: false,
  // 这一轮是否已经交给独立窗口了（主进程挂流成功后会通知过来）。收尾逻辑据此收手，
  // 不再落盘、不提醒、也不接着发排队——那条会话的后续内容归独立窗口写。
  handedOff: false,
  // 这个插件的界面此刻是不是挂在窗口上。生成跑在组件之外（store 是模块级的），
  // 组件卸载之后这一轮还会继续跑完，所以「用户还在不在看对话」得靠它来判断。
  mounted: false
})

/** 平台服务商在列表里的固定 id。它不是用户添加的，也不进本地存储。 */
export const PLATFORM_PROVIDER_ID = 'platform_builtin'

let saveTimer = null
let streamTimer = null

function persistNow() {
  if (!state.ready) return
  // 这一轮已经交给独立窗口了：本窗口再落一次盘，只会把对方写下的新进度盖回分离那一刻的快照。
  // 排队的落盘定时器可能正好在交接通知之后才到点，所以这里也必须挡住，不能只在收尾处挡。
  if (state.handedOff) return
  saveValue(KEYS.settings, {
    ...state.settings,
    // 平台服务商不进本地存储：它的可用性由「登录态 + 后台配置」决定，
    // 存下来只会在退出登录后留下一条点不动的幽灵服务商。
    providers: state.settings.providers.filter((item) => item.kind !== 'platform')
  })
  saveValue(KEYS.sessions, state.sessions)
  saveValue(KEYS.active, state.activeId)
}

function persistSoon() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(persistNow, 260)
}

/** 流式期间低频落盘(避免每个 token 都整写)。 */
function persistStreamSoon() {
  if (streamTimer) return
  streamTimer = setTimeout(() => {
    streamTimer = null
    if (state.ready) saveValue(KEYS.sessions, state.sessions)
  }, 200)
}

/** 立即冲刷未落盘数据(组件卸载/退出时调用)。 */
export function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (streamTimer) {
    clearTimeout(streamTimer)
    streamTimer = null
  }
  persistNow()
}

// ---------------- 初始化与持久化 ----------------

export function init(api) {
  if (state.ready) return
  state.api = api || null
  initStorage(api)
  setToastApi(api)

  const stored = loadValue(KEYS.settings, null)
  const settings = stored && typeof stored === 'object' ? stored : {}
  // 老版本存下来的那份里没有 tools 字段：那种情况按「默认全开」处理，
  // 而不是读成空数组把工具全关掉——升级上来的用户不该莫名其妙少一个功能。
  const storedTools = settings.tools && typeof settings.tools === 'object' ? settings.tools : null
  const toolNames = storedTools && Array.isArray(storedTools.enabled) ? storedTools.enabled : null
  state.settings = {
    defaultProviderId: settings.defaultProviderId || null,
    // 过滤掉历史版本可能存下来的平台服务商：它每次都由 syncPlatform 重新注入。
    providers: Array.isArray(settings.providers) ? settings.providers.filter((item) => item && item.kind !== 'platform') : [],
    defaults: { ...DEFAULTS, ...(settings.defaults || {}) },
    // 上次用过的模型；老版本存下来的那份里没有这一项，取不到就是 null（退回默认值那一层）。
    lastModel: settings.lastModel && typeof settings.lastModel === 'object' ? settings.lastModel : null,
    tools: {
      enabled: toolNames ? [...new Set(toolNames.map((item) => String(item || '').trim()).filter(Boolean))] : [...DEFAULT_ENABLED_TOOLS],
      // 有没有被用户动过：没动过时新增的工具自动带上，动过之后就完全按用户的选择来。
      configured: Boolean(storedTools && storedTools.configured)
    }
  }

  state.sessions = Array.isArray(loadValue(KEYS.sessions, null))
    ? loadValue(KEYS.sessions, null)
    : []
  for (const session of state.sessions) {
    if (!Array.isArray(session.messages)) session.messages = []
    if (typeof session.title !== 'string' || !session.title) session.title = '新对话'
    if (typeof session.reasoningEffort !== 'string') session.reasoningEffort = ''
    for (const message of session.messages) {
      if (!Array.isArray(message.toolCalls)) continue
      // 上次退出时正好卡在「工具调用中」：进程已经没了，那次调用不可能再有结果。
      // 留着会永远转圈，标成已停止更诚实，也让重建历史时能把它当成一次失败的结果发出去。
      for (const call of message.toolCalls) {
        if (call && call.status === 'running') {
          call.status = 'error'
          call.error = call.error || '上次退出时这次调用还没结束'
          call.result = call.result || call.error
        }
      }
    }
  }

  const storedActive = loadValue(KEYS.active, null)
  const hasStored = state.sessions.some((s) => s.id === storedActive)
  state.activeId = hasStored ? storedActive : state.sessions.length ? state.sessions[0].id : null

  state.ready = true
  persistNow()
  // 平台配置的同步不在这里做：调用方（插件组件）每次进入都会拉一次，
  // 后台改了模型或额度时用户退出再进来就能看到，不必重启应用。见 AiChatPlugin.vue。
}

/** 依据当前平台状态，把平台服务商放进（或移出）服务商列表。 */
function applyPlatformProvider() {
  const others = state.settings.providers.filter((item) => item.kind !== 'platform')
  // 用户自己添加的服务商。
  if (!state.platform.enabled || !state.platform.models.length) {
    state.settings.providers = others
    // 平台服务商消失时（退出登录 / 后台关掉），把指着它的默认项与会话回落，
    // 否则那些会话会卡在「服务商不存在」上，用户还看不出是为什么。
    if (state.settings.defaultProviderId === PLATFORM_PROVIDER_ID) {
      state.settings.defaultProviderId = others[0] ? others[0].id : null
    }
    for (const session of state.sessions) {
      if (session.providerId !== PLATFORM_PROVIDER_ID) continue
      session.providerId = pickProviderId()
      session.modelId = pickModelId(session.providerId)
    }
    return
  }

  state.settings.providers = [
    {
      id: PLATFORM_PROVIDER_ID,
      name: '平台内置服务',
      kind: 'platform',
      preset: 'platform',
      // 地址与密钥都在服务端，这里刻意留空：插件拿不到，也没有可填的地方。
      baseUrl: '',
      apiKey: '',
      models: state.platform.models.map((item) => ({
        id: item.id,
        label: item.label || item.id,
        // 三种用途都要原样带过来：写成二选一会把生视频模型当成对话模型，
        // 结果就是它在会话的模型下拉里冒出来，选中后上游报一句看不懂的错。
        kind: item.kind === 'image' ? 'image' : item.kind === 'video' ? 'video' : 'chat'
      }))
    },
    ...others
  ]
}

/**
 * 拉取平台服务配置并同步成一个服务商。
 *
 * 未登录时宿主会抛「请先登录账号」，这里按「平台不可用」处理——它不是错误，
 * 而是这个插件对游客的正常状态，界面上会显示登录引导。
 */
export async function syncPlatform() {
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.getAiChatConfig !== 'function') {
    state.platform.loaded = true
    return null
  }
  try {
    const config = await api.getAiChatConfig()
    // 宿主下发的平台配置。
    state.account.loggedIn = Boolean(config.loggedIn)
    state.platform.enabled = Boolean(config.enabled)
    state.platform.reason = String(config.reason || '')
    state.platform.models = Array.isArray(config.models) ? config.models : []
    state.platform.defaultModel = String(config.defaultModel || '')
    state.platform.loaded = true
    applyPlatformProvider()
    return config
  } catch (error) {
    state.platform.loaded = true
    // 能抛到这里的都不是「未登录」——那种情况宿主会正常返回 loggedIn:false，走上面那条路。
    // 所以只在下过一次都没成功过时才标不可用；已经有清单就原样留着：既然每次进插件都会拉一次，
    // 一次网络抖动就把平台服务从界面上抹掉、把正在聊的会话甩到别的服务商上，代价太大了。
    if (!state.platform.models.length) {
      state.platform.enabled = false
      state.platform.reason = error instanceof Error ? error.message : '平台 AI 服务不可用'
      applyPlatformProvider()
    }
    return null
  }
}

/** 只刷今日额度，不动服务商列表（一轮对话结束后调用）。 */
export async function refreshPlatformUsage() {
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.getAiChatUsage !== 'function' || !state.platform.enabled) return
  try {
    const usage = await api.getAiChatUsage()
    // 宿主回的最新额度；按模型整份替换。
    if (!Array.isArray(usage.models)) return
    const before = state.platform.models.map((item) => item.id).join('|')
    // 换之前的模型清单指纹。
    state.platform.models = usage.models
    // 后台在这期间加减过模型时，服务商里的清单也要跟着变；只比对 id，
    // 单纯是次数变了就别去重建服务商对象，那会让选择器无谓地重渲染。
    if (state.platform.models.map((item) => item.id).join('|') !== before) applyPlatformProvider()
  } catch {
    /* 额度刷新失败不该打断对话，下一次同步会补上 */
  }
}

// 应用固定默认参数(用户不可改):温度与最大输出 Token 使用内置默认值。
export const FIXED_TEMPERATURE = 0.7
export const FIXED_MAX_TOKENS = 4096

export function sessionParams() {
  return {
    systemPrompt: state.settings.defaults.systemPrompt || '',
    temperature: FIXED_TEMPERATURE,
    maxTokens: FIXED_MAX_TOKENS,
    reasoningEffort: ''
  }
}

// ---------------- 查询 ----------------

export function getSession(id) {
  return state.sessions.find((s) => s.id === id) || null
}

export function getActive() {
  return getSession(state.activeId)
}

export function providerById(id) {
  return state.settings.providers.find((p) => p.id === id) || null
}

/** 某会话当前真实使用的 provider / model;返回 { provider, model } 或 null。 */
export function activeModelOf(session) {
  if (!session) return null
  const provider = providerById(session.providerId)
  if (!provider) return null
  let model = provider.models.find((m) => m.id === session.modelId)
  if (!model) {
    // 选中的模型没了（后台下架、或刚点了刷新）：换一个还在的。
    // 生图与生视频模型都不算数——拿它们开会话，上游一定报错，和 pickModelId 保持同一套口径。
    model = provider.models.filter(isChatModel)[0] || null
    session.modelId = model ? model.id : null
  }
  return { provider, model }
}

export function isGenerating(id) {
  return state.generating && state.generatingSessionId === id
}

/**
 * 估算当前会话的上下文用量(粗略)。统计口径与实际请求一致:
 * 系统提示词 + 最近 CONTEXT_WINDOW 条有效消息(不含报错/被截断的助手消息),
 * 以及工具调用的参数与结果——那些也是真占上下文的,不数进去圆环会一直显示得很宽松。
 * 返回 { used, limit, percent, over, systemTokens, messageTokens, messageCount, remaining }。
 */
export function contextStats(session) {
  if (!session) {
    return { used: 0, limit: 128000, percent: 0, over: false, systemTokens: 0, messageTokens: 0, messageCount: 0, remaining: 128000 }
  }
  // 上限优先级:网关 /models 给出的 contextLength → 模型名推断
  const provider = providerById(session.providerId)
  const model = provider ? provider.models.find((m) => m.id === session.modelId) : null
  const declared = model && Number(model.contextLength)
  const limit = Number.isFinite(declared) && declared > 0 ? declared : estimateContextLimit(session.modelId)
  const valid = session.messages.filter((m) => {
    if (m.role !== 'user' && m.role !== 'assistant') return false
    const hasCalls = Array.isArray(m.toolCalls) && m.toolCalls.length > 0
    if (!String(m.content || '').trim() && !hasCalls) return false
    if (m.role === 'assistant' && (m.error || m.stopped)) return false
    return true
  })
  const counted = valid.slice(-CONTEXT_WINDOW)
  const systemTokens = estimateTokens(session.systemPrompt || '')
  let messageTokens = 0
  for (const m of counted) {
    messageTokens += estimateTokens(m.content) + 4 // +4 近似每条消息的角色/结构开销
    for (const call of m.toolCalls || []) {
      // 一次工具往返在请求里是「助手消息 + 一条 tool 结果」两条,所以额外再加一份结构开销。
      messageTokens += estimateTokens(call.arguments) + estimateTokens(call.result) + 4
    }
  }
  const used = systemTokens + messageTokens
  const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0
  return {
    used,
    limit,
    percent,
    over: used > limit,
    systemTokens,
    messageTokens,
    messageCount: counted.length,
    remaining: Math.max(0, limit - used)
  }
}

// ---------------- 会话操作 ----------------

function pickProviderId() {
  // 上次用过的服务商还在，就接着用它：每回新建会话都退回平台、得重选一遍太烦。
  const last = state.settings.lastModel
  if (last && last.providerId && providerById(last.providerId)) return last.providerId
  // 平台服务商排在列表最前且登录即得，新会话优先用它：进来就能问，不必先去配一个自己的。
  const platform = state.settings.providers.find((p) => p.kind === 'platform')
  if (platform) return platform.id
  const def = state.settings.defaultProviderId
  if (def && providerById(def)) return def
  return state.settings.providers[0] ? state.settings.providers[0].id : null
}

/**
 * 新会话用哪个模型。三层，越靠前越优先：
 *   1. 上次用过的那个——用户刚选过，新建会话就该接着用，除非它或它的服务商已经没了；
 *   2. 后台给平台服务商设的默认模型（服务端算好放在 state.platform.defaultModel 里）；
 *   3. 第一个对话模型。
 *
 * 生图与生视频模型一律排除：两者走的都是另一条上游路径，拿去当会话模型一开口就报错。
 * 服务端算默认模型时也是这么滤的，客户端这份清单里各类是混在一起的，不能直接取第一个。
 * 自建服务商的模型没有 kind，会被全部保留。
 */
function pickModelId(providerId) {
  const provider = providerById(providerId)
  if (!provider) return null
  const chatModels = provider.models.filter(isChatModel)
  // 这个服务商名下能用来对话的模型。
  if (!chatModels.length) return null
  const last = state.settings.lastModel
  // 上次用过的那个模型。
  if (last && last.providerId === providerId && last.modelId) {
    const remembered = chatModels.find((item) => item.id === last.modelId)
    if (remembered) return remembered.id
  }
  if (provider.kind === 'platform' && state.platform.defaultModel) {
    const preferred = chatModels.find((item) => item.id === state.platform.defaultModel)
    // 后台指定的默认模型；被下架或停用时这里就对不上，往下走。
    if (preferred) return preferred.id
  }
  return chatModels[0].id
}

export function createSession() {
  const params = sessionParams()
  const providerId = pickProviderId()
  const session = {
    id: genId('s'),
    title: '新对话',
    createdAt: ts(),
    updatedAt: ts(),
    providerId,
    modelId: pickModelId(providerId),
    systemPrompt: params.systemPrompt,
    temperature: params.temperature,
    maxTokens: params.maxTokens,
    reasoningEffort: params.reasoningEffort || '',
    messages: []
  }
  state.sessions.unshift(session)
  state.activeId = session.id
  state.view = 'chat'
  persistSoon()
  // 返回响应式代理,便于调用方继续修改(原始对象不参与响应式追踪)
  return state.sessions[0]
}

/** 保证存在一个活动会话(没有则新建)。 */
export function ensureSession() {
  let session = getActive()
  if (!session) session = createSession()
  return session
}

export function selectSession(id) {
  if (!getSession(id)) return
  state.activeId = id
  state.view = 'chat'
  saveValue(KEYS.active, id)
}

export function removeSession(id) {
  const index = state.sessions.findIndex((s) => s.id === id)
  if (index === -1) return false
  if (state.generating && state.generatingSessionId === id) return false
  state.sessions.splice(index, 1)
  // 会话都没了，排在它名下的消息一并撤掉，免得轮到时才发现发不出去。
  for (let i = state.queue.length - 1; i >= 0; i -= 1) {
    if (state.queue[i].sessionId === id) state.queue.splice(i, 1)
  }
  if (state.activeId === id) {
    state.activeId = state.sessions.length ? state.sessions[0].id : null
  }
  persistSoon()
  return true
}

export function renameSession(id, title) {
  const session = getSession(id)
  if (!session) return
  session.title = String(title || '').trim().slice(0, 40) || '新对话'
  persistSoon()
}

export function clearSessionMessages(id) {
  const session = getSession(id)
  if (!session || (state.generating && state.generatingSessionId === id)) return false
  session.messages = []
  session.updatedAt = ts()
  persistSoon()
  return true
}

export function setSessionProvider(session, providerId) {
  if (!session) return
  session.providerId = providerId || null
  const provider = providerById(providerId)
  const stillThere = provider && provider.models.some((m) => m.id === session.modelId)
  session.modelId = provider ? (stillThere ? session.modelId : provider.models[0]?.id || null) : null
  persistSoon()
}

export function setSessionModel(session, modelId) {
  if (!session) return
  session.modelId = modelId || null
  session.updatedAt = ts()
  // 用户选过的模型记下来，下次新建会话接着用它（见 pickModelId）。
  if (session.modelId && session.providerId) {
    state.settings.lastModel = { providerId: session.providerId, modelId: session.modelId }
  }
  persistSoon()
}

export function setSessionParams(session, partial) {
  if (!session) return
  // 温度与最大输出 Token 由应用固定默认,仅系统提示词可改
  if (partial && typeof partial.systemPrompt === 'string') session.systemPrompt = partial.systemPrompt
  session.updatedAt = ts()
  persistSoon()
}

/** 设置本会话的推理强度('' 表示不指定,交由模型默认;支持 low/medium/high)。 */
export function setSessionReasoning(session, value) {
  if (!session) return
  session.reasoningEffort = value && ['low', 'medium', 'high'].includes(value) ? value : ''
  session.updatedAt = ts()
  persistSoon()
}

export function pushDraftText(text) {
  if (!text) return
  state.draftText = state.draftText ? `${state.draftText.replace(/\s+$/, '')}\n${text}` : text
  state.draftTick += 1
  state.view = 'chat'
}

// ---------------- 待发送附件 ----------------
// 附件形如:
//   图片:{ kind:'image', name, mime, size, dataUrl }
//   文本:{ kind:'text',  name, mime, size, text }

export const MAX_ATTACHMENTS = 4
/** 排队待发的消息条数上限:再多就不像「接着说的话」,而像在灌任务。 */
export const MAX_QUEUED_MESSAGES = 5
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_TEXT_BYTES = 200 * 1024

/** 附件大小是否超限;返回错误文案或 null。 */
export function attachmentError(attachment) {
  if (attachment.kind === 'image' && attachment.size > MAX_IMAGE_BYTES) {
    return `图片「${attachment.name}」超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB 限制`
  }
  if (attachment.kind === 'text' && attachment.size > MAX_TEXT_BYTES) {
    return `文件「${attachment.name}」超过 ${Math.round(MAX_TEXT_BYTES / 1024)}KB 限制`
  }
  return null
}

/** 添加一个待发送附件。返回 null 表示成功,否则返回错误文案。 */
export function addPendingAttachment(attachment) {
  if (!attachment) return '附件无效'
  if (state.pendingAttachments.length >= MAX_ATTACHMENTS) {
    return `最多只能添加 ${MAX_ATTACHMENTS} 个附件`
  }
  const error = attachmentError(attachment)
  if (error) return error
  const duplicated = state.pendingAttachments.some(
    (a) => a.name === attachment.name && a.size === attachment.size
  )
  if (duplicated) return `「${attachment.name}」已在附件列表中`
  state.pendingAttachments.push(attachment)
  return null
}

export function removePendingAttachment(index) {
  if (index >= 0 && index < state.pendingAttachments.length) {
    state.pendingAttachments.splice(index, 1)
  }
}

export function clearPendingAttachments() {
  state.pendingAttachments.splice(0)
}

// ---------------- 视图 ----------------

export function goChat() {
  state.view = 'chat'
}

/** 切到生图面板。 */
export function goImage() {
  state.view = 'image'
}

/** 切到生视频面板。 */
export function goVideo() {
  state.view = 'video'
}

/** 平台配置里的生视频模型；没有就返回空数组，界面据此决定要不要给入口。 */
export function videoModels() {
  return state.platform.models.filter((item) => item.kind === 'video')
}

/** 能用来对话的模型：生图与生视频都不是对话模型，两者都要排掉。 */
function isChatModel(item) {
  return item.kind !== 'image' && item.kind !== 'video'
}

/** 平台配置里的生图模型；没有就返回空数组，界面据此决定要不要给入口。 */
export function imageModels() {
  return state.platform.models.filter((item) => item.kind === 'image')
}

/**
 * 查某个平台模型今天的额度。
 *
 * 额度是按模型算的，界面上要显示的是「当前选中的这个模型」还剩几次，而不是一个总数。
 * 传进来的可以是会话里的 modelId；不是平台模型（用户自备服务商的）就返回 null，
 * 调用方据此不显示额度——那条路花的是用户自己的钱，不受这里限制。
 */
export function platformModelStat(modelId) {
  const id = String(modelId || '')
  // 要查的模型标识。
  if (!id) return null
  return state.platform.models.find((item) => item.id === id) || null
}

/** 这个平台模型今天是不是已经用完了。非平台模型永远返回 false。 */
export function platformModelExhausted(modelId) {
  const stat = platformModelStat(modelId)
  // 该模型的额度。
  if (!stat || stat.unlimited) return false
  return stat.dailyFreeLimit >= 0 && stat.remaining <= 0
}

/** 把一个模型的额度写成一行短文案，给按钮旁边的角标用。 */
export function platformQuotaLabel(modelId) {
  const stat = platformModelStat(modelId)
  // 该模型的额度。
  if (!stat) return ''
  if (stat.unlimited) return '无限量'
  return `剩余 ${stat.remaining}/${stat.dailyFreeLimit}`
}

export function goSettings() {
  state.view = 'settings'
}

// ---------------- 设置操作 ----------------

/** 规范化服务商:清理 model / baseUrl。返回 provider。 */
function normalizeProvider(provider) {
  provider.baseUrl = String(provider.baseUrl || '').trim()
  // 密钥清单：去空白与重复，保持用户填写的顺序（顺序就是轮询顺序）。
  const keys = []
  const seenKeys = new Set()
  for (const item of Array.isArray(provider.apiKeys) ? provider.apiKeys : []) {
    const key = String(item || '').replace(/[\s\u200b-\u200f\ufeff]/g, '')
    if (!key || seenKeys.has(key)) continue
    seenKeys.add(key)
    keys.push(key)
  }
  // 老数据只有单个 apiKey 时补进清单，两处始终一致。
  const single = String(provider.apiKey || '').replace(/[\s\u200b-\u200f\ufeff]/g, '')
  if (single && !seenKeys.has(single)) {
    seenKeys.add(single)
    keys.push(single)
  }
  provider.apiKeys = keys
  // apiKey 保留「第一把」的语义：老代码路径与展示都读它。
  provider.apiKey = keys[0] || ''
  provider.name = String(provider.name || '').trim()
  provider.headers = (provider.headers || []).filter((h) => String(h.key || '').trim())
  const seen = new Set()
  provider.models = (provider.models || [])
    .map((m) => {
      const id = String(m.id || '').trim()
      if (!id) return null
      const key = id.toLowerCase()
      if (seen.has(key)) return null
      seen.add(key)
      const entry = { id, label: String(m.label || '').trim() || id }
      // 保留能力元数据(来自网关 /models 或后续手动标注)
      if (m.vision === true || m.vision === false) entry.vision = m.vision
      if (m.reasoning === true || m.reasoning === false) entry.reasoning = m.reasoning
      const ctx = Number(m.contextLength)
      if (Number.isFinite(ctx) && ctx > 0) entry.contextLength = ctx
      const maxOut = Number(m.maxOutput)
      if (Number.isFinite(maxOut) && maxOut > 0) entry.maxOutput = maxOut
      return entry
    })
    .filter(Boolean)
  return provider
}

/** 保存(新增或更新)一个服务商,返回其 id。 */
export function saveProvider(provider) {
  const draft = normalizeProvider({ ...provider })
  const list = state.settings.providers
  const existingIndex = list.findIndex((p) => p.id === draft.id)
  if (existingIndex >= 0) {
    list[existingIndex] = { ...list[existingIndex], ...draft }
  } else {
    draft.id = draft.id || genId('p')
    list.push(draft)
  }
  // 保证存在一个默认服务商
  const def = state.settings.defaultProviderId
  if (!def || !providerById(def)) state.settings.defaultProviderId = draft.id
  persistSoon()
  return draft.id
}

export function removeProvider(id) {
  const index = state.settings.providers.findIndex((p) => p.id === id)
  if (index === -1) return false
  state.settings.providers.splice(index, 1)
  if (state.settings.defaultProviderId === id) {
    state.settings.defaultProviderId = state.settings.providers[0]?.id || null
  }
  persistSoon()
  return true
}

export function setDefaultProvider(id) {
  if (id && !providerById(id)) return
  state.settings.defaultProviderId = id || null
  persistSoon()
}

export function updateDefaults(partial) {
  const d = state.settings.defaults
  if (partial && typeof partial.systemPrompt === 'string') d.systemPrompt = partial.systemPrompt
  persistSoon()
}

// ---------------- 内置工具 ----------------

/** 当前开启的工具名清单。 */
export function enabledTools() {
  return Array.isArray(state.settings.tools.enabled) ? state.settings.tools.enabled : []
}

/** 某个工具此刻是不是开着。 */
export function isToolEnabled(name) {
  return enabledTools().includes(String(name || ''))
}

/** 开关一个工具。用户动过之后就记下 configured，新增工具不再自动打开。 */
export function toggleTool(name, enabled) {
  const key = String(name || '').trim()
  if (!key) return
  const list = new Set(enabledTools())
  if (enabled) list.add(key)
  else list.delete(key)
  state.settings.tools.enabled = [...list]
  state.settings.tools.configured = true
  persistSoon()
}

/**
 * 组一份这次请求要带给模型的工具清单。
 *
 * 传了 round 且已经到上限时返回空数组：模型看不到工具就不会再调，
 * 只能拿手上已有的信息作答——比强行打断它自然得多。
 */
function toolsForRequest(round) {
  if (round >= MAX_TOOL_ROUNDS) return []
  const enabled = enabledTools()
  if (!enabled.length) return []
  return buildToolSchema(enabled)
}

// ---------------- 发送与生成 ----------------

/**
 * 构造请求历史:跳过带错误 / 被截断的助手消息,只取最近 N 条,再展开成协议认得的消息序列。
 *
 * 展开这一步是工具调用必需的:会话里一次工具往返存成「一条带 toolCalls 的助手消息」,
 * 但发出去必须是「助手消息(含 tool_calls) + 一条 role=tool 的结果消息」两条,
 * 而且 tool 消息要紧跟在它对应的助手消息之后——顺序错了上游会直接报参数错误。
 */
function contextMessages(session) {
  const valid = session.messages.filter((m) => {
    if (m.role !== 'user' && m.role !== 'assistant') return false
    const hasText = Boolean(String(m.content || '').trim())
    const hasFiles = Array.isArray(m.attachments) && m.attachments.length > 0
    // 只调了工具、还没写出正文的助手消息也是有效历史（正文可能整轮都是空的）。
    const hasCalls = Array.isArray(m.toolCalls) && m.toolCalls.length > 0
    if (!hasText && !hasFiles && !hasCalls) return false
    if (m.role === 'assistant' && (m.error || m.stopped)) return false
    return true
  })
  const sliced = valid.slice(-CONTEXT_WINDOW)
  const out = []
  for (const m of sliced) {
    if (m.role !== 'assistant') {
      out.push(m)
      continue
    }
    const calls = Array.isArray(m.toolCalls) ? m.toolCalls : []
    // 只有已经跑完的调用才能进历史：还在跑的那条没有结果，发出去上游会拒。
    const settled = calls.filter((call) => call && call.id && (call.status === 'ok' || call.status === 'error'))
    const text = String(m.content || '')
    if (!text.trim() && !settled.length && !(m.attachments || []).length) continue
    out.push({
      role: 'assistant',
      content: m.content,
      attachments: m.attachments,
      toolCalls: settled.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments }))
    })
    for (const call of settled) {
      out.push({
        role: 'tool',
        toolCallId: call.id,
        toolName: call.name,
        // 失败也是结果：模型要知道「这个地址打不开」，才可能换一条路。
        content: String(call.result || '') || '（工具没有返回内容）'
      })
    }
  }
  return out
}

function pushAssistantMessage(session, extra) {
  session.messages.push({ role: 'assistant', content: '', ts: ts(), ...extra })
  // 必须返回“读回来的响应式代理”,否则后续流式追加内容不会触发视图更新
  // (表现为:等待很久,生成结束后才一次性显示全部内容)。
  return session.messages[session.messages.length - 1]
}

/** 生成回复(需已存在最后一条用户消息)。 */
async function generate(session) {
  if (!session) return

  // 在生成前定位服务商与模型
  const resolved = activeModelOf(session)
  if (!resolved) {
    pushAssistantMessage(session, {
      error: '还没有可用的服务商与模型。请先到右上角「设置」添加服务商并填写 API Key。'
    })
    session.updatedAt = ts()
    persistNow()
    return
  }
  const { provider, model } = resolved
  const modelId = session.modelId
  const fromLabel = `${provider.name} · ${model ? model.label || model.id : modelId || '模型'}`

  // 让本轮提问也标注所用模型(重新生成时会更新为当前模型)
  for (let i = session.messages.length - 1; i >= 0; i -= 1) {
    const m = session.messages[i]
    if (m.role === 'user') {
      m.from = fromLabel
      break
    }
  }

  const assistant = pushAssistantMessage(session, { from: fromLabel })
  await runGeneration(session, assistant, resolved)
}

/**
 * 跑一轮流式生成：增量写进 assistant，并负责收尾（落盘 / 提醒 / 接着发排队）。
 *
 * 首次发送（generate）与分离交接后的接续（resumeGeneration）共用这一段——两者的差别只在
 * 「占位的助手消息是新建的还是沿用老窗口落盘的那条」，流本身的跑法完全一样。
 *
 * 这里是 function calling 的循环所在：模型要求调用工具时，先把调用记进当前这条助手消息、
 * 执行完把结果也挂在同一个调用对象上，然后再发一次请求——`contextMessages` 会把这条消息
 * 展开成「助手消息(含 tool_calls) + 若干条 role=tool 的结果」，模型于是看得到工具返回了什么。
 *
 * 每一轮工具往返单独占一条助手消息（而不是全往同一条里追加）：一轮里模型说的话在工具调用
 * **之前**，下一轮说的话在工具结果**之后**，塞进同一条消息会让重建出来的历史把后说的话
 * 排到工具调用前面，模型会以为自己早就答完了。
 */
async function runGeneration(session, assistant, resolved) {
  const { provider, model } = resolved
  const modelId = session.modelId
  const fromLabel = assistant.from

  const controller = new AbortController()
  state.generating = true
  state.generatingSessionId = session.id
  state.abortController = controller
  session.updatedAt = ts()
  persistNow()

  // 本轮正在填充的那条助手消息；每跑完一轮工具往返就换一条新的。
  let current = assistant
  // 已经跑过的工具往返轮数。
  let rounds = 0
  // 最后一轮的结束原因，用来判断有没有被输出上限截断。
  let finishReason = ''
  // 工具轮里有没有真的调过工具（决定收尾时要不要把空占位回收掉）。
  let usedTools = false

  try {
    for (;;) {
      // 每一轮都重新取一次历史：上一轮的工具调用与结果刚写进会话，这一轮要带上。
      const history = contextMessages(session)
      // 到上限之后不再给工具，模型只能拿手上已有的信息作答——比强行打断它自然。
      const tools = toolsForRequest(rounds)
      // 本轮模型要求调用的工具。
      let pendingCalls = []

      await streamChat({
        provider,
        modelId,
        systemPrompt: session.systemPrompt,
        messages: history,
        temperature: Number.isFinite(session.temperature) ? session.temperature : undefined,
        // 不传输出上限:推理模型的思考也计入该上限,固定 4096 会让思考吃满、
        // 正文没有余量(官方 curl 同样不传)。Anthropic 需要 max_tokens,
        // 由协议层给默认值(4096);其它协议交由服务商默认。
        maxTokens: null,
        reasoningEffort: session.reasoningEffort || undefined,
        tools,
        onToolCalls: (calls) => {
          pendingCalls = calls
        },
        signal: controller.signal,
        onDelta: (delta) => {
          current.content += delta
          persistStreamSoon()
        },
        // 推理模型的思考过程(DeepSeek/SiliconFlow 的 reasoning_content、Anthropic thinking、Gemini thought)
        onReasoning: (delta) => {
          current.reasoning = (current.reasoning || '') + delta
          persistStreamSoon()
        },
        onFinish: (reason) => {
          finishReason = String(reason || '')
        },
        onRetry: (attempt, max, error) => {
          const reason = error && error.status ? `HTTP ${error.status}` : '网络异常'
          toast(`请求失败(${reason}),正在自动重试 ${attempt}/${max}…`, 2500)
        }
      })

      if (!pendingCalls.length) break
      // 硬上限兜底：到顶之后即便模型还在幻觉式地要工具（这一轮已经没给它工具清单了），
      // 也不再有下一轮——否则这里会一直转下去，每转一圈都真发一次请求。
      if (rounds >= MAX_TOOL_ROUNDS) break

      // 把这一轮要调的工具体现在界面上：先落成「调用中」，再逐个跑。
      current.toolCalls = pendingCalls.map((call) => ({
        id: String(call.id || '') || newToolCallId(),
        name: String(call.name || ''),
        arguments: String(call.arguments || '{}'),
        status: 'running',
        result: '',
        error: ''
      }))
      usedTools = true
      rounds += 1
      session.updatedAt = ts()
      persistNow()

      for (const call of current.toolCalls) {
        if (controller.signal.aborted) throw Object.assign(new Error('已停止生成'), { name: 'AbortError' })
        let outcome
        try {
          const args = parseToolArguments(call.arguments)
          outcome = await executeTool(call.name, args, { signal: controller.signal, api: state.api })
        } catch (error) {
          // 参数解析失败之类：也当成一次失败的调用回报给模型，而不是让整轮对话崩掉。
          outcome = { ok: false, text: error && error.message ? error.message : String(error) }
        }
        call.status = outcome && outcome.ok ? 'ok' : 'error'
        call.result = String((outcome && outcome.text) || '')
        call.error = call.status === 'error' ? call.result : ''
        session.updatedAt = ts()
        persistNow()
      }

      // 给下一轮开一条新的助手消息：这轮的调用与结果已经写完，接着让模型往下说。
      // （到上限时这一轮不再带工具，模型只能拿手上已有的信息作答。）
      current = pushAssistantMessage(session, { from: fromLabel })
    }

    const truncated = /length|max[_-]?tokens?/i.test(finishReason)
    if (!current.content && current.reasoning) {
      current.error = truncated
        ? '输出被截断:思考过程已占满服务商允许的输出长度,没有余量给出正式回答。可点「重新生成」再试、换个输出上限更大的模型,或改用非推理模型。'
        : '模型只返回了思考内容,没有正式回答(该模型或网关可能只回传思考字段)。可点「重新生成」再试,或更换模型。'
      if (truncated) current.truncated = true
    } else if (!current.content) {
      // 收尾那一轮空手而归：如果前面调过工具，说清是「工具跑完了但没给结论」，
      // 直接甩一句「模型没有返回内容」会让人以为是模型坏了。
      current.error = usedTools
        ? `工具已经跑完(${rounds} 轮),但模型没有给出最终回答。可点「重新生成」再试,或换个支持工具调用的模型。`
        : '模型没有返回内容,请检查模型名称是否有效、是否支持该请求参数。'
    } else if (truncated) {
      // 有正文但被截断:提示但不当作错误
      current.truncated = true
    }
  } catch (error) {
    if (isAbortError(error)) {
      current.stopped = true
      // 正在跑的那次调用要标成已停止：不然界面上会留一个永远转圈的「调用中」。
      for (const call of current.toolCalls || []) {
        if (call.status === 'running') {
          call.status = 'error'
          call.error = '已停止'
          call.result = '已停止'
        }
      }
    } else if (isHandoffError(error)) {
      // 这一轮已经交给独立窗口了（见 resumeGeneration 那一侧），这里什么都不做：
      // 不是失败、也不是用户按的停止，标任何一个都会被独立窗口重放的内容盖成矛盾状态。
    } else {
      current.error = error instanceof AIError ? error.message : String(error && error.message ? error.message : error)
    }
  } finally {
    state.generating = false
    state.generatingSessionId = null
    state.abortController = null
    if (state.handedOff) {
      // 这一轮连同整个插件状态都已经交给独立窗口：本窗口不再落盘、不提醒、也不接着发排队。
      // 否则两个窗口会同时往同一份 localStorage 上写，把对方的内容盖掉。
      state.handedOff = false
      resetForHandoff()
      return
    }
    session.updatedAt = ts()
    // 空占位回收：从尾部往前，把「既没正文、也没思考、也没工具调用、也没错误」的助手消息去掉。
    // 工具轮会新开消息，所以不能只看最后一条。
    while (session.messages.length) {
      const tail = session.messages[session.messages.length - 1]
      if (!tail || tail.role !== 'assistant') break
      const hasCalls = Array.isArray(tail.toolCalls) && tail.toolCalls.length > 0
      if (tail.content || tail.reasoning || tail.error || tail.stopped || hasCalls) break
      session.messages.pop()
    }
    persistNow()
    // 走平台服务商的那一轮会扣掉一次额度，结束后把剩余次数拉回来；
    // 自备密钥的请求不占额度，也就不必为此多打一次接口。
    if (provider.kind === 'platform') void refreshPlatformUsage()
    // 先看这轮要不要提醒：得赶在排队被取走之前问，否则「后面还有没有要说的」就看不出来了。
    // 提醒取最后一条助手消息（可能是收尾那轮，也可能是最后一条带工具调用的）。
    void notifyRoundFinished(session, session.messages[session.messages.length - 1])
    // 本轮结束，接着发排队的下一条（没排队就什么都不做）。
    void drainQueuedMessages()
  }
}

/**
 * 分离交接：本窗口正在跑的这一轮已经交给独立窗口，本窗口就此收手。
 *
 * 只清内存、不落盘：这条会话的后续内容归独立窗口写，这里再写一次只会把对方的内容盖回旧快照。
 * 把 ready 置回 false，下次进入插件时 init 会重新从存储里读一遍，看到的正是独立窗口写下的进度。
 */
function resetForHandoff() {
  state.ready = false
  state.sessions = []
  state.activeId = null
  state.queue = []
  state.draftText = ''
  state.pendingAttachments = []
  state.mounted = false
}

/**
 * 接着独立窗口那边已经在跑的那条流继续（分离交接的接收侧）。
 *
 * 主进程那条流并没有断，只是换了个窗口推：它会把这条流已经推过的分块**从头重放**一遍，
 * 再把后续增量推过来。所以这里要把占位的那条助手消息清空重来，而不是往后追加——
 * 否则分离前的那半句会出现两遍。
 */
export async function resumeGeneration(handoff) {
  if (state.generating) return false
  if (!handoff || !handoff.id) return false
  // 武装待接续的流：下面 streamChat 起流时会消费它，改成挂回那条流而不是重发一次请求。
  if (!armPendingHandoff(handoff)) return false
  // 老窗口还没发出去的排队消息一起接过来，等这一轮结束由收尾逻辑接着发。
  if (Array.isArray(handoff.queue)) state.queue = handoff.queue.map((item) => ({ ...item }))

  const session = getSession(handoff.sessionId) || getSession(state.activeId)
  if (!session) {
    clearPendingHandoff()
    return false
  }
  const assistant = session.messages[session.messages.length - 1]
  if (!assistant || assistant.role !== 'assistant') {
    clearPendingHandoff()
    return false
  }
  const resolved = activeModelOf(session)
  if (!resolved) {
    clearPendingHandoff()
    return false
  }
  const { provider, model } = resolved
  // 清空占位：重放会把这轮已经输出过的内容重新吐一遍，留着就是双份。
  assistant.content = ''
  assistant.reasoning = ''
  assistant.error = ''
  assistant.stopped = false
  assistant.truncated = false
  // 工具调用也要一并清掉：重放会把这一轮的调用重新推来，旧的留着会和新的一起显示成两次调用。
  // （上一轮已经跑完的工具调用挂在更早的消息上，不受影响，历史重建时照常带上。）
  assistant.toolCalls = []
  assistant.from = `${provider.name} · ${model ? model.label || model.id : session.modelId || '模型'}`
  state.activeId = session.id
  await runGeneration(session, assistant, resolved)
  return true
}

/**
 * 一轮回复结束时，用户不在看这个插件的话就发一条系统通知。
 *
 * 「不在看」有三种情形，都会在这里被兜住：独立窗口被最小化或压在别的应用后面、主窗体
 * 已经收起（快捷键唤出用完就隐了）、以及主窗体还在前台但用户已经点回启动器页面——
 * 最后这种窗口本身仍是激活的，得靠插件自己的挂载状态才发现，所以两件事都要问。
 *
 * 用户自己按「停止」结束的那轮不发：那是他按的，他知道。正常结束与失败都报一句，报的内容
 * 分别是回复开头与错误信息，正是「回来就知道值不值得再看一眼」的那句话。
 * 排队里还有没发的也不发：一次排了五条，离开的人会连吃五条系统通知，等最后一条说完再提醒。
 */
async function notifyRoundFinished(session, assistant) {
  const api = state.api
  if (!api || typeof api.isWindowActive !== 'function' || typeof api.showNotification !== 'function') return
  // 自己按停止结束的那轮不用提醒。
  if (!assistant || assistant.stopped) return
  // 既没内容也没错误的空轮（占位已被回收）同样没什么可说的。
  if (!assistant.content && !assistant.error) return
  // 后面还有排队的：这会儿提醒一次、那条说完再提醒一次，等于同一批消息弹两次。
  if (state.queue.length) return
  // 插件已经不在这个窗口里显示（用户回到启动器页面），窗口再激活也不是在看对话。
  const stillLooking = state.mounted && await safeIsWindowActive(api)
  if (stillLooking) return
  const preview = String(assistant.content || '').replace(/\s+/g, ' ').trim()
  const body = assistant.error
    ? `回复失败：${String(assistant.error).slice(0, 80)}`
    : `回复已生成：${preview.slice(0, 60) || '（无正文）'}`
  try {
    await api.showNotification({ title: session && session.title ? session.title : 'AI 对话', body })
  } catch {
    // 通知发不出去不影响对话本身。
  }
}

/** 问宿主窗口是不是激活的；问不到就当作「在看着」，宁可少打扰一次。 */
async function safeIsWindowActive(api) {
  try {
    return Boolean(await api.isWindowActive())
  } catch {
    return true
  }
}

/**
 * 把一条用户消息写进指定会话(同步落库,不发起请求)。
 *
 * 拆出这一步是为了让输入框能「发送即清空」:内容在这一刻就已经是会话的一部分了,
 * 而请求要流式跑很久,不该拿它当清空输入框的前提。返回 false 表示这次发送无效
 * (正在生成 / 没内容 / 会话不存在),调用方据此决定要不要清输入框。
 */
function appendUserMessage(sessionId, rawText, attachments) {
  if (state.generating) return false
  const text = String(rawText || '').trim()
  const files = Array.isArray(attachments) ? attachments.filter(Boolean) : []
  if (!text && !files.length) return false
  const session = getSession(sessionId)
  if (!session) return false

  // 记录这条提问当时选中的模型(中途切模型时,历史消息仍能看到各自用的模型)
  const resolved = activeModelOf(session)
  const fromLabel = resolved
    ? `${resolved.provider.name} · ${resolved.model ? resolved.model.label || resolved.model.id : session.modelId || '模型'}`
    : ''

  const message = { role: 'user', content: text, ts: ts(), from: fromLabel }
  if (files.length) message.attachments = files.map((a) => ({ ...a }))
  session.messages.push(message)
  if (!session.title || session.title === '新对话') {
    session.title = autoTitle(text || files[0]?.name || '附件')
  }
  session.updatedAt = ts()
  persistNow()
  return true
}

/** 在指定会话发送一条用户消息(可带附件)并等待模型回复。正在生成时忽略。 */
export async function sendIn(sessionId, rawText, attachments) {
  if (!appendUserMessage(sessionId, rawText, attachments)) return false
  await generate(getSession(sessionId))
  return true
}

/** 停止当前生成。 */
export function stopGenerating() {
  if (state.abortController) state.abortController.abort()
}

// 主进程挂流成功后会通知过来：那一刻本窗口这条流已经归独立窗口了，这一轮就此收手。
onStreamHandoffCommitted(() => {
  state.handedOff = true
  // 这一轮要是已经跑完了（收尾早于交接通知），就不会再走收尾那段，这里直接把状态交出去；
  // 否则 handedOff 会一直挂着，本窗口从此再也不落盘。
  if (!state.generating) {
    state.handedOff = false
    resetForHandoff()
  }
})

/**
 * 组一份「分离时要带走什么」。
 *
 * 除了输入框草稿，还要把两样东西交给独立窗口：
 *  - 正在跑的那条流的 id —— 主进程据此把流改推到新窗口，回答不会停在分离那一刻；
 *  - 还没发出去的排队消息 —— 不带走等于把用户已经提交的内容跟着这个窗口一起丢掉。
 *
 * 没有在跑的流就返回 null（没生成时分离走的是老路子，只带草稿）。
 */
export function detachHandoff() {
  const stream = peekHandoff()
  // 本窗口正在消费的那条流。
  if (!stream) return null
  return {
    kind: stream.kind,
    id: stream.id,
    sessionId: state.activeId || '',
    queue: state.queue.map((item) => ({ ...item }))
  }
}

/**
 * 从某条助手消息处重新生成:删掉它之前所属对话的尾部(该助手及其后),回到它前面那条
 * 用户消息,再请求一次。仅在助手消息处于最后位置且有 error 时界面会展示按钮。
 */
export async function regenerateFromAssistant(sessionId, assistantIndex) {
  if (state.generating) return false
  const session = getSession(sessionId)
  if (!session) return false
  const target = session.messages[assistantIndex]
  if (!target || target.role !== 'assistant') return false

  // 从目标往前的最近一条用户消息(包含)
  let userIndex = -1
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    if (session.messages[i].role === 'user') {
      userIndex = i
      break
    }
  }
  if (userIndex < 0) return false
  session.messages.splice(userIndex + 1)
  session.updatedAt = ts()
  persistNow()
  await generate(session)
  return true
}

/**
 * 发送当前输入框文本与待发送附件(供 ChatView 调用)。
 *
 * 清空输入框与附件必须发生在 await generate 之前:消息已经进会话了,长回复期间
 * 输入框还留着刚发出去的内容,看着像没发出去,也会挡住接着写下一句。
 * (旧代码写成 await sendIn 之后再清,等于等整段回复结束才清。)
 *
 * 正在生成时这一条改为「入队」:输入框照样立刻清空,内容等当前这轮结束后自动发出,
 * 排队顺序就是提交顺序。返回 { ok, queued } 让界面知道是直接发出还是排上了队。
 */
export async function sendDraft() {
  const text = state.draftText
  const files = state.pendingAttachments.slice()
  const session = ensureSession()
  if (!String(text || '').trim() && !files.length) return { ok: false, queued: false }
  if (state.generating) {
    if (state.queue.length >= MAX_QUEUED_MESSAGES) return { ok: false, queued: false, full: true }
    state.queue.push({
      id: genId('q'),
      sessionId: session.id,
      text,
      // 附件快照:入队之后再改输入区,排队的这条不受影响。
      attachments: files.map((item) => ({ ...item }))
    })
    // 与直接发送一致:提交那一刻就把输入框与附件收走。
    state.draftText = ''
    clearPendingAttachments()
    return { ok: true, queued: true }
  }
  if (!appendUserMessage(session.id, text, files)) return { ok: false, queued: false }
  // 入列成功:立刻收走输入框与待发附件,不等模型回完。
  state.draftText = ''
  clearPendingAttachments()
  await generate(session)
  return { ok: true, queued: false }
}

/** 撤掉一条还没发出的排队消息。 */
export function removeQueuedDraft(index) {
  if (index >= 0 && index < state.queue.length) state.queue.splice(index, 1)
}

/**
 * 调整排队里的先后(界面上下拖动排序用)。
 *
 * 队伍次序就是发送次序,所以这里换位置等于改发送顺序;越界与原地不动都直接忽略。
 */
export function moveQueuedDraft(fromIndex, toIndex) {
  if (fromIndex === toIndex) return false
  if (fromIndex < 0 || fromIndex >= state.queue.length) return false
  if (toIndex < 0 || toIndex >= state.queue.length) return false
  const [moved] = state.queue.splice(fromIndex, 1)
  // 被挪动的那条。
  state.queue.splice(toIndex, 0, moved)
  return true
}

/**
 * 把排队里的一条取回输入框继续改(界面上的「修改」)。
 *
 * 取回是原子的:附件放不下、与输入区已有附件重名这类情况一律原样不动队伍——用户点了「修改」
 * 反而把排队的这条弄丢是最糟的结果,宁可不改并说明原因。输入区已有正文时接在后面另起一行,
 * 不覆盖用户正在写的东西(与 pushDraftText 同一套做法)。
 */
export function editQueuedDraft(index) {
  const item = state.queue[index]
  if (!item) return { ok: false, reason: 'missing' }
  const files = Array.isArray(item.attachments) ? item.attachments : []
  if (state.pendingAttachments.length + files.length > MAX_ATTACHMENTS) {
    return { ok: false, reason: 'attachments-full' }
  }
  const duplicated = files.find((file) => state.pendingAttachments.some(
    (pending) => pending.name === file.name && pending.size === file.size
  ))
  // 输入区里已经有了的附件:再放一份进去就成了重复附件。
  if (duplicated) return { ok: false, reason: 'attachment-duplicated', name: duplicated.name }
  state.queue.splice(index, 1)
  files.forEach((file) => state.pendingAttachments.push({ ...file }))
  const text = String(item.text || '')
  if (text) {
    state.draftText = state.draftText ? `${state.draftText.replace(/\s+$/, '')}\n${text}` : text
  }
  // 界面靠 draftTick 重新聚焦输入框并重算高度。
  state.draftTick += 1
  state.view = 'chat'
  return { ok: true }
}

/**
 * 插话:把排队里的这一条提到最前,并打断当前这轮回答,让它立刻发出去。
 *
 * 实现上就是「挪到队首 + abort 当前生成」:生成收尾时本来就会把队首发出去,所以不必另建一条
 * 发送路径,次序也天然正确——原本排在它前面/后面的条目依然按各自的位置等在它后面。
 */
export function interjectQueuedDraft(index) {
  const item = state.queue[index]
  if (!item) return { ok: false, reason: 'missing' }
  const [moved] = state.queue.splice(index, 1)
  state.queue.unshift(moved)
  if (state.generating) {
    // 打断当前回答;abort 之后收尾里会自动把队首(刚提到最前的这条)发出去。
    stopGenerating()
    return { ok: true, interrupted: true }
  }
  // 没在生成(队伍里理论上不该有东西):按普通发送走,把它发出去。
  void drainQueuedMessages()
  return { ok: true, interrupted: false }
}

/**
 * 把排队里的下一条发出去(仅供一轮生成结束后调用)。
 *
 * 按入队顺序先进先出,每条发回它当初入队的那个会话——入队之后用户可能已经切到别的会话
 * 去了。会话已经不存在就跳过它接着看下一条,免得一条废记录把整条队伍堵死。
 */
async function drainQueuedMessages() {
  if (state.generating) return
  const next = state.queue.shift()
  if (!next) return
  const session = getSession(next.sessionId)
  if (!session) {
    void drainQueuedMessages()
    return
  }
  if (!appendUserMessage(session.id, next.text, next.attachments)) {
    // 理论上到不了这里（上面刚确认过没在生成、会话也还在）；真到了就把它放回队首，
    // 别让用户已经提交的消息凭空消失。
    state.queue.unshift(next)
    return
  }
  await generate(session)
}
