import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { DbClient } from './types'
import { createSqliteClient } from './sqlite-client'

/**
 * 数据库客户端的全局入口。
 *
 * 业务代码一律通过 getDb() 拿连接，不直接持有驱动句柄，
 * 这样驱动细节与库文件位置的变化对调用方透明。
 */

/** 运行时可覆盖的配置项，由后台写入，优先级高于环境变量。 */
export type RuntimeConfig = Record<string, never>

let client: DbClient | null = null
// 当前数据库客户端。

/** 数据目录：SQLite 库文件、插件包、备份都放在这里，Docker 只需要挂载这一个卷。 */
export function getDataDir(): string {
  const configured = String(process.env.DATA_DIR || '').trim()
  // 自定义数据目录。
  return configured ? resolve(configured) : join(process.cwd(), 'data')
}

/** 运行时配置文件路径。 */
export function getRuntimeConfigFile(): string {
  return join(getDataDir(), 'runtime-config.json')
}

/**
 * 插件包落盘目录：`<数据目录>/store-packages/<插件 code>/<版本>/**`。
 *
 * 必须走 getDataDir() 而不是 `process.cwd()`：DATA_DIR 被指到别处时（Docker 里就是
 * `/app/data`），库、插件包、备份必须待在同一卷里——它们要被同一个压缩包一起备份、
 * 一起还原。Docker 下 cwd 恰好也是 /app，两种算法结果相同，所以这个差别一直没暴露；
 * 换个目录部署就会分家，表现为备份包里没有插件包。
 *
 * 只在函数里算、不在模块顶层求值：ESM 的 import 先于模块体执行，而 DATA_DIR 是
 * main.ts 的 loadEnvFiles() 在模块体里才写进 process.env 的，顶层求值会读到空值。
 */
export function getStorePackagesDir(): string {
  return join(getDataDir(), 'store-packages')
}

/** 读取运行时配置，文件不存在或损坏时返回空配置。 */
export function readRuntimeConfig(): RuntimeConfig {
  const file = getRuntimeConfigFile()
  // 配置文件路径。
  if (!existsSync(file)) return {} as RuntimeConfig
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as RuntimeConfig
    // 解析结果。
    return parsed && typeof parsed === 'object' ? parsed : ({} as RuntimeConfig)
  } catch (error) {
    console.warn('[db] 运行时配置读取失败，回退到环境变量：' + (error instanceof Error ? error.message : String(error)))
    return {} as RuntimeConfig
  }
}

/** 写入运行时配置（合并式更新）。 */
export function writeRuntimeConfig(patch: RuntimeConfig): RuntimeConfig {
  const merged = { ...readRuntimeConfig(), ...patch }
  // 合并后的配置。
  const file = getRuntimeConfigFile()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(merged, null, 2), 'utf8')
  return merged
}

/** SQLite 库文件路径，相对路径按数据目录解析。 */
export function resolveSqliteFile(): string {
  const configured = String(process.env.DB_SQLITE_FILE || '').trim()
  // 自定义库文件路径。
  if (!configured) {
    return join(getDataDir(), 'toolzen.db')
  }
  return isAbsolute(configured) ? configured : resolve(process.cwd(), configured)
}

/** 新建一个客户端（不影响全局状态）。 */
export async function createClient(): Promise<DbClient> {
  return createSqliteClient({ file: resolveSqliteFile() })
}

/** 初始化全局客户端。 */
export async function initDb(): Promise<DbClient> {
  const created = await createClient()
  // 新建的客户端。
  client = created
  return created
}

/** 取全局客户端；未初始化说明启动流程有问题（编程错误）。 */
export function getDb(): DbClient {
  if (!client) {
    throw new Error('数据库尚未初始化：检查 initializeStorage() 是否已执行')
  }
  return client
}

/** 替换全局客户端，返回被替换掉的旧客户端。 */
export function setDb(next: DbClient): DbClient | null {
  const previous = client
  // 旧客户端，由调用方决定何时关闭。
  client = next
  return previous
}

/** 客户端是否已就绪。 */
export function isDbReady(): boolean {
  return client !== null
}

export type { DbClient, DbConnection, ExecResult } from './types'
