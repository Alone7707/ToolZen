import type { Express, NextFunction, Request, Response } from 'express'
import type { AdminPermission } from './admin-permissions'
import type { DbClient } from './db'
import { buildInsert } from './db/sql'

/** 客户端本地日志的一条安全副本。 */
export type ClientLogItem = {
  id: number
  type: string
  target: string
  detail: string
  createdAt: string
}

/** 用户提交客户端日志时携带的环境信息与日志内容。 */
export type ClientLogReportInput = {
  username: string
  appVersion: string
  platform: string
  arch: string
  logs: ClientLogItem[]
}

/** 后台客户端日志上报列表项。 */
export type ClientLogReportSummary = {
  id: number
  userId: number | null
  username: string
  appVersion: string
  platform: string
  arch: string
  logCount: number
  ip: string
  userAgent: string
  createdAt: string
}

/** 后台客户端日志上报详情。 */
export type ClientLogReportDetail = ClientLogReportSummary & {
  logs: ClientLogItem[]
}

/** 客户端日志上报筛选条件。 */
export type ClientLogReportFilter = {
  userId?: number
  keyword?: string
}

/** 客户端日志上报分页参数。 */
export type ClientLogReportPaging = {
  limit: number
  offset: number
}

/** 客户端日志接口所需的主服务依赖。 */
export type ClientLogRouteDependencies = {
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  getDb: () => DbClient
  getAuthenticatedUser: (authorization: string | undefined) => { id: number; username: string } | null
  requireAdminPermission: (
    request: Request,
    response: Response,
    permission: AdminPermission
  ) => { id: number; username: string } | null
}

/** 客户端日志业务错误，可直接转换成接口状态码。 */
export class ClientLogReportError extends Error {
  status: number

  /** 创建客户端日志业务错误。 */
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ClientLogReportError'
    this.status = status
  }
}

const MAX_LOG_ITEMS = 500
// 单次上报最多保存的日志条数。
const MAX_LOG_TYPE_LENGTH = 80
// 日志类型的最大长度。
const MAX_LOG_TARGET_LENGTH = 255
// 日志目标的最大长度。
const MAX_LOG_DETAIL_LENGTH = 1000
// 日志详情的最大长度。
const MAX_LOG_CREATED_AT_LENGTH = 64
// 日志时间字符串的最大长度。
const MAX_LOG_PAYLOAD_BYTES = 800 * 1024
// 单次上报日志正文的最大字节数。
const MAX_DAILY_REPORTS_PER_IP = 5
// 同一 IP 每 24 小时允许的上报次数。
const MAX_APP_VERSION_LENGTH = 50
// 客户端版本的最大长度。
const MAX_PLATFORM_LENGTH = 20
// 操作系统平台的最大长度。
const MAX_ARCH_LENGTH = 20
// CPU 架构的最大长度。
const MAX_USERNAME_LENGTH = 50
// 用户名快照的最大长度。
const MAX_IP_LENGTH = 512
// IP 地址链的最大长度。
const MAX_USER_AGENT_LENGTH = 255
// User-Agent 的最大长度。

/** 规范化短文本，去掉控制字符并限制长度。 */
function normalizeText(raw: unknown, maximumLength: number): string {
  return String(raw || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maximumLength)
}

