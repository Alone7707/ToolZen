import type { DbConnection, ExecResult } from './types'

/**
 * SQL 构造辅助。
 *
 * 业务代码不手写 upsert / IN (?) 这类语句，统一走这里的构造函数。
 */

/** SQLite 里表示「当前时刻」的表达式，格式与 Date.toISOString() 完全一致。 */
export const SQLITE_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

/** 标识符引用。SQLite 接受反引号。 */
export function quoteIdentifier(name: string): string {
  return '`' + String(name).replace(/`/g, '``') + '`'
}

/** 生成 count 个逗号分隔的占位符。 */
export function placeholders(count: number): string {
  return new Array(Math.max(0, count)).fill('?').join(', ')
}

/** upsert 的冲突处理配置。 */
export type UpsertOptions = {
  /** 冲突目标（唯一键列组合），可以有多个；SQLite 必须逐个点名。 */
  conflicts: string[][]
  /** 命中冲突时要覆盖的列。 */
  update: string[]
}

/** 构造 upsert 语句。 */
export function buildUpsert(
  table: string,
  row: Record<string, unknown>,
  options: UpsertOptions
): { sql: string; params: unknown[] } {
  const columns = Object.keys(row)
  // 写入列。
  const head = `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${placeholders(columns.length)})`
  // INSERT 主体。
  const params = columns.map((column) => row[column])
  // 绑定参数，顺序与列一致。

  const assignments = options.update.map((column) => `${quoteIdentifier(column)}=excluded.${quoteIdentifier(column)}`).join(', ')
  // SQLite 用 excluded.col 引用待插入值。
  const clauses = options.conflicts
    .map((target) => ` ON CONFLICT(${target.map(quoteIdentifier).join(', ')}) DO UPDATE SET ${assignments}`)
    .join('')
  // 多个唯一键要逐个声明冲突目标，SQLite 3.35+ 支持串联多条 ON CONFLICT。
  return { sql: `${head}${clauses}`, params }
}

/** 执行 upsert。 */
export async function upsert(
  connection: DbConnection,
  table: string,
  row: Record<string, unknown>,
  options: UpsertOptions
): Promise<ExecResult> {
  const statement = buildUpsert(table, row, options)
  // 渲染后的语句。
  return connection.exec(statement.sql, statement.params)
}

/** 构造普通 INSERT：列名与占位符显式展开，不依赖驱动的对象展开语法糖。 */
export function buildInsert(table: string, row: Record<string, unknown>): { sql: string; params: unknown[] } {
  const columns = Object.keys(row)
  // 写入列。
  return {
    sql: `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${placeholders(columns.length)})`,
    params: columns.map((column) => row[column])
  }
}

/**
 * 构造 `col IN (...)` 条件。
 * SQLite 不会把数组自动展开进单个 `?`，必须按元素个数生成占位符。
 */
export function buildInClause(column: string, values: unknown[]): { sql: string; params: unknown[] } {
  return { sql: `${quoteIdentifier(column)} IN (${placeholders(values.length)})`, params: [...values] }
}

/**
 * 把数据库返回的时间值转成 Date。
 * SQLite 把时间存成 ISO-8601 字符串，使用 getTime() 前需要统一。
 */
export function fromDbDateTime(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'number') return new Date(value)
  if (typeof value === 'string' && value) {
    const parsed = new Date(value)
    // 解析结果。
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  return null
}
