import type {
  AppRelease,
  AdminPermission,
  AppReleaseDraft,
  BackupsInfo,
  BatchStatusResult,
  ClientLogReportDetail,
  ClientLogReportsResponse,
  CreateBackupResult,
  DeletedUser,
  DeveloperApplicationReviewResult,
  DeveloperApplicationsResponse,
  DeveloperGuide,
  DevPlugin,
  DashboardData,
  FeedbackDetailResponse,
  FeedbackListResponse,
  FeedbackStatus,
  GithubReleaseSummary,
  ImportedAppRelease,
  LoginLogsResponse,
  LogsResponse,
  LoginCaptcha,
  LoginCaptchaTicket,
  PluginCategory,
  PermissionAdministrator,
  PermissionsConfig,
  PruneAppReleasesResult,
  SaveSettingsResult,
  SqliteAdminRow,
  SqliteAdminRows,
  SqliteAdminTables,
  SqliteAdminValue,
  StorePluginCuration,
  SystemInfo,
  UserProfile,
  UserRole
} from './types'

/**
 * 后台接口客户端。
 *
 * 不引 axios：只用到 fetch 能力，少一个依赖少一份打包体积。
 * 默认使用相对 /api；前后端分开部署时可通过 VITE_API_BASE_URL 指定 API 地址。
 */

const TOKEN_KEY = 'toolzen_admin_token'
// 令牌存储键。与客户端的键分开，避免同域下互相覆盖。
const defaultProductionApiBaseUrl = 'https://api.toolzen.top'
// 生产环境 API 默认地址，避免前端未注入 VITE_API_BASE_URL 时误请求官网域名。
const legacyFrontendBaseUrls = new Set([
  'https://toolzen.top',
  'https://www.toolzen.top',
  'http://toolzen.top',
  'http://www.toolzen.top'
])
// 旧版官网地址，统一迁移到 API 域名。

/** 读取本地令牌。 */
export function getToken(): string {
  const currentToken = localStorage.getItem(TOKEN_KEY)
  // ToolZen 当前令牌。
  return currentToken || ''
}

/** 写入本地令牌。 */
export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token)
}

/** 清除本地令牌。 */
export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY)
}

/** 接口错误：带上 HTTP 状态码，供调用方区分 401/403。 */
export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** 令牌失效时的回调，由路由层注册（此处不 import router，避免循环依赖）。 */
let onUnauthorized: (() => void) | null = null

/** 把接口路径解析为当前部署对应的 API 地址。 */
export function resolveApiUrl(path: string): string {
  const configuredBaseUrl = String(import.meta.env.VITE_API_BASE_URL || '').trim()
  // 构建环境显式配置的 API 根地址。
  const rawBaseUrl = configuredBaseUrl || (import.meta.env.PROD ? defaultProductionApiBaseUrl : '')
  // 当前环境待规范化的 API 根地址。
  const trimmedBaseUrl = rawBaseUrl.replace(/\/+$/, '')
  // 去掉尾部斜杠后的地址。
  const baseUrl = legacyFrontendBaseUrls.has(trimmedBaseUrl) ? defaultProductionApiBaseUrl : trimmedBaseUrl
  // 旧官网地址迁移后的 API 根地址。
  if (/^https?:\/\//i.test(path)) return path
  return baseUrl + (path.startsWith('/') ? path : '/' + path)
}

/** 注册 401 处理器。 */
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler
}

/** 拆信封：统一处理 401 清票与错误文案。 */
async function readEnvelope<T>(response: Response): Promise<T> {
  const text = await response.text()
  // 响应文本。
  const payload = text ? JSON.parse(text) : null
  // 解析后的信封 { code, message, data }。

  if (response.status === 401) {
    clearToken()
    onUnauthorized?.()
    throw new ApiError(401, payload?.message || '登录已过期，请重新登录')
  }
  if (!response.ok) {
    throw new ApiError(response.status, payload?.message || `请求失败（${response.status}）`)
  }
  return payload?.data as T
}

/** 统一请求：注入令牌、拆信封、401 时清票并回调。 */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  // 请求头。
  const token = getToken()
  // 当前令牌。
  if (token) headers.Authorization = 'Bearer ' + token

  const response = await fetch(resolveApiUrl(path), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  // HTTP 响应。

  return readEnvelope<T>(response)
}

/** 上传插件包这类原始二进制请求：包体直接是 zip 字节，信封处理与 request 完全一致。 */
async function requestBinary<T>(method: string, path: string, body: ArrayBuffer): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/zip' }
  // 请求头。
  const token = getToken()
  // 当前令牌。
  if (token) headers.Authorization = 'Bearer ' + token

  const response = await fetch(resolveApiUrl(path), { method, headers, body })
  // HTTP 响应。

  return readEnvelope<T>(response)
}

/** 拉取后台登录的滑块验证码题面。关闭时返回 { enabled: false }。 */
export async function fetchLoginCaptcha(): Promise<LoginCaptcha> {
  return request('GET', '/api/admin/auth/captcha')
}