/** 脱敏日志正文里的常见密码、令牌和密钥字段。 */
function redactSensitiveText(raw: unknown, maximumLength: number): string {
  const normalized = String(raw || '').replace(/\r\n/g, '\n').replace(/\u0000/g, '')
  // 原始日志字段。
  const redacted = normalized
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/((?:password|passwd|secret|token|api[-_]?key)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
  // 脱敏后的日志字段。
  return redacted.slice(0, maximumLength)
}

/** 规范化客户端日志数组，只保留排查问题所需字段。 */
function normalizeClientLogItems(raw: unknown): ClientLogItem[] {
  if (!Array.isArray(raw)) throw new ClientLogReportError(400, '日志数据格式不正确')

  const items: ClientLogItem[] = []
  // 规范化后的日志列表。
  for (const [index, value] of raw.slice(0, MAX_LOG_ITEMS).entries()) {
    const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    // 当前日志对象。
    const rawId = Number(row.id)
    // 客户端日志 ID。
    items.push({
      id: Number.isFinite(rawId) && rawId > 0 ? Math.floor(rawId) : index + 1,
      type: normalizeText(row.type, MAX_LOG_TYPE_LENGTH) || 'unknown',
      target: redactSensitiveText(row.target, MAX_LOG_TARGET_LENGTH),
      detail: redactSensitiveText(row.detail, MAX_LOG_DETAIL_LENGTH),
      createdAt: normalizeText(row.createdAt, MAX_LOG_CREATED_AT_LENGTH)
    })
  }

  if (!items.length) throw new ClientLogReportError(400, '没有可上报的日志')
  const payloadBytes = Buffer.byteLength(JSON.stringify(items), 'utf8')
  // 脱敏后的日志 JSON 字节数。
  if (payloadBytes > MAX_LOG_PAYLOAD_BYTES) {
    throw new ClientLogReportError(413, '日志内容过大，请减少日志条数后重试')
  }
  return items
}

/** 规范化客户端日志上报请求体。 */
export function normalizeClientLogReportInput(raw: unknown): ClientLogReportInput {
  const body = (raw || {}) as Record<string, unknown>
  // 请求体。
  return {
    username: normalizeText(body.username, MAX_USERNAME_LENGTH),
    appVersion: normalizeText(body.appVersion, MAX_APP_VERSION_LENGTH),
    platform: normalizeText(body.platform, MAX_PLATFORM_LENGTH),
    arch: normalizeText(body.arch, MAX_ARCH_LENGTH),
    logs: normalizeClientLogItems(body.logs)
  }
}

/** 创建一条客户端日志上报记录。 */
export async function createClientLogReport(
  db: DbClient,
  input: ClientLogReportInput,
  context: { userId?: number | null; ip: string; userAgent: string }
): Promise<ClientLogReportSummary> {
  const statement = buildInsert('client_log_reports', {
    user_id: context.userId ?? null,
    username: input.username,
    app_version: input.appVersion,
    platform: input.platform,
    arch: input.arch,
    log_count: input.logs.length,
    logs_json: JSON.stringify(input.logs),
    ip: context.ip.slice(0, MAX_IP_LENGTH),
    user_agent: context.userAgent.slice(0, MAX_USER_AGENT_LENGTH)
  })
  // 客户端日志上报 INSERT。
  const result = await db.exec(statement.sql, statement.params)
  // 写入结果。
  return {
    id: Number(result.insertId),
    userId: context.userId ?? null,
    username: input.username,
    appVersion: input.appVersion,
    platform: input.platform,
    arch: input.arch,
    logCount: input.logs.length,
    ip: context.ip.slice(0, MAX_IP_LENGTH),
    userAgent: context.userAgent.slice(0, MAX_USER_AGENT_LENGTH),
    createdAt: new Date().toISOString()
  }
}

/** 转义日志搜索里的 LIKE 通配符。 */
function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (char) => '\\' + char)
}

/** 生成客户端日志搜索模式。 */
function likeValue(keyword: string): string {
  return '%' + escapeLike(keyword) + '%'
}

