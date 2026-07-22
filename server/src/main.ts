import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import cors from 'cors'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import dotenv from 'dotenv'
import mysql, { Pool } from 'mysql2/promise'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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
// Express 搴旂敤瀹炰緥銆?
const port = Number(process.env.PORT || 3000)
// HTTP 鏈嶅姟绔彛銆?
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
const imageBedUrl = String(process.env.IMAGE_BED_URL || 'https://img.770733914.xyz').trim().replace(/\/+$/, '')
// K-Vault 图床根地址（仅服务端使用）。
const imageBedToken = String(process.env.IMAGE_BED_TOKEN || '').trim()
// K-Vault API Token（仅服务端使用，禁止下发到客户端）。
const dataPath = join(process.cwd(), 'data', 'server-data.json')
// 鏈湴寮€鍙戞暟鎹枃浠惰矾寰勩€?
const dbHost = process.env.DB_HOST || '10.0.0.1'
// MySQL 涓绘満鍦板潃銆?
const dbPort = Number(process.env.DB_PORT || 3306)
// MySQL 绔彛銆?
const dbUsername = process.env.DB_USERNAME || 'root'
// MySQL 鐢ㄦ埛鍚嶃€?
const dbPassword = process.env.DB_PASSWORD || ''
// MySQL 瀵嗙爜銆?
const dbDatabase = process.env.DB_DATABASE || 'personal_tools'
// MySQL 鏁版嵁搴撳悕銆?
const dbConnectRetries = Number(process.env.DB_CONNECT_RETRIES || 1)
// MySQL 鍒濆鍖栭噸璇曟鏁般€?
const dbConnectRetryDelay = Number(process.env.DB_CONNECT_RETRY_DELAY_MS || 2000)
// MySQL 鍒濆鍖栭噸璇曢棿闅旀绉掓暟銆?
let mysqlPool: Pool | null = null
// MySQL 杩炴帴姹犮€?
let databaseCache: Database | null = null
// 褰撳墠鏈嶅姟鏁版嵁缂撳瓨銆?
let storageMode: 'mysql' | 'json' = 'json'
// 褰撳墠瀛樺偍妯″紡銆?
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
    { id: 1, userId: 1, commandName: '鎵撳紑 GitHub', commandKey: 'github', commandType: 'open_url', commandValue: 'https://github.com', runCount: 0 }
  ],
  logs: [],
  searchHistory: [],
  userSettings: {},
  userSettingsByUser: {},
  userPluginConfigs: {}
}
// 榛樿寮€鍙戞暟鎹€?
/** 鍚堝苟鏈嶅姟绔唴缃彃浠讹紝淇濈暀宸叉湁鎻掍欢鐘舵€佸苟淇鍐茬獊 ID銆?*/
function mergeDefaultPlugins(plugins: Plugin[]): Plugin[] {
  const pluginMap = new Map<string, Plugin>()
  // 鎻掍欢缂栫爜鏄犲皠銆?
  for (const plugin of defaultDatabase.plugins) {
    pluginMap.set(plugin.code, plugin)
  }

  for (const plugin of plugins) {
    if (plugin.pluginType === 'builtin' && plugin.code !== 'encoding_assistant') continue
    pluginMap.set(plugin.code, { ...pluginMap.get(plugin.code), ...plugin })
  }

  const mergedPlugins = Array.from(pluginMap.values())
  // 鍚堝苟鍚庣殑鎻掍欢鍒楄〃銆?
  const usedIds = new Set<number>()
  // 宸蹭娇鐢ㄧ殑鎻掍欢 ID銆?
  let nextPluginId = mergedPlugins.reduce((maxId, plugin) => Math.max(maxId, plugin.id), 0) + 1
  // 涓嬩竴涓彲鐢ㄦ彃浠?ID銆?
  return mergedPlugins.map((plugin) => {
    if (!usedIds.has(plugin.id)) {
      usedIds.add(plugin.id)
      return plugin
    }

    const normalizedPlugin = { ...plugin, id: nextPluginId++ }
    // 淇 ID 鍚庣殑鎻掍欢銆?
    usedIds.add(normalizedPlugin.id)
    return normalizedPlugin
  })
}

/** 鍒ゆ柇鎻掍欢鏄惁瀵规寚瀹氱敤鎴峰彲瑙併€?*/
function isPluginVisibleToUser(plugin: Plugin, userId: number): boolean {
  return plugin.pluginType === 'builtin' || !plugin.userId || plugin.userId === userId
}