/** 提交滑块位置判题，通过则拿到一次性通行票。 */
export async function verifyLoginCaptcha(input: { id: string; x: number; duration: number; points: number }): Promise<LoginCaptchaTicket> {
  return request('POST', '/api/admin/auth/captcha/verify', input)
}

/** 登录后台，返回令牌与用户资料。开启滑块验证码时必须先判题拿通行票。 */
export async function login(username: string, password: string, captchaToken?: string): Promise<{ token: string; userInfo: UserProfile }> {
  return request('POST', '/api/admin/auth/login', { username, password, captchaToken })
}

/** 读取当前后台登录者资料（用于刷新页面后恢复会话）。 */
export async function fetchProfile(): Promise<UserProfile> {
  return request('GET', '/api/admin/auth/profile')
}

/** 读取 SQLite 全部业务数据表摘要。 */
export async function fetchSqliteTables(): Promise<SqliteAdminTables> {
  return request('GET', '/api/admin/sqlite/tables')
}

/** 分页读取指定 SQLite 业务表的数据与字段结构。 */
export async function fetchSqliteRows(
  table: string,
  options: { limit: number; offset: number; keyword: string; sortBy?: string; sortOrder?: 'asc' | 'desc' }
): Promise<SqliteAdminRows> {
  const query = new URLSearchParams({
    limit: String(options.limit),
    offset: String(options.offset),
    keyword: options.keyword,
    sortBy: options.sortBy || '',
    sortOrder: options.sortOrder || 'desc'
  })
  // SQLite 表分页查询参数。
  return request('GET', `/api/admin/sqlite/tables/${encodeURIComponent(table)}/rows?${query.toString()}`)
}

/** 向指定 SQLite 业务表新增一行。 */
export async function createSqliteRow(
  table: string,
  values: Record<string, SqliteAdminValue>
): Promise<SqliteAdminRow> {
  return request('POST', `/api/admin/sqlite/tables/${encodeURIComponent(table)}/rows`, { values })
}

/** 按主键修改指定 SQLite 业务表的一行。 */
export async function updateSqliteRow(
  table: string,
  key: Record<string, SqliteAdminValue>,
  values: Record<string, SqliteAdminValue>
): Promise<SqliteAdminRow> {
  return request('PUT', `/api/admin/sqlite/tables/${encodeURIComponent(table)}/rows`, { key, values })
}

/** 按主键删除指定 SQLite 业务表的一行。 */
export async function deleteSqliteRow(
  table: string,
  key: Record<string, SqliteAdminValue>
): Promise<SqliteAdminRow> {
  return request('DELETE', `/api/admin/sqlite/tables/${encodeURIComponent(table)}/rows`, { key })
}

/** 读取后台概览聚合数据。 */
export async function fetchDashboard(): Promise<DashboardData> {
  return request('GET', '/api/admin/dashboard')
}

/** 读取当前发布的插件开发指南。 */
export async function fetchDeveloperGuide(): Promise<DeveloperGuide> {
  return request('GET', '/api/admin/developer-guide')
}

/** 发布插件开发指南 Markdown 正文。 */
export async function saveDeveloperGuide(content: string): Promise<DeveloperGuide> {
  return request('PUT', '/api/admin/developer-guide', { content })
}

/** 读取插件开发者申请列表。status 省略或传 all 表示不筛选。 */
export async function fetchDeveloperApplications(status = 'all'): Promise<DeveloperApplicationsResponse> {
  return request('GET', `/api/admin/developer-applications?status=${encodeURIComponent(status)}`)
}

/**
 * 审核一条插件开发者申请。
 *
 * 通过时服务端会顺带把申请人设为插件开发者（admin / founder 保持原角色不动），
 * 所以这里不需要再调一次 updateUserRole。
 */
export async function reviewDeveloperApplication(
  id: number,
  decision: 'approved' | 'rejected',
  note: string
): Promise<DeveloperApplicationReviewResult> {
  return request('POST', `/api/admin/developer-applications/${id}/review`, { decision, note })
}

/** 意见反馈列表的筛选参数。status / type 传 all 或省略表示不筛选。 */
export type FeedbackQuery = {
  status?: string
  type?: string
  keyword?: string
  /** 只看后台未读。 */
  unreadOnly?: boolean
  limit?: number
  offset?: number
}

/** 读取意见反馈列表（分页）。 */
export async function fetchFeedbackList(query: FeedbackQuery = {}): Promise<FeedbackListResponse> {
  const { unreadOnly, ...rest } = query
  // 除未读开关以外的筛选条件。
  // 未读开关服务端认的是 unread=1；buildQuery 会把 false 整个丢掉，所以这里显式转成 1。
  return request('GET', `/api/admin/feedback${buildQuery({ ...rest, unread: unreadOnly ? 1 : undefined })}`)
}

/** 读取一条反馈的完整对话；服务端会顺带清掉这条的后台未读标记。 */
export async function fetchFeedbackDetail(id: number): Promise<FeedbackDetailResponse> {
  return request('GET', `/api/admin/feedback/${id}`)
}

/**
 * 回复一条反馈。
 *
 * status 省略时服务端落到「已回复」；传 resolved / closed 可以在回复的同时收尾，
 * 省掉再调一次 updateFeedbackStatus。服务端会给提交人发一封邮件通知。
 */
