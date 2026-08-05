import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import cors from 'cors'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import dotenv from 'dotenv'
import mysql, { Pool, PoolConnection } from 'mysql2/promise'
import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { registerStoreRoutes, seedOfficialStorePlugins } from './store'
import {
  consumeEmailVerificationCode,
  ensureEmailVerificationTable,
  getEmailCodePolicy,
  isEmailSendingConfigured,
  issueEmailVerificationCode,
  normalizeEmail,
  validateEmail
} from './email'

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

type User = {
  id: number
  username: string
  password: string
  nickname: string
  avatar?: string
  email?: string
  status: number
  lastLoginTime?: string
}
type AuthPayload = {
  id: number
  username: string
}

type QuickLink = {
  id: number
  userId: number
  title: string
  url: string
  icon?: string
  keywords: string
  category: string
  sortOrder: number
  openCount: number
  favorite: boolean
  status: number
  createdAt: string
}

type Plugin = {
  id: number
  userId?: number
  name: string
  code: string
  description: string
  keywords: string[]
  enabled: boolean
  pluginType?: 'builtin' | 'local' | 'remote'
  entry?: string
  icon?: string
  version?: string
  author?: string
  permissions?: string[]
  config?: Record<string, string | number | boolean>
}

type UserPluginItem = {
  id: number
  userId: number
  pluginId: number
  isEnabled: boolean
  sortOrder: number
  installTime: string
  updatedAt: string
}

type ClipboardItem = {
  id: number
  userId: number
  contentType: string
  content: string
  sourceApp: string
  favorite: boolean
  createdAt: string
}

type CommandItem = {
  id: number
  userId: number
  commandName: string
  commandKey: string
  commandType: string
  commandValue: string
  runCount: number
}

type OperationLog = {
  id: number
  userId: number
  type: string
  target: string
  detail: string
  createdAt: string
}

type SearchHistoryItem = {
  id: number
  userId: number
  keyword: string
  resultType: string
  title: string
  description: string
  createdAt: string
}

type SearchResultItem = {
  type: string
  title: string
  description: string
  action: string
  value: string
  matchRank: number
  typeRank: number
  usage: number
  recentAt: string
}

type UserSettingsSnapshot = Record<string, string | number | boolean>

type UserSettingsByUser = Record<string, UserSettingsSnapshot>

type PluginConfigValue = string | number | boolean

type PluginConfigSnapshot = Record<string, PluginConfigValue>

type UserPluginConfigs = Record<string, Record<string, PluginConfigSnapshot>>

type Database = {
  users: User[]
  quickLinks: QuickLink[]
  plugins: Plugin[]
  userPlugins: UserPluginItem[]
  clipboard: ClipboardItem[]
  commands: CommandItem[]
  logs: OperationLog[]
  searchHistory: SearchHistoryItem[]
  userSettings: UserSettingsSnapshot
  userSettingsByUser: UserSettingsByUser
  userPluginConfigs: UserPluginConfigs
}

const app = express()
// Express 应用实例。
app.disable('x-powered-by')
const port = Number(process.env.PORT || 3000)
// HTTP 服务端口。
const isProduction = process.env.NODE_ENV === 'production'
// 是否生产环境。
const jwtSecretFromEnv = String(process.env.JWT_SECRET || '').trim()
// 环境变量中的 JWT 密钥。
if (isProduction && (!jwtSecretFromEnv || jwtSecretFromEnv === 'personal_tools_secret' || jwtSecretFromEnv === 'change_me')) {
  throw new Error('生产环境必须设置强随机 JWT_SECRET，禁止使用默认值')
}
const jwtSecret = jwtSecretFromEnv || 'personal_tools_secret'
// JWT 签名密钥。
if (!jwtSecretFromEnv || jwtSecretFromEnv === 'personal_tools_secret' || jwtSecretFromEnv === 'change_me') {
  console.warn('[security] JWT_SECRET 使用默认/弱值，仅可用于本地开发，生产环境务必替换')
}
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS || 0)
// 前置反向代理层数：>0 时信任 X-Forwarded-For，限流才能拿到真实客户端 IP。
if (trustProxyHops > 0) {
  app.set('trust proxy', trustProxyHops)
}
const corsOrigins = String(process.env.CORS_ORIGINS || '')
  .split(',')
  .map((item) => item.trim().replace(/\/+$/, ''))
  .filter(Boolean)
// 允许跨域访问的来源白名单（浏览器场景）。
if (isProduction && !corsOrigins.length) {
  console.warn('[security] 未配置 CORS_ORIGINS，将拒绝所有带 Origin 的跨域请求；桌面客户端不受影响。')
}

const imageBedUrl = String(process.env.IMAGE_BED_URL || 'https://img.770733914.xyz').trim().replace(/\/+$/, '')
// K-Vault 图床根地址（仅服务端使用）。
const imageBedToken = String(process.env.IMAGE_BED_TOKEN || '').trim()
// K-Vault API Token（仅服务端使用，禁止下发到客户端）。
const dbHost = process.env.DB_HOST || '10.0.0.1'
// MySQL 主机地址。
const dbPort = Number(process.env.DB_PORT || 3306)
// MySQL 端口。
const dbUsername = process.env.DB_USERNAME || 'root'
// MySQL 用户名。
const dbPassword = process.env.DB_PASSWORD || ''
// MySQL 密码。
const dbDatabase = process.env.DB_DATABASE || 'personal_tools'
// MySQL 数据库名。
const dbConnectRetries = Number(process.env.DB_CONNECT_RETRIES || 1)
// MySQL 初始化重试次数。
const dbConnectRetryDelay = Number(process.env.DB_CONNECT_RETRY_DELAY_MS || 2000)
// MySQL 初始化重试间隔毫秒数。
let mysqlPool: Pool | null = null
// MySQL 连接池。
const snapshotStore = new AsyncLocalStorage<RequestScope>()
// 请求作用域的数据快照。多个请求并发时各自持有独立快照，互不覆盖。
const defaultDatabase: Database = {
  users: [],
  quickLinks: [
    { id: 1, userId: 1, title: 'GitHub', url: 'https://github.com', keywords: 'github,code', category: 'Dev', sortOrder: 0, openCount: 0, favorite: true, status: 1, createdAt: new Date().toISOString() },
    { id: 2, userId: 1, title: 'ChatGPT', url: 'https://chat.openai.com', keywords: 'ai,chatgpt', category: 'AI', sortOrder: 1, openCount: 0, favorite: true, status: 1, createdAt: new Date().toISOString() }
  ],
  plugins: [
    { id: 1, name: '编码助手', code: 'encoding_assistant', description: '编码、解码、哈希与常用格式转换', keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'], enabled: true, pluginType: 'builtin', version: '1.0.0', author: 'system' }
  ],
  userPlugins: [],
  clipboard: [],
  commands: [
    { id: 1, userId: 1, commandName: '打开 GitHub', commandKey: 'github', commandType: 'open_url', commandValue: 'https://github.com', runCount: 0 }
  ],
  logs: [],
  searchHistory: [],
  userSettings: {},
  userSettingsByUser: {},
  userPluginConfigs: {}
}
// 默认开发数据。
/** 合并服务端内置插件，保留已有插件状态并修正冲突 ID。*/
function mergeDefaultPlugins(plugins: Plugin[]): Plugin[] {
  const pluginMap = new Map<string, Plugin>()
  // 插件编码映射。
  for (const plugin of defaultDatabase.plugins) {
    pluginMap.set(plugin.code, plugin)
  }

  for (const plugin of plugins) {
    if (plugin.pluginType === 'builtin' && plugin.code !== 'encoding_assistant') continue
    pluginMap.set(plugin.code, { ...pluginMap.get(plugin.code), ...plugin })
  }

  const mergedPlugins = Array.from(pluginMap.values())
  // 合并后的插件列表。
  const usedIds = new Set<number>()
  // 已使用的插件 ID。
  let nextPluginId = mergedPlugins.reduce((maxId, plugin) => Math.max(maxId, plugin.id), 0) + 1
  // 下一个可用插件 ID。
  return mergedPlugins.map((plugin) => {
    if (!usedIds.has(plugin.id)) {
      usedIds.add(plugin.id)
      return plugin
    }

    const normalizedPlugin = { ...plugin, id: nextPluginId++ }
    // 修正 ID 后的插件。
    usedIds.add(normalizedPlugin.id)
    return normalizedPlugin
  })
}

/** 判断插件是否对指定用户可见。*/
function isPluginVisibleToUser(plugin: Plugin, userId: number): boolean {
  return plugin.pluginType === 'builtin' || !plugin.userId || plugin.userId === userId
}

/** 判断插件是否为基础功能（内置，随客户端提供，无需安装）。 */
function isBaseFeature(plugin: Plugin): boolean {
  return plugin.pluginType === 'builtin'
}

function normalizeUserPlugins(plugins: Plugin[], userPlugins: UserPluginItem[] = [], users: User[] = []): UserPluginItem[] {
  const userIds = users.length ? users.map((user) => user.id) : [1]
  // 需要补齐插件状态的用户 ID 列表。
  const userPluginMap = new Map<string, UserPluginItem>()
  // 用户插件状态映射。
  for (const item of userPlugins) {
    userPluginMap.set(`${item.userId || 1}:${item.pluginId}`, item)
  }

  const now = new Date().toISOString()
  // 默认状态时间。
  let nextUserPluginId = userPlugins.reduce((maxId, item) => Math.max(maxId, item.id), 0) + 1
  // 下一个用户插件状怂ID。
  return userIds.flatMap((userId) => plugins.filter((plugin) => !isBaseFeature(plugin) && isPluginVisibleToUser(plugin, userId)).map((plugin, index) => {
    const existingItem = userPluginMap.get(`${userId}:${plugin.id}`)
    // 已存在的用户插件状态。
    if (existingItem) {
      return {
        ...existingItem,
        userId,
        pluginId: plugin.id,
        isEnabled: Boolean(existingItem.isEnabled),
        sortOrder: Number(existingItem.sortOrder || index),
        installTime: existingItem.installTime || now,
        updatedAt: existingItem.updatedAt || now
      }
    }

    const defaultPlugin = defaultDatabase.plugins.find((item) => item.code === plugin.code)
    // 内置插件默认配置。
    return {
      id: nextUserPluginId++,
      userId,
      pluginId: plugin.id,
      isEnabled: defaultPlugin?.enabled ?? plugin.enabled,
      sortOrder: index,
      installTime: now,
      updatedAt: now
    }
  }))
}

/** 按用户安装状态覆盖插件启停字段。*/
function applyUserPluginStates(plugins: Plugin[], userPlugins: UserPluginItem[], userId = 1): Plugin[] {
  const userPluginMap = new Map(userPlugins.filter((item) => item.userId === userId).map((item) => [item.pluginId, item]))
  // 用户插件状态映射。
  return plugins.map((plugin) => {
    // 基础功能不参与安装/启停，恒为启用。
    if (isBaseFeature(plugin)) return { ...plugin, enabled: true }
    const userPlugin = userPluginMap.get(plugin.id)
    // 当前插件对应的用户状态。
    return userPlugin ? { ...plugin, enabled: userPlugin.isEnabled } : plugin
  })
}

/** 更新插件及用户安装状态的启停值。*/
function setPluginEnabled(database: Database, pluginId: number, enabled: boolean, userId = 1): void {
  const now = new Date().toISOString()
  // 更新时间。
  if (userId === 1) {
    database.plugins = database.plugins.map((plugin) => plugin.id === pluginId ? { ...plugin, enabled } : plugin)
  }

  database.userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users).map((item) => {
    if (item.pluginId !== pluginId || item.userId !== userId) {
      return item
    }

    return { ...item, isEnabled: enabled, updatedAt: now }
  })
}

