import type { Express, NextFunction, Request, Response } from 'express'
import { Buffer } from 'node:buffer'
import type { DbClient, DbConnection } from './db'
import { findTable, type ColumnDefinition } from './db/schema'
import { buildInsert, placeholders, quoteIdentifier } from './db/sql'

/** SQLite 管理接口可序列化的二进制值。 */
type SerializedBlob = {
  kind: 'blob'
  base64: string
  size: number
}

/** SQLite 管理接口可读写的单元格值。 */
type SqliteAdminValue = string | number | null | SerializedBlob

/** SQLite PRAGMA table_xinfo 返回的字段结构。 */
type RawColumnInfo = {
  cid: number
  name: string
  type: string
  notnull: number
  dflt_value: string | null
  pk: number
  hidden: number
}

/** SQLite sqlite_master 中的业务表记录。 */
type RawTableInfo = {
  name: string
  sql: string | null
}

/** 管理端使用的字段结构。 */
type SqliteAdminColumn = {
  name: string
  physicalType: string
  affinity: 'INTEGER' | 'REAL' | 'TEXT' | 'BLOB' | 'NUMERIC'
  logicalType: ColumnDefinition['kind'] | null
  nullable: boolean
  primaryKey: boolean
  primaryOrder: number
  autoIncrement: boolean
  defaultValue: string | null
  hidden: boolean
  sensitive: boolean
  comment: string
}

/** 管理端使用的完整表结构。 */
type SqliteAdminTable = {
  name: string
  comment: string
  sql: string
  columns: SqliteAdminColumn[]
  primaryKeys: string[]
  editable: boolean
}

/** 返回给管理端的行数据与稳定主键。 */
type SqliteAdminRow = {
  key: Record<string, SqliteAdminValue>
  values: Record<string, SqliteAdminValue>
}

/** SQLite 管理路由依赖。 */
type SqliteAdminRouteDependencies = {
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  requireFounder: (request: Request, response: Response) => { id: number } | null
  getDb: () => DbClient
  onMutation?: (table: string) => Promise<void>
}

/** 带 HTTP 状态码的 SQLite 管理请求错误。 */
class SqliteAdminRequestError extends Error {
  status: number