export async function replyFeedback(
  id: number,
  content: string,
  status?: Extract<FeedbackStatus, 'replied' | 'resolved' | 'closed'>
): Promise<FeedbackDetailResponse> {
  return request('POST', `/api/admin/feedback/${id}/replies`, { content, status })
}

/** 只改状态，不产生对话内容。这条路不发邮件。 */
export async function updateFeedbackStatus(id: number, status: FeedbackStatus): Promise<FeedbackDetailResponse> {
  return request('PUT', `/api/admin/feedback/${id}/status`, { status })
}

/** 删除一条反馈及其全部回复。 */
export async function deleteFeedback(id: number): Promise<{ id: number }> {
  return request('DELETE', `/api/admin/feedback/${id}`)
}

/** 读取权限定义与管理员授权状态（仅创始人）。 */
export async function fetchPermissionsConfig(): Promise<PermissionsConfig> {
  return request('GET', '/api/admin/permissions')
}

/** 保存管理员自定义权限；null 表示恢复默认权限。 */
export async function updateAdminPermissions(
  id: number,
  permissions: AdminPermission[] | null
): Promise<PermissionAdministrator> {
  return request('PUT', `/api/admin/users/${id}/permissions`, { permissions })
}

/**
 * 改自己的资料。
 *
 * 与管理员那条 updateUser 是两个接口：这条不需要管理员权限，也改不到别人，
 * 服务端从令牌里取当前用户，请求体里没有 id 可填。email 传空串是清空。
 */
export async function updateOwnProfile(payload: {
  nickname?: string
  email?: string
  avatar?: string | null
}): Promise<UserProfile> {
  return request('PUT', '/api/user/profile', payload)
}

/**
 * 改自己的密码。
 *
 * 要验原密码——令牌可能是从别人手上的浏览器里捡到的，改密不能只凭它。
 * 改完旧令牌仍然有效（服务端不维护黑名单），所以本次登录不会掉。
 */
export async function updateOwnPassword(oldPassword: string, newPassword: string): Promise<boolean> {
  return request('PUT', '/api/user/password', { oldPassword, newPassword })
}

/**
 * 上传头像，返回图床上的地址。
 *
 * 图床令牌只在服务端，所以走服务端转发而不是浏览器直连图床。
 * 传 base64 而不是 FormData：服务端这个接口收的是 JSON（它自己再拼 multipart 发给图床）。
 * 拿到 url 之后还要再调一次 updateOwnProfile 才算存下来——上传与落库是两步，
 * 中间失败的话头像已经在图床上了，但库里没变，重试一次即可，不会留下半截状态。
 */
export async function uploadAvatar(file: File): Promise<{ url: string; src: string }> {
  const dataBase64 = await readFileAsBase64(file)
  // 去掉 data URL 前缀的 base64 内容。
  return request('POST', '/api/avatar/upload', { dataBase64, mimeType: file.type, fileName: file.name })
}

/** 把文件读成纯 base64（不含 data URL 前缀）。 */
function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    // 文件读取器。
    reader.onload = () => resolve(String(reader.result || '').split(',').pop() || '')
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

/** 用户列表（管理员）。 */
export async function fetchUsers(): Promise<UserProfile[]> {
  return request('GET', '/api/admin/users')
}

/** 修改用户角色（管理员）。 */
export async function updateUserRole(id: number, role: UserRole): Promise<UserProfile> {
  return request('PUT', `/api/admin/users/${id}/role`, { role })
}

/** 启用/禁用用户（管理员）。status=1 正常，0 禁用后无法登录。 */
export async function updateUserStatus(id: number, status: 0 | 1): Promise<UserProfile> {
  return request('PUT', `/api/admin/users/${id}/status`, { status })
}

/**
 * 新建账号（管理员）。
 *
 * 角色只能给 user / developer：管理员必须建号后再单独授予，那条路上才有创始人独占的闸门。
 */
export async function createUser(payload: {
  username: string
  password: string
  nickname?: string
  email?: string
  role?: Extract<UserRole, 'user' | 'developer'>
}): Promise<UserProfile> {
  return request('POST', '/api/admin/users', payload)
}

/**
 * 修改用户资料（管理员）。
 *
 * 只传要改的字段，未传的服务端保持原值；password 留空表示不重置。
 * 角色与状态不走这里，各有专门接口。
 */
export async function updateUser(
  id: number,
  payload: { nickname?: string; email?: string; password?: string; aiChatDailyLimit?: number | null }
): Promise<UserProfile> {
  return request('PUT', `/api/admin/users/${id}`, payload)
}

/**
 * 批量启用 / 禁用账号（管理员）。
 *
 * 服务端跳过创始人与自己而不是整批报错，跳过的名单在 skipped 里带原因回来，照原样展示即可。
 */
export async function updateUsersStatus(ids: number[], status: 0 | 1): Promise<BatchStatusResult> {
  return request('PUT', '/api/admin/users/batch/status', { ids, status })
}

/**
 * 删除账号（管理员）。
 *
 * 软删除：账号进回收站，名下数据一行不动，可以恢复。对方手上未过期的 token 立即失效。
 */