/** 标准化旧数据的用户归属字段。*/
function normalizeOwnedData(database: Database): Database {
  database.users = database.users.map((user) => ({ ...user, status: user.status ?? 1 }))
  database.plugins = database.plugins.map((plugin) => ({
    ...plugin,
    userId: plugin.pluginType === 'builtin' ? undefined : plugin.userId || 1
  }))
  database.quickLinks = database.quickLinks.map((item, index) => ({
    ...item,
    userId: item.userId || 1,
    keywords: item.keywords || '',
    category: item.category || '默认',
    sortOrder: item.sortOrder ?? index,
    favorite: Boolean(item.favorite),
    status: item.status ?? 1,
    createdAt: item.createdAt || new Date().toISOString()
  }))
  database.clipboard = database.clipboard.map((item) => ({ ...item, userId: item.userId || 1 }))
  database.commands = database.commands.map((item) => ({ ...item, userId: item.userId || 1 }))
  database.logs = database.logs.map((item) => ({ ...item, userId: item.userId || 1 }))
  database.searchHistory = database.searchHistory.map((item) => ({ ...item, userId: item.userId || 1 }))
  database.userSettingsByUser = database.userSettingsByUser || {}
  database.userSettingsByUser['1'] = database.userSettingsByUser['1'] || database.userSettings || {}
  database.userPluginConfigs = database.userPluginConfigs || {}
  database.userPluginConfigs['1'] = database.userPluginConfigs['1'] || {}
  for (const plugin of database.plugins) {
    database.userPluginConfigs['1'][String(plugin.id)] = database.userPluginConfigs['1'][String(plugin.id)] || normalizePluginConfig(plugin.config)
  }
  database.userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
  return database
}

/** 判断记录是否属于指定用户。*/
function belongsToUser(item: { userId?: number }, userId: number): boolean {
  return (item.userId || 1) === userId
}

/** 标准化插件配置快照。*/
function normalizePluginConfig(config: Record<string, PluginConfigValue> | undefined): PluginConfigSnapshot {
  return config || {}
}

/** 保存指定用户的插件配置。*/
function setUserPluginConfig(database: Database, userId: number, pluginId: number, config: PluginConfigSnapshot): void {
  const userKey = String(userId)
  // 用户配置键。
  const pluginKey = String(pluginId)
  // 插件配置键。
  database.userPluginConfigs[userKey] = database.userPluginConfigs[userKey] || {}
  database.userPluginConfigs[userKey][pluginKey] = config

  if (userId === 1) {
    database.plugins = database.plugins.map((plugin) => plugin.id === pluginId ? { ...plugin, config } : plugin)
  }
}

/** 获取指定用户的插件配置。*/
function getUserPluginConfig(database: Database, userId: number, plugin: Plugin): PluginConfigSnapshot {
  return database.userPluginConfigs[String(userId)]?.[String(plugin.id)] || normalizePluginConfig(plugin.config)
}

/** 生成带当前用户配置的插件列表。*/
function withUserPluginConfigs(database: Database, plugins: Plugin[], userId: number): Plugin[] {
  return plugins.map((plugin) => ({ ...plugin, config: getUserPluginConfig(database, userId, plugin) }))
}

/**
 * 跨域白名单。
 * 桌面客户端（Electron / 原生 HTTP）不带 Origin 头，一律放行；
 * 浏览器请求必须命中 CORS_ORIGINS，未配置时仅本地开发放行，生产环境拒绝。
 */
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true)
      return
    }
    const normalized = origin.replace(/\/+$/, '')
    // 去掉尾斜杠后的来源。
    if (corsOrigins.includes(normalized) || (!corsOrigins.length && !isProduction)) {
      callback(null, true)
      return
    }
    callback(null, false)
  },
  credentials: true
}))

/** 基础安全响应头：本服务只返回 JSON 与插件静态资源，不需要完整 helmet。 */
app.use((_request: Request, response: Response, next: NextFunction) => {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  next()
})

app.use(express.json({ limit: '12mb' }))

/** 固定窗口计数器：键 → 窗口内命中次数与窗口结束时间。 */
type RateWindow = {
  count: number
  resetAt: number
}
const rateLimitWindowMs = Math.max(1000, Number(process.env.RATE_LIMIT_WINDOW_MS || 60000))
// 限流窗口长度（毫秒）。
const authRateLimitMax = Math.max(1, Number(process.env.AUTH_RATE_LIMIT_MAX || 30))
// 单 IP 每窗口允许的认证请求数（注册/登录，防撞库）。
const apiRateLimitMax = Math.max(1, Number(process.env.API_RATE_LIMIT_MAX || 600))
// 单 IP 每窗口允许的普通接口请求数。
const rateLimitDisabled = String(process.env.RATE_LIMIT_DISABLED || '') === 'true'
// 关闭限流（仅本地压测/冒烟用）。
const rateWindows = new Map<string, RateWindow>()
// 限流计数表：单实例内存态，多实例部署时应换成 Redis 或交给网关。

/**
 * 创建固定窗口限流中间件。
 * 单进程内存实现：本服务当前是单实例部署，够用；扩到多副本后需要外部计数器，否则每个副本各放行一份额度。
 */
function createRateLimiter(scope: string, max: number) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (rateLimitDisabled) {
      next()
      return
    }

    const now = Date.now()
    // 当前时间戳。
    if (rateWindows.size > 10000) {
      for (const [key, window] of rateWindows) {
        if (window.resetAt <= now) rateWindows.delete(key)
      }
    }

    const key = scope + ':' + (request.ip || request.socket.remoteAddress || 'unknown')
    // 限流键：作用域 + 客户端 IP。
    const window = rateWindows.get(key)
    // 该键当前窗口。
    if (!window || window.resetAt <= now) {
      rateWindows.set(key, { count: 1, resetAt: now + rateLimitWindowMs })
      next()
      return
    }

    window.count += 1
    if (window.count > max) {
      response.setHeader('Retry-After', String(Math.ceil((window.resetAt - now) / 1000)))
      response.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试', data: null })
      return
    }
    next()
  }
}

app.use('/api', createRateLimiter('api', apiRateLimitMax))
app.use('/api/auth', createRateLimiter('auth', authRateLimitMax))
/** 官方插件包静态资源（远程 ESM 入口）。 */
app.use('/plugins', express.static(join(process.cwd(), 'server/public/plugins')))
app.use('/plugins', express.static(join(__dirname, '../public/plugins')))

/**
 * 每个 API 请求前从 MySQL 重新加载数据快照，并绑定到该请求的异步作用域。
 * 数据库是唯一数据源，进程内不保留跨请求的陈旧状态——否则外部改动（如清库）在重启前不会生效。
 */
app.use('/api', (request: Request, _response: Response, next: NextFunction) => {
  if (request.path.startsWith('/health') || request.path.startsWith('/base-features')) {
    next()
    return
  }

  /** 读取快照；表缺失时自愈重建一次再重试。 */
  const load = async (allowRepair: boolean): Promise<RequestScope> => {
    try {
      return await loadRequestScope()
    } catch (error) {
      // 表缺失时自愈一次：外部清库、并发建库竞态都可能导致，重建后重试。
      if (allowRepair && error && typeof error === 'object' && (error as { code?: string }).code === 'ER_NO_SUCH_TABLE') {
        console.warn('[db] 检测到表缺失，重新建表后重试：' + (error as Error).message)
        await ensureMysqlTables()
        return await load(false)
      }
      throw error
    }
  }

  // 只有「取快照」这一步进重试逻辑；next() 必须在 try 之外调用，
  // 否则下游处理器同步抛错会被当成取快照失败，触发重试并二次调用 next。
  load(true)
    .then((scope) => {
      snapshotStore.run(scope, next)
    })
    .catch(next)
})

/** 生成统一响应。*/
function ok<T>(data: T, message = 'success') {
  return { code: 200, message, data }
}

/** 从请求头中提取 Bearer Token。*/
function getBearerToken(authorization: string | undefined): string | null {
  if (!authorization?.startsWith('Bearer ')) {
    return null
  }

  return authorization.slice(7)
}

/** 根据请求头解析当前登录用户。*/
function getAuthenticatedUser(authorization: string | undefined): User | null {
  const token = getBearerToken(authorization)
  // 请求中的 Bearer Token。
  if (!token) {
    return null
  }

  try {
    const payload = jwt.verify(token, jwtSecret) as AuthPayload
    // JWT 解析后的用户载荷。
    const database = readDatabase()
    // 当前数据库。
    return database.users.find((user) => user.id === payload.id && user.username === payload.username) || null
  } catch {
    return null
  }
}

/** 校验接口请求是否携带有效 JWT。*/
function requireAuthenticatedRequest(request: Request, response: Response, next: NextFunction): void {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }
  ;(request as Request & { authUser?: User }).authUser = user
  next()
}

/** 生成用户公开资料。*/
function toUserProfile(user: User) {
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    email: user.email || null,
    avatar: user.avatar || null,
    status: user.status ?? 1,
    lastLoginTime: user.lastLoginTime || null
  }
}

/** 读取当前请求周期内的数据库快照。 */
function readDatabase(): Database {
  return requireRequestScope().database
}

/** 写入快照并增量持久化到 MySQL。 */
async function writeDatabase(database: Database): Promise<void> {
  const scope = requireRequestScope()
  // 当前请求作用域。
  normalizeOwnedData(database)
  database.userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
  database.plugins = applyUserPluginStates(database.plugins, database.userPlugins)
  scope.database = database
  await persistDatabaseToMysql(scope)
}

/** 将 JSON 字符串安全解析为对象。*/
function parseJsonValue<T>(value: string | null | undefined, fallback: T): T {
  if (!value) {
    return fallback
  }

  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

/** 将日期值转换为 ISO 字符串。*/
function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString()
  }

  if (typeof value === 'string') {
    return new Date(value).toISOString()
  }

  return new Date().toISOString()
}

/** 初始匂MySQL 数据库和表结构。*/
async function initializeMysql(): Promise<void> {
  const bootstrapConnection = await mysql.createConnection({
    host: dbHost,
    port: dbPort,
    user: dbUsername,
    password: dbPassword,
    multipleStatements: true
  })
  // 建库连接。
  await bootstrapConnection.query(`CREATE DATABASE IF NOT EXISTS \`${dbDatabase}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`)
  await bootstrapConnection.end()

  mysqlPool = mysql.createPool({
    host: dbHost,
    port: dbPort,
    user: dbUsername,
    password: dbPassword,
    database: dbDatabase,
    waitForConnections: true,
    connectionLimit: 10,
    charset: 'utf8mb4'
  })

  await ensureMysqlTables()
  const [createdTables] = await mysqlPool.query('SHOW TABLES')
  // 建表结果，用于确认表确实落在目标库中。
  console.log(`[db] ${dbDatabase} 建表完成，共 ${(createdTables as unknown[]).length} 张表`)
}

/** 确保 MySQL 表存在指定字段。*/
async function ensureMysqlColumn(tableName: string, columnName: string, columnDefinition: string): Promise<void> {
  if (!mysqlPool) {
    return
  }

  const [rows] = await mysqlPool.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE ?`, [columnName])
  // 字段查询结果。
  if ((rows as any[]).length > 0) {
    return
  }

  await mysqlPool.query(`ALTER TABLE \`${tableName}\` ADD COLUMN ${columnDefinition}`)
}

/** 删除已废弃字段（字段不存在时静默跳过，保证幂等）。 */
async function dropMysqlColumn(tableName: string, columnName: string): Promise<void> {
  if (!mysqlPool) {
    return
  }

  const [rows] = await mysqlPool.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE ?`, [columnName])
  // 字段查询结果。
  if ((rows as any[]).length === 0) {
    return
  }

  await mysqlPool.query(`ALTER TABLE \`${tableName}\` DROP COLUMN \`${columnName}\``)
  console.log(`[db] 已删除废弃字段 ${tableName}.${columnName}`)
}

