import type { DbClient } from './db'
import { buildInsert } from './db/sql'

/**
 * 审计查询：操作日志与登录日志。
 *
 * 这里所有读写都直接走 SQL，**刻意不进请求快照**——与 settings.ts / backup.ts / email.ts
 * 同一个取舍。快照那条路（readDatabaseSnapshot）只取 operation_logs 最新 500 行，
 * appendLog 又把内存数组截到 500 条，于是更早的行虽然真的写进了库，后台却既看不到也删不掉。
 * 审计要能倒查，就必须绕开那个窗口，用真正的 LIMIT / OFFSET / COUNT(*)。
 *
 * 写入侧只有登录日志在这里：它在鉴权失败的分支里也要落库，那时压根没有可写回的业务快照。
 * 业务操作日志仍留在 main.ts 的 appendLog 里跟着快照一起提交——业务改动回滚时那条日志
 * 不应该单独留下来，这个耦合是对的，不要顺手«优化»掉。
 */

/** 操作日志的过滤条件。 */
export type OperationLogFilter = {
  /** 只看某个用户的操作。 */
  userId?: number
  /** 按日志类型精确过滤。 */
  type?: string
  /** 在 target / detail / 用户名里模糊匹配。 */
  keyword?: string
}

/** 一条操作日志（已带上用户名）。 */
export type OperationLogRow = {
  id: number
  userId: number
  type: string
  target: string
  detail: string
  ip: string
  createdAt: string
  username: string
}

/** 登录日志的过滤条件。 */
export type LoginLogFilter = {
  /** 按用户名精确过滤（登录时输入的原值）。 */
  username?: string
  /** 1 只看成功，0 只看失败，undefined 全都要。 */
  status?: number
  /** 在用户名 / 失败原因 / IP 里模糊匹配。 */
  keyword?: string
  /** 只看某个已知用户。 */
  userId?: number
}

/** 一条登录日志。 */
export type LoginLogRow = {
  id: number
  userId: number | null
  username: string
  status: number
  reason: string
  ip: string
  userAgent: string
  createdAt: string
}

/** 要写入的一条登录记录。 */
export type LoginLogEntry = {
  userId?: number | null
  username: string
  success: boolean
  reason?: string
  ip?: string
  userAgent?: string
}

/** 分页参数。limit 的上限由调用方的 parsePaging 把关，这里只兜住负数。 */
export type AuditPaging = { limit: number; offset: number }

/**
 * 转义 LIKE 的通配符。
 *
 * 关键词是用户直接输入的，里面的 `%` 与 `_` 必须当字面量看待——不转义的话搜一个 `%`
 * 会命中全部日志，看着像是过滤失效。配套的语句里都跟着 ESCAPE '\'。
 */
function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (char) => '\\' + char)
}

/** 模糊匹配用的 `%keyword%`。 */
function likeValue(keyword: string): string {
  return '%' + escapeLike(keyword) + '%'
}

/** 把过滤条件渲染成 WHERE 片段。列名带 l./u. 前缀，与下面各条语句的别名对应。 */
function buildOperationWhere(filter: OperationLogFilter): { sql: string; params: unknown[] } {
  const clauses: string[] = []
  // 条件片段。
  const params: unknown[] = []
  // 绑定参数。

  if (Number.isFinite(filter.userId) && Number(filter.userId) > 0) {
    clauses.push('l.user_id = ?')
    params.push(Number(filter.userId))
  }
  if (filter.type) {
    clauses.push('LOWER(l.log_type) = ?')
    params.push(filter.type.toLowerCase())
  }
  if (filter.keyword) {
    clauses.push("(l.target LIKE ? ESCAPE '\\' OR l.detail LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')")
    const like = likeValue(filter.keyword)
    // 三个字段用同一个模式。
    params.push(like, like, like)
  }

  return { sql: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', params }
}

/** 库里的一行操作日志。 */
type RawOperationLog = {
  id: number
  user_id: number | null
  log_type: string | null
  target: string | null
  detail: string | null
  ip: string | null
  created_at: string | null
  username: string | null
}

/**
 * 查操作日志，最新在前。
 *
 * LEFT JOIN users 而不是 INNER：用户被软删除后他的历史操作仍要能查到，
 * 换成 INNER 的话删一个人等于把他做过的事一起从审计里抹掉。
 */
export async function queryOperationLogs(
  db: DbClient,
  filter: OperationLogFilter,
  paging: AuditPaging
): Promise<OperationLogRow[]> {
  const where = buildOperationWhere(filter)
  // WHERE 片段。
  const rows = await db.query<RawOperationLog>(
    `SELECT l.id, l.user_id, l.log_type, l.target, l.detail, l.ip, l.created_at, u.username
     FROM operation_logs l LEFT JOIN users u ON u.id = l.user_id
     ${where.sql}
     ORDER BY l.id DESC LIMIT ? OFFSET ?`,
    [...where.params, Math.max(1, paging.limit), Math.max(0, paging.offset)]
  )

  return rows.map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 0),
    type: String(row.log_type || ''),
    target: String(row.target || ''),
    detail: String(row.detail || ''),
    ip: String(row.ip || ''),
    createdAt: String(row.created_at || ''),
    username: String(row.username || '')
  }))
}