export async function deleteUser(id: number): Promise<{ id: number; username: string }> {
  return request('DELETE', `/api/admin/users/${id}`)
}

/** 回收站列表（管理员）。这些账号不在常规列表里。 */
export async function fetchDeletedUsers(): Promise<{ total: number; items: DeletedUser[] }> {
  return request('GET', '/api/admin/users/deleted')
}

/** 从回收站恢复账号（管理员）。 */
export async function restoreUser(id: number): Promise<{ id: number }> {
  return request('POST', `/api/admin/users/${id}/restore`)
}

/** 彻底删除回收站里的账号（创始人）。不可撤销，会连带清掉对方的插件与设置。 */
export async function purgeUser(id: number): Promise<{ id: number }> {
  return request('DELETE', `/api/admin/users/${id}/purge`)
}

/**
 * 导出用户 CSV。
 *
 * 与 downloadBackup 同理走不了 request()：回的是文件而不是 JSON 信封，
 * 也不能把令牌拼进 URL 换一个 <a href>。拿到 Blob 后用 saveBlobAsFile 存盘。
 */
export async function downloadUsersCsv(): Promise<Blob> {
  const headers: Record<string, string> = {}
  // 请求头。GET 没有请求体，不设 Content-Type。
  const token = getToken()
  // 当前令牌。
  if (token) headers.Authorization = 'Bearer ' + token

  const response = await fetch(resolveApiUrl('/api/admin/users/export'), { headers })
  // HTTP 响应。

  if (!response.ok) {
    const text = await response.text()
    // 错误响应体，失败分支才是 JSON。
    let reason = `导出失败（${response.status}）`
    // 提示文案。
    try {
      reason = (JSON.parse(text) as { message?: string })?.message || reason
    } catch {
      /* 反代插进来的错误页不是 JSON，用状态码兜底 */
    }
    if (response.status === 401) {
      clearToken()
      onUnauthorized?.()
    }
    throw new ApiError(response.status, reason)
  }

  return response.blob()
}

/** 把筛选条件拼成查询串，空值不占位。 */
function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams()
  // 查询串构造器。
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '' || value === false) continue
    search.set(key, String(value))
  }
  const text = search.toString()
  // 序列化结果。
  return text ? `?${text}` : ''
}

/** 审计类接口通用的筛选参数。 */
export type AuditQuery = {
  userId?: number
  type?: string
  keyword?: string
  limit?: number
  offset?: number
}

/** 全站操作日志（管理员）。 */
export async function fetchLogs(query: AuditQuery = {}): Promise<LogsResponse> {
  return request('GET', `/api/admin/logs${buildQuery(query)}`)
}

/** 清空操作日志（管理员）。不传 userId 即全量清空。 */
export async function clearLogs(userId?: number): Promise<{ removed: number }> {
  return request('DELETE', `/api/admin/logs${buildQuery({ userId })}`)
}

/** 登录日志的筛选参数。status 用字符串是为了区分「只看失败」（'0'）与「不过滤」（undefined）。 */
export type LoginLogQuery = {
  userId?: number
  username?: string
  status?: '0' | '1'
  keyword?: string
  limit?: number
  offset?: number
}

/** 登录日志（管理员）。成功与失败都记，失败的账号可能并不存在。 */
export async function fetchLoginLogs(query: LoginLogQuery = {}): Promise<LoginLogsResponse> {
  return request('GET', `/api/admin/login-logs${buildQuery(query)}`)
}

/** 客户端日志上报列表。 */
export type ClientLogReportQuery = {
  userId?: number
  keyword?: string
  limit?: number
  offset?: number
}

/** 分页读取客户端日志上报记录。 */
export async function fetchClientLogReports(query: ClientLogReportQuery = {}): Promise<ClientLogReportsResponse> {
  return request('GET', `/api/admin/client-log-reports${buildQuery(query)}`)
}

/** 读取单次客户端日志上报详情。 */
export async function fetchClientLogReport(id: number): Promise<ClientLogReportDetail> {
  return request('GET', `/api/admin/client-log-reports/${encodeURIComponent(id)}`)
}

/** 插件列表。管理员可见全部，其余只见自己的。 */
export async function fetchPlugins(): Promise<DevPlugin[]> {
  return request('GET', '/api/dev/plugins')
}

/**
 * 商店分类（公开接口）。
 *
 * 分类在「系统设置 - 插件商店」里配，这里读的是当前生效的那一份：后台的运营属性下拉、
 * 客户端与官网的筛选 pill 都跟着它走。连不上时调用方自己回落到内置四类，不要把页面卡住。
 */
export async function fetchStoreCategories(): Promise<string[]> {
  const result = await request<{ categories: string[] }>('GET', '/api/store/categories')
  return Array.isArray(result?.categories) ? result.categories : []
}

/** 插件包上传的包体：整个 zip 的原始字节。 */
export type PluginPackageZip = ArrayBuffer

/** 开发者上传自己的插件包（zip），上传后进入草稿状态。 */
export async function uploadDeveloperPluginPackage(code: string, zip: PluginPackageZip): Promise<DevPlugin> {
  return requestBinary('POST', `/api/dev/plugins/${encodeURIComponent(code)}/package`, zip)
}