/** 确保用户头像字段能够兼容历史 Base64 数据，并为后续头像 URL 留出足够空间。 */
async function ensureMysqlAvatarColumn(): Promise<void> {
  if (!mysqlPool) {
    return
  }

  const [rows] = await mysqlPool.query('SHOW COLUMNS FROM `users` LIKE ?', ['avatar'])
  // 头像字段查询结果。
  const columns = rows as Array<{ Type?: string }>
  // 当前数据库中的头像字段定义。
  if (!columns.length) {
    await mysqlPool.query("ALTER TABLE `users` ADD COLUMN avatar MEDIUMTEXT NULL COMMENT '头像地址' AFTER nickname")
    return
  }

  const columnType = String(columns[0].Type || '').toLowerCase()
  // 现有头像字段类型。
  if (!/^(mediumtext|longtext)(\s|$)/i.test(columnType)) {
    await mysqlPool.query("ALTER TABLE `users` MODIFY COLUMN avatar MEDIUMTEXT NULL COMMENT '头像地址'")
  }
}

/**
 * 确保 MySQL 表存在指定索引。
 */
async function ensureMysqlIndex(tableName: string, indexName: string, columnNames: string[]): Promise<void> {
  if (!mysqlPool) return
  const [rows] = await mysqlPool.query(`SHOW INDEX FROM \`${tableName}\` WHERE Key_name = ?`, [indexName])
  // 指定名称的现有索引记录。
  const indexExists = Array.isArray(rows) && rows.length > 0
  // 指定索引是否已经存在。
  if (indexExists) return
  const indexColumns = columnNames.map((columnName) => `\`${columnName}\``).join(', ')
  // 索引包含的字段 SQL。
  await mysqlPool.query(`ALTER TABLE \`${tableName}\` ADD INDEX \`${indexName}\` (${indexColumns})`)
}

/** 创建服务运行需要的 MySQL 表。*/
async function ensureMysqlTables(): Promise<void> {
  if (!mysqlPool) {
    return
  }

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '用户ID',
      username VARCHAR(50) NOT NULL COMMENT '用户名',
      password VARCHAR(255) NOT NULL COMMENT '密码哈希',
      nickname VARCHAR(50) DEFAULT NULL COMMENT '昵称',
      email VARCHAR(100) DEFAULT NULL COMMENT '邮箱',
      avatar MEDIUMTEXT NULL COMMENT '头像地址',
      status TINYINT NOT NULL DEFAULT 1 COMMENT '状态：1 正常，0 禁用',
      last_login_time DATETIME DEFAULT NULL COMMENT '最后登录时间',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      PRIMARY KEY (id),
      UNIQUE KEY uk_username (username),
      UNIQUE KEY uk_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS user_settings (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '设置ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      settings_json TEXT DEFAULT NULL COMMENT '设置JSON',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      PRIMARY KEY (id),
      UNIQUE KEY uk_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户设置表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS quick_links (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '链接ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      title VARCHAR(100) NOT NULL COMMENT '站点标题',
      url VARCHAR(500) NOT NULL COMMENT '站点地址',
      icon VARCHAR(500) DEFAULT NULL COMMENT '图标地址',
      keywords VARCHAR(255) DEFAULT NULL COMMENT '搜索关键词',
      category VARCHAR(50) DEFAULT NULL COMMENT '分类',
      sort_order INT NOT NULL DEFAULT 0 COMMENT '排序',
      open_count INT NOT NULL DEFAULT 0 COMMENT '打开次数',
      is_favorite TINYINT NOT NULL DEFAULT 0 COMMENT '是否收藏',
      status TINYINT NOT NULL DEFAULT 1 COMMENT '状态：1 正常，0 禁用',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='快捷链接表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS plugins (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '插件ID',
      user_id BIGINT UNSIGNED DEFAULT NULL COMMENT '用户ID，为空表示内置插件',
      name VARCHAR(100) NOT NULL COMMENT '插件名称',
      code VARCHAR(100) NOT NULL COMMENT '插件编码',
      description VARCHAR(500) DEFAULT NULL COMMENT '插件描述',
      keywords TEXT DEFAULT NULL COMMENT '关键词JSON',
      enabled TINYINT NOT NULL DEFAULT 1 COMMENT '是否启用',
      plugin_type VARCHAR(50) DEFAULT 'builtin' COMMENT '插件类型：builtin 内置，local 本地，remote 远程',
      entry VARCHAR(255) DEFAULT NULL COMMENT '入口地址',
      icon VARCHAR(500) DEFAULT NULL COMMENT '图标地址',
      version VARCHAR(20) DEFAULT '1.0.0' COMMENT '版本号',
      author VARCHAR(100) DEFAULT NULL COMMENT '作者',
      permissions_json TEXT DEFAULT NULL COMMENT '权限声明JSON',
      config_json TEXT DEFAULT NULL COMMENT '配置JSON',
      PRIMARY KEY (id),
      UNIQUE KEY uk_code (code),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='插件表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS plugin_settings (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '配置ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      plugin_id BIGINT UNSIGNED NOT NULL COMMENT '插件ID',
      setting_key VARCHAR(100) NOT NULL COMMENT '配置键',
      setting_value TEXT COMMENT '配置值',
      value_type VARCHAR(20) DEFAULT 'string' COMMENT '值类型',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      PRIMARY KEY (id),
      UNIQUE KEY uk_plugin_setting (user_id, plugin_id, setting_key),
      KEY idx_user_plugin (user_id, plugin_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='插件配置表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS user_plugins (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '用户插件ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      plugin_id BIGINT UNSIGNED NOT NULL COMMENT '插件ID',
      is_enabled TINYINT NOT NULL DEFAULT 1 COMMENT '是否启用',
      sort_order INT NOT NULL DEFAULT 0 COMMENT '排序',
      install_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '安装时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      PRIMARY KEY (id),
      UNIQUE KEY uk_user_plugin (user_id, plugin_id),
      KEY idx_user_id (user_id),
      KEY idx_plugin_id (plugin_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户插件表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS clipboard_histories (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      content_type VARCHAR(20) NOT NULL DEFAULT 'text' COMMENT '内容类型',
      content TEXT NOT NULL COMMENT '内容',
      source_app VARCHAR(100) DEFAULT NULL COMMENT '来源应用',
      favorite TINYINT NOT NULL DEFAULT 0 COMMENT '是否收藏',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='剪贴板历史表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS custom_commands (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '命令ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      command_name VARCHAR(100) NOT NULL COMMENT '命令名称',
      command_key VARCHAR(100) NOT NULL COMMENT '触发键',
      command_type VARCHAR(50) NOT NULL COMMENT '命令类型',
      command_value VARCHAR(500) NOT NULL COMMENT '命令内容',
      run_count INT NOT NULL DEFAULT 0 COMMENT '执行次数',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='自定义命令表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS operation_logs (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '日志ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      log_type VARCHAR(50) NOT NULL COMMENT '日志类型',
      target VARCHAR(255) NOT NULL COMMENT '操作对象',
      detail VARCHAR(500) DEFAULT NULL COMMENT '操作详情',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='操作日志表'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS search_histories (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID',
      keyword VARCHAR(255) NOT NULL COMMENT '关键词',
      result_type VARCHAR(50) NOT NULL COMMENT '结果类型',
      title VARCHAR(255) NOT NULL COMMENT '结果标题',
      description VARCHAR(500) DEFAULT NULL COMMENT '结果描述',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id),
      KEY idx_keyword (keyword),
      KEY idx_created_at (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='搜索历史表'
  `)

  await ensureMysqlColumn('quick_links', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID' AFTER id")
  await ensureMysqlColumn('quick_links', 'icon', "icon VARCHAR(500) DEFAULT NULL COMMENT '图标地址' AFTER url")
  await ensureMysqlColumn('quick_links', 'sort_order', "sort_order INT NOT NULL DEFAULT 0 COMMENT '排序' AFTER category")
  await ensureMysqlColumn('quick_links', 'is_favorite', "is_favorite TINYINT NOT NULL DEFAULT 0 COMMENT '是否收藏' AFTER open_count")
  await ensureMysqlColumn("quick_links", "status", "status TINYINT NOT NULL DEFAULT 1 COMMENT '状态：1 正常，0 禁用' AFTER is_favorite")
  await ensureMysqlColumn("users", "status", "status TINYINT NOT NULL DEFAULT 1 COMMENT '状态：1 正常，0 禁用' AFTER email")
  await ensureMysqlAvatarColumn()
  await ensureMysqlColumn("users", "last_login_time", "last_login_time DATETIME DEFAULT NULL COMMENT '最后登录时间' AFTER status")
  await ensureMysqlColumn('clipboard_histories', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID' AFTER id")
  await ensureMysqlColumn('custom_commands', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID' AFTER id")
  await ensureMysqlColumn('operation_logs', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID' AFTER id")
  await ensureMysqlColumn('search_histories', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '用户ID' AFTER id")
  await ensureMysqlColumn('plugins', 'user_id', "user_id BIGINT UNSIGNED DEFAULT NULL COMMENT '用户ID，为空表示内置插件' AFTER id")
  await ensureMysqlColumn('plugins', 'icon', "icon VARCHAR(500) DEFAULT NULL COMMENT '图标地址' AFTER entry")
  await ensureMysqlColumn('plugins', 'permissions_json', "permissions_json TEXT DEFAULT NULL COMMENT '权限声明JSON' AFTER author")
  await ensureMysqlIndex('plugins', 'idx_user_id', ['user_id'])

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS store_plugins (
      id VARCHAR(100) NOT NULL COMMENT '插件唯一标识',
      name VARCHAR(100) NOT NULL COMMENT '插件名称',
      code VARCHAR(100) NOT NULL COMMENT '插件编码',
      description VARCHAR(500) DEFAULT NULL COMMENT '插件描述',
      author VARCHAR(100) DEFAULT NULL COMMENT '作者',
      author_user_id BIGINT UNSIGNED DEFAULT NULL COMMENT '作者用户ID',
      version VARCHAR(20) NOT NULL DEFAULT '1.0.0' COMMENT '当前版本',
      published_version VARCHAR(20) DEFAULT NULL COMMENT '已发布版本',
      category VARCHAR(50) NOT NULL DEFAULT '系统工具' COMMENT '分类',
      downloads VARCHAR(50) DEFAULT '0' COMMENT '下载量展示文本',
      download_count INT NOT NULL DEFAULT 0 COMMENT '数值下载量',
      icon VARCHAR(500) DEFAULT '◆' COMMENT '图标（字符或URL）',
      tone VARCHAR(20) DEFAULT 'slate' COMMENT '主题色调',
      tags TEXT COMMENT '标签JSON数组',
      keywords TEXT COMMENT '关键词JSON数组',
      builtin TINYINT NOT NULL DEFAULT 0 COMMENT '是否内置',
      official TINYINT NOT NULL DEFAULT 0 COMMENT '是否官方',
      runtime VARCHAR(20) NOT NULL DEFAULT 'vue' COMMENT '运行时类型',
      package_hint VARCHAR(100) DEFAULT NULL COMMENT '包类型提示',
      entry_url VARCHAR(500) DEFAULT NULL COMMENT '远程ESM入口',
      published_entry_url VARCHAR(500) DEFAULT NULL COMMENT '已发布版本入口',
      homepage VARCHAR(500) DEFAULT NULL COMMENT '插件主页',
      screenshots TEXT COMMENT '截图URL列表JSON数组',
      features TEXT COMMENT '功能列表JSON数组',
      clipboard_rules TEXT COMMENT '剪贴板规则JSON数组',
      permissions TEXT COMMENT '权限列表JSON数组',
      config TEXT COMMENT '配置JSON对象',
      changelog TEXT COMMENT '更新日志JSON数组',
      rating DECIMAL(2,1) DEFAULT NULL COMMENT '平均评分0-5',
      rating_count INT DEFAULT 0 COMMENT '评分人数',
      status VARCHAR(20) NOT NULL DEFAULT 'draft' COMMENT '状态：draft/submitted/published/rejected',
      review_note VARCHAR(500) DEFAULT NULL COMMENT '审核备注',
      published_at DATETIME DEFAULT NULL COMMENT '首次发布时间',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      PRIMARY KEY (id),
      UNIQUE KEY uk_code (code),
      KEY idx_status (status),
      KEY idx_author_user_id (author_user_id),
      KEY idx_category (category)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商店插件表'
  `)

  await dropMysqlColumn('store_plugins', 'platform')
  // platform 字段已废弃：插件不再声明支持平台，商店也不再展示。

  await ensureEmailVerificationTable(mysqlPool)
  // 注册邮箱验证码表：验证通过前不写 users，避免未验证账号占用用户名与邮箱唯一键。

  await seedOfficialStorePlugins(mysqlPool)
  // 官方插件种子入库：元数据以代码内种子为准，保留库内下载量等运行时数据。
}

/** 从 MySQL 读取完整数据快照。 */
async function readDatabaseFromMysql(): Promise<Database> {
  if (!mysqlPool) {
    throw new Error('MySQL 连接池不可用')
  }

  const [userRows] = await mysqlPool.query('SELECT * FROM users ORDER BY id ASC')
  const [userSettingRows] = await mysqlPool.query('SELECT * FROM user_settings ORDER BY id ASC')
  const [quickLinkRows] = await mysqlPool.query('SELECT * FROM quick_links ORDER BY id ASC')
  const [pluginRows] = await mysqlPool.query('SELECT * FROM plugins ORDER BY id ASC')
  const [pluginSettingRows] = await mysqlPool.query('SELECT * FROM plugin_settings ORDER BY user_id ASC, plugin_id ASC, id ASC')
  const [userPluginRows] = await mysqlPool.query('SELECT * FROM user_plugins ORDER BY sort_order ASC, id ASC')
  const [clipboardRows] = await mysqlPool.query('SELECT * FROM clipboard_histories ORDER BY id DESC LIMIT 500')
  const [commandRows] = await mysqlPool.query('SELECT * FROM custom_commands ORDER BY id ASC')
  const [logRows] = await mysqlPool.query('SELECT * FROM operation_logs ORDER BY id DESC LIMIT 500')
  const [searchHistoryRows] = await mysqlPool.query('SELECT * FROM search_histories ORDER BY id DESC LIMIT 500')
  // MySQL 查询结果集合。
  const users = (userRows as any[]).map((row) => ({
    id: Number(row.id),
    username: row.username,
    password: row.password,
    nickname: row.nickname || row.username,
    avatar: row.avatar || undefined,
    email: row.email || undefined,
    status: Number(row.status ?? 1),
    lastLoginTime: row.last_login_time ? toIsoString(row.last_login_time) : undefined
  }))
  // 用户数据。
  const userSettingsByUser = (userSettingRows as any[]).reduce<UserSettingsByUser>((settingsMap, row) => {
    settingsMap[String(row.user_id || 1)] = parseJsonValue<UserSettingsSnapshot>(row.settings_json, {})
    return settingsMap
  }, {})
  // 按用户保存的设置快照。
  const userSettings = userSettingsByUser['1'] || {}
  // 用户设置快照。
  const quickLinks = (quickLinkRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    title: row.title,
    url: row.url,
    icon: row.icon || undefined,
    keywords: row.keywords || '',
    category: row.category || '默认',
    sortOrder: Number(row.sort_order || 0),
    openCount: Number(row.open_count || 0),
    favorite: Boolean(row.is_favorite),
    status: Number(row.status ?? 1),
    createdAt: toIsoString(row.created_at)
  }))
  // 快捷网页数据。
  const plugins = (pluginRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: row.user_id ? Number(row.user_id) : undefined,
    name: row.name,
    code: row.code,
    description: row.description || '',
    keywords: parseJsonValue<string[]>(row.keywords, []),
    enabled: Boolean(row.enabled),
    pluginType: row.plugin_type || 'builtin',
    entry: row.entry || undefined,
    icon: row.icon || undefined,
    version: row.version || '1.0.0',
    author: row.author || undefined,
    permissions: parseJsonValue<string[]>(row.permissions_json, []),
    config: parseJsonValue<Record<string, string | number | boolean>>(row.config_json, {})
  }))
  // 插件数据。
  const mergedPlugins = mergeDefaultPlugins(plugins)
  // 合并默认插件后的插件数据。
  const userPlugins = normalizeUserPlugins(mergedPlugins, (userPluginRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    pluginId: Number(row.plugin_id),
    isEnabled: Boolean(row.is_enabled),
    sortOrder: Number(row.sort_order || 0),
    installTime: toIsoString(row.install_time),
    updatedAt: toIsoString(row.updated_at)
  })))
  // 用户插件状态。
  const userPluginConfigs = (pluginSettingRows as any[]).reduce<UserPluginConfigs>((configMap, row) => {
    const userKey = String(row.user_id || 1)
    // 用户配置键。
    const pluginKey = String(row.plugin_id)
    // 插件配置键。
    configMap[userKey] = configMap[userKey] || {}
    configMap[userKey][pluginKey] = configMap[userKey][pluginKey] || {}
    configMap[userKey][pluginKey][row.setting_key] = parseJsonValue<PluginConfigValue>(row.setting_value, row.setting_value)
    return configMap
  }, {})
  // 用户插件配置快照。
  const clipboardItems = (clipboardRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    contentType: row.content_type || 'text',
    content: row.content,
    sourceApp: row.source_app || 'unknown',
    favorite: Boolean(row.favorite),
    createdAt: toIsoString(row.created_at)
  }))
  // 剪贴板数据。
  const commands = (commandRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    commandName: row.command_name,
    commandKey: row.command_key,
    commandType: row.command_type,
    commandValue: row.command_value,
    runCount: Number(row.run_count || 0)
  }))
  // 命令数据。
  const logs = (logRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    type: row.log_type,
    target: row.target,
    detail: row.detail || '',
    createdAt: toIsoString(row.created_at)
  }))
  // 操作日志数据。
  const searchHistory = (searchHistoryRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    keyword: row.keyword,
    resultType: row.result_type,
    title: row.title,
    description: row.description || '',
    createdAt: toIsoString(row.created_at)
  }))
  // 搜索历史数据。
  const mergedDatabase = normalizeOwnedData({ ...defaultDatabase, users, userSettings, userSettingsByUser, userPluginConfigs, quickLinks, plugins: applyUserPluginStates(mergedPlugins, userPlugins), userPlugins, clipboard: clipboardItems, commands, logs, searchHistory })
  // 合并后的数据库快照。
  return {
    ...mergedDatabase,
    quickLinks: mergedDatabase.quickLinks.length ? mergedDatabase.quickLinks : defaultDatabase.quickLinks,
    plugins: mergedDatabase.plugins.length ? mergedDatabase.plugins : applyUserPluginStates(defaultDatabase.plugins, normalizeUserPlugins(defaultDatabase.plugins, [], users)),
    userPlugins: mergedDatabase.userPlugins.length ? mergedDatabase.userPlugins : normalizeUserPlugins(defaultDatabase.plugins, [], users),
    commands: mergedDatabase.commands.length ? mergedDatabase.commands : defaultDatabase.commands
  }
}

