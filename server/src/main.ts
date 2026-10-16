import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import cors from 'cors'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import dotenv from 'dotenv'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { closeSync, createWriteStream, existsSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { getDataDir, getDb, initDb, isDbReady } from './db'
import type { DbClient, DbConnection } from './db'
import { buildInClause, buildInsert, quoteIdentifier, upsert } from './db/sql'
import { ensureSchema } from './db/schema'
import { dropColumn, dropTable, dropUniqueIndexOn, listTables } from './db/introspect'
import { canManageAdmins, isStoreAdmin, isStoreDeveloper, isStoreFounder, registerStoreRoutes, seedOfficialStorePlugins, seedStoreCategories } from './store'
import {
  ADMIN_PERMISSION_DEFINITIONS,
  ADMIN_PERMISSION_KEYS,
  DEFAULT_ADMIN_PERMISSIONS,
  normalizeAdminPermissions,
  resolveAdminPermissions,
  type AdminPermission
} from './admin-permissions'
import {
  BackupBusyError,
  createBackup,
  deleteBackup,
  getBackupDir,
  getBackupRetention,
  listBackups,
  readBackupManifest,
  resolveBackupPath
} from './backup'
import {
  applyPendingRestore,
  cancelRestore,
  getPendingRestore,
  getPendingRestoreDir,
  stageRestore,
  warnLegacyPackagesDir,
  type AppliedRestore
} from './restore'
import {
  findOccupancy,
  listDeletedUsers,
  purgeUser,
  reserveNextUserId,
  restoreUser,
  softDeleteUser
} from './users'
import {
  appendLoginLog,
  clearOperationLogs,
  countLoginLogs,
  countOperationLogs,
  countRecentLoginFailures,
  listOperationLogTypes,
  queryLoginLogs,
  queryOperationLogs
} from './audit'
import {
  consumeEmailVerificationCode,
  getEmailCodePolicy,
  isEmailSendingConfigured,
  issueEmailVerificationCode,
  normalizeEmail,
  resetEmailConfigCache,
  sendTestMail,
  validateEmail
} from './email'
import { startScheduler } from './scheduler'
import { ensureAppReleaseLatestSelections, registerAppReleaseRoutes } from './app-releases'
import { readDeveloperGuide, seedDeveloperGuide, updateDeveloperGuide } from './developer-guide'
import {
  DeveloperApplicationError,
  countApplicationsByStatus,
  createApplication,
  findApplicationById,
  listApplications,
  normalizeApplicationInput,
  readLatestApplication,
  reviewApplication
} from './developer-applications'
import { countPendingFeedback } from './feedback'
import { registerFeedbackRoutes } from './feedback-routes'
import { registerClientLogRoutes } from './client-log-reports'
import { migrateAiChatProviders, registerAiChatRoutes } from './ai-chat'
import { registerAiTranslateRoutes } from './ai-translate'
import { registerAiVideoRoutes } from './ai-video'
import { registerSqliteAdminRoutes } from './sqlite-admin'
import { buildRobotsTxt, buildSitemapXml } from './site-seo'
import {
  consumeCaptchaTicket,
  isLoginCaptchaEnabled,
  issueSliderCaptcha,
  verifySliderCaptcha,
  type SliderCaptchaChallenge
} from './captcha'
import {
  ENV_ONLY_KEYS,
  SETTING_DEFINITIONS,
  getSettingBoolean,
  getSettingList,
  getSettingNumber,
  getSettingString,
  hasDbOverride,
  hasEnvValue,
  isFounderOnlySetting,
  isSettingsOverrideDisabled,
  loadSystemSettings,
  readSitePublicSettings,
  resolveSetting,
  saveSystemSettings,
  settingPermissionOf
} from './settings'

/**
 * 按 APP_ENV / NODE_ENV 挑选 .env 文件并加载。
 *
 * 顺序即优先级：dotenv 从不覆盖已存在的键，所以先加载的赢。
 *   1. server/.env.<env>  —— 本档专属，pnpm dev:server 走 development
 *   2. server/.env        —— 不分环境的本机覆盖，历史行为，保留
 *   3. <cwd>/.env         —— 仓库根，docker compose 那份
 * 真实进程环境变量（含 docker compose 注入的）优先级最高，上面三个都盖不掉它。
 *
 * 路径以 __dirname 为基准而非 process.cwd()：源码模式（tsx watch src/main.ts，cwd=server/）
 * 与构建产物（node server/dist/main.js，cwd=仓库根）的启动目录不同，
 * 用 cwd 会让两种模式读到不同的文件。dist/ 与 src/ 都在 server/ 下一层，向上一级即 server/。
 *
 * 选档只看 APP_ENV / NODE_ENV 的进程环境值，不看文件内容——文件里的 NODE_ENV 得先加载才能读到，
 * 拿它反过来决定加载哪个文件会绕成一个环。未设置时按 development：
 * 本地跑源码是最常见的情形，误读到生产配置的代价远大于反过来。
 */
function loadEnvFiles(): void {
  const serverDir = join(__dirname, '..')
  // server/ 目录，源码模式与 dist 模式都成立。
  const mode = (process.env.APP_ENV || process.env.NODE_ENV || 'development').trim()
  // 当前环境档名。
  const candidates = [join(serverDir, `.env.${mode}`), join(serverDir, '.env'), join(process.cwd(), '.env')]
  // 候选文件，靠前的优先。cwd 落在 server/ 时第三项与第二项是同一个文件，去重后再加载。
  const loaded: string[] = []
  // 实际加载到的文件，用于启动日志。
  for (const file of new Set(candidates)) {
    // 先判存在再加载：dotenv 对缺失文件会打一行 ENOENT 提示，而这里缺文件是正常情况
    // （多数部署只有其中一两个），不该在启动日志里留下看着像故障的噪音。
    if (!existsSync(file)) continue
    dotenv.config({ path: file, quiet: true })
    loaded.push(relative(process.cwd(), file) || file)
  }
  console.log(loaded.length ? `[env] ${mode} 档，已加载 ${loaded.join(' → ')}（靠前的优先）` : `[env] ${mode} 档，未找到任何 .env 文件，全部取进程环境变量`)
}

loadEnvFiles()

/**
 * 用户角色。
 * - `user`：普通用户，只能用插件。
 * - `developer`：可创建草稿 / 上传插件包 / 送审，但不能发布。
 * - `admin`：可发布与驳回，并可增删 user / developer 角色。
 * - `founder`：系统创始人，全库唯一，是管理员的超集，也是唯一能授予 / 回收 admin 的库内角色。
 *
 * 创始人只在首次播种或旧库迁移时产生，任何接口都不提供授予入口，本人也不可被改角色或禁用。
 * 否则「唯一最高权限」会退化成管理员之间可以互相顶掉的位置，和 admin 就没有区别了。
 *
 * 权限来源只有库里这一列，没有环境变量之类的旁路，所以读代码时不必再去对照别处。
 */
type UserRole = 'user' | 'developer' | 'admin' | 'founder'

/** 把库里的任意值收敛到合法角色，未知值一律降级为最小权限。 */
function normalizeUserRole(raw: unknown): UserRole {
  const value = String(raw || '').trim().toLowerCase()
  return value === 'founder' || value === 'admin' || value === 'developer' ? value : 'user'
}

type User = {
  id: number
  username: string
  password: string
  nickname: string
  avatar?: string
  email?: string
  status: number
  role: UserRole
  adminPermissions?: AdminPermission[] | null
  lastLoginTime?: string
  /** 注册时间。库里由 users.created_at 的默认值写入，此后不可变（upsert 的 update 列表不含它）。 */
  createdAt?: string
  /**
   * 该账号每日可用的平台 AI 次数。
   *
   * 三态：null / undefined 不额外限制（改由各模型自己的次数说话），-1 不限量，>=0 是这个账号自己的上限。
   */
  aiChatDailyLimit?: number | null
  /**
   * 该账号每日可用的 AI翻译次数。三态与 aiChatDailyLimit 同口径。
   *
   * 与对话分开一列，是因为它们是**两笔独立额度**：给某人放开对话不该连带放开翻译。
   */
  aiTranslateDailyLimit?: number | null
}
type AuthPayload = {
  id: number
  username: string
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

type OperationLog = {
  id: number
  userId: number
  type: string
  target: string
  detail: string
  /** 发起该操作的来源 IP。由 appendLog 从请求作用域里取，历史日志为空串。 */
  ip?: string
  createdAt: string
}

/** 概览页使用的商店插件摘要。 */
type DashboardPlugin = {
  code: string
  name: string
  icon: string
  version: string
  author: string
  status: string
  downloadCount: number
  featured: boolean
  official: boolean
  updatedAt: string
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

type PluginConfigValue = string | number | boolean

type PluginConfigSnapshot = Record<string, PluginConfigValue>

type UserPluginConfigs = Record<string, Record<string, PluginConfigSnapshot>>

type Database = {
  users: User[]
  plugins: Plugin[]
  userPlugins: UserPluginItem[]
  logs: OperationLog[]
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
const trustProxyHopsFromEnv = Number(process.env.TRUST_PROXY_HOPS || 0)
// 启动时环境变量里的反向代理层数，仅用于建库前的早期请求；生效值以 applyTrustProxy() 为准。
if (trustProxyHopsFromEnv > 0) {
  app.set('trust proxy', trustProxyHopsFromEnv)
}

/**
 * 把当前生效的反向代理层数应用到 express。
 *
 * trust proxy 是 app 级设置而非中间件，改配置后必须重新 set 一次才生效。
 * 传 false 而不是 0：express 对数字 0 的处理是「信任 0 跳」，语义上等价，
 * 但 false 是它文档里明确的「完全不信任」写法，不依赖对边界值的推断。
 */
function applyTrustProxy(): void {
  const hops = getSettingNumber('TRUST_PROXY_HOPS')
  // 当前生效的层数。
  app.set('trust proxy', hops > 0 ? hops : false)
}

if (isProduction && !getSettingList('CORS_ORIGINS').length) {
  console.warn('[security] 未配置 CORS_ORIGINS，将拒绝所有带 Origin 的跨域请求；桌面客户端不受影响。')
}

// 图床地址与令牌一律在调用点读（见 getImageBedUrl / getImageBedToken），
// 不在这里固化成常量——后台改完要能立刻生效，不必重启。

/** 图床根地址，去掉尾部斜杠。 */
function getImageBedUrl(): string {
  return getSettingString('IMAGE_BED_URL').replace(/\/+$/, '')
}

/** 图床 API Token（仅服务端使用，禁止下发到客户端）。 */
function getImageBedToken(): string {
  return getSettingString('IMAGE_BED_TOKEN')
}

const dbConnectRetries = Number(process.env.DB_CONNECT_RETRIES || 1)
// 数据库初始化重试次数。
const dbConnectRetryDelay = Number(process.env.DB_CONNECT_RETRY_DELAY_MS || 2000)
// 数据库初始化重试间隔毫秒数。
// 连接参数（DB_CLIENT / DB_HOST / DB_SQLITE_FILE 等）统一由 src/db/index.ts 解析。
const snapshotStore = new AsyncLocalStorage<RequestScope>()
// 请求作用域的数据快照。多个请求并发时各自持有独立快照，互不覆盖。
const defaultDatabase: Database = {
  users: [],
  plugins: [
    { id: 1, name: '编码助手', code: 'encoding_assistant', description: '编码、解码、哈希与常用格式转换', keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'], enabled: true, pluginType: 'builtin', version: '1.0.0', author: 'system' }
  ],
  userPlugins: [],
  logs: [],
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
  database.logs = database.logs.map((item) => ({ ...item, userId: item.userId || 1 }))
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
    const allowlist = getSettingList('CORS_ORIGINS')
    // 当前生效的白名单。每次请求都重读，后台改完立刻生效。
    if (allowlist.includes(normalized) || (!allowlist.length && !isProduction)) {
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
const rateWindows = new Map<string, RateWindow>()
// 限流计数表：单实例内存态，多实例部署时应换成 Redis 或交给网关。

/**
 * 创建固定窗口限流中间件。
 * 单进程内存实现：本服务当前是单实例部署，够用；扩到多副本后需要外部计数器，否则每个副本各放行一份额度。
 *
 * 配额与窗口在**每次请求**时读，不在创建中间件时固化：后台调完限流要立刻生效。
 * 已经开着的窗口不会被追溯——改小配额只影响下一个窗口，这是固定窗口算法的固有行为，
 * 不额外补偿，否则改配置会连带把当前在线的人一起弹掉。
 */
function createRateLimiter(scope: string, maxKey: string) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (getSettingBoolean('RATE_LIMIT_DISABLED')) {
      next()
      return
    }

    const max = getSettingNumber(maxKey)
    // 本窗口允许的请求数。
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
      rateWindows.set(key, { count: 1, resetAt: now + getSettingNumber('RATE_LIMIT_WINDOW_MS') })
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

app.use('/api', createRateLimiter('api', 'API_RATE_LIMIT_MAX'))
app.use('/api/auth', createRateLimiter('auth', 'AUTH_RATE_LIMIT_MAX'))
app.use('/api/admin/auth', createRateLimiter('auth', 'AUTH_RATE_LIMIT_MAX'))

/**
 * 每个 API 请求前从数据库重新加载数据快照，并绑定到该请求的异步作用域。
 * 数据库是唯一数据源，进程内不保留跨请求的陈旧状态——否则外部改动（如清库）在重启前不会生效。
 */
app.use('/api', (request: Request, _response: Response, next: NextFunction) => {
  // 只放行不需要业务快照的探活、公开站点配置和 SEO 文本接口。
  // 注意别在这里加宽前缀——漏进来的路由拿不到快照，readDatabase() 会抛错并被吞成 401。
  if (request.path.startsWith('/health') || request.path.startsWith('/base-features') || request.path.startsWith('/app/site') || request.path.startsWith('/app/robots.txt') || request.path.startsWith('/app/sitemap.xml')) {
    next()
    return
  }

  /** 读取快照；表缺失时自愈重建一次再重试。 */
  const load = async (allowRepair: boolean): Promise<RequestScope> => {
    try {
      return await loadRequestScope(request)
    } catch (error) {
      // 表缺失时自愈一次：外部清库、并发建库竞态都可能导致，重建后重试。
      if (allowRepair && isMissingTableError(error)) {
        console.warn('[db] 检测到表缺失，重新建表后重试：' + (error as Error).message)
        await ensureSchema(getDb())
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

/**
 * 根据请求头解析当前登录用户。
 *
 * 停用与删除在这里立刻生效，而不是等 token 自然过期——签发时是 7 天期，
 * 「点了停用但对方还能用一周」不叫停用。
 *
 * 停用要显式判 status；删除则不必判：readDatabaseSnapshot 的用户查询带
 * `WHERE deleted_at IS NULL`，软删除的账号根本不在这份快照里，find 自然落空。
 * 这条依赖写在这里，是因为哪天有人把那个过滤条件去掉，回归会先炸在鉴权上，
 * 而不是等到某个已删账号被发现还能正常调接口。
 */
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
    const user = database.users.find((item) => item.id === payload.id && item.username === payload.username) || null
    // 令牌对应的账号，已删除的查不到。
    if (!user || user.status === 0) return null
    return user
  } catch {
    return null
  }
}

/** 校验接口请求是否携带有效 JWT。*/
function requireAuthenticatedRequest(request: Request, response: Response, next: NextFunction): void {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return
  }
  ;(request as Request & { authUser?: User }).authUser = user
  next()
}

/**
 * 生成用户公开资料。
 *
 * isAdmin / isDeveloper 是服务端根据库内角色计算出的实际身份。
 * 这几个字段与服务端闸门共用 isStoreFounder / isStoreAdmin / isStoreDeveloper / canManageAdmins，
 * 口径不会漂。canManageAdmins 单独给出来，是因为它不等于 isAdmin：普通管理员看得到用户列表，
 * 但只有创始人能改动管理员角色，界面要据此隐藏选项而不是等接口报 403。
 * 注意它们只用于决定界面展示什么，真正的准入判断始终在服务端。
 */
function toUserProfile(user: User) {
  const adminPermissions = resolveAdminPermissions(user, isStoreAdmin(user))
  // 当前账号实际生效的后台权限。
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    email: user.email || null,
    avatar: user.avatar || null,
    status: user.status ?? 1,
    role: normalizeUserRole(user.role),
    isFounder: isStoreFounder(user),
    isAdmin: isStoreAdmin(user),
    isDeveloper: isStoreDeveloper(user),
    canManageAdmins: canManageAdmins(user),
    adminPermissions,
    // AI 每日次数：null 不额外限制，-1 不限量。后台的用户列表与编辑弹窗都要读它。
    aiChatDailyLimit: user.aiChatDailyLimit === undefined ? null : user.aiChatDailyLimit,
    // 翻译每日次数：与上面同口径，但另一笔账。
    aiTranslateDailyLimit: user.aiTranslateDailyLimit === undefined ? null : user.aiTranslateDailyLimit,
    lastLoginTime: user.lastLoginTime || null,
    createdAt: user.createdAt || null
  }
}

/** 判断账号是否具备后台入口资格。 */
function canAccessAdminPortal(user: User): boolean {
  const role = normalizeUserRole(user.role)
  // 当前账号的规范化角色。
  return role === 'founder' || role === 'admin' || role === 'developer'
}

/** 生成权限配置页使用的管理员摘要。 */
function toPermissionAdmin(user: User) {
  const permissions = resolveAdminPermissions(user, isStoreAdmin(user))
  // 当前管理员实际生效的权限。
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    role: normalizeUserRole(user.role),
    permissions,
    usesDefault: user.adminPermissions == null,
    isFounder: isStoreFounder(user)
  }
}

/** 读取当前请求周期内的数据库快照。 */
function readDatabase(): Database {
  return requireRequestScope().database
}

/**
 * 写入快照并增量持久化到数据库。
 *
 * scope 只在启动期由调用方显式传入：那时候还没有任何请求，requireRequestScope() 拿不到东西
 * （它读的是 AsyncLocalStorage，抛的是「请求未进入数据快照作用域」）。平时的调用点不传，
 * 走请求作用域。
 */
async function writeDatabase(database: Database, scope?: RequestScope): Promise<void> {
  const target = scope || requireRequestScope()
  // 目标作用域。
  normalizeOwnedData(database)
  database.userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
  database.plugins = applyUserPluginStates(database.plugins, database.userPlugins)
  target.database = database
  await persistDatabase(target)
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

/**
 * 生成随机初始密码。
 *
 * base64url 去掉容易读错的字符，剩下的取 16 位——熵约 90 bit，
 * 抄写到密码管理器一次就够用，之后应立刻改掉。
 */
function generateInitialPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  // 去掉了 I/l/1 与 O/0 这类肉眼易混的字符。
  const bytes = randomBytes(32)
  // 随机字节。
  let password = ''
  // 生成中的密码。
  for (let index = 0; index < 16; index += 1) {
    password += alphabet[bytes[index] % alphabet.length]
  }
  return password
}

/**
 * 播种系统创始人账号。
 *
 * 存在的意义：全新部署时库里一个用户都没有，而 /api/admin/* 与商店发布接口都要管理员身份，
 * 没有这一步就只能先注册（依赖 SMTP 配好）再手工改库，等于把首次上线卡在两个外部条件上。
 *
 * 播种出来的是 founder 而不是 admin：创始人是全库唯一、不可被他人改动的最高权限，
 * 后续所有管理员都由它授予。接口层没有任何授予 founder 的入口，这里是唯一的产生处
 * （另一处是 migrateFounderRole 对旧库的一次性提升）。
 *
 * 密码来源按优先级：
 *   1. ADMIN_PASSWORD 环境变量——运维显式指定，开发生产都认。
 *   2. 非生产环境——固定弱口令 admin123456，本地调试省事。
 *   3. 生产环境——随机生成，只在创建那一次打印到启动日志。
 *
 * 生产环境刻意不给固定默认口令：服务是裸端口暴露在公网的，而管理员能发布插件，
 * 也就是向所有客户端下发可执行代码。人尽皆知的默认密码在这里等于把这条链路敞开。
 *
 * 幂等：库里已有创始人就整个跳过，因此重启不会重置任何人的密码。
 */
async function seedFounderUser(db: DbClient): Promise<void> {
  if (String(process.env.ADMIN_SEED_ENABLED || '').trim().toLowerCase() === 'false') return

  const founders = await db.query<{ id: number }>("SELECT id FROM users WHERE role = 'founder' LIMIT 1")
  // 库内已有的创始人。
  if (founders.length) return

  const username = String(process.env.ADMIN_USERNAME || 'admin').trim() || 'admin'
  // 创始人用户名。

  // 同名用户已存在：只提权，绝不覆盖密码——否则把某个普通用户的号顶掉了。
  const sameName = await db.query<{ id: number }>('SELECT id FROM users WHERE username = ? LIMIT 1', [username])
  // 同名用户。
  if (sameName.length) {
    await db.exec("UPDATE users SET role = 'founder' WHERE id = ?", [sameName[0].id])
    console.log(`[admin] 已有用户 ${username}（uid ${sameName[0].id}）被设为系统创始人，密码保持不变。`)
    return
  }

  const envPassword = String(process.env.ADMIN_PASSWORD || '')
  // 环境变量指定的密码。
  const password = envPassword || (isProduction ? generateInitialPassword() : 'admin123456')
  // 最终使用的明文密码。
  const generated = !envPassword
  // 是否为本函数生成（决定要不要把明文打进日志）。

  const email = normalizeEmail(process.env.ADMIN_EMAIL || 'admin@toolzen.local')
  // 创始人邮箱。
  const emailTaken = await db.query<{ id: number }>('SELECT id FROM users WHERE email = ? LIMIT 1', [email])
  // 邮箱是否已被占用（users.email 上有唯一索引，撞了会让启动直接失败）。

  const row = buildInsert('users', {
    username,
    password: await bcrypt.hash(password, 10),
    nickname: '系统创始人',
    email: emailTaken.length ? null : email,
    status: 1,
    role: 'founder'
  })
  // 待插入的创始人行。SQLite 的 id 是 AUTOINCREMENT，交给库分配。
  const result = await db.exec(row.sql, row.params)
  // 插入结果，insertId 即新创始人的 uid。

  const lines = [
    '',
    '  ============================================================',
    '   已创建系统创始人账号',
    '  ------------------------------------------------------------',
    '   后台路径：/admin（由统一前端站点提供）',
    `   用户名：${username}`,
    `   密码：${generated ? password : '（由 ADMIN_PASSWORD 指定）'}`,
    `   用户 ID：${result.insertId}`,
    '  ------------------------------------------------------------',
    '   创始人是全系统唯一的最高权限账号，可在后台授予 / 回收管理员。',
    generated && !isProduction
      ? '   这是开发环境的固定弱口令，公网部署前务必改掉。'
      : '   此密码只打印这一次，请立即登录后台修改。',
    '  ============================================================',
    ''
  ]
  // 启动横幅：这是运维唯一一次看到明文密码的机会，做得显眼一些。
  console.log(lines.join('\n'))
}

/**
 * 旧库迁移：把既有管理员中的一个提升为系统创始人。
 *
 * founder 角色是后加的，此前部署的库里只有若干 role = 'admin'。直接放着不管的话，
 * 这些库永远没有创始人，也就没人能再授予管理员（canManageAdmins 只认 founder）。
 *
 * 人选按「谁最像最初那个管理员」取：先认 ADMIN_USERNAME（默认 admin，即播种时创建的那个），
 * 取不到再退到 id 最小的管理员。其余管理员保持 admin 不变。
 *
 * 幂等：已有创始人就跳过；库里一个管理员都没有时什么也不做，交给 seedFounderUser 播种。
 */
async function migrateFounderRole(db: DbClient): Promise<void> {
  const founders = await db.query<{ id: number }>("SELECT id FROM users WHERE role = 'founder' LIMIT 1")
  // 库内已有的创始人。
  if (founders.length) return

  const username = String(process.env.ADMIN_USERNAME || 'admin').trim() || 'admin'
  // 首选提升的用户名。
  const named = await db.query<{ id: number; username: string }>("SELECT id, username FROM users WHERE username = ? AND role = 'admin' LIMIT 1", [username])
  // 同名的既有管理员。
  const candidate = named.length
    ? named[0]
    : (await db.query<{ id: number; username: string }>("SELECT id, username FROM users WHERE role = 'admin' ORDER BY id LIMIT 1"))[0]
  // 最终被提升的管理员。
  if (!candidate) return

  await db.exec("UPDATE users SET role = 'founder' WHERE id = ?", [candidate.id])
  console.log(`[admin] 迁移：管理员 ${candidate.username}（uid ${candidate.id}）已提升为系统创始人，其余管理员保持不变。`)
}

/**
 * 建立 role = 'founder' 的部分唯一索引，从库层面兜住「创始人只有一个」。
 *
 * 应用层已经不给任何授予 founder 的入口，这条索引是第二道闸：将来多一条写 role 的路径、
 * 或者有人直接改库，也只会撞索引报错，而不是悄悄多出第二个创始人。
 * 用部分索引（WHERE role = 'founder'）是因为 admin / developer / user 本来就允许重复。
 */
async function ensureFounderUniqueIndex(db: DbClient): Promise<void> {
  await db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_uk_founder ON users (role) WHERE role = 'founder'")
}

/** 初始化数据库连接并建表。*/
async function initializeDatabase(): Promise<void> {
  const db = await initDb()
  // 数据库客户端。
  await ensureSchema(db)
  // 建表 + 增量迁移（幂等）。
  await ensureAppReleaseLatestSelections(db)
  // 旧发布记录兼容迁移：每个平台与架构补齐唯一的显式最新版本。
  await dropColumn(db, 'store_plugins', 'platform')
  // platform 字段已废弃：插件不再声明支持平台，商店也不再展示。
  await dropTable(db, 'quick_links')
  // 快捷网页功能已下线：连表带数据一起清掉，旧库不再残留。
  await dropTable(db, 'search_histories')
  // 服务端搜索历史功能已下线：清理旧库遗留表及其历史数据。
  await dropTable(db, 'custom_commands')
  // 自定义命令功能已下线：清理旧库遗留表及其历史数据。
  await dropTable(db, 'clipboard_histories')
  // 服务端剪贴板历史功能已下线：清理旧库遗留表及其历史数据。
  await dropTable(db, 'user_settings')
  // 客户端设置回归纯本地：快捷键、主题、透明度这些只描述这一台机器上的偏好，
  // 存到服务端只会在多设备之间互相覆盖，客户端也不再上传，连表带数据一起清掉。
  await dropUniqueIndexOn(db, 'ai_chat_usage', ['user_id', 'usage_date'])
  // AI 用量表改为按模型计数，旧的 (用户, 日期) 唯一索引会拦住同一天的第二个模型，必须删掉。
  // SQLite 不支持 ALTER INDEX，只能先删旧的、再让 ensureSchema 建新的那条四列索引
  // （它在上面已经跑过了，两条索引此刻并存，删掉旧的正好）。
  // 按列认而不是按名字认：真名带表名前缀，写死字符串曾经在这里静默落空过一次。
  await seedStoreCategories(db)
  // 商店分类种子：首次部署灌入内置四类，之后完全由后台「插件分类」页维护。
  await seedOfficialStorePlugins(db)
  // 官方插件种子入库：元数据以代码内种子为准，保留库内下载量等运行时数据。
  await seedDeveloperGuide(db)
  // 首次部署写入内置插件开发指南，管理员发布过的正文保持不变。
  await migrateFounderRole(db)
  // 旧库迁移：把既有管理员中的一个提升为创始人。必须排在唯一索引之前——
  // 旧库可能有多个 admin，先建索引再迁移没问题，但反过来更直观：先收敛出唯一创始人，再上锁。
  await ensureFounderUniqueIndex(db)
  // 创始人唯一性的库层兜底。
  const tables = await listTables(db)
  // 建表结果。
  console.log(`[db] ${db.describe()} 建表完成，共 ${tables.length} 张表`)
  const overrideCount = await loadSystemSettings(db)
  // 库内生效的配置覆盖条数。
  if (isSettingsOverrideDisabled()) {
    console.warn('[settings] SYSTEM_SETTINGS_DISABLED=true，库内配置覆盖已整体停用，一切按环境变量生效')
  } else if (overrideCount > 0) {
    console.log(`[settings] 已载入 ${overrideCount} 项后台配置覆盖，未覆盖的项按环境变量生效`)
  }
  applyTrustProxy()
  // 代理层数以载入后的生效值为准，覆盖启动早期按环境变量设的那一次。
  await migrateAiChatProviders(db)
  // 「AI 对话」的平台服务商从单套配置改成列表：把旧的那一套搬成第一条记录。
  // 必须排在 loadSystemSettings 之后——它要读的正是刚载入的那几个旧配置项。
  await seedFounderUser(db)
  // 创始人播种：放在最后，创建横幅才不会被后续建表日志冲掉。
}

/** 从数据库读取完整数据快照。 */
async function readDatabaseSnapshot(): Promise<Database> {
  const db = getDb()
  // 当前数据库客户端。
  // 软删除的账号不进快照：进来了就等于没删——列表、鉴权、统计全都走这一份数据。
  // 回收站与恢复因此看不到它们，那两条路由必须自己走直接 SQL。
  const userRows = await db.query<any>('SELECT * FROM users WHERE deleted_at IS NULL ORDER BY id ASC')
  const pluginRows = await db.query<any>('SELECT * FROM plugins ORDER BY id ASC')
  const pluginSettingRows = await db.query<any>('SELECT * FROM plugin_settings ORDER BY user_id ASC, plugin_id ASC, id ASC')
  const userPluginRows = await db.query<any>('SELECT * FROM user_plugins ORDER BY sort_order ASC, id ASC')
  const logRows = await db.query<any>('SELECT * FROM operation_logs ORDER BY id DESC LIMIT 500')
  // 数据库查询结果集合。
  const users = (userRows as any[]).map((row) => ({
    id: Number(row.id),
    username: row.username,
    password: row.password,
    nickname: row.nickname || row.username,
    avatar: row.avatar || undefined,
    email: row.email || undefined,
    status: Number(row.status ?? 1),
    role: normalizeUserRole(row.role),
    adminPermissions: row.admin_permissions_json == null
      ? undefined
      : normalizeAdminPermissions(parseJsonValue<unknown>(row.admin_permissions_json, [])),
    lastLoginTime: row.last_login_time ? toIsoString(row.last_login_time) : undefined,
    createdAt: row.created_at ? toIsoString(row.created_at) : undefined,
    aiChatDailyLimit: row.ai_chat_daily_limit == null ? null : Number(row.ai_chat_daily_limit),
    aiTranslateDailyLimit: row.ai_translate_daily_limit == null ? null : Number(row.ai_translate_daily_limit)
  }))
  // 用户数据。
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
  const logs = (logRows as any[]).map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id || 1),
    type: row.log_type,
    target: row.target,
    detail: row.detail || '',
    ip: row.ip || '',
    createdAt: toIsoString(row.created_at)
  }))
  // 操作日志数据。
  const mergedDatabase = normalizeOwnedData({ ...defaultDatabase, users, userPluginConfigs, plugins: applyUserPluginStates(mergedPlugins, userPlugins), userPlugins, logs })
  // 合并后的数据库快照。
  return {
    ...mergedDatabase,
    plugins: mergedDatabase.plugins.length ? mergedDatabase.plugins : applyUserPluginStates(defaultDatabase.plugins, normalizeUserPlugins(defaultDatabase.plugins, [], users)),
    userPlugins: mergedDatabase.userPlugins.length ? mergedDatabase.userPlugins : normalizeUserPlugins(defaultDatabase.plugins, [], users)
  }
}

/**
 * 请求作用域快照：一次请求从数据库读到的数据 + 读取时的主键基线。
 * 放在 AsyncLocalStorage 里而不是模块级变量，否则并发请求会互相覆盖对方的快照，
 * 导致 A 请求的写回把 B 请求读到的数据当成自己的状态一起持久化。
 */
type RequestScope = {
  database: Database
  baseline: SnapshotBaseline
  /** 发起本次请求的来源 IP 链，写日志时用。 */
  ip: string
  /** 客户端 User-Agent，已截到 255 字符。 */
  userAgent: string
}

/**
 * 规范化请求地址，将 IPv4 映射的 IPv6 表示转换为普通 IPv4。
 */
function normalizeRequestIp(value: unknown): string {
  return String(value || '')
    .trim()
    .replace(/^\[([^\]]+)]$/, '$1')
    .replace(/^::ffff:(?=\d{1,3}(?:\.\d{1,3}){3}$)/i, '')
}

/**
 * 收集 Express 按 trust proxy 解析后的来源地址链，并追加直接连接地址后去重。
 */
function collectRequestIps(request?: Request): string {
  if (!request) return ''
  const candidates = [request.ip, ...(request.ips || []), request.socket.remoteAddress]
  // 经 trust proxy 解析的来源地址与直接连接地址。
  const normalized = candidates.map(normalizeRequestIp).filter(Boolean)
  // 清理映射前缀与空值后的地址。
  return [...new Map(normalized.map((address) => [address.toLowerCase(), address])).values()].join(',')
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

/**
 * 从数据库读一份新的请求作用域快照，并记下这次请求的来源。
 *
 * IP 与 UA 挂在快照上而不是逐个传给 appendLog：那个函数有近三十处调用点，
 * 挨个加参数会把「记来源」这件事摊成三十处几乎相同的改动，漏一处还看不出来。
 * 挂在这里则只有一个入口，所有走 /api 的日志自动带上来源。
 *
 * request 可缺省：启动时的那次自检写入（initializeStorage）并不来自任何请求，
 * 那种情况下来源留空即可。
 */
async function loadRequestScope(request?: Request): Promise<RequestScope> {
  const database = await readDatabaseSnapshot()
  // 最新数据快照。
  return {
    database,
    baseline: captureBaseline(database),
    // request.ip / request.ips 已经按 trust proxy 的层数解析过（见 TRUST_PROXY_HOPS），
    // 不直接读取 X-Forwarded-For，避免客户端伪造来源地址。
    ip: collectRequestIps(request),
    userAgent: String(request?.headers['user-agent'] || '').slice(0, 255)
  }
}

/** 快照基线：记录读取快照时各表存在的主键，写回时据此判断哪些行是被本次请求删掉的。 */
type SnapshotBaseline = {
  users: Set<number>
  plugins: Set<number>
  pluginSettings: Set<string>
  userPlugins: Set<number>
  logs: Set<number>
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
    plugins: new Set(database.plugins.map((item) => item.id)),
    pluginSettings: new Set(collectPluginSettingKeys(database)),
    userPlugins: new Set(database.userPlugins.map((item) => item.id)),
    logs: new Set(database.logs.map((item) => item.id))
  }
}

/**
 * 删除「基线里有、当前快照里没有」的行。
 * 只删本次请求确实删掉的记录，不碰其他进程新增的行。
 * windowLimit 用于按「最新 N 条」读取的表：快照满员时，滑出窗口的旧行属于读取范围之外，
 * 而非被删除，不应清理——否则历史会被永久压在 N 条以内。
 */
async function deleteRemovedRows(
  connection: DbConnection,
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
  const condition = buildInClause(keyColumn, removed)
  // IN 条件，占位符按方言通用写法展开。
  await connection.exec(`DELETE FROM ${quoteIdentifier(table)} WHERE ${condition.sql}`, condition.params)
}

/**
 * 将数据快照增量写回数据库：存在则更新、不存在则插入，并删除本次请求移除的行。
 * 不再整表清空重灌——那会抹掉并发进程写入的数据，也会把超出快照条数上限的历史记录一并删除。
 */
async function persistDatabase(scope: RequestScope): Promise<void> {
  if (!isDbReady()) {
    return
  }

  const database = scope.database
  // 待写回的数据快照。
  const baseline = scope.baseline
  // 读取快照时的主键基线，用于判断删除。
  const db = getDb()
  // 当前数据库客户端。
  try {
    await db.transaction(async (connection) => {
      for (const user of database.users) {
        await upsert(
          connection,
          'users',
          {
            id: user.id,
            username: user.username,
            password: user.password,
            nickname: user.nickname,
            avatar: user.avatar || null,
            email: user.email || null,
            status: user.status ?? 1,
            role: normalizeUserRole(user.role),
            admin_permissions_json: user.adminPermissions == null ? null : JSON.stringify(normalizeAdminPermissions(user.adminPermissions)),
            last_login_time: user.lastLoginTime ? new Date(user.lastLoginTime) : null,
            // 三态：null 不额外限制、-1 不限量、>=0 是这个账号自己的上限。
            ai_chat_daily_limit: user.aiChatDailyLimit == null ? null : Math.trunc(user.aiChatDailyLimit),
            ai_translate_daily_limit: user.aiTranslateDailyLimit == null ? null : Math.trunc(user.aiTranslateDailyLimit)
          },
          {
            // deleted_at 刻意不在 update 名单里，也不在写入列里：软删除只由 users.ts 的直接 SQL 改动。
            // 列进来的话，任何一个「先取快照、后写回」的并发请求都会把别人刚打上的删除标记刷回 NULL，
            // 被删的账号就这么自己活回来了——写回时它还在这份快照的 users 数组里。
            conflicts: [['id'], ['username'], ['email']],
            update: ['username', 'password', 'nickname', 'avatar', 'email', 'status', 'role', 'admin_permissions_json', 'last_login_time', 'ai_chat_daily_limit', 'ai_translate_daily_limit']
          }
        )
      }
      await deleteRemovedRows(connection, 'users', 'id', baseline.users, new Set(database.users.map((item) => item.id)))

      const userPlugins = normalizeUserPlugins(database.plugins, database.userPlugins, database.users)
      // 标准化后的用户插件状态。
      for (const plugin of database.plugins) {
        await upsert(
          connection,
          'plugins',
          {
            id: plugin.id,
            user_id: plugin.userId || null,
            name: plugin.name,
            code: plugin.code,
            description: plugin.description,
            keywords: JSON.stringify(plugin.keywords),
            enabled: plugin.enabled ? 1 : 0,
            plugin_type: plugin.pluginType || 'builtin',
            entry: plugin.entry || null,
            icon: plugin.icon || null,
            version: plugin.version || '1.0.0',
            author: plugin.author || null,
            permissions_json: JSON.stringify(plugin.permissions || []),
            config_json: JSON.stringify(plugin.config || {})
          },
          {
            conflicts: [['id'], ['code']],
            update: ['user_id', 'name', 'description', 'keywords', 'enabled', 'plugin_type', 'entry', 'icon', 'version', 'author', 'permissions_json', 'config_json']
          }
        )
      }
      await deleteRemovedRows(connection, 'plugins', 'id', baseline.plugins, new Set(database.plugins.map((item) => item.id)))

      for (const [userId, pluginConfigs] of Object.entries(database.userPluginConfigs || {})) {
        for (const [pluginId, config] of Object.entries(pluginConfigs || {})) {
          for (const [settingKey, settingValue] of Object.entries(config || {})) {
            await upsert(
              connection,
              'plugin_settings',
              {
                user_id: Number(userId),
                plugin_id: Number(pluginId),
                setting_key: settingKey,
                setting_value: JSON.stringify(settingValue),
                value_type: typeof settingValue
              },
              { conflicts: [['user_id', 'plugin_id', 'setting_key']], update: ['setting_value', 'value_type'] }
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
        await connection.exec('DELETE FROM plugin_settings WHERE user_id = ? AND plugin_id = ? AND setting_key = ?', [Number(userId), Number(pluginId), settingKeyParts.join(':')])
      }

      for (const item of userPlugins) {
        await upsert(
          connection,
          'user_plugins',
          {
            id: item.id,
            user_id: item.userId,
            plugin_id: item.pluginId,
            is_enabled: item.isEnabled ? 1 : 0,
            sort_order: item.sortOrder,
            install_time: new Date(item.installTime),
            updated_at: new Date(item.updatedAt)
          },
          { conflicts: [['id'], ['user_id', 'plugin_id']], update: ['is_enabled', 'sort_order', 'updated_at'] }
        )
      }
      await deleteRemovedRows(connection, 'user_plugins', 'id', baseline.userPlugins, new Set(userPlugins.map((item) => item.id)))

      for (const log of database.logs) {
        await upsert(
          connection,
          'operation_logs',
          {
            id: log.id,
            user_id: log.userId,
            log_type: log.type,
            target: log.target,
            detail: log.detail,
            ip: log.ip || null,
            created_at: new Date(log.createdAt)
          },
          { conflicts: [['id']], update: ['log_type', 'target', 'detail', 'ip'] }
        )
      }
      await deleteRemovedRows(connection, 'operation_logs', 'id', baseline.logs, new Set(database.logs.map((item) => item.id)), { windowLimit: 500 })
    })

    scope.baseline = captureBaseline(database)
    // 写入成功后基线前移，保证同一请求内的多次写入行为正确。
  } catch (error) {
    console.error('[db] 写入失败已回滚：' + (error instanceof Error ? error.message : String(error)))
    throw error
  }
}

/** 等待指定毫秒数。*/
function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

/**
 * SQLite 打不开库时的错误特征。
 * 本地文件库没有网络层，失败集中在文件权限、磁盘、库被独占、原生模块缺失几类，
 * 这些重试若干次后可能自行恢复（例如另一进程正持锁）。
 */
const DB_OPEN_ERROR_CODES = new Set([
  'SQLITE_CANTOPEN',
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'SQLITE_PROTOCOL',
  'SQLITE_IOERR',
  'SQLITE_READONLY',
  'SQLITE_NOTADB',
  'SQLITE_CORRUPT',
  'SQLITE_FULL',
  'SQLITE_PERM',
  'EACCES',
  'EPERM',
  'EBUSY',
  'ENOENT',
  'EROFS',
  'ENOSPC'
])

/** 判断错误是否为「表不存在」。 */
function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  // 错误文案。
  return /no such table/i.test(message)
}

/** 判断错误是否属于「库打不开」（而非打开之后的 SQL / 数据错误）。 */
function isDatabaseConnectionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && DB_OPEN_ERROR_CODES.has(code)) {
    return true
  }
  // 原生模块加载失败与包装后丢失 code 的情况，退回按 message 匹配。
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/SQLite 驱动加载失败|better-sqlite3/i.test(message)) return true
  return Array.from(DB_OPEN_ERROR_CODES).some((item) => message.includes(item))
}

/** 初始化存储层：连接数据库，失败则终止进程。 */
/**
 * 本次启动实际应用过的还原。
 *
 * 记在这里是因为时间差：还原发生在库打开**之前**，那时候既没有数据库连接也没有内存快照，
 * 写不进审计流水；等快照载入之后再回头把这条记录补上。补记进的是**还原之后**的那个库，
 * 语义上也正是想要的——「这个库里发生过一次还原」这件事属于新库。
 */
let appliedRestoreOnBoot: AppliedRestore | null = null

/**
 * 把本次启动应用过的还原补记进审计流水。没有还原时什么都不做。
 *
 * 必须显式带上 scope：还原发生在库打开**之前**，那时候既没有请求也不在数据快照作用域里，
 * readDatabase() / writeDatabase() 那套拿不到东西（会抛「请求未进入数据快照作用域」）。
 * 补记进的是**还原之后**的那个库，语义上也正是想要的——「这个库里发生过一次还原」属于新库。
 */
async function logAppliedRestore(scope: RequestScope): Promise<void> {
  const applied = appliedRestoreOnBoot
  // 待补记的还原。
  if (!applied) return
  appliedRestoreOnBoot = null

  appendLog(
    scope.database,
    'admin',
    'db_restore',
    `启动时应用了还原 ${applied.sourceName}（由 ${applied.requestedBy.username} 提交，换掉 ${applied.packageCount} 个插件包目录，原数据存底于 ${applied.rollbackDir}）`,
    applied.requestedBy.id
  )
  await writeDatabase(scope.database, scope)
}

async function initializeStorage(): Promise<void> {
  warnLegacyPackagesDir()
  // 插件包目录若还留在旧位置，先说一句——不然表现为「插件包全没了」，比文件放错地方更难查。

  appliedRestoreOnBoot = await applyPendingRestore()
  // 还原必须排在 initializeDatabase() 之前：initDb() 一开库，换文件就没意义了，
  // 而且这个进程里还常驻着一份数据库快照，它会用旧快照继续往新文件上写。
  // 应用失败会抛出，启动中止——宁可不启动，也不要带着半截状态对外服务。

  let lastError: unknown = null
  // 最近一次数据库初始化错误。
  const retries = Math.max(1, dbConnectRetries)
  // 标准化重试次数。
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await initializeDatabase()
      const scope = await loadRequestScope()
      // 启动期的数据快照作用域，补记还原流水时要复用它。
      await persistDatabase(scope)
      await logAppliedRestore(scope)
      // 快照就绪之后才能补记还原这条流水。
      return
    } catch (error) {
      lastError = error

      // 建连之后的错误（SQL 语法、字段类型、约束冲突等）重试也不会变好，
      // 且与"数据库不可达"是两类问题，必须原样抛出，避免误报成连接失败。
      if (!isDatabaseConnectionError(error)) {
        throw error
      }

      if (attempt < retries) {
        console.warn(`数据库暂不可用，重试 ${attempt}/${retries}：`, error instanceof Error ? error.message : error)
        await wait(dbConnectRetryDelay)
      }
    }
  }

  exitOnDatabaseFailure(lastError instanceof Error ? lastError.message : String(lastError))
}