/** 开发者把草稿提交审核。 */
export async function submitPlugin(code: string): Promise<DevPlugin> {
  return request('POST', `/api/dev/plugins/${encodeURIComponent(code)}/submit`)
}

/** 管理员上传官方远程插件包（zip）并直接发布，可原子设置平台推荐。 */
export async function uploadOfficialPluginPackage(code: string, zip: PluginPackageZip, featured: boolean): Promise<DevPlugin> {
  return requestBinary('POST', `/api/dev/plugins/${encodeURIComponent(code)}/package?officialUpload=1&featured=${featured ? 1 : 0}`, zip)
}

/** 分类清单（管理员）。 */
export async function fetchPluginCategories(): Promise<PluginCategory[]> {
  return request('GET', '/api/admin/plugin-categories')
}

/** 新增分类，排在末尾。 */
export async function createPluginCategory(name: string): Promise<PluginCategory[]> {
  return request('POST', '/api/admin/plugin-categories', { name })
}

/**
 * 给分类改名；只改清单，不动已经在用旧名字的插件。
 * 返回里带上「还有几个插件写着旧名字」，页面据此提示要不要去插件列表逐个改。
 */
export async function renamePluginCategory(id: number, name: string): Promise<{ categories: PluginCategory[]; previousName: string; stalePlugins: number }> {
  return request('PUT', `/api/admin/plugin-categories/${id}`, { name })
}

/** 与相邻分类换位（direction 只支持 up / down）。 */
export async function movePluginCategory(id: number, direction: 'up' | 'down'): Promise<PluginCategory[]> {
  return request('POST', `/api/admin/plugin-categories/${id}/move`, { direction })
}

/** 删除分类；还有插件在用时会先被判 409 挡回来，页面上确认过再带 force 调一次。 */
export async function deletePluginCategory(id: number, force = false): Promise<PluginCategory[]> {
  return request('DELETE', `/api/admin/plugin-categories/${id}${force ? '?force=1' : ''}`)
}

/** 发布插件（管理员）。 */
export async function publishPlugin(code: string): Promise<DevPlugin> {
  return request('POST', `/api/dev/plugins/${encodeURIComponent(code)}/publish`)
}

/** 驳回插件（管理员）。 */
export async function rejectPlugin(code: string, reason: string): Promise<DevPlugin> {
  return request('POST', `/api/dev/plugins/${encodeURIComponent(code)}/reject`, { reason })
}

/**
 * 下架插件（管理员）。
 *
 * 插件立刻从客户端商店目录里消失，但已经装了它的用户不受影响——客户端装完是本地记录。
 * 作者那边状态回到 draft，改一版重新送审即可再上架。
 */
export async function unpublishPlugin(code: string, reason: string): Promise<DevPlugin> {
  return request('POST', `/api/dev/plugins/${encodeURIComponent(code)}/unpublish`, { reason })
}

/** 编辑运营属性（管理员）：分类 / 平台推荐 / 官方标记。作者自己改不到这三项。 */
export async function updatePluginCuration(code: string, patch: StorePluginCuration): Promise<DevPlugin> {
  return request('PUT', `/api/dev/plugins/${encodeURIComponent(code)}/curation`, patch)
}

/** 删除插件及其包文件（管理员或作者本人）。 */
export async function deletePlugin(code: string): Promise<DevPlugin> {
  return request('DELETE', `/api/dev/plugins/${encodeURIComponent(code)}`)
}

/**
 * 系统信息与配置（管理员）。
 *
 * uptime / 内存这类值每次请求都不同，所以页面上要能手动刷新，不做自动轮询：
 * 后台不是监控面板，定时打接口只会白白占着连接。
 */
export async function fetchSystemInfo(): Promise<SystemInfo> {
  return request('GET', '/api/admin/system')
}
/**
 * 保存系统配置（管理员）。
 *
 * patch 的语义与服务端一致：字符串是设值，null 是删除库内覆盖并回落到环境变量，
 * 没出现的键保持不变——所以页面只需要提交「这一组里改动过的项」，不必回传全量。
 */
export async function saveSystemSettings(patch: Record<string, string | null>): Promise<SaveSettingsResult> {
  return request('PUT', '/api/admin/system/settings', { settings: patch })
}

/** 平台 AI 服务某一天的一条用户用量。 */
/** 后台用量表里某个账号在某个模型上的明细。 */
export type AiChatUsageModelItem = {
  providerId: number
  providerName: string
  modelId: string
  label: string
  count: number
}

export type AiChatUsageItem = {
  userId: number
  username: string
  count: number
  lastIp: string
  updatedAt: string
  /** 逐模型的明细，按次数倒序；悬停「次数」时展开。 */
  models: AiChatUsageModelItem[]
}

/** 平台 AI 服务某一天的用量快照。 */
export type AiChatUsageSnapshot = {
  date: string
  items: AiChatUsageItem[]
  totalUsed: number
  userCount: number
  dailyFreeLimit: number
}