/**
 * 请求作用域快照：一次请求从 MySQL 读到的数据 + 读取时的主键基线。
 * 放在 AsyncLocalStorage 里而不是模块级变量，否则并发请求会互相覆盖对方的快照，
 * 导致 A 请求的写回把 B 请求读到的数据当成自己的状态一起持久化。
 */
type RequestScope = {
  database: Database
  baseline: SnapshotBaseline
}

/** 取当前请求作用域，缺失说明请求没经过快照中间件（编程错误）。 */
function requireRequestScope(): RequestScope {
  const scope = snapshotStore.getStore()
  // 当前异步上下文中的快照。
  if (!scope) {
    throw new Error('请求未进入数据快照作用域：检查 /api 快照中间件是否覆盖该路由')
  }

  return scope
}

/** 从 MySQL 读一份新的请求作用域快照。 */
async function loadRequestScope(): Promise<RequestScope> {
  const database = await readDatabaseFromMysql()
  // 最新数据快照。
  return { database, baseline: captureBaseline(database) }
}

/** 快照基线：记录读取快照时各表存在的主键，写回时据此判断哪些行是被本次请求删掉的。 */
type SnapshotBaseline = {
  users: Set<number>
  userSettings: Set<number>
  quickLinks: Set<number>
  plugins: Set<number>
  pluginSettings: Set<string>
  userPlugins: Set<number>
  clipboard: Set<number>
  commands: Set<number>
  logs: Set<number>
  searchHistory: Set<number>
}

/** 插件配置的复合主键：用户ID:插件ID:配置键。 */
function collectPluginSettingKeys(database: Database): string[] {
  const keys: string[] = []
  // 复合主键集合。
  for (const [userId, pluginConfigs] of Object.entries(database.userPluginConfigs || {})) {
    for (const [pluginId, config] of Object.entries(pluginConfigs || {})) {
      for (const settingKey of Object.keys(config || {})) keys.push(`${userId}:${pluginId}:${settingKey}`)
    }
  }
  return keys
}

/** 采集快照基线。 */
function captureBaseline(database: Database): SnapshotBaseline {
  return {
    users: new Set(database.users.map((item) => item.id)),
    userSettings: new Set(Object.keys(database.userSettingsByUser || {}).map(Number)),
    quickLinks: new Set(database.quickLinks.map((item) => item.id)),
    plugins: new Set(database.plugins.map((item) => item.id)),
    pluginSettings: new Set(collectPluginSettingKeys(database)),
    userPlugins: new Set(database.userPlugins.map((item) => item.id)),
    clipboard: new Set(database.clipboard.map((item) => item.id)),
    commands: new Set(database.commands.map((item) => item.id)),
    logs: new Set(database.logs.map((item) => item.id)),
    searchHistory: new Set(database.searchHistory.map((item) => item.id))
  }
}

/**
 * 删除「基线里有、当前快照里没有」的行。
 * 只删本次请求确实删掉的记录，不碰其他进程新增的行。
 * windowLimit 用于按「最新 N 条」读取的表：快照满员时，滑出窗口的旧行属于读取范围之外，
 * 而非被删除，不应清理——否则历史会被永久压在 N 条以内。
 */
async function deleteRemovedRows(
  connection: PoolConnection,
  table: string,
  keyColumn: string,
  baseline: Set<number>,
  current: Set<number>,
  options: { windowLimit?: number } = {}
): Promise<void> {
  let removed = Array.from(baseline).filter((id) => !current.has(id))
  // 已被删除的主键。
  if (options.windowLimit && current.size >= options.windowLimit) {
    const oldestKept = Math.min(...Array.from(current))
    // 当前窗口内最旧的主键。
    removed = removed.filter((id) => id > oldestKept)
  }
  if (!removed.length) return
  await connection.query(`DELETE FROM \`${table}\` WHERE \`${keyColumn}\` IN (?)`, [removed])
}

/**
 * 将数据快照增量写回 MySQL：存在则更新、不存在则插入，并删除本次请求移除的行。
 * 不再整表清空重灌——那会抹掉并发进程写入的数据，也会把超出快照条数上限的历史记录一并删除。
 */
