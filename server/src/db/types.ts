/**
 * 数据库抽象层的公共类型。
 *
 * 服务端只使用 SQLite，驱动细节收口在 server/src/db/ 内部，
 * 业务代码只依赖这里定义的 DbClient / DbConnection 接口。
 */

/** 单条语句的执行结果。 */
export type ExecResult = {
  /** 自增主键（无自增列时为 0）。 */
  insertId: number
  /** 受影响行数。 */
  affectedRows: number
}

/** 可执行 SQL 的连接（连接池或事务内的独占连接）。 */
export interface DbConnection {
  /** 执行查询，返回行数组。 */
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>
  /** 执行写入 / DDL，返回影响行数与自增主键。 */
  exec(sql: string, params?: unknown[]): Promise<ExecResult>
}

/** 数据库客户端：连接 + 事务 + 元信息。 */
export interface DbClient extends DbConnection {
  /** 在事务中执行；回调抛错自动回滚。 */
  transaction<T>(handler: (connection: DbConnection) => Promise<T>): Promise<T>
  /** 人类可读的连接目标描述，用于启动日志与后台展示。 */
  describe(): string
  /** 连通性探测，失败抛错。 */
  ping(): Promise<void>
  /** 关闭连接。 */
  close(): Promise<void>
}

/** SQLite 连接参数。 */
export type SqliteOptions = {
  /** 数据库文件绝对路径。 */
  file: string
}