/** 将客户端日志筛选条件渲染为 SQL。 */
function buildWhere(filter: ClientLogReportFilter): { sql: string; params: unknown[] } {
  const clauses: string[] = []
  // 查询条件片段。
  const params: unknown[] = []
  // 查询参数。
  if (Number.isFinite(filter.userId) && Number(filter.userId) > 0) {
    clauses.push('r.user_id = ?')
    params.push(Number(filter.userId))
  }
  if (filter.keyword) {
    const pattern = likeValue(filter.keyword)
    // 用户输入的模糊匹配模式。
    clauses.push(`(r.username LIKE ? ESCAPE '\\' OR r.app_version LIKE ? ESCAPE '\\' OR r.platform LIKE ? ESCAPE '\\' OR r.arch LIKE ? ESCAPE '\\' OR r.logs_json LIKE ? ESCAPE '\\')`)
    params.push(pattern, pattern, pattern, pattern, pattern)
  }
  return { sql: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', params }
}

/** 数据库中的客户端日志上报原始行。 */
type RawClientLogReport = {
  id: number
  user_id: number | null
  username: string | null
  user_username?: string | null
  app_version: string | null
  platform: string | null
  arch: string | null
  log_count: number | null
  logs_json: string | null
  ip: string | null
  user_agent: string | null
  created_at: string | null
}

/** 将数据库原始行转换为后台列表项。 */
function toSummary(row: RawClientLogReport): ClientLogReportSummary {
  return {
    id: Number(row.id),
    userId: row.user_id === null || row.user_id === undefined ? null : Number(row.user_id),
    username: String(row.username || row.user_username || ''),
    appVersion: String(row.app_version || ''),
    platform: String(row.platform || ''),
    arch: String(row.arch || ''),
    logCount: Number(row.log_count || 0),
    ip: String(row.ip || ''),
    userAgent: String(row.user_agent || ''),
    createdAt: String(row.created_at || '')
  }
}

/** 安全解析数据库里的客户端日志 JSON。 */
function parseStoredLogs(raw: string | null): ClientLogItem[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    // 解析后的日志值。
    return Array.isArray(parsed) ? parsed.slice(0, MAX_LOG_ITEMS).map((item, index) => {
      const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
      // 数据库里的单条日志。
      const rawId = Number(row.id)
      // 数据库里的日志 ID。
      return {
        id: Number.isFinite(rawId) && rawId > 0 ? Math.floor(rawId) : index + 1,
        type: redactSensitiveText(row.type, MAX_LOG_TYPE_LENGTH) || 'unknown',
        target: redactSensitiveText(row.target, MAX_LOG_TARGET_LENGTH),
        detail: redactSensitiveText(row.detail, MAX_LOG_DETAIL_LENGTH),
        createdAt: normalizeText(row.createdAt, MAX_LOG_CREATED_AT_LENGTH)
      }
    }) : []
  } catch {
    return []
  }
}

/** 查询客户端日志上报列表。 */
export async function queryClientLogReports(
  db: DbClient,
  filter: ClientLogReportFilter,
  paging: ClientLogReportPaging
): Promise<ClientLogReportSummary[]> {
  const where = buildWhere(filter)
  // 查询条件。
  const rows = await db.query<RawClientLogReport>(
    `SELECT r.id, r.user_id, r.username, u.username AS user_username, r.app_version, r.platform, r.arch,
            r.log_count, r.logs_json, r.ip, r.user_agent, r.created_at
     FROM client_log_reports r LEFT JOIN users u ON u.id = r.user_id
     ${where.sql}
     ORDER BY r.id DESC LIMIT ? OFFSET ?`,
    [...where.params, Math.max(1, paging.limit), Math.max(0, paging.offset)]
  )
  // 当前页原始记录。
  return rows.map(toSummary)
}