async function persistDatabaseToMysql(scope: RequestScope): Promise<void> {
  if (!mysqlPool) {
    return
  }

  const database = scope.database
  // 待写回的数据快照。
  const baseline = scope.baseline
  // 读取快照时的主键基线，用于判断删除。
  const connection = await mysqlPool.getConnection()
  // MySQL 独占连接。
  try {
    await connection.beginTransaction()

    for (const user of database.users) {
      await connection.query(
        `INSERT INTO users (id, username, password, nickname, avatar, email, status, last_login_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE username=VALUES(username), password=VALUES(password), nickname=VALUES(nickname), avatar=VALUES(avatar), email=VALUES(email), status=VALUES(status), last_login_time=VALUES(last_login_time)`,
        [user.id, user.username, user.password, user.nickname, user.avatar || null, user.email || null, user.status ?? 1, user.lastLoginTime ? new Date(user.lastLoginTime) : null]
      )
    }
    await deleteRemovedRows(connection, 'users', 'id', baseline.users, new Set(database.users.map((item) => item.id)))

    const userSettingsByUser = database.userSettingsByUser || { '1': database.userSettings || {} }
    // 按用户保存的设置快照。
    for (const [userId, settings] of Object.entries(userSettingsByUser)) {
      await connection.query(
        `INSERT INTO user_settings (user_id, settings_json) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE settings_json=VALUES(settings_json)`,
        [Number(userId), JSON.stringify(settings || {})]
      )
    }
    await deleteRemovedRows(connection, 'user_settings', 'user_id', baseline.userSettings, new Set(Object.keys(userSettingsByUser).map(Number)))

    for (const link of database.quickLinks) {
      await connection.query(
        `INSERT INTO quick_links (id, user_id, title, url, icon, keywords, category, sort_order, open_count, is_favorite, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), title=VALUES(title), url=VALUES(url), icon=VALUES(icon), keywords=VALUES(keywords), category=VALUES(category), sort_order=VALUES(sort_order), open_count=VALUES(open_count), is_favorite=VALUES(is_favorite), status=VALUES(status)`,
        [link.id, link.userId, link.title, link.url, link.icon || null, link.keywords, link.category, link.sortOrder, link.openCount, link.favorite ? 1 : 0, link.status, new Date(link.createdAt)]
      )
    }
    await deleteRemovedRows(connection, 'quick_links', 'id', baseline.quickLinks, new Set(database.quickLinks.map((item) => item.id)))

    const userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
    // 标准化后的用户插件状态。
    for (const plugin of database.plugins) {
      await connection.query(
        `INSERT INTO plugins (id, user_id, name, code, description, keywords, enabled, plugin_type, entry, icon, version, author, permissions_json, config_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), name=VALUES(name), description=VALUES(description), keywords=VALUES(keywords), enabled=VALUES(enabled), plugin_type=VALUES(plugin_type), entry=VALUES(entry), icon=VALUES(icon), version=VALUES(version), author=VALUES(author), permissions_json=VALUES(permissions_json), config_json=VALUES(config_json)`,
        [plugin.id, plugin.userId || null, plugin.name, plugin.code, plugin.description, JSON.stringify(plugin.keywords), plugin.enabled ? 1 : 0, plugin.pluginType || 'builtin', plugin.entry || null, plugin.icon || null, plugin.version || '1.0.0', plugin.author || null, JSON.stringify(plugin.permissions || []), JSON.stringify(plugin.config || {})]
      )
    }
    await deleteRemovedRows(connection, 'plugins', 'id', baseline.plugins, new Set(database.plugins.map((item) => item.id)))

    for (const [userId, pluginConfigs] of Object.entries(database.userPluginConfigs || {})) {
      for (const [pluginId, config] of Object.entries(pluginConfigs || {})) {
        for (const [settingKey, settingValue] of Object.entries(config || {})) {
          await connection.query(
            `INSERT INTO plugin_settings (user_id, plugin_id, setting_key, setting_value, value_type) VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value), value_type=VALUES(value_type)`,
            [Number(userId), Number(pluginId), settingKey, JSON.stringify(settingValue), typeof settingValue]
          )
        }
      }
    }
    const currentPluginSettings = new Set(collectPluginSettingKeys(database))
    // 当前快照中的插件配置复合主键。
    for (const key of baseline.pluginSettings) {
      if (currentPluginSettings.has(key)) continue
      const [userId, pluginId, ...settingKeyParts] = key.split(':')
      // 配置键本身可能含冒号，剩余部分需要拼回。
      await connection.query('DELETE FROM plugin_settings WHERE user_id = ? AND plugin_id = ? AND setting_key = ?', [Number(userId), Number(pluginId), settingKeyParts.join(':')])
    }

    for (const item of userPlugins) {
      await connection.query(
        `INSERT INTO user_plugins (id, user_id, plugin_id, is_enabled, sort_order, install_time, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE is_enabled=VALUES(is_enabled), sort_order=VALUES(sort_order), updated_at=VALUES(updated_at)`,
        [item.id, item.userId, item.pluginId, item.isEnabled ? 1 : 0, item.sortOrder, new Date(item.installTime), new Date(item.updatedAt)]
      )
    }
    await deleteRemovedRows(connection, 'user_plugins', 'id', baseline.userPlugins, new Set(userPlugins.map((item) => item.id)))

    for (const item of database.clipboard) {
      await connection.query(
        `INSERT INTO clipboard_histories (id, user_id, content_type, content, source_app, favorite, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE content_type=VALUES(content_type), content=VALUES(content), source_app=VALUES(source_app), favorite=VALUES(favorite)`,
        [item.id, item.userId, item.contentType, item.content, item.sourceApp, item.favorite ? 1 : 0, new Date(item.createdAt)]
      )
    }
    await deleteRemovedRows(connection, 'clipboard_histories', 'id', baseline.clipboard, new Set(database.clipboard.map((item) => item.id)), { windowLimit: 500 })

    for (const command of database.commands) {
      await connection.query(
        `INSERT INTO custom_commands (id, user_id, command_name, command_key, command_type, command_value, run_count) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE command_name=VALUES(command_name), command_key=VALUES(command_key), command_type=VALUES(command_type), command_value=VALUES(command_value), run_count=VALUES(run_count)`,
        [command.id, command.userId, command.commandName, command.commandKey, command.commandType, command.commandValue, command.runCount]
      )
    }
    await deleteRemovedRows(connection, 'custom_commands', 'id', baseline.commands, new Set(database.commands.map((item) => item.id)))

    for (const log of database.logs) {
      await connection.query(
        `INSERT INTO operation_logs (id, user_id, log_type, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE log_type=VALUES(log_type), target=VALUES(target), detail=VALUES(detail)`,
        [log.id, log.userId, log.type, log.target, log.detail, new Date(log.createdAt)]
      )
    }
    await deleteRemovedRows(connection, 'operation_logs', 'id', baseline.logs, new Set(database.logs.map((item) => item.id)), { windowLimit: 500 })

    for (const item of database.searchHistory) {
      await connection.query(
        `INSERT INTO search_histories (id, user_id, keyword, result_type, title, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE keyword=VALUES(keyword), result_type=VALUES(result_type), title=VALUES(title), description=VALUES(description)`,
        [item.id, item.userId, item.keyword, item.resultType, item.title, item.description, new Date(item.createdAt)]
      )
    }
    await deleteRemovedRows(connection, 'search_histories', 'id', baseline.searchHistory, new Set(database.searchHistory.map((item) => item.id)), { windowLimit: 500 })

    await connection.commit()
    scope.baseline = captureBaseline(database)
    // 写入成功后基线前移，保证同一请求内的多次写入行为正确。
  } catch (error) {
    await connection.rollback()
    console.error('[db] 写入失败已回滚：' + (error instanceof Error ? error.message : String(error)))
    throw error
  } finally {
    connection.release()
  }
}

/** 等待指定毫秒数。*/
function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

/** MySQL 连接类错误码：只有这些才代表"连不上数据库"。 */
const DB_CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ECONNRESET',
  'EPIPE',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'ER_DBACCESS_DENIED_ERROR',
  'ER_CON_COUNT_ERROR',
  'ER_HOST_IS_BLOCKED',
  'ER_NOT_SUPPORTED_AUTH_MODE',
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT'
])

/** 判断错误是否属于连接失败（而非建连之后的 SQL / 数据错误）。 */
function isDatabaseConnectionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && DB_CONNECTION_ERROR_CODES.has(code)) {
    return true
  }
  // 错误被上层包装后 code 会丢失，退回按 message 匹配。
  const message = error instanceof Error ? error.message : String(error ?? '')
  return Array.from(DB_CONNECTION_ERROR_CODES).some((item) => message.includes(item))
}

/** 初始化存储层：连接 MySQL，失败则终止进程。 */
async function initializeStorage(): Promise<void> {
  let lastError: unknown = null
  // 最近一次 MySQL 初始化错误。
  const retries = Math.max(1, dbConnectRetries)
  // 标准化重试次数。
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await initializeMysql()
      await persistDatabaseToMysql(await loadRequestScope())
      return
    } catch (error) {
      lastError = error
      mysqlPool = null

      // 建连之后的错误（SQL 语法、字段类型、约束冲突等）重试也不会变好，
      // 且与"数据库不可达"是两类问题，必须原样抛出，避免误报成连接失败。
      if (!isDatabaseConnectionError(error)) {
        throw error
      }

      if (attempt < retries) {
        console.warn(`MySQL unavailable, retry ${attempt}/${retries}:`, error instanceof Error ? error.message : error)
        await wait(dbConnectRetryDelay)
      }
    }
  }

  exitOnDatabaseFailure(lastError instanceof Error ? lastError.message : String(lastError))
}

/** 当前 MySQL 连接目标描述（不含密码）。 */
function describeDatabaseTarget(): string {
  return `mysql://${dbUsername}@${dbHost}:${dbPort}/${dbDatabase}`
}

/** 数据库不可用时终止启动：本服务只使用 MySQL，没有降级存储。 */
function exitOnDatabaseFailure(reason: string): never {
  console.error('')
  console.error('[fatal] ======================================================================')
  console.error('[fatal] 无法连接数据库，服务终止。本服务只使用 MySQL，不提供降级存储。')
  console.error('[fatal] 目标库：' + describeDatabaseTarget())
  console.error('[fatal] 原因：' + reason)
  console.error('[fatal] 排查：确认数据库可达、账号密码正确、库已创建；')
  console.error('[fatal]       连接慢可调大 DB_CONNECT_RETRIES / DB_CONNECT_RETRY_DELAY_MS。')
  console.error('[fatal] ======================================================================')
  console.error('')
  process.exit(1)
}

/** 生成递增 ID。*/
function nextId<T extends { id: number }>(items: T[]): number {
  const maxId = items.reduce((currentMax, item) => Math.max(currentMax, item.id), 0)
  // 当前最大ID。
  return maxId + 1
}

/** 追加操作日志。*/
function appendLog(database: Database, type: string, target: string, detail: string, userId = 1): void {
  const record: OperationLog = {
    id: nextId(database.logs),
    userId,
    type,
    target,
    detail,
    createdAt: new Date().toISOString()
  }
  // 新操作日志。
  database.logs = [record, ...database.logs].slice(0, 500)
}

/** 追加搜索历史记录。*/
function appendSearchHistory(database: Database, keyword: string, resultType: string, title: string, description: string, userId = 1): void {
  const normalizedKeyword = keyword.trim()
  // 标准化搜索关键词。
  if (!normalizedKeyword) {
    return
  }

  const record: SearchHistoryItem = {
    id: nextId(database.searchHistory),
    userId,
    keyword: normalizedKeyword,
    resultType,
    title,
    description,
    createdAt: new Date().toISOString()
  }
  // 新搜索历史记录。
  database.searchHistory = [record, ...database.searchHistory.filter((item) => !(item.userId === record.userId && item.keyword === record.keyword && item.title === record.title))].slice(0, 500)
}