/**
 * 读取平台 AI 服务的用量（管理员）。
 *
 * 只回当天有记录的账号，按用量倒序——这一页是用来看「谁把额度用满了」的，
 * 把没用到的人一并列出来只会淹掉真正要看的那几行。
 */
export async function fetchAiChatUsage(date?: string): Promise<AiChatUsageSnapshot> {
  const suffix = date ? `?date=${encodeURIComponent(date)}` : ''
  // 可选的日期条件。
  return request('GET', `/api/admin/ai-chat/usage${suffix}`)
}

/** 平台服务商的一个模型。 */
export type AiChatProviderModel = {
  id: string
  label: string
  /** 用途：对话（默认）、生图还是生视频。三者在插件里是三个不同的入口。 */
  kind?: 'chat' | 'image' | 'video'
  /** 这个模型每天免费几次：不填跟随全局，-1 不限量，>=0 是具体次数。 */
  dailyLimit?: number
}

/**
 * 后台看到的一条平台服务商。
 *
 * `apiKeys` 是**全量明文**：这条接口只在管理后台用（要 ai.settings 权限），客户端那条线走的是
 * /api/user/ai-chat/config，只给模型清单与额度、从不带密钥。管理员本来就能改这些密钥，
 * 回掩码只会让「加一把、改一把」变得别扭，所以直接给全量、手动改。
 */
export type AiChatProviderView = {
  id: number
  name: string
  baseUrl: string
  models: AiChatProviderModel[]
  enabled: boolean
  sortOrder: number
  hasKey: boolean
  /** 已配置的密钥数量。 */
  keyCount: number
  /** 完整密钥清单（一行一个编辑，顺序即轮询顺序）。 */
  apiKeys: string[]
}

/** 新增或更新服务商时提交的内容。 */
export type AiChatProviderInput = {
  name: string
  baseUrl: string
  /** 完整密钥清单；所见即所存（空数组 = 清空密钥）。 */
  apiKeys?: string[]
  models: AiChatProviderModel[]
  enabled: boolean
  sortOrder: number
}

/** 读出全部平台服务商（管理员）。 */
export async function fetchAiChatProviders(): Promise<{ items: AiChatProviderView[] }> {
  return request('GET', '/api/admin/ai-chat/providers')
}

/** 新增一个平台服务商（管理员）。 */
export async function createAiChatProvider(payload: AiChatProviderInput): Promise<{ id: number }> {
  return request('POST', '/api/admin/ai-chat/providers', payload)
}

/** 保存一个平台服务商（管理员）。 */
export async function updateAiChatProvider(id: number, payload: AiChatProviderInput): Promise<{ id: number }> {
  return request('PUT', `/api/admin/ai-chat/providers/${id}`, payload)
}

/** 删除一个平台服务商（管理员）。 */
export async function deleteAiChatProvider(id: number): Promise<{ id: number }> {
  return request('DELETE', `/api/admin/ai-chat/providers/${id}`)
}

/**
 * 拉取某个服务商的模型清单（管理员）。
 *
 * 已保存的传 providerId，密钥由服务端从库里取；还没保存的新服务商内联传地址与密钥——
 * 新建时总得先拉一次才知道有什么模型可挑。
 */
export async function fetchProviderModels(payload: {
  providerId?: number
  baseUrl?: string
  /** 内联密钥清单（新建、或刚改完还没保存时用）；为空则用库里已保存的那一串。 */
  apiKeys?: string[]
}): Promise<{ models: string[] }> {
  return request('POST', '/api/admin/ai-chat/models', payload)
}

/** 后台看到的一行「这个账号在这个模型上给几次」。 */
export type AiChatUserModelLimit = {
  /** 复合标识 `p{服务商ID}:{上游模型名}`，提交时原样回传。 */
  id: string
  providerId: number
  providerName: string
  /** 服务商是否启用；停用的也会列出来，但界面上要标出来。 */
  providerEnabled: boolean
  modelId: string
  label: string
  kind: 'chat' | 'image' | 'video'
  /** 模型那一层的次数（模型没单独设就是全局那个默认值）。-1 不限量。 */
  modelLimit: number
  /** 不单独设时会落到多少（模型层与账号层取更严的）。-1 不限量。 */
  fallbackLimit: number
  /** 单独设的次数；null 表示没设过。 */
  limit: number | null
  /** 三层定下来的最终次数。-1 不限量。 */
  effectiveLimit: number
  usedToday: number
}

/** 某个账号逐个模型的次数设定。 */
export type AiChatUserLimitSnapshot = {
  /** 这个账号的总上限；null 表示没单独设过。 */
  accountLimit: number | null
  /** 全局的「每个模型每日免费次数」。 */
  globalLimit: number
  items: AiChatUserModelLimit[]
}

/** 读某个账号逐个模型的次数设定（管理员）。 */
export async function fetchUserModelLimits(userId: number): Promise<AiChatUserLimitSnapshot> {
  return request('GET', `/api/admin/ai-chat/users/${userId}/limits`)
}

/**
 * 保存某个账号逐个模型的次数（管理员）。
 *
 * 只动传上去的那几个模型；limit 传 null 表示清掉单独设定，交回给模型与账号那两层。
 */
