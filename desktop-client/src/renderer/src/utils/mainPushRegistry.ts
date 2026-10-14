/**
 * onMainPush 的进程内注册表。
 *
 * 为什么放模块级、而不是走 IPC：插件组件和 App.vue（搜索框）跑在**同一个渲染进程**里。
 * 用户在搜索框每敲一个字符，宿主都要同步拿一次插件推来的结果项——走 IPC 就意味着
 * 每个按键都要跨进程等一次回包，输入一快搜索框就卡顿跟不上；直接查这张表调用是纯内存操作。
 * 另外注册表挂在渲染进程的模块上，不会因为某个窗口被销毁而把插件的登记一起弄丢。
 *
 * 一个插件只留一份实现（后注册的覆盖先注册的）：插件被重新挂载时用的是新实例的回调，
 * 旧实例那份必须被顶掉，否则搜索框调的还是已经卸载的组件。
 */

/** 插件推给搜索框的一条结果。 */
export type MainPushItem = {
  /** 该项的稳定标识；用户选中后原样回传给插件的 onSelect。 */
  id: string
  /** 主标题。 */
  title: string
  /** 副标题 / 说明，可省。 */
  description?: string
  /** 图标：http(s) 地址、data URL，或单个字符（宿主按字符渲染成方块图标）。可省。 */
  icon?: string
}

/** 插件注册的推送实现。 */
export type MainPushProvider = (query: string) => MainPushItem[]

/** 插件登记的推送实现，按插件编码索引。 */
const providers = new Map<string, MainPushProvider>()

/** 插件登记的选中处理，按插件编码索引（与 providers 分开存：两者可能只来其一）。 */
const selectHandlers = new Map<string, (id: string) => void>()

/**
 * 单个插件最多推多少条。
 *
 * 与 App.vue 里 buildFeatureCmdMatches 的 `.slice(0, 8)` 对齐：插件结果只是搜索结果的一部分，
 * 一次塞几十条会把插件自己的、宿主原生的结果全挤到看不见的地方，用户反而更难找东西。
 */
const MAX_ITEMS = 8

/** 规范化插件编码；空编码视为未注册。 */
function normalizeCode(pluginCode: string): string {
  return String(pluginCode || '').trim()
}

/**
 * 收窄一条插件结果。
 *
 * 插件是三方代码，返回的形状不可信：可能少字段、可能是 null、字段可能是数字或对象。
 * 宿主只认 id / title 都非空的结果，其余一律丢弃——拿一条没有 id 的结果去回传选中，
 * 插件自己都对不上是第几条。
 */
function narrowMainPushItem(value: unknown): MainPushItem | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  const title = typeof record.title === 'string' ? record.title.trim() : ''
  // 缺 id 或 title：这条结果宿主没法排序、也没法回传，直接丢。
  if (!id || !title) return null
  const item: MainPushItem = { id, title }
  if (record.description != null) item.description = String(record.description)
  if (record.icon != null) item.icon = String(record.icon)
  return item
}

/**
 * 注册一个插件的推送实现；返回注销函数。
 *
 * 注销函数只在「当前登记的仍是本次这份实现」时才真的清掉——插件重挂时新实例已经顶上来，
 * 旧实例卸载时再调一次注销，不能把新实例的登记一起抹掉。
 */
export function registerMainPushProvider(pluginCode: string, provider: MainPushProvider, onSelect?: (id: string) => void): () => void {
  const code = normalizeCode(pluginCode)
  // 没有插件编码就没有可索引的键，注册了也没人查得到，直接给个空操作。
  if (!code) return () => {}
  providers.set(code, provider)
  if (onSelect) {
    selectHandlers.set(code, onSelect)
  } else {
    // 本次没给选中处理：清掉上一份，免得留下一个指向已卸载组件的旧回调。
    selectHandlers.delete(code)
  }
  return () => {
    if (providers.get(code) === provider) providers.delete(code)
    if (onSelect && selectHandlers.get(code) === onSelect) selectHandlers.delete(code)
  }
}

/**
 * 调用某个插件的推送实现，返回收窄后的结果。
 *
 * 异常与错形状一律回空数组：一个坏插件不能让整个搜索框炸掉——搜索框是宿主最核心的入口，
 * 它挂了用户什么都干不了，而这个插件只是众多结果来源之一。
 */
export function collectMainPushItems(pluginCode: string, query: string): MainPushItem[] {
  const code = normalizeCode(pluginCode)
  const provider = providers.get(code)
  // 没注册就没什么可推的。
  if (!provider) return []
  let raw: unknown
  try {
    raw = provider(String(query || ''))
  } catch (error) {
    console.error('[plugin:' + code + '] onMainPush 回调异常', error)
    return []
  }
  if (!Array.isArray(raw)) return []
  const items: MainPushItem[] = []
  for (const entry of raw) {
    const item = narrowMainPushItem(entry)
    if (!item) continue
    items.push(item)
    // 收够了就停：插件推再多也只取前 8 条有效结果。
    if (items.length >= MAX_ITEMS) break
  }
  return items
}

/** 该插件是否注册了推送实现。 */
export function hasMainPushProvider(pluginCode: string): boolean {
  return providers.has(normalizeCode(pluginCode))
}

/** 用户在结果列表里选中了某项，通知对应插件；没注册或抛错都返回 false。 */
export function notifyMainPushSelect(pluginCode: string, id: string): boolean {
  const code = normalizeCode(pluginCode)
  const handler = selectHandlers.get(code)
  // 没登记选中处理：宿主无从通知，如实回 false。
  if (!handler) return false
  try {
    handler(String(id))
    return true
  } catch (error) {
    console.error('[plugin:' + code + '] onMainPush 选中回调异常', error)
    return false
  }
}

/** 注销某个插件的全部登记（插件卸载时调用）。 */
export function unregisterMainPushProvider(pluginCode: string): void {
  const code = normalizeCode(pluginCode)
  providers.delete(code)
  selectHandlers.delete(code)
}