/** 当前数据库连接目标描述（不含密码）。 */
function describeDatabaseTarget(): string {
  return isDbReady() ? getDb().describe() : '（数据库尚未初始化）'
}

/** 数据库不可用时终止启动：本服务没有降级存储。 */
function exitOnDatabaseFailure(reason: string): never {
  console.error('')
  console.error('[fatal] ======================================================================')
  console.error('[fatal] 无法打开数据库，服务终止。本服务不提供降级存储。')
  console.error('[fatal] 库文件：' + describeDatabaseTarget())
  console.error('[fatal] 原因：' + reason)
  console.error('[fatal] 排查：确认库文件所在目录可写、磁盘未满、文件未被其他进程独占；')
  console.error('[fatal]       自定义路径见 DB_SQLITE_FILE / DATA_DIR。')
  console.error('[fatal]       原生模块报错时重装依赖：pnpm rebuild better-sqlite3。')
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

/**
 * 追加操作日志。
 *
 * 来源 IP 从请求作用域里取，调用点不必关心。取不到（比如启动播种阶段调用）就留空，
 * 不报错——记不到来源总比因此写不进日志好。
 *
 * 仍保留内存数组截到 500 条：这个数组只是本次请求的写回缓冲，写库靠 persistDatabase 的
 * 增量 upsert，截断不会丢库里的历史行。后台读日志走的是 audit.ts 的直接 SQL，不受它限制。
 */
function appendLog(database: Database, type: string, target: string, detail: string, userId = 1): void {
  const record: OperationLog = {
    id: nextId(database.logs),
    userId,
    type,
    target,
    detail,
    ip: snapshotStore.getStore()?.ip || '',
    createdAt: new Date().toISOString()
  }
  // 新操作日志。
  database.logs = [record, ...database.logs].slice(0, 500)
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

/** 判断字符串数组是否匹配关键词。*/
function matchKeyword(fields: string[], keyword: string): boolean {
  const normalizedKeyword = keyword.trim().toLowerCase()
  // 标准化关键词。
  if (!normalizedKeyword) {
    return true
  }

  return fields.some((field) => field.toLowerCase().includes(normalizedKeyword))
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
    history: 1,
    application: 2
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
 * 取得数据库客户端；缺客户端说明启动流程有问题。
 */
function requireDbClient(): DbClient {
  return getDb()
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

  const result = await issueEmailVerificationCode(requireDbClient(), email)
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
  // 占用检查走库而不是快照：快照按 deleted_at IS NULL 过滤，回收站里那些账号在这看不见，
  // 但它们仍占着 uk_username / uk_email。只查快照的话这里会放行，一路走到 upsert 才撞上
  // 唯一索引，冒出来的是一句 SQLITE_CONSTRAINT 和 500。
  const occupancy = await findOccupancy(requireDbClient(), credentials.username, email)
  // 用户名 / 邮箱的占用情况，含已删除的账号。
  if (occupancy) {
    // 注册这条路上的邮箱撞车要引导去登录，与后台建号的文案不同，所以这里覆写一次。
    const message = occupancy.field === 'email' && occupancy.message === '该邮箱已被其他账号使用'
      ? '该邮箱已注册，请直接登录'
      : occupancy.message
    // 提示文案。
    response.status(409).json({ code: 409, message, data: null })
    return
  }

  // 校验放在建号之前：验证码不通过就不该在库里留下任何痕迹。
  const codeError = await consumeEmailVerificationCode(requireDbClient(), email, (request.body || {}).emailCode)
  // 邮箱验证码校验结果。
  if (codeError) {
    response.status(codeError.status).json({ code: codeError.status, message: codeError.message, data: null })
    return
  }

  const password = await bcrypt.hash(credentials.password, 10)
  // 加密后的密码。
  const user: User = {
    id: await reserveNextUserId(requireDbClient()),
    username: credentials.username,
    password,
    nickname: request.body.nickname || credentials.username,
    // 头像不在注册阶段设置：留空由客户端渲染默认占位头像，用户可在个人中心自行上传。
    email,
    status: 1,
    // 注册一律给最小权限。管理员只能由创始人在后台授予，
    // 不做「首个注册用户自动提升为管理员」——公开注册的部署里那等于把后台送给最快的人。
    role: 'user',
    // 与库里 created_at 的默认值同义。这里显式写一份，否则本次响应的 createdAt 是 null，
    // 要等下一次快照重载才补上——后台「新增用户趋势」会缺当天这一笔。
    createdAt: new Date().toISOString()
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
  const origin = requireRequestScope()
  // 本次请求的来源，登录日志要记 IP 与 UA。
  const attempted = String((request.body || {}).username || '').trim().slice(0, 50)
  // 用户输入的用户名原值：格式非法时 credentials 是错误串，这里仍要留痕。

  if (typeof credentials === 'string') {
    await appendLoginLog(requireDbClient(), {
      username: attempted,
      success: false,
      reason: credentials,
      ip: origin.ip,
      userAgent: origin.userAgent
    })
    response.status(400).json({ code: 400, message: credentials, data: null })
    return
  }
  const database = readDatabase()
  // 当前数据库。快照已按 deleted_at IS NULL 过滤，软删除的账号在这里查不到，登录自然失败。
  const user = database.users.find((item) => item.username === credentials.username)
  // 匹配到的用户。
  if (!user || !(await bcrypt.compare(credentials.password, user.password))) {
    // 响应文案对两种情况保持一致，不给撞库的人做用户名枚举；
    // 日志里则分开记——审计要看得出对方是在猜名字还是在爆一个已知账号的密码。
    await appendLoginLog(requireDbClient(), {
      userId: user?.id ?? null,
      username: credentials.username,
      success: false,
      reason: user ? '密码错误' : '用户不存在或已删除',
      ip: origin.ip,
      userAgent: origin.userAgent
    })
    response.status(401).json({ code: 401, message: '用户名或密码错误', data: null })
    return
  }

  if (user.status === 0) {
    await appendLoginLog(requireDbClient(), {
      userId: user.id,
      username: user.username,
      success: false,
      reason: '账号已停用',
      ip: origin.ip,
      userAgent: origin.userAgent
    })
    response.status(403).json({ code: 403, message: 'Account disabled', data: null })
    return
  }

  const token = jwt.sign({ id: user.id, username: user.username }, jwtSecret, { expiresIn: '7d' })
  // 登录令牌。
  user.lastLoginTime = new Date().toISOString()
  appendLog(database, 'auth', user.username, '登录', user.id)
  await appendLoginLog(requireDbClient(), {
    userId: user.id,
    username: user.username,
    success: true,
    ip: origin.ip,
    userAgent: origin.userAgent
  })
  await writeDatabase(database)
  response.json(ok({ token, userInfo: toUserProfile(user) }, '登录成功'))
})

/**
 * 后台登录滑块验证码：出一题。
 *
 * 关闭时也照常回包，只带 enabled: false，前端据此隐藏滑块、不再发判题请求——
 * 登录页只有这一个探配置的入口，专门开一个接口给「是否启用」这种小事不值当。
 */
app.get('/api/admin/auth/captcha', async (_request, response) => {
  const origin = requireRequestScope()
  // 本次请求来源，用于把题绑到发起者身上。
  if (!isLoginCaptchaEnabled()) {
    response.json(ok({ enabled: false } as Partial<SliderCaptchaChallenge> & { enabled: boolean }))
    return
  }
  response.json(ok({ enabled: true, ...issueSliderCaptcha(origin.ip) }))
})

/**
 * 后台登录滑块验证码：判题，通过则签发一次性通行票。
 *
 * 判题本身不记登录日志：它还没有身份可言，记了只会刷屏。账要记在登录接口上，
 * 票没核销掉或核销失败都在那里记一条。
 */
app.post('/api/admin/auth/captcha/verify', async (request, response) => {
  const origin = requireRequestScope()
  // 本次请求来源。
  const result = verifySliderCaptcha((request.body || {}) as { id?: unknown; x?: unknown; duration?: unknown; points?: unknown }, origin.ip)
  if (!result.ok) {
    response.status(400).json({ code: 400, message: result.message, data: null })
    return
  }
  response.json(ok({ token: result.token, expiresIn: result.expiresIn }))
})

/**
 * 后台专用登录入口。
 *
 * 账号密码校验与客户端登录保持一致，但只向创始人、管理员和开发者签发后台会话。
 * 普通用户即使拥有有效的客户端账号，也不能进入后台外壳。
 *
 * 开启滑块验证码（LOGIN_CAPTCHA_ENABLED，默认开）时，请求体里必须带一张
 * 未用过的通行票——来自 /api/admin/auth/captcha 判题通过后的 token。
 */
app.post('/api/admin/auth/login', async (request, response) => {
  const credentials = assertAuthCredentials(request.body || {})
  // 登录凭据校验结果。
  const origin = requireRequestScope()
  // 本次请求来源，用于后台登录审计。
  const attempted = String((request.body || {}).username || '').trim().slice(0, 50)
  // 用户输入的用户名原值。

  if (isLoginCaptchaEnabled()) {
    const ticketError = consumeCaptchaTicket((request.body || {}).captchaToken, origin.ip)
    // 通行票核销结果，null 表示通过。
    if (ticketError) {
      await appendLoginLog(requireDbClient(), {
        username: attempted,
        success: false,
        reason: ticketError,
        ip: origin.ip,
        userAgent: origin.userAgent
      })
      response.status(400).json({ code: 400, message: ticketError, data: null })
      return
    }
  }

  if (typeof credentials === 'string') {
    await appendLoginLog(requireDbClient(), {
      username: attempted,
      success: false,
      reason: credentials,
      ip: origin.ip,
      userAgent: origin.userAgent
    })
    response.status(400).json({ code: 400, message: credentials, data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库快照。
  const user = database.users.find((item) => item.username === credentials.username)
  // 与用户名匹配的账号。
  if (!user || !(await bcrypt.compare(credentials.password, user.password))) {
    await appendLoginLog(requireDbClient(), {
      userId: user?.id ?? null,
      username: credentials.username,
      success: false,
      reason: user ? '密码错误' : '用户不存在或已删除',
      ip: origin.ip,
      userAgent: origin.userAgent
    })
    response.status(401).json({ code: 401, message: '用户名或密码错误', data: null })
    return
  }

  if (user.status === 0) {
    await appendLoginLog(requireDbClient(), {
      userId: user.id,
      username: user.username,
      success: false,
      reason: '账号已停用',
      ip: origin.ip,
      userAgent: origin.userAgent
    })
    response.status(403).json({ code: 403, message: '账号已停用', data: null })
    return
  }

  if (!canAccessAdminPortal(user)) {
    await appendLoginLog(requireDbClient(), {
      userId: user.id,
      username: user.username,
      success: false,
      reason: '无后台访问权限',
      ip: origin.ip,
      userAgent: origin.userAgent
    })
    response.status(403).json({ code: 403, message: '当前账号没有后台访问权限', data: null })
    return
  }

  const token = jwt.sign({ id: user.id, username: user.username }, jwtSecret, { expiresIn: '7d' })
  // 后台会话令牌。
  user.lastLoginTime = new Date().toISOString()
  appendLog(database, 'auth', user.username, '登录后台', user.id)
  await appendLoginLog(requireDbClient(), {
    userId: user.id,
    username: user.username,
    success: true,
    ip: origin.ip,
    userAgent: origin.userAgent
  })
  await writeDatabase(database)
  response.json(ok({ token, userInfo: toUserProfile(user) }, '登录成功'))
})

/** 恢复后台会话，并在角色被回收后立即拒绝继续访问后台。 */
app.get('/api/admin/auth/profile', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前后台令牌对应的账号。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return
  }
  if (!canAccessAdminPortal(user)) {
    response.status(403).json({ code: 403, message: '当前账号没有后台访问权限', data: null })
    return
  }
  response.json(ok(toUserProfile(user)))
})

/** 后台账号读取当前发布的插件开发指南。 */
app.get('/api/admin/developer-guide', async (request, response) => {
  const user = requireAdminPortalUser(request, response)
  // 当前具备后台入口资格的账号。
  if (!user) return

  const guide = await readDeveloperGuide(getDb())
  // 当前发布的指南记录。
  response.json(ok({ ...guide, canEdit: hasAdminPermission(user, 'developer-guide.manage') }))
})

/** 管理员发布新的插件开发指南 Markdown 正文。 */
app.put('/api/admin/developer-guide', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'developer-guide.manage')
  // 当前具备指南管理权限的管理员。
  if (!admin) return

  const body = (request.body || {}) as { content?: unknown }
  // 请求体。
  if (typeof body.content !== 'string') {
    response.status(400).json({ code: 400, message: '指南内容必须是 Markdown 文本', data: null })
    return
  }
  const content = body.content.replace(/\r\n/g, '\n')
  // 统一换行后的指南正文。
  if (!content.trim()) {
    response.status(400).json({ code: 400, message: '指南内容不能为空', data: null })
    return
  }
  if (content.length > 200_000) {
    response.status(400).json({ code: 400, message: '指南内容不能超过 20 万字符', data: null })
    return
  }

  const guide = await updateDeveloperGuide(getDb(), content, admin.id)
  // 保存后的指南记录。
  const database = readDatabase()
  // 当前数据库快照。
  appendLog(database, 'developer_guide', '插件开发指南', `更新开发指南（${content.length} 字符）`, admin.id)
  await writeDatabase(database)
  response.json(ok({ ...guide, canEdit: true }, '开发指南已发布'))
})

/** 把申请模块的业务错误转成 HTTP 响应；非业务错误交回上层。 */
function respondApplicationError(response: Response, caught: unknown): void {
  if (caught instanceof DeveloperApplicationError) {
    response.status(caught.status).json({ code: caught.status, message: caught.message, data: null })
    return
  }
  console.error('[developer-application]', caught)
  response.status(500).json({ code: 500, message: '开发者申请处理失败', data: null })
}

/**
 * 用户读取自己最近一次插件开发者申请。
 *
 * 一并回传当前角色：客户端要靠它决定个人中心显示「申请插件开发者」还是「开发者专区」，
 * 单看申请记录判断不出来——管理员授予的开发者身份不会留下任何申请记录。
 */
app.get('/api/user/developer-application', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return
  }

  try {
    const application = await readLatestApplication(getDb(), user.id)
    // 该用户最新的申请，从未申请过时为 null。
    response.json(ok({ application, role: normalizeUserRole(user.role), isDeveloper: isStoreDeveloper(user) }))
  } catch (caught) {
    respondApplicationError(response, caught)
  }
})