/** 数同一批条件下的总条数，供前端算页数。 */
export async function countOperationLogs(db: DbClient, filter: OperationLogFilter): Promise<number> {
  const where = buildOperationWhere(filter)
  // WHERE 片段。
  const rows = await db.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM operation_logs l LEFT JOIN users u ON u.id = l.user_id ${where.sql}`,
    where.params
  )
  return Number(rows[0]?.total || 0)
}

/** 列出库里出现过的全部日志类型，给前端做筛选下拉。 */
export async function listOperationLogTypes(db: DbClient): Promise<string[]> {
  const rows = await db.query<{ log_type: string | null }>(
    'SELECT DISTINCT log_type FROM operation_logs ORDER BY log_type'
  )
  return rows.map((row) => String(row.log_type || '')).filter(Boolean)
}

/**
 * 真删操作日志，返回删掉的条数。
 *
 * 调用顺序在接口层是强制的：先调这里，再把 database.logs 换成只剩「清空」那一条，
 * 最后 writeDatabase。反过来的话，请求快照里还握着的那 500 行会被 persistDatabase
 * 的 upsert 原样插回去，等于什么都没删。
 */
export async function clearOperationLogs(db: DbClient, userId?: number): Promise<number> {
  const scoped = Number.isFinite(userId) && Number(userId) > 0
  // 是否只清某个用户。
  const result = scoped
    ? await db.exec('DELETE FROM operation_logs WHERE user_id = ?', [Number(userId)])
    : await db.exec('DELETE FROM operation_logs')
  return Number(result.affectedRows || 0)
}

/** User-Agent 存 255 字符：库里就是这个长度，超长的部分对排查没有价值。 */
const USER_AGENT_MAX = 255
const IP_CHAIN_MAX = 512
// IP 地址链的最大存储长度。

/**
 * 写一条登录日志。
 *
 * 不抛错——登录接口的主线是「让人登进去」或「明确拒绝」，审计写入失败不该把它带崩。
 * 失败时只打一行警告，因为这类失败几乎只可能是磁盘满或库锁死，那时别的地方也会报。
 */
export async function appendLoginLog(db: DbClient, entry: LoginLogEntry): Promise<void> {
  const statement = buildInsert('login_logs', {
    user_id: entry.userId ?? null,
    username: String(entry.username || '').slice(0, 50),
    status: entry.success ? 1 : 0,
    reason: entry.success ? null : String(entry.reason || '').slice(0, 100) || null,
    ip: entry.ip ? String(entry.ip).slice(0, IP_CHAIN_MAX) : null,
    user_agent: entry.userAgent ? String(entry.userAgent).slice(0, USER_AGENT_MAX) : null
  })
  // 渲染后的 INSERT。

  try {
    await db.exec(statement.sql, statement.params)
  } catch (error) {
    console.warn('[audit] 登录日志写入失败：' + (error instanceof Error ? error.message : String(error)))
  }
}

/** 把登录日志的过滤条件渲染成 WHERE 片段。 */
function buildLoginWhere(filter: LoginLogFilter): { sql: string; params: unknown[] } {
  const clauses: string[] = []
  // 条件片段。
  const params: unknown[] = []
  // 绑定参数。

  if (filter.username) {
    clauses.push('username = ?')
    params.push(filter.username)
  }
  // 0 是有效值（只看失败），不能用真值判断。
  if (filter.status === 0 || filter.status === 1) {
    clauses.push('status = ?')
    params.push(filter.status)
  }
  if (Number.isFinite(filter.userId) && Number(filter.userId) > 0) {
    clauses.push('user_id = ?')
    params.push(Number(filter.userId))
  }
  if (filter.keyword) {
    clauses.push("(username LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\')")
    const like = likeValue(filter.keyword)
    // 三个字段用同一个模式。
    params.push(like, like, like)
  }

  return { sql: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', params }
}

/** 库里的一行登录日志。 */
type RawLoginLog = {
  id: number
  user_id: number | null
  username: string | null
  status: number | null
  reason: string | null
  ip: string | null
  user_agent: string | null
  created_at: string | null
}

/** 查登录日志，最新在前。 */
export async function queryLoginLogs(db: DbClient, filter: LoginLogFilter, paging: AuditPaging): Promise<LoginLogRow[]> {
  const where = buildLoginWhere(filter)
  // WHERE 片段。
  const rows = await db.query<RawLoginLog>(
    `SELECT id, user_id, username, status, reason, ip, user_agent, created_at
     FROM login_logs ${where.sql} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...where.params, Math.max(1, paging.limit), Math.max(0, paging.offset)]
  )

  return rows.map((row) => ({
    id: Number(row.id),
    userId: row.user_id === null || row.user_id === undefined ? null : Number(row.user_id),
    username: String(row.username || ''),
    status: Number(row.status || 0),
    reason: String(row.reason || ''),
    ip: String(row.ip || ''),
    userAgent: String(row.user_agent || ''),
    createdAt: String(row.created_at || '')
  }))
}