/** 解析插件配置请求体。*/
function parsePluginConfig(body: any): Record<string, string | number | boolean> {
  if (Array.isArray(body.settings)) {
    return body.settings.reduce((config: Record<string, string | number | boolean>, item: any) => {
      if (item?.key) {
        config[item.key] = item.value
      }

      return config
    }, {})
  }

  return body.config || body.settings || {}
}

/** 标准化自定义命令类型。*/
function normalizeCommandType(commandType: unknown): string {
  const normalizedType = String(commandType || 'open_url')
  // 标准化命令类型。
  const allowedTypes = new Set(['open_url', 'open_path', 'open_app', 'open_file', 'script'])
  // 支持的命令类型。
  return allowedTypes.has(normalizedType) ? normalizedType : 'open_url'
}

/** 判断字符串数组是否匹配关键词。*/
function matchKeyword(fields: string[], keyword: string): boolean {
  const normalizedKeyword = keyword.trim().toLowerCase()
  // 标准化关键词。
  if (!normalizedKeyword) {
    return true
  }

  return fields.some((field) => field.toLowerCase().includes(normalizedKeyword))
}

/** 判断剪贴板内容是否疑似敏感。*/
function isSensitiveClipboardContent(text: string): boolean {
  const sensitivePattern = /(password|passwd|token|secret|authorization|bearer|api[_-]?key|银行卡|身份证|密码|\b\d{16,19}\b|\b\d{17}[\dXx]\b)/i
  // 敏感内容匹配规则。
  return sensitivePattern.test(text)
}

/** 判断当前用户是否开启剪贴板敏感过滤。*/
function isClipboardSensitiveFilterEnabled(database: Database, userId: number): boolean {
  const settings = database.userSettingsByUser[String(userId)] || (userId === 1 ? database.userSettings : {})
  // 当前用户设置。
  return settings.clipboardFilterSensitive !== false
}

/** 生成分页响应或兼容数组响应。*/
function toPagedResponse<T>(items: T[], pageValue: unknown, pageSizeValue: unknown): T[] | { items: T[], total: number, page: number, pageSize: number } {
  const page = Number(pageValue || 0)
  // 当前页码。
  const pageSize = Number(pageSizeValue || 0)
  // 每页数量。
  if (!page || !pageSize) {
    return items
  }

  const normalizedPage = Math.max(1, page)
  // 标准化页码。
  const normalizedPageSize = Math.min(200, Math.max(1, pageSize))
  // 标准化每页数量。
  const startIndex = (normalizedPage - 1) * normalizedPageSize
  // 分页起始下标。
  return {
    items: items.slice(startIndex, startIndex + normalizedPageSize),
    total: items.length,
    page: normalizedPage,
    pageSize: normalizedPageSize
  }
}

/** 计算关键词匹配等级。*/
function getKeywordMatchRank(fields: string[], keyword: string): number {
  const normalizedKeyword = keyword.trim().toLowerCase()
  // 标准化关键词。
  if (!normalizedKeyword) {
    return 2
  }

  const normalizedFields = fields.map((field) => field.toLowerCase())
  // 标准化字段。
  if (normalizedFields.some((field) => field === normalizedKeyword)) {
    return 0
  }

  if (normalizedFields.some((field) => field.startsWith(normalizedKeyword))) {
    return 1
  }

  if (normalizedFields.some((field) => field.includes(normalizedKeyword))) {
    return 2
  }

  return 99
}

/** 获取搜索结果类型优先级。*/
function getSearchTypeRank(type: string): number {
  const rankMap: Record<string, number> = {
    plugin: 0,
    quick_link: 1,
    command: 2,
    history: 3,
    application: 4,
    clipboard: 5
  }
  // 搜索类型优先级映射。
  return rankMap[type] ?? 99
}

/** 按文档规则排序搜索结果。*/
function sortSearchResults(results: SearchResultItem[]): SearchResultItem[] {
  return results.sort((firstItem, secondItem) => {
    if (firstItem.matchRank !== secondItem.matchRank) {
      return firstItem.matchRank - secondItem.matchRank
    }

    if (firstItem.typeRank !== secondItem.typeRank) {
      return firstItem.typeRank - secondItem.typeRank
    }

    if (firstItem.usage !== secondItem.usage) {
      return secondItem.usage - firstItem.usage
    }

    return new Date(secondItem.recentAt).getTime() - new Date(firstItem.recentAt).getTime()
  })
}

/** 去掉内部排序字段。*/
function toPublicSearchResult(item: SearchResultItem) {
  return {
    type: item.type,
    title: item.title,
    description: item.description,
    action: item.action,
    value: item.value
  }
}

/** 获取请求对应的认证用戂ID。*/
function getRequestUserId(request: Request): number {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user?.id) { throw new Error('Unauthorized') }
  return user.id
}


/**
 * 校验注册/登录基础字段。
 */
function assertAuthCredentials(body: { username?: unknown; password?: unknown }): { username: string; password: string } | string {
  const username = String(body.username || '').trim()
  // 用户名。
  const password = String(body.password || '')
  // 密码明文。
  if (!username || username.length < 2 || username.length > 50) return '用户名长度需在 2-50 之间'
  if (!/^[a-zA-Z0-9_\u4e00-\u9fa5.-]+$/.test(username)) return '用户名包含非法字符'
  if (!password || password.length < 6 || password.length > 128) return '密码长度需在 6-128 之间'
  return { username, password }
}
/**
 * 取得 MySQL 连接池；本服务只使用 MySQL，缺池说明启动流程有问题。
 */
function requireMysqlPool(): Pool {
  if (!mysqlPool) throw new Error('MySQL 连接池不可用')
  return mysqlPool
}

app.post('/api/auth/email-code', async (request, response) => {
  const email = normalizeEmail((request.body || {}).email)
  // 待验证邮箱。
  const emailError = validateEmail(email)
  // 邮箱格式校验结果。
  if (emailError) {
    response.status(400).json({ code: 400, message: emailError, data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  // 邮箱已注册就别再发码了：既省一封信，也避免拿这个接口探测某邮箱是否已注册之外的更多信息。
  if (database.users.some((item) => normalizeEmail(item.email) === email)) {
    response.status(409).json({ code: 409, message: '该邮箱已注册，请直接登录', data: null })
    return
  }

  const result = await issueEmailVerificationCode(requireMysqlPool(), email)
  // 验证码下发结果。
  if (!result.ok) {
    response.status(result.status).json({ code: result.status, message: result.message, data: null })
    return
  }

  const policy = getEmailCodePolicy()
  // 验证码有效期与重发冷却。
  response.json(ok(
    { ttlSeconds: policy.ttlSeconds, resendSeconds: policy.resendSeconds, devCodeLogged: result.devCodeLogged },
    result.devCodeLogged ? '服务端未配置 SMTP，验证码已打印到后端控制台' : '验证码已发送，请查收邮件'
  ))
})

app.post('/api/auth/register', async (request, response) => {
  const credentials = assertAuthCredentials(request.body || {})
  // 注册凭据校验结果。
  if (typeof credentials === 'string') {
    response.status(400).json({ code: 400, message: credentials, data: null })
    return
  }
  const email = normalizeEmail((request.body || {}).email)
  // 注册邮箱：验证码的归属键，注册后不可为空。
  const emailError = validateEmail(email)
  // 邮箱格式校验结果。
  if (emailError) {
    response.status(400).json({ code: 400, message: emailError, data: null })
    return
  }
  const database = readDatabase()
  // 当前数据库。
  const existsUser = database.users.some((item) => item.username === credentials.username)
  if (existsUser) {
    response.status(409).json({ code: 409, message: '用户名已被占用', data: null })
    return
  }
  // 用户名是否已存在。

  const existsEmail = database.users.some((item) => normalizeEmail(item.email) === email)
  // 邮箱是否已存在。

  if (existsEmail) {
    response.status(409).json({ code: 409, message: '该邮箱已注册，请直接登录', data: null })
    return
  }

  // 校验放在建号之前：验证码不通过就不该在库里留下任何痕迹。
  const codeError = await consumeEmailVerificationCode(requireMysqlPool(), email, (request.body || {}).emailCode)
  // 邮箱验证码校验结果。
  if (codeError) {
    response.status(codeError.status).json({ code: codeError.status, message: codeError.message, data: null })
    return
  }

  const password = await bcrypt.hash(credentials.password, 10)
  // 加密后的密码。
  const user: User = {
    id: nextId(database.users),
    username: credentials.username,
    password,
    nickname: request.body.nickname || credentials.username,
    // 头像不在注册阶段设置：留空由客户端渲染默认占位头像，用户可在个人中心自行上传。
    email,
    status: 1
  }
  // 新注册用户。
  database.users.push(user)
  appendLog(database, 'auth', user.username, '注册', user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile(user), 'Register success'))
})

app.post('/api/auth/login', async (request, response) => {
  const credentials = assertAuthCredentials(request.body || {})
  // 登录凭据校验结果。
  if (typeof credentials === 'string') {
    response.status(400).json({ code: 400, message: credentials, data: null })
    return
  }
  const database = readDatabase()
  // 当前数据库。
  const user = database.users.find((item) => item.username === credentials.username)
  // 匹配到的用户。
  if (!user || !(await bcrypt.compare(credentials.password, user.password))) {
    response.status(401).json({ code: 401, message: '用户名或密码错误', data: null })
    return
  }

  if (user.status === 0) {
    response.status(403).json({ code: 403, message: 'Account disabled', data: null })
    return
  }

  const token = jwt.sign({ id: user.id, username: user.username }, jwtSecret, { expiresIn: '7d' })
  // 登录令牌。
  user.lastLoginTime = new Date().toISOString()
  appendLog(database, 'auth', user.username, '登录', user.id)
  await writeDatabase(database)
  response.json(ok({ token, userInfo: toUserProfile(user) }, '登录成功'))
})

app.get('/api/user/profile', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  response.json(ok(toUserProfile(user)))
})

app.put('/api/user/profile', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  const existsEmail = request.body.email ? database.users.some((item) => item.id !== user.id && item.email === request.body.email) : false
  // 邮箱是否已被其他用户使用。
  if (existsEmail) {
    response.status(409).json({ code: 409, message: 'Email already exists', data: null })
    return
  }

  database.users = database.users.map((item) => {
    if (item.id !== user.id) {
      return item
    }

    return { ...item, nickname: request.body.nickname || item.nickname, avatar: request.body.avatar ?? item.avatar, email: request.body.email ?? item.email }
  })
  appendLog(database, 'auth', user.username, '修改用户资料', user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile(database.users.find((item) => item.id === user.id) || user), '修改成功'))
})
app.put('/api/user/password', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const matched = await bcrypt.compare(request.body.oldPassword || '', user.password)
  // 原密码是否匹配。
  if (!matched) {
    response.status(400).json({ code: 400, message: 'Old password is incorrect', data: null })
    return
  }

  const password = await bcrypt.hash(request.body.newPassword, 10)
  // 新密码哈希。
  const database = readDatabase()
  // 当前数据库。
  database.users = database.users.map((item) => item.id === user.id ? { ...item, password } : item)
  appendLog(database, 'auth', user.username, '修改密码', user.id)
  await writeDatabase(database)
  response.json(ok(true, '修改成功'))
})

app.get('/api/user/settings', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  response.json(ok(database.userSettingsByUser[String(user.id)] || (user.id === 1 ? database.userSettings : {}) || {}))
})

app.put('/api/user/settings', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  const settings = request.body.settings || request.body || {}
  // 待保存设置。
  database.userSettingsByUser[String(user.id)] = settings
  if (user.id === 1) {
    database.userSettings = settings
  }

  appendLog(database, 'settings', 'user_settings', '保存用户设置', user.id)
  await writeDatabase(database)
  response.json(ok(settings, '保存成功'))
})