export async function saveUserModelLimits(
  userId: number,
  items: { id: string; limit: number | null }[]
): Promise<{ changed: number }> {
  return request('PUT', `/api/admin/ai-chat/users/${userId}/limits`, { items })
}

/**
 * 为 image 类型的配置项上传一张图片（管理员），返回图床上的地址。
 *
 * 和头像一个套路：图床令牌只在服务端，所以传 base64 走服务端转发；
 * 拿到 url 之后仍要再调一次 saveSystemSettings 才算落库——上传与保存是两步，
 * 中途放弃的话图床上多了一张没人引用的图，但线上配置一个字没变。
 */
export async function uploadSettingImage(key: string, file: File): Promise<{ url: string; src: string }> {
  const dataBase64 = await readFileAsBase64(file)
  // 去掉 data URL 前缀的 base64 内容。
  return request('POST', '/api/admin/system/settings/image', { key, dataBase64, mimeType: file.type, fileName: file.name })
}

/**
 * 发一封测试邮件（管理员）。
 *
 * 收件人由服务端固定为当前登录者自己的邮箱，这里传不了地址——能指定收件人的话
 * 这个接口就是一台开放中继。没绑邮箱时服务端回 400，把文案原样展示即可。
 */
export async function sendTestEmail(): Promise<{ to: string }> {
  return request('POST', '/api/admin/system/email-test')
}

/**
 * 数据库探活。
 *
 * 不走 request()：探活失败时服务端回的是 503，而 503 本身就是这个接口要告诉我们的答案，
 * 交给 request() 只会抛成异常，卡片就只能显示「加载失败」而不是「数据库连不上」。
 * 401 仍然要清票——令牌过期时这一条和其他接口没有区别。
 */
export async function fetchDbHealth(): Promise<{ connected: boolean; driver: string | null; database: string | null; message: string }> {
  const headers: Record<string, string> = {}
  // 请求头。
  const token = getToken()
  // 当前令牌。
  if (token) headers.Authorization = 'Bearer ' + token

  const response = await fetch(resolveApiUrl('/api/health/db'), { headers })
  // HTTP 响应。
  if (response.status === 401) {
    clearToken()
    onUnauthorized?.()
    throw new ApiError(401, '登录已过期，请重新登录')
  }

  const text = await response.text()
  // 响应文本。
  let payload: { message?: string; data?: { connected?: boolean; driver?: string | null; database?: string | null } } | null = null
  // 解析后的信封。
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    /* 反代插进来的错误页不是 JSON，下面按「连不上」处理 */
  }

  return {
    connected: Boolean(payload?.data?.connected),
    driver: payload?.data?.driver ?? null,
    database: payload?.data?.database ?? null,
    message: response.ok ? '' : payload?.message || `探活失败（${response.status}）`
  }
}

/** 备份列表（管理员）。canDownload 由服务端按当前账号算，前端不自己判断。 */
export async function fetchBackups(): Promise<BackupsInfo> {
  return request('GET', '/api/admin/system/backups')
}

/** 立即做一次数据库全量备份（管理员）。返回体自带最新列表，不必再拉一次。 */
export async function createBackup(): Promise<CreateBackupResult> {
  return request('POST', '/api/admin/system/backups')
}

/** 删除一个备份文件（管理员）。 */
export async function deleteBackup(name: string): Promise<BackupsInfo> {
  return request('DELETE', `/api/admin/system/backups/${encodeURIComponent(name)}`)
}

/**
 * 把一份已有备份暂存为「待还原」，重启服务后生效（创始人）。
 *
 * 服务端刻意只暂存不当场换：换库会把正在操作的管理员自己的账号也换掉，中途失败留下
 * 半截状态时，后台自己也跑在那个库上，连报错都没地方显示。详见 server/src/restore.ts。
 */
export async function stageBackupRestore(name: string): Promise<BackupsInfo> {
  return request('POST', `/api/admin/system/backups/${encodeURIComponent(name)}/restore`)
}

/** 取消已暂存、尚未生效的还原（创始人）。 */
export async function cancelBackupRestore(): Promise<BackupsInfo> {
  return request('DELETE', '/api/admin/system/restore')
}

/**
 * 上传一个还原包并暂存（创始人）。
 *
 * 正文直接是 File 对象，不先读成 ArrayBuffer：浏览器会流式发出去，几百 MB 的包不会
 * 先在页面里占一份内存。文件名走查询串只是为了在页面上显示与记账，服务端会再清洗一遍。
 */
export async function uploadBackupRestore(file: File): Promise<BackupsInfo> {
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' }
  // 请求头。
  const token = getToken()
  // 当前令牌。
  if (token) headers.Authorization = 'Bearer ' + token

  const response = await fetch(
    resolveApiUrl(`/api/admin/system/restore/upload?name=${encodeURIComponent(file.name)}`),
    { method: 'POST', headers, body: file }
  )
  // HTTP 响应。

  return readEnvelope<BackupsInfo>(response)
}