function normalizeUserPlugins(plugins: Plugin[], userPlugins: UserPluginItem[] = [], users: User[] = []): UserPluginItem[] {
  const userIds = users.length ? users.map((user) => user.id) : [1]
  // 闇€瑕佽ˉ榻愭彃浠剁姸鎬佺殑鐢ㄦ埛 ID 鍒楄〃銆?
  const userPluginMap = new Map<string, UserPluginItem>()
  // 鐢ㄦ埛鎻掍欢鐘舵€佹槧灏勩€?
  for (const item of userPlugins) {
    userPluginMap.set(`${item.userId || 1}:${item.pluginId}`, item)
  }

  const now = new Date().toISOString()
  // 榛樿鐘舵€佹椂闂淬€?
  let nextUserPluginId = userPlugins.reduce((maxId, item) => Math.max(maxId, item.id), 0) + 1
  // 涓嬩竴涓敤鎴锋彃浠剁姸鎬?ID銆?
  return userIds.flatMap((userId) => plugins.filter((plugin) => isPluginVisibleToUser(plugin, userId)).map((plugin, index) => {
    const existingItem = userPluginMap.get(`${userId}:${plugin.id}`)
    // 宸插瓨鍦ㄧ殑鐢ㄦ埛鎻掍欢鐘舵€併€?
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
    // 鍐呯疆鎻掍欢榛樿閰嶇疆銆?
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

/** 鎸夌敤鎴峰畨瑁呯姸鎬佽鐩栨彃浠跺惎鍋滃瓧娈点€?*/
function applyUserPluginStates(plugins: Plugin[], userPlugins: UserPluginItem[], userId = 1): Plugin[] {
  const userPluginMap = new Map(userPlugins.filter((item) => item.userId === userId).map((item) => [item.pluginId, item]))
  // 鐢ㄦ埛鎻掍欢鐘舵€佹槧灏勩€?
  return plugins.map((plugin) => {
    const userPlugin = userPluginMap.get(plugin.id)
    // 褰撳墠鎻掍欢瀵瑰簲鐨勭敤鎴风姸鎬併€?
    return userPlugin ? { ...plugin, enabled: userPlugin.isEnabled } : plugin
  })
}

/** 鏇存柊鎻掍欢鍙婄敤鎴峰畨瑁呯姸鎬佺殑鍚仠鍊笺€?*/
function setPluginEnabled(database: Database, pluginId: number, enabled: boolean, userId = 1): void {
  const now = new Date().toISOString()
  // 鏇存柊鏃堕棿銆?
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

/** 鏍囧噯鍖栨棫鏁版嵁鐨勭敤鎴峰綊灞炲瓧娈点€?*/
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
    category: item.category || '榛樿',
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

/** 鍒ゆ柇璁板綍鏄惁灞炰簬鎸囧畾鐢ㄦ埛銆?*/
function belongsToUser(item: { userId?: number }, userId: number): boolean {
  return (item.userId || 1) === userId
}

/** 鏍囧噯鍖栨彃浠堕厤缃揩鐓с€?*/
function normalizePluginConfig(config: Record<string, PluginConfigValue> | undefined): PluginConfigSnapshot {
  return config || {}
}

/** 淇濆瓨鎸囧畾鐢ㄦ埛鐨勬彃浠堕厤缃€?*/
function setUserPluginConfig(database: Database, userId: number, pluginId: number, config: PluginConfigSnapshot): void {
  const userKey = String(userId)
  // 鐢ㄦ埛閰嶇疆閿€?
  const pluginKey = String(pluginId)
  // 鎻掍欢閰嶇疆閿€?
  database.userPluginConfigs[userKey] = database.userPluginConfigs[userKey] || {}
  database.userPluginConfigs[userKey][pluginKey] = config

  if (userId === 1) {
    database.plugins = database.plugins.map((plugin) => plugin.id === pluginId ? { ...plugin, config } : plugin)
  }
}

/** 鑾峰彇鎸囧畾鐢ㄦ埛鐨勬彃浠堕厤缃€?*/
function getUserPluginConfig(database: Database, userId: number, plugin: Plugin): PluginConfigSnapshot {
  return database.userPluginConfigs[String(userId)]?.[String(plugin.id)] || normalizePluginConfig(plugin.config)
}

/** 鐢熸垚甯﹀綋鍓嶇敤鎴烽厤缃殑鎻掍欢鍒楄〃銆?*/
function withUserPluginConfigs(database: Database, plugins: Plugin[], userId: number): Plugin[] {
  return plugins.map((plugin) => ({ ...plugin, config: getUserPluginConfig(database, userId, plugin) }))
}

app.use(cors())
app.use(express.json({ limit: '12mb' }))
/** 官方插件包静态资源（远程 ESM 入口）。 */
app.use('/plugins', express.static(join(process.cwd(), 'server/public/plugins')))
app.use('/plugins', express.static(join(__dirname, '../public/plugins')))

/** 鐢熸垚缁熶竴鍝嶅簲銆?*/
function ok<T>(data: T, message = 'success') {
  return { code: 200, message, data }
}

/** 浠庤姹傚ご涓彁鍙?Bearer Token銆?*/
function getBearerToken(authorization: string | undefined): string | null {
  if (!authorization?.startsWith('Bearer ')) {
    return null
  }

  return authorization.slice(7)
}

/** 鏍规嵁璇锋眰澶磋В鏋愬綋鍓嶇櫥褰曠敤鎴枫€?*/
function getAuthenticatedUser(authorization: string | undefined): User | null {
  const token = getBearerToken(authorization)
  // 璇锋眰涓殑 Bearer Token銆?
  if (!token) {
    return null
  }

  try {
    const payload = jwt.verify(token, jwtSecret) as AuthPayload
    // JWT 瑙ｆ瀽鍚庣殑鐢ㄦ埛杞借嵎銆?
    const database = readDatabase()
    // 褰撳墠鏁版嵁搴撱€?
    return database.users.find((user) => user.id === payload.id && user.username === payload.username) || null
  } catch {
    return null
  }
}

/** 鏍￠獙鎺ュ彛璇锋眰鏄惁鎼哄甫鏈夋晥 JWT銆?*/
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

/** 鐢熸垚鐢ㄦ埛鍏紑璧勬枡銆?*/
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

/** 璇诲彇鏈湴寮€鍙戞暟鎹簱銆?*/
function readLocalDatabase(): Database {
  if (!existsSync(dataPath)) {
    const userPlugins = normalizeUserPlugins(defaultDatabase.plugins, [], defaultDatabase.users)
    // 榛樿鐢ㄦ埛鎻掍欢鐘舵€併€?
    return normalizeOwnedData({ ...defaultDatabase, plugins: applyUserPluginStates(defaultDatabase.plugins, userPlugins), userPlugins })
  }

  const content = readFileSync(dataPath, 'utf-8')
  // 鏁版嵁鏂囦欢鍐呭銆?
  const parsedData = JSON.parse(content)
  // 瑙ｆ瀽鍚庣殑鏈湴鏁版嵁銆?
  const plugins = mergeDefaultPlugins(parsedData.plugins || [])
  // 鍚堝苟鍚庣殑鎻掍欢鏁版嵁銆?
  const userPlugins = normalizeUserPlugins(plugins, parsedData.userPlugins || [], parsedData.users || [])
  // 鏍囧噯鍖栧悗鐨勭敤鎴锋彃浠剁姸鎬併€?
  return normalizeOwnedData({ ...defaultDatabase, ...parsedData, plugins: applyUserPluginStates(plugins, userPlugins), userPlugins })
}

/** 鍐欏叆鏈湴寮€鍙戞暟鎹簱銆?*/
function writeLocalDatabase(database: Database): void {
  const directory = join(process.cwd(), 'data')
  // 鏁版嵁鐩綍璺緞銆?
  mkdirSync(directory, { recursive: true })
  writeFileSync(dataPath, JSON.stringify(database, null, 2), 'utf-8')
}

/** 璇诲彇褰撳墠鏈嶅姟鏁版嵁搴撶紦瀛樸€?*/
function readDatabase(): Database {
  if (!databaseCache) {
    databaseCache = readLocalDatabase()
  }

  return databaseCache
}

/** 鍐欏叆褰撳墠鏈嶅姟鏁版嵁搴撶紦瀛樺苟鎸佷箙鍖栥€?*/
async function writeDatabase(database: Database): Promise<void> {
  normalizeOwnedData(database)
  database.userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
  database.plugins = applyUserPluginStates(database.plugins, database.userPlugins)
  databaseCache = database
  writeLocalDatabase(database)

  if (mysqlPool) {
    await persistDatabaseToMysql(database)
  }
}

/** 灏?JSON 瀛楃涓插畨鍏ㄨВ鏋愪负瀵硅薄銆?*/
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

/** 灏嗘棩鏈熷€艰浆鎹负 ISO 瀛楃涓层€?*/
function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString()
  }

  if (typeof value === 'string') {
    return new Date(value).toISOString()
  }

  return new Date().toISOString()
}

/** 鍒濆鍖?MySQL 鏁版嵁搴撳拰琛ㄧ粨鏋勩€?*/
async function initializeMysql(): Promise<void> {
  const bootstrapConnection = await mysql.createConnection({
    host: dbHost,
    port: dbPort,
    user: dbUsername,
    password: dbPassword,
    multipleStatements: true
  })
  // 寤哄簱杩炴帴銆?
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
  storageMode = 'mysql'
}

/** 纭繚 MySQL 琛ㄥ瓨鍦ㄦ寚瀹氬瓧娈点€?*/
async function ensureMysqlColumn(tableName: string, columnName: string, columnDefinition: string): Promise<void> {
  if (!mysqlPool) {
    return
  }

  const [rows] = await mysqlPool.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE ?`, [columnName])
  // 瀛楁鏌ヨ缁撴灉銆?
  if ((rows as any[]).length > 0) {
    return
  }

  await mysqlPool.query(`ALTER TABLE \`${tableName}\` ADD COLUMN ${columnDefinition}`)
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

/** 鍒涘缓鏈嶅姟杩愯闇€瑕佺殑 MySQL 琛ㄣ€?*/
async function ensureMysqlTables(): Promise<void> {
  if (!mysqlPool) {
    return
  }

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '鐢ㄦ埛ID',
      username VARCHAR(50) NOT NULL COMMENT 'username',
      password VARCHAR(255) NOT NULL COMMENT '瀵嗙爜鍝堝笇',
      nickname VARCHAR(50) DEFAULT NULL COMMENT '鏄电О',
      email VARCHAR(100) DEFAULT NULL COMMENT '閭',
      avatar VARCHAR(255) DEFAULT NULL COMMENT 'avatar',
      status TINYINT NOT NULL DEFAULT 1 COMMENT 'status',
      last_login_time DATETIME DEFAULT NULL COMMENT 'last login time',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '鍒涘缓鏃堕棿',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '鏇存柊鏃堕棿',
      PRIMARY KEY (id),
      UNIQUE KEY uk_username (username),
      UNIQUE KEY uk_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='users'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS user_settings (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '璁剧疆ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      settings_json TEXT DEFAULT NULL COMMENT '璁剧疆JSON',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '鍒涘缓鏃堕棿',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '鏇存柊鏃堕棿',
      PRIMARY KEY (id),
      UNIQUE KEY uk_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='user settings'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS quick_links (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '閾炬帴ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      title VARCHAR(100) NOT NULL COMMENT '缃戠珯鏍囬',
      url VARCHAR(500) NOT NULL COMMENT '缃戠珯鍦板潃',
      icon VARCHAR(500) DEFAULT NULL COMMENT '鍥炬爣鍦板潃',
      keywords VARCHAR(255) DEFAULT NULL COMMENT 'keywords',
      category VARCHAR(50) DEFAULT NULL COMMENT '鍒嗙被',
      sort_order INT NOT NULL DEFAULT 0 COMMENT '鎺掑簭',
      open_count INT NOT NULL DEFAULT 0 COMMENT '鎵撳紑娆℃暟',
      is_favorite TINYINT NOT NULL DEFAULT 0 COMMENT '鏄惁鏀惰棌',
      status TINYINT NOT NULL DEFAULT 1 COMMENT 'status',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '鍒涘缓鏃堕棿',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='quick links'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS plugins (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '鎻掍欢ID',
      user_id BIGINT UNSIGNED DEFAULT NULL COMMENT '鐢ㄦ埛ID',
      name VARCHAR(100) NOT NULL COMMENT '鎻掍欢鍚嶇О',
      code VARCHAR(100) NOT NULL COMMENT '鎻掍欢缂栫爜',
      description VARCHAR(500) DEFAULT NULL COMMENT '鎻掍欢鎻忚堪',
      keywords TEXT DEFAULT NULL COMMENT '鍏抽敭璇岼SON',
      enabled TINYINT NOT NULL DEFAULT 1 COMMENT '鏄惁鍚敤',
      plugin_type VARCHAR(50) DEFAULT 'builtin' COMMENT '鎻掍欢绫诲瀷',
      entry VARCHAR(255) DEFAULT NULL COMMENT '鍏ュ彛',
      icon VARCHAR(500) DEFAULT NULL COMMENT '鍥炬爣鍦板潃',
      version VARCHAR(20) DEFAULT '1.0.0' COMMENT '鐗堟湰',
      author VARCHAR(100) DEFAULT NULL COMMENT 'author',
      permissions_json TEXT DEFAULT NULL COMMENT '鏉冮檺澹版槑JSON',
      config_json TEXT DEFAULT NULL COMMENT '閰嶇疆JSON',
      PRIMARY KEY (id),
      UNIQUE KEY uk_code (code),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='plugins'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS plugin_settings (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '閰嶇疆ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      plugin_id BIGINT UNSIGNED NOT NULL COMMENT '鎻掍欢ID',
      setting_key VARCHAR(100) NOT NULL COMMENT 'setting key',
      setting_value TEXT COMMENT 'setting value',
      value_type VARCHAR(20) DEFAULT 'string' COMMENT 'value type',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '鍒涘缓鏃堕棿',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '鏇存柊鏃堕棿',
      PRIMARY KEY (id),
      UNIQUE KEY uk_plugin_setting (user_id, plugin_id, setting_key),
      KEY idx_user_plugin (user_id, plugin_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='plugin config'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS user_plugins (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '鐢ㄦ埛鎻掍欢ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      plugin_id BIGINT UNSIGNED NOT NULL COMMENT '鎻掍欢ID',
      is_enabled TINYINT NOT NULL DEFAULT 1 COMMENT '鏄惁鍚敤',
      sort_order INT NOT NULL DEFAULT 0 COMMENT 'sort order',
      install_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '瀹夎鏃堕棿',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '鏇存柊鏃堕棿',
      PRIMARY KEY (id),
      UNIQUE KEY uk_user_plugin (user_id, plugin_id),
      KEY idx_user_id (user_id),
      KEY idx_plugin_id (plugin_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='user plugins'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS clipboard_histories (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '璁板綍ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      content_type VARCHAR(20) NOT NULL DEFAULT 'text' COMMENT '鍐呭绫诲瀷',
      content TEXT NOT NULL COMMENT '鍐呭',
      source_app VARCHAR(100) DEFAULT NULL COMMENT '鏉ユ簮搴旂敤',
      favorite TINYINT NOT NULL DEFAULT 0 COMMENT '鏄惁鏀惰棌',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '鍒涘缓鏃堕棿',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='鍓创鏉垮巻鍙茶〃'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS custom_commands (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '鍛戒护ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      command_name VARCHAR(100) NOT NULL COMMENT '鍛戒护鍚嶇О',
      command_key VARCHAR(100) NOT NULL COMMENT 'trigger key',
      command_type VARCHAR(50) NOT NULL COMMENT '鍛戒护绫诲瀷',
      command_value VARCHAR(500) NOT NULL COMMENT '鍛戒护鍐呭',
      run_count INT NOT NULL DEFAULT 0 COMMENT '鎵ц娆℃暟',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='鑷畾涔夊懡浠よ〃'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS operation_logs (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '鏃ュ織ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      log_type VARCHAR(50) NOT NULL COMMENT '鏃ュ織绫诲瀷',
      target VARCHAR(255) NOT NULL COMMENT '鎿嶄綔瀵硅薄',
      detail VARCHAR(500) DEFAULT NULL COMMENT '鎿嶄綔璇︽儏',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '鍒涘缓鏃堕棿',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='operation logs'
  `)

  await mysqlPool.query(`
    CREATE TABLE IF NOT EXISTS search_histories (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '鎼滅储鍘嗗彶ID',
      user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID',
      keyword VARCHAR(255) NOT NULL COMMENT 'keyword',
      result_type VARCHAR(50) NOT NULL COMMENT '缁撴灉绫诲瀷',
      title VARCHAR(255) NOT NULL COMMENT '缁撴灉鏍囬',
      description VARCHAR(500) DEFAULT NULL COMMENT '缁撴灉鎻忚堪',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '鍒涘缓鏃堕棿',
      PRIMARY KEY (id),
      KEY idx_user_id (user_id),
      KEY idx_keyword (keyword),
      KEY idx_created_at (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='search history'
  `)

  await ensureMysqlColumn('quick_links', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID' AFTER id")
  await ensureMysqlColumn('quick_links', 'icon', "icon VARCHAR(500) DEFAULT NULL COMMENT '鍥炬爣鍦板潃' AFTER url")
  await ensureMysqlColumn('quick_links', 'sort_order', "sort_order INT NOT NULL DEFAULT 0 COMMENT '鎺掑簭' AFTER category")
  await ensureMysqlColumn('quick_links', 'is_favorite', "is_favorite TINYINT NOT NULL DEFAULT 0 COMMENT '鏄惁鏀惰棌' AFTER open_count")
  await ensureMysqlColumn("quick_links", "status", "status TINYINT NOT NULL DEFAULT 1 AFTER is_favorite")
  await ensureMysqlColumn("users", "status", "status TINYINT NOT NULL DEFAULT 1 AFTER email")
  await ensureMysqlColumn("users", "avatar", "avatar VARCHAR(255) DEFAULT NULL AFTER nickname")
  await ensureMysqlColumn("users", "last_login_time", "last_login_time DATETIME DEFAULT NULL AFTER status")
  await ensureMysqlColumn('clipboard_histories', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID' AFTER id")
  await ensureMysqlColumn('custom_commands', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID' AFTER id")
  await ensureMysqlColumn('operation_logs', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID' AFTER id")
  await ensureMysqlColumn('search_histories', 'user_id', "user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '鐢ㄦ埛ID' AFTER id")
  await ensureMysqlColumn('plugins', 'user_id', "user_id BIGINT UNSIGNED DEFAULT NULL COMMENT '用户ID' AFTER id")
  await ensureMysqlColumn('plugins', 'icon', "icon VARCHAR(500) DEFAULT NULL COMMENT '鍥炬爣鍦板潃' AFTER entry")
  await ensureMysqlColumn('plugins', 'permissions_json', "permissions_json TEXT DEFAULT NULL COMMENT '鏉冮檺澹版槑JSON' AFTER author")
  await ensureMysqlIndex('plugins', 'idx_user_id', ['user_id'])
}

/** 浠?MySQL 璇诲彇瀹屾暣鏁版嵁蹇収銆?*/
async function readDatabaseFromMysql(): Promise<Database> {
  if (!mysqlPool) {
    return readLocalDatabase()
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
  // MySQL 鏌ヨ缁撴灉闆嗗悎銆?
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
  // 鐢ㄦ埛鏁版嵁銆?
  const userSettingsByUser = (userSettingRows as any[]).reduce<UserSettingsByUser>((settingsMap, row) => {
    settingsMap[String(row.user_id || 1)] = parseJsonValue<UserSettingsSnapshot>(row.settings_json, {})
    return settingsMap
  }, {})
  // 鎸夌敤鎴蜂繚瀛樼殑璁剧疆蹇収銆?
  const userSettings = userSettingsByUser['1'] || {}
  // 鐢ㄦ埛璁剧疆蹇収銆?
  const quickLinks = (quickLinkRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    title: row.title,
    url: row.url,
    icon: row.icon || undefined,
    keywords: row.keywords || '',
    category: row.category || '榛樿',
    sortOrder: Number(row.sort_order || 0),
    openCount: Number(row.open_count || 0),
    favorite: Boolean(row.is_favorite),
    status: Number(row.status ?? 1),
    createdAt: toIsoString(row.created_at)
  }))
  // 蹇嵎缃戦〉鏁版嵁銆?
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
  // 鎻掍欢鏁版嵁銆?
  const mergedPlugins = mergeDefaultPlugins(plugins)
  // 鍚堝苟榛樿鎻掍欢鍚庣殑鎻掍欢鏁版嵁銆?
  const userPlugins = normalizeUserPlugins(mergedPlugins, (userPluginRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    pluginId: Number(row.plugin_id),
    isEnabled: Boolean(row.is_enabled),
    sortOrder: Number(row.sort_order || 0),
    installTime: toIsoString(row.install_time),
    updatedAt: toIsoString(row.updated_at)
  })))
  // 鐢ㄦ埛鎻掍欢鐘舵€併€?
  const userPluginConfigs = (pluginSettingRows as any[]).reduce<UserPluginConfigs>((configMap, row) => {
    const userKey = String(row.user_id || 1)
    // 鐢ㄦ埛閰嶇疆閿€?
    const pluginKey = String(row.plugin_id)
    // 鎻掍欢閰嶇疆閿€?
    configMap[userKey] = configMap[userKey] || {}
    configMap[userKey][pluginKey] = configMap[userKey][pluginKey] || {}
    configMap[userKey][pluginKey][row.setting_key] = parseJsonValue<PluginConfigValue>(row.setting_value, row.setting_value)
    return configMap
  }, {})
  // 鐢ㄦ埛鎻掍欢閰嶇疆蹇収銆?
  const clipboardItems = (clipboardRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    contentType: row.content_type || 'text',
    content: row.content,
    sourceApp: row.source_app || 'unknown',
    favorite: Boolean(row.favorite),
    createdAt: toIsoString(row.created_at)
  }))
  // 鍓创鏉挎暟鎹€?
  const commands = (commandRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    commandName: row.command_name,
    commandKey: row.command_key,
    commandType: row.command_type,
    commandValue: row.command_value,
    runCount: Number(row.run_count || 0)
  }))
  // 鍛戒护鏁版嵁銆?
  const logs = (logRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    type: row.log_type,
    target: row.target,
    detail: row.detail || '',
    createdAt: toIsoString(row.created_at)
  }))
  // 鎿嶄綔鏃ュ織鏁版嵁銆?
  const searchHistory = (searchHistoryRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    keyword: row.keyword,
    resultType: row.result_type,
    title: row.title,
    description: row.description || '',
    createdAt: toIsoString(row.created_at)
  }))
  // 鎼滅储鍘嗗彶鏁版嵁銆?
  const mergedDatabase = normalizeOwnedData({ ...defaultDatabase, users, userSettings, userSettingsByUser, userPluginConfigs, quickLinks, plugins: applyUserPluginStates(mergedPlugins, userPlugins), userPlugins, clipboard: clipboardItems, commands, logs, searchHistory })
  // 鍚堝苟鍚庣殑鏁版嵁搴撳揩鐓с€?
  return {
    ...mergedDatabase,
    quickLinks: mergedDatabase.quickLinks.length ? mergedDatabase.quickLinks : defaultDatabase.quickLinks,
    plugins: mergedDatabase.plugins.length ? mergedDatabase.plugins : applyUserPluginStates(defaultDatabase.plugins, normalizeUserPlugins(defaultDatabase.plugins, [], users)),
    userPlugins: mergedDatabase.userPlugins.length ? mergedDatabase.userPlugins : normalizeUserPlugins(defaultDatabase.plugins, [], users),
    commands: mergedDatabase.commands.length ? mergedDatabase.commands : defaultDatabase.commands
  }
}

/** 灏嗗畬鏁存暟鎹揩鐓ф寔涔呭寲鍒?MySQL銆?*/
async function persistDatabaseToMysql(database: Database): Promise<void> {
  if (!mysqlPool) {
    return
  }

  const connection = await mysqlPool.getConnection()
  // MySQL 鐙崰杩炴帴銆?
  try {
    await connection.beginTransaction()
    await connection.query('DELETE FROM users')
    await connection.query('DELETE FROM user_settings')
    await connection.query('DELETE FROM quick_links')
    await connection.query('DELETE FROM plugin_settings')
    await connection.query('DELETE FROM user_plugins')
    await connection.query('DELETE FROM plugins')
    await connection.query('DELETE FROM clipboard_histories')
    await connection.query('DELETE FROM custom_commands')
    await connection.query('DELETE FROM operation_logs')
    await connection.query('DELETE FROM search_histories')

    for (const user of database.users) {
      await connection.query(
        'INSERT INTO users (id, username, password, nickname, avatar, email, status, last_login_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [user.id, user.username, user.password, user.nickname, user.avatar || null, user.email || null, user.status ?? 1, user.lastLoginTime ? new Date(user.lastLoginTime) : null]
      )
    }

    const userSettingsByUser = database.userSettingsByUser || { '1': database.userSettings || {} }
    // 鎸夌敤鎴蜂繚瀛樼殑璁剧疆蹇収銆?
    let userSettingId = 1
    // 鐢ㄦ埛璁剧疆鍐欏叆 ID銆?
    for (const [userId, settings] of Object.entries(userSettingsByUser)) {
      await connection.query(
        'INSERT INTO user_settings (id, user_id, settings_json) VALUES (?, ?, ?)',
        [userSettingId++, Number(userId), JSON.stringify(settings || {})]
      )
    }

    for (const link of database.quickLinks) {
      await connection.query(
        'INSERT INTO quick_links (id, user_id, title, url, icon, keywords, category, sort_order, open_count, is_favorite, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [link.id, link.userId, link.title, link.url, link.icon || null, link.keywords, link.category, link.sortOrder, link.openCount, link.favorite ? 1 : 0, link.status, new Date(link.createdAt)]
      )
    }

    const userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
    // 鏍囧噯鍖栧悗鐨勭敤鎴锋彃浠剁姸鎬併€?
    for (const plugin of database.plugins) {
      await connection.query(
        'INSERT INTO plugins (id, user_id, name, code, description, keywords, enabled, plugin_type, entry, icon, version, author, permissions_json, config_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [plugin.id, plugin.userId || null, plugin.name, plugin.code, plugin.description, JSON.stringify(plugin.keywords), plugin.enabled ? 1 : 0, plugin.pluginType || 'builtin', plugin.entry || null, plugin.icon || null, plugin.version || '1.0.0', plugin.author || null, JSON.stringify(plugin.permissions || []), JSON.stringify(plugin.config || {})]
      )
    }

    for (const [userId, pluginConfigs] of Object.entries(database.userPluginConfigs || {})) {
      for (const [pluginId, config] of Object.entries(pluginConfigs || {})) {
        for (const [settingKey, settingValue] of Object.entries(config || {})) {
          await connection.query(
            'INSERT INTO plugin_settings (user_id, plugin_id, setting_key, setting_value, value_type) VALUES (?, ?, ?, ?, ?)',
            [Number(userId), Number(pluginId), settingKey, JSON.stringify(settingValue), typeof settingValue]
          )
        }
      }
    }

    for (const item of userPlugins) {
      await connection.query(
        'INSERT INTO user_plugins (id, user_id, plugin_id, is_enabled, sort_order, install_time, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [item.id, item.userId, item.pluginId, item.isEnabled ? 1 : 0, item.sortOrder, new Date(item.installTime), new Date(item.updatedAt)]
      )
    }

    for (const item of database.clipboard) {
      await connection.query(
        'INSERT INTO clipboard_histories (id, user_id, content_type, content, source_app, favorite, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [item.id, item.userId, item.contentType, item.content, item.sourceApp, item.favorite ? 1 : 0, new Date(item.createdAt)]
      )
    }

    for (const command of database.commands) {
      await connection.query(
        'INSERT INTO custom_commands (id, user_id, command_name, command_key, command_type, command_value, run_count) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [command.id, command.userId, command.commandName, command.commandKey, command.commandType, command.commandValue, command.runCount]
      )
    }

    for (const log of database.logs) {
      await connection.query(
        'INSERT INTO operation_logs (id, user_id, log_type, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [log.id, log.userId, log.type, log.target, log.detail, new Date(log.createdAt)]
      )
    }

    for (const item of database.searchHistory) {
      await connection.query(
        'INSERT INTO search_histories (id, user_id, keyword, result_type, title, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [item.id, item.userId, item.keyword, item.resultType, item.title, item.description, new Date(item.createdAt)]
      )
    }

    await connection.commit()
  } catch (error) {
    await connection.rollback()
    console.error('MySQL persist failed:', error)
  } finally {
    connection.release()
  }
}

/** 绛夊緟鎸囧畾姣鏁般€?*/
function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

/** 鍒濆鍖栨湇鍔″瓨鍌ㄥ眰銆?*/
async function initializeStorage(): Promise<void> {
  if (process.env.STORAGE_MODE === 'json') {
    storageMode = 'json'
    databaseCache = readLocalDatabase()
    return
  }

  let lastError: unknown = null
  // 鏈€杩戜竴娆?MySQL 鍒濆鍖栭敊璇€?
  const retries = Math.max(1, dbConnectRetries)
  // 鏍囧噯鍖栭噸璇曟鏁般€?
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await initializeMysql()
      databaseCache = await readDatabaseFromMysql()
      await persistDatabaseToMysql(databaseCache)
      writeLocalDatabase(databaseCache)
      return
    } catch (error) {
      lastError = error
      mysqlPool = null

      if (attempt < retries) {
        console.warn(`MySQL unavailable, retry ${attempt}/${retries}:`, error instanceof Error ? error.message : error)
        await wait(dbConnectRetryDelay)
      }
    }
  }

  storageMode = 'json'
  databaseCache = readLocalDatabase()
  console.warn('MySQL unavailable, fallback to JSON storage:', lastError instanceof Error ? lastError.message : lastError)
}

/** 鐢熸垚閫掑 ID銆?*/
function nextId<T extends { id: number }>(items: T[]): number {
  const maxId = items.reduce((currentMax, item) => Math.max(currentMax, item.id), 0)
  // 褰撳墠鏈€澶?ID銆?
  return maxId + 1
}

/** 杩藉姞鎿嶄綔鏃ュ織銆?*/
function appendLog(database: Database, type: string, target: string, detail: string, userId = 1): void {
  const record: OperationLog = {
    id: nextId(database.logs),
    userId,
    type,
    target,
    detail,
    createdAt: new Date().toISOString()
  }
  // 鏂版搷浣滄棩蹇椼€?
  database.logs = [record, ...database.logs].slice(0, 500)
}

/** 杩藉姞鎼滅储鍘嗗彶璁板綍銆?*/
function appendSearchHistory(database: Database, keyword: string, resultType: string, title: string, description: string, userId = 1): void {
  const normalizedKeyword = keyword.trim()
  // 鏍囧噯鍖栨悳绱㈠叧閿瘝銆?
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
  // 鏂版悳绱㈠巻鍙茶褰曘€?
  database.searchHistory = [record, ...database.searchHistory.filter((item) => !(item.userId === record.userId && item.keyword === record.keyword && item.title === record.title))].slice(0, 500)
}

/** 瑙ｆ瀽鎻掍欢閰嶇疆璇锋眰浣撱€?*/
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

/** 鏍囧噯鍖栬嚜瀹氫箟鍛戒护绫诲瀷銆?*/
function normalizeCommandType(commandType: unknown): string {
  const normalizedType = String(commandType || 'open_url')
  // 鏍囧噯鍖栧懡浠ょ被鍨嬨€?
  const allowedTypes = new Set(['open_url', 'open_path', 'open_app', 'open_file', 'script'])
  // 鏀寔鐨勫懡浠ょ被鍨嬨€?
  return allowedTypes.has(normalizedType) ? normalizedType : 'open_url'
}

/** 鍒ゆ柇瀛楃涓叉暟缁勬槸鍚﹀尮閰嶅叧閿瘝銆?*/
function matchKeyword(fields: string[], keyword: string): boolean {
  const normalizedKeyword = keyword.trim().toLowerCase()
  // 鏍囧噯鍖栧叧閿瘝銆?
  if (!normalizedKeyword) {
    return true
  }

  return fields.some((field) => field.toLowerCase().includes(normalizedKeyword))
}

/** 鍒ゆ柇鍓创鏉垮唴瀹规槸鍚︾枒浼兼晱鎰熴€?*/
function isSensitiveClipboardContent(text: string): boolean {
  const sensitivePattern = /(password|passwd|token|secret|authorization|bearer|api[_-]?key|閾惰鍗韬唤璇亅瀵嗙爜|\b\d{16,19}\b|\b\d{17}[\dXx]\b)/i
  // 鏁忔劅鍐呭鍖归厤瑙勫垯銆?
  return sensitivePattern.test(text)
}

/** 鍒ゆ柇褰撳墠鐢ㄦ埛鏄惁寮€鍚壀璐存澘鏁忔劅杩囨护銆?*/
function isClipboardSensitiveFilterEnabled(database: Database, userId: number): boolean {
  const settings = database.userSettingsByUser[String(userId)] || (userId === 1 ? database.userSettings : {})
  // 褰撳墠鐢ㄦ埛璁剧疆銆?
  return settings.clipboardFilterSensitive !== false
}

/** 鐢熸垚鍒嗛〉鍝嶅簲鎴栧吋瀹规暟缁勫搷搴斻€?*/
function toPagedResponse<T>(items: T[], pageValue: unknown, pageSizeValue: unknown): T[] | { items: T[], total: number, page: number, pageSize: number } {
  const page = Number(pageValue || 0)
  // 褰撳墠椤电爜銆?
  const pageSize = Number(pageSizeValue || 0)
  // 姣忛〉鏁伴噺銆?
  if (!page || !pageSize) {
    return items
  }

  const normalizedPage = Math.max(1, page)
  // 鏍囧噯鍖栭〉鐮併€?
  const normalizedPageSize = Math.min(200, Math.max(1, pageSize))
  // 鏍囧噯鍖栨瘡椤垫暟閲忋€?
  const startIndex = (normalizedPage - 1) * normalizedPageSize
  // 鍒嗛〉璧峰涓嬫爣銆?
  return {
    items: items.slice(startIndex, startIndex + normalizedPageSize),
    total: items.length,
    page: normalizedPage,
    pageSize: normalizedPageSize
  }
}

/** 璁＄畻鍏抽敭璇嶅尮閰嶇瓑绾с€?*/
function getKeywordMatchRank(fields: string[], keyword: string): number {
  const normalizedKeyword = keyword.trim().toLowerCase()
  // 鏍囧噯鍖栧叧閿瘝銆?
  if (!normalizedKeyword) {
    return 2
  }

  const normalizedFields = fields.map((field) => field.toLowerCase())
  // 鏍囧噯鍖栧瓧娈点€?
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

/** 鑾峰彇鎼滅储缁撴灉绫诲瀷浼樺厛绾с€?*/
function getSearchTypeRank(type: string): number {
  const rankMap: Record<string, number> = {
    plugin: 0,
    quick_link: 1,
    command: 2,
    history: 3,
    application: 4,
    clipboard: 5
  }
  // 鎼滅储绫诲瀷浼樺厛绾ф槧灏勩€?
  return rankMap[type] ?? 99
}

/** 鎸夋枃妗ｈ鍒欐帓搴忔悳绱㈢粨鏋溿€?*/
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

/** 鍘绘帀鍐呴儴鎺掑簭瀛楁銆?*/
function toPublicSearchResult(item: SearchResultItem) {
  return {
    type: item.type,
    title: item.title,
    description: item.description,
    action: item.action,
    value: item.value
  }
}

/** 鑾峰彇璇锋眰瀵瑰簲鐨勮璇佺敤鎴?ID銆?*/
function getRequestUserId(request: Request): number {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 褰撳墠璁よ瘉鐢ㄦ埛銆?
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
app.post('/api/auth/register', async (request, response) => {
  const credentials = assertAuthCredentials(request.body || {})
  // 注册凭据校验结果。
  if (typeof credentials === 'string') {
    response.status(400).json({ code: 400, message: credentials, data: null })
    return
  }
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const existsUser = database.users.some((item) => item.username === credentials.username)
  if (existsUser) {
    response.status(409).json({ code: 409, message: 'Username already exists', data: null })
    return
  }
  // 鐢ㄦ埛鍚嶆槸鍚﹀凡瀛樺湪銆?
  
  const existsEmail = request.body.email ? database.users.some((item) => item.email === request.body.email) : false
  // 閭鏄惁宸插瓨鍦ㄣ€?

  if (existsEmail) {
    response.status(409).json({ code: 409, message: 'Email already exists', data: null })
    return
  }

  const password = await bcrypt.hash(credentials.password, 10)
  // 鍔犲瘑鍚庣殑瀵嗙爜銆?
  const user: User = {
    id: nextId(database.users),
    username: credentials.username,
    password,
    nickname: request.body.nickname || credentials.username,
    avatar: request.body.avatar,
    email: request.body.email,
    status: 1
  }
  // 鏂版敞鍐岀敤鎴枫€?
  database.users.push(user)
  appendLog(database, 'auth', user.username, '娉ㄥ唽', user.id)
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
  // 褰撳墠鏁版嵁搴撱€?
  const user = database.users.find((item) => item.username === credentials.username)
  // 鍖归厤鍒扮殑鐢ㄦ埛銆?
  if (!user || !(await bcrypt.compare(credentials.password, user.password))) {
    response.status(401).json({ code: 401, message: '鐢ㄦ埛鍚嶆垨瀵嗙爜閿欒', data: null })
    return
  }

  if (user.status === 0) {
    response.status(403).json({ code: 403, message: 'Account disabled', data: null })
    return
  }

  const token = jwt.sign({ id: user.id, username: user.username }, jwtSecret, { expiresIn: '7d' })
  // 鐧诲綍浠ょ墝銆?
  user.lastLoginTime = new Date().toISOString()
  appendLog(database, 'auth', user.username, '鐧诲綍', user.id)
  await writeDatabase(database)
  response.json(ok({ token, userInfo: toUserProfile(user) }, '鐧诲綍鎴愬姛'))
})

app.get('/api/user/profile', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 褰撳墠璁よ瘉鐢ㄦ埛銆?
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  response.json(ok(toUserProfile(user)))
})

app.put('/api/user/profile', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 褰撳墠璁よ瘉鐢ㄦ埛銆?
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const existsEmail = request.body.email ? database.users.some((item) => item.id !== user.id && item.email === request.body.email) : false
  // 閭鏄惁宸茶鍏朵粬鐢ㄦ埛浣跨敤銆?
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
  appendLog(database, 'auth', user.username, '淇敼鐢ㄦ埛璧勬枡', user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile(database.users.find((item) => item.id === user.id) || user), '淇敼鎴愬姛'))
})
app.put('/api/user/password', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 褰撳墠璁よ瘉鐢ㄦ埛銆?
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const matched = await bcrypt.compare(request.body.oldPassword || '', user.password)
  // 鍘熷瘑鐮佹槸鍚﹀尮閰嶃€?
  if (!matched) {
    response.status(400).json({ code: 400, message: 'Old password is incorrect', data: null })
    return
  }

  const password = await bcrypt.hash(request.body.newPassword, 10)
  // 鏂板瘑鐮佸搱甯屻€?
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  database.users = database.users.map((item) => item.id === user.id ? { ...item, password } : item)
  appendLog(database, 'auth', user.username, '淇敼瀵嗙爜', user.id)
  await writeDatabase(database)
  response.json(ok(true, '淇敼鎴愬姛'))
})

app.get('/api/user/settings', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 褰撳墠璁よ瘉鐢ㄦ埛銆?
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  response.json(ok(database.userSettingsByUser[String(user.id)] || (user.id === 1 ? database.userSettings : {}) || {}))
})

app.put('/api/user/settings', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 褰撳墠璁よ瘉鐢ㄦ埛銆?
  if (!user) {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }

  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const settings = request.body.settings || request.body || {}
  // 寰呬繚瀛樿缃€?
  database.userSettingsByUser[String(user.id)] = settings
  if (user.id === 1) {
    database.userSettings = settings
  }

  appendLog(database, 'settings', 'user_settings', '淇濆瓨鐢ㄦ埛璁剧疆', user.id)
  await writeDatabase(database)
  response.json(ok(settings, '淇濆瓨鎴愬姛'))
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
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const keyword = String(request.query.keyword || '')
  // 鏌ヨ鍏抽敭璇嶃€?
  const category = String(request.query.category || '')
  // 鏌ヨ鍒嗙被銆?
  const items = database.quickLinks.filter((item) => {
    const categoryMatched = !category || item.category === category
    // 鍒嗙被鏄惁鍖归厤銆?
    return belongsToUser(item, userId) && item.status === 1 && categoryMatched && matchKeyword([item.title, item.url, item.keywords, item.category], keyword)
  }).sort((firstItem, secondItem) => firstItem.sortOrder - secondItem.sortOrder)
  // 鏌ヨ缁撴灉銆?
  response.json(ok(items))
})

app.post('/api/quick-links', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const item: QuickLink = {
    id: nextId(database.quickLinks),
    userId,
    title: request.body.title,
    url: request.body.url,
    icon: request.body.icon,
    keywords: request.body.keywords || '',
    category: request.body.category || '榛樿',
    sortOrder: Number(request.body.sortOrder ?? database.quickLinks.filter((link) => belongsToUser(link, userId)).length),
    openCount: 0,
    favorite: Boolean(request.body.favorite),
    status: 1,
    createdAt: new Date().toISOString()
  }
  // 鏂板揩鎹风綉椤点€?
  database.quickLinks.push(item)
  appendLog(database, 'quick_link', item.title, '鏂板蹇嵎缃戦〉', userId)
  await writeDatabase(database)
  response.json(ok(item))
})

app.put('/api/quick-links/:id', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 蹇嵎缃戦〉 ID銆?
  database.quickLinks = database.quickLinks.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, ...request.body, userId, sortOrder: Number(request.body.sortOrder ?? item.sortOrder), favorite: Boolean(request.body.favorite ?? item.favorite), status: Number(request.body.status ?? item.status) } : item)
  appendLog(database, 'quick_link', String(id), '缂栬緫蹇嵎缃戦〉', userId)
  await writeDatabase(database)
  response.json(ok(database.quickLinks.find((item) => item.id === id && belongsToUser(item, userId))))
})

app.delete('/api/quick-links/:id', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 蹇嵎缃戦〉 ID銆?
  database.quickLinks = database.quickLinks.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, status: 0 } : item)
  appendLog(database, 'quick_link', String(id), '鍒犻櫎蹇嵎缃戦〉', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/quick-links/:id/open', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 蹇嵎缃戦〉 ID銆?
  database.quickLinks = database.quickLinks.map((item) => item.id === id && belongsToUser(item, userId) && item.status === 1 ? { ...item, openCount: item.openCount + 1 } : item)
  appendLog(database, 'quick_link', String(id), '鎵撳紑蹇嵎缃戦〉', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.get('/api/plugins', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  response.json(ok(withUserPluginConfigs(database, database.plugins.filter((plugin) => isPluginVisibleToUser(plugin, userId)), userId)))
})

app.post('/api/plugins', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const existsPlugin = database.plugins.some((plugin) => plugin.code === request.body.code)
  // 鎻掍欢缂栫爜鏄惁宸插瓨鍦ㄣ€?
  if (existsPlugin) {
    response.status(409).json({ code: 409, message: 'Plugin code already exists', data: null })
    return
  }

  const pluginType = request.body.pluginType === 'remote' ? 'remote' : 'local'
  // 鏍囧噯鍖栧悗鐨勬彃浠剁被鍨嬨€?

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
  // 鏂版彃浠惰褰曘€?
  database.plugins.push(plugin)
  database.userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
  setUserPluginConfig(database, userId, plugin.id, normalizePluginConfig(plugin.config))
  setPluginEnabled(database, plugin.id, true, userId)
  appendLog(database, 'plugin', plugin.code, '鏂板鎻掍欢', userId)
  await writeDatabase(database)
  response.json(ok(plugin))
})

app.get('/api/user/plugins', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const userPluginMap = new Map(database.userPlugins.filter((item) => item.userId === userId).map((item) => [item.pluginId, item]))
  // 鐢ㄦ埛鎻掍欢鐘舵€佹槧灏勩€?
  const plugins = database.plugins
    .filter((plugin) => isPluginVisibleToUser(plugin, userId))
    .filter((plugin) => userPluginMap.get(plugin.id)?.isEnabled ?? plugin.enabled)
    .sort((firstPlugin, secondPlugin) => (userPluginMap.get(firstPlugin.id)?.sortOrder || 0) - (userPluginMap.get(secondPlugin.id)?.sortOrder || 0))
  // 褰撳墠鐢ㄦ埛宸插惎鐢ㄦ彃浠躲€?
  response.json(ok(withUserPluginConfigs(database, plugins, userId)))
})

app.post('/api/user/plugins/:pluginId/enable', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.pluginId)
  // 鎻掍欢 ID銆?
  if (!database.plugins.some((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  setPluginEnabled(database, id, true, userId)
  appendLog(database, 'plugin', String(id), '鍚敤鎻掍欢', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/user/plugins/:pluginId/disable', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.pluginId)
  // 鎻掍欢 ID銆?
  if (!database.plugins.some((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  setPluginEnabled(database, id, false, userId)
  appendLog(database, 'plugin', String(id), '绂佺敤鎻掍欢', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/plugins/:pluginId/settings', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.pluginId)
  // 鎻掍欢 ID銆?
  if (!database.plugins.some((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  const config = parsePluginConfig(request.body)
  // 鎻掍欢閰嶇疆瀵硅薄銆?
  setUserPluginConfig(database, userId, id, config)
  appendLog(database, 'plugin', String(id), '淇濆瓨鎻掍欢閰嶇疆', userId)
  await writeDatabase(database)
  response.json(ok(withUserPluginConfigs(database, database.plugins.filter((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId)), userId)[0]))
})

app.delete('/api/plugins/:pluginId', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.pluginId)
  // 鎻掍欢 ID銆?
  const targetPlugin = database.plugins.find((plugin) => plugin.id === id && isPluginVisibleToUser(plugin, userId))
  // 寰呭垹闄ゆ彃浠躲€?
  if (!targetPlugin) {
    response.status(404).json({ code: 404, message: 'Plugin not found', data: null })
    return
  }

  if (targetPlugin.pluginType === 'builtin') {
    response.status(400).json({ code: 400, message: '鍐呯疆鎻掍欢涓嶅彲鍒犻櫎', data: null })
    return
  }

  database.plugins = database.plugins.filter((plugin) => plugin.id !== id)
  database.userPlugins = database.userPlugins.filter((item) => database.plugins.some((plugin) => plugin.id === item.pluginId))
  for (const pluginConfigs of Object.values(database.userPluginConfigs)) {
    delete pluginConfigs[String(id)]
  }
  appendLog(database, 'plugin', String(id), '鍒犻櫎鏈湴鎻掍欢', userId)
  await writeDatabase(database)
  response.json(ok(true))
})
app.get('/api/clipboard', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const keyword = String(request.query.keyword || '')
  // 鏌ヨ鍏抽敭璇嶃€?
  const items = database.clipboard.filter((item) => belongsToUser(item, userId) && matchKeyword([item.content, item.sourceApp], keyword))
  // 鏌ヨ缁撴灉銆?
  response.json(ok(toPagedResponse(items, request.query.page, request.query.pageSize)))
})

app.post('/api/clipboard', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const content = String(request.body.content || '')
  // 鍓创鏉垮唴瀹广€?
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
  // 鏂板壀璐存澘璁板綍銆?
  database.clipboard.unshift(item)
  appendLog(database, 'clipboard', String(item.id), 'Create clipboard record', userId)
  await writeDatabase(database)
  response.json(ok(item))
})

app.post('/api/clipboard/:id/favorite', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 鍓创鏉胯褰?ID銆?
  database.clipboard = database.clipboard.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, favorite: !item.favorite } : item)
  appendLog(database, 'clipboard', String(id), 'Favorite clipboard record', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.delete('/api/clipboard/:id', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 鍓创鏉胯褰?ID銆?
  database.clipboard = database.clipboard.filter((item) => item.id !== id || !belongsToUser(item, userId))
  appendLog(database, 'clipboard', String(id), 'Delete clipboard record', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.delete('/api/clipboard', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  database.clipboard = database.clipboard.filter((item) => !belongsToUser(item, userId))
  appendLog(database, 'clipboard', 'all', 'Clear clipboard history', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.get('/api/commands', async (request, response) => {
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  response.json(ok(readDatabase().commands.filter((item) => belongsToUser(item, userId))))
})

app.post('/api/commands', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const item: CommandItem = {
    id: nextId(database.commands),
    userId,
    commandName: request.body.commandName,
    commandKey: request.body.commandKey,
    commandType: normalizeCommandType(request.body.commandType),
    commandValue: request.body.commandValue,
    runCount: 0
  }
  // 鏂拌嚜瀹氫箟鍛戒护銆?
  database.commands.push(item)
  appendLog(database, 'command', item.commandName, 'Create custom command', userId)
  await writeDatabase(database)
  response.json(ok(item))
})

app.put('/api/commands/:id', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 鍛戒护 ID銆?
  database.commands = database.commands.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, ...request.body, commandType: normalizeCommandType(request.body.commandType || item.commandType), userId } : item)
  appendLog(database, 'command', String(id), 'Update custom command', userId)
  await writeDatabase(database)
  response.json(ok(database.commands.find((item) => item.id === id && belongsToUser(item, userId))))
})

app.delete('/api/commands/:id', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 鍛戒护 ID銆?
  database.commands = database.commands.filter((item) => item.id !== id || !belongsToUser(item, userId))
  appendLog(database, 'command', String(id), 'Delete custom command', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.post('/api/commands/:id/run', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const id = Number(request.params.id)
  // 鍛戒护 ID銆?
  const command = database.commands.find((item) => item.id === id && belongsToUser(item, userId))
  // 寰呮墽琛屽懡浠ゃ€?
  if (command?.commandType === 'script') {
    appendLog(database, 'command', String(id), 'Script command blocked', userId)
    await writeDatabase(database)
    response.status(403).json({ code: 403, message: '鑴氭湰鍛戒护闇€瑕佹樉寮忓畨鍏ㄦ巿鏉冿紝褰撳墠鐗堟湰榛樿闃绘鎵ц', data: null })
    return
  }

  database.commands = database.commands.map((item) => item.id === id && belongsToUser(item, userId) ? { ...item, runCount: item.runCount + 1 } : item)
  appendLog(database, 'command', String(id), 'Run custom command', userId)
  await writeDatabase(database)
  response.json(ok(true))
})

app.get('/api/search', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  const keyword = String(request.query.keyword || '')
  // 鏌ヨ鍏抽敭璇嶃€?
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
  // 蹇嵎缃戦〉鎼滅储缁撴灉銆?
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
  // 鎻掍欢鎼滅储缁撴灉銆?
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
  // 鍛戒护鎼滅储缁撴灉銆?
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
  // 鎼滅储鍘嗗彶缁撴灉銆?
  const results = sortSearchResults([...pluginResults, ...linkResults, ...commandResults, ...historyResults]).map(toPublicSearchResult)
  // 鍏ㄩ儴鎼滅储缁撴灉銆?
  const firstResult = results[0]
  // 绗竴鏉℃悳绱㈢粨鏋溿€?
  if (firstResult && keyword.trim()) {
    appendSearchHistory(database, keyword, firstResult.type, firstResult.title, firstResult.description, userId)
    appendLog(database, 'search', keyword, 'Search matched ' + results.length + ' items', userId)
    await writeDatabase(database)
  }

  response.json(ok(results))
})

app.get('/api/search-history', async (request, response) => {
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  response.json(ok(readDatabase().searchHistory.filter((item) => belongsToUser(item, userId))))
})

app.post('/api/search-history', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  appendSearchHistory(database, request.body.keyword || '', request.body.resultType || 'unknown', request.body.title || request.body.keyword || '鎼滅储', request.body.description || '', userId)
  appendLog(database, 'search', request.body.keyword || 'unknown', '鏂板鎼滅储鍘嗗彶', userId)
  await writeDatabase(database)
  response.json(ok(database.searchHistory.filter((item) => belongsToUser(item, userId))))
})

app.delete('/api/search-history', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  database.searchHistory = database.searchHistory.filter((item) => !belongsToUser(item, userId))
  appendLog(database, 'search', 'all', '娓呯┖鎼滅储鍘嗗彶', userId)
  await writeDatabase(database)
  response.json(ok(database.searchHistory.filter((item) => belongsToUser(item, userId))))
})

app.get('/api/logs', async (request, response) => {
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  response.json(ok(readDatabase().logs.filter((item) => belongsToUser(item, userId))))
})

app.delete('/api/logs', async (request, response) => {
  const database = readDatabase()
  // 褰撳墠鏁版嵁搴撱€?
  const userId = getRequestUserId(request)
  // 褰撳墠鐢ㄦ埛 ID銆?
  database.logs = database.logs.filter((item) => !belongsToUser(item, userId))
  await writeDatabase(database)
  response.json(ok(true))
})

app.get('/api/health/db', async (_request, response) => {
  if (!mysqlPool) {
    response.json(ok({ storageMode, connected: false, host: dbHost, port: dbPort, database: dbDatabase }))
    return
  }

  try {
    await mysqlPool.query('SELECT 1')
    response.json(ok({ storageMode, connected: true, host: dbHost, port: dbPort, database: dbDatabase }))
  } catch (error) {
    response.status(500).json({ code: 500, message: error instanceof Error ? error.message : 'database error', data: { storageMode, connected: false } })
  }
})

/** 商店插件功能点。 */
type StoreFeatureItem = { name: string; description: string }
/** 商店剪贴板识别规则。 */
type StoreClipboardRule = {
  name: string
  pattern: string
  example: string
  action: string
  matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color'
  regex?: string
  regexFlags?: string
}
/** 官方商店目录条目（开发者后台上传前先用种子数据）。 */
type StoreCatalogItem = {
  id: string
  name: string
  code: string
  description: string
  author: string
  version: string
  category: string
  downloads: string
  icon: string
  tone: string
  tags: string[]
  builtin?: boolean
  runtime: 'vue' | 'builtin'
  features: StoreFeatureItem[]
  clipboardRules: StoreClipboardRule[]
  packageHint: string
  /** 远程 ESM 入口（安装后异步组件加载）。 */
  entryUrl?: string
  keywords?: string[]
  permissions?: string[]
}

/**
 * 官方商店种子目录。
 * 开发者上传后台就绪前由此提供；entryUrl 相对当前服务根路径。
 */
function getStoreCatalogSeed(request: Request): StoreCatalogItem[] {
  const protocol = request.protocol || 'http'
  // 请求协议。
  const host = request.get('host') || `localhost:${port}`
  // 请求主机。
  const origin = `${protocol}://${host}`
  // 商店资源绝对前缀。
  return [
    {
      id: 'store-encoding',
      name: '编码助手',
      code: 'encoding_assistant',
      description: 'Base64 / URL / Unicode / Hash 等常用编解码与转换工具合集。唤出时可按剪贴板内容自动匹配解码类操作。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '开发工具',
      downloads: '内置',
      icon: '<>',
      tone: 'sky',
      tags: ['开发', '编码', '官方'],
      builtin: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
      keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'],
      features: [
        { name: '日期时间转换', description: '秒/毫秒时间戳与日期时间互转' },
        { name: 'UUID / GUID 生成', description: '一键生成标准唯一标识' },
        { name: 'Hash 摘要', description: 'MD5 / SHA1 / SHA224 / SHA256 / SHA384 / SHA512' },
        { name: 'Base64 编解码', description: 'UTF-8 文本与 Base64 互转' },
        { name: 'URL 编解码', description: 'URI 组件编码与还原' },
        { name: 'Unicode 编解码', description: '\\uXXXX 转义与还原' },
        { name: '进制转换', description: '二进制 / 八进制 / 十进制 / 十六进制' },
        { name: 'HTML 实体编解码', description: '常见实体与文本互转' }
      ],
      clipboardRules: [
        { name: 'Unicode 转义', pattern: '包含 \\uXXXX 形式的转义序列', example: '\\u4e2d\\u6587', action: '填入搜索框，提示 Unicode 解码' },
        { name: 'HTML 实体', pattern: '包含 &#...; 或 &amp; / &lt; / &gt; 等实体', example: '&lt;div&gt;hello&lt;/div&gt;', action: '填入搜索框，提示 HTML 实体解码' },
        { name: 'URL 编码', pattern: '包含 %XX 百分号编码', example: '%E4%B8%AD%E6%96%87', action: '填入搜索框，提示 URL 解码' },
        { name: 'Base64', pattern: '长度 ≥ 8 且为 4 的倍数的 Base64 文本', example: 'aGVsbG8=', action: '填入搜索框，提示 Base64 解码' }
      ]
    },
    {
      id: 'store-json',
      name: 'JSON',
      code: 'json_toolbox',
      description: '官方远程 Vue 插件：粘贴自动格式化，支持美化、压缩与校验。',
      author: 'AToolBox Official',
      version: '1.0.1',
      category: '开发工具',
      downloads: '官方',
      icon: '{}',
      tone: 'violet',
      tags: ['JSON', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue ESM · 异步组件安装',
      entryUrl: `${origin}/plugins/demo-json-toolbox/index.js`,
      keywords: ['json', 'format', 'pretty', 'compress', 'JSON'],
      permissions: ['clipboard:write'],
      features: [
        { name: '粘贴自动格式化', description: '粘贴到输入框时自动美化后填入' },
        { name: 'JSON 美化', description: '缩进格式化，便于阅读' },
        { name: 'JSON 压缩', description: '去除空白，减小体积' },
        { name: '语法校验', description: '显示解析错误信息' }
      ],
      clipboardRules: [
        {
          name: 'JSON 对象/数组',
          pattern: '以 { 或 [ 开头，且可被 JSON.parse 解析',
          example: '{"id":1,"name":"demo"}',
          action: '唤出后填入搜索并提示打开 JSON',
          matchType: 'json'
        }
      ]
    }
  ]
}

/** 商店目录列表（公开，无需登录）。 */
app.get('/api/store/plugins', (request, response) => {
  const keyword = String(request.query.keyword || '').trim().toLowerCase()
  // 搜索词。
  const category = String(request.query.category || '').trim()
  // 分类过滤。
  let items = getStoreCatalogSeed(request)
  // 种子目录。
  if (category && category !== '全部' && category !== '已安装') {
    items = items.filter((item) => item.category === category)
  }
  if (keyword) {
    items = items.filter((item) => [item.name, item.description, item.author, item.code, item.packageHint, ...(item.tags || [])].join(' ').toLowerCase().includes(keyword))
  }
  response.json(ok(items))
})

/** 商店插件详情（公开）。 */
app.get('/api/store/plugins/:code', (request, response) => {
  const code = String(request.params.code || '').trim()
  // 插件编码。
  const item = getStoreCatalogSeed(request).find((entry) => entry.code === code)
  // 目录项。
  if (!item) {
    response.status(404).json({ code: 404, message: 'Store plugin not found', data: null })
    return
  }
  response.json(ok(item))
})

// Unauthorized error handler for getRequestUserId failures.
app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
  if (error instanceof Error && error.message === 'Unauthorized') {
    response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
    return
  }
  next(error)
})

initializeStorage().then(() => {
  app.listen(port, () => {
    console.log('AToolBox server running at http://localhost:' + port + ', storage=' + storageMode)
  })
})