app.post('/api/auth/logout', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  const database = readDatabase()
  // 当前数据库。
  appendLog(database, 'auth', user?.username || 'anonymous', 'Logout', user?.id || 1)
  await writeDatabase(database)
  response.json(ok(true, 'Logout success'))
})

/**
 * 从图床响应中解析图片路径。
 */
function extractImageBedSrc(responseJson: unknown): string {
  if (Array.isArray(responseJson)) {
    const first = responseJson[0] as { src?: string; url?: string } | undefined
    // 数组响应首项。
    return String(first?.src || first?.url || '')
  }
  if (typeof responseJson === 'object' && responseJson) {
    const body = responseJson as {
      src?: string
      url?: string
      data?: { src?: string; url?: string; links?: { download?: string; share?: string } }
      links?: { download?: string; share?: string }
      file?: { url?: string }
    }
    // 对象响应体。
    return String(
      body.src
      || body.url
      || body.links?.download
      || body.links?.share
      || body.data?.src
      || body.data?.url
      || body.data?.links?.download
      || body.data?.links?.share
      || body.file?.url
      || ''
    )
  }
  return ''
}

/**
 * 服务端代理上传头像到 K-Vault，Token 仅存在于服务端环境变量。
 */
app.post('/api/avatar/upload', async (request, response) => {
  try {
    // 桌面端本地登录不一定有后端 JWT；图床密钥仍只在服务端，此接口允许无 JWT 调用。
    const authUser = getAuthenticatedUser(request.headers.authorization)
    // 可选认证用户，用于写操作日志。
    if (!imageBedToken) {
      response.status(500).json({ code: 500, message: '服务端未配置 IMAGE_BED_TOKEN，无法上传头像', data: null })
      return
    }
    const payload = request.body as { dataBase64?: string; mimeType?: string; fileName?: string }
    // 客户端上传载荷。
    const mimeType = String(payload.mimeType || 'image/jpeg').split(';')[0].trim() || 'image/jpeg'
    // 上传 MIME 类型。
    if (!/^image\/(jpeg|jpg|png|webp|gif)$/i.test(mimeType)) {
      response.status(400).json({ code: 400, message: '仅支持 JPG / PNG / WebP / GIF 头像', data: null })
      return
    }
    const base64Body = String(payload.dataBase64 || '').includes(',')
      ? String(payload.dataBase64 || '').split(',').pop() || ''
      : String(payload.dataBase64 || '')
    // 去掉 data URL 前缀后的 base64 内容。
    const fileBuffer = Buffer.from(base64Body, 'base64')
    // 头像二进制内容。
    if (!fileBuffer.length) {
      response.status(400).json({ code: 400, message: '头像数据为空', data: null })
      return
    }
    if (fileBuffer.length > 8 * 1024 * 1024) {
      response.status(400).json({ code: 400, message: '头像文件不能超过 8MB', data: null })
      return
    }
    const extension = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : mimeType.includes('gif') ? 'gif' : 'jpg'
    // 文件扩展名。
    const fileName = String(payload.fileName || `atoolbox-avatar-${Date.now()}.${extension}`).replace(/[^\w.\-]+/g, '_')
    // 上传文件名。
    const formData = new FormData()
    // K-Vault 上传表单。
    formData.append('file', new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), fileName)
    const uploadResponse = await fetch(`${imageBedUrl}/api/v1/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${imageBedToken}` },
      body: formData
    })
    // 图床上传响应。
    const responseText = await uploadResponse.text()
    // 图床原始响应文本。
    let responseJson: unknown
    // 解析后的 JSON 响应。
    try {
      responseJson = JSON.parse(responseText)
    } catch {
      response.status(502).json({ code: 502, message: uploadResponse.ok ? '图床返回了无法解析的响应' : `图床上传失败（HTTP ${uploadResponse.status}）`, data: null })
      return
    }
    if (!uploadResponse.ok) {
      const rawError = typeof responseJson === 'object' && responseJson && 'error' in responseJson
        ? String((responseJson as { error?: unknown }).error || '图床上传失败')
        : `图床上传失败（HTTP ${uploadResponse.status}）`
      // 图床错误信息。
      response.status(502).json({
        code: 502,
        message: uploadResponse.status === 401 || uploadResponse.status === 403 ? '图床 Token 无效或权限不足，请检查服务端 IMAGE_BED_TOKEN' : rawError,
        data: null
      })
      return
    }
    const src = extractImageBedSrc(responseJson)
    // 图床返回的相对或绝对路径。
    if (!src) {
      response.status(502).json({ code: 502, message: '图床未返回图片地址', data: null })
      return
    }
    const url = /^https?:\/\//i.test(src) ? src : `${imageBedUrl}${src.startsWith('/') ? src : `/${src}`}`
    // 可直接访问的头像完整 URL。
    const database = readDatabase()
    // 当前数据库。
    appendLog(database, 'avatar', src, 'Upload avatar via image bed', authUser?.id || 1)
    await writeDatabase(database)
    response.json(ok({ url, src }, '头像上传成功'))
  } catch (error) {
    response.status(500).json({ code: 500, message: error instanceof Error ? error.message : '头像上传失败', data: null })
  }
})

app.use(['/api/user/plugins', '/api/quick-links', '/api/plugins', '/api/clipboard', '/api/commands', '/api/search', '/api/search-history', '/api/logs'], requireAuthenticatedRequest)

app.get('/api/quick-links', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const keyword = String(request.query.keyword || '')
  // 查询关键词。
  const category = String(request.query.category || '')
  // 查询分类。
  const items = database.quickLinks.filter((item) => {
    const categoryMatched = !category || item.category === category
    // 分类是否匹配。
    return belongsToUser(item, userId) && item.status === 1 && categoryMatched && matchKeyword([item.title, item.url, item.keywords, item.category], keyword)
  }).sort((firstItem, secondItem) => firstItem.sortOrder - secondItem.sortOrder)
  // 查询结果。
  response.json(ok(items))
})

app.post('/api/quick-links', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const item: QuickLink = {
    id: nextId(database.quickLinks),
    userId,
    title: request.body.title,
    url: request.body.url,
    icon: request.body.icon,
    keywords: request.body.keywords || '',
    category: request.body.category || '默认',
    sortOrder: Number(request.body.sortOrder ?? database.quickLinks.filter((link) => belongsToUser(link, userId)).length),
    openCount: 0,
    favorite: Boolean(request.body.favorite),
    status: 1,
    createdAt: new Date().toISOString()
  }
  // 新快捷网页。
  database.quickLinks.push(item)
  appendLog(database, 'quick_link', item.title, '新增快捷网页', userId)
  await writeDatabase(database)
  response.json(ok(item))
})

app.put('/api/quick-links/:id', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 快捷网页 ID。
  database.quickLinks = database.quickLinks.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, ...request.body, userId, sortOrder: Number(request.body.sortOrder ?? item.sortOrder), favorite: Boolean(request.body.favorite ?? item.favorite), status: Number(request.body.status ?? item.status) } : item)
  appendLog(database, 'quick_link', String(id), '编辑快捷网页', userId)
  await writeDatabase(database)
  response.json(ok(database.quickLinks.find((item) => item.id === id && belongsToUser(item, userId))))
})

app.delete('/api/quick-links/:id', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 快捷网页 ID。
  database.quickLinks = database.quickLinks.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, status: 0 } : item)
  appendLog(database, 'quick_link', String(id), '删除快捷网页', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/quick-links/:id/open', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 快捷网页 ID。
  database.quickLinks = database.quickLinks.map((item) => item.id === id && belongsToUser(item, userId) && item.status === 1 ? { ...item, openCount: item.openCount + 1 } : item)
  appendLog(database, 'quick_link', String(id), '打开快捷网页', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.get('/api/plugins', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  response.json(ok(withUserPluginConfigs(database, database.plugins.filter((plugin) => isPluginVisibleToUser(plugin, userId)), userId)))
})

app.post('/api/plugins', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const existsPlugin = database.plugins.some((plugin) => plugin.code === request.body.code)
  // 插件编码是否已存在。
  if (existsPlugin) {
    response.status(409).json({ code: 409, message: 'Plugin code already exists', data: null })
    return
  }

  const pluginType = request.body.pluginType === 'remote' ? 'remote' : 'local'
  // 标准化后的插件类型。

  const plugin: Plugin = {
    id: nextId(database.plugins),
    userId,
    name: request.body.name,
    code: request.body.code,
    description: request.body.description || 'Custom plugin',
    keywords: request.body.keywords || [request.body.code],
    enabled: true,
    pluginType,
    entry: request.body.entry,
    icon: request.body.icon,
    version: request.body.version || '1.0.0',
    author: request.body.author,
    permissions: Array.isArray(request.body.permissions) ? request.body.permissions : [],
    config: request.body.config || {}
  }
  // 新插件记录。
  database.plugins.push(plugin)
  database.userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
  setUserPluginConfig(database, userId, plugin.id, normalizePluginConfig(plugin.config))
  setPluginEnabled(database, plugin.id, true, userId)
  appendLog(database, 'plugin', plugin.code, '新增插件', userId)
  await writeDatabase(database)
  response.json(ok(plugin))
})

app.get('/api/user/plugins', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const userPluginMap = new Map(database.userPlugins.filter((item) => item.userId === userId).map((item) => [item.pluginId, item]))
  // 用户插件状态映射。
  const plugins = database.plugins
    .filter((plugin) => isPluginVisibleToUser(plugin, userId))
    .filter((plugin) => userPluginMap.get(plugin.id)?.isEnabled ?? plugin.enabled)
    .sort((firstPlugin, secondPlugin) => (userPluginMap.get(firstPlugin.id)?.sortOrder || 0) - (userPluginMap.get(secondPlugin.id)?.sortOrder || 0))
  // 当前用户已启用插件。
  response.json(ok(withUserPluginConfigs(database, plugins, userId)))
})