  /** 创建可直接返回给接口调用者的业务错误。 */
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const SENSITIVE_COLUMN_PATTERN = /(password|secret|token|code_hash|sha256|credential|private)/i
// 默认折叠展示的敏感字段名模式。
const MAX_PAGE_SIZE = 100
// 单次最多返回的数据库行数。
const MAX_SEARCH_LENGTH = 200
// 全字段搜索关键词最大长度。

/** 根据 SQLite 声明类型推导存储亲和性。 */
function resolveAffinity(type: string): SqliteAdminColumn['affinity'] {
  const normalized = type.toUpperCase()
  // 规范化后的物理类型。
  if (normalized.includes('INT')) return 'INTEGER'
  if (normalized.includes('CHAR') || normalized.includes('CLOB') || normalized.includes('TEXT')) return 'TEXT'
  if (!normalized || normalized.includes('BLOB')) return 'BLOB'
  if (normalized.includes('REAL') || normalized.includes('FLOA') || normalized.includes('DOUB')) return 'REAL'
  return 'NUMERIC'
}

/** 将数据库原始值转换为 JSON 可序列化值。 */
function serializeValue(value: unknown): SqliteAdminValue {
  if (value === null || value === undefined) return null
  if (Buffer.isBuffer(value)) {
    return { kind: 'blob', base64: value.toString('base64'), size: value.length }
  }
  if (typeof value === 'number' || typeof value === 'string') return value
  if (typeof value === 'bigint') return value.toString()
  return String(value)
}

/** 将数据库行转换为接口值对象。 */
function serializeRecord(row: Record<string, unknown>): Record<string, SqliteAdminValue> {
  const result: Record<string, SqliteAdminValue> = {}
  // 序列化后的字段值。
  for (const [name, value] of Object.entries(row)) result[name] = serializeValue(value)
  return result
}

/** 读取并校验指定业务表的结构。 */
async function describeTable(db: DbConnection, requestedName: string): Promise<SqliteAdminTable> {
  const tableName = String(requestedName || '').trim()
  // 请求指定的表名。
  if (!tableName || tableName.startsWith('sqlite_')) {
    throw new SqliteAdminRequestError(404, '数据表不存在')
  }
  const tableRows = await db.query<RawTableInfo>(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name = ? AND name NOT LIKE 'sqlite_%' LIMIT 1",
    [tableName]
  )
  // sqlite_master 中命中的业务表。
  const rawTable = tableRows[0]
  // 当前业务表定义。
  if (!rawTable) throw new SqliteAdminRequestError(404, '数据表不存在')

  const schemaDefinition = findTable(tableName)
  // 声明式表结构中的业务说明。
  const schemaColumns = new Map((schemaDefinition?.columns || []).map((column) => [column.name, column]))
  // 字段名到声明式字段定义的映射。
  const rawColumns = await db.query<RawColumnInfo>(`PRAGMA table_xinfo(${quoteIdentifier(tableName)})`)
  // SQLite 返回的实际字段结构。
  const primaryCount = rawColumns.filter((column) => column.pk > 0).length
  // 当前表主键字段数量。
  const hasAutoIncrement = primaryCount === 1 && /\bAUTOINCREMENT\b/i.test(String(rawTable.sql || ''))
  // 当前表是否使用单字段自增主键。
  const columns = rawColumns.map((column): SqliteAdminColumn => {
    const declared = schemaColumns.get(column.name)
    // 当前字段的声明式定义。
    const affinity = resolveAffinity(column.type)
    // 当前字段的 SQLite 存储亲和性。
    return {
      name: column.name,
      physicalType: column.type || affinity,
      affinity,
      logicalType: declared?.kind || null,
      nullable: !column.notnull && !column.pk,
      primaryKey: column.pk > 0,
      primaryOrder: Number(column.pk || 0),
      autoIncrement: Boolean(column.pk && hasAutoIncrement),
      defaultValue: column.dflt_value,
      hidden: Boolean(column.hidden),
      sensitive: SENSITIVE_COLUMN_PATTERN.test(column.name),
      comment: declared?.comment || ''
    }
  })
  // 管理端可用的字段结构。
  const primaryKeys = columns
    .filter((column) => column.primaryKey)
    .sort((left, right) => left.primaryOrder - right.primaryOrder)
    .map((column) => column.name)
  // 按 SQLite 主键顺序排列的字段名。
  return {
    name: tableName,
    comment: schemaDefinition?.comment || '',
    sql: String(rawTable.sql || ''),
    columns,
    primaryKeys,
    editable: primaryKeys.length > 0
  }
}

/** 解析分页、搜索和排序参数。 */
function parseQueryOptions(query: Record<string, unknown>, table: SqliteAdminTable): {
  limit: number
  offset: number
  keyword: string
  sortBy: string
  sortOrder: 'asc' | 'desc'
} {
  const requestedLimit = Number(query.limit)
  // 请求指定的分页条数。
  const requestedOffset = Number(query.offset)
  // 请求指定的分页偏移。
  const keyword = String(query.keyword || '').trim().slice(0, MAX_SEARCH_LENGTH)
  // 规范化后的全字段搜索关键词。
  const requestedSort = String(query.sortBy || '').trim()
  // 请求指定的排序字段。
  const fallbackSort = table.primaryKeys[0] || table.columns[0]?.name || ''
  // 未指定排序时使用的稳定字段。
  const sortBy = table.columns.some((column) => column.name === requestedSort) ? requestedSort : fallbackSort
  // 白名单校验后的排序字段。
  const sortOrder = String(query.sortOrder || '').toLowerCase() === 'asc' ? 'asc' : 'desc'
  // 规范化后的排序方向。
  return {
    limit: Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(MAX_PAGE_SIZE, requestedLimit) : 25,
    offset: Number.isInteger(requestedOffset) && requestedOffset > 0 ? requestedOffset : 0,
    keyword,
    sortBy,
    sortOrder
  }
}

/** 转义 LIKE 搜索中的通配符，使搜索按字面量匹配。 */
function escapeLikeKeyword(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (character) => `\\${character}`)
}

