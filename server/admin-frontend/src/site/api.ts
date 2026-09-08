import type { AppRelease, StorePlugin } from './types'
import type { SiteSettings } from './settings'
import { resolveApiUrl } from '../api'

/**
 * 官网的接口访问层。
 *
 * 与 src/api.ts 同一套做法：原生 fetch、单个 request 收口、手动解 { code, message, data } 信封。
 * 但官网**没有登录态**，所以去掉了令牌读写与 401 回调那一整套——官网只调用公开 API。
 *
 * 路径一律写相对的 /api/…：生产与开发都通过同源或 Vite 代理访问服务端。
 * 前后端分开部署时使用 VITE_API_BASE_URL 指向 API 服务。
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
  const response = await fetch(resolveApiUrl(path), { headers: { Accept: 'application/json' } })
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
 * 应用启动时请求一次，后台修改后刷新页面即可获得最新值。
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
  return Array.isArray(data)
    ? data.map((item) => ({ ...item, downloadUrl: item.downloadUrl ? resolveApiUrl(item.downloadUrl) : null }))
    : []
}

/**
 * 读插件商店目录（官方与已发布的社区插件）。
 *
 * 与 fetchReleases 同一份契约：数据库不可用时返回 503，页面负责展示空目录状态。
 */
export async function fetchStorePlugins(): Promise<StorePlugin[]> {
  const data = await get<StorePlugin[]>('/api/store/plugins')
  // 插件目录。
  return Array.isArray(data) ? data : []
}