/**
 * 下载备份文件。
 *
 * 走不了上面的 request()：它无条件 JSON.parse 响应体，而这里回的是二进制库文件。
 * 也不能把令牌拼进 URL 换取「一个 <a href> 就下载完事」——URL 会进反代访问日志、
 * 浏览器历史与 Referer，等于把管理员令牌抄送给一路上的每一环。
 * 所以仍旧用 Authorization 头取回 Blob，由调用方另行触发保存。
 */
export async function downloadBackup(name: string): Promise<Blob> {
  const headers: Record<string, string> = {}
  // 请求头。这里不设 Content-Type：GET 没有请求体。
  const token = getToken()
  // 当前令牌。
  if (token) headers.Authorization = 'Bearer ' + token

  const response = await fetch(resolveApiUrl(`/api/admin/system/backups/${encodeURIComponent(name)}/download`), { headers })
  // HTTP 响应。

  if (!response.ok) {
    // 只有失败分支才是 JSON 信封，成功分支是二进制，不能统一解析。
    const text = await response.text()
    // 错误响应体。
    let reason = `下载失败（${response.status}）`
    // 提示文案。
    try {
      reason = (JSON.parse(text) as { message?: string })?.message || reason
    } catch {
      /* 反代或网关插进来的错误页不是 JSON，用状态码兜底即可 */
    }
    if (response.status === 401) {
      clearToken()
      onUnauthorized?.()
    }
    throw new ApiError(response.status, reason)
  }

  return response.blob()
}

/** 把 Blob 存成本地文件。 */
export function saveBlobAsFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  // 一次性对象 URL。
  const anchor = document.createElement('a')
  // 触发下载用的锚点。
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // 延后回收：紧跟 click() 同步撤销会让部分浏览器把刚发起的下载一并取消，
  // 而不回收则整页生命周期里都攥着这份文件的内存副本。
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 读取最近的应用版本发布记录。 */
export async function fetchAppReleases(): Promise<AppRelease[]> {
  return request('GET', '/api/admin/app-releases')
}

/** 删除应用版本记录及其关联安装包。 */
export async function deleteAppRelease(id: number): Promise<AppRelease> {
  return request('DELETE', `/api/admin/app-releases/${id}`)
}

/** 将指定发布记录设为对应平台与架构的最新版本。 */
export async function setLatestAppRelease(id: number): Promise<AppRelease> {
  return request('PUT', `/api/admin/app-releases/${id}/latest`)
}

/** 删除所有非最新版本的发布记录及服务器安装包。 */
export async function pruneAppReleases(): Promise<PruneAppReleasesResult> {
  return request('POST', '/api/admin/app-releases/prune')
}

/** 创建一个等待安装包上传的应用版本草稿。 */
export async function createAppRelease(payload: {
  fileName: string
}): Promise<AppReleaseDraft> {
  return request('POST', '/api/admin/app-releases', payload)
}

/** 拉取一个 GitHub Release 上的资产列表，标签留空即取仓库最新的正式 Release。 */
export async function fetchGithubReleaseAssets(tag: string): Promise<GithubReleaseSummary> {
  const trimmed = tag.trim()
  // 去空白后的 Release 标签。
  return request('GET', `/api/admin/app-releases/github/assets${trimmed ? `?tag=${encodeURIComponent(trimmed)}` : ''}`)
}

/**
 * 把一个 GitHub Release 资产登记为发布记录。
 *
 * 安装包不会落到服务器磁盘上，客户端下载时由服务端现换一条 GitHub 签名地址。
 * GitHub 没给出摘要时服务端要流式拉一遍算哈希，这个请求可能要跑上几分钟。
 */
export async function importGithubRelease(payload: { tag: string; assetId: number }): Promise<ImportedAppRelease> {
  return request('POST', '/api/admin/app-releases/github/import', payload)
}

/**
 * 以原始二进制流上传安装包并发布版本。
 * XMLHttpRequest 用于提供上传进度；文件不会转成 base64，也不会整体复制进 JS 字符串。
 */
export function uploadAppReleasePackage(
  uploadUrl: string,
  file: File,
  onProgress: (percent: number) => void
): Promise<AppRelease> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    // 安装包二进制上传请求。
    xhr.open('PUT', uploadUrl)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    const token = getToken()
    // 当前后台令牌。
    if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token)
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return
      onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)))
    }
    xhr.onerror = () => reject(new ApiError(0, '安装包上传失败，请检查网络后重试'))
    xhr.onload = () => {
      const responseText = xhr.responseText || ''
      // 服务端响应文本。
      let payload: { message?: string; data?: AppRelease } | null = null
      // 解析后的统一响应体。
      try {
        payload = responseText ? JSON.parse(responseText) : null
      } catch {
        /* 反向代理返回的错误页不是 JSON，下面按状态码提示。 */
      }
      if (xhr.status === 401) {
        clearToken()
        onUnauthorized?.()
        reject(new ApiError(401, payload?.message || '登录已过期，请重新登录'))
        return
      }
      if (xhr.status < 200 || xhr.status >= 300 || !payload?.data) {
        reject(new ApiError(xhr.status, payload?.message || `安装包上传失败（${xhr.status || '网络异常'}）`))
        return
      }
      onProgress(100)
      resolve(payload.data)
    }
    xhr.send(file)
  })
}
