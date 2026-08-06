import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DbClient, DbConnection, ExecResult, SqliteOptions } from './types'

/**
 * SQLite 驱动实现（better-sqlite3）。
 *
 * better-sqlite3 是同步 API，这里包成 Promise 以对齐 DbConnection 接口。
 * 由于同步执行 + 单连接，事务期间必须独占：否则事务体内的 await 会让别的请求
 * 把语句插进同一个未提交的事务里。所有语句因此走一条串行队列。
 */

/** better-sqlite3 预编译语句的最小结构（避免强依赖其类型包）。 */
type SqliteStatement = {
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): { lastInsertRowid: number | bigint; changes: number }
}

/** better-sqlite3 数据库句柄的最小结构。 */
type SqliteDatabase = {
  prepare(sql: string): SqliteStatement
  pragma(source: string): unknown
  close(): void
}

/** SQLite 只接受 number / string / bigint / Buffer / null，其余类型需先归一。 */
function toBindValue(value: unknown): unknown {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return value
  if (typeof value === 'object') return JSON.stringify(value)
  return value
}

/** 判断语句是否返回结果集，决定用 all() 还是 run()。 */
function isReadingStatement(sql: string): boolean {
  return /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql)
}

/** better-sqlite3 是原生模块，包名写成变量：绕开打包器的静态分析，交给运行时按需加载。 */
const SQLITE_MODULE = 'better-sqlite3'

/** 懒加载 better-sqlite3 构造函数。 */
async function loadSqliteConstructor(): Promise<new (file: string) => SqliteDatabase> {
  try {
    const moduleExports = (await import(SQLITE_MODULE)) as { default?: unknown }
    // CJS 包，interop 后构造函数在 default 上。
    return (moduleExports.default || moduleExports) as new (file: string) => SqliteDatabase
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    // 原始加载错误。
    throw new Error(`SQLite 驱动加载失败，请确认已安装 better-sqlite3（原生模块，需要编译或预编译包）：${reason}`)
  }
}

/** 创建 SQLite 客户端；库文件所在目录不存在时自动创建。 */
export async function createSqliteClient(options: SqliteOptions): Promise<DbClient> {
  mkdirSync(dirname(options.file), { recursive: true })
  const SqliteConstructor = await loadSqliteConstructor()
  // 数据库构造函数。
  const database = new SqliteConstructor(options.file)
  // SQLite 句柄。
  database.pragma('journal_mode = WAL')
  database.pragma('foreign_keys = ON')
  database.pragma('busy_timeout = 5000')

  /** 同步执行一条语句。 */
  const runStatement = (sql: string, params: unknown[]): { rows: unknown[]; result: ExecResult } => {
    const statement = database.prepare(sql)
    // 预编译语句。
    const bindings = params.map(toBindValue)
    // 归一后的绑定参数。
    if (isReadingStatement(sql)) {
      return { rows: statement.all(...bindings), result: { insertId: 0, affectedRows: 0 } }
    }
    const outcome = statement.run(...bindings)
    // 写入结果。
    return { rows: [], result: { insertId: Number(outcome.lastInsertRowid || 0), affectedRows: Number(outcome.changes || 0) } }
  }

  let queue: Promise<unknown> = Promise.resolve()
  // 串行队列：保证事务期间没有其他语句插队。

  /** 把任务排进串行队列。 */
  const enqueue = <T>(task: () => Promise<T> | T): Promise<T> => {
    const settled = queue.then(task, task)
    // 前一个任务无论成功失败都要继续排后面的任务。
    queue = settled.then(
      () => undefined,
      () => undefined
    )
    return settled
  }

  /** 不经队列的直连执行器，仅供已持锁的事务体使用。 */
  const rawConnection: DbConnection = {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      return runStatement(sql, params).rows as T[]
    },
    async exec(sql: string, params: unknown[] = []): Promise<ExecResult> {
      return runStatement(sql, params).result
    }
  }

  return {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      return enqueue(() => runStatement(sql, params).rows as T[])
    },
    async exec(sql: string, params: unknown[] = []): Promise<ExecResult> {
      return enqueue(() => runStatement(sql, params).result)
    },
    async transaction<T>(handler: (connection: DbConnection) => Promise<T>): Promise<T> {
      return enqueue(async () => {
        runStatement('BEGIN IMMEDIATE', [])
        try {
          const result = await handler(rawConnection)
          // 事务体的返回值。
          runStatement('COMMIT', [])
          return result
        } catch (error) {
          try {
            runStatement('ROLLBACK', [])
          } catch {
            /* 事务已被 SQLite 自动回滚时 ROLLBACK 会报错，忽略即可 */
          }
          throw error
        }
      })
    },
    describe(): string {
      return `SQLite ${options.file}`
    },
    async ping(): Promise<void> {
      await enqueue(() => runStatement('SELECT 1', []))
    },
    async close(): Promise<void> {
      await enqueue(() => database.close())
    }
  }
}