/** 统计客户端日志上报总数。 */
export async function countClientLogReports(db: DbClient, filter: ClientLogReportFilter): Promise<number> {
  const where = buildWhere(filter)
  // 查询条件。
  const rows = await db.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM client_log_reports r ${where.sql}`,
    where.params
  )
  return Number(rows[0]?.total || 0)
}

/** 读取一条客户端日志上报详情。 */
export async function readClientLogReport(db: DbClient, id: number): Promise<ClientLogReportDetail> {
  const rows = await db.query<RawClientLogReport>(
    `SELECT r.id, r.user_id, r.username, u.username AS user_username, r.app_version, r.platform, r.arch,
            r.log_count, r.logs_json, r.ip, r.user_agent, r.created_at
     FROM client_log_reports r LEFT JOIN users u ON u.id = r.user_id
     WHERE r.id = ? LIMIT 1`,
    [id]
  )
  // 目标上报记录。
  if (!rows.length) throw new ClientLogReportError(404, '客户端日志上报记录不存在')
  const row = rows[0]
  // 数据库原始记录。
  return { ...toSummary(row), logs: parseStoredLogs(row.logs_json) }
}

/** 把客户端日志接口错误写成 JSON 响应，返回是否已处理。 */
function respondClientLogError(response: Response, error: unknown): boolean {
  if (!(error instanceof ClientLogReportError)) return false
  response.status(error.status).json({ code: error.status, message: error.message, data: null })
  return true
}

/** 注册客户端日志上报与后台查询接口。 */
export function registerClientLogRoutes(app: Express, dependencies: ClientLogRouteDependencies): void {
  const { ok, getDb, getAuthenticatedUser, requireAdminPermission } = dependencies
  // 主服务提供的响应、数据库和鉴权依赖。

  /** 上报桌面端本地日志；登录页允许匿名提交，登录后自动绑定用户。 */
  app.post('/api/client-log-reports', async (request, response, next: NextFunction) => {
    try {
      const authUser = getAuthenticatedUser(request.headers.authorization)
      // 当前认证用户；匿名上报时为空。
      const input = normalizeClientLogReportInput(request.body)
      // 规范化后的日志上报内容。
      const username = authUser?.username || input.username
      // 认证账号名或登录页输入的用户名快照。
      const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, MAX_IP_LENGTH)
      // 经过代理解析后的来源地址链。
      const userAgent = String(request.get('user-agent') || '').slice(0, MAX_USER_AGENT_LENGTH)
      // 客户端 User-Agent。
      const db = getDb()
      // 当前数据库客户端。
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      // 24 小时限频起点。
      const recent = await db.query<{ total: number }>(
        'SELECT COUNT(*) AS total FROM client_log_reports WHERE ip = ? AND created_at >= ?',
        [ip, since]
      )
      // 当前 IP 最近 24 小时的上报次数。
      if (Number(recent[0]?.total || 0) >= MAX_DAILY_REPORTS_PER_IP) {
        throw new ClientLogReportError(429, '24 小时内最多上报 5 次客户端日志')
      }
      const report = await createClientLogReport(db, { ...input, username }, {
        userId: authUser?.id ?? null,
        ip,
        userAgent
      })
      // 新建的客户端日志上报。
      response.status(201).json(ok({ id: report.id, logCount: report.logCount }, '客户端日志已上报'))
    } catch (error) {
      if (!respondClientLogError(response, error)) next(error)
    }
  })

  /** 管理员分页读取客户端日志上报列表。 */
  app.get('/api/admin/client-log-reports', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'logs.view')
    // 当前具备日志查看权限的管理员。
    if (!admin) return
    try {
      const query = request.query as Record<string, unknown>
      // 查询参数。
      const rawLimit = Number(query.limit)
      // 请求的每页条数。
      const rawOffset = Number(query.offset)
      // 请求的偏移量。
      const filter = {
        userId: Number(query.userId) > 0 ? Math.floor(Number(query.userId)) : undefined,
        keyword: normalizeText(query.keyword, 200) || undefined
      }
      // 过滤条件。
      const paging = {
        limit: Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 50,
        offset: Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0
      }
      // 分页参数。
      const db = getDb()
      // 当前数据库客户端。
      const items = await queryClientLogReports(db, filter, paging)
      // 当前页的客户端日志上报。
      const total = await countClientLogReports(db, filter)
      // 同条件下的总数。
      response.json(ok({ items, total }))
    } catch (error) {
      if (!respondClientLogError(response, error)) next(error)
    }
  })

  /** 管理员读取一条客户端日志上报的完整内容。 */
  app.get('/api/admin/client-log-reports/:id', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'logs.view')
    // 当前具备日志查看权限的管理员。
    if (!admin) return
    try {
      const id = Number(request.params.id)
      // 目标上报 ID。
      if (!Number.isInteger(id) || id <= 0) throw new ClientLogReportError(400, '客户端日志上报 ID 不合法')
      const detail = await readClientLogReport(getDb(), id)
      // 客户端日志详情。
      response.json(ok(detail))
    } catch (error) {
      if (!respondClientLogError(response, error)) next(error)
    }
  })
}