/** 数同一批条件下的登录日志总条数。 */
export async function countLoginLogs(db: DbClient, filter: LoginLogFilter): Promise<number> {
  const where = buildLoginWhere(filter)
  // WHERE 片段。
  const rows = await db.query<{ total: number }>(`SELECT COUNT(*) AS total FROM login_logs ${where.sql}`, where.params)
  return Number(rows[0]?.total || 0)
}

/** 最近一段时间的登录失败次数，Dashboard 用它做安全概览。 */
export async function countRecentLoginFailures(db: DbClient, hours: number): Promise<number> {
  const since = new Date(Date.now() - Math.max(1, hours) * 3600_000).toISOString()
  // 统计起点。
  const rows = await db.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM login_logs WHERE status = 0 AND created_at >= ?',
    [since]
  )
  return Number(rows[0]?.total || 0)
}

/** 清空登录日志，返回删掉的条数。 */
export async function clearLoginLogs(db: DbClient): Promise<number> {
  const result = await db.exec('DELETE FROM login_logs')
  return Number(result.affectedRows || 0)
}

/**
 * 按保留天数清理登录日志，返回删掉的条数。keepDays <= 0 表示永久保留，直接跳过。
 *
 * 时间比较用 ISO 字符串而不是 SQLite 的日期函数：created_at 存的就是 toISOString() 的格式，
 * 定长且字典序等于时间序，字符串比较即可，也省得两处对时区的理解不一致。
 */
export async function pruneLoginLogs(db: DbClient, keepDays: number): Promise<number> {
  if (!Number.isFinite(keepDays) || keepDays <= 0) return 0
  const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString()
  // 保留期起点，早于它的删掉。
  const result = await db.exec('DELETE FROM login_logs WHERE created_at < ?', [cutoff])
  return Number(result.affectedRows || 0)
}

/** 按保留天数清理操作日志，返回删掉的条数。keepDays <= 0 表示永久保留。 */
export async function pruneOperationLogs(db: DbClient, keepDays: number): Promise<number> {
  if (!Number.isFinite(keepDays) || keepDays <= 0) return 0
  const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString()
  // 保留期起点。
  const result = await db.exec('DELETE FROM operation_logs WHERE created_at < ?', [cutoff])
  return Number(result.affectedRows || 0)
}