/** 用户提交插件开发者申请。 */
app.post('/api/user/developer-application', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return
  }
  if (isStoreDeveloper(user)) {
    response.status(409).json({ code: 409, message: '当前账号已具备插件开发者权限，无需再申请', data: null })
    return
  }

  try {
    const input = normalizeApplicationInput(request.body)
    // 校验后的申请内容。
    const application = await createApplication(getDb(), user.id, input)
    // 新建的申请。
    const database = readDatabase()
    // 当前数据库快照。
    appendLog(database, 'developer_application', user.username, `提交插件开发者申请（${input.contactType}）`, user.id)
    await writeDatabase(database)
    response.json(ok({ application, role: normalizeUserRole(user.role), isDeveloper: false }, '申请已提交，请等待审核'))
  } catch (caught) {
    respondApplicationError(response, caught)
  }
})

/** 后台读取插件开发者申请列表。 */
app.get('/api/admin/developer-applications', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'developer-applications.view')
  // 当前具备申请查看权限的管理员。
  if (!admin) return

  try {
    const [items, counts] = await Promise.all([
      listApplications(getDb(), { status: String(request.query.status || 'all') }),
      countApplicationsByStatus(getDb())
    ])
    // 申请列表与分状态计数。
    response.json(ok({ items, counts, canReview: hasAdminPermission(admin, 'developer-applications.review') }))
  } catch (caught) {
    respondApplicationError(response, caught)
  }
})

