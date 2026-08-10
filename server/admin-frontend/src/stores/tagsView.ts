import { computed, nextTick, reactive } from 'vue'
import type { RouteMeta } from 'vue-router'

/**
 * 页签状态。
 *
 * 模块级单例，与 session.ts / stores/theme.ts 同一套做法，不引 pinia。
 *
 * 关键设计：keep-alive 的名单是从「打开的页签」派生出来的（见 cachedViews），
 * 不是另立一份。这样关掉页签就等于丢掉它的缓存，不需要额外的清理逻辑，
 * 也不会出现「页签已关但实例还缓存着」的幽灵状态。
 */

/** 一个页签。 */
export type TagView = {
  /** 路由 name。既是页签身份，也是 keep-alive include 的匹配键（组件名必须与之一致）。 */
  name: string
  /** 完整路径，点页签时按它跳转。 */
  fullPath: string
  /** 页签文字。 */
  title: string
  /** 是否缓存。取自路由 meta.keepAlive，页签栏不提供开关。 */
  keepAlive: boolean
  /** 固定页签：不可关闭，closeOthers / closeAll 也留着它。 */
  affix: boolean
}

type TagsViewState = {
  tags: TagView[]
  /**
   * 正在刷新的页签名。
   *
   * 刷新期间把它从 include 里摘掉，KeepAlive 才会 prune 掉那条缓存；
   * 一帧后就恢复，让重建出来的实例继续受缓存管理。
   */
  pendingRefresh: string
  /** fullPath → 序号。递增即可改掉 :key，强制重挂组件。 */
  keySeed: Record<string, number>
}

const state = reactive<TagsViewState>({
  tags: [],
  pendingRefresh: '',
  keySeed: {}
})

/**
 * 打开的页签，按打开顺序。
 *
 * 不用 readonly() 包（session.ts 那样）：readonly 会把元素类型也变成 DeepReadonly，
 * 传给 closeTag / refreshTag 这些收 TagView 的函数就过不了类型检查。
 * 改动一律走下面的导出函数。
 */
export const tags = computed<TagView[]>(() => state.tags)

/** keep-alive 的 include 名单：按组件名匹配，所以各视图必须 defineOptions({ name })。 */
export const cachedViews = computed(() =>
  state.tags.filter((tag) => tag.keepAlive && tag.name !== state.pendingRefresh).map((tag) => tag.name)
)

/** 某个路径当前的挂载 key。刷新时序号变化 → 组件重建。 */
export function viewKey(fullPath: string): string {
  return `${fullPath}#${state.keySeed[fullPath] ?? 0}`
}

/** 能被收进页签的最小路由形状：正常路由与静态路由记录都满足。 */
type TagSource = {
  name?: unknown
  fullPath?: string
  path?: string
  meta?: RouteMeta
}

/**
 * 收录一个页签。
 *
 * 按 name 去重：同一路由带不同参数时只更新 fullPath，不再开一个新页签——
 * 组件实例是按名字缓存的，开两个页签也只有一份缓存，摆两个反而误导。
 */
export function addTag(source: TagSource): void {
  const name = String(source.name || '')
  // 路由 name。没有 name 的路由（如重定向）不进页签。
  if (!name) return
  const meta = source.meta || {}
  // 路由 meta。
  if (!meta.title) return

  const fullPath = source.fullPath || source.path || ''
  // 页签跳转目标。
  const existing = state.tags.find((tag) => tag.name === name)
  // 已有的同名页签。
  if (existing) {
    existing.fullPath = fullPath
    return
  }

  state.tags.push({
    name,
    fullPath,
    title: meta.title,
    keepAlive: Boolean(meta.keepAlive),
    affix: Boolean(meta.affix)
  })
}

/**
 * 关闭一个页签，返回关闭后应当激活的页签。
 *
 * 右邻优先、否则左邻——与浏览器标签页的习惯一致。调用方只在关掉的是当前页时才需要跳转。
 */
export function closeTag(name: string): TagView | null {
  const index = state.tags.findIndex((tag) => tag.name === name)
  // 目标页签下标。
  if (index < 0 || state.tags[index].affix) return null
  state.tags.splice(index, 1)
  return state.tags[index] || state.tags[index - 1] || null
}

/** 关闭除指定页签外的其他页签（固定页签保留）。 */
export function closeOthers(name: string): void {
  state.tags = state.tags.filter((tag) => tag.affix || tag.name === name)
}

/** 关闭所有可关闭的页签，返回剩下的最后一个（通常是固定页签）。 */
export function closeAll(): TagView | null {
  state.tags = state.tags.filter((tag) => tag.affix)
  return state.tags[state.tags.length - 1] || null
}

/**
 * 清空全部页签状态。
 *
 * 退出登录时必须调：tags 是模块级单例，外壳组件卸载它不会跟着消失，
 * 不清的话换账号登进来还挂着上一个人的页签。keySeed 一并清掉，
 * 否则重新登录后首个 key 不是 #0，读日志时容易看岔。
 */
export function resetTags(): void {
  state.tags = []
  state.pendingRefresh = ''
  state.keySeed = {}
}

/**
 * 刷新一个页签。
 *
 * 两步缺一不可：只摘 include 的话，已挂载的那个实例不会被销毁（prune 只清缓存条目），
 * 页面看不出变化；只改 key 的话，旧实例会被换下但仍留在缓存里，下次进来又是旧的。
 */
export async function refreshTag(tag: TagView): Promise<void> {
  state.pendingRefresh = tag.name
  state.keySeed[tag.fullPath] = (state.keySeed[tag.fullPath] ?? 0) + 1
  await nextTick()
  state.pendingRefresh = ''
}