app.post('/api/user/plugins/:pluginId/enable', async (request, response) => {
  const database = readDatabase()
  // 当前数据库快照。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.pluginId)
  // 插件 ID。
  const target = database.plugins.find((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))
  // 目标插件。
  if (!target) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  if (isBaseFeature(target)) {
    response.status(400).json({ code: 400, message: '基础功能无需安装，始终可用', data: null })
    return
  }

  setPluginEnabled(database, id, true, userId)
  appendLog(database, 'plugin', String(id), '启用插件', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/user/plugins/:pluginId/disable', async (request, response) => {
  const database = readDatabase()
  // 当前数据库快照。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.pluginId)
  // 插件 ID。
  const target = database.plugins.find((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))
  // 目标插件。
  if (!target) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  if (isBaseFeature(target)) {
    response.status(400).json({ code: 400, message: '基础功能不可停用', data: null })
    return
  }

  setPluginEnabled(database, id, false, userId)
  appendLog(database, 'plugin', String(id), '禁用插件', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/plugins/:pluginId/settings', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.pluginId)
  // 插件 ID。
  if (!database.plugins.some((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  const config = parsePluginConfig(request.body)
  // 插件配置对象。
  setUserPluginConfig(database, userId, id, config)
  appendLog(database, 'plugin', String(id), '保存插件配置', userId)
  await writeDatabase(database)
  response.json(ok(withUserPluginConfigs(database, database.plugins.filter((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId)), userId)[0]))
})

app.delete('/api/plugins/:pluginId', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.pluginId)
  // 插件 ID。
  const targetPlugin = database.plugins.find((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))
  // 待删除插件。
  if (!targetPlugin) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  if (targetPlugin.pluginType === 'builtin') {
    response.status(400).json({ code: 400, message: '内置插件不可删除', data: null })
    return
  }

  database.plugins = database.plugins.filter((plugin) => plugin.id !== id)
  database.userPlugins = database.userPlugins.filter((item) => database.plugins.some((plugin) => plugin.id === item.pluginId))
  for (const pluginConfigs of Object.values(database.userPluginConfigs)) {
    delete pluginConfigs[String(id)]
  }
  appendLog(database, 'plugin', String(id), '删除本地插件', userId)
  await writeDatabase(database)
  response.json(ok(true))
})
app.get('/api/clipboard', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const keyword = String(request.query.keyword || '')
  // 查询关键词。
  const items = database.clipboard.filter((item) => belongsToUser(item, userId) && matchKeyword([item.content, item.sourceApp], keyword))
  // 查询结果。
  response.json(ok(toPagedResponse(items, request.query.page, request.query.pageSize)))
})

app.post('/api/clipboard', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const content = String(request.body.content || '')
  // 剪贴板内容。
  if (isClipboardSensitiveFilterEnabled(database, userId) && isSensitiveClipboardContent(content)) {
    appendLog(database, 'clipboard', 'sensitive', 'Filtered sensitive clipboard content', userId)
    await writeDatabase(database)
    response.status(400).json({ code: 400, message: 'Sensitive clipboard content filtered', data: null })
    return
  }

  const item: ClipboardItem = {
    id: nextId(database.clipboard),
    userId,
    contentType: request.body.contentType || 'text',
    content,
    sourceApp: request.body.sourceApp || 'unknown',
    favorite: false,
    createdAt: new Date().toISOString()
  }
  // 新剪贴板记录。
  database.clipboard.unshift(item)
  appendLog(database, 'clipboard', String(item.id), 'Create clipboard record', userId)
  await writeDatabase(database)
  response.json(ok(item))
})

app.post('/api/clipboard/:id/favorite', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 剪贴板记彂ID。
  database.clipboard = database.clipboard.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, favorite: !item.favorite } : item)
  appendLog(database, 'clipboard', String(id), 'Favorite clipboard record', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.delete('/api/clipboard/:id', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 剪贴板记彂ID。
  database.clipboard = database.clipboard.filter((item) => item.id !== id || !belongsToUser(item, userId))
  appendLog(database, 'clipboard', String(id), 'Delete clipboard record', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.delete('/api/clipboard', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  database.clipboard = database.clipboard.filter((item) => !belongsToUser(item, userId))
  appendLog(database, 'clipboard', 'all', 'Clear clipboard history', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.get('/api/commands', async (request, response) => {
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  response.json(ok(readDatabase().commands.filter((item) => belongsToUser(item, userId))))
})

app.post('/api/commands', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const item: CommandItem = {
    id: nextId(database.commands),
    userId,
    commandName: request.body.commandName,
    commandKey: request.body.commandKey,
    commandType: normalizeCommandType(request.body.commandType),
    commandValue: request.body.commandValue,
    runCount: 0
  }
  // 新自定义命令。
  database.commands.push(item)
  appendLog(database, 'command', item.commandName, 'Create custom command', userId)
  await writeDatabase(database)
  response.json(ok(item))
})

app.put('/api/commands/:id', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 命令 ID。
  database.commands = database.commands.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, ...request.body, commandType: normalizeCommandType(request.body.commandType || item.commandType), userId } : item)
  appendLog(database, 'command', String(id), 'Update custom command', userId)
  await writeDatabase(database)
  response.json(ok(database.commands.find((item) => item.id === id && belongsToUser(item, userId))))
})

app.delete('/api/commands/:id', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 命令 ID。
  database.commands = database.commands.filter((item) => item.id !== id || !belongsToUser(item, userId))
  appendLog(database, 'command', String(id), 'Delete custom command', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/commands/:id/run', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const id = Number(request.params.id)
  // 命令 ID。
  const command = database.commands.find((item) => item.id === id && belongsToUser(item, userId))
  // 待执行命令。
  if (command?.commandType === 'script') {
    appendLog(database, 'command', String(id), 'Script command blocked', userId)
    await writeDatabase(database)
    response.status(403).json({ code: 403, message: '脚本命令需要显式安全授权，当前版本默认阻止执行', data: null })
    return
  }

  database.commands = database.commands.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, runCount: item.runCount + 1 } : item)
  appendLog(database, 'command', String(id), 'Run custom command', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.get('/api/search', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const keyword = String(request.query.keyword || '')
  // 查询关键词。
  const linkResults = database.quickLinks
    .filter((item) => belongsToUser(item, userId) && item.status === 1 && matchKeyword([item.title, item.url, item.keywords], keyword))
    .map<SearchResultItem>((item) => ({
      type: 'quick_link',
      title: item.title,
      description: item.url,
      action: 'open_url',
      value: item.url,
      matchRank: getKeywordMatchRank([item.title, item.url, item.keywords], keyword),
      typeRank: getSearchTypeRank('quick_link'),
      usage: item.openCount,
      recentAt: item.createdAt
    }))
  // 快捷网页搜索结果。
  const pluginResults = database.plugins
    .filter((item) => item.enabled && matchKeyword([item.name, item.description, ...item.keywords], keyword))
    .map<SearchResultItem>((item) => ({
      type: 'plugin',
      title: item.name,
      description: item.description,
      action: 'open_plugin',
      value: item.code,
      matchRank: getKeywordMatchRank([item.name, item.description, ...item.keywords], keyword),
      typeRank: getSearchTypeRank('plugin'),
      usage: 0,
      recentAt: new Date(0).toISOString()
    }))
  // 插件搜索结果。
  const commandResults = database.commands
    .filter((item) => belongsToUser(item, userId) && matchKeyword([item.commandName, item.commandKey, item.commandValue], keyword))
    .map<SearchResultItem>((item) => ({
      type: 'command',
      title: item.commandName,
      description: item.commandValue,
      action: item.commandType,
      value: item.commandValue,
      matchRank: getKeywordMatchRank([item.commandName, item.commandKey, item.commandValue], keyword),
      typeRank: getSearchTypeRank('command'),
      usage: item.runCount,
      recentAt: new Date(0).toISOString()
    }))
  // 命令搜索结果。
  const historyResults = database.searchHistory
    .filter((item) => belongsToUser(item, userId) && matchKeyword([item.keyword, item.title, item.description], keyword))
    .map<SearchResultItem>((item) => ({
      type: 'history',
      title: item.keyword,
      description: item.title,
      action: 'reuse_search',
      value: item.keyword,
      matchRank: getKeywordMatchRank([item.keyword, item.title, item.description], keyword),
      typeRank: getSearchTypeRank('history'),
      usage: 1,
      recentAt: item.createdAt
    }))
  // 搜索历史结果。
  const results = sortSearchResults([...pluginResults, ...linkResults, ...commandResults, ...historyResults]).map(toPublicSearchResult)
  // 全部搜索结果。
  const firstResult = results[0]
  // 第一条搜索结果。
  if (firstResult && keyword.trim()) {
    appendSearchHistory(database, keyword, firstResult.type, firstResult.title, firstResult.description, userId)
    appendLog(database, 'search', keyword, 'Search matched ' + results.length + ' items', userId)
    await writeDatabase(database)
  }

  response.json(ok(results))
})

app.get('/api/search-history', async (request, response) => {
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  response.json(ok(readDatabase().searchHistory.filter((item) => belongsToUser(item, userId))))
})

app.post('/api/search-history', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  appendSearchHistory(database, request.body.keyword || '', request.body.resultType || 'unknown', request.body.title || request.body.keyword || '搜索', request.body.description || '', userId)
  appendLog(database, 'search', request.body.keyword || 'unknown', '新增搜索历史', userId)
  await writeDatabase(database)
  response.json(ok(database.searchHistory.filter((item) => belongsToUser(item, userId))))
})

app.delete('/api/search-history', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  database.searchHistory = database.searchHistory.filter((item) => !belongsToUser(item, userId))
  appendLog(database, 'search', 'all', '清空搜索历史', userId)
  await writeDatabase(database)
  response.json(ok(database.searchHistory.filter((item) => belongsToUser(item, userId))))
})

app.get('/api/logs', async (request, response) => {
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  response.json(ok(readDatabase().logs.filter((item) => belongsToUser(item, userId))))
})

app.delete('/api/logs', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  database.logs = database.logs.filter((item) => !belongsToUser(item, userId))
  await writeDatabase(database)
  response.json(ok(true))
})

/** 基础功能列表：随客户端提供，无需安装、无需登录，数据库不可用时同样返回。 */
app.get('/api/base-features', (_request, response) => {
  response.json(ok(defaultDatabase.plugins.filter(isBaseFeature).map((plugin) => ({ ...plugin, enabled: true }))))
})

app.get('/api/health/db', async (_request, response) => {
  if (!mysqlPool) {
    response.status(503).json({ code: 503, message: '数据库连接池不可用', data: { connected: false, host: dbHost, port: dbPort, database: dbDatabase } })
    return
  }

  try {
    await mysqlPool.query('SELECT 1')
    response.json(ok({ connected: true, host: dbHost, port: dbPort, database: dbDatabase }))
  } catch (error) {
    response.status(503).json({ code: 503, message: error instanceof Error ? error.message : 'database error', data: { connected: false, host: dbHost, port: dbPort, database: dbDatabase } })
  }
})

/** 插件商店：目录 / 第三方上传 / 审核发布（见 server/src/store.ts 与 docs/plugin-spec.md）。 */
registerStoreRoutes(app, { ok, requireAuthenticatedRequest, port, mysqlPool })

// Unauthorized error handler for getRequestUserId failures.
app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
  if (error instanceof Error && error.message === 'Unauthorized') {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }
  next(error)
})

/** 兜底错误处理：本服务没有降级存储，数据库不可用时明确返回 503。 */
app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : String(error)
  // 错误描述。
  const detail = error && typeof error === 'object' ? (error as { code?: string; sqlMessage?: string }) : {}
  // SQL 错误附带的结构化信息，便于定位。
  console.error('[error] ' + message + (detail.code ? ` (code=${detail.code})` : ''))
  const databaseDown = isDatabaseConnectionError(error) || /连接池不可用|快照未加载/.test(message)
  // 是否为数据库不可用导致。
  response
    .status(databaseDown ? 503 : 500)
    .json({ code: databaseDown ? 503 : 500, message: databaseDown ? '数据库不可用' : '服务器内部错误', data: null })
})

initializeStorage()
  .then(() => {
    app.listen(port, () => {
      console.log('AToolBox server running at http://localhost:' + port)
      console.log('已连接 ' + describeDatabaseTarget())
      if (isEmailSendingConfigured()) {
        console.log('[email] SMTP 已配置，注册邮箱验证码将真实发信')
      } else if (isProduction) {
        console.error('[email] 未配置 SMTP，注册接口会因发不出验证码而失败：请在 server/.env 补齐 SMTP_HOST / SMTP_USERNAME / SMTP_PASSWORD')
      } else {
        console.warn('[email] 未配置 SMTP，开发模式下注册验证码会打印到本控制台')
      }
    })
  })
  .catch((error) => {
    console.error('[fatal] 服务启动失败：' + (error instanceof Error ? error.message : String(error)))
    // SQL 类错误的 code / sqlState / 出错字段是定位关键，不能只留 message。
    const detail = error as { code?: unknown; sqlState?: unknown; sql?: unknown } | null
    if (detail?.code) {
      console.error('[fatal] 错误码：' + String(detail.code) + (detail.sqlState ? ' (SQLSTATE ' + String(detail.sqlState) + ')' : ''))
    }
    if (typeof detail?.sql === 'string') {
      console.error('[fatal] 相关 SQL：' + detail.sql.slice(0, 300))
    }
    process.exit(1)
  })