/**
 * 后台审核一条插件开发者申请。
 *
 * 通过时顺手把申请人设为 developer，这是这个功能存在的意义——让审核方不必审完再去
 * 用户管理里翻一遍改角色。但不动 admin / founder：他们本就包含开发者权限（见
 * isStoreDeveloper），改成 developer 等于降级，是一次静默的权限回收。
 */
app.post('/api/admin/developer-applications/:id/review', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'developer-applications.review')
  // 当前具备申请审核权限的管理员。
  if (!admin) return

  const applicationId = Number(request.params.id)
  // 目标申请 ID。
  if (!Number.isFinite(applicationId) || applicationId <= 0) {
    response.status(400).json({ code: 400, message: '申请 ID 不合法', data: null })
    return
  }

  const body = (request.body || {}) as { decision?: unknown; note?: unknown }
  // 请求体。
  const decision = String(body.decision || '').trim().toLowerCase()
  // 审核结论。
  if (decision !== 'approved' && decision !== 'rejected') {
    response.status(400).json({ code: 400, message: '审核结论必须是 approved 或 rejected', data: null })
    return
  }
  const note = String(body.note || '').trim()
  // 审核意见。
  if (note.length > 500) {
    response.status(400).json({ code: 400, message: '审核意见不能超过 500 个字', data: null })
    return
  }

  try {
    // 先确认申请人还在，再落审核结论：反过来的话，账号已被删掉时申请已经被标成
    // 「已处理」，而角色一个字都没改——队列里从此少了一条，谁也不会再看它一眼。
    const pending = await findApplicationById(getDb(), applicationId)
    // 待处理的申请。
    if (!pending) {
      response.status(404).json({ code: 404, message: '申请不存在', data: null })
      return
    }
    const database = readDatabase()
    // 当前数据库快照。
    const target = database.users.find((item) => item.id === pending.userId)
    // 申请人账号。
    if (!target) {
      response.status(404).json({ code: 404, message: '申请人账号不存在或已删除', data: null })
      return
    }

    const application = await reviewApplication(getDb(), applicationId, decision, note, admin.id)
    // 落库后的申请。
    const currentRole = normalizeUserRole(target.role)
    // 申请人当前角色。
    const promoted = decision === 'approved' && currentRole === 'user'
    // 本次是否实际提升了角色。admin / founder / 已是 developer 的都不动。
    if (promoted) {
      database.users = database.users.map((item) => (item.id === target.id ? { ...item, role: 'developer' as UserRole } : item))
      appendLog(database, 'auth', target.username, '开发者申请通过，角色变更为 developer', admin.id)
    }
    appendLog(
      database,
      'developer_application',
      target.username,
      decision === 'approved' ? '通过插件开发者申请' : `驳回插件开发者申请：${note}`,
      admin.id
    )
    await writeDatabase(database)
    response.json(ok(
      { application, promoted },
      decision === 'approved'
        ? (promoted ? `已通过申请，${target.username} 现在是插件开发者` : `已通过申请，${target.username} 原有角色已包含开发者权限`)
        : `已驳回 ${target.username} 的申请`
    ))
  } catch (caught) {
    respondApplicationError(response, caught)
  }
})

app.get('/api/user/profile', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return
  }

  response.json(ok(toUserProfile(user)))
})

app.put('/api/user/profile', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return
  }

  const body = (request.body || {}) as { nickname?: unknown; email?: unknown; avatar?: unknown }
  // 请求体。

  // 校验口径与管理员改资料那条（PUT /api/admin/users/:id）保持一致。
  // 两条路都能写同一批字段，宽的那条就是实际生效的下限——自助改比后台改更宽没有道理。
  if (body.nickname !== undefined && String(body.nickname).trim().length > 50) {
    response.status(400).json({ code: 400, message: '昵称长度需在 1-50 之间', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  const email = body.email === undefined ? undefined : normalizeEmail(body.email)
  // 新邮箱；空串表示清空，undefined 表示不改这一项。
  const avatar = body.avatar === undefined ? undefined : String(body.avatar || '').trim() || undefined
  // 新头像地址；传 null 或空串表示清掉，落库统一写 undefined（User.avatar 不接受 null）。

  if (email) {
    const emailError = validateEmail(email)
    // 邮箱格式校验结果。
    if (emailError) {
      response.status(400).json({ code: 400, message: emailError, data: null })
      return
    }
    // 查重要比归一化后的值：库里存的可能是当初大小写不一的写法，
    // 直接比原串会漏掉 A@b.com 与 a@b.com 这种同一个邮箱。
    if (database.users.some((item) => item.id !== user.id && normalizeEmail(item.email) === email)) {
      response.status(409).json({ code: 409, message: '该邮箱已被其他账号使用', data: null })
      return
    }
  }

  database.users = database.users.map((item) => {
    if (item.id !== user.id) {
      return item
    }

    return {
      ...item,
      nickname: String(body.nickname || '').trim() || item.nickname,
      avatar: body.avatar === undefined ? item.avatar : avatar,
      email: email === undefined ? item.email : email
    }
  })
  appendLog(database, 'auth', user.username, '修改用户资料', user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile(database.users.find((item) => item.id === user.id) || user), '修改成功'))
})
app.put('/api/user/password', async (request, response) => {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return
  }

  const newPassword = String((request.body || {}).newPassword || '')
  // 新密码明文。
  // 先校长度再比原密码：口径与注册、后台重置密码一致（6-128）。
  // 原来这里直接把 request.body.newPassword 交给 bcrypt.hash，空值会被哈希成一个
  // 谁都猜不到、也永远登不进去的密码——账号当场变成僵尸号。
  if (newPassword.length < 6 || newPassword.length > 128) {
    response.status(400).json({ code: 400, message: '密码长度需在 6-128 之间', data: null })
    return
  }

  const matched = await bcrypt.compare(String((request.body || {}).oldPassword || ''), user.password)
  // 原密码是否匹配。
  if (!matched) {
    response.status(400).json({ code: 400, message: '原密码不正确', data: null })
    return
  }

  const password = await bcrypt.hash(newPassword, 10)
  // 新密码哈希。
  const database = readDatabase()
  // 当前数据库。
  database.users = database.users.map((item) => item.id === user.id ? { ...item, password } : item)
  appendLog(database, 'auth', user.username, '修改密码', user.id)
  await writeDatabase(database)
  response.json(ok(true, '修改成功'))
})

const DASHBOARD_TREND_DAYS = 30
// 概览新增用户趋势的固定窗口天数。

/** 把日期转换为服务端本地时区的 YYYY-MM-DD。 */
function dashboardDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  // 补零后的月份。
  const day = String(date.getDate()).padStart(2, '0')
  // 补零后的日期。
  return `${date.getFullYear()}-${month}-${day}`
}

/** 生成概览页近 30 天新增用户趋势。 */
function buildDashboardUserTrend(users: User[]) {
  const counts = new Map<string, number>()
  // 日期到新增用户数的映射。
  const today = new Date()
  // 当前本地日期。
  today.setHours(0, 0, 0, 0)
  const days: string[] = []
  // 趋势窗口内的完整日期序列。
  for (let offset = DASHBOARD_TREND_DAYS - 1; offset >= 0; offset -= 1) {
    const date = new Date(today)
    // 当前偏移对应的日期。
    date.setDate(today.getDate() - offset)
    const key = dashboardDayKey(date)
    // 当前日期键。
    days.push(key)
    counts.set(key, 0)
  }

  let undated = 0
  // 缺少注册时间的历史用户数。
  for (const user of users) {
    if (!user.createdAt) {
      undated += 1
      continue
    }
    const key = dashboardDayKey(new Date(user.createdAt))
    // 用户注册日期键。
    if (counts.has(key)) counts.set(key, (counts.get(key) || 0) + 1)
  }

  const values = days.map((key) => counts.get(key) || 0)
  // 与日期序列一一对应的新增数量。
  return { days, values, undated, total: values.reduce((sum, value) => sum + value, 0) }
}

/** 管理员：读取不包含用户明细的概览聚合数据。 */
app.get('/api/admin/dashboard', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'dashboard.view')
  // 当前具备概览权限的管理员。
  if (!admin) return

  const database = readDatabase()
  // 当前数据库快照。
  const rows = await requireDbClient().query<any>(
    'SELECT code, name, icon, version, author, status, download_count, featured, official, updated_at FROM store_plugins ORDER BY id ASC'
  )
  // 商店插件统计所需的最小字段集合。
  const plugins: DashboardPlugin[] = rows.map((row) => ({
    code: String(row.code || ''),
    name: String(row.name || ''),
    icon: String(row.icon || ''),
    version: String(row.version || ''),
    author: String(row.author || ''),
    status: String(row.status || 'draft'),
    downloadCount: Number(row.download_count || 0),
    featured: Boolean(row.featured),
    official: Boolean(row.official),
    updatedAt: row.updated_at ? toIsoString(row.updated_at) : ''
  }))
  // 标准化后的插件摘要。
  const pendingQueue = plugins
    .filter((item) => item.status === 'submitted')
    .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
    .slice(0, 8)
  // 按提交时间升序的待审队列。
  const topDownloads = plugins
    .filter((item) => item.status === 'published' && item.downloadCount > 0)
    .sort((left, right) => right.downloadCount - left.downloadCount)
    .slice(0, 10)
  // 已发布插件下载量前十。
  const pendingFeedback = await countPendingFeedback(requireDbClient())
  // 待处理的意见反馈条数，走 idx_status_created 索引计数。
  const stats = {
    users: database.users.length,
    admins: database.users.filter((item) => normalizeUserRole(item.role) === 'admin' || isStoreFounder(item)).length,
    developers: database.users.filter((item) => normalizeUserRole(item.role) === 'developer').length,
    pending: plugins.filter((item) => item.status === 'submitted').length,
    published: plugins.filter((item) => item.status === 'published').length,
    pendingFeedback
  }
  // 概览数字。
  response.json(ok({ stats, userTrend: buildDashboardUserTrend(database.users), pendingQueue, topDownloads }))
})

/** 创始人：读取权限定义与管理员授权状态。 */
app.get('/api/admin/permissions', async (request, response) => {
  const founder = requireAdminPermission(request, response, 'permissions.manage')
  // 当前创始人。
  if (!founder) return
  const database = readDatabase()
  // 当前数据库快照。
  const definitions = ADMIN_PERMISSION_DEFINITIONS.filter((item) => item.key !== 'permissions.manage')
  // 可分配给普通管理员的权限定义。
  const administrators = database.users
    .filter((item) => isStoreFounder(item) || normalizeUserRole(item.role) === 'admin')
    .map(toPermissionAdmin)
  // 创始人与普通管理员的授权摘要。
  response.json(ok({ definitions, defaultPermissions: DEFAULT_ADMIN_PERMISSIONS, administrators }))
})

