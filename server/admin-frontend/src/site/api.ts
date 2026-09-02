import type { AppRelease, StorePlugin } from './types'
import type { SiteSettings } from './settings'

/**
 * 官网的接口访问层。
 *
 * 与 src/api.ts 同一套做法：原生 fetch、单个 request 收口、手动解 { code, message, data } 信封。
 * 但官网**没有登录态**，所以去掉了令牌读写与 401 回调那一整套——官网只调 /api/app/* 下的公开接口。
 *
 * 路径一律写相对的 /api/…：生产是同源（Express 同时托管官网与接口），
 * dev 靠 vite.site.config.ts 里的代理，两边都不需要配置基址。
 */

/** 带 HTTP 状态码的接口错误。与 src/api.ts 的同名类同形。 */
export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

/**
 * 发一个 GET 请求并解出信封里的 data。
 *
 * 只做 GET：官网不写任何数据。
 */
async function get<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { Accept: 'application/json' } })
  // HTTP 响应。
  const text = await response.text()
  // 原始响应体。空体时 JSON.parse 会抛，所以先取文本再判空。
  const payload = text ? JSON.parse(text) : null
  // 解析后的信封。
  if (!response.ok) {
    throw new ApiError(response.status, payload?.message || `请求失败（${response.status}）`)
  }
  return payload?.data as T
}

/**
 * 读官网文案配置。
 *
 * 只有 vite dev 会用到：生产环境 Express 已经把同一份配置注入 window.__SITE__，
 * 再 fetch 一次纯属多一个往返。见 src/site/main.ts 里的判断。
 */
export async function fetchSiteSettings(): Promise<Partial<SiteSettings>> {
  const data = await get<{ settings: Partial<SiteSettings> }>('/api/app/site')
  // 公开配置快照。
  return data?.settings || {}
}

/**
 * 读三平台两架构的最新可下载版本。
 *
 * 这个接口不在服务端「免加载数据库快照」的豁免名单里，库不可用时会返回 503。
 * 调用方必须能接住空结果并展示「暂未发布」，不能把页面卡在加载态。
 */
export async function fetchReleases(): Promise<AppRelease[]> {
  const data = await get<AppRelease[]>('/api/app/releases')
  // 发布目录。
  return Array.isArray(data) ? data : []
}

/**
 * 读插件商店目录（官方种子 ∪ 已发布的第三方插件）。
 *
 * 与 fetchReleases 同一份契约：这条路由也不在服务端「免加载数据库快照」的豁免名单里，
 * 库不可用时返回 503。**调用方必须吞掉失败**——插件页上官方那四个是静态写死的，
 * 接口挂了只是少了社区插件那一段，页面本身仍然完整，不能因此弹错或卡在加载态。
 */
export async function fetchStorePlugins(): Promise<StorePlugin[]> {
  const data = await get<StorePlugin[]>('/api/store/plugins')
  // 插件目录。
  return Array.isArray(data) ? data : []
}
