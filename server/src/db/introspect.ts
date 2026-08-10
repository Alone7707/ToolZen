import type { DbClient } from './types'
import { quoteIdentifier } from './sql'

/**
 * 表结构探测与增量迁移。
 *
 * 用 sqlite_master 与 PRAGMA 读取结构，驱动细节封在这里，
 * schema.ts 只调用语义化的 hasColumn / ensureIndex 等。
 */

/** 列出当前库里的所有表。 */
export async function listTables(db: DbClient): Promise<string[]> {
  const rows = await db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  // 用户表清单。
  return rows.map((row) => row.name)
}

/** 读取表的列信息（名称 → 类型）。 */
export async function describeColumns(db: DbClient, table: string): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  // 列名到类型的映射。
  const rows = await db.query<{ name?: string; type?: string }>(`PRAGMA table_info(${quoteIdentifier(table)})`)
  for (const row of rows) result.set(String(row.name || ''), String(row.type || '').toLowerCase())
  return result
}

/** 判断表是否已有指定字段。 */
export async function hasColumn(db: DbClient, table: string, column: string): Promise<boolean> {
  return (await describeColumns(db, table)).has(column)
}

/** 新增字段（已存在时静默跳过，保证幂等）。 */
export async function addColumn(db: DbClient, table: string, columnSql: string): Promise<void> {
  await db.exec(`ALTER TABLE ${quoteIdentifier(table)} ADD COLUMN ${columnSql}`)
}

/** 删除已废弃字段（字段不存在时静默跳过）。 */
export async function dropColumn(db: DbClient, table: string, column: string): Promise<void> {
  if (!(await hasColumn(db, table, column))) return
  await db.exec(`ALTER TABLE ${quoteIdentifier(table)} DROP COLUMN ${quoteIdentifier(column)}`)
  console.log(`[db] 已删除废弃字段 ${table}.${column}`)
}

/**
 * 删除已废弃的表（表不存在时静默跳过）。
 *
 * 给功能下线用：TABLES 里移掉定义只能让新库不再建表，
 * 已经跑起来的库还留着旧表和数据，得显式 DROP 才干净。
 */
export async function dropTable(db: DbClient, table: string): Promise<void> {
  if (!(await listTables(db)).includes(table)) return
  await db.exec(`DROP TABLE ${quoteIdentifier(table)}`)
  console.log(`[db] 已删除废弃表 ${table}`)
}

/** 判断索引是否存在。 */
export async function hasIndex(db: DbClient, table: string, indexName: string): Promise<boolean> {
  const rows = await db.query<{ name?: string }>(`PRAGMA index_list(${quoteIdentifier(table)})`)
  // 该表的索引清单。
  return rows.some((row) => String(row.name || '') === indexName)
}

/**
 * SQLite 的索引名在整库唯一，而表定义里 idx_user_id 被 6 张表共用，
 * 因此真实索引名统一带上表名前缀。
 */
export function resolveIndexName(table: string, indexName: string): string {
  return `${table}_${indexName}`
}

/** 确保索引存在。 */
export async function ensureIndex(db: DbClient, table: string, indexName: string, columns: string[], unique = false): Promise<void> {
  const name = resolveIndexName(table, indexName)
  // 带表名前缀的真实索引名。
  if (await hasIndex(db, table, name)) return
  const columnSql = columns.map(quoteIdentifier).join(', ')
  // 索引列。
  await db.exec(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${quoteIdentifier(name)} ON ${quoteIdentifier(table)} (${columnSql})`)
}