/** 创始人：保存或重置指定普通管理员的后台权限。 */
app.put('/api/admin/users/:id/permissions', async (request, response) => {
  const founder = requireAdminPermission(request, response, 'permissions.manage')
  // 当前创始人。
  if (!founder) return
  const targetId = Number(request.params.id)
  // 目标管理员 ID。
  if (!Number.isInteger(targetId) || targetId <= 0) {
    response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库快照。
  const target = database.users.find((item) => item.id === targetId)
  // 待配置权限的账号。
  if (!target) {
    response.status(404).json({ code: 404, message: '用户不存在', data: null })
    return
  }
  if (isStoreFounder(target)) {
    response.status(400).json({ code: 400, message: '创始人始终拥有全部权限，无需配置', data: null })
    return
  }
  if (normalizeUserRole(target.role) !== 'admin') {
    response.status(400).json({ code: 400, message: '只能为管理员配置后台权限', data: null })
    return
  }

  const requested = (request.body || {}).permissions
  // 权限数组；null 表示恢复普通管理员默认权限。
  if (requested !== null && !Array.isArray(requested)) {
    response.status(400).json({ code: 400, message: 'permissions 必须是数组或 null', data: null })
    return
  }
  const invalid = Array.isArray(requested)
    ? requested.filter((permission) => typeof permission !== 'string'
      || !ADMIN_PERMISSION_KEYS.includes(permission as AdminPermission)
      || permission === 'permissions.manage')
    : []
  // 请求中不可识别或不可转授的权限。
  if (invalid.length) {
    response.status(400).json({ code: 400, message: '包含未知或不可分配的权限', data: null })
    return
  }
  const adminPermissions = requested === null ? undefined : normalizeAdminPermissions(requested)
  // 待持久化的自定义权限；undefined 表示回落默认值。
  const updated: User = { ...target, adminPermissions }
  // 更新后的管理员账号。
  database.users = database.users.map((item) => item.id === targetId ? updated : item)
  appendLog(
    database,
    'auth',
    target.username,
    requested === null ? '恢复管理员默认权限' : `更新管理员权限（${adminPermissions?.length || 0} 项）`,
    founder.id
  )
  await writeDatabase(database)
  response.json(ok(toPermissionAdmin(updated), requested === null ? '已恢复默认权限' : '权限已保存'))
})

/**
 * 管理员：用户列表。
 *
 * 分页走 toPagedResponse：**不传 page/pageSize 时它返回裸数组**，这个兼容分支不能丢——
 * 概览页的统计与新增趋势靠一次全量拉取算出来（api.ts 的 fetchUsers 返回 UserProfile[]），
 * 无条件改成信封会把那一页整个打空。
 *
 * 软删除的账号不在这里：快照本身就按 deleted_at IS NULL 过滤，回收站走 /users/deleted。
 */
app.get('/api/admin/users', async (request, response) => {
  const user = requireAdminPermission(request, response, 'users.view')
  // 当前具备用户查看权限的管理员。
  if (!user) return

  const database = readDatabase()
  // 当前数据库。
  const query = request.query as Record<string, unknown>
  // 查询参数。
  const keyword = String(query.keyword || '').trim()
  // 用户名 / 昵称 / 邮箱的模糊过滤。
  const roleFilter = String(query.role || '').trim().toLowerCase()
  // 角色过滤。
  const rawStatus = String(query.status ?? '').trim()
  // 状态过滤的原值：'0'（只看禁用）是有效值，不能用真值判断挤掉。

  const filtered = database.users.filter((item) => {
    if (keyword && !matchKeyword([item.username, item.nickname || '', item.email || ''], keyword)) return false
    if (roleFilter && normalizeUserRole(item.role) !== roleFilter) return false
    if (rawStatus === '0' && Number(item.status ?? 1) !== 0) return false
    if (rawStatus === '1' && Number(item.status ?? 1) !== 1) return false
    return true
  })
  // 过滤后的用户。

  response.json(ok(toPagedResponse(filtered.map(toUserProfile), query.page, query.pageSize)))
})

/**
 * 管理员：批量启用 / 禁用账号。
 *
 * 必须注册在 `/api/admin/users/:id/status` **之前**：Express 按注册顺序匹配，
 * 那条路由的 `:id` 会把这里的 `batch` 一起吃掉，只是随后 Number('batch') 变 NaN，
 * 表现为一句莫名其妙的「用户 ID 不合法」。
 *
 * 创始人与自己都跳过而不是整批报错：一次勾选几十个账号，因为其中一个不能动就全部不做，
 * 操作的人只能回去一个个取消勾选。跳过的名单在响应里说清楚。
 */
app.put('/api/admin/users/batch/status', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'users.status')
  // 当前具备用户启停权限的管理员。
  if (!admin) return

  const rawStatus = Number((request.body || {}).status)
  // 请求指定的状态。
  if (rawStatus !== 0 && rawStatus !== 1) {
    response.status(400).json({ code: 400, message: 'status 必须是 0（禁用）或 1（正常）', data: null })
    return
  }
  const status = rawStatus as 0 | 1
  // 收敛后的状态。

  const rawIds = (request.body || {}).ids
  // 请求指定的用户 ID 列表。
  if (!Array.isArray(rawIds) || !rawIds.length) {
    response.status(400).json({ code: 400, message: 'ids 需要是非空数组', data: null })
    return
  }
  const ids = Array.from(new Set(rawIds.map((item: unknown) => Number(item)).filter((item) => Number.isFinite(item) && item > 0)))
  // 去重并收敛后的 ID 列表。
  if (!ids.length) {
    response.status(400).json({ code: 400, message: 'ids 里没有合法的用户 ID', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  const changed: string[] = []
  // 实际改动的用户名。
  const skipped: string[] = []
  // 跳过的用户名及原因。

  for (const id of ids) {
    const target = database.users.find((item) => item.id === id)
    // 目标用户。
    if (!target) {
      skipped.push(`uid ${id}（不存在）`)
      continue
    }
    if (target.id === admin.id) {
      skipped.push(`${target.username}（不能修改自己）`)
      continue
    }
    if (isStoreFounder(target)) {
      skipped.push(`${target.username}（创始人不可禁用）`)
      continue
    }
    if (Number(target.status ?? 1) === status) continue
    database.users = database.users.map((item) => (item.id === id ? { ...item, status } : item))
    changed.push(target.username)
  }

  if (changed.length) {
    appendLog(
      database,
      'auth',
      changed.join('、'),
      `批量${status === 1 ? '启用' : '禁用'} ${changed.length} 个账号`,
      admin.id
    )
    await writeDatabase(database)
  }
  response.json(
    ok(
      { changed, skipped },
      changed.length
        ? `已${status === 1 ? '启用' : '禁用'} ${changed.length} 个账号${skipped.length ? `，跳过 ${skipped.length} 个` : ''}`
        : '没有账号需要改动'
    )
  )
})

/** 管理员：回收站——已软删除的账号。走直接 SQL，因为快照里根本没有它们。 */
app.get('/api/admin/users/deleted', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'users.delete')
  // 当前具备用户删除权限的管理员。
  if (!admin) return

  const items = await listDeletedUsers(requireDbClient())
  // 回收站里的账号。
  response.json(ok({ total: items.length, items }))
})

/** CSV 字段转义：逗号、引号、换行都要包起来，否则一个昵称里的逗号就能把整列挤歪。 */
function toCsvField(value: unknown): string {
  const text = String(value ?? '')
  // 待转义的文本。
  if (!/[",\r\n]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * 管理员：导出用户 CSV。
 *
 * 放服务端而不是前端拼：列表已经分页，前端手上没有全量；而且这份文件含邮箱这类个人信息，
 * 走服务端才能落一条操作日志，事后查得出是谁在什么时候导走的。
 *
 * BOM 是必需的：Excel 打开不带 BOM 的 UTF-8 CSV 会把中文列全渲染成乱码。
 */
app.get('/api/admin/users/export', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'users.export')
  // 当前具备用户导出权限的管理员。
  if (!admin) return

  const database = readDatabase()
  // 当前数据库。
  const header = ['ID', '用户名', '昵称', '邮箱', '角色', '状态', '最后登录', '注册时间']
  // 表头。
  const lines = [header.join(',')]
  // CSV 行。
  for (const item of database.users) {
    lines.push([
      item.id,
      item.username,
      item.nickname || '',
      item.email || '',
      normalizeUserRole(item.role),
      Number(item.status ?? 1) === 1 ? '正常' : '已禁用',
      item.lastLoginTime || '',
      item.createdAt || ''
    ].map(toCsvField).join(','))
  }

  appendLog(database, 'admin', 'users', `导出用户 CSV ${database.users.length} 条`, admin.id)
  await writeDatabase(database)

  const stamp = new Date().toISOString().slice(0, 10)
  // 文件名里的日期。
  response.setHeader('Content-Type', 'text/csv; charset=utf-8')
  response.setHeader('Content-Disposition', `attachment; filename="users-${stamp}.csv"`)
  response.send('﻿' + lines.join('\r\n'))
})

/**
 * 管理员：禁用/启用用户（修改 status）。
 *
 * status = 1 正常，status = 0 禁用。禁用后该用户无法登录，
 * 但不会删除数据（可逆操作）。不允许改自己的状态。
 */
app.put('/api/admin/users/:id/status', async (request, response) => {
  const user = requireAdminPermission(request, response, 'users.status')
  // 当前具备用户启停权限的管理员。
  if (!user) return

  const targetId = Number(request.params.id)
  // 目标用户 ID。
  if (!Number.isFinite(targetId) || targetId <= 0) {
    response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
    return
  }
  if (targetId === user.id) {
    response.status(400).json({ code: 400, message: '不能修改自己的状态', data: null })
    return
  }

  const rawStatus = Number((request.body || {}).status)
  // 请求指定的状态。
  if (rawStatus !== 0 && rawStatus !== 1) {
    response.status(400).json({ code: 400, message: 'status 必须是 0（禁用）或 1（正常）', data: null })
    return
  }
  const status = rawStatus as 0 | 1
  // 收敛后的状态。

  const database = readDatabase()
  // 当前数据库。
  const target = database.users.find((item) => item.id === targetId)
  // 目标用户。
  if (!target) {
    response.status(404).json({ code: 404, message: '用户不存在', data: null })
    return
  }
  // 禁用创始人等于把最高权限锁在门外，而且没人能再启用回来（他自己也登不进）。
  if (isStoreFounder(target)) {
    response.status(403).json({ code: 403, message: '创始人账号不可禁用', data: null })
    return
  }

  database.users = database.users.map((item) => (item.id === targetId ? { ...item, status } : item))
  appendLog(database, 'auth', target.username, `账号${status === 1 ? '启用' : '禁用'}`, user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile({ ...target, status }), `已将 ${target.username} ${status === 1 ? '启用' : '禁用'}`))
})

/**
 * 管理员：授予 / 回收角色。
 *
 * 三条约束，都不是可选的：
 * - 不允许改自己的角色：管理员手滑把自己降级会导致整个后台没人能进，
 *   只剩进服务器直接改库一条路。要转让管理权，让创始人来操作。
 * - founder 既不能被授予，也不能被改动：创始人是全库唯一的最高权限，
 *   只在播种或旧库迁移时产生，接口层不留任何入口。
 * - 涉及 admin 的授予与回收只有创始人能做：否则任意管理员都能自己拉一个同级出来，
 *   「创始人唯一且最高」就名存实亡。普通管理员仍可自由调整 user / developer。
 */
app.put('/api/admin/users/:id/role', async (request, response) => {
  const user = requireAdminPermission(request, response, 'users.roles')
  // 当前具备角色调整权限的管理员。
  if (!user) return

  const targetId = Number(request.params.id)
  // 目标用户 ID。
  if (!Number.isFinite(targetId) || targetId <= 0) {
    response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
    return
  }
  if (targetId === user.id) {
    response.status(400).json({ code: 400, message: '不能修改自己的角色，请让其他管理员操作', data: null })
    return
  }

  const rawRole = String((request.body || {}).role || '').trim().toLowerCase()
  // 请求指定的角色。
  if (rawRole === 'founder') {
    response.status(400).json({ code: 400, message: '创始人角色不可授予', data: null })
    return
  }
  if (rawRole !== 'user' && rawRole !== 'developer' && rawRole !== 'admin') {
    response.status(400).json({ code: 400, message: '角色必须是 user / developer / admin 之一', data: null })
    return
  }
  const role = rawRole as UserRole
  // 收敛后的角色。

  const database = readDatabase()
  // 当前数据库。
  const target = database.users.find((item) => item.id === targetId)
  // 目标用户。
  if (!target) {
    response.status(404).json({ code: 404, message: '用户不存在', data: null })
    return
  }
  if (isStoreFounder(target)) {
    response.status(403).json({ code: 403, message: '创始人的角色不可更改', data: null })
    return
  }
  // 授予与回收 admin 都要过这道闸：只回收不设限的话，管理员之间可以互相踢，同样绕开了创始人。
  if ((role === 'admin' || normalizeUserRole(target.role) === 'admin') && !canManageAdmins(user)) {
    response.status(403).json({ code: 403, message: '只有创始人可以授予或回收管理员', data: null })
    return
  }

  const updated = {
    ...target,
    role,
    adminPermissions: role === 'admin' && normalizeUserRole(target.role) === 'admin'
      ? target.adminPermissions
      : undefined
  }
  // 更新角色后的账号；新管理员使用默认权限，离开管理员角色时清除旧授权。
  database.users = database.users.map((item) => item.id === targetId ? updated : item)
  appendLog(database, 'auth', target.username, `角色变更为 ${role}`, user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile(updated), `已将 ${target.username} 设为 ${role}`))
})

/**
 * 管理员：直接创建账号。
 *
 * 与 /api/auth/register 的关键区别是不走邮箱验证码：后台建号的场景是管理员替同事开号，
 * 邮箱此时未必在管理员手里，硬要验证码会让这个功能没法用。安全性由管理员闸门本身兜住。
 *
 * 同样不允许在这里造出 founder / admin：
 * - founder 全局唯一，只在播种或旧库迁移时产生；
 * - admin 必须走 /role 接口，那里才有「只有创始人能授予管理员」那道闸。
 *   否则建号接口就成了绕过创始人独占的后门。
 */
app.post('/api/admin/users', async (request, response) => {
  const user = requireAdminPermission(request, response, 'users.manage')
  // 当前具备用户编辑权限的管理员。
  if (!user) return

  const credentials = assertAuthCredentials(request.body || {})
  // 用户名与密码校验结果，复用注册那套规则，避免两处口径不一致。
  if (typeof credentials === 'string') {
    response.status(400).json({ code: 400, message: credentials, data: null })
    return
  }

  const email = normalizeEmail((request.body || {}).email)
  // 邮箱。后台建号允许留空：内部账号未必有邮箱，而注册接口的验证码流程强制要求邮箱。
  if (email) {
    const emailError = validateEmail(email)
    // 邮箱格式校验结果。
    if (emailError) {
      response.status(400).json({ code: 400, message: emailError, data: null })
      return
    }
  }

  const rawRole = String((request.body || {}).role || 'user').trim().toLowerCase()
  // 请求指定的初始角色。
  if (rawRole !== 'user' && rawRole !== 'developer') {
    response.status(400).json({ code: 400, message: '新建账号的角色只能是 user 或 developer，管理员请建号后再授予', data: null })
    return
  }
  const role = rawRole as UserRole
  // 收敛后的角色。

  const database = readDatabase()
  // 当前数据库。
  // 同注册处：占用检查必须问库，回收站里的账号在快照中不可见但仍占着唯一索引。
  const occupancy = await findOccupancy(requireDbClient(), credentials.username, email)
  // 用户名 / 邮箱的占用情况，含已删除的账号。
  if (occupancy) {
    response.status(409).json({ code: 409, message: occupancy.message, data: null })
    return
  }

  const created: User = {
    // 同样不能用 nextId(database.users)：软删除的账号不在快照里，max+1 会撞上它们的 ID。
    id: await reserveNextUserId(requireDbClient()),
    username: credentials.username,
    password: await bcrypt.hash(credentials.password, 10),
    nickname: String((request.body || {}).nickname || '').trim() || credentials.username,
    email,
    status: 1,
    role,
    // 同注册处：不写这一行，本次响应的 createdAt 是 null。
    createdAt: new Date().toISOString()
  }
  // 新建账号。

  database.users.push(created)
  appendLog(database, 'auth', created.username, `管理员创建账号（${role}）`, user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile(created), `已创建账号 ${created.username}`))
})

/**
 * 管理员：修改用户资料（昵称 / 邮箱 / 重置密码）。
 *
 * 只覆盖请求里明确给出的字段，未给出的保持原值——后台表单常常只改一项。
 *
 * 角色与状态刻意不在这里改：它们各有专门接口和专门的闸门（创始人独占、不能改自己），
 * 混进来就得把那些判断再抄一遍，迟早漂移。创始人的资料也只能创始人自己动，
 * 否则普通管理员改掉创始人的邮箱＋密码就等于接管了最高权限账号。
 */
app.put('/api/admin/users/:id', async (request, response) => {
  const user = requireAdminPermission(request, response, 'users.manage')
  // 当前具备用户编辑权限的管理员。
  if (!user) return

  const targetId = Number(request.params.id)
  // 目标用户 ID。
  if (!Number.isFinite(targetId) || targetId <= 0) {
    response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  const target = database.users.find((item) => item.id === targetId)
  // 目标用户。
  if (!target) {
    response.status(404).json({ code: 404, message: '用户不存在', data: null })
    return
  }
  // 改创始人的邮箱与密码等于夺号，只放行创始人本人。
  if (isStoreFounder(target) && target.id !== user.id) {
    response.status(403).json({ code: 403, message: '创始人的资料只能由本人修改', data: null })
    return
  }

  const body = (request.body || {}) as { nickname?: unknown; email?: unknown; password?: unknown; aiChatDailyLimit?: unknown; aiTranslateDailyLimit?: unknown }
  // 请求体。
  const changes: Partial<User> = {}
  // 待写入的字段。
  const changed: string[] = []
  // 变更项名称，写进操作日志便于审计。

  if (body.aiChatDailyLimit !== undefined) {
    if (body.aiChatDailyLimit === null) {
      // 传 null 是「清掉单独设定，交回给各模型自己的次数」——和设成 0 是两码事。
      changes.aiChatDailyLimit = null
      changed.push('AI 每日次数')
    } else {
      // -1 是不限量，0 是「一次都不给」，两者都是有意义的设定，不能混。
      const raw = Number(body.aiChatDailyLimit)
      // 提交的额度值。
      if (!Number.isFinite(raw) || raw < -1 || raw > 100000) {
        response.status(400).json({ code: 400, message: 'AI 每日次数需在 -1（不限量）到 100000 之间', data: null })
        return
      }
      changes.aiChatDailyLimit = Math.trunc(raw)
      changed.push('AI 每日次数')
    }
  }

  if (body.aiTranslateDailyLimit !== undefined) {
    if (body.aiTranslateDailyLimit === null) {
      // 传 null 是「清掉单独设定，交回给全局的「翻译每日免费次数」」——和设成 0 是两码事。
      changes.aiTranslateDailyLimit = null
      changed.push('翻译每日次数')
    } else {
      // 与对话同口径：-1 不限量、0 是一次都不给，两者都是有意义的设定。
      const raw = Number(body.aiTranslateDailyLimit)
      // 提交的翻译额度值。
      if (!Number.isFinite(raw) || raw < -1 || raw > 100000) {
        response.status(400).json({ code: 400, message: '翻译每日次数需在 -1（不限量）到 100000 之间', data: null })
        return
      }
      changes.aiTranslateDailyLimit = Math.trunc(raw)
      changed.push('翻译每日次数')
    }
  }

  if (body.nickname !== undefined) {
    const nickname = String(body.nickname).trim()
    // 新昵称。
    if (!nickname || nickname.length > 50) {
      response.status(400).json({ code: 400, message: '昵称长度需在 1-50 之间', data: null })
      return
    }
    changes.nickname = nickname
    changed.push('昵称')
  }

  if (body.email !== undefined) {
    const email = normalizeEmail(body.email)
    // 新邮箱，允许清空。
    if (email) {
      const emailError = validateEmail(email)
      // 邮箱格式校验结果。
      if (emailError) {
        response.status(400).json({ code: 400, message: emailError, data: null })
        return
      }
      // 同建号处：问库而不是问快照，回收站里的账号也占着 uk_email。
      const occupancy = await findOccupancy(requireDbClient(), '', email, targetId)
      // 邮箱占用情况，含已删除的账号，且排除自己。
      if (occupancy) {
        response.status(409).json({ code: 409, message: occupancy.message, data: null })
        return
      }
    }
    changes.email = email
    changed.push('邮箱')
  }

  if (body.password !== undefined && String(body.password) !== '') {
    const password = String(body.password)
    // 新密码明文。
    if (password.length < 6 || password.length > 128) {
      response.status(400).json({ code: 400, message: '密码长度需在 6-128 之间', data: null })
      return
    }
    changes.password = await bcrypt.hash(password, 10)
    changed.push('密码')
  }

  if (!changed.length) {
    response.status(400).json({ code: 400, message: '没有需要修改的字段', data: null })
    return
  }

  const updated = { ...target, ...changes }
  // 更新后的用户。
  database.users = database.users.map((item) => (item.id === targetId ? updated : item))
  appendLog(database, 'auth', target.username, `管理员修改资料（${changed.join('、')}）`, user.id)
  await writeDatabase(database)
  response.json(ok(toUserProfile(updated), `已更新 ${target.username} 的${changed.join('、')}`))
})

/**
 * 管理员：删除账号（软删除）。
 *
 * 只写 users.deleted_at，账号名下的插件、设置、日志一行不动，从回收站可以原样恢复。
 * 删除即时生效：getAuthenticatedUser 会看 deletedAt，对方手上那枚未过期的 token 下一次请求就 401。
 *
 * 关键一步是「删完仍把用户留在 database.users 里」再 writeDatabase，理由有两条：
 *   - 从数组里移出去，deleteRemovedRows 会认为这行是本次请求删掉的，补一条真 DELETE，
 *     软删除当场变成硬删除。
 *   - normalizeUserPlugins 按 users 列表重建 user_plugins，用户不在列表里就丢掉他的插件安装状态，
 *     恢复回来是个空壳账号。
 * deleted_at 不在 users upsert 的 update 名单里（见 persistDatabase），所以留着这行不会把标记刷回去。
 */
app.delete('/api/admin/users/:id', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'users.delete')
  // 当前具备用户删除权限的管理员。
  if (!admin) return

  const targetId = Number(request.params.id)
  // 目标用户 ID。
  if (!Number.isFinite(targetId) || targetId <= 0) {
    response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  const target = database.users.find((item) => item.id === targetId)
  // 目标用户。
  if (!target) {
    response.status(404).json({ code: 404, message: '用户不存在', data: null })
    return
  }
  if (target.id === admin.id) {
    response.status(400).json({ code: 400, message: '不能删除自己的账号', data: null })
    return
  }
  if (isStoreFounder(target)) {
    response.status(403).json({ code: 403, message: '创始人账号不可删除', data: null })
    return
  }

  const removed = await softDeleteUser(requireDbClient(), targetId)
  // 是否真的改动了行。
  if (!removed) {
    response.status(404).json({ code: 404, message: '用户不存在或已在回收站中', data: null })
    return
  }

  appendLog(database, 'auth', target.username, '管理员删除账号（可从回收站恢复）', admin.id)
  await writeDatabase(database)
  response.json(ok({ id: targetId, username: target.username }, `已删除 ${target.username}，可在回收站恢复`))
})