/** 构造当前表的全字段搜索条件。 */
function buildSearchClause(table: SqliteAdminTable, keyword: string): { sql: string; params: unknown[] } {
  if (!keyword) return { sql: '', params: [] }
  const searchable = table.columns.filter((column) => !column.hidden)
  // 可以转换为文本参与搜索的字段。
  const sql = searchable
    .map((column) => `CAST(${quoteIdentifier(column.name)} AS TEXT) LIKE ? ESCAPE '\\'`)
    .join(' OR ')
  // 所有字段的模糊匹配条件。
  const pattern = `%${escapeLikeKeyword(keyword)}%`
  // 转义通配符后的 LIKE 参数。
  return { sql: sql ? ` WHERE (${sql})` : '', params: searchable.map(() => pattern) }
}

/** 从一行数据中提取主键对象。 */
function extractRowKey(table: SqliteAdminTable, row: Record<string, unknown>): Record<string, SqliteAdminValue> {
  const key: Record<string, SqliteAdminValue> = {}
  // 当前行的主键值。
  for (const name of table.primaryKeys) key[name] = serializeValue(row[name])
  return key
}

/** 查询指定表的一页数据。 */
async function queryRows(db: DbConnection, table: SqliteAdminTable, query: Record<string, unknown>): Promise<{
  table: SqliteAdminTable
  rows: SqliteAdminRow[]
  total: number
  limit: number
  offset: number
  sortBy: string
  sortOrder: 'asc' | 'desc'
}> {
  const options = parseQueryOptions(query, table)
  // 规范化后的查询参数。
  const search = buildSearchClause(table, options.keyword)
  // 全字段搜索 SQL 与参数。
  const countRows = await db.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${quoteIdentifier(table.name)}${search.sql}`,
    search.params
  )
  // 当前过滤条件下的总行数。
  const orderSql = options.sortBy
    ? ` ORDER BY ${quoteIdentifier(options.sortBy)} ${options.sortOrder.toUpperCase()}`
    : ''
  // 白名单字段构成的排序语句。
  const rawRows = await db.query<Record<string, unknown>>(
    `SELECT * FROM ${quoteIdentifier(table.name)}${search.sql}${orderSql} LIMIT ? OFFSET ?`,
    [...search.params, options.limit, options.offset]
  )
  // 当前分页的原始数据库行。
  return {
    table,
    rows: rawRows.map((row) => ({ key: extractRowKey(table, row), values: serializeRecord(row) })),
    total: Number(countRows[0]?.total || 0),
    limit: options.limit,
    offset: options.offset,
    sortBy: options.sortBy,
    sortOrder: options.sortOrder
  }
}

/** 校验请求体中的普通对象。 */
function requireObject(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SqliteAdminRequestError(400, `${label} 必须是对象`)
  }
  return raw as Record<string, unknown>
}

/** 将接口值按字段亲和性转换为 SQLite 绑定值。 */
function normalizeInputValue(column: SqliteAdminColumn, raw: unknown): unknown {
  if (raw === null) {
    if (!column.nullable) throw new SqliteAdminRequestError(400, `${column.name} 不允许为 NULL`)
    return null
  }
  if (column.affinity === 'BLOB') {
    const blob = requireObject(raw, column.name)
    // 二进制字段的结构化请求值。
    if (blob.kind !== 'blob' || typeof blob.base64 !== 'string') {
      throw new SqliteAdminRequestError(400, `${column.name} 必须使用 Base64 二进制格式`)
    }
    return Buffer.from(blob.base64, 'base64')
  }
  if (column.affinity === 'INTEGER') {
    const value = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw)
    // 转换后的整数值。
    if (!Number.isSafeInteger(value)) throw new SqliteAdminRequestError(400, `${column.name} 必须是安全整数`)
    return value
  }
  if (column.affinity === 'REAL' || column.affinity === 'NUMERIC') {
    const value = Number(raw)
    // 转换后的数值。
    if (!Number.isFinite(value)) throw new SqliteAdminRequestError(400, `${column.name} 必须是有效数字`)
    return value
  }
  if (typeof raw === 'string') return raw
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  throw new SqliteAdminRequestError(400, `${column.name} 必须是文本`)
}

/** 校验并转换待写入字段，拒绝未知字段、隐藏字段和主键修改。 */
function normalizeWriteValues(
  table: SqliteAdminTable,
  rawValues: unknown,
  mode: 'create' | 'update'
): Record<string, unknown> {
  const requested = requireObject(rawValues, 'values')
  // 请求中的字段值。
  const columns = new Map(table.columns.map((column) => [column.name, column]))
  // 实际字段名白名单。
  const normalized: Record<string, unknown> = {}
  // 转换后的数据库绑定值。
  for (const [name, raw] of Object.entries(requested)) {
    const column = columns.get(name)
    // 当前请求字段对应的结构。
    if (!column || column.hidden) throw new SqliteAdminRequestError(400, `字段 ${name} 不存在或不可写`)
    if (mode === 'update' && column.primaryKey) {
      throw new SqliteAdminRequestError(400, `主键字段 ${name} 不允许直接修改`)
    }
    normalized[name] = normalizeInputValue(column, raw)
  }
  if (mode === 'create') {
    for (const column of table.columns) {
      if (column.hidden || column.autoIncrement || column.nullable || column.defaultValue !== null) continue
      if (!(column.name in normalized)) throw new SqliteAdminRequestError(400, `缺少必填字段 ${column.name}`)
    }
  }
  if (mode === 'update' && !Object.keys(normalized).length) {
    throw new SqliteAdminRequestError(400, '没有可保存的字段')
  }
  return normalized
}

/** 校验主键对象并构造参数化定位条件。 */
function buildKeyCondition(table: SqliteAdminTable, rawKey: unknown): { sql: string; params: unknown[]; values: Record<string, unknown> } {
  if (!table.primaryKeys.length) throw new SqliteAdminRequestError(409, '该表没有主键，暂不支持修改或删除')
  const requested = requireObject(rawKey, 'key')
  // 请求中的主键值。
  const values: Record<string, unknown> = {}
  // 转换后的主键值。
  const conditions: string[] = []
  // 参数化主键条件。
  const params: unknown[] = []
  // 主键条件绑定参数。
  for (const name of table.primaryKeys) {
    const column = table.columns.find((item) => item.name === name)
    // 当前主键字段结构。
    if (!column || !(name in requested)) throw new SqliteAdminRequestError(400, `缺少主键字段 ${name}`)
    const value = normalizeInputValue(column, requested[name])
    // 转换后的当前主键值。
    values[name] = value
    conditions.push(`${quoteIdentifier(name)} = ?`)
    params.push(value)
  }
  return { sql: conditions.join(' AND '), params, values }
}

/** 保护当前创始人账号不被底层数据操作移除后台访问能力。 */
function enforceFounderProtection(
  table: SqliteAdminTable,
  actorId: number,
  keyValues: Record<string, unknown>,
  values: Record<string, unknown> | null
): void {
  if (table.name !== 'users' || Number(keyValues.id) !== actorId) return
  if (values === null) throw new SqliteAdminRequestError(400, '不能通过 SQLite 管理删除当前创始人账号')
  if ('role' in values && values.role !== 'founder') {
    throw new SqliteAdminRequestError(400, '不能修改当前创始人的角色')
  }
  if ('status' in values && Number(values.status) !== 1) {
    throw new SqliteAdminRequestError(400, '不能禁用当前创始人账号')
  }
  if ('deleted_at' in values && values.deleted_at !== null) {
    throw new SqliteAdminRequestError(400, '不能删除当前创始人账号')
  }
}

/** 将主键对象格式化为不包含业务值的审计描述。 */
function formatKeyForAudit(key: Record<string, unknown>): string {
  return Object.entries(key).map(([name, value]) => `${name}=${String(value)}`).join(', ')
}

/** 写入一次 SQLite 底层数据管理审计日志。 */
async function appendSqliteAudit(
  connection: DbConnection,
  request: Request,
  userId: number,
  table: string,
  detail: string
): Promise<void> {
  const ip = request.ips.length ? request.ips.join(', ') : request.ip || request.socket.remoteAddress || ''
  // 当前管理请求的来源 IP 链。
  const statement = buildInsert('operation_logs', {
    user_id: userId,
    log_type: 'admin',
    target: `sqlite:${table}`,
    detail,
    ip
  })
  // 审计日志插入语句。
  await connection.exec(statement.sql, statement.params)
}

/** 查询一条主键命中的数据库行。 */
async function findRow(
  connection: DbConnection,
  table: SqliteAdminTable,
  keyCondition: { sql: string; params: unknown[] }
): Promise<Record<string, unknown> | null> {
  const rows = await connection.query<Record<string, unknown>>(
    `SELECT * FROM ${quoteIdentifier(table.name)} WHERE ${keyCondition.sql} LIMIT 1`,
    keyCondition.params
  )
  // 主键命中的数据库行。
  return rows[0] || null
}

/** 将 SQLite 约束错误转换为管理端可理解的冲突提示。 */
function normalizeMutationError(error: unknown): unknown {
  if (error instanceof SqliteAdminRequestError) return error
  const message = error instanceof Error ? error.message : String(error)
  // 原始数据库错误信息。
  if (/UNIQUE constraint failed/i.test(message)) return new SqliteAdminRequestError(409, '保存失败：唯一字段值已存在')
  if (/NOT NULL constraint failed/i.test(message)) return new SqliteAdminRequestError(409, '保存失败：必填字段不能为 NULL')
  if (/CHECK constraint failed/i.test(message)) return new SqliteAdminRequestError(409, '保存失败：字段值不符合数据库约束')
  if (/FOREIGN KEY constraint failed/i.test(message)) return new SqliteAdminRequestError(409, '保存失败：关联数据约束不允许此操作')
  if (/datatype mismatch/i.test(message)) return new SqliteAdminRequestError(409, '保存失败：字段类型不匹配')
  return error
}

/** 向响应写入 SQLite 管理业务错误，并返回是否已处理。 */
function respondWithSqliteAdminError(response: Response, error: unknown): boolean {
  const normalized = normalizeMutationError(error)
  // 可返回给管理端的规范化错误。
  if (!(normalized instanceof SqliteAdminRequestError)) return false
  response.status(normalized.status).json({ code: normalized.status, message: normalized.message, data: null })
  return true
}

/** 注册仅创始人可访问的 SQLite 数据查看与结构化 CRUD 路由。 */
export function registerSqliteAdminRoutes(app: Express, dependencies: SqliteAdminRouteDependencies): void {
  const { ok, requireFounder, getDb, onMutation } = dependencies
  // 主服务提供的响应、鉴权、数据库与运行时刷新入口。

  /** 数据写入提交后刷新相关运行时状态，失败只记录告警以避免客户端重复提交。 */
  async function refreshRuntimeState(table: string): Promise<void> {
    if (!onMutation) return
    try {
      await onMutation(table)
    } catch (error) {
      console.warn('[sqlite-admin] 数据已保存，但运行时状态刷新失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  /** 创始人读取全部业务数据表及行数。 */
  app.get('/api/admin/sqlite/tables', async (request, response, next: NextFunction) => {
    const founder = requireFounder(request, response)
    // 当前创始人。
    if (!founder) return
    try {
      const db = getDb()
      // 当前 SQLite 数据库客户端。
      const rawTables = await db.query<RawTableInfo>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
      )
      // 全部业务数据表。
      const tables = [] as Array<{ name: string; comment: string; rowCount: number; editable: boolean }>
      // 返回给管理端的表摘要。
      for (const rawTable of rawTables) {
        const table = await describeTable(db, rawTable.name)
        // 当前表结构。
        const countRows = await db.query<{ total: number }>(`SELECT COUNT(*) AS total FROM ${quoteIdentifier(table.name)}`)
        // 当前表总行数。
        tables.push({
          name: table.name,
          comment: table.comment,
          rowCount: Number(countRows[0]?.total || 0),
          editable: table.editable
        })
      }
      response.json(ok({ database: db.describe(), tables }))
    } catch (error) {
      if (!respondWithSqliteAdminError(response, error)) next(error)
    }
  })

  /** 创始人分页读取指定业务表数据与字段结构。 */
  app.get('/api/admin/sqlite/tables/:table/rows', async (request, response, next: NextFunction) => {
    const founder = requireFounder(request, response)
    // 当前创始人。
    if (!founder) return
    try {
      const db = getDb()
      // 当前 SQLite 数据库客户端。
      const table = await describeTable(db, request.params.table)
      // 请求指定的业务表结构。
      response.json(ok(await queryRows(db, table, request.query as Record<string, unknown>)))
    } catch (error) {
      if (!respondWithSqliteAdminError(response, error)) next(error)
    }
  })

  /** 创始人向指定业务表新增一行数据。 */
  app.post('/api/admin/sqlite/tables/:table/rows', async (request, response, next: NextFunction) => {
    const founder = requireFounder(request, response)
    // 当前创始人。
    if (!founder) return
    try {
      const db = getDb()
      // 当前 SQLite 数据库客户端。
      const table = await describeTable(db, request.params.table)
      // 请求指定的业务表结构。
      const values = normalizeWriteValues(table, request.body?.values, 'create')
      // 校验并转换后的新增字段。
      const created = await db.transaction(async (connection) => {
        const names = Object.keys(values)
        // 本次新增显式写入的字段名。
        const statementSql = names.length
          ? `INSERT INTO ${quoteIdentifier(table.name)} (${names.map(quoteIdentifier).join(', ')}) VALUES (${placeholders(names.length)})`
          : `INSERT INTO ${quoteIdentifier(table.name)} DEFAULT VALUES`
        // 参数化新增语句。
        const inserted = await connection.exec(statementSql, names.map((name) => values[name]))
        // 数据库新增结果。
        const keyValues: Record<string, unknown> = {}
        // 新增行的主键值。
        for (const name of table.primaryKeys) {
          const column = table.columns.find((item) => item.name === name)
          // 当前主键字段结构。
          if (column?.autoIncrement && !(name in values)) keyValues[name] = inserted.insertId
          else if (name in values) keyValues[name] = values[name]
          else throw new SqliteAdminRequestError(409, `无法确定新增行的主键 ${name}`)
        }
        const key = buildKeyCondition(table, keyValues)
        // 新增行的参数化主键条件。
        const row = await findRow(connection, table, key)
        // 新增完成后的完整数据库行。
        if (!row) throw new SqliteAdminRequestError(409, '新增完成后无法读取该行')
        await appendSqliteAudit(
          connection,
          request,
          founder.id,
          table.name,
          `新增数据行（${formatKeyForAudit(keyValues)}；字段：${names.join(', ') || '默认值'}）`
        )
        return row
      })
      // 事务提交后的新增行。
      await refreshRuntimeState(table.name)
      response.status(201).json(ok({ key: extractRowKey(table, created), values: serializeRecord(created) }, '数据行已新增'))
    } catch (error) {
      if (!respondWithSqliteAdminError(response, error)) next(error)
    }
  })

  /** 创始人按主键修改指定业务表的一行数据。 */
  app.put('/api/admin/sqlite/tables/:table/rows', async (request, response, next: NextFunction) => {
    const founder = requireFounder(request, response)
    // 当前创始人。
    if (!founder) return
    try {
      const db = getDb()
      // 当前 SQLite 数据库客户端。
      const table = await describeTable(db, request.params.table)
      // 请求指定的业务表结构。
      const key = buildKeyCondition(table, request.body?.key)
      // 参数化主键条件。
      const values = normalizeWriteValues(table, request.body?.values, 'update')
      // 校验并转换后的修改字段。
      enforceFounderProtection(table, founder.id, key.values, values)
      const updated = await db.transaction(async (connection) => {
        const existing = await findRow(connection, table, key)
        // 修改前的数据库行。
        if (!existing) throw new SqliteAdminRequestError(404, '数据行不存在')
        const names = Object.keys(values)
        // 本次修改的字段名。
        const assignments = names.map((name) => `${quoteIdentifier(name)} = ?`).join(', ')
        // 参数化字段赋值语句。
        const result = await connection.exec(
          `UPDATE ${quoteIdentifier(table.name)} SET ${assignments} WHERE ${key.sql}`,
          [...names.map((name) => values[name]), ...key.params]
        )
        // 数据库修改结果。
        if (result.affectedRows !== 1) throw new SqliteAdminRequestError(409, '数据行已发生变化，请刷新后重试')
        await appendSqliteAudit(
          connection,
          request,
          founder.id,
          table.name,
          `修改数据行（${formatKeyForAudit(key.values)}；字段：${names.join(', ')}）`
        )
        const row = await findRow(connection, table, key)
        // 修改后的完整数据库行。
        if (!row) throw new SqliteAdminRequestError(409, '修改完成后无法读取该行')
        return row
      })
      // 事务提交后的修改行。
      await refreshRuntimeState(table.name)
      response.json(ok({ key: extractRowKey(table, updated), values: serializeRecord(updated) }, '数据行已保存'))
    } catch (error) {
      if (!respondWithSqliteAdminError(response, error)) next(error)
    }
  })

  /** 创始人按主键删除指定业务表的一行数据。 */
  app.delete('/api/admin/sqlite/tables/:table/rows', async (request, response, next: NextFunction) => {
    const founder = requireFounder(request, response)
    // 当前创始人。
    if (!founder) return
    try {
      const db = getDb()
      // 当前 SQLite 数据库客户端。
      const table = await describeTable(db, request.params.table)
      // 请求指定的业务表结构。
      const key = buildKeyCondition(table, request.body?.key)
      // 参数化主键条件。
      enforceFounderProtection(table, founder.id, key.values, null)
      const removed = await db.transaction(async (connection) => {
        const existing = await findRow(connection, table, key)
        // 删除前的完整数据库行。
        if (!existing) throw new SqliteAdminRequestError(404, '数据行不存在')
        const result = await connection.exec(
          `DELETE FROM ${quoteIdentifier(table.name)} WHERE ${key.sql}`,
          key.params
        )
        // 数据库删除结果。
        if (result.affectedRows !== 1) throw new SqliteAdminRequestError(409, '数据行已发生变化，请刷新后重试')
        await appendSqliteAudit(
          connection,
          request,
          founder.id,
          table.name,
          `删除数据行（${formatKeyForAudit(key.values)}）`
        )
        return existing
      })
      // 事务提交前保存的被删除行。
      await refreshRuntimeState(table.name)
      response.json(ok({ key: extractRowKey(table, removed), values: serializeRecord(removed) }, '数据行已删除'))
    } catch (error) {
      if (!respondWithSqliteAdminError(response, error)) next(error)
    }
  })
}