/** 管理员：从回收站恢复账号。走直接 SQL——待恢复的账号不在快照里。 */
app.post('/api/admin/users/:id/restore', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'users.delete')
  // 当前具备用户删除权限的管理员。
  if (!admin) return

  const targetId = Number(request.params.id)
  // 目标用户 ID。
  if (!Number.isFinite(targetId) || targetId <= 0) {
    response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
    return
  }

  const restored = await restoreUser(requireDbClient(), targetId)
  // 是否真的改动了行。
  if (!restored) {
    response.status(404).json({ code: 404, message: '回收站里没有这个账号', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。恢复发生在快照之后，所以这份数据里仍然没有他，只用来落日志。
  appendLog(database, 'auth', `uid ${targetId}`, '管理员从回收站恢复账号', admin.id)
  await writeDatabase(database)
  response.json(ok({ id: targetId }, '已恢复该账号'))
})

/**
 * 管理员：彻底删除回收站里的账号。
 *
 * 权限比软删除严一档，只放创始人：这一步不可撤销，且会连带清掉对方的插件与设置。
 *
 * 快照会把删掉的行复活，所以 purgeUser 之后必须同步收敛本次快照：plugins / user_plugins
 * 是无条件全量读进来的（不像 users 那样按 deleted_at 过滤），留在数组里，
 * writeDatabase 的 upsert 会原样插回去，SQL 白删一趟。基线一并推平，
 * 否则 deleteRemovedRows 还要为这些已经不存在的行再发一轮 DELETE。
 */
app.delete('/api/admin/users/:id/purge', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'users.delete')
  // 当前具备用户删除权限的管理员。
  if (!admin) return
  if (!canManageAdmins(admin)) {
    response.status(403).json({ code: 403, message: '彻底删除账号需要创始人权限', data: null })
    return
  }

  const targetId = Number(request.params.id)
  // 目标用户 ID。
  if (!Number.isFinite(targetId) || targetId <= 0) {
    response.status(400).json({ code: 400, message: '用户 ID 不合法', data: null })
    return
  }

  const purged = await purgeUser(requireDbClient(), targetId)
  // 是否真的删掉了账号。
  if (!purged) {
    response.status(404).json({ code: 404, message: '回收站里没有这个账号（只有已删除的账号才能彻底删除）', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  const scope = requireRequestScope()
  // 本次请求的作用域，下面要推平基线。
  const orphanPlugins = database.plugins.filter((item) => item.userId === targetId).map((item) => item.id)
  // 随账号一起被清掉的插件 ID。
  if (orphanPlugins.length) {
    database.plugins = database.plugins.filter((item) => item.userId !== targetId)
    for (const id of orphanPlugins) scope.baseline.plugins.delete(id)
  }
  const orphanUserPlugins = database.userPlugins.filter((item) => item.userId === targetId).map((item) => item.id)
  // 随账号一起被清掉的安装记录 ID。
  if (orphanUserPlugins.length) {
    database.userPlugins = database.userPlugins.filter((item) => item.userId !== targetId)
    for (const id of orphanUserPlugins) scope.baseline.userPlugins.delete(id)
  }
  // 插件配置同理：它在快照里是以 userId 为键的对象，留着会被 upsert 回写。
  const settingsKey = String(targetId)
  // 插件配置在快照里的键。
  if (database.userPluginConfigs?.[settingsKey]) {
    for (const key of collectPluginSettingKeys(database)) {
      if (key.startsWith(`${settingsKey}:`)) scope.baseline.pluginSettings.delete(key)
    }
    delete database.userPluginConfigs[settingsKey]
  }

  appendLog(
    database,
    'auth',
    `uid ${targetId}`,
    `彻底删除账号（清理插件 ${orphanPlugins.length} 个、安装记录 ${orphanUserPlugins.length} 条，日志保留）`,
    admin.id
  )
  await writeDatabase(database)
  response.json(ok({ id: targetId }, '已彻底删除该账号'))
})

/** 判断管理员是否具备指定后台权限。 */
function hasAdminPermission(user: User, permission: AdminPermission): boolean {
  return resolveAdminPermissions(user, isStoreAdmin(user)).includes(permission)
}

/** 一次性完成后台接口的认证、管理员身份与细粒度权限校验。 */
function requireAdminPermission(
  request: Request,
  response: Response,
  permission: AdminPermission
): User | null {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return null
  }
  if (!isStoreAdmin(user)) {
    response.status(403).json({ code: 403, message: '需要管理员权限', data: null })
    return null
  }
  if (!hasAdminPermission(user, permission)) {
    response.status(403).json({ code: 403, message: `缺少后台权限：${permission}`, data: null })
    return null
  }
  return user
}

/** 一次性完成后台入口接口的认证与角色校验。 */
function requireAdminPortalUser(request: Request, response: Response): User | null {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return null
  }
  if (!canAccessAdminPortal(user)) {
    response.status(403).json({ code: 403, message: '当前账号没有后台访问权限', data: null })
    return null
  }
  return user
}

/** 一次性完成 SQLite 管理接口的认证与创始人角色校验。 */
function requireFounderRequest(request: Request, response: Response): User | null {
  const user = getAuthenticatedUser(request.headers.authorization)
  // 当前认证用户。
  if (!user) {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return null
  }
  if (!isStoreFounder(user)) {
    response.status(403).json({ code: 403, message: 'SQLite 管理仅限创始人访问', data: null })
    return null
  }
  return user
}

/** 判断认证中间件挂载的当前请求是否具备指定后台权限。 */
function requestHasAdminPermission(request: Request, permission: AdminPermission): boolean {
  const user = (request as Request & { authUser?: User }).authUser
  // 认证中间件挂载的当前用户。
  return Boolean(user && hasAdminPermission(user, permission))
}

/** 校验应用版本管理接口所需的发布权限。 */
function requireReleaseAdmin(request: Request, response: Response): User | null {
  return requireAdminPermission(request, response, 'releases.manage')
}

/** 解析分页参数，limit 上限 500，避免一次把整表拉进内存。 */
function parsePaging(query: Record<string, unknown>): { limit: number; offset: number } {
  const limit = Number(query.limit)
  // 请求指定的条数。
  const offset = Number(query.offset)
  // 请求指定的偏移。
  return {
    limit: Number.isFinite(limit) && limit > 0 ? Math.min(500, Math.floor(limit)) : 100,
    offset: Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0
  }
}

/** 解析「只看某个用户」这个可选过滤条件，非正整数一律当成不过滤。 */
function parseUserIdFilter(raw: unknown): number | undefined {
  const value = Number(raw)
  // 请求里带的用户 ID。
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

/**
 * 管理员：全站操作日志（审计视图）。
 *
 * 走 audit.ts 的直接 SQL，刻意不用请求快照：快照只取最新 500 行，更早的日志确实写进了库，
 * 却在这个接口里既查不到也删不掉。审计要能倒查，就得用真正的 LIMIT / OFFSET / COUNT(*)。
 */
app.get('/api/admin/logs', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'logs.view')
  // 当前具备日志查看权限的管理员。
  if (!admin) return

  const query = request.query as Record<string, unknown>
  // 查询参数。
  const filter = {
    userId: parseUserIdFilter(query.userId),
    type: String(query.type || '').trim() || undefined,
    keyword: String(query.keyword || '').trim() || undefined
  }
  // 过滤条件，空值一律省掉，交给 audit 层拼 WHERE。
  const paging = parsePaging(query)
  // 分页参数，limit 上限 500。
  const db = requireDbClient()
  // 当前数据库客户端。

  // 三条查询顺序执行而不是 Promise.all：底层是单连接的 SQLite，并发发问只会在驱动层排队，
  // 省不下时间，出错时的栈却更难看。
  const items = await queryOperationLogs(db, filter, paging)
  // 当前页的日志。
  const total = await countOperationLogs(db, filter)
  // 同条件下的总条数。
  const types = await listOperationLogTypes(db)
  // 供前端筛选下拉用的全部日志类型。
  response.json(ok({ total, types, items }))
})

/**
 * 管理员：登录日志（审计视图）。
 *
 * 与操作日志分开一张表，因为登录失败时压根没有登录成功的用户；
 * 这里同样直接查库，支持按用户名、成败、关键词过滤。
 */
app.get('/api/admin/login-logs', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'logs.view')
  // 当前具备日志查看权限的管理员。
  if (!admin) return

  const query = request.query as Record<string, unknown>
  // 查询参数。
  const rawStatus = String(query.status ?? '').trim()
  // 成败过滤的原值：'0' 是有效值（只看失败），不能用真值判断挤掉它。
  const filter = {
    username: String(query.username || '').trim() || undefined,
    status: rawStatus === '0' ? 0 : rawStatus === '1' ? 1 : undefined,
    keyword: String(query.keyword || '').trim() || undefined,
    userId: parseUserIdFilter(query.userId)
  }
  // 过滤条件。
  const paging = parsePaging(query)
  // 分页参数。
  const db = requireDbClient()
  // 当前数据库客户端。

  const items = await queryLoginLogs(db, filter, paging)
  // 当前页的登录记录。
  const total = await countLoginLogs(db, filter)
  // 同条件下的总条数。
  const recentFailures = await countRecentLoginFailures(db, 24)
  // 最近 24 小时的失败次数，前端在页头显示一条安全提示。
  response.json(ok({ total, items, recentFailures }))
})

/**
 * 管理员：清空操作日志。
 *
 * 不带 userId 就是全清。清空动作本身也记一条日志，否则审计轨迹能被无痕抹掉。
 *
 * 三步的顺序是强制的，不能重排：
 * 1. 直接 SQL 真删——只改内存快照的话，滑出那 500 行窗口的旧日志一条都删不掉；
 * 2. 把快照里的 logs 收敛成「只剩该留的」；
 * 3. 最后 writeDatabase。
 * 反过来先写回，persistDatabase 的 upsert 会把快照里还握着的那 500 行原样插回库里，
 * 一条没少，看起来就像清空按钮坏了。
 */
app.delete('/api/admin/logs', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'logs.clear')
  // 当前具备日志清理权限的管理员。
  if (!admin) return

  const database = readDatabase()
  // 当前数据库。
  const targetUserId = parseUserIdFilter((request.query as Record<string, unknown>).userId)
  // 只清某个用户的日志（可选）。
  const removed = await clearOperationLogs(requireDbClient(), targetUserId)
  // 库里实际删掉的条数，含那些早就滑出快照窗口的历史行。

  // appendLog 必须赶在收敛之前调：它的 id 取自当前数组的最大值 + 1，而此刻数组还是完整的
  // 最新 500 行，算出来的 id 才是全库最大 id 的下一个，不会撞上任何一条尚未删掉的历史日志。
  appendLog(
    database,
    'admin',
    'operation_logs',
    `清空操作日志 ${removed} 条${targetUserId ? `（用户 ${targetUserId}）` : ''}`,
    admin.id
  )
  const clearRecord = database.logs[0]
  // 刚记下的这条「清空」记录，appendLog 把它放在数组头部。
  database.logs = targetUserId
    // 按用户清理时，其他人的日志还在库里，留在快照里让 upsert 原样写回是对的；
    // 但这条清空记录自己也可能挂在被清的那个人名下，得显式保住。
    ? database.logs.filter((item) => item === clearRecord || item.userId !== targetUserId)
    : [clearRecord]

  // 删除已经由上面那句 SQL 完成，基线必须跟着推平。留着旧基线的话，
  // deleteRemovedRows 会把「基线里有、快照里没有」的行当成本次删除的对象，
  // 而 appendLog 的 500 条窗口本就会挤掉最旧的一行——那一行是滑出窗口，不是被删，
  // 按用户清理时它躲不进 windowLimit 的保护（快照不满 500 条），会被顺手删掉别人的历史。
  requireRequestScope().baseline.logs = new Set(database.logs.map((item) => item.id))
  await writeDatabase(database)
  response.json(ok({ removed }, `已清空 ${removed} 条日志`))
})

/**
 * 系统信息里那一份「可改配置」的元数据。
 *
 * 值与来源都从 settings 层实时解析：库里配了就报 db，没配的落到环境变量报 env，
 * 都没有则报 default。前端据此在每一项旁边标出它当前从哪来，以及「恢复为环境变量」
 * 这个动作按下去之后会落到哪一层——不然改完一项，人无从判断到底哪一份配置在生效。
 *
 * 密钥项（secret）只回 configured 布尔，value 恒为空串。这条不能松：后台页面跑在浏览器里，
 * 任何一次 XSS 都能把返回体整个顺走，SMTP 密码与图床令牌不出进程，泄露面才封得住。
 *
 * founderOnly 的那几项（打赏收款码）对非创始人**整项不返回**，而不是返回后由前端藏起来：
 * 收款码地址本身就是要保护的东西，返回了再藏等于没藏——F12 一开就在响应体里。
 */
function describeSettingItems(includeFounderOnly: boolean) {
  return SETTING_DEFINITIONS.filter((definition) => includeFounderOnly || !definition.founderOnly).map((definition) => {
    const resolved = resolveSetting(definition.key)
    // 当前生效值与它的来源。
    return {
      key: definition.key,
      group: definition.group,
      label: definition.label,
      type: definition.type,
      secret: Boolean(definition.secret),
      /** 仅创始人可改。能拿到这一项的本来就只有创始人，回这个布尔是为了在界面上标出来。 */
      founderOnly: Boolean(definition.founderOnly),
      // 密钥不回原值，只回「配没配」。
      value: definition.secret ? '' : resolved.value,
      configured: Boolean(resolved.value),
      source: resolved.source,
      /** 是否有库内覆盖，决定「恢复为环境变量」能不能点。 */
      dbConfigured: hasDbOverride(definition.key),
      /** 环境变量里配没配，决定删掉覆盖后会落到 env 还是 default。 */
      envConfigured: hasEnvValue(definition.key),
      envKeys: definition.envKeys,
      fallback: definition.secret ? '' : definition.fallback,
      hint: definition.hint || '',
      placeholder: definition.placeholder || '',
      options: definition.options || null,
      min: definition.min ?? null,
      max: definition.max ?? null
    }
  })
}

/**
 * 管理员：系统运行信息 + 可改配置。
 *
 * 分两块：runtime / database / security 这些是**只读快照**，反映这台服务端实际跑成什么样；
 * settings 是可改项，优先级为「后台配的 → 环境变量 → 兜底默认值」，逐项标出当前来源。
 *
 * 不是所有配置都做成可改的，刻意留在环境变量里的那批见 settings.ts 的 ENV_ONLY_KEYS：
 * JWT 密钥是信任根，端口 / 数据库位置在进程启动时就绑定了，
 * 做成可改只会给人一种改了就生效的错觉。
 *
 * 脱敏是硬约束：JWT_SECRET / SMTP_PASSWORD / IMAGE_BED_TOKEN / ADMIN_PASSWORD / 数据库口令
 * 一律只回布尔或来源说明，绝不回原值。
 */
app.get('/api/admin/system', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.view')
  // 当前具备系统查看权限的管理员。
  if (!admin) return

  const database = readDatabase()
  // 当前数据库。
  const dbConnected = isDbReady()
  // 数据库是否已初始化。

  let dbPingError = ''
  // 探活失败原因，连得上就是空串。
  if (dbConnected) {
    try {
      await getDb().ping()
    } catch (error) {
      dbPingError = error instanceof Error ? error.message : String(error)
    }
  }

  response.json(
    ok({
      runtime: {
        nodeEnv: isProduction ? 'production' : (process.env.NODE_ENV || 'development'),
        nodeVersion: process.version,
        platform: `${process.platform} ${process.arch}`,
        port,
        // 秒。前端自己换算成「x 天 y 小时」，服务端不掺展示逻辑。
        uptimeSeconds: Math.floor(process.uptime()),
        startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        memoryMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10
      },
      database: {
        connected: dbConnected && !dbPingError,
        // describe() 只给驱动与库文件路径，不含任何口令。
        target: describeDatabaseTarget(),
        pingError: dbPingError,
        counts: {
          users: database.users.length,
          plugins: database.plugins.length,
          // 快照只装最近 500 条（见 loadDatabase 的 LIMIT），这里给的是快照内的条数，
          // 不是全库总量——页面上要写清楚，否则会被当成全站日志总数。
          logsInSnapshot: database.logs.length
        }
      },
      email: {
        // 有效期与重发间隔已经在 settings 里可改，这里不再重复回一份，免得页面上出现两处数值。
        // 只留这个综合判断：它的口径与发信路径实际用的那一条完全一致（主机 / 账号 / 密码三项齐全）。
        configured: isEmailSendingConfigured()
      },
      security: {
        // 只回「是否为弱值」，不回密钥本身。判断口径与启动时的 [security] 告警完全一致。
        jwtSecretWeak: !jwtSecretFromEnv || jwtSecretFromEnv === 'personal_tools_secret' || jwtSecretFromEnv === 'change_me',
        founderSeedEnabled: String(process.env.ADMIN_SEED_ENABLED || '').trim().toLowerCase() !== 'false',
        // 刻意不做成后台可改的键，页面上要列出来并说明原因，否则「为什么这项改不了」无从查起。
        envOnlyKeys: ENV_ONLY_KEYS
      },
      settings: {
        // 破窗开关打开时，库内覆盖全部失效。页面必须显著提示，否则「改了不生效」查无可查。
        overrideDisabled: isSettingsOverrideDisabled(),
        items: describeSettingItems(isStoreFounder(admin))
      }
    })
  )
})

/**
 * 管理员：写入系统配置覆盖。
 *
 * patch 语义直接透传给 saveSystemSettings：字符串是设值，null 是删除覆盖并回落到环境变量，
 * 没出现的键保持不变。前端「恢复为环境变量」按钮发的就是 null。
 *
 * 写完必须做两件收尾，否则改动要等重启才生效——而「改了没反应」正是这套配置最容易踩的坑：
 * 邮件配置有进程内缓存（连带 SMTP 连接池），trust proxy 是 app 级设置而非中间件。
 * 其余配置（限流、跨域、图床）都在调用点实时读，不需要额外动作。
 *
 * 写入按**配置分组**逐键判权限，不是一个总权限管到底：配置已经拆到官网、邮件、安全等
 * 各自独立的页面，有「改官网」权限的人不该能顺手把接口限流关掉。页面本身仍由 system.view 把门，
 * 所以这里的入口权限也是 system.view——真正的闸在下面那张分组表上。
 *
 * 审计日志只记键名不记值：SMTP 密码、图床令牌要是顺着日志流到「操作日志」页上，
 * 前面所有的脱敏就白做了。
 */
app.put('/api/admin/system/settings', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.view')
  // 当前具备系统查看权限的管理员；改得动哪几项由下面的逐键判定说了算。
  if (!admin) return

  const body = (request.body || {}) as { settings?: unknown }
  // 请求体。
  const patchRaw = (body.settings ?? request.body) as Record<string, unknown>
  // 待写入的配置补丁。
  if (!patchRaw || typeof patchRaw !== 'object' || Array.isArray(patchRaw)) {
    response.status(400).json({ code: 400, message: '请求体必须是配置对象', data: null })
    return
  }

  const patch: Record<string, string | null> = {}
  // 归一化后的补丁。
  for (const [key, value] of Object.entries(patchRaw)) {
    if (value === null) {
      patch[key] = null
      continue
    }
    // 只接受字符串与基本量：对象、数组这类进来只会在库里存成 [object Object]。
    if (typeof value === 'object') {
      response.status(400).json({ code: 400, message: `配置项 ${key} 的值必须是文本`, data: null })
      return
    }
    patch[key] = String(value)
  }

  if (!Object.keys(patch).length) {
    response.status(400).json({ code: 400, message: '没有需要保存的配置项', data: null })
    return
  }

  /*
   * 按分组逐键判权限。
   *
   * 未知键刻意不在这里拦：saveSystemSettings 会以「未知的配置项」把它拒掉，
   * 这里先报一句「缺少权限」只会把真实原因盖住。
   */
  const denied = Object.keys(patch).filter((key) => {
    const permission = settingPermissionOf(key)
    // 该键所属分组要求的权限；null 表示键本身不存在。
    return Boolean(permission && !hasAdminPermission(admin, permission))
  })
  // 当前管理员无权修改的配置键。
  if (denied.length) {
    response.status(403).json({
      code: 403,
      message: `缺少修改权限：${denied.join('、')}。请让创始人到「权限管理」里补上对应的系统设置权限`,
      data: null
    })
    return
  }

  // 仅创始人可改的那几项（打赏收款码）：普通管理员即便手拼请求体也写不进去。
  // GET 那边已经不返回这些项，所以正常界面根本发不出这种请求——这道闸是给绕过界面的人留的。
  if (!isStoreFounder(admin)) {
    const blocked = Object.keys(patch).filter((key) => isFounderOnlySetting(key))
    // 越权的键。
    if (blocked.length) {
      response.status(403).json({ code: 403, message: `配置项 ${blocked.join('、')} 仅限创始人修改`, data: null })
      return
    }
  }

  const result = await saveSystemSettings(getDb(), patch, admin.id)
  // 写入结果。
  if ('error' in result) {
    response.status(400).json({ code: 400, message: result.error, data: null })
    return
  }

  resetEmailConfigCache()
  applyTrustProxy()

  if (result.changed.length) {
    const database = readDatabase()
    // 当前数据库。
    appendLog(database, 'admin', 'system_settings', `修改系统配置：${result.changed.join('、')}`, admin.id)
    await writeDatabase(database)
  }

  response.json(
    ok(
      { changed: result.changed, overrideDisabled: isSettingsOverrideDisabled(), items: describeSettingItems(isStoreFounder(admin)) },
      result.changed.length ? `已保存 ${result.changed.length} 项配置` : '配置无变化'
    )
  )
})

/**
 * 管理员：发一封测试邮件，验证 SMTP 配置是否可用。
 *
 * 收件人固定为**发起请求的管理员自己的邮箱**，请求体里的任何地址都不看。
 * 开放收件人的话这个接口就是一台开放中继：拿到任意管理员令牌即可群发垃圾邮件，
 * 代价是服务器 IP 被各大邮箱拉黑，连注册验证码也一起发不出去。
 * 没绑邮箱就没有合法收件人，直接 400 并说清出路，不要退化成「发给 SMTP 账号自己」。
 */
app.post('/api/admin/system/email-test', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'email.settings')
  // 当前具备邮件配置权限的管理员。这一项随「邮件设置」页走：能改 SMTP 的人才能拿它试发。
  if (!admin) return

  const to = normalizeEmail(admin.email)
  // 收件地址：当前管理员自己的邮箱。
  if (!to) {
    response.status(400).json({
      code: 400,
      message: '当前账号没有绑定邮箱。测试邮件只发给发起人自己，请先在「我的信息」里填写邮箱',
      data: null
    })
    return
  }

  // SMTP 没配齐是 400 而不是下面那个 502：502 的意思是「我发了，对面没收」，
  // 而这里根本还没发出去，要改的是本页上方的邮件分组，不是去查对方邮件服务器。
  // 这一条先于发送判断，也就不会为一次注定失败的连接白等一个 TCP 超时。
  if (!isEmailSendingConfigured()) {
    response.status(400).json({
      code: 400,
      message: 'SMTP 未配置齐全（主机、账号、密码三项缺一不可），请先在「邮件设置」页里补全',
      data: null
    })
    return
  }

  const failure = await sendTestMail(to)
  // 失败原因，null 表示发送成功。
  const database = readDatabase()
  // 当前数据库。
  appendLog(
    database,
    'admin',
    'system_settings',
    failure ? `测试邮件发送失败：${failure}` : `发送测试邮件至 ${to}`,
    admin.id
  )
  await writeDatabase(database)

  if (failure) {
    // 502 而不是 500：错在外部 SMTP 服务或它的配置，本服务本身是好的。
    response.status(502).json({ code: 502, message: '测试邮件发送失败：' + failure, data: null })
    return
  }

  response.json(ok({ to }, `测试邮件已发往 ${to}，请查收（也看一下垃圾邮件箱）`))
})

/**
 * 管理员：为 image 类型的配置项上传一张图片，返回图床外链。
 *
 * 只回地址，**不**顺手写库：写库仍走上面那个 PUT，让「上传」与「保存」保持两步。
 * 一步到位的话，误传一张图就直接换掉了线上的收款码，页面上那个「保存」按钮也就名不副实了。
 *
 * 不复用 /api/avatar/upload 的原因有两条：那条路允许匿名调用（客户端本地登录时没有 JWT），
 * 而改后台配置要有对应分组的修改权限；且它的操作日志写的是 avatar / feedback，
 * 后台改配置的痕迹落在那两个类别下，审计时根本对不上人。
 */
app.post('/api/admin/system/settings/image', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.view')
  // 当前具备系统查看权限的管理员；能传哪一个分组的图由下面的逐键判定说了算。
  if (!admin) return

  try {
    const payload = (request.body || {}) as { key?: string; dataBase64?: string; mimeType?: string; fileName?: string }
    // 上传载荷。
    const key = String(payload.key || '').trim()
    // 目标配置键。
    const definition = SETTING_DEFINITIONS.find((item) => item.key === key && item.type === 'image')
    // 目标配置定义。限定 image 类型，免得这个接口被当成通用图床用。
    if (!definition) {
      response.status(400).json({ code: 400, message: `配置项 ${key || '(空)'} 不是图片类配置`, data: null })
      return
    }

    // 与 PUT 同一道闸，同样是按分组判：往图床传一张官网主视觉，要求的是官网配置权限，
    // 而不是随便哪个能进系统页的人都传得上去。
    const required = settingPermissionOf(definition.key)
    // 该图片项所属分组的修改权限。
    if (required && !hasAdminPermission(admin, required)) {
      response.status(403).json({ code: 403, message: `缺少修改权限：${definition.label}`, data: null })
      return
    }

    // 与 PUT 同一道闸：只挡「保存」不挡「上传」的话，普通管理员照样能把图片传上图床，
    // 拿着返回的外链再去别处用，操作日志上写的却是「上传支付宝收款码」。
    if (definition.founderOnly && !isStoreFounder(admin)) {
      response.status(403).json({ code: 403, message: `${definition.label}仅限创始人修改`, data: null })
      return
    }

    const result = await uploadImageToBed(payload, definition.label, `toolzen-${key.toLowerCase()}`)
    // 图床上传结果。
    if (!result.ok) {
      response.status(result.status).json({ code: result.status, message: result.message, data: null })
      return
    }

    const database = readDatabase()
    // 当前数据库。
    appendLog(database, 'admin', 'system_settings', `上传${definition.label}图片`, admin.id)
    await writeDatabase(database)
    response.json(ok({ url: result.url, src: result.src }, `${definition.label}已上传，记得点「保存」`))
  } catch (error) {
    response.status(500).json({ code: 500, message: error instanceof Error ? error.message : '图片上传失败', data: null })
  }
})

/**
 * 备份区块的公共返回体。
 *
 * canDownload 逐个账号算而不是一个全局开关：这一页普通管理员也能进，
 * 但「把整库副本拿出去」是比「进后台」更高一档的动作，页面得据此决定按钮的死活。
 *
 * canRestore 与 canDownload 同为创始人专属，而且比它更狠：下载只是把账号库拿走，
 * 还原是把整个库**换掉**，包括「谁是管理员」这件事本身。同一条闸门，理由写在下面对应的接口上。
 */
function describeBackups(admin: User) {
  return {
    // 目录路径对管理员不算秘密：同一页的「存储位置」已经在显示库文件的绝对路径了，
    // 而运维要从宿主机把文件取走，就得知道它落在哪。
    dir: getBackupDir(),
    retention: getBackupRetention(),
    canDownload: canManageAdmins(admin),
    canRestore: canManageAdmins(admin),
    /** 已暂存、待下次重启生效的还原任务；没有则为 null。 */
    pendingRestore: getPendingRestore(),
    items: listBackups()
  }
}

/** 管理员：备份列表。 */
app.get('/api/admin/system/backups', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.view')
  // 当前具备系统查看权限的管理员。
  if (!admin) return
  response.json(ok(describeBackups(admin)))
})

/**
 * 管理员：立即做一次全量备份。
 *
 * 备份写在 <DATA_DIR>/backups/ 下，也就是 Docker 挂的那一个卷——落到宿主机上，
 * 容器重建不会带走它。但它与主库同盘，所以只能算「误删/误改的回滚点」，
 * 真要防机器整台没了，还得把文件下载或同步到别处去。
 *
 * 日志刻意记在备份之后：这条记录不在刚生成的那份备份里，时间线才是对的。
 */
app.post('/api/admin/system/backups', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.backups')
  // 当前具备备份管理权限的管理员。
  if (!admin) return

  if (!isDbReady()) {
    response.status(503).json({ code: 503, message: '数据库不可用，无法备份', data: null })
    return
  }

  try {
    const created = await createBackup(getDb())
    // 本次备份的结果。
    const database = readDatabase()
    // 当前数据库。
    const prunedNote = created.pruned.length ? `，自动清理 ${created.pruned.length} 份最旧的备份` : ''
    // 清理说明。
    appendLog(database, 'admin', 'db_backup', `创建数据库备份 ${created.file.name}（${created.file.sizeBytes} 字节）${prunedNote}`, admin.id)
    await writeDatabase(database)

    response.json(
      ok({ ...describeBackups(admin), created: created.file, pruned: created.pruned }, `已创建备份 ${created.file.name}`)
    )
  } catch (error) {
    if (error instanceof BackupBusyError) {
      response.status(409).json({ code: 409, message: error.message, data: null })
      return
    }
    const reason = error instanceof Error ? error.message : String(error)
    // 失败原因。磁盘满、目录只读都会走到这里，原因必须透出来，否则无从排查。
    console.error('[backup] 备份失败：' + reason)
    response.status(500).json({ code: 500, message: '备份失败：' + reason, data: null })
  }
})

/**
 * 管理员：下载备份文件。
 *
 * 这道闸比 requireAdmin 严一档，只放创始人（canManageAdmins）。原因是权限的形状变了：
 * 普通管理员在后台能看到用户列表，但看不到密码哈希——而整库副本里什么都有，
 * 拿到它等于拿到全站账号库的离线副本，可以慢慢跑字典。授予管理员和交出账号库不是一回事。
 *
 * 不能把令牌拼进 URL 换取「点链接就下载」：URL 会进反代访问日志、浏览器历史与 Referer。
 * 前端因此用 Authorization 头取回 Blob 再触发保存（见 admin-frontend 的 downloadBackup）。
 */
app.get('/api/admin/system/backups/:name/download', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.backups')
  // 当前具备备份管理权限的管理员。
  if (!admin) return

  if (!canManageAdmins(admin)) {
    response.status(403).json({ code: 403, message: '整库副本含全部用户的密码哈希，只有创始人可以下载', data: null })
    return
  }

  const name = String(request.params.name || '')
  // 请求的备份文件名。resolveBackupPath 里有白名单正则 + 目录包含检查，越界的一律当不存在。
  const filePath = resolveBackupPath(name)
  // 目标文件的绝对路径。
  if (!filePath) {
    response.status(404).json({ code: 404, message: '备份文件不存在', data: null })
    return
  }

  // 先记日志再发文件：传输可能中途断，但「谁在什么时候取走过账号库」这条记录不能跟着断。
  const database = readDatabase()
  // 当前数据库。
  appendLog(database, 'admin', 'db_backup', `下载数据库备份 ${name}`, admin.id)
  await writeDatabase(database)

  // 显式钉住类型，不让 send 按 .db 后缀去猜——猜出别的类型会让浏览器尝试内联渲染。
  response.type('application/octet-stream')
  response.download(filePath, name, (error) => {
    if (!error) return
    // 用户取消下载、连接被反代掐断都会走到这里，不是服务端故障。
    // 响应头此时通常已经发出去了，再改成 JSON 错误只会把响应写坏。
    console.warn('[backup] 备份下载中断 ' + name + '：' + error.message)
    if (!response.headersSent) {
      response.status(500).json({ code: 500, message: '备份文件读取失败', data: null })
    }
  })
})

/** 管理员：删除一个备份文件。 */
app.delete('/api/admin/system/backups/:name', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.backups')
  // 当前具备备份管理权限的管理员。
  if (!admin) return

  const name = String(request.params.name || '')
  // 待删除的备份文件名。
  // 先删再记日志：deleteBackup 内部做了白名单校验，返回 true 才说明 name 是个合法文件名，
  // 反过来先记日志的话，URL 里塞什么都会原样进审计流水。
  if (!deleteBackup(name)) {
    response.status(404).json({ code: 404, message: '备份文件不存在', data: null })
    return
  }

  const database = readDatabase()
  // 当前数据库。
  appendLog(database, 'admin', 'db_backup', `删除数据库备份 ${name}`, admin.id)
  await writeDatabase(database)

  response.json(ok(describeBackups(admin), `已删除 ${name}`))
})

/** 还原包上传的大小上限。整套数据（库 + 插件包）打出来通常只有几 MB，512MB 是防呆而不是实需。 */
const RESTORE_UPLOAD_MAX_BYTES = 512 * 1024 * 1024

/** 上传还原包时的临时落点：以 `.` 开头，不属于备份目录，也不参与任何保留策略。 */
function restoreUploadTempPath(): string {
  return join(getDataDir(), '.restore-upload')
}

/** 读一个文件开头的若干字节，用于辨认格式。整包读进来只为看 16 字节不划算。 */
function readFileHead(file: string, length: number): Buffer {
  const handle = openSync(file, 'r')
  // 文件句柄。
  try {
    const buffer = Buffer.alloc(length)
    // 读取缓冲。
    const read = readSync(handle, buffer, 0, length, 0)
    return buffer.subarray(0, read)
  } finally {
    closeSync(handle)
  }
}

/** 上传时的展示名：只用于记账与审计，所以去掉分隔符并砍掉长度，不让它带任何路径含义。 */
function sanitizeUploadName(raw: unknown): string {
  const name = String(raw || '').trim().replace(/[\\/]/g, '').slice(0, 120)
  // 清洗后的名字。
  return name || '上传的还原包'
}

/**
 * 管理员：把一份已有的备份暂存为「待还原」，下次启动时生效。
 *
 * 为什么只暂存、不当场换：换库等于把正在操作的管理员自己的账号也一并换掉，中途失败会留下
 * 一半新一半旧的状态，而后台本身就跑在这个库上，连个显示错误的地方都没有。完整的理由写在
 * server/src/restore.ts 的模块注释里。
 *
 * 这一道闸与下载同级（只看创始人）。下载是把账号库拿走，还原是把它换掉——包括换掉
 * 「谁是管理员」这件事本身。能理解成「能下载的人自然能还原」的说法不成立：
 * 下载是可审计的一次拷贝，还原是覆盖，出了错没有第二次机会。
 */
app.post('/api/admin/system/backups/:name/restore', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.backups')
  // 当前具备备份管理权限的管理员。
  if (!admin) return
  if (!canManageAdmins(admin)) {
    response.status(403).json({ code: 403, message: '还原会替换整个账号库，只有创始人可以操作', data: null })
    return
  }

  const name = String(request.params.name || '')
  // 待还原的备份文件名。resolveBackupPath 里有白名单正则 + 目录包含检查，越界的一律当不存在。
  const filePath = resolveBackupPath(name)
  // 目标文件的绝对路径。
  if (!filePath) {
    response.status(404).json({ code: 404, message: '备份文件不存在', data: null })
    return
  }

  const kind = name.endsWith('.zip') ? 'full' : 'db'
  // 备份形态。
  // 完整包先把清单读一遍：格式不对当场拒掉，别等到下次启动、服务都起不来的时候才发现。
  if (kind === 'full') {
    try {
      await readBackupManifest(filePath)
    } catch (error) {
      response.status(400).json({
        code: 400,
        message: error instanceof Error ? error.message : '备份包无法解析',
        data: null
      })
      return
    }
  }

  stageRestore(filePath, {
    sourceName: name,
    kind,
    sizeBytes: statSync(filePath).size,
    requestedAt: new Date().toISOString(),
    requestedBy: { id: admin.id, username: admin.username }
  })

  const database = readDatabase()
  // 当前数据库。
  appendLog(database, 'admin', 'db_restore', `暂存还原 ${name}（${kind === 'full' ? '库与插件包' : '仅数据库'}），下次启动生效`, admin.id)
  await writeDatabase(database)

  response.json(ok(describeBackups(admin), `已暂存 ${name}，重启服务后生效`))
})

/**
 * 管理员：上传一个还原包并暂存。
 *
 * 这条路是给「服务器已经重建、本机没有任何备份」准备的——后台自己列出备份的前提是
 * 数据目录还在，而那种情况下它多半已经不在了。
 *
 * 正文按流写盘，不用 express.json / express.raw：那两个都是先把整个请求体收进内存再交给
 * 处理器，几百 MB 的上传能直接把进程撑爆。这里边收边写、边数字节，超限就掐断。
 */
app.post('/api/admin/system/restore/upload', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.backups')
  // 当前具备备份管理权限的管理员。
  if (!admin) return
  if (!canManageAdmins(admin)) {
    response.status(403).json({ code: 403, message: '还原会替换整个账号库，只有创始人可以操作', data: null })
    return
  }

  const temp = restoreUploadTempPath()
  // 上传临时文件。
  let written = 0
  // 已接收字节数。
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      written += chunk.length
      if (written > RESTORE_UPLOAD_MAX_BYTES) {
        callback(new Error('还原包超过 512MB 上限'))
        return
      }
      callback(null, chunk)
    }
  })

  try {
    await pipeline(request, counter, createWriteStream(temp, { flags: 'w' }))
  } catch (error) {
    rmSync(temp, { force: true })
    const reason = error instanceof Error ? error.message : String(error)
    // 原因要透出来：超限、磁盘满、连接断掉，处理方式完全不同。
    response.status(400).json({ code: 400, message: '还原包接收失败：' + reason, data: null })
    return
  }

  try {
    const head = readFileHead(temp, 16)
    // 文件头。
    const isZip = head.subarray(0, 4).toString('latin1') === 'PK'
    // 是不是 zip。
    const isSqlite = head.subarray(0, 15).toString('latin1') === 'SQLite format 3'
    // 是不是裸库文件。

    if (!isZip && !isSqlite) {
      response.status(400).json({ code: 400, message: '无法识别的文件：既不是完整备份包（zip），也不是 SQLite 库文件', data: null })
      return
    }

    const kind = isZip ? 'full' : 'db'
    // 上传的形态。
    if (isZip) {
      // 与「暂存已有备份」同一道校验：清单读不出来的包不许进暂存区。
      await readBackupManifest(temp)
    }

    const sourceName = sanitizeUploadName(request.query.name)
    // 展示用文件名。
    stageRestore(temp, {
      sourceName,
      kind,
      sizeBytes: written,
      requestedAt: new Date().toISOString(),
      requestedBy: { id: admin.id, username: admin.username }
    })

    const database = readDatabase()
    // 当前数据库。
    appendLog(database, 'admin', 'db_restore', `上传并暂存还原包 ${sourceName}（${written} 字节，${kind === 'full' ? '库与插件包' : '仅数据库'}），下次启动生效`, admin.id)
    await writeDatabase(database)

    response.json(ok(describeBackups(admin), `已暂存 ${sourceName}，重启服务后生效`))
  } catch (error) {
    response.status(400).json({ code: 400, message: error instanceof Error ? error.message : '还原包校验失败', data: null })
  } finally {
    rmSync(temp, { force: true })
  }
})

/** 管理员：取消已暂存、尚未生效的还原。 */
app.delete('/api/admin/system/restore', async (request, response) => {
  const admin = requireAdminPermission(request, response, 'system.backups')
  // 当前具备备份管理权限的管理员。
  if (!admin) return
  if (!canManageAdmins(admin)) {
    response.status(403).json({ code: 403, message: '还原会替换整个账号库，只有创始人可以操作', data: null })
    return
  }

  const pending = getPendingRestore()
  // 当前待还原的任务。
  if (!pending) {
    response.status(404).json({ code: 404, message: '当前没有待生效的还原', data: null })
    return
  }

  cancelRestore()

  const database = readDatabase()
  // 当前数据库。
  appendLog(database, 'admin', 'db_restore', `取消待生效的还原 ${pending.sourceName}`, admin.id)
  await writeDatabase(database)

  response.json(ok(describeBackups(admin), `已取消还原 ${pending.sourceName}`))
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
 * 把一张图片代理上传到 K-Vault 图床，返回可直接访问的完整 URL。
 *
 * 抽出来是因为有两条入口共用它：客户端的头像 / 反馈截图（无需登录），
 * 与后台的系统配置图片（要 system.settings 权限）。两边只在权限与操作日志上不同，
 * 「怎么传、传什么才算合法」必须是同一份代码——否则哪天收紧了体积或格式白名单，
 * 另一条入口会静默地留在旧规则上。
 *
 * 不抛异常，失败一律以 { ok: false, status, message } 返回，让调用方决定怎么响应。
 * subject 只进提示语（「头像」/「截图」/「图片」）。
 */
async function uploadImageToBed(
  payload: { dataBase64?: string; mimeType?: string; fileName?: string },
  subject: string,
  fileNamePrefix: string
): Promise<{ ok: true; url: string; src: string } | { ok: false; status: number; message: string }> {
  const imageBedToken = getImageBedToken()
  // 当前生效的图床令牌。
  if (!imageBedToken) {
    return { ok: false, status: 500, message: `服务端未配置图床访问令牌，无法上传${subject}` }
  }
  const mimeType = String(payload.mimeType || 'image/jpeg').split(';')[0].trim() || 'image/jpeg'
  // 上传 MIME 类型。
  if (!/^image\/(jpeg|jpg|png|webp|gif)$/i.test(mimeType)) {
    return { ok: false, status: 400, message: `仅支持 JPG / PNG / WebP / GIF ${subject}` }
  }
  const base64Body = String(payload.dataBase64 || '').includes(',')
    ? String(payload.dataBase64 || '').split(',').pop() || ''
    : String(payload.dataBase64 || '')
  // 去掉 data URL 前缀后的 base64 内容。
  const fileBuffer = Buffer.from(base64Body, 'base64')
  // 图片二进制内容。
  if (!fileBuffer.length) {
    return { ok: false, status: 400, message: `${subject}数据为空` }
  }
  if (fileBuffer.length > 8 * 1024 * 1024) {
    return { ok: false, status: 400, message: `${subject}文件不能超过 8MB` }
  }
  const extension = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : mimeType.includes('gif') ? 'gif' : 'jpg'
  // 文件扩展名。
  const fileName = String(payload.fileName || `${fileNamePrefix}-${Date.now()}.${extension}`).replace(/[^\w.\-]+/g, '_')
  // 上传文件名。
  const formData = new FormData()
  // K-Vault 上传表单。
  formData.append('file', new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), fileName)
  const uploadResponse = await fetch(`${getImageBedUrl()}/api/v1/upload`, {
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
    return {
      ok: false,
      status: 502,
      message: uploadResponse.ok ? '图床返回了无法解析的响应' : `图床上传失败（HTTP ${uploadResponse.status}）`
    }
  }
  if (!uploadResponse.ok) {
    const rawError = typeof responseJson === 'object' && responseJson && 'error' in responseJson
      ? String((responseJson as { error?: unknown }).error || '图床上传失败')
      : `图床上传失败（HTTP ${uploadResponse.status}）`
    // 图床错误信息。
    return {
      ok: false,
      status: 502,
      message: uploadResponse.status === 401 || uploadResponse.status === 403
        ? '图床 Token 无效或权限不足，请检查服务端 IMAGE_BED_TOKEN'
        : rawError
    }
  }
  const src = extractImageBedSrc(responseJson)
  // 图床返回的相对或绝对路径。
  if (!src) {
    return { ok: false, status: 502, message: '图床未返回图片地址' }
  }
  const url = /^https?:\/\//i.test(src) ? src : `${getImageBedUrl()}${src.startsWith('/') ? src : `/${src}`}`
  // 可直接访问的图片完整 URL。
  return { ok: true, url, src }
}

/**
 * 服务端代理上传图片到 K-Vault，Token 仅存在于服务端。
 *
 * 路径名留在 avatar 上是为了不动已发布的客户端；实际服务两个场景，用 scene 区分，
 * 差别只在操作日志与提示措辞。反馈截图必须走这条：attachments 只收 http(s) 地址，
 * 客户端手里也没有图床令牌。
 */
app.post('/api/avatar/upload', async (request, response) => {
  try {
    // 桌面端本地登录不一定有后端 JWT；图床密钥仍只在服务端，此接口允许无 JWT 调用。
    const authUser = getAuthenticatedUser(request.headers.authorization)
    // 可选认证用户，用于写操作日志。
    const payload = request.body as { dataBase64?: string; mimeType?: string; fileName?: string; scene?: string }
    // 客户端上传载荷。
    const scene = payload.scene === 'feedback' ? 'feedback' : 'avatar'
    // 上传场景。只决定操作日志与提示措辞，图床通道、格式与体积上限两边完全一致；
    // 不传就是头像，老客户端的行为一个字都不变。
    const subject = scene === 'feedback' ? '截图' : '头像'
    // 提示语里的主体称呼。
    const result = await uploadImageToBed(payload, subject, `toolzen-${scene}`)
    // 图床上传结果。
    if (!result.ok) {
      response.status(result.status).json({ code: result.status, message: result.message, data: null })
      return
    }
    const database = readDatabase()
    // 当前数据库。
    appendLog(database, scene, result.src, scene === 'feedback' ? 'Upload feedback screenshot via image bed' : 'Upload avatar via image bed', authUser?.id || 1)
    await writeDatabase(database)
    response.json(ok({ url: result.url, src: result.src }, `${subject}上传成功`))
  } catch (error) {
    response.status(500).json({ code: 500, message: error instanceof Error ? error.message : '图片上传失败', data: null })
  }
})

app.use(['/api/user/plugins', '/api/plugins', '/api/search', '/api/logs'], requireAuthenticatedRequest)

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

app.get('/api/search', async (request, response) => {
  const database = readDatabase()
  // 当前数据库。
  const userId = getRequestUserId(request)
  // 当前用户 ID。
  const keyword = String(request.query.keyword || '')
  // 查询关键词。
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
  const results = sortSearchResults(pluginResults).map(toPublicSearchResult)
  // 全部搜索结果。
  if (results.length && keyword.trim()) {
    appendLog(database, 'search', keyword, 'Search matched ' + results.length + ' items', userId)
    await writeDatabase(database)
  }

  response.json(ok(results))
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

/**
 * 打赏配置：客户端个人中心的打赏页用它决定「菜单要不要出现、展示哪几张收款码」。
 *
 * 不要求登录：打赏是纯付出的动作，没有任何理由拦在登录之后；这也是它放在 /api/app 下的原因。
 * 关闭时连地址一起清空，只回 enabled: false——收款码地址是公网可访问的图床外链，
 * 开关都关了还把它交出去，就等于关不掉。
 *
 * 三项都在调用点读，后台改完立刻生效（见 server/src/settings.ts 顶部说明）。
 */
app.get('/api/app/donation', (_request, response) => {
  const enabled = getSettingBoolean('DONATION_ENABLED')
  // 打赏入口是否开启。
  response.json(
    ok({
      enabled,
      alipayQr: enabled ? getSettingString('DONATION_ALIPAY_QR') : '',
      wechatQr: enabled ? getSettingString('DONATION_WECHAT_QR') : ''
    })
  )
})

/**
 * 官网公开配置：只返回品牌、展示内容与 SEO 元信息，不返回任何后台密钥。
 *
 * 键清单来自 settings.ts 的 SITE_PUBLIC_KEYS，官网前端启动时通过该接口获取配置。
 */
app.get('/api/app/site', (_request, response) => {
  response.json(ok({ settings: readSitePublicSettings() }))
})

/** 搜索引擎规则：由前端站点反代到 API，配置变化后立即生效。 */
app.get('/api/app/robots.txt', (request, response) => {
  response.type('text/plain; charset=utf-8').send(buildRobotsTxt(request))
})

/** 官网站点地图：由前端站点反代到 API，避免静态文件与后台配置脱节。 */
app.get('/api/app/sitemap.xml', (request, response) => {
  response.type('application/xml; charset=utf-8').send(buildSitemapXml(request))
})

app.get('/api/health/db', async (_request, response) => {
  if (!isDbReady()) {
    response.status(503).json({ code: 503, message: '数据库尚未初始化', data: { connected: false, driver: null, database: null } })
    return
  }

  const db = getDb()
  // 当前数据库客户端。
  const target = { driver: 'sqlite', database: db.describe() }
  // 连接目标描述，不含密码。
  try {
    await db.ping()
    response.json(ok({ connected: true, ...target }))
  } catch (error) {
    response.status(503).json({ code: 503, message: error instanceof Error ? error.message : 'database error', data: { connected: false, ...target } })
  }
})

/** 插件商店：目录 / 第三方上传 / 审核发布（见 server/src/store.ts 与 docs/plugin-spec.md）。 */
registerStoreRoutes(app, {
  ok,
  requireAuthenticatedRequest,
  hasAdminPermission: requestHasAdminPermission,
  port
})

/** 桌面应用版本：后台发布、客户端查询与安装包下载。 */
registerAppReleaseRoutes(app, {
  ok,
  requireReleaseAdmin,
  getDb
})

/** 意见反馈：用户端提交与追问、后台查看与回复（见 server/src/feedback.ts）。 */
registerFeedbackRoutes(app, {
  ok,
  getDb,
  getAuthenticatedUser,
  requireAdminPermission,
  appendAuditLog: async (target, detail, userId) => {
    const database = readDatabase()
    // 当前数据库快照。
    appendLog(database, 'feedback', target, detail, userId)
    await writeDatabase(database)
  }
})

/** 客户端日志：桌面端上报、后台查看（见 server/src/client-log-reports.ts）。 */
registerClientLogRoutes(app, {
  ok,
  getDb,
  getAuthenticatedUser,
  requireAdminPermission
})

/** AI 对话平台服务：配置下发、签名票据、流式代理与每日额度（见 server/src/ai-chat.ts）。 */
registerAiChatRoutes(app, {
  ok,
  getDb,
  getAuthenticatedUser,
  requireAdminPermission
})

/** AI 翻译：与对话共用票据与插件额度，但上游地址与密钥来自自己那一组配置（见 server/src/ai-translate.ts）。 */
registerAiTranslateRoutes(app, {
  ok,
  getDb,
  getAuthenticatedUser
})

/** AI 生视频：异步任务（提交 / 轮询 / 代理转发），并托管参考图供上游公开取用（见 server/src/ai-video.ts）。 */
registerAiVideoRoutes(app, {
  ok,
  getDb,
  getAuthenticatedUser
})

/** SQLite 数据管理：仅创始人可查看和修改全部业务表。 */
registerSqliteAdminRoutes(app, {
  ok,
  requireFounder: requireFounderRequest,
  getDb,
  onMutation: async (table) => {
    if (table === 'system_settings') {
      await loadSystemSettings(getDb())
      resetEmailConfigCache()
      applyTrustProxy()
    }
    if (table === 'app_releases') await ensureAppReleaseLatestSelections(getDb())
  }
})

// Unauthorized error handler for getRequestUserId failures.
app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
  if (error instanceof Error && error.message === 'Unauthorized') {
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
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
      console.log('ToolZen server running at http://localhost:' + port)
      console.log('已连接 ' + describeDatabaseTarget())
      // 排在 listen 回调里而不是 initializeStorage 里：先能对外服务，再开始占用数据库
      // 串行队列的后台活儿。自动备份默认是关的，这一步只是把 tick 挂上去。
      startScheduler(requireDbClient())
      if (isEmailSendingConfigured()) {
        console.log('[email] SMTP 已配置，注册邮箱验证码将真实发信')
      } else if (isProduction) {
        console.error('[email] 未配置 SMTP，注册接口会因发不出验证码而失败：裸机部署在 server/.env 补齐 SMTP_HOST / SMTP_USERNAME / SMTP_PASSWORD；Docker 部署改仓库根目录 .env（镜像里没有 server/.env，容器只认 compose environment 白名单里的变量）')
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
