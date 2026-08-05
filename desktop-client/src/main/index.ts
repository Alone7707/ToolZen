import { app, BrowserWindow, Menu, Notification, Tray, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, shell } from 'electron'
import { createHash } from 'node:crypto'
import { screen } from 'electron'
import { nativeTheme } from 'electron'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { createWebDavBackupArchive, downloadWebDavBackup, listWebDavBackups, readWebDavBackupArchive, testWebDavConnection, uploadWebDavBackup, type WebDavConnectionSettings } from './webdavBackup'

type UserRecord = { id: number; username: string; nickname: string; email?: string; avatar?: string; createdAt: string; lastLoginAt?: string }
// 服务端账号的本地缓存。账号与密码由服务端权威保管，这里只留展示用的资料，绝不存任何凭据。
type ServerUserProfile = { id: number; username: string; nickname: string; email?: string | null; avatar?: string | null; lastLoginTime?: string | null }
type UserProfile = { id: number; username: string; nickname: string; email?: string; avatar?: string }
type QuickLink = { id: number; title: string; url: string; icon?: string; keywords: string; category: string; sortOrder?: number; openCount: number; favorite: boolean; status?: number; createdAt: string }
type ClipboardRecord = { id: number; content: string; contentType?: string; favorite: boolean; sourceApp: string; createdAt: string }
type CommandRecord = { id: number; name: string; key: string; type: 'open_url' | 'open_path' | 'open_app' | 'open_file' | 'script'; value: string; runCount: number; createdAt: string }
type PluginClipboardRule = { name: string; pattern: string; example: string; action: string; matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color' | 'image'; regex?: string; regexFlags?: string }
type PluginFeatureCmd = string | { type: 'regex'; match: string; flags?: string } | { type: 'over'; minLength?: number; maxLength?: number } | { type: 'img' }
type PluginFeatureItem = { name: string; description: string; code?: string; cmds?: PluginFeatureCmd[] }
type PluginRecord = { id: number; name: string; code: string; description: string; keywords: string[]; enabled: boolean; pluginType?: 'builtin' | 'local' | 'remote'; entry?: string; icon?: string; version?: string; author?: string; permissions?: string[]; config?: Record<string, string | number | boolean>; tone?: string; clipboardRules?: PluginClipboardRule[]; features?: PluginFeatureItem[]; /** 官方插件：随客户端默认安装，不可安装/卸载。 */ official?: boolean }
type LocalApplication = { id: string; name: string; path: string; keywords: string; icon?: string; targetPath?: string; iconPath?: string }
type ShortcutApplicationDetails = { targetPath: string; iconPath: string }
type OperationLog = { id: number; type: string; target: string; detail: string; createdAt: string }
type SearchHistoryRecord = { id: number; keyword: string; resultType: string; title: string; description: string; createdAt: string }
type LauncherItemType = 'app' | 'plugin' | 'link' | 'command' | 'history'
type RecentLauncherType = 'app' | 'plugin'
type RecentLauncherRecord = { id: number; itemKey: string; itemType: RecentLauncherType; title: string; description: string; icon?: string; applicationPath?: string; targetPath?: string; pluginCode?: string; lastUsedAt: string }
type RecentLauncherPayload = Omit<RecentLauncherRecord, 'id' | 'lastUsedAt'>
type PinnedLauncherRecord = { id: number; userId: number; itemKey: string; itemType: LauncherItemType; title: string; description: string; icon?: string; keyword?: string; applicationPath?: string; targetPath?: string; createdAt: string }
type PinnedLauncherPayload = Omit<PinnedLauncherRecord, 'id' | 'userId' | 'createdAt'>
type Settings = { shortcut: string; theme: 'light' | 'dark' | 'system'; clipboardEnabled: boolean; clipboardAutoCleanup: boolean; clipboardRetentionHours: number; clipboardFilterSensitive: boolean; searchHistoryEnabled: boolean; maxClipboard: number; maxSearchHistory: number; opacity: number; sessionResetSeconds: number; autoLaunch: boolean; autoUpdate: boolean; apiBaseUrl: string; syncEnabled: boolean; serverToken: string; webdavUrl: string; webdavUsername: string; webdavPassword: string; webdavRemotePath: string }
type AppData = { users: UserRecord[]; currentUserId: number | null; quickLinks: QuickLink[]; clipboard: ClipboardRecord[]; commands: CommandRecord[]; plugins: PluginRecord[]; logs: OperationLog[]; searchHistory: SearchHistoryRecord[]; recentLaunchers: RecentLauncherRecord[]; pinnedLaunchers: PinnedLauncherRecord[]; settings: Settings }
type ServerResponse<T> = { code: number; message: string; data: T }
type PluginManifest = { name: string; code: string; description?: string; keywords?: string[]; entry?: string; icon?: string; version?: string; author?: string; permissions?: string[]; config?: Record<string, string | number | boolean> }
type RendererSmokeStatus = { applicationImageCount: number; applicationLetterIconCount: number; qqImageCount: number; qqLetterIconCount: number; iconTitleWhiteSpace: string; launcherTitleWhiteSpace: string; navigationControlCount: number; profileButtonCount: number; profileButtonIsCircular: boolean; profileOpensSettings: boolean; shortcutRerecordCtrlSpace: boolean; shortcutRecordingResetAfterViewChange: boolean; webDavUrlInputPresent: boolean; webDavRemotePathDefault: boolean; webDavTestButtonPresent: boolean; webDavBackupButtonPresent: boolean; webDavBackupSelectPresent: boolean; webDavRefreshButtonPresent: boolean; webDavRestoreButtonPresent: boolean; legacySyncButtonsAbsent: boolean; bodyFontSize: number; searchInputFontSize: number; searchBoxHeight: number; recentTileCount: number; recentTitles: string[]; recentToggleVisible: boolean; recentToggleText: string; recentInitiallyExpanded: boolean; recentCollapsedHeight: number; recentScrollHeight: number; recentFirstRowHeight: number; recentTileWidth: number; recentIconWidth: number; recentColumnGap: number; recentHeightTransitionSmooth: boolean; recentExpanded: boolean; recentExpandedHeight: number; recentExpandedScrollHeight: number; recentCollapseText: string; recentCollapsedAfterToggle: boolean } & PersonalCenterSmokeStatus

type PersonalCenterSmokeStatus = { personalCenterFillsWorkspace: boolean; personalCenterHasNoModalOverlay: boolean; personalCenterScrollable: boolean; personalCenterHeightTransitionSmooth: boolean; personalCenterOffsetLeft: number; personalCenterOffsetTop: number; personalCenterWidthDelta: number; personalCenterHeightDelta: number; settingsAccountDefaultVisible: boolean; accountPanelSingleColumn: boolean; accountSectionCount: number; accountSectionsDoNotOverlap: boolean; settingsSidebarNavigationWorks: boolean; settingsControlTypesGrouped: boolean; settingsToggleHeightsUniform: boolean; settingsSystemThemeFollowsOs: boolean; settingsWindowHeight: number; adaptiveWindowHeight: number }
type WindowHeightPayload = { height: number; minimumHeight?: number; animate?: boolean; durationMs?: number }

let mainWindow: BrowserWindow | null = null
// 主窗口实例。
let tray: Tray | null = null
// 系统托盘实例。
let lastClipboardText = ''
// 最近一次采集的剪贴板文本。
let lastShortcutClipboardCandidate = ''
// 最近一次因快捷键唤出而推送给渲染层的剪贴板候选（相同内容只推一次）。
let lastShortcutClipboardImageHash = ''
// 最近一次推送的剪贴板图片指纹（相同图片只推一次）。
let clipboardTimer: NodeJS.Timeout | null = null
// 剪贴板轮询定时器。
let windowHeightAnimationTimer: NodeJS.Timeout | null = null
// 主窗口高度过渡动画定时器。
let windowVisibilityLockCount = 0
// 需要保持主窗口显示的活动锁数量。
let windowVisibilityGuardUntil = 0
// 可见性锁释放后继续忽略失焦隐藏的截止时间。
let mainWindowHiddenAt = 0
// 主窗口最近一次隐藏的时间戳（0 表示当前可见或尚未隐藏过）。
let mainWindowSessionClean = true
// 渲染层是否已确认界面处于初始态（隐藏期间完成重置后由渲染层回执置真）。
let pendingShowOptions: { followCursorDisplay?: boolean } | null = null
// 等待渲染层完成会话重置后再执行的显示动作参数。
let pendingShowTimer: NodeJS.Timeout | null = null
// 会话重置回执超时兜底定时器。
let shortcutRegistered = false
// 全局快捷键注册状态。
let shortcutSuspendedForRecording = false
// 录制期间是否暂停全局快捷键。
let shortcutRecordingCaptureRegistered = false
// 录制期间 Ctrl+Space 捕获快捷键是否注册成功。
let activeRegisteredShortcut = ''
// 当前已注册的全局快捷键。
let trayMenuLabels: string[] = []
// 系统托盘菜单标签。
const iconCache = new Map<string, string>()
// 应用图标内存缓存。
const mainWindowSkipsTaskbar = true
// 主窗口是否从系统任务栏隐藏。
const mainWindowMinimumWidth = 680
// 主窗口最小宽度。
const mainWindowMinimumHeight = 140
// 普通内容场景允许的最小窗口高度（高度以内容自适应为准，此值仅为硬下限）。
const mainWindowMaximumHeight = 720
// 主窗口自适应高度上限。
const mainWindowVerticalOffset = 100
// 主窗口相对当前显示器工作区中心向上的偏移距离。
const mainWindowHeightAnimationDuration = 120
// 主窗口高度过渡动画默认时长（内容增删等轻微变化）。
const mainWindowHeightAnimationMaxDuration = 600
// 渲染层可请求的最长动画时长，防止异常值把窗口卡在动画里。
const mainWindowSessionResetTimeout = 400
// 等待渲染层完成隐藏态会话重置的最长毫秒数，超时直接显示窗口。
// 正常路径只需一次 nextTick + 高度同步（数毫秒），此值仅用于渲染层卡死时不阻塞唤出。
const mainWindowHeightAnimationFrameMs = 16
// 高度动画帧间隔（约 60fps，与渲染层 CSS 过渡同频，避免窗口边框比内容明显跳帧）。
const mainWindowHeightAnimationMinDelta = 4
// 小于该像素差时跳过动画，直接落地。

const defaultPlugins: PluginRecord[] = [
  { id: 1, name: '编码助手', code: 'encoding_assistant', description: '编码、解码、哈希与常用格式转换', keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'], enabled: true, pluginType: 'builtin', official: true, version: '1.0.0', author: 'system', icon: '<>', tone: 'sky' }
]
// 内置插件清单。
const builtinPluginCodes = new Set(['encoding_assistant'])
// 当前允许保留的内置插件编码。
const removedBuiltinPluginCodes = new Set(['json_formatter', 'base64_tool', 'url_codec', 'timestamp_converter', 'qrcode_generator', 'text_tool', 'calculator'])
// 已删除的旧版内置插件编码。
const defaultSettings: Settings = { shortcut: 'CommandOrControl+Space', theme: 'system', clipboardEnabled: true, clipboardAutoCleanup: true, clipboardRetentionHours: 168, clipboardFilterSensitive: true, searchHistoryEnabled: true, maxClipboard: 100, maxSearchHistory: 100, opacity: 96, sessionResetSeconds: 30, autoLaunch: false, autoUpdate: false, apiBaseUrl: process.env.ATOOLBOX_API_BASE_URL || 'http://localhost:3000', syncEnabled: false, serverToken: '', webdavUrl: '', webdavUsername: '', webdavPassword: '', webdavRemotePath: '/AToolBox/backups' }
// 默认设置。
const defaultData: AppData = { users: [], currentUserId: null, quickLinks: [{ id: 1, title: 'GitHub', url: 'https://github.com', keywords: 'github,code', category: 'Dev', sortOrder: 0, openCount: 0, favorite: true, status: 1, createdAt: new Date().toISOString() }, { id: 2, title: 'ChatGPT', url: 'https://chat.openai.com', keywords: 'ai,chatgpt', category: 'AI', sortOrder: 1, openCount: 0, favorite: true, status: 1, createdAt: new Date().toISOString() }], clipboard: [], commands: [{ id: 1, name: 'Open GitHub', key: 'github', type: 'open_url', value: 'https://github.com', runCount: 0, createdAt: new Date().toISOString() }], plugins: defaultPlugins, logs: [], searchHistory: [], recentLaunchers: [], pinnedLaunchers: [], settings: defaultSettings }
// 默认应用数据。

/**
 * 迁移旧版默认快捷键并保留用户自定义值。
 */
function normalizeShortcut(shortcut?: string): string {
  return !shortcut || shortcut === 'Alt+Space' ? defaultSettings.shortcut : shortcut
}

/**
 * 规范化窗口隐藏后重置秒数，默认 30，范围 0-3600。
 * 0 表示隐藏后立即重置。
 */
function normalizeSessionResetSeconds(value?: number): number {
  if (value === undefined || value === null || Number.isNaN(Number(value))) return defaultSettings.sessionResetSeconds
  return Math.min(3600, Math.max(0, Math.round(Number(value))))
}

/**
 * 规范化设置对象，补齐缺失字段并校正合法范围。
 */
function normalizeSettings(settings?: Partial<Settings> & Record<string, unknown>): Settings {
  const merged = {
    ...defaultSettings,
    ...(settings || {}),
    shortcut: normalizeShortcut(settings?.shortcut),
    sessionResetSeconds: normalizeSessionResetSeconds(settings?.sessionResetSeconds as number | undefined)
  }
  // 合并后的设置。
  // 清理历史误写入客户端的图床密钥字段，避免残留在本地配置。
  delete (merged as Record<string, unknown>).imageBedUrl
  delete (merged as Record<string, unknown>).imageBedToken
  return {
    shortcut: merged.shortcut,
    theme: merged.theme,
    clipboardEnabled: merged.clipboardEnabled,
    clipboardAutoCleanup: merged.clipboardAutoCleanup,
    clipboardRetentionHours: merged.clipboardRetentionHours,
    clipboardFilterSensitive: merged.clipboardFilterSensitive,
    searchHistoryEnabled: merged.searchHistoryEnabled,
    maxClipboard: merged.maxClipboard,
    maxSearchHistory: merged.maxSearchHistory,
    opacity: merged.opacity,
    sessionResetSeconds: merged.sessionResetSeconds,
    autoLaunch: merged.autoLaunch,
    autoUpdate: merged.autoUpdate,
    apiBaseUrl: merged.apiBaseUrl,
    syncEnabled: merged.syncEnabled,
    serverToken: merged.serverToken,
    webdavUrl: merged.webdavUrl,
    webdavUsername: merged.webdavUsername,
    webdavPassword: merged.webdavPassword,
    webdavRemotePath: merged.webdavRemotePath
  }
}

/**
 * 获取头像磁盘缓存文件路径。
 */
function getAvatarCachePath(): string {
  return join(app.getPath('userData'), 'avatar-cache.json')
}

/**
 * 去掉头像 URL 上的缓存破坏参数，得到稳定键。
 */
function normalizeAvatarSourceUrl(url: string): string {
  const trimmed = url.trim()
  // 原始地址。
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('file:') || trimmed.startsWith('blob:')) return trimmed
  try {
    const parsed = new URL(trimmed)
    // 绝对地址。
    parsed.searchParams.delete('t')
    return parsed.toString()
  } catch {
    return trimmed
  }
}

/**
 * 读取头像本地缓存表。
 */
function readAvatarCache(): Record<string, string> {
  const cachePath = getAvatarCachePath()
  // 缓存文件路径。
  if (!existsSync(cachePath)) return {}
  try {
    return JSON.parse(readFileSync(cachePath, 'utf-8')) as Record<string, string>
  } catch {
    return {}
  }
}

/**
 * 写入头像本地缓存表。
 */
function writeAvatarCache(cache: Record<string, string>): void {
  const cachePath = getAvatarCachePath()
  // 缓存文件路径。
  mkdirSync(dirname(cachePath), { recursive: true })
  writeFileSync(cachePath, JSON.stringify(cache), 'utf-8')
}

/**
 * 将远程头像下载为 data URL 并写入本地缓存。
 */
async function cacheRemoteAvatar(remoteUrl: string): Promise<string | null> {
  const sourceUrl = normalizeAvatarSourceUrl(remoteUrl)
  // 稳定远程地址。
  if (!sourceUrl || sourceUrl.startsWith('data:') || sourceUrl.startsWith('file:') || sourceUrl.startsWith('blob:')) return sourceUrl || null
  const cacheKey = createHash('sha1').update(sourceUrl).digest('hex')
  // 缓存键。
  const cache = readAvatarCache()
  // 当前缓存表。
  if (cache[cacheKey]) return cache[cacheKey]
  try {
    const response = await fetch(sourceUrl)
    // 远程头像响应。
    if (!response.ok) return null
    const mimeType = (response.headers.get('content-type') || 'image/jpeg').split(';')[0].trim() || 'image/jpeg'
    // 图片 MIME。
    if (!mimeType.startsWith('image/')) return null
    const buffer = Buffer.from(await response.arrayBuffer())
    // 图片二进制。
    if (!buffer.length || buffer.length > 8 * 1024 * 1024) return null
    const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`
    // 本地 data URL。
    cache[cacheKey] = dataUrl
    // 仅保留最近 30 个，避免无限膨胀。
    const entries = Object.entries(cache)
    // 缓存条目。
    if (entries.length > 30) {
      const trimmed = Object.fromEntries(entries.slice(entries.length - 30))
      // 裁剪后的缓存。
      writeAvatarCache(trimmed)
    } else {
      writeAvatarCache(cache)
    }
    return dataUrl
  } catch {
    return null
  }
}

/**
 * 同步解析可展示头像：优先本地 data URL 缓存，未命中时返回远程地址并后台缓存。
 */
function resolveAvatarForDisplay(avatar?: string | null, prefetch = true): string | undefined {
  if (!avatar) return undefined
  const sourceUrl = normalizeAvatarSourceUrl(avatar)
  // 稳定来源地址。
  if (!sourceUrl) return undefined
  if (sourceUrl.startsWith('data:') || sourceUrl.startsWith('file:') || sourceUrl.startsWith('blob:')) return sourceUrl
  const cacheKey = createHash('sha1').update(sourceUrl).digest('hex')
  // 缓存键。
  const cached = readAvatarCache()[cacheKey]
  // 本地缓存头像。
  if (cached) return cached
  if (prefetch) {
    void cacheRemoteAvatar(sourceUrl).then((dataUrl) => {
      if (!dataUrl || !mainWindow) return
      mainWindow.webContents.send('avatar:cache-ready', { sourceUrl, dataUrl })
    })
  }
  return sourceUrl
}

/**
 * 生成公开用户资料；头像优先返回本地缓存，避免每次进个人中心重新拉图。
 */
function toUserProfile(user: UserRecord | undefined): UserProfile | null {
  if (!user) return null
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    email: user.email,
    avatar: resolveAvatarForDisplay(user.avatar)
  }
}
/**
 * 把服务端返回的账号资料写入本地缓存，并设为当前登录用户。
 * 本地不再保存任何凭据，登录态完全由 settings.serverToken 承载。
 */
function cacheServerUser(data: AppData, profile: ServerUserProfile): UserRecord {
  const existingUser = data.users.find((item) => item.id === profile.id)
  // 已缓存的同一服务端账号。
  const user: UserRecord = {
    id: profile.id,
    username: profile.username,
    nickname: profile.nickname || profile.username,
    email: profile.email || undefined,
    avatar: profile.avatar || undefined,
    createdAt: existingUser?.createdAt || new Date().toISOString(),
    lastLoginAt: profile.lastLoginTime || new Date().toISOString()
  }
  data.users = [...data.users.filter((item) => item.id !== profile.id), user]
  data.currentUserId = user.id
  return user
}
/**
 * 服务端登录：换取 token 并缓存账号资料。
 * 桌面端不再本地校验密码，账号体系以服务端为准。
 */
async function loginAgainstServer(data: AppData, payload: { username: string; password: string }): Promise<UserRecord> {
  const result = await requestServer<{ token: string; userInfo: ServerUserProfile }>(
    { ...data.settings, serverToken: '' },
    '/api/auth/login',
    { method: 'POST', body: JSON.stringify({ username: payload.username, password: payload.password }) }
  )
  // 服务端登录结果。
  if (!result?.token || !result.userInfo) throw new Error('服务端未返回登录令牌')
  data.settings.serverToken = result.token
  data.settings.syncEnabled = true
  const user = cacheServerUser(data, result.userInfo)
  // 缓存后的当前用户。
  if (user.avatar && /^https?:\/\//i.test(user.avatar)) await cacheRemoteAvatar(user.avatar)
  return user
}
/**
 * 获取本地数据文件路径。
 */
function getDataPath(): string { return process.env.ATOOLBOX_DATA_PATH || join(app.getPath('userData'), 'atoolbox-data.json') }
/**
 * 合并编码助手与用户导入插件，并清理旧版内置插件。
 */
/**
 * 官方远程插件种子（与服务端商店目录一致）：
 * 这些插件随客户端默认安装，不可安装/卸载；entry 由「设置 - 服务端地址」拼出，
 * 服务端地址变化后自动跟随，无需重新安装。
 */
type OfficialRemotePluginSeed = Omit<PluginRecord, 'id' | 'entry'> & { entryPath: string }

const officialRemotePluginSeeds: OfficialRemotePluginSeed[] = [
  {
    name: 'JSON',
    code: 'json_toolbox',
    description: '官方远程 Vue 插件：支持 JSON 美化、压缩、校验及 URL Params 转换。',
    keywords: ['json', 'format', 'pretty', 'compress', 'url params', 'query string', 'JSON', '参数转换'],
    enabled: true,
    pluginType: 'remote',
    official: true,
    entryPath: '/plugins/demo-json-toolbox/index.js',
    version: '1.1.0',
    author: 'AToolBox Official',
    icon: '{}',
    tone: 'violet',
    permissions: ['clipboard:write'],
    features: [
      { name: '粘贴自动格式化', description: '粘贴到输入框时自动美化后填入' },
      { name: 'JSON 美化', description: '缩进格式化，便于阅读', code: 'json_pretty', cmds: ['json', 'pretty', '格式化'] },
      { name: 'JSON 压缩', description: '去除空白，减小体积', code: 'json_minify', cmds: ['minify', '压缩'] },
      { name: '语法校验', description: '显示解析错误信息' },
      { name: 'URL Params 转 JSON', description: '支持完整 URL、查询串与重复参数数组', code: 'url_params', cmds: ['urlparams', '参数转换'] }
    ],
    clipboardRules: [
      {
        name: 'JSON 对象/数组',
        pattern: '以 { 或 [ 开头，且可被 JSON.parse 解析',
        example: '{"id":1,"name":"demo"}',
        action: '打开 JSON',
        matchType: 'json'
      },
      {
        name: 'URL Params',
        pattern: '完整 URL 查询参数，或 key=value&key2=value2 参数串',
        example: '__RAND__=1&id=2',
        action: '打开 JSON 转换',
        matchType: 'regex',
        regex: '^(?:https?:\\/\\/[^\\s]+\\?[^\\s#]+(?:#[^\\s]*)?|\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*)$',
        regexFlags: 'i'
      }
    ]
  },
  {
    name: '取色器',
    code: 'color_picker',
    description: '官方远程 Vue 插件：打开即全屏取色，取色完成自动复制 HEX 色值。',
    keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '拾色'],
    enabled: true,
    pluginType: 'remote',
    official: true,
    entryPath: '/plugins/demo-color-picker/index.js',
    version: '1.1.0',
    author: 'AToolBox Official',
    icon: '🎨',
    tone: 'rose',
    permissions: ['clipboard:write'],
    features: [
      { name: '全屏取色', description: '打开插件直接开始屏幕取色，可取任意窗口颜色', code: 'pick_color', cmds: ['取色', 'color', 'cp'] },
      { name: '自动复制', description: '取色完成自动复制 HEX 到剪贴板' }
    ],
    clipboardRules: []
  },
  {
    name: '悬浮图片',
    code: 'float_image',
    description: '官方远程 Vue 插件：把剪贴板或粘贴的图片悬浮在屏幕最上层，可拖动、滚轮缩放，Esc 关闭。',
    keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'],
    enabled: true,
    pluginType: 'remote',
    official: true,
    entryPath: '/plugins/demo-float-image/index.js',
    version: '1.0.0',
    author: 'AToolBox Official',
    icon: '🖼️',
    tone: 'amber',
    permissions: ['clipboard:read'],
    features: [
      { name: '置顶悬浮', description: '图片悬浮在所有窗口之上，不被遮挡', code: 'pin_image', cmds: ['贴图', 'pin', { type: 'img' }] },
      { name: '拖动缩放', description: '鼠标拖动移动位置，滚轮或 +/- 键缩放' },
      { name: '剪贴板识别', description: '唤出主窗口自动识别剪贴板图片，或直接粘贴到输入框' },
      { name: 'Esc 关闭', description: '焦点在悬浮图片上按 Esc 即可关闭' }
    ],
    clipboardRules: [
      {
        name: '剪贴板图片',
        pattern: '剪贴板中的图片内容（截图 / 复制的图片）',
        example: '截图后唤出主窗口',
        action: '悬浮显示图片',
        matchType: 'image'
      }
    ]
  }
]

/** 官方插件编码：内置编码助手 + 官方远程插件，均不可安装/卸载。 */
const officialPluginCodes = new Set<string>([...builtinPluginCodes, ...officialRemotePluginSeeds.map((seed) => seed.code)])

/**
 * 是否为官方插件（默认安装、不可卸载）。
 */
function isOfficialPluginCode(code: string): boolean {
  return officialPluginCodes.has(String(code || '').trim())
}

/**
 * 官方远程插件默认剪贴板规则（升级旧安装缺失规则）。
 */
const officialRemoteClipboardRules: Record<string, PluginClipboardRule[]> = Object.fromEntries(
  officialRemotePluginSeeds.map((seed) => [seed.code, seed.clipboardRules || []])
)

/**
 * 官方远程插件默认主题色（升级旧安装缺失 tone，与商店 tone 一致）。
 */
const officialRemoteTones: Record<string, string> = Object.fromEntries(
  officialRemotePluginSeeds.filter((seed) => seed.tone).map((seed) => [seed.code, String(seed.tone)])
)

/**
 * 补齐已安装官方远程插件缺失的主题色。
 */
function ensureOfficialTone(plugin: PluginRecord): PluginRecord {
  if (plugin.tone) return plugin
  const tone = officialRemoteTones[plugin.code]
  // 该编码的官方主题色。
  return tone ? { ...plugin, tone } : plugin
}

/**
 * 合并官方默认剪贴板规则到已安装远程插件。
 */
function ensureOfficialClipboardRules(plugin: PluginRecord): PluginRecord {
  const defaults = officialRemoteClipboardRules[plugin.code]
  // 该编码的官方默认规则。
  if (!defaults?.length) return plugin
  const existing = plugin.clipboardRules || []
  // 已有规则。
  const names = new Set(existing.map((rule) => String(rule.name || '').trim().toLowerCase()))
  // 已有规则名。
  const missing = defaults.filter((rule) => !names.has(String(rule.name || '').trim().toLowerCase()))
  // 缺失的官方规则。
  if (!missing.length) return plugin
  return { ...plugin, clipboardRules: [...existing, ...missing] }
}

/**
 * 官方远程插件入口地址：服务端地址 + 种子相对路径。
 */
function resolveOfficialEntryUrl(entryPath: string, apiBaseUrl?: string): string {
  const baseUrl = String(apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
  // 服务端地址（去掉尾部斜杠）。
  return baseUrl + entryPath
}

function mergeDefaultPlugins(plugins: PluginRecord[], apiBaseUrl?: string): PluginRecord[] {
  const pluginMap = new Map<string, PluginRecord>()
  // 按插件编码去重的插件映射。
  for (const plugin of defaultPlugins) pluginMap.set(plugin.code, plugin)
  for (const plugin of plugins) {
    if (plugin.pluginType === 'builtin' && !builtinPluginCodes.has(plugin.code)) continue
    pluginMap.set(plugin.code, { ...pluginMap.get(plugin.code), ...plugin })
  }
  // 官方远程插件按种子补齐/校正：默认安装、元数据与入口以官方为准，仅保留用户的插件配置。
  for (const seed of officialRemotePluginSeeds) {
    const { entryPath, ...seedRecord } = seed
    // 去掉相对入口后的种子记录。
    const existing = pluginMap.get(seed.code)
    // 本地已有记录（历史安装或上一次种子）。
    pluginMap.set(seed.code, {
      ...seedRecord,
      id: existing?.id || nextId(Array.from(pluginMap.values())),
      entry: resolveOfficialEntryUrl(entryPath, apiBaseUrl),
      config: existing?.config || {}
    })
  }
  return Array.from(pluginMap.values()).map(ensureOfficialClipboardRules).map(ensureOfficialTone)
}
/**
 * 从最近/固定记录解析基础插件 code（去掉 seed 后缀；编码助手功能项返回 encoding_assistant）。
 */
function resolveBasePluginCode(pluginCode?: string, itemKey?: string): string {
  let raw = String(pluginCode || itemKey || '').trim()
  // 原始标识。
  if (!raw) return ''
  if (raw.startsWith('plugin:')) raw = raw.slice('plugin:'.length)
  if (raw.startsWith('encoding_assistant:') || raw.startsWith('encoding:')) return 'encoding_assistant'
  return raw.split('#')[0]
}

/**
 * 是否为编码助手「功能」最近项（应保留，而非整插件入口）。
 */
function isEncodingFeatureRecent(item: { pluginCode?: string; itemKey?: string }): boolean {
  const raw = String(item.pluginCode || item.itemKey || '')
  // 原始标识。
  return raw.startsWith('encoding_assistant:') || raw.startsWith('encoding:')
}

/**
 * 清理已删除插件和旧编码助手整体入口的最近使用记录。
 */
function normalizeRecentLaunchers(items: RecentLauncherRecord[], plugins: PluginRecord[] = []): RecentLauncherRecord[] {
  const installedCodes = new Set(plugins.map((plugin) => plugin.code))
  // 当前已安装插件编码。
  const seenPluginKeys = new Set<string>()
  // 已保留的插件最近记录键。
  return items.flatMap((item) => {
    if (item.itemType !== 'plugin') return [item]
    const cleanItem = { ...item } as RecentLauncherRecord & { seedText?: string }
    // 兼容并清除曾经持久化的输入内容。
    delete cleanItem.seedText
    if (isEncodingFeatureRecent(cleanItem)) return [cleanItem]
    const baseCode = resolveBasePluginCode(item.pluginCode, item.itemKey)
    // 最近使用项对应的插件编码。
    if (!baseCode || baseCode === 'encoding_assistant') return []
    if (removedBuiltinPluginCodes.has(baseCode)) return []
    if (installedCodes.size > 0 && !installedCodes.has(baseCode) && !builtinPluginCodes.has(baseCode)) return []
    const itemKey = `plugin:${baseCode}`
    // 同一插件只保留最近的一条记录。
    if (seenPluginKeys.has(itemKey)) return []
    seenPluginKeys.add(itemKey)
    const plugin = plugins.find((candidate) => candidate.code === baseCode)
    // 当前插件元数据。
    return [{ ...cleanItem, itemKey, pluginCode: baseCode, description: plugin?.description || cleanItem.description }]
  })
}

/**
 * 清除旧版曾为插件快捷识别保存的原始输入内容。
 */
function normalizeSearchHistory(items: SearchHistoryRecord[]): SearchHistoryRecord[] {
  return items.filter((item) => item.resultType !== '快捷识别')
}
/**
 * 清理已删除插件和旧编码助手整体入口的固定记录。
 */
function normalizePinnedLaunchers(items: PinnedLauncherRecord[], plugins: PluginRecord[] = []): PinnedLauncherRecord[] {
  const installedCodes = new Set(plugins.map((plugin) => plugin.code))
  // 当前已安装插件编码。
  return items.filter((item) => {
    if (item.itemType !== 'plugin' || !item.itemKey.startsWith('plugin:')) return true
    const baseCode = resolveBasePluginCode(undefined, item.itemKey)
    // 固定项对应的插件编码。
    if (!baseCode || baseCode === 'encoding_assistant') return false
    if (removedBuiltinPluginCodes.has(baseCode)) return false
    if (installedCodes.size > 0 && !installedCodes.has(baseCode) && !builtinPluginCodes.has(baseCode)) return false
    return true
  })
}

/**
 * 卸载插件后清理最近使用、固定项与搜索历史中的关联记录。
 */
function purgePluginRelatedRecords(data: AppData, code: string, pluginName?: string): void {
  const pluginCode = String(code || '').trim()
  // 被卸载的插件编码。
  if (!pluginCode) return
  const lower = pluginCode.toLowerCase()
  // 小写编码。
  const name = String(pluginName || '').trim()
  // 插件显示名（删除前传入）。
  data.recentLaunchers = data.recentLaunchers.filter((item) => {
    if (item.itemType !== 'plugin') return true
    return resolveBasePluginCode(item.pluginCode, item.itemKey) !== pluginCode
  })
  data.pinnedLaunchers = data.pinnedLaunchers.filter((item) => {
    if (item.itemType !== 'plugin') return true
    return resolveBasePluginCode(undefined, item.itemKey) !== pluginCode
  })
  data.searchHistory = data.searchHistory.filter((item) => {
    if (name && item.title === name) return false
    const blob = [item.keyword, item.title, item.description, item.resultType].join('\n').toLowerCase()
    // 搜索历史拼接文本。
    return !blob.includes(lower)
  })
}
/**
 * 判断本地是否残留旧版账号体系。
 * 旧版在本地用 scrypt 自建账号，从不联网校验，所以服务端删库后旧密码仍能登录。
 * 现在账号以服务端为准，凡带本地密码哈希的记录一律作废。
 */
function hasLegacyLocalAccounts(users: unknown): boolean {
  if (!Array.isArray(users)) return false
  return users.some((item) => item && typeof item === 'object' && ('passwordHash' in item || 'salt' in item))
}
/**
 * 读取本地应用数据。
 */
function readData(): AppData {
  const dataPath = getDataPath()
  // 数据文件路径。
  if (!existsSync(dataPath)) {
    const initialData = structuredClone(defaultData)
    // 首次启动的初始数据（官方插件默认已安装）。
    initialData.plugins = mergeDefaultPlugins(initialData.plugins, initialData.settings.apiBaseUrl)
    return initialData
  }
  const parsedData = JSON.parse(readFileSync(dataPath, 'utf-8')) as Partial<AppData>
  // 磁盘原始数据。
  const legacyAccounts = hasLegacyLocalAccounts(parsedData.users)
  // 是否检测到旧版本地账号。
  const settings = normalizeSettings(parsedData.settings)
  // 规范化后的设置（官方插件入口按服务端地址拼接）。
  const plugins = mergeDefaultPlugins(parsedData.plugins || [], settings.apiBaseUrl)
  // 合并官方插件后的插件列表。
  const recentLaunchers = normalizeRecentLaunchers(parsedData.recentLaunchers || [], plugins)
  // 清理旧版最近记录中的输入内容及重复插件项。
  const searchHistory = normalizeSearchHistory(parsedData.searchHistory || [])
  // 清理旧版快捷识别搜索历史中的原始内容。
  const data: AppData = {
    ...structuredClone(defaultData),
    ...parsedData,
    users: parsedData.users || [],
    quickLinks: parsedData.quickLinks || defaultData.quickLinks,
    clipboard: parsedData.clipboard || [],
    commands: parsedData.commands || defaultData.commands,
    plugins,
    logs: parsedData.logs || [],
    searchHistory,
    recentLaunchers,
    pinnedLaunchers: normalizePinnedLaunchers(parsedData.pinnedLaunchers || [], plugins),
    settings
  }
  if (legacyAccounts) {
    // 旧版本地用户 ID 与服务端 ID 无关，按 userId 绑定的固定启动项一并丢弃，避免错挂到别人的账号上。
    data.users = []
    data.currentUserId = null
    data.pinnedLaunchers = []
    data.settings.serverToken = ''
    data.settings.syncEnabled = false
    appendLog(data, 'auth', 'legacy', 'Discard legacy local accounts, re-register required')
    writeData(data)
    return data
  }
  if (
    JSON.stringify(recentLaunchers) !== JSON.stringify(parsedData.recentLaunchers || [])
    || JSON.stringify(searchHistory) !== JSON.stringify(parsedData.searchHistory || [])
    || JSON.stringify(plugins) !== JSON.stringify(parsedData.plugins || [])
  ) writeData(data)
  return data
}
/**
 * 写入本地应用数据。
 */
function writeData(data: AppData): void { const dataPath = getDataPath(); mkdirSync(dirname(dataPath), { recursive: true }); writeFileSync(dataPath, JSON.stringify(data, null, 2), 'utf-8') }
/**
 * 生成递增 ID。
 */
function nextId<T extends { id: number }>(items: T[]): number { return items.reduce((currentMax, item) => Math.max(currentMax, item.id), 0) + 1 }
/**
 * 写入操作日志。
 */
function appendLog(data: AppData, type: string, target: string, detail: string): void { data.logs = [{ id: nextId(data.logs), type, target, detail, createdAt: new Date().toISOString() }, ...data.logs].slice(0, 500) }
/**
 * 请求远程服务。
 */
async function requestServer<T>(settings: Settings, path: string, init: RequestInit = {}): Promise<T> { const headers = new Headers(init.headers); headers.set('Content-Type', 'application/json'); if (settings.serverToken) headers.set('Authorization', 'Bearer ' + settings.serverToken); const baseUrl = (settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, ''); let response: Response; try { response = await fetch(baseUrl + path, { ...init, headers }) } catch { throw new Error('无法连接服务端 ' + baseUrl + '，请检查网络与「设置 - 服务端地址」') } const payload = await response.json().catch(() => null) as ServerResponse<T> | null; if (!response.ok || !payload || payload.code >= 400) throw new Error(payload?.message || '服务端返回异常（HTTP ' + response.status + '）'); return payload.data }
/**
 * 获取当前登录用户。
 */
function getCurrentUser(data: AppData): UserRecord { const user = data.users.find((item) => item.id === data.currentUserId); if (!user) throw new Error('Please login first'); return user }
/**
 * 读取当前登录用户的固定启动项。
 */
function getCurrentUserPinnedLaunchers(data: AppData): PinnedLauncherRecord[] {
  if (!data.currentUserId) return []
  return data.pinnedLaunchers.filter((item) => item.userId === data.currentUserId)
}

/**
 * 切换当前登录用户的固定启动项。
 */
function togglePinnedLauncherRecord(data: AppData, payload: PinnedLauncherPayload): PinnedLauncherRecord[] {
  const user = getCurrentUser(data)
  // 当前登录用户。
  const existingItem = data.pinnedLaunchers.find((item) => item.userId === user.id && item.itemKey === payload.itemKey)
  // 已存在的固定启动项。
  if (existingItem) {
    data.pinnedLaunchers = data.pinnedLaunchers.filter((item) => item.id !== existingItem.id)
    return getCurrentUserPinnedLaunchers(data)
  }
  data.pinnedLaunchers.unshift({ ...payload, id: nextId(data.pinnedLaunchers), userId: user.id, createdAt: new Date().toISOString() })
  return getCurrentUserPinnedLaunchers(data)
}

/**
 * 删除当前登录用户的固定启动项。
 */
function deletePinnedLauncherRecord(data: AppData, itemKey: string): PinnedLauncherRecord[] {
  const user = getCurrentUser(data)
  // 当前登录用户。
  data.pinnedLaunchers = data.pinnedLaunchers.filter((item) => item.userId !== user.id || item.itemKey !== itemKey)
  return getCurrentUserPinnedLaunchers(data)
}

/**
 * 记录应用或插件的最近启动信息。
 */
function addRecentLauncherRecord(data: AppData, payload: RecentLauncherPayload): RecentLauncherRecord[] {
  const itemKey = String(payload.itemKey || '').trim()
  // 最近启动项去重键。
  const existingItem = data.recentLaunchers.find((item) => item.itemKey === itemKey)
  // 已存在的最近启动项。
  const recentItem: RecentLauncherRecord = {
    ...payload,
    itemKey,
    id: existingItem?.id || nextId(data.recentLaunchers),
    lastUsedAt: new Date().toISOString()
  }
  // 更新后的最近启动项。
  data.recentLaunchers = [recentItem, ...data.recentLaunchers.filter((item) => item.itemKey !== itemKey)].slice(0, 100)
  return data.recentLaunchers
}

/**
 * 删除指定最近启动记录。
 */
function deleteRecentLauncherRecord(data: AppData, id: number): RecentLauncherRecord[] {
  data.recentLaunchers = data.recentLaunchers.filter((item) => item.id !== id)
  return data.recentLaunchers
}
/**
 * 判断剪贴板内容是否疑似敏感信息。
 */
function isSensitiveClipboard(text: string): boolean { return /(password|passwd|token|secret|authorization|bearer|api[_-]?key|bank|idcard|\b\d{16,19}\b|\b\d{17}[\dXx]\b)/i.test(text) }
/**
 * 清理过期剪贴板数据。
 */
function cleanupExpiredClipboard(data: AppData): boolean { if (!data.settings.clipboardAutoCleanup) return false; const expiresBefore = Date.now() - Math.max(1, data.settings.clipboardRetentionHours) * 60 * 60 * 1000; const originalLength = data.clipboard.length; data.clipboard = data.clipboard.filter((item) => item.favorite || new Date(item.createdAt).getTime() >= expiresBefore); return data.clipboard.length !== originalLength }
/**
 * 追加搜索历史并按设置限制数量。
 */
function addSearchHistoryRecord(data: AppData, payload: Omit<SearchHistoryRecord, 'id' | 'createdAt'>): SearchHistoryRecord[] {
  if (!data.settings.searchHistoryEnabled) return data.searchHistory
  const maxSearchHistory = Math.max(1, Number(data.settings.maxSearchHistory || defaultSettings.maxSearchHistory))
  // 最大搜索历史数量。
  data.searchHistory = [{ ...payload, id: nextId(data.searchHistory), createdAt: new Date().toISOString() }, ...data.searchHistory].slice(0, maxSearchHistory)
  return data.searchHistory
}
/**
 * 读取插件清单文件。
 */
function readPluginManifest(filePath: string): PluginManifest { const manifest = JSON.parse(readFileSync(filePath, 'utf-8')) as PluginManifest; if (!manifest.name || !manifest.code) throw new Error('Plugin manifest requires name and code'); return manifest }
/**
 * 递归扫描快捷方式文件。
 */
function scanShortcutFiles(directory: string, files: string[] = []): string[] { if (!existsSync(directory)) return files; try { for (const entry of readdirSync(directory)) { const entryPath = join(directory, entry); const entryStat = statSync(entryPath); if (entryStat.isDirectory()) scanShortcutFiles(entryPath, files); if (entryStat.isFile() && isLaunchableApplicationFile(entry)) files.push(entryPath) } } catch { return files } return files }
/**
 * 判断文件是否为可启动的应用入口。
 */
function isLaunchableApplicationFile(fileName: string): boolean {
  const normalizedFileName = fileName.toLowerCase()
  // 标准化后的文件名。
  return normalizedFileName.endsWith('.lnk') || normalizedFileName.endsWith('.appref-ms')
}

/**
 * 提取本地应用展示名称。
 */
function getApplicationDisplayName(filePath: string): string {
  const fileName = basename(filePath) || 'Unknown'
  // 文件名。
  return fileName.replace(/\.(lnk|appref-ms)$/i, '')
}

/**
 * 展开 Windows 环境变量。
 */
function expandWindowsEnvironmentVariables(value: string): string {
  return value.replace(/%([^%]+)%/g, (_match, variableName: string) => process.env[variableName] || '')
}

/**
 * 规范化快捷方式图标路径。
 */
function normalizeShortcutIconPath(value: string): string {
  const iconPath = value.split(',')[0]?.trim() || ''
  // 去掉索引后的图标路径。
  return expandWindowsEnvironmentVariables(iconPath)
}

/**
 * 读取快捷方式应用详情。
 */
function getShortcutApplicationDetails(filePath: string): ShortcutApplicationDetails {
  if (!filePath.toLowerCase().endsWith('.lnk')) return { targetPath: '', iconPath: '' }
  try {
    const shortcutDetails = shell.readShortcutLink(filePath)
    // 快捷方式详情。
    const targetPath = expandWindowsEnvironmentVariables(shortcutDetails.target || '')
    // 快捷方式目标路径。
    const iconPath = normalizeShortcutIconPath(shortcutDetails.icon || '')
    // 快捷方式图标路径。
    return { targetPath, iconPath }
  } catch {
    return { targetPath: '', iconPath: '' }
  }
}

/**
 * 生成应用去重键。
 */
function getApplicationDedupeKey(filePath: string, name: string, targetPath: string): string {
  const normalizedTargetPath = targetPath.trim().toLowerCase()
  // 标准化目标路径。
  if (normalizedTargetPath) return normalizedTargetPath
  const normalizedName = name.trim().toLowerCase()
  // 标准化应用名称。
  return normalizedName || filePath.toLowerCase()
}

/**
 * 判断快捷方式是否为非启动入口。
 */
function isNonLaunchShortcut(filePath: string, name: string, targetPath: string): boolean {
  const normalizedName = name.trim().toLowerCase()
  // 标准化快捷方式名称。
  const normalizedFilePath = filePath.trim().toLowerCase()
  // 标准化快捷方式路径。
  const normalizedTargetPath = targetPath.trim().toLowerCase()
  // 标准化目标路径。
  const targetFileName = basename(normalizedTargetPath)
  // 目标文件名。
  const metadataText = [normalizedName, normalizedFilePath, targetFileName].join(' ')
  // 可用于判断的元信息文本。
  const blockedPattern = /\b(uninstall|uninstaller|unins|uninst|remove|cleanup|repair|modify|maintain|maintenance|update|updater|help|manual|readme|license|website|homepage|documentation|卸载|删除|移除|修复|维护|帮助|说明|文档|许可|官网|网站)\b/i
  // 非启动入口关键词。
  if (blockedPattern.test(metadataText)) return true
  if (normalizedName.startsWith('卸载') || normalizedName.endsWith('卸载')) return true
  if (normalizedName.startsWith('uninstall') || normalizedName.endsWith('uninstall')) return true
  if (targetFileName.startsWith('unins') || targetFileName.includes('uninstall')) return true
  return false
}

/**
 * 读取应用图标。
 */
/**
 * 读取应用图标。
 * 非等比图标由渲染层 object-fit: contain 适配，避免强制拉伸变形。
 */
async function readApplicationIcon(filePath: string, targetPath: string, shortcutIconPath: string, shellIcon?: string): Promise<string | undefined> {
  if (shellIcon) return shellIcon
  const candidatePaths = Array.from(new Set([shortcutIconPath, targetPath, filePath].filter(Boolean)))
  // 候选图标来源路径。
  for (const candidatePath of candidatePaths) {
    try {
      const iconImage = candidatePath.toLowerCase().endsWith('.ico')
        ? nativeImage.createFromPath(candidatePath)
        : await app.getFileIcon(candidatePath, { size: 'large' })
      // Electron 原生图标。
      if (!iconImage.isEmpty()) return iconImage.toDataURL()
    } catch {
      continue
    }
  }
  return undefined
}

/**
 * 批量通过 Windows Shell 提取应用真实图标。
 */
function readApplicationIconsByWindowsShell(iconSourcePaths: string[], maxExtractions: number): Map<string, string> {
  const iconMap = new Map<string, string>()
  // 提取到的图标映射。
  // 缓存键版本：正方形画布导出后旧缓存失效，避免继续使用非规范图标。
  const iconCacheVersion = 'sq1:'
  const missingPaths = Array.from(new Set(iconSourcePaths.filter((iconSourcePath) => iconSourcePath && existsSync(iconSourcePath) && !iconCache.has(iconCacheVersion + createHash('sha1').update(iconSourcePath.toLowerCase()).digest('hex'))))).slice(0, Math.max(0, maxExtractions))
  // 未缓存且存在的图标来源路径；单次扫描只提取预算内的数量，其余留给后续扫描补齐。
  for (const iconSourcePath of iconSourcePaths) {
    const cacheKey = iconCacheVersion + createHash('sha1').update(iconSourcePath.toLowerCase()).digest('hex')
    // 图标缓存键。
    const cachedIcon = iconCache.get(cacheKey)
    // 已缓存图标。
    if (cachedIcon) iconMap.set(iconSourcePath, cachedIcon)
  }
  if (missingPaths.length === 0) return iconMap
  // 统一输出为正方形 PNG，避免非等比位图在 UI 中被拉伸变形。
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    '$paths = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    '$result = @{}',
    'foreach ($path in $paths) {',
    'try {',
    '$icon = [System.Drawing.Icon]::ExtractAssociatedIcon([string]$path)',
    'if ($null -eq $icon) { continue }',
    '$source = $icon.ToBitmap()',
    '$size = [Math]::Max($source.Width, $source.Height)',
    'if ($size -lt 1) { $source.Dispose(); $icon.Dispose(); continue }',
    '$canvas = New-Object System.Drawing.Bitmap $size, $size',
    '$graphics = [System.Drawing.Graphics]::FromImage($canvas)',
    '$graphics.Clear([System.Drawing.Color]::Transparent)',
    '$graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '$graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality',
    '$offsetX = [int](($size - $source.Width) / 2)',
    '$offsetY = [int](($size - $source.Height) / 2)',
    '$graphics.DrawImage($source, $offsetX, $offsetY, $source.Width, $source.Height)',
    '$stream = New-Object System.IO.MemoryStream',
    '$canvas.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)',
    '$bytes = $stream.ToArray()',
    '$result[[string]$path] = "data:image/png;base64," + [Convert]::ToBase64String($bytes)',
    '$stream.Dispose()',
    '$graphics.Dispose()',
    '$canvas.Dispose()',
    '$source.Dispose()',
    '$icon.Dispose()',
    '} catch {}',
    '}',
    '$result | ConvertTo-Json -Compress'
  ].join('; ')
  // PowerShell 批量图标提取脚本。
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf-8', input: JSON.stringify(missingPaths), windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 * 1024 })
  // PowerShell 执行结果。
  if (result.status !== 0 || !result.stdout.trim()) return iconMap
  const parsedIcons = JSON.parse(result.stdout) as Record<string, string>
  // 解析后的图标数据。
  for (const [iconSourcePath, iconDataUrl] of Object.entries(parsedIcons)) {
    const cacheKey = iconCacheVersion + createHash('sha1').update(iconSourcePath.toLowerCase()).digest('hex')
    // 图标缓存键。
    iconCache.set(cacheKey, iconDataUrl)
    iconMap.set(iconSourcePath, iconDataUrl)
  }
  return iconMap
}

/** 单次扫描最多提取的图标数量。
 *  实测：路径扫描 144 条约 15ms（几乎免费），而图标提取是 PowerShell
 *  同步调用（约 500ms 固定启动 + 约 18ms/个），会阻塞主进程。
 *  故只对图标限量：单次最坏约 500ms + 60×18ms ≈ 1.6s，未提取的在后续
 *  唤出时分批补齐，且命中 iconCache 后不再起 PowerShell。 */
const applicationIconExtractionBudget = 60

/**
 * 扫描本地应用快捷方式。
 */
async function scanLocalApplications(): Promise<LocalApplication[]> {
  const directories = [
    join(app.getPath('appData'), 'Microsoft\\Windows\\Start Menu\\Programs'),
    join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    app.getPath('desktop'),
    join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')
  ]
  // 本地应用入口目录。
  const shortcutPaths = Array.from(new Set(directories.flatMap((directory) => scanShortcutFiles(directory))))
  // 去重后的快捷方式路径。
  const applicationMap = new Map<string, Omit<LocalApplication, 'id' | 'icon'>>()
  // 去重后的应用映射。
  // 不截断路径：截断会让新装软件因遍历顺序被静默丢弃，导致「搜不到」。
  for (const filePath of shortcutPaths.filter((shortcutPath) => isLaunchableApplicationFile(shortcutPath))) {
    const name = getApplicationDisplayName(filePath)
    // 应用展示名称。
    const shortcutDetails = getShortcutApplicationDetails(filePath)
    // 快捷方式应用详情。
    const targetPath = shortcutDetails.targetPath
    // 应用目标路径。
    const iconPath = shortcutDetails.iconPath
    // 应用图标路径。
    if (isNonLaunchShortcut(filePath, name, targetPath)) continue
    const dedupeKey = getApplicationDedupeKey(filePath, name, targetPath)
    // 应用去重键。
    if (!applicationMap.has(dedupeKey)) {
      applicationMap.set(dedupeKey, { name, path: filePath, targetPath, iconPath, keywords: [name, filePath, targetPath].filter(Boolean).join(',').toLowerCase() })
    }
  }
  const applications = Array.from(applicationMap.values())
  // 去重后的应用列表。
  const iconSourcePaths = applications.map((applicationItem) => applicationItem.iconPath || applicationItem.targetPath || applicationItem.path)
  // 应用图标来源路径列表。
  const shellIconMap = readApplicationIconsByWindowsShell(iconSourcePaths, applicationIconExtractionBudget)
  // Windows Shell 批量提取的图标映射；每次只提取预算内的未缓存图标，已缓存的全量返回。
  return Promise.all(applications
    .map(async (applicationItem, index) => {
      const iconSourcePath = applicationItem.iconPath || applicationItem.targetPath || applicationItem.path
      // 当前应用图标来源路径。
      return { ...applicationItem, id: 'app-' + index, icon: await readApplicationIcon(applicationItem.path, applicationItem.targetPath || '', applicationItem.iconPath || '', shellIconMap.get(iconSourcePath)) }
    }))
}

let pendingApplicationScan: Promise<LocalApplication[]> | null = null
// 进行中的应用扫描，用于合并并发请求。

/**
 * 列出本地应用；并发调用共用同一次扫描，避免窗口频繁唤出时重复扫盘。
 */
function listLocalApplicationsDeduped(): Promise<LocalApplication[]> {
  if (pendingApplicationScan) return pendingApplicationScan
  pendingApplicationScan = scanLocalApplications().finally(() => { pendingApplicationScan = null })
  return pendingApplicationScan
}

/**
 * 打开本地应用入口。
 */
async function openLocalApplication(applicationPath: string): Promise<boolean> {
  const errorMessage = await shell.openPath(applicationPath)
  // 打开失败时 Electron 返回的错误文本。
  if (errorMessage) {
    throw new Error(errorMessage)
  }
  return true
}

/**
 * 解析本地应用可操作路径。
 */
function resolveLocalApplicationActionPath(applicationPath: string): string {
  const shortcutDetails = getShortcutApplicationDetails(applicationPath)
  // 快捷方式应用详情。
  const actionPath = shortcutDetails.targetPath && existsSync(shortcutDetails.targetPath) ? shortcutDetails.targetPath : applicationPath
  // 实际用于系统操作的路径。
  return actionPath
}

/**
 * 在文件管理器中显示本地应用位置。
 */
function showLocalApplicationInFolder(applicationPath: string): boolean {
  const actionPath = resolveLocalApplicationActionPath(applicationPath)
  // 实际用于显示位置的路径。
  shell.showItemInFolder(actionPath)
  return true
}

/**
 * 以管理员身份打开本地应用。
 */
async function openLocalApplicationAsAdmin(applicationPath: string): Promise<boolean> {
  const actionPath = resolveLocalApplicationActionPath(applicationPath)
  // 实际用于管理员启动的路径。
  if (!actionPath || !existsSync(actionPath)) throw new Error('应用路径不存在')
  if (process.platform !== 'win32') return openLocalApplication(actionPath)
  // 使用参数数组传路径，避免命令拼接注入。
  const child = spawn('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    'Start-Process -FilePath $args[0] -Verb RunAs',
    '--%',
    actionPath
  ], { detached: true, stdio: 'ignore', windowsHide: true })
  // 提权启动子进程。
  child.unref()
  return true
}

/**
 * 执行应用启动动作并在成功后隐藏工具窗口。
 */
async function launchApplicationAndHideWindow(action: () => Promise<boolean>): Promise<boolean> {
  const opened = await action()
  // 应用是否成功启动。
  // 走 hideMainWindow 而非裸 hide：否则渲染层收不到隐藏通知，会话重置计时不会启动。
  if (opened) hideMainWindow()
  return opened
}

/**
 * 隐藏主窗口，并通知渲染层进入隐藏态。
 */
function hideMainWindow(): void {
  stopWindowHeightAnimation()
  clearPendingShow()
  if (!mainWindow || !mainWindow.isVisible()) {
    mainWindow?.hide()
    return
  }
  mainWindowHiddenAt = Date.now()
  mainWindowSessionClean = false
  mainWindow.hide()
  mainWindow.webContents.send('window:hidden')
}

/**
 * 将主窗口移动到鼠标所在屏幕的工作区中央上方 100px（多屏适配）。
 */
function positionMainWindowOnCursorDisplay(): void {
  if (!mainWindow) return
  const cursorPoint = screen.getCursorScreenPoint()
  // 当前鼠标屏幕坐标。
  const workArea = screen.getDisplayNearestPoint(cursorPoint).workArea
  // 鼠标所在显示器的可用工作区。
  const currentBounds = mainWindow.getBounds()
  // 主窗口当前边界。
  const targetX = Math.round(workArea.x + (workArea.width - currentBounds.width) / 2)
  // 目标水平居中坐标。
  const targetY = Math.round(workArea.y + (workArea.height - currentBounds.height) / 2 - mainWindowVerticalOffset)
  // 相对工作区中心向上偏移后的目标坐标。
  if (currentBounds.x === targetX && currentBounds.y === targetY) return
  stopWindowHeightAnimation()
  mainWindow.setBounds({ x: targetX, y: targetY, width: currentBounds.width, height: currentBounds.height }, false)
}

/**
 * 判断显示前是否仍需等待渲染层重置。
 * 渲染层隐藏期间已按时重置并回执时无需再等，直接显示，唤出零延迟。
 */
function isSessionResetDue(): boolean {
  if (mainWindowHiddenAt === 0 || mainWindowSessionClean) return false
  // 可见性锁期间（原生对话框等）必须立即显示，不能为重置而延迟。
  if (windowVisibilityLockCount > 0) return false
  const resetSeconds = normalizeSessionResetSeconds(readData().settings.sessionResetSeconds)
  // 当前设置的隐藏后重置秒数。
  return Date.now() - mainWindowHiddenAt >= resetSeconds * 1000
}

/**
 * 取消等待渲染层重置回执的显示流程。
 */
function clearPendingShow(): void {
  if (pendingShowTimer !== null) {
    clearTimeout(pendingShowTimer)
    pendingShowTimer = null
  }
  pendingShowOptions = null
}

/**
 * 渲染层完成会话重置（或等待超时）后真正显示窗口。
 */
function flushPendingShow(): void {
  if (!pendingShowOptions) return
  const options = pendingShowOptions
  // 待执行的显示动作参数。
  clearPendingShow()
  applyMainWindowShow(options)
}

/**
 * 执行窗口显示与聚焦。
 */
function applyMainWindowShow(options: { followCursorDisplay?: boolean }): void {
  if (!mainWindow) return
  if (options.followCursorDisplay) positionMainWindowOnCursorDisplay()
  const wasVisible = mainWindow.isVisible()
  // 显示前窗口是否已经可见。
  mainWindowHiddenAt = 0
  mainWindow.show()
  mainWindow.focus()
  if (!wasVisible) mainWindow.webContents.send('window:shown')
  // 快捷键/托盘唤出时始终请求搜索框聚焦（含窗口已显示但未聚焦的情况）。
  if (options.followCursorDisplay) mainWindow.webContents.send('window:focus-search')
}

/**
 * 显示并聚焦主窗口；快捷键/托盘唤出时可跟随鼠标所在屏幕。
 * 若本次隐藏已超过会话重置时长，先让渲染层在隐藏状态下重置界面并回执，再显示窗口，
 * 避免用户看到上次的界面闪一下再跳回初始态。
 */
function showMainWindow(options: { followCursorDisplay?: boolean } = {}): void {
  if (!mainWindow) return
  if (mainWindow.isVisible() || !isSessionResetDue()) {
    clearPendingShow()
    applyMainWindowShow(options)
    return
  }
  pendingShowOptions = options
  mainWindow.webContents.send('window:session-reset')
  // 渲染层无响应时的兜底：最多等待一帧余量就照常显示，绝不因重置卡住唤出。
  pendingShowTimer = setTimeout(flushPendingShow, mainWindowSessionResetTimeout)
}

/**
 * 获取主窗口可见性锁。
 */
function acquireMainWindowVisibilityLock(): boolean {
  windowVisibilityLockCount += 1
  showMainWindow()
  return true
}

/**
 * 释放主窗口可见性锁并保留短暂失焦保护。
 */
function releaseMainWindowVisibilityLock(): boolean {
  windowVisibilityLockCount = Math.max(0, windowVisibilityLockCount - 1)
  windowVisibilityGuardUntil = Date.now() + 350
  showMainWindow()
  return true
}

/**
 * 在原生文件对话框打开期间保持主窗口显示。
 */
async function runWithVisibleNativeDialog<T>(action: (ownerWindow: BrowserWindow | null) => Promise<T>): Promise<T> {
  acquireMainWindowVisibilityLock()
  try {
    return await action(mainWindow)
  } finally {
    releaseMainWindowVisibilityLock()
  }
}

let screenPickResolver: ((result: { sRGBHex: string } | null) => void) | null = null
// 屏幕取色完成回调（非空表示取色进行中）。
let screenPickOverlays: BrowserWindow[] = []
// 屏幕取色全屏覆盖窗口列表（每个显示器一个）。
const screenPickImages = new Map<number, string>()
// 覆盖窗口 webContents.id → 对应显示器截图 data URL。

/**
 * 生成屏幕取色覆盖窗页面：窗口全透明（用户看到的是真实屏幕），
 * 截图仅在隐藏画布中用于采样像素；可见元素只有跟随鼠标的放大镜。
 * 左键取色、右键 / Esc 取消。
 */
function buildScreenPickOverlayHtml(): string {
  const script = [
    "const shot=document.getElementById('shot');",
    "const ctx=shot.getContext('2d',{willReadFrequently:true});",
    "const loupe=document.getElementById('loupe');",
    "const zoom=document.getElementById('zoom');",
    "const zctx=zoom.getContext('2d');",
    "const hexLabel=document.getElementById('hex');",
    "let currentHex='';",
    "const toHex=(value)=>value.toString(16).padStart(2,'0').toUpperCase();",
    'function sample(clientX,clientY){',
    'const x=Math.min(shot.width-1,Math.max(0,Math.round(clientX*shot.width/window.innerWidth)));',
    'const y=Math.min(shot.height-1,Math.max(0,Math.round(clientY*shot.height/window.innerHeight)));',
    'const data=ctx.getImageData(x,y,1,1).data;',
    "return {x,y,hex:'#'+toHex(data[0])+toHex(data[1])+toHex(data[2])};",
    '}',
    "document.addEventListener('mousemove',(event)=>{",
    "if(!document.body.classList.contains('ready'))return;",
    'const point=sample(event.clientX,event.clientY);',
    'currentHex=point.hex;',
    'hexLabel.textContent=point.hex;',
    'zctx.imageSmoothingEnabled=false;',
    'zctx.clearRect(0,0,110,110);',
    'zctx.drawImage(shot,point.x-5,point.y-5,11,11,0,0,110,110);',
    "zctx.strokeStyle='rgba(255,255,255,.9)';",
    'zctx.strokeRect(50,50,10,10);',
    'const left=event.clientX+150>window.innerWidth?event.clientX-134:event.clientX+24;',
    'const top=event.clientY+160>window.innerHeight?event.clientY-150:event.clientY+24;',
    "loupe.style.transform='translate('+left+'px,'+top+'px)';",
    "loupe.style.display='block';",
    '});',
    "document.addEventListener('mousedown',(event)=>{",
    'if(event.button===0&&currentHex){window.atoolbox.completeScreenPick(currentHex);return;}',
    'if(event.button===2)window.atoolbox.completeScreenPick(null);',
    '});',
    "document.addEventListener('contextmenu',(event)=>event.preventDefault());",
    "document.addEventListener('keydown',(event)=>{if(event.key==='Escape')window.atoolbox.completeScreenPick(null);});",
    'window.atoolbox.getScreenPickImage().then((dataUrl)=>{',
    'if(!dataUrl){window.atoolbox.completeScreenPick(null);return;}',
    'const img=new Image();',
    "img.onload=()=>{shot.width=img.naturalWidth;shot.height=img.naturalHeight;ctx.drawImage(img,0,0);document.body.classList.add('ready');};",
    'img.onerror=()=>window.atoolbox.completeScreenPick(null);',
    'img.src=dataUrl;',
    '});'
  ].join('')
  // 覆盖窗内联脚本。
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;cursor:crosshair;}',
    '#shot{display:none;}',
    '#loupe{position:fixed;left:0;top:0;display:none;pointer-events:none;border:2px solid rgba(255,255,255,.9);border-radius:10px;overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,.45);}',
    '#zoom{display:block;width:110px;height:110px;image-rendering:pixelated;background:#000;}',
    '#hex{position:absolute;left:0;right:0;bottom:0;padding:2px 0;font:12px/16px monospace;text-align:center;color:#fff;background:rgba(0,0,0,.6);}',
    '</style></head><body>',
    '<canvas id="shot"></canvas>',
    '<div id="loupe"><canvas id="zoom" width="110" height="110"></canvas><span id="hex">#000000</span></div>',
    `<script>${script}</script></body></html>`
  ].join('')
}

/**
 * 结束屏幕取色：关闭全部覆盖窗并回传结果（主窗口保持隐藏，不打断用户粘贴）。
 */
function finishScreenPick(hex: string | null): void {
  const resolver = screenPickResolver
  // 本次取色的完成回调。
  screenPickResolver = null
  const overlays = screenPickOverlays
  // 待关闭的覆盖窗口。
  screenPickOverlays = []
  screenPickImages.clear()
  for (const overlay of overlays) {
    if (!overlay.isDestroyed()) overlay.destroy()
  }
  resolver?.(hex ? { sRGBHex: hex } : null)
}

/**
 * 全屏取色：desktopCapturer 抓取每个显示器截图，覆盖窗中点选像素。
 * Electron 未实现 Chromium 系统级 EyeDropper（原生只能取本窗口内容），故由主进程代理。
 */
async function pickScreenColorFromScreen(): Promise<{ sRGBHex: string } | null> {
  if (screenPickResolver) return null
  if (mainWindow?.isVisible()) {
    hideMainWindow()
    // 等待窗口真正从屏幕消失后再截屏，避免截图中出现本应用。
    await new Promise((resolve) => setTimeout(resolve, 160))
  } else {
    // 调用方可能刚隐藏主窗口，稍等合成器移除后再截屏。
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  const displays = screen.getAllDisplays()
  // 全部显示器。
  const captureWidth = Math.max(...displays.map((display) => Math.round(display.size.width * display.scaleFactor)))
  // 截图请求宽度（按最大显示器物理像素）。
  const captureHeight = Math.max(...displays.map((display) => Math.round(display.size.height * display.scaleFactor)))
  // 截图请求高度。
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: captureWidth, height: captureHeight } })
  // 各显示器屏幕截图来源。
  if (!sources.length) throw new Error('无法捕获屏幕内容，请检查系统屏幕录制权限')
  const cursorPoint = screen.getCursorScreenPoint()
  // 取色开始时的鼠标位置（用于聚焦对应覆盖窗）。
  return new Promise((resolve) => {
    screenPickResolver = resolve
    displays.forEach((display, index) => {
      const source = sources.find((item) => item.display_id === String(display.id)) || sources[index] || sources[0]
      // 该显示器对应的截图来源。
      const overlay = new BrowserWindow({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        frame: false,
        show: false,
        transparent: true,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        minimizable: false,
        fullscreenable: false,
        hasShadow: false,
        roundedCorners: false,
        webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
      })
      // 该显示器的取色覆盖窗（全透明，仅放大镜可见）。
      overlay.setAlwaysOnTop(true, 'screen-saver')
      screenPickImages.set(overlay.webContents.id, source.thumbnail.toDataURL())
      overlay.on('closed', () => {
        if (screenPickOverlays.includes(overlay)) finishScreenPick(null)
      })
      overlay.once('ready-to-show', () => {
        if (!screenPickResolver || overlay.isDestroyed()) return
        // 透明窗显示时用户不可见，直接显示即可；鼠标所在屏聚焦以响应 Esc。
        if (screen.getDisplayNearestPoint(cursorPoint).id === display.id) {
          overlay.show()
          overlay.focus()
        } else {
          overlay.showInactive()
        }
      })
      screenPickOverlays.push(overlay)
      void overlay.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildScreenPickOverlayHtml()))
    })
  })
}

/**
 * 发送系统通知（系统不支持时静默忽略）。
 */
function showSystemNotification(title: string, body: string): boolean {
  if (!Notification.isSupported()) return false
  new Notification({ title: title.slice(0, 60), body: body.slice(0, 200), silent: true }).show()
  return true
}

const floatImageWindows = new Set<BrowserWindow>()
// 悬浮图片置顶窗口集合（可同时悬浮多张）。
const floatImageSources = new Map<number, string>()
// 悬浮图片窗口 webContents.id → 图片 data URL。
const floatImageResizeSessions = new Map<number, FloatImageDragSession>()
// 悬浮图片窗口 webContents.id → 正在进行的拖拽（移动 / 缩放）会话。
const floatImageMeta = new Map<number, FloatImageMeta>()
// 悬浮图片窗口 webContents.id → 图片原始信息（比例 / 原始宽度）。

const FLOAT_IMAGE_MIN_WIDTH = 60
// 悬浮图片窗口最小宽度。
const FLOAT_IMAGE_MIN_HEIGHT = 40
// 悬浮图片窗口最小高度。
const FLOAT_IMAGE_EDGES = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'] as const
// 支持拖拽缩放的八个方位。

type FloatImageEdge = (typeof FLOAT_IMAGE_EDGES)[number]
type FloatImageDragMode = FloatImageEdge | 'move'

interface FloatImageMeta {
  /** 图片原始宽高比（所有缩放都锁定该比例）。 */
  ratio: number
  /** 图片原始像素宽度（「还原大小」用）。 */
  naturalWidth: number
}

interface FloatImageDragSession {
  /** 拖整窗移动，或拖某个方位缩放。 */
  mode: FloatImageDragMode
  /** 按下时的窗口边界。 */
  startBounds: Electron.Rectangle
  /** 按下时的屏幕光标位置。 */
  startCursor: Electron.Point
}

/**
 * 按图片原始宽高比换算窗口尺寸：以宽度为准推导高度，并保证不低于最小尺寸。
 * 高度始终由宽度推导，避免多次缩放后因取整误差累积出现拉伸变形。
 */
function fitFloatImageSize(width: number, ratio: number): { width: number; height: number } {
  const safeRatio = ratio > 0 ? ratio : 1
  // 有效宽高比。
  const boundedWidth = Math.max(FLOAT_IMAGE_MIN_WIDTH, FLOAT_IMAGE_MIN_HEIGHT * safeRatio, width)
  // 同时满足最小宽、最小高的宽度。
  return { width: Math.round(boundedWidth), height: Math.round(boundedWidth / safeRatio) }
}

/**
 * 生成悬浮图片窗口页面：整窗拖动移动，八向边角等比缩放，
 * 滚轮 / +- 键等比缩放，右键菜单，Esc 关闭。
 * 移动与缩放都交给主进程按屏幕光标计算，不使用 -webkit-app-region：
 * 拖动区在 Windows 上会被系统当作标题栏，右键会被系统菜单截走。
 */
function buildFloatImageHtml(): string {
  const script = [
    "const pic=document.getElementById('pic');",
    'window.atoolbox.getFloatImageData().then((dataUrl)=>{',
    'if(!dataUrl){window.atoolbox.closeFloatImage();return;}',
    'pic.src=dataUrl;',
    '});',
    'function zoomBy(factor){',
    'window.atoolbox.resizeFloatImage({width:Math.round(window.innerWidth*factor),height:Math.round(window.innerHeight*factor)});',
    '}',
    'let dragPointer=null;',
    'function startDrag(mode,event){',
    'if(event.button!==0)return;',
    'event.preventDefault();',
    'dragPointer=event.pointerId;',
    'document.body.setPointerCapture(event.pointerId);',
    'window.atoolbox.beginFloatImageDrag(mode);',
    '}',
    'function endDrag(event){',
    'if(dragPointer!==event.pointerId)return;',
    'dragPointer=null;',
    'if(document.body.hasPointerCapture(event.pointerId))document.body.releasePointerCapture(event.pointerId);',
    'window.atoolbox.endFloatImageDrag();',
    '}',
    "document.body.addEventListener('pointerdown',(event)=>startDrag('move',event));",
    "document.body.addEventListener('pointermove',(event)=>{if(dragPointer===event.pointerId)window.atoolbox.updateFloatImageDrag();});",
    "document.body.addEventListener('pointerup',endDrag);",
    "document.body.addEventListener('pointercancel',endDrag);",
    "document.body.addEventListener('lostpointercapture',endDrag);",
    `${JSON.stringify(FLOAT_IMAGE_EDGES)}.forEach((edge)=>{`,
    "const grip=document.createElement('div');",
    "grip.className='grip grip-'+edge;",
    "grip.addEventListener('pointerdown',(event)=>{event.stopPropagation();startDrag(edge,event);});",
    'document.body.appendChild(grip);',
    '});',
    "window.addEventListener('wheel',(event)=>{event.preventDefault();zoomBy(event.deltaY<0?1.1:0.9);},{passive:false});",
    "window.addEventListener('keydown',(event)=>{",
    "if(event.key==='Escape'){window.atoolbox.closeFloatImage();return;}",
    "if(event.key==='+'||event.key==='=')zoomBy(1.1);",
    "if(event.key==='-')zoomBy(0.9);",
    '});',
    "document.addEventListener('contextmenu',(event)=>{event.preventDefault();window.atoolbox.showFloatImageMenu();});"
  ].join('')
  // 悬浮图片窗口内联脚本。
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000;}',
    'body{cursor:move;}',
    'img{display:block;width:100vw;height:100vh;-webkit-user-drag:none;user-select:none;pointer-events:none;}',
    '.grip{position:fixed;z-index:2;}',
    '.grip-n{top:0;left:0;right:0;height:7px;cursor:ns-resize;}',
    '.grip-s{bottom:0;left:0;right:0;height:7px;cursor:ns-resize;}',
    '.grip-w{top:0;bottom:0;left:0;width:7px;cursor:ew-resize;}',
    '.grip-e{top:0;bottom:0;right:0;width:7px;cursor:ew-resize;}',
    '.grip-nw,.grip-ne,.grip-sw,.grip-se{width:15px;height:15px;z-index:3;}',
    '.grip-nw{top:0;left:0;cursor:nwse-resize;}',
    '.grip-ne{top:0;right:0;cursor:nesw-resize;}',
    '.grip-sw{bottom:0;left:0;cursor:nesw-resize;}',
    '.grip-se{bottom:0;right:0;cursor:nwse-resize;}',
    '</style></head><body>',
    '<img id="pic" alt="" />',
    `<script>${script}</script></body></html>`
  ].join('')
}

/**
 * 创建悬浮图片窗口：置顶于所有窗口之上，初始尺寸按图片比例缩放至工作区 60% 内。
 */
function showFloatImageWindow(dataUrl: string): boolean {
  const raw = String(dataUrl || '')
  // 图片 data URL。
  if (!raw.startsWith('data:image/')) throw new Error('仅支持图片内容悬浮')
  if (raw.length > 24 * 1024 * 1024) throw new Error('图片过大，无法悬浮显示')
  const image = nativeImage.createFromDataURL(raw)
  // 待悬浮的图片。
  if (image.isEmpty()) throw new Error('无效的图片数据')
  const imageSize = image.getSize()
  // 图片原始尺寸。
  const ratio = imageSize.height > 0 ? imageSize.width / imageSize.height : 1
  // 图片原始宽高比。
  const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  // 鼠标所在显示器工作区。
  const fitScale = Math.min(1, (workArea.width * 0.6) / imageSize.width, (workArea.height * 0.6) / imageSize.height)
  // 初始显示缩放比例。
  const initialSize = fitFloatImageSize(imageSize.width * fitScale, ratio)
  // 初始窗口尺寸（按图片比例并满足最小尺寸）。
  const minSize = fitFloatImageSize(0, ratio)
  // 该比例下的最小窗口尺寸（与页面内缩放下限保持一致）。
  const width = initialSize.width
  // 初始窗口宽度。
  const height = initialSize.height
  // 初始窗口高度。
  const floatWindow = new BrowserWindow({
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
    minWidth: minSize.width,
    minHeight: minSize.height,
    frame: false,
    show: false,
    skipTaskbar: true,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: true,
    roundedCorners: false,
    backgroundColor: '#000000',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false }
  })
  // 悬浮图片窗口。
  floatWindow.setAlwaysOnTop(true, 'screen-saver')
  floatWindow.setAspectRatio(ratio)
  // 原生边框拖拽同样锁定图片比例（与页面内把手行为保持一致）。
  const contentsId = floatWindow.webContents.id
  // 该窗口的 webContents.id（closed 后不可再读）。
  floatImageSources.set(contentsId, raw)
  floatImageMeta.set(contentsId, { ratio, naturalWidth: imageSize.width })
  floatImageWindows.add(floatWindow)
  floatWindow.on('closed', () => {
    floatImageWindows.delete(floatWindow)
    floatImageSources.delete(contentsId)
    floatImageResizeSessions.delete(contentsId)
    floatImageMeta.delete(contentsId)
  })
  floatWindow.once('ready-to-show', () => {
    if (floatWindow.isDestroyed()) return
    floatWindow.show()
    floatWindow.focus()
  })
  void floatWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildFloatImageHtml()))
  return true
}

/**
 * 按 webContents.id 查找悬浮图片窗口。
 */
function findFloatImageWindow(contentsId: number): BrowserWindow | undefined {
  return Array.from(floatImageWindows).find((item) => !item.isDestroyed() && item.webContents.id === contentsId)
}

/**
 * 按 webContents.id 读取悬浮图片的宽高比（元信息丢失时退回当前窗口比例）。
 */
function getFloatImageRatio(contentsId: number, bounds: Electron.Rectangle): number {
  const stored = floatImageMeta.get(contentsId)?.ratio
  // 创建时记录的图片原始宽高比。
  if (stored && stored > 0) return stored
  return bounds.height > 0 ? bounds.width / bounds.height : 1
}

/**
 * 以窗口中心为锚点等比缩放到目标宽度，限制在最小尺寸到工作区 2 倍之间。
 */
function applyFloatImageWidth(contentsId: number, targetWidth: number): void {
  const floatWindow = findFloatImageWindow(contentsId)
  // 请求缩放的悬浮图片窗口。
  if (!floatWindow) return
  const bounds = floatWindow.getBounds()
  // 当前窗口边界。
  const workArea = screen.getDisplayMatching(bounds).workArea
  // 所在显示器工作区。
  const ratio = getFloatImageRatio(contentsId, bounds)
  // 图片宽高比。
  const maxWidth = Math.min(workArea.width * 2, workArea.height * 2 * ratio)
  // 上限对应的宽度（宽高两个方向都不超过工作区 2 倍）。
  const next = fitFloatImageSize(Math.min(targetWidth, maxWidth), ratio)
  // 修正后的窗口尺寸。
  floatWindow.setBounds({
    x: Math.round(bounds.x + (bounds.width - next.width) / 2),
    y: Math.round(bounds.y + (bounds.height - next.height) / 2),
    width: next.width,
    height: next.height
  }, false)
}

/**
 * 等比缩放悬浮图片窗口（滚轮 / +- 键）：只取请求宽度，高度由图片比例推导。
 */
function resizeFloatImageWindow(contentsId: number, payload: { width?: unknown; height?: unknown }): void {
  const requestedWidth = Math.round(Number(payload?.width))
  // 请求宽度。
  const requestedHeight = Math.round(Number(payload?.height))
  // 请求高度（仅用于校验请求是否有效）。
  if (!Number.isFinite(requestedWidth) || !Number.isFinite(requestedHeight) || requestedWidth <= 0 || requestedHeight <= 0) return
  applyFloatImageWidth(contentsId, requestedWidth)
}

/**
 * 把悬浮图片复制到系统剪贴板，并发送系统通知告知结果。
 */
function copyFloatImage(contentsId: number): void {
  const raw = floatImageSources.get(contentsId)
  // 该窗口的图片 data URL。
  if (!raw) return
  const image = nativeImage.createFromDataURL(raw)
  // 待复制的图片。
  if (image.isEmpty()) {
    showSystemNotification('悬浮图片', '复制失败：图片数据无效')
    return
  }
  clipboard.writeImage(image)
  showSystemNotification('悬浮图片', '已复制到剪贴板')
}

/**
 * 还原到图片原始像素尺寸（仍受最小尺寸与工作区 2 倍上限约束）。
 */
function restoreFloatImageSize(contentsId: number): void {
  const meta = floatImageMeta.get(contentsId)
  // 图片原始信息。
  if (!meta) return
  applyFloatImageWidth(contentsId, meta.naturalWidth)
}

/**
 * 悬浮图片窗口右键菜单：复制 / 还原大小 / 关闭。
 * 点击回调触发时窗口可能已关闭，故在回调内重新查找。
 */
function showFloatImageMenu(contentsId: number): void {
  const floatWindow = findFloatImageWindow(contentsId)
  // 弹出菜单的悬浮图片窗口。
  if (!floatWindow) return
  const menu = Menu.buildFromTemplate([
    { label: '复制', click: () => copyFloatImage(contentsId) },
    { label: '还原大小', click: () => restoreFloatImageSize(contentsId) },
    { type: 'separator' as const },
    { label: '关闭', click: () => findFloatImageWindow(contentsId)?.close() }
  ])
  // 右键菜单。
  menu.popup({ window: floatWindow })
}

/**
 * 记录一次拖拽（移动 / 缩放）的起点（窗口边界 + 光标位置）。
 * 后续位移全部在主进程按屏幕坐标计算，避免渲染层缩放倍率带来的偏差。
 */
function beginFloatImageDrag(contentsId: number, mode: unknown): void {
  const floatWindow = findFloatImageWindow(contentsId)
  // 请求拖拽的悬浮图片窗口。
  if (!floatWindow) return
  if (mode !== 'move' && !FLOAT_IMAGE_EDGES.includes(mode as FloatImageEdge)) return
  floatImageResizeSessions.set(contentsId, {
    mode: mode as FloatImageDragMode,
    startBounds: floatWindow.getBounds(),
    startCursor: screen.getCursorScreenPoint()
  })
}

/**
 * 跟随光标移动或等比缩放悬浮图片窗口：缩放始终锁定图片原始宽高比，绝不拉伸变形。
 * 拖角以变化更大的一边为准并固定对角；拖边由该方向推导另一方向，
 * 未拖拽方向保持中心不动。
 */
function updateFloatImageDrag(contentsId: number): void {
  const session = floatImageResizeSessions.get(contentsId)
  // 当前拖拽会话。
  const floatWindow = findFloatImageWindow(contentsId)
  // 请求拖拽的悬浮图片窗口。
  if (!session || !floatWindow) return
  const cursor = screen.getCursorScreenPoint()
  // 当前光标屏幕坐标。
  const start = session.startBounds
  // 按下瞬间的窗口边界。
  const deltaX = cursor.x - session.startCursor.x
  // 光标横向位移。
  const deltaY = cursor.y - session.startCursor.y
  // 光标纵向位移。
  if (session.mode === 'move') {
    floatWindow.setBounds({ x: start.x + deltaX, y: start.y + deltaY, width: start.width, height: start.height }, false)
    return
  }
  const ratio = getFloatImageRatio(contentsId, start)
  // 图片宽高比。
  const dragWest = session.mode.includes('w')
  // 是否拖拽左边。
  const dragEast = session.mode.includes('e')
  // 是否拖拽右边。
  const dragNorth = session.mode.includes('n')
  // 是否拖拽上边。
  const dragSouth = session.mode.includes('s')
  // 是否拖拽下边。
  const widthByX = start.width + (dragEast ? deltaX : -deltaX)
  // 横向拖拽推导出的宽度。
  const widthByY = (start.height + (dragSouth ? deltaY : -deltaY)) * ratio
  // 纵向拖拽推导出的宽度（按比例换算）。
  const horizontal = dragWest || dragEast
  // 是否包含横向。
  const vertical = dragNorth || dragSouth
  // 是否包含纵向。
  const targetWidth = horizontal && vertical ? Math.max(widthByX, widthByY) : horizontal ? widthByX : widthByY
  // 目标宽度（拖角时取变化更大的一边）。
  const next = fitFloatImageSize(targetWidth, ratio)
  // 修正后的窗口尺寸。
  floatWindow.setBounds({
    x: dragWest ? start.x + start.width - next.width : dragEast ? start.x : Math.round(start.x + (start.width - next.width) / 2),
    y: dragNorth ? start.y + start.height - next.height : dragSouth ? start.y : Math.round(start.y + (start.height - next.height) / 2),
    width: next.width,
    height: next.height
  }, false)
}

/**
 * 结束拖拽会话。
 */
function endFloatImageDrag(contentsId: number): void {
  floatImageResizeSessions.delete(contentsId)
}

/**
 * 停止正在执行的主窗口高度动画。
 */
function stopWindowHeightAnimation(): void {
  if (!windowHeightAnimationTimer) return
  clearInterval(windowHeightAnimationTimer)
  windowHeightAnimationTimer = null
}

/**
 * 主窗口底色跟随当前主题：
 * 高度变化瞬间新暴露区域由系统先用窗口底色填充，颜色一致可避免闪色块。
 */
function syncMainWindowBackgroundColor(): void {
  if (!mainWindow) return
  const theme = readData().settings.theme
  // 用户主题设置。
  const isDark = theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors)
  // 是否按深色渲染。
  mainWindow.setBackgroundColor(isDark ? '#0d1114' : '#f4f6fb')
}

/**
 * 强制重绘主窗口整个表面。
 * setOpacity 使窗口成为分层窗口（WS_EX_LAYERED），Windows 上改变边界后
 * DWM 可能把陈旧的屏幕内容合成进新表面（鬼影条带），必须整帧重绘清除。
 */
function invalidateMainWindow(): void {
  mainWindow?.webContents.invalidate()
}

/**
 * 将主窗口高度平滑过渡到目标值。
 * 仅动画 height（必要时微调 y），避免每帧改 x 造成卡顿。
 * durationMs 由渲染层给出，用于和内容自身的 CSS 过渡同时长收尾。
 */
function animateMainWindowBounds(targetBounds: { x: number; y: number; width: number; height: number }, finalMinimumHeight: number, durationMs = mainWindowHeightAnimationDuration): void {
  if (!mainWindow) return
  stopWindowHeightAnimation()
  const startBounds = mainWindow.getBounds()
  // 动画开始时的窗口边界。
  const heightDelta = Math.abs(startBounds.height - targetBounds.height)
  // 高度变化量。
  const yDelta = Math.abs(startBounds.y - targetBounds.y)
  // 纵向位置变化量。
  if (heightDelta < mainWindowHeightAnimationMinDelta && yDelta < mainWindowHeightAnimationMinDelta) {
    mainWindow.setMinimumSize(mainWindowMinimumWidth, finalMinimumHeight)
    if (startBounds.height !== targetBounds.height || startBounds.y !== targetBounds.y) {
      mainWindow.setBounds({ x: startBounds.x, y: targetBounds.y, width: startBounds.width, height: targetBounds.height }, false)
      invalidateMainWindow()
    }
    return
  }
  const effectiveDuration = Math.max(1, Math.min(mainWindowHeightAnimationMaxDuration, Math.round(durationMs) || mainWindowHeightAnimationDuration))
  // 本次动画实际时长。
  // 展开时先把窗口最小高度放开，否则中间帧会被旧的 minimumSize 夹住，动画看起来是瞬跳。
  if (targetBounds.height > startBounds.height) mainWindow.setMinimumSize(mainWindowMinimumWidth, Math.min(finalMinimumHeight, startBounds.height))
  const startedAt = Date.now()
  // 高度动画开始时间。
  const animateY = yDelta >= mainWindowHeightAnimationMinDelta
  // 是否需要同时动画 y（仅在必须夹入工作区时）。
  windowHeightAnimationTimer = setInterval(() => {
    if (!mainWindow) {
      stopWindowHeightAnimation()
      return
    }
    const progress = Math.min(1, (Date.now() - startedAt) / effectiveDuration)
    // 高度动画线性进度。
    const easedProgress = 1 - Math.pow(1 - progress, 3)
    // 三次缓出，与渲染层网格的 cubic-bezier(0.22, 1, 0.36, 1) 观感一致。
    const nextHeight = Math.round(startBounds.height + (targetBounds.height - startBounds.height) * easedProgress)
    // 当前帧高度。
    const nextY = animateY
      ? Math.round(startBounds.y + (targetBounds.y - startBounds.y) * easedProgress)
      : startBounds.y
    // 当前帧 y；水平位置保持不动。
    mainWindow.setBounds({ x: startBounds.x, y: nextY, width: startBounds.width, height: nextHeight }, false)
    // 分层窗口每帧都要重绘，否则 Windows DWM 会把陈旧内容合成进新暴露的区域（鬼影条带）。
    if (process.platform === 'win32') invalidateMainWindow()
    if (progress < 1) return
    stopWindowHeightAnimation()
    mainWindow.setBounds({ x: startBounds.x, y: targetBounds.y, width: startBounds.width, height: targetBounds.height }, false)
    mainWindow.setMinimumSize(mainWindowMinimumWidth, finalMinimumHeight)
    invalidateMainWindow()
  }, mainWindowHeightAnimationFrameMs)
}

/**
 * 按渲染内容调整主窗口高度。
 * 高度变化时尽量保持顶部不动，只伸长/收缩底部，降低动画掉帧。
 */
function resizeMainWindowHeight(payload: WindowHeightPayload): number {
  if (!mainWindow) return 0
  const currentBounds = mainWindow.getBounds()
  // 主窗口当前边界。
  const workArea = screen.getDisplayMatching(currentBounds).workArea
  // 主窗口所在屏幕的可用工作区。
  const availableMaximumHeight = Math.max(mainWindowMinimumHeight, Math.min(mainWindowMaximumHeight, workArea.height - 32))
  // 当前屏幕允许的最大窗口高度。
  const requestedMinimumHeight = Math.max(mainWindowMinimumHeight, Math.round(payload.minimumHeight || mainWindowMinimumHeight))
  // 当前内容场景请求的最小窗口高度。
  const effectiveMinimumHeight = Math.min(requestedMinimumHeight, availableMaximumHeight)
  // 受屏幕工作区限制后的最小窗口高度。
  const targetHeight = Math.min(availableMaximumHeight, Math.max(effectiveMinimumHeight, Math.round(payload.height)))
  // 最终应用的窗口高度。
  let targetY = currentBounds.y
  // 默认保持顶部固定，仅改变高度。
  if (targetY + targetHeight > workArea.y + workArea.height) {
    targetY = workArea.y + workArea.height - targetHeight
  }
  if (targetY < workArea.y) targetY = workArea.y
  const targetBounds = { x: currentBounds.x, y: targetY, width: currentBounds.width, height: targetHeight }
  // 主窗口目标边界（不每帧水平重居中）。
  if (Math.abs(currentBounds.height - targetHeight) < 1 && Math.abs(currentBounds.y - targetY) < 1) {
    return targetHeight
  }
  const currentMinimumHeight = mainWindow.getMinimumSize()[1]
  // 当前主窗口最小高度限制。
  if (effectiveMinimumHeight < currentMinimumHeight) mainWindow.setMinimumSize(mainWindowMinimumWidth, effectiveMinimumHeight)
  // 分层窗口（setOpacity）逐帧改边界需要每帧整帧重绘，否则 Windows DWM 会留下鬼影条带，
  // 该重绘已放进动画循环内，因此 win32 同样播放过渡，不再单次跳变落地。
  if (payload.animate) animateMainWindowBounds(targetBounds, effectiveMinimumHeight, payload.durationMs)
  else {
    stopWindowHeightAnimation()
    mainWindow.setMinimumSize(mainWindowMinimumWidth, effectiveMinimumHeight)
    mainWindow.setBounds(targetBounds, false)
    invalidateMainWindow()
  }
  return targetHeight
}

/**
 * 主窗口失焦后自动隐藏。
 */
function handleMainWindowBlur(): void {
  if (windowVisibilityLockCount > 0 || Date.now() < windowVisibilityGuardUntil) return
  hideMainWindow()
}

/**
 * 将快捷键唤出时的剪贴板文本发送给渲染层识别。
 * 相同内容只发送一次，避免反复呼出窗口时重复自动填入。
 */
function emitShortcutClipboardCandidate(candidateText = clipboard.readText()): void {
  const clipboardText = candidateText.trim()
  // 快捷键唤出时读取的剪贴板文本。
  if (!clipboardText || clipboardText.length > 20000) return
  if (clipboardText === lastShortcutClipboardCandidate) return
  lastShortcutClipboardCandidate = clipboardText
  mainWindow?.webContents.send('shortcut:clipboard-candidate', clipboardText)
}

/**
 * 将快捷键唤出时的剪贴板图片发送给渲染层识别（悬浮图片等插件）。
 * 相同图片只发送一次。
 */
function emitShortcutClipboardImageCandidate(): void {
  const image = clipboard.readImage()
  // 快捷键唤出时读取的剪贴板图片。
  if (image.isEmpty()) return
  const pngBuffer = image.toPNG()
  // 图片 PNG 字节。
  if (!pngBuffer.length || pngBuffer.length > 16 * 1024 * 1024) return
  const imageHash = createHash('sha1').update(pngBuffer).digest('hex')
  // 图片内容指纹。
  if (imageHash === lastShortcutClipboardImageHash) return
  lastShortcutClipboardImageHash = imageHash
  mainWindow?.webContents.send('shortcut:clipboard-image-candidate', 'data:image/png;base64,' + pngBuffer.toString('base64'))
}

/**
 * 显示或隐藏主窗口，并可在显示后检查剪贴板候选内容。
 */
function toggleWindow(inspectClipboard = false): void {
  if (!mainWindow) return
  const shouldHide = mainWindow.isVisible() && mainWindow.isFocused()
  // 当前快捷键动作是否应隐藏窗口。
  if (shouldHide) {
    hideMainWindow()
    return
  }
  showMainWindow({ followCursorDisplay: true })
  if (inspectClipboard) {
    emitShortcutClipboardCandidate()
    emitShortcutClipboardImageCandidate()
  }
}
/**
 * 判断是否为页面刷新类快捷键（Ctrl/Cmd+R、Ctrl/Cmd+Shift+R、F5 等）。
 */
function isPageReloadShortcut(input: Electron.Input): boolean {
  if (input.type !== 'keyDown') return false
  const key = input.key.toLowerCase()
  // 当前按键。
  if (key === 'f5') return true
  if ((input.control || input.meta) && key === 'r') return true
  return false
}

/**
 * 禁用窗口刷新快捷键与默认菜单中的 Reload。
 */
function disableWindowReloadShortcuts(window: BrowserWindow): void {
  window.webContents.on('before-input-event', (event, input) => {
    if (isPageReloadShortcut(input)) event.preventDefault()
  })
}

/**
 * 创建主窗口。
 */
function createWindow(): void {
  // backgroundThrottling 必须关闭：主窗口长期处于隐藏态，默认节流会挂起渲染层的定时器与动画帧，
  // 隐藏后的会话重置就不会按时执行，等到再次唤出才补跑，用户会先看到上次的界面再突然跳回初始态。
  mainWindow = new BrowserWindow({ width: 860, height: 580, minWidth: mainWindowMinimumWidth, minHeight: mainWindowMinimumHeight, resizable: false, maximizable: false, show: false, skipTaskbar: mainWindowSkipsTaskbar, frame: false, title: 'AToolBox', backgroundColor: '#11181c', webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const data = readData()
  // 当前窗口设置数据。
  mainWindow.setOpacity(data.settings.opacity / 100)
  syncMainWindowBackgroundColor()
  mainWindow.on('blur', handleMainWindowBlur)
  disableWindowReloadShortcuts(mainWindow)
  if (process.env.ELECTRON_RENDERER_URL) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}
/**
 * 注册全局快捷键。
 */
function registerShortcut(): void {
  const data = readData()
  // 当前应用设置数据。
  const shortcut = process.env.ATOOLBOX_SMOKE_SHORTCUT || data.settings.shortcut
  // 待注册的全局快捷键。
  globalShortcut.unregisterAll()
  shortcutRecordingCaptureRegistered = false
  try {
    shortcutRegistered = globalShortcut.register(shortcut, handleRegisteredGlobalShortcut)
    activeRegisteredShortcut = shortcutRegistered ? shortcut : ''
  } catch {
    shortcutRegistered = false
    activeRegisteredShortcut = ''
  }
}

/**
 * 处理已注册的主快捷键，录制期间转发组合键，否则切换窗口。
 */
function handleRegisteredGlobalShortcut(): void {
  if (shortcutSuspendedForRecording) {
    mainWindow?.webContents.send('shortcut:recording-captured', activeRegisteredShortcut)
    return
  }
  toggleWindow(true)
}

/**
 * 将录制期间捕获的 Ctrl+Space 转发给渲染层。
 */
function emitCapturedCtrlSpace(): void {
  mainWindow?.webContents.send('shortcut:recording-captured', 'CommandOrControl+Space')
}

/**
 * 暂停全局快捷键以允许渲染层录制当前组合键。
 */
function suspendShortcutForRecording(): boolean {
  shortcutSuspendedForRecording = true
  if (activeRegisteredShortcut === 'CommandOrControl+Space' && shortcutRegistered) {
    shortcutRecordingCaptureRegistered = true
    return true
  }
  try {
    shortcutRecordingCaptureRegistered = globalShortcut.register('CommandOrControl+Space', emitCapturedCtrlSpace)
  } catch {
    shortcutRecordingCaptureRegistered = false
  }
  return shortcutRecordingCaptureRegistered || shortcutRegistered
}

/**
 * 结束录制并恢复当前配置的全局快捷键。
 */
function resumeShortcutAfterRecording(): boolean {
  shortcutSuspendedForRecording = false
  shortcutRecordingCaptureRegistered = false
  registerShortcut()
  return shortcutRegistered
}

/**
 * 验证主窗口可通过快捷键动作切换显示状态。
 */
function runWindowToggleSmoke(): boolean {
  if (!mainWindow) return false
  showMainWindow()
  // 显示可能在等待渲染层重置回执，烟测同步断言前先落地。
  flushPendingShow()
  toggleWindow()
  const hidden = !mainWindow.isVisible()
  // 首次切换后是否隐藏。
  toggleWindow()
  flushPendingShow()
  return hidden && mainWindow.isVisible()
}

/**
 * 验证快捷键唤出时仅自动搜索可识别的剪贴板内容。
 */
async function runShortcutClipboardSearchSmoke(): Promise<boolean> {
  if (!mainWindow) return false
  emitShortcutClipboardCandidate('ordinary clipboard text')
  await mainWindow.webContents.executeJavaScript('new Promise((resolve) => setTimeout(resolve, 80))')
  const unmatchedValue = await mainWindow.webContents.executeJavaScript(`document.querySelector('.search-box input')?.value || ''`) as string
  // 普通剪贴板文本触发后的搜索框内容。
  emitShortcutClipboardCandidate('aGVsbG8=')
  await mainWindow.webContents.executeJavaScript('new Promise((resolve) => setTimeout(resolve, 120))')
  const matchedState = await mainWindow.webContents.executeJavaScript(`({ value: document.querySelector('.search-box input')?.value || '', hasResult: Array.from(document.querySelectorAll('.icon-result-tile')).some((item) => item.textContent?.includes('Base64 decode')) })`) as { value: string; hasResult: boolean }
  // 可识别 Base64 内容触发后的搜索状态。
  await mainWindow.webContents.executeJavaScript(`(() => { const input = document.querySelector('.search-box input'); if (!input) return; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  return unmatchedValue === '' && matchedState.value === 'aGVsbG8=' && matchedState.hasResult
}

/**
 * 验证插件工作区在内容变化前后保持固定窗口高度。
 */
async function runPluginFixedHeightSmoke(): Promise<{ passed: boolean; opened: boolean; initialHeight: number; changedHeight: number }> {
  if (!mainWindow) return { passed: false, opened: false, initialHeight: 0, changedHeight: 0 }
  const pluginState = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      // 渲染等待方法。
      const launcher = Array.from(document.querySelectorAll('.launcher-tile')).find((item) => item.textContent?.includes('Smoke Recent 1'));
      // 不新增最近记录的插件测试启动项。
      if (!launcher) return { opened: false, initialHeight: 0, changedHeight: 0 };
      launcher.click();
      await wait(320);
      const opened = Boolean(document.querySelector('.encoding-workspace'));
      // 编码助手插件是否成功打开。
      const initialHeight = window.innerHeight;
      // 插件打开后的窗口高度。
      const pluginInput = document.querySelector('.encoding-input-panel textarea');
      // 插件内容输入框。
      if (pluginInput) {
        const textareaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        // 原生文本域值设置器。
        textareaSetter.call(pluginInput, Array.from({ length: 80 }, () => 'hello%20world').join('\\n'));
        pluginInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await wait(180);
      const changedHeight = window.innerHeight;
      // 插件内容变化后的窗口高度。
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(260);
      return { opened, initialHeight, changedHeight };
    })()
  `) as { opened: boolean; initialHeight: number; changedHeight: number }
  // 插件固定高度烟测状态。
  return { ...pluginState, passed: pluginState.opened && pluginState.initialHeight === 640 && pluginState.changedHeight === 640 }
}

/**
 * 验证应用启动成功后主窗口自动隐藏。
 */
async function runApplicationLaunchHideSmoke(): Promise<boolean> {
  if (!mainWindow) return false
  showMainWindow()
  flushPendingShow()
  await launchApplicationAndHideWindow(async () => true)
  const hidden = !mainWindow.isVisible()
  // 模拟应用启动后主窗口是否隐藏。
  showMainWindow()
  flushPendingShow()
  return hidden
}

/**
 * 验证窗口失焦隐藏后一次快捷键即可重新呼出。
 */
async function runWindowRecallAfterBlurSmoke(): Promise<boolean> {
  if (!mainWindow) return false
  showMainWindow()
  flushPendingShow()
  handleMainWindowBlur()
  const hiddenAfterBlur = !mainWindow.isVisible()
  // 主窗口失焦后是否隐藏。
  toggleWindow()
  flushPendingShow()
  return hiddenAfterBlur && mainWindow.isVisible()
}

/**
 * 验证原生文件对话框打开期间失焦不会隐藏主窗口。
 */
async function runNativeDialogVisibilitySmoke(): Promise<boolean> {
  if (!mainWindow) return false
  showMainWindow()
  const remainedVisible = await runWithVisibleNativeDialog(async () => {
    handleMainWindowBlur()
    return Boolean(mainWindow?.isVisible())
  })
  // 模拟文件对话框触发失焦后主窗口是否仍然显示。
  return remainedVisible && mainWindow.isVisible()
}

/**
 * 验证数据还原期间失焦不会隐藏主窗口。
 */
function runRestoreVisibilitySmoke(): boolean {
  if (!mainWindow) return false
  showMainWindow()
  acquireMainWindowVisibilityLock()
  handleMainWindowBlur()
  const remainedVisible = mainWindow.isVisible()
  // 模拟还原期间失焦后的主窗口可见状态。
  releaseMainWindowVisibilityLock()
  return remainedVisible && mainWindow.isVisible()
}
/**
 * 验证本地账号、剪贴板和日志数据持久化。
 */
async function runLocalDataSmoke(): Promise<boolean> {
  const smokeUser: UserRecord = { id: 1, username: 'local_smoke', nickname: 'Local Smoke', email: 'local@smoke.test', createdAt: new Date().toISOString() }
  // 本地烟测用户（服务端账号的本地缓存，不含任何凭据）。
  const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
  // 过期剪贴板时间。
  const manifestPath = join(dirname(getDataPath()), 'local-plugin-smoke.json')
  // 本地插件烟测清单路径。
  const backupPath = join(dirname(getDataPath()), 'backup-smoke.json')
  // 本地备份烟测文件路径。
  const zipBackupPath = join(dirname(getDataPath()), 'backup-smoke.zip')
  // 本地 ZIP 备份烟测文件路径。
  const invalidBackupPath = join(dirname(getDataPath()), 'invalid-backup-smoke.json')
  // 非法备份烟测文件路径。
  const manifestPayload: PluginManifest = { name: 'Local Smoke Plugin', code: 'local_smoke_plugin', description: 'Local smoke plugin', keywords: ['local', 'smoke'], entry: 'index.html', version: '1.0.0', author: 'smoke', permissions: ['clipboard:read', 'file:open'], config: { autoCopy: true } }
  // 本地插件烟测清单。
  const existingRecentLaunchers = readData().recentLaunchers
  // 运行态界面烟测预置的最近启动记录。
  const nextData: AppData = {
    ...structuredClone(defaultData),
    users: [smokeUser],
    currentUserId: smokeUser.id,
    clipboard: [
      { id: 1, content: 'expired clipboard', favorite: false, sourceApp: 'Smoke', createdAt: oldDate },
      { id: 2, content: 'favorite clipboard', favorite: true, sourceApp: 'Smoke', createdAt: oldDate },
      { id: 3, content: 'fresh clipboard', favorite: false, sourceApp: 'Smoke', createdAt: new Date().toISOString() }
    ],
    logs: [],
    recentLaunchers: existingRecentLaunchers,
    settings: { ...defaultSettings, clipboardAutoCleanup: true, clipboardRetentionHours: 1, clipboardFilterSensitive: true, maxSearchHistory: 2 }
  }
  // 本地烟测数据。
  nextData.users[0].nickname = 'Local Smoke Updated'
  appendLog(nextData, 'auth', nextData.users[0].username, 'Update profile')
  mkdirSync(dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, JSON.stringify(manifestPayload), 'utf-8')
  const manifest = readPluginManifest(manifestPath)
  // 读取后的本地插件清单。
  const localPlugin: PluginRecord = { id: nextId(nextData.plugins), name: manifest.name, code: manifest.code, description: manifest.description || 'Local plugin', keywords: manifest.keywords || [manifest.code], enabled: true, pluginType: 'local', entry: manifest.entry, icon: manifest.icon, version: manifest.version || '1.0.0', author: manifest.author, permissions: manifest.permissions || [], config: manifest.config || {} }
  // 本地插件记录。
  nextData.plugins = [...nextData.plugins.filter((plugin) => plugin.code !== localPlugin.code), localPlugin]
  appendLog(nextData, 'plugin', localPlugin.code, 'Import local plugin')
  nextData.plugins = nextData.plugins.map((plugin) => plugin.code === localPlugin.code ? { ...plugin, config: { autoCopy: false, theme: 'compact' } } : plugin)
  appendLog(nextData, 'plugin', localPlugin.code, 'Save plugin config')
  addSearchHistoryRecord(nextData, { keyword: 'first', resultType: 'plugin', title: 'First', description: 'First history' })
  addSearchHistoryRecord(nextData, { keyword: 'second', resultType: 'plugin', title: 'Second', description: 'Second history' })
  addSearchHistoryRecord(nextData, { keyword: 'third', resultType: 'plugin', title: 'Third', description: 'Third history' })
  if (isSensitiveClipboard('token=secret-token')) appendLog(nextData, 'clipboard', 'sensitive', 'Filter sensitive clipboard')
  cleanupExpiredClipboard(nextData)
  writeData(nextData)
  const serializedData = readFileSync(getDataPath(), 'utf-8')
  // 已持久化数据文本。
  const restoredData = readData()
  // 恢复后的本地数据。
  if (/"passwordHash"|"salt"/.test(serializedData)) throw new Error('local account credentials leaked into local data')
  if (restoredData.users[0]?.nickname !== 'Local Smoke Updated') throw new Error('local profile update was not persisted')
  if (restoredData.clipboard.some((item) => item.content === 'expired clipboard')) throw new Error('expired clipboard was not cleaned')
  if (!restoredData.clipboard.some((item) => item.content === 'favorite clipboard')) throw new Error('favorite clipboard was cleaned unexpectedly')
  if (restoredData.searchHistory.length !== 2) throw new Error('search history max setting was not respected')
  if (restoredData.searchHistory.some((item) => item.keyword === 'first')) throw new Error('old search history was not trimmed')
  const restoredPlugin = restoredData.plugins.find((plugin) => plugin.code === localPlugin.code)
  // 恢复后的本地插件。
  if (!restoredPlugin || restoredPlugin.pluginType !== 'local') throw new Error('local plugin manifest was not persisted')
  if (!restoredPlugin.permissions?.includes('clipboard:read') || !restoredPlugin.permissions.includes('file:open')) throw new Error('local plugin permissions were not persisted')
  if (restoredPlugin.config?.theme !== 'compact') throw new Error('local plugin config was not persisted')
  if (!restoredData.logs.some((item) => item.type === 'plugin' && item.target === localPlugin.code)) throw new Error('local plugin trust operation log was not persisted')
  if (!restoredData.logs.some((item) => item.type === 'clipboard')) throw new Error('local operation log was not persisted')
  exportDataToPath(backupPath)
  const backupData = JSON.parse(readFileSync(backupPath, 'utf-8')) as AppData
  // 导出的备份数据。
  if (!backupData.quickLinks.some((item) => item.title === 'GitHub')) throw new Error('exported backup is missing quick links')
  writeData({ ...restoredData, quickLinks: [] })
  const importedData = await importDataFromPath(backupPath)
  // 导入后的本地数据。
  if (!importedData.quickLinks.some((item) => item.title === 'GitHub')) throw new Error('imported backup did not restore quick links')
  const zipBackupArchive = await createWebDavBackupArchive(backupData, 'local-smoke')
  // 本地导入烟测使用的 ZIP 备份。
  writeFileSync(zipBackupPath, zipBackupArchive)
  writeData({ ...importedData, quickLinks: [] })
  const importedZipData = await importDataFromPath(zipBackupPath)
  // 从 ZIP 文件导入后的本地数据。
  if (!importedZipData.quickLinks.some((item) => item.title === 'GitHub')) throw new Error('imported ZIP backup did not restore quick links')
  writeFileSync(invalidBackupPath, JSON.stringify({ invalid: true }), 'utf-8')
  let invalidBackupRejected = false
  // 非法备份是否被拒绝。
  try {
    await importDataFromPath(invalidBackupPath)
  } catch {
    invalidBackupRejected = true
  }
  if (!invalidBackupRejected) throw new Error('invalid backup was not rejected')
  // 旧版本地账号必须在读取时被作废：服务端删库后旧密码还能登录就是这里没清干净。
  writeFileSync(getDataPath(), JSON.stringify({
    users: [{ id: 7, username: 'legacy_smoke', passwordHash: 'deadbeef', salt: 'cafebabe', nickname: 'Legacy', createdAt: new Date().toISOString() }],
    currentUserId: 7,
    pinnedLaunchers: [{ id: 1, userId: 7, itemKey: 'encoding:md5', itemType: 'plugin', title: 'Legacy Pinned', pluginCode: 'encoding_assistant:md5', createdAt: new Date().toISOString() }],
    settings: { ...defaultSettings, serverToken: 'legacy-token', syncEnabled: true }
  }, null, 2), 'utf-8')
  const migratedData = readData()
  // 作废旧版账号后的本地数据。
  if (migratedData.users.length) throw new Error('legacy local accounts were not discarded')
  if (migratedData.currentUserId !== null) throw new Error('legacy login state was not cleared')
  if (migratedData.pinnedLaunchers.length) throw new Error('legacy pinned launchers bound to local user ids were not cleared')
  if (migratedData.settings.serverToken || migratedData.settings.syncEnabled) throw new Error('legacy server token was not cleared')
  if (/"passwordHash"|"salt"/.test(readFileSync(getDataPath(), 'utf-8'))) throw new Error('legacy credentials were left on disk')
  return true
}

/**
 * 输出桌面运行态烟测状态。
 */
async function emitSmokeStatus(): Promise<void> {
  const localDataSmoke = process.env.ATOOLBOX_SMOKE_LOCAL_DATA === '1' ? await runLocalDataSmoke() : undefined
  // 本地数据烟测结果。
  const shortcutClipboardSearchSmoke = await runShortcutClipboardSearchSmoke()
  // 快捷键唤出剪贴板自动搜索烟测结果。
  const pluginFixedHeightSmoke = await runPluginFixedHeightSmoke()
  // 插件固定窗口高度烟测结果。
  const applications = await scanLocalApplications()
  // 扫描后的本机应用列表。
  const applicationIconCount = applications.filter((applicationItem) => Boolean(applicationItem.icon)).length
  // 成功读取真实图标的应用数量。
  const qqApplicationCount = applications.filter((applicationItem) => applicationItem.name.trim().toLowerCase() === 'qq').length
  // QQ 精确名称应用数量。
  const qqApplicationIconCount = applications.filter((applicationItem) => applicationItem.name.trim().toLowerCase() === 'qq' && Boolean(applicationItem.icon)).length
  // 带真实图标的 QQ 应用数量。
  const qqApplicationPngIconCount = applications.filter((applicationItem) => applicationItem.name.trim().toLowerCase() === 'qq' && applicationItem.icon?.startsWith('data:image/png')).length
  // 带 PNG 真实图标的 QQ 应用数量。
  const uninstallApplicationCount = applications.filter((applicationItem) => /uninstall|unins|卸载|remove|移除/i.test([applicationItem.name, applicationItem.path, applicationItem.targetPath || ''].join(' '))).length
  // 卸载类入口数量。
  const rendererApplication = applications.find((applicationItem) => Boolean(applicationItem.icon)) || applications[0]
  // 用于验证渲染层真实图标的本机应用。
  const rendererSmoke = await getRendererSmokeStatus(rendererApplication?.name || '')
  // 渲染层烟测状态。
  const windowToggleSmoke = runWindowToggleSmoke()
  // 主窗口快捷键切换烟测结果。
  const applicationLaunchHideSmoke = await runApplicationLaunchHideSmoke()
  // 应用启动后隐藏窗口烟测结果。
  const windowRecallAfterBlurSmoke = await runWindowRecallAfterBlurSmoke()
  // 窗口失焦后单次快捷键重新呼出烟测结果。
  const nativeDialogVisibilitySmoke = await runNativeDialogVisibilitySmoke()
  // 原生文件对话框打开期间主窗口可见性烟测结果。
  const restoreVisibilitySmoke = runRestoreVisibilitySmoke()
  // 数据还原期间主窗口可见性烟测结果。
  const windowBounds = mainWindow?.getBounds()
  // 主窗口实际尺寸。
  const windowWorkArea = windowBounds ? screen.getDisplayMatching(windowBounds).workArea : null
  // 主窗口所在显示器的工作区。
  const windowVerticalCenterOffset = windowBounds && windowWorkArea
    ? Math.round(windowBounds.y + windowBounds.height / 2 - (windowWorkArea.y + windowWorkArea.height / 2))
    : null
  // 主窗口中心相对显示器工作区中心的垂直偏移。
  const configuredShortcut = readData().settings.shortcut
  // 当前配置的全局快捷键。
  const status = { windowVisible: Boolean(mainWindow?.isVisible()), windowBounds, windowVerticalCenterOffset, taskbarHidden: mainWindowSkipsTaskbar, configuredShortcut, windowToggleSmoke, shortcutClipboardSearchSmoke, pluginFixedHeightSmoke, applicationLaunchHideSmoke, windowRecallAfterBlurSmoke, nativeDialogVisibilitySmoke, restoreVisibilitySmoke, trayReady: Boolean(tray), trayMenuLabels, shortcutRegistered, clipboardWatcherReady: Boolean(clipboardTimer), applicationCount: applications.length, applicationIconCount, qqApplicationCount, qqApplicationIconCount, qqApplicationPngIconCount, uninstallApplicationCount, rendererSmoke, localDataSmoke }
  // 桌面烟测状态。
  const serializedStatus = JSON.stringify(status)
  // 序列化后的烟测状态。
  console.log('ATOOLBOX_SMOKE_STATUS ' + serializedStatus)
  if (process.env.ATOOLBOX_SMOKE_FILE) writeFileSync(process.env.ATOOLBOX_SMOKE_FILE, serializedStatus, 'utf-8')
}

/**
 * 获取渲染层搜索、头像入口和最近列表烟测状态。
 */
async function getRendererSmokeStatus(applicationSearchTerm: string): Promise<RendererSmokeStatus | null> {
  if (!mainWindow) return null
  await mainWindow.webContents.executeJavaScript('new Promise((resolve) => setTimeout(resolve, 300))')
  const accountScreenshotPath = process.env.ATOOLBOX_SMOKE_ACCOUNT_SCREENSHOT
  // 登录态账号页烟测截图输出路径。
  if (accountScreenshotPath) {
    await mainWindow.webContents.executeJavaScript(`(async () => { document.querySelector('.search-profile-button')?.click(); await new Promise((resolve) => setTimeout(resolve, 300)); })()`)
    const accountScreenshot = await mainWindow.capturePage()
    // 登录态账号页截图。
    writeFileSync(accountScreenshotPath, accountScreenshot.toPNG())
  }
  return mainWindow.webContents.executeJavaScript(`
    (async () => {
      const applicationQuery = ${JSON.stringify(applicationSearchTerm)};
      // 用于验证真实应用图标的搜索词。
      /**
       * 设置输入框值并触发 Vue 输入事件。
       */
      const setInputValue = (input, value) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        // 原生输入框值设置器。
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      // 输入框值更新方法。
      /**
       * 等待渲染层完成响应式更新。
       */
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      // 渲染等待方法。
      /**
       * 等待符合条件的渲染元素出现。
       */
      const waitForElements = async (selector, predicate, remainingAttempts = 20) => {
        const matchingElements = Array.from(document.querySelectorAll(selector)).filter(predicate);
        // 当前符合条件的渲染元素。
        if (matchingElements.length > 0 || remainingAttempts <= 1) return matchingElements;
        await wait(250);
        return waitForElements(selector, predicate, remainingAttempts - 1);
      };
      // 渲染元素等待方法。
      const navigationControlCount = document.querySelectorAll('.top-nav, .window-actions, .nav-button').length;
      // 已移除顶部工具栏的残留控件数量。
      const profileButtons = Array.from(document.querySelectorAll('.search-box > .search-profile-button'));
      // 搜索框内的账号与设置头像按钮。
      const profileButtonCount = profileButtons.length;
      // 账号与设置头像按钮数量。
      const profileButton = profileButtons[0];
      // 当前账号与设置头像按钮。
      const profileButtonStyle = profileButton ? getComputedStyle(profileButton) : null;
      // 头像按钮计算样式。
      const profileButtonBounds = profileButton ? profileButton.getBoundingClientRect() : null;
      // 头像按钮尺寸。
      const profileButtonIsCircular = Boolean(profileButtonStyle && profileButtonBounds && profileButtonStyle.borderRadius === '50%' && Math.abs(profileButtonBounds.width - profileButtonBounds.height) < 1);
      // 头像按钮是否呈圆形。
      const launcherWindowHeight = window.innerHeight;
      // 打开个人中心前的启动器窗口高度。
      profileButton?.click();
      const personalCenterHeightSamples = [launcherWindowHeight];
      // 个人中心打开过程中的连续窗口高度样本。
      await wait(40);
      personalCenterHeightSamples.push(window.innerHeight);
      await wait(40);
      personalCenterHeightSamples.push(window.innerHeight);
      await wait(40);
      personalCenterHeightSamples.push(window.innerHeight);
      await wait(40);
      personalCenterHeightSamples.push(window.innerHeight);
      await wait(40);
      personalCenterHeightSamples.push(window.innerHeight);
      await wait(80);
      const personalCenterPage = document.querySelector('.personal-center-page');
      // 应用内个人中心页面。
      const personalCenterBounds = personalCenterPage?.getBoundingClientRect();
      // 个人中心页面边界。
      const workspaceBounds = document.querySelector('.workspace')?.getBoundingClientRect();
      // 应用工作区边界。
      const personalCenterBody = document.querySelector('.settings-center-content');
      // 个人中心内容滚动区域。
      const profileOpensSettings = Boolean(personalCenterPage);
      // 头像按钮是否打开应用内个人中心页面。
      const personalCenterFillsWorkspace = Boolean(personalCenterBounds && workspaceBounds && Math.abs(personalCenterBounds.left - workspaceBounds.left) <= 1 && Math.abs(personalCenterBounds.top - workspaceBounds.top) <= 1 && Math.abs(personalCenterBounds.width - workspaceBounds.width) <= 1 && Math.abs(personalCenterBounds.height - workspaceBounds.height) <= 1);
      // 个人中心页面是否铺满整个应用工作区。
      const personalCenterOffsetLeft = personalCenterBounds && workspaceBounds ? personalCenterBounds.left - workspaceBounds.left : 0;
      // 个人中心页面左侧偏移。
      const personalCenterOffsetTop = personalCenterBounds && workspaceBounds ? personalCenterBounds.top - workspaceBounds.top : 0;
      // 个人中心页面顶部偏移。
      const personalCenterWidthDelta = personalCenterBounds && workspaceBounds ? personalCenterBounds.width - workspaceBounds.width : 0;
      // 个人中心页面与视口宽度差。
      const personalCenterHeightDelta = personalCenterBounds && workspaceBounds ? personalCenterBounds.height - workspaceBounds.height : 0;
      // 个人中心页面与视口高度差。
      const personalCenterHasNoModalOverlay = !document.querySelector('.settings-modal-overlay');
      // 个人中心是否不再使用模态遮罩层。
      const personalCenterScrollable = Boolean(personalCenterBody && getComputedStyle(personalCenterBody).overflowY === 'auto');
      // 个人中心内容是否可独立滚动。
      const personalCenterHeightTransitionSmooth = window.innerHeight > launcherWindowHeight && new Set(personalCenterHeightSamples).size >= 2;
      // 打开个人中心时窗口高度是否从启动器高度过渡到设置高度。
      const settingsAccountDefaultVisible = Boolean(document.querySelector('.settings-account-view') && document.querySelector('.settings-sidebar-settings'));
      // 点击头像后是否默认展示账号页和左下角设置入口。
      const accountPanel = document.querySelector('.settings-account-view .account-panel');
      // 登录态账号页面板。
      const accountPanelColumns = accountPanel ? getComputedStyle(accountPanel).gridTemplateColumns.trim().split(/\s+/).filter(Boolean) : [];
      // 登录态账号页面板的网格列。
      const accountPanelSingleColumn = accountPanelColumns.length === 1;
      // 登录态账号页是否使用稳定单列容器。
      const accountSections = Array.from(document.querySelectorAll('.settings-account-view .account-section'));
      // 登录态账号页资料与安全分区。
      const accountSectionCount = accountSections.length;
      // 登录态账号页分区数量。
      const accountLayoutBlocks = Array.from(document.querySelectorAll('.settings-account-view .account-hero, .settings-account-view .account-section, .settings-account-view .account-footer'));
      // 登录态账号页纵向布局区块。
      const accountBlockBounds = accountLayoutBlocks.map((node) => node.getBoundingClientRect());
      // 登录态账号页各区块边界。
      const accountSectionsDoNotOverlap = accountBlockBounds.length === 4 && accountBlockBounds.every((bounds, index) => index === 0 || accountBlockBounds[index - 1].bottom <= bounds.top + 1);
      // 登录态账号页各区块是否保持纵向独立且无重叠。
      document.querySelector('.settings-sidebar-settings')?.click();
      await wait(120);
      const settingsSidebarNavigationWorks = Boolean(document.querySelector('.settings-preferences-view') && document.querySelector('.shortcut-recorder'));
      // 左下角设置入口是否切换到相关设置页面。
      const webDavUrlInput = document.querySelector('[data-testid="webdav-url"]');
      // WebDAV 地址输入框。
      const webDavRemotePathInput = document.querySelector('[data-testid="webdav-remote-path"]');
      // WebDAV 远程目录输入框。
      const webDavUrlInputPresent = Boolean(webDavUrlInput);
      // WebDAV 地址输入框是否存在。
      const webDavRemotePathDefault = webDavRemotePathInput?.value === '/AToolBox/backups';
      // WebDAV 远程目录是否使用默认备份路径。
      const webDavTestButtonPresent = Boolean(document.querySelector('[data-testid="webdav-test"]'));
      // WebDAV 连接测试按钮是否存在。
      const webDavBackupButtonPresent = Boolean(document.querySelector('[data-testid="webdav-backup"]'));
      // WebDAV 立即备份按钮是否存在。
      const webDavBackupSelectPresent = Boolean(document.querySelector('[data-testid="webdav-backup-select"]'));
      // WebDAV ZIP 备份选择框是否存在。
      const webDavRefreshButtonPresent = Boolean(document.querySelector('[data-testid="webdav-refresh"]'));
      // WebDAV 备份列表刷新按钮是否存在。
      const webDavRestoreButtonPresent = Boolean(document.querySelector('[data-testid="webdav-restore"]'));
      // WebDAV ZIP 备份还原按钮是否存在。
      const settingsButtonTexts = Array.from(document.querySelectorAll('.settings-preferences-view button')).map((node) => node.textContent?.trim() || '');
      // 设置页面按钮文本。
      const legacySyncButtonsAbsent = !settingsButtonTexts.includes('登录同步') && !settingsButtonTexts.includes('拉取远程');
      // 旧 REST 同步操作是否已从设置页面移除。
      const settingsToggleHeights = Array.from(document.querySelectorAll('.settings-preferences-view .toggle-setting')).map((node) => node.getBoundingClientRect().height);
      // 设置页面所有开关项高度。
      const settingsToggleHeightsUniform = settingsToggleHeights.length > 0 && Math.max(...settingsToggleHeights) - Math.min(...settingsToggleHeights) <= 1;
      // 设置页面所有开关项高度是否一致。
      const settingsInputGroup = document.querySelector('.settings-input-group');
      // 设置页面输入控件分组。
      const settingsToggleGroup = document.querySelector('.settings-toggle-group');
      // 设置页面复选框分组。
      const settingsToggleItems = settingsToggleGroup ? Array.from(settingsToggleGroup.querySelectorAll('.toggle-setting')) : [];
      // 功能开关分组中的开关项。
      const settingsControlTypesGrouped = Boolean(settingsInputGroup && settingsToggleGroup && !settingsInputGroup.querySelector('input[type="checkbox"]') && !settingsToggleGroup.querySelector('input:not([type="checkbox"])') && settingsToggleItems.length > 0 && settingsToggleItems.every((node) => Boolean(node.querySelector('input[type="checkbox"]'))));
      // 输入控件和复选框是否分别归入独立分组。
      const settingsThemeSelect = Array.from(document.querySelectorAll('.settings-modal select')).find((node) => Array.from(node.options).some((option) => option.value === 'system'));
      // 设置模态主题选择框。
      const originalSettingsTheme = settingsThemeSelect?.value || 'light';
      // 烟测前的设置主题。
      if (settingsThemeSelect) {
        settingsThemeSelect.value = 'system';
        settingsThemeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await wait(100);
      const expectedSystemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      // 当前操作系统对应的实际主题。
      const settingsSystemThemeFollowsOs = Boolean(document.querySelector('.personal-center-page')?.classList.contains(expectedSystemTheme));
      // 个人中心是否跟随操作系统深浅色。
      if (settingsThemeSelect) {
        settingsThemeSelect.value = originalSettingsTheme;
        settingsThemeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await wait(100);
      const settingsWindowHeight = window.innerHeight;
      // 设置模态打开后的窗口高度。
      const input = document.querySelector('.search-box input');
      // 全局搜索输入框。
      const initialShortcutInput = document.querySelector('.shortcut-recorder input');
      // 首次快捷键录制输入框。
      initialShortcutInput?.click();
      await wait(120);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, altKey: true, bubbles: true }));
      await wait(400);
      const alternativeShortcutInput = document.querySelector('.shortcut-recorder input');
      // 录制其他组合键后的输入框。
      const alternativeShortcutRecorded = alternativeShortcutInput?.value === 'Ctrl+Alt+K';
      // 是否成功录制其他组合键。
      alternativeShortcutInput?.click();
      await wait(120);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true }));
      await wait(400);
      const ctrlSpaceShortcutInput = document.querySelector('.shortcut-recorder input');
      // 重新录制 Ctrl+Space 后的输入框。
      const shortcutRerecordCtrlSpace = Boolean(alternativeShortcutRecorded && ctrlSpaceShortcutInput?.value === 'Ctrl+Space');
      // 是否可从其他组合键重新录制为 Ctrl+Space。
      ctrlSpaceShortcutInput?.click();
      await wait(120);
      const shortcutRecordingStarted = document.querySelector('.shortcut-recorder input')?.value === '请按下组合键...';
      // 第三次录制是否已开始。
      document.querySelector('.settings-modal-close')?.click();
      await wait(220);
      profileButton?.click();
      await wait(220);
      document.querySelector('.settings-sidebar-settings')?.click();
      await wait(120);
      const resetShortcutInput = document.querySelector('.shortcut-recorder input');
      // 关闭后重新打开设置模态窗口的快捷键输入框。
      const shortcutRecordingResetAfterViewChange = Boolean(shortcutRecordingStarted && resetShortcutInput?.value !== '请按下组合键...');
      // 关闭设置模态窗口后录制状态是否已重置。
      document.querySelector('.settings-modal-close')?.click();
      await wait(220);
      const adaptiveWindowHeight = window.innerHeight;
      // 关闭设置模态窗口后的自适应窗口高度。
      input?.blur();
      await wait(20);
      const searchBox = document.querySelector('.search-box');
      // 全局搜索框容器。
      const bodyFontSize = Number.parseFloat(getComputedStyle(document.body).fontSize);
      // 页面基础字号。
      const searchInputFontSize = input ? Number.parseFloat(getComputedStyle(input).fontSize) : 0;
      // 搜索输入框字号。
      const searchBoxHeight = searchBox?.getBoundingClientRect().height || 0;
      // 搜索框实际高度。
      input?.focus();
      if (input && applicationQuery) setInputValue(input, applicationQuery);
      const applicationTiles = applicationQuery ? await waitForElements('.icon-result-tile', (node) => node.querySelector('strong')?.textContent?.trim().toLowerCase() === applicationQuery.trim().toLowerCase()) : [];
      // 与目标本机应用同名的搜索结果。
      const applicationImageCount = applicationTiles.filter((node) => Boolean(node.querySelector('.tile-image'))).length;
      // 显示真实图标的目标本机应用数量。
      const applicationLetterIconCount = applicationTiles.filter((node) => Boolean(node.querySelector('.tile-icon'))).length;
      // 显示文字图标的目标本机应用数量。
      const applicationTitle = applicationTiles[0]?.querySelector('strong');
      // 目标本机应用标题。
      const iconTitleWhiteSpace = applicationTitle ? getComputedStyle(applicationTitle).whiteSpace : '';
      // 本机应用标题换行方式。
      if (input) setInputValue(input, 'QQ');
      await wait(500);
      const qqTiles = Array.from(document.querySelectorAll('.icon-result-tile')).filter((node) => node.querySelector('strong')?.textContent?.trim().toLowerCase() === 'qq');
      // QQ 精确名称搜索结果。
      const qqImageCount = qqTiles.filter((node) => Boolean(node.querySelector('.tile-image'))).length;
      // 显示真实图标的 QQ 数量。
      const qqLetterIconCount = qqTiles.filter((node) => Boolean(node.querySelector('.tile-icon'))).length;
      // 显示文字图标的 QQ 数量。
      if (input) setInputValue(input, '');
      await wait(200);
      const recentGrid = document.querySelector('.recent-grid');
      // 最近使用网格。
      const recentTiles = Array.from(document.querySelectorAll('.recent-grid .launcher-tile'));
      // 最近使用启动项。
      const recentTileCount = recentTiles.length;
      // 最近使用启动项数量。
      const recentTitles = recentTiles.map((node) => node.querySelector('strong')?.textContent?.trim() || '');
      // 最近使用启动项标题。
      const recentToggle = Array.from(document.querySelectorAll('.launcher-toolbar button')).find((node) => /^(展开|收起)/.test(node.textContent?.trim() || ''));
      // 最近使用展开按钮。
      const recentToggleVisible = Boolean(recentToggle);
      // 最近使用展开按钮是否显示。
      const recentToggleText = recentToggle?.textContent?.trim() || '';
      // 最近使用展开按钮初始文本。
      const recentInitiallyExpanded = Boolean(recentGrid?.classList.contains('expanded'));
      // 最近使用列表初始展开状态。
      const recentCollapsedHeight = recentGrid?.clientHeight || 0;
      // 最近使用列表折叠高度。
      const recentScrollHeight = recentGrid?.scrollHeight || 0;
      // 最近使用列表完整内容高度。
      const recentFirstRowHeight = recentTiles[0]?.getBoundingClientRect().height || 0;
      // 最近使用列表单行高度。
      const recentTileBounds = recentTiles.map((tile) => tile.getBoundingClientRect());
      // 最近使用启动项边界。
      const recentTileWidth = recentTileBounds[0]?.width || 0;
      // 最近使用单项宽度。
      const recentIconWidth = recentTiles[0]?.querySelector('.tile-image, .tile-icon')?.getBoundingClientRect().width || 0;
      // 最近使用图标宽度。
      const recentColumnGap = recentTileBounds.length > 1 ? Math.max(0, recentTileBounds[1].left - recentTileBounds[0].right) : 0;
      // 最近使用相邻列的水平间距。
      const recentGridStyle = recentGrid ? getComputedStyle(recentGrid) : null;
      // 最近使用网格的计算样式。
      const recentHeightTransitionSmooth = Boolean(recentGridStyle && recentGridStyle.transitionProperty.split(',').some((property) => ['all', 'max-height'].includes(property.trim())) && recentGridStyle.transitionDuration.split(',').some((duration) => Number.parseFloat(duration) > 0));
      // 最近使用高度是否配置了有效过渡。
      recentToggle?.click();
      await wait(360);
      const recentExpanded = Boolean(recentGrid?.classList.contains('expanded'));
      // 最近使用列表点击后的展开状态。
      const recentExpandedHeight = recentGrid?.clientHeight || 0;
      // 最近使用列表展开高度。
      const recentExpandedScrollHeight = recentGrid?.scrollHeight || 0;
      // 最近使用列表展开后的完整内容高度。
      const recentCollapseText = recentToggle?.textContent?.trim() || '';
      // 最近使用列表展开后的按钮文本。
      recentToggle?.click();
      await wait(360);
      const recentCollapsedAfterToggle = Boolean(recentGrid && !recentGrid.classList.contains('expanded'));
      // 最近使用列表是否可再次收起。
      const launcherTitle = recentTiles[0]?.querySelector('strong');
      // 最近使用启动项标题。
      const launcherTitleWhiteSpace = launcherTitle ? getComputedStyle(launcherTitle).whiteSpace : '';
      // 最近使用标题换行方式。
      return { applicationImageCount, applicationLetterIconCount, qqImageCount, qqLetterIconCount, iconTitleWhiteSpace, launcherTitleWhiteSpace, navigationControlCount, profileButtonCount, profileButtonIsCircular, profileOpensSettings, personalCenterFillsWorkspace, personalCenterHasNoModalOverlay, personalCenterScrollable, personalCenterHeightTransitionSmooth, personalCenterOffsetLeft, personalCenterOffsetTop, personalCenterWidthDelta, personalCenterHeightDelta, settingsAccountDefaultVisible, accountPanelSingleColumn, accountSectionCount, accountSectionsDoNotOverlap, settingsSidebarNavigationWorks, settingsControlTypesGrouped, settingsToggleHeightsUniform, settingsSystemThemeFollowsOs, settingsWindowHeight, adaptiveWindowHeight, shortcutRerecordCtrlSpace, shortcutRecordingResetAfterViewChange, webDavUrlInputPresent, webDavRemotePathDefault, webDavTestButtonPresent, webDavBackupButtonPresent, webDavBackupSelectPresent, webDavRefreshButtonPresent, webDavRestoreButtonPresent, legacySyncButtonsAbsent, bodyFontSize, searchInputFontSize, searchBoxHeight, recentTileCount, recentTitles, recentToggleVisible, recentToggleText, recentInitiallyExpanded, recentCollapsedHeight, recentScrollHeight, recentFirstRowHeight, recentTileWidth, recentIconWidth, recentColumnGap, recentHeightTransitionSmooth, recentExpanded, recentExpandedHeight, recentExpandedScrollHeight, recentCollapseText, recentCollapsedAfterToggle };
    })()
  `) as Promise<RendererSmokeStatus>
}
/**
 * 获取当前平台开机启动可执行路径。
 */
function getAutoLaunchExecutablePath(): string {
  return process.execPath
}

/**
 * 获取当前平台开机启动参数。
 * 打包版直接启动应用；开发态需要把应用入口传给 Electron。
 */
function getAutoLaunchArgs(): string[] {
  if (app.isPackaged) return []
  const appEntry = process.env.ATOOLBOX_AUTOLAUNCH_ENTRY || app.getAppPath()
  // 开发态传给 Electron 的应用入口路径。
  return [appEntry]
}

/**
 * 读取系统当前开机启动状态。
 */
function getAutoLaunchStatus(): { openAtLogin: boolean; executableWillLaunchAtLogin: boolean; wasOpenedAtLogin: boolean } {
  const loginItemOptions = process.platform === 'win32'
    ? { path: getAutoLaunchExecutablePath(), args: getAutoLaunchArgs() }
    : undefined
  // 与写入时保持一致的登录项查询参数。
  const status = app.getLoginItemSettings(loginItemOptions)
  // 系统登录项状态。
  return {
    openAtLogin: Boolean(status.openAtLogin),
    executableWillLaunchAtLogin: Boolean((status as { executableWillLaunchAtLogin?: boolean }).executableWillLaunchAtLogin ?? status.openAtLogin),
    wasOpenedAtLogin: Boolean(status.wasOpenedAtLogin)
  }
}

/**
 * 在 Linux 上通过 XDG Autostart 写入或移除开机启动项。
 */
function applyLinuxAutoLaunch(enabled: boolean): void {
  const configHome = process.env.XDG_CONFIG_HOME || join(app.getPath('home'), '.config')
  // Linux 用户配置目录。
  const autostartDirectory = join(configHome, 'autostart')
  // XDG 开机启动目录。
  const desktopEntryPath = join(autostartDirectory, 'atoolbox.desktop')
  // AToolBox 开机启动桌面项路径。
  if (!enabled) {
    if (existsSync(desktopEntryPath)) {
      try {
        unlinkSync(desktopEntryPath)
      } catch {
        // 删除失败时不应阻断设置保存。
      }
    }
    return
  }
  mkdirSync(autostartDirectory, { recursive: true })
  const execCommand = app.isPackaged
    ? `"${getAutoLaunchExecutablePath()}"`
    : `"${getAutoLaunchExecutablePath()}" "${app.getAppPath()}"`
  // 开机启动命令。
  const desktopEntry = [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=AToolBox',
    'Comment=AToolBox auto launch',
    `Exec=${execCommand}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true'
  ].join('\n') + '\n'
  // XDG 桌面启动项内容。
  writeFileSync(desktopEntryPath, desktopEntry, 'utf-8')
}

/**
 * 应用开机启动配置，并校验系统是否接受该设置。
 */
function applyAutoLaunch(enabled: boolean): { requested: boolean; openAtLogin: boolean; applied: boolean; message: string } {
  if (process.platform === 'linux') {
    applyLinuxAutoLaunch(enabled)
    return {
      requested: enabled,
      openAtLogin: enabled,
      applied: true,
      message: enabled ? '已写入 Linux 开机启动项' : '已移除 Linux 开机启动项'
    }
  }

  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return {
      requested: enabled,
      openAtLogin: false,
      applied: false,
      message: '当前系统不支持自动配置开机启动'
    }
  }

  const loginItemSettings: {
    openAtLogin: boolean
    openAsHidden: boolean
    path?: string
    args?: string[]
    enabled?: boolean
    name?: string
  } = {
    openAtLogin: enabled,
    openAsHidden: false
  }
  // 待写入系统的登录项配置。

  if (process.platform === 'win32') {
    loginItemSettings.path = getAutoLaunchExecutablePath()
    loginItemSettings.args = getAutoLaunchArgs()
    loginItemSettings.enabled = enabled
    loginItemSettings.name = 'AToolBox'
  }

  app.setLoginItemSettings(loginItemSettings)
  const status = getAutoLaunchStatus()
  // 写入后回读的登录项状态。
  const applied = enabled ? (status.openAtLogin || status.executableWillLaunchAtLogin) : !status.openAtLogin
  // 是否与请求状态一致。
  if (!applied) {
    throw new Error(enabled
      ? '开机自启写入失败，请检查系统启动项权限后重试'
      : '关闭开机自启失败，请到系统启动项中手动取消 AToolBox')
  }
  return {
    requested: enabled,
    openAtLogin: status.openAtLogin,
    applied: true,
    message: enabled ? '开机自启已启用' : '开机自启已关闭'
  }
}
/**
 * 重新加载应用资源（托盘菜单）。
 * 仅刷新渲染页与缓存，不退出进程、不 relaunch。
 */
function reloadApplicationResources(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  // 忽略 HTTP 缓存，确保拿到最新前端资源。
  mainWindow.webContents.reloadIgnoringCache()
}

/**
 * 创建系统托盘（中文右键菜单）。
 */
function createTray(): void {
  const trayIcon = nativeImage.createEmpty()
  // 托盘图标（空图时系统仍可显示占位，后续可换正式图标）。
  const menuTemplate = [
    {
      label: '显示 / 隐藏',
      click: () => toggleWindow()
    },
    {
      label: '重新启动',
      click: () => reloadApplicationResources()
    },
    { type: 'separator' as const },
    {
      label: '退出',
      click: () => app.quit()
    }
  ]
  // 托盘右键菜单项。
  trayMenuLabels = menuTemplate
    .map((item) => ('label' in item ? item.label : ''))
    .filter((label): label is string => Boolean(label))
  // 供 smoke 状态上报的菜单文案。
  tray = new Tray(trayIcon)
  tray.setToolTip('AToolBox')
  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate))
}
/**
 * 检查应用更新状态。
 */
async function checkApplicationUpdate(settings: Settings) { const currentVersion = app.getVersion(); if (!settings.autoUpdate) return { currentVersion, updateAvailable: false, message: 'Auto update disabled', checkedAt: new Date().toISOString() }; try { await requestServer(settings, '/api/health/db'); return { currentVersion, updateAvailable: false, message: 'Connected to server, no update available', checkedAt: new Date().toISOString() } } catch (error) { return { currentVersion, updateAvailable: false, message: error instanceof Error ? 'Update check failed: ' + error.message : 'Update check failed', checkedAt: new Date().toISOString() } } }
/**
 * 启动剪贴板监听。
 */
function startClipboardWatcher(): void { if (clipboardTimer) clearInterval(clipboardTimer); clipboardTimer = setInterval(() => { const data = readData(); const cleaned = cleanupExpiredClipboard(data); if (!data.settings.clipboardEnabled) { if (cleaned) { writeData(data); mainWindow?.webContents.send('clipboard:changed', data.clipboard) } return } const currentText = clipboard.readText().trim(); if (!currentText || currentText === lastClipboardText) return; lastClipboardText = currentText; if (data.settings.clipboardFilterSensitive && isSensitiveClipboard(currentText)) return; data.clipboard = [{ id: nextId(data.clipboard), content: currentText, contentType: 'text', favorite: false, sourceApp: 'System', createdAt: new Date().toISOString() }, ...data.clipboard].slice(0, data.settings.maxClipboard); writeData(data); mainWindow?.webContents.send('clipboard:changed', data.clipboard) }, 1000) }
/**
 * 执行命令记录。
 */
async function executeCommand(command: CommandRecord): Promise<void> { if (command.type === 'script') throw new Error('Script command is disabled by default'); if (command.type === 'open_url') await shell.openExternal(command.value); else await shell.openPath(command.value) }
/**
 * 校验导入备份数据。
 */
function assertBackupData(value: unknown): asserts value is AppData { const candidate = value as Partial<AppData>; if (!candidate || !Array.isArray(candidate.quickLinks) || !Array.isArray(candidate.plugins) || !candidate.settings) throw new Error('Invalid backup file') }
/**
 * 导出本地数据到指定文件。
 */
function exportDataToPath(filePath: string): boolean {
  const data = readData()
  // 待导出的本地数据。
  appendLog(data, 'data', filePath, 'Export data')
  writeData(data)
  writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
  return true
}

/**
 * 合并备份数据、默认值与当前连接凭据。
 */
function createImportedData(backupData: AppData, currentSettings: Settings): AppData {
  const importedData = { ...structuredClone(defaultData), ...backupData, settings: normalizeSettings(backupData.settings) }
  // 合并默认值后的导入数据。
  if (!importedData.settings.webdavPassword) importedData.settings.webdavPassword = currentSettings.webdavPassword
  if (!importedData.settings.serverToken) importedData.settings.serverToken = currentSettings.serverToken
  return importedData
}

/**
 * 从指定 JSON 或 ZIP 文件导入本地数据。
 */
async function importDataFromPath(filePath: string): Promise<AppData> {
  const currentData = readData()
  // 导入前的本地应用数据。
  const fileExtension = extname(filePath).toLowerCase()
  // 导入文件扩展名。
  const backupData = fileExtension === '.zip'
    ? await readWebDavBackupArchive(readFileSync(filePath))
    : JSON.parse(readFileSync(filePath, 'utf-8')) as unknown
  // 从 JSON 或 ZIP 中读取的备份数据。
  assertBackupData(backupData)
  const importedData = createImportedData(backupData, currentData.settings)
  // 可写入本地的数据。
  appendLog(importedData, 'data_restore', filePath, `Restore ${fileExtension === '.zip' ? 'ZIP' : 'JSON'} backup`)
  writeData(importedData)
  try {
    applyAutoLaunch(importedData.settings.autoLaunch)
  } catch (error) {
    console.warn('[AToolBox] Failed to apply auto launch after import:', error)
  }
  return readData()
}

/**
 * 使用当前连接配置还原 WebDAV ZIP 备份。
 */
async function restoreWebDavBackup(settings: WebDavConnectionSettings, remoteFilePath: string): Promise<AppData> {
  const currentData = readData()
  // 还原前的本地应用数据。
  const backupData = await downloadWebDavBackup(settings, remoteFilePath)
  // 从 WebDAV ZIP 中解析的备份数据。
  assertBackupData(backupData)
  const importedData = createImportedData(backupData, currentData.settings)
  // 可写入本地的数据。
  importedData.settings.webdavUrl = settings.url
  importedData.settings.webdavUsername = settings.username
  importedData.settings.webdavPassword = settings.password
  importedData.settings.webdavRemotePath = settings.remotePath
  appendLog(importedData, 'webdav_restore', remoteFilePath, 'Restore WebDAV ZIP backup')
  writeData(importedData)
  try {
    applyAutoLaunch(importedData.settings.autoLaunch)
  } catch (error) {
    console.warn('[AToolBox] Failed to apply auto launch after WebDAV restore:', error)
  }
  return readData()
}

/**
 * 从应用设置生成 WebDAV 连接参数。
 */
function getWebDavConnectionSettings(settings: Settings): WebDavConnectionSettings {
  return { url: settings.webdavUrl, username: settings.webdavUsername, password: settings.webdavPassword, remotePath: settings.webdavRemotePath }
}

/**
 * 生成移除认证密钥后的 WebDAV 备份数据。
 */
function createWebDavBackupData(data: AppData): AppData {
  const backupData = structuredClone(data)
  // 待压缩上传的应用数据副本。
  backupData.settings.webdavPassword = ''
  backupData.settings.serverToken = ''
  return backupData
}
/**
 * 通过业务后端代理上传头像。
 * 图床 Token 只保存在服务端环境变量，桌面端永不接触密钥。
 */
async function uploadAvatarToImageBed(payload: { dataBase64: string; mimeType?: string; fileName?: string }): Promise<{ url: string; src: string }> {
  const settings = readData().settings
  // 当前本地设置。
  const mimeType = (payload.mimeType || 'image/jpeg').split(';')[0].trim() || 'image/jpeg'
  // 上传 MIME 类型。
  if (!/^image\/(jpeg|jpg|png|webp|gif)$/i.test(mimeType)) throw new Error('仅支持 JPG / PNG / WebP / GIF 头像')
  const base64Body = payload.dataBase64.includes(',') ? payload.dataBase64.split(',').pop() || '' : payload.dataBase64
  // 去掉 data URL 前缀后的 base64 内容。
  if (!base64Body) throw new Error('头像数据为空')
  const apiBaseUrl = (settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
  // 业务后端地址。
  try {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    // 请求头；本地登录可无 serverToken，后端图床密钥不依赖前端 JWT。
    if (settings.serverToken) headers.set('Authorization', 'Bearer ' + settings.serverToken)
    const response = await fetch(apiBaseUrl + '/api/avatar/upload', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        dataBase64: base64Body,
        mimeType,
        fileName: payload.fileName || `atoolbox-avatar-${Date.now()}.jpg`
      })
    })
    // 后端代理上传响应。
    const payloadJson = await response.json() as ServerResponse<{ url: string; src: string }>
    // 后端统一响应体。
    if (!response.ok || payloadJson.code >= 400) {
      throw new Error(payloadJson.message || `头像上传失败（HTTP ${response.status}）`)
    }
    if (!payloadJson.data?.url) throw new Error('后端未返回头像地址')
    return payloadJson.data
  } catch (error) {
    const message = error instanceof Error ? error.message : '头像上传失败'
    // 后端代理错误信息。
    if (/ECONNREFUSED|fetch failed|Failed to fetch|network|ENOTFOUND/i.test(message)) {
      throw new Error('无法连接业务后端，请先执行 pnpm dev:server，并在 server/.env 配置 IMAGE_BED_TOKEN')
    }
    if (/Unauthorized|未授权|401/i.test(message)) {
      throw new Error('后端拒绝头像上传，请确认已重启最新 server，且未强制要求登录同步')
    }
    if (/IMAGE_BED_TOKEN/i.test(message)) {
      throw new Error('服务端未配置 IMAGE_BED_TOKEN，请写入 server/.env 后重启后端')
    }
    throw new Error(message)
  }
}

/**
 * 注册 IPC 接口。
 */
function registerIpc(): void {
  ipcMain.handle('app:data', () => { const data = readData(); return { ...data, users: [], currentUser: toUserProfile(data.users.find((user) => user.id === data.currentUserId)), pinnedLaunchers: getCurrentUserPinnedLaunchers(data) } })
  ipcMain.handle('avatar:upload', async (_event, payload: { dataBase64: string; mimeType?: string; fileName?: string }) => {
    const result = await uploadAvatarToImageBed(payload)
    // 图床上传结果。
    const data = readData()
    // 当前应用数据。
    appendLog(data, 'avatar', result.src, 'Upload avatar to image bed')
    writeData(data)
    return result
  })
  ipcMain.handle('auth:send-email-code', async (_event, payload: { email: string }) => {
    const data = readData()
    // 当前应用数据。
    // 发码不需要登录态，显式清空 token 避免带上过期凭据被服务端 401。
    return await requestServer<{ ttlSeconds: number; resendSeconds: number; devCodeLogged: boolean }>(
      { ...data.settings, serverToken: '' },
      '/api/auth/email-code',
      { method: 'POST', body: JSON.stringify({ email: payload.email }) }
    )
  })
  ipcMain.handle('auth:register', async (_event, payload: { username: string; password: string; nickname?: string; email: string; emailCode: string }) => {
    const data = readData()
    // 当前应用数据。
    // 注册与查重都交给服务端：本地没有账号表，重名/重邮箱与验证码只有服务端能判定。
    // 头像不在注册阶段提交，新账号用客户端默认占位头像，登录后可在个人中心上传。
    await requestServer<ServerUserProfile>(
      { ...data.settings, serverToken: '' },
      '/api/auth/register',
      { method: 'POST', body: JSON.stringify({ username: payload.username, password: payload.password, nickname: payload.nickname, email: payload.email, emailCode: payload.emailCode }) }
    )
    // 注册接口只回资料不回令牌，紧接着登录换取 token。
    const user = await loginAgainstServer(data, payload)
    // 注册后登录得到的当前用户。
    appendLog(data, 'auth', user.username, 'Register and login')
    writeData(data)
    return toUserProfile(user)
  })
  ipcMain.handle('auth:login', async (_event, payload: { username: string; password: string }) => {
    const data = readData()
    // 当前应用数据。
    const user = await loginAgainstServer(data, payload)
    // 服务端校验通过的当前用户。
    appendLog(data, 'auth', user.username, 'Login')
    writeData(data)
    return toUserProfile(user)
  })
  ipcMain.handle('auth:logout', () => { const data = readData(); const user = data.users.find((item) => item.id === data.currentUserId); appendLog(data, 'auth', user?.username || 'unknown', 'Logout'); data.currentUserId = null; data.settings.serverToken = ''; data.settings.syncEnabled = false; writeData(data); return true })
  ipcMain.handle('auth:update-profile', async (_event, payload: { nickname?: string; email?: string; avatar?: string }) => {
    const data = readData()
    // 当前应用数据。
    const currentUser = getCurrentUser(data)
    // 当前登录用户。
    const requestedAvatar = payload.avatar === undefined ? undefined : (normalizeAvatarSourceUrl(payload.avatar || '') || payload.avatar)
    // 界面提交的头像地址，可能是仅用于展示的本地缓存 data URL。
    const stableAvatar = requestedAvatar && /^(data|file|blob):/i.test(requestedAvatar) ? currentUser.avatar : requestedAvatar
    // 写入资料时保留服务端远程头像地址，避免把本地 Base64 缓存同步到 MySQL。
    // 邮箱查重与落库都在服务端完成，本地只同步结果。
    const profile = await requestServer<ServerUserProfile>(data.settings, '/api/user/profile', {
      method: 'PUT',
      body: JSON.stringify({ nickname: payload.nickname?.trim() || currentUser.nickname, email: payload.email, avatar: stableAvatar })
    })
    // 服务端返回的最新资料。
    const user = cacheServerUser(data, profile)
    // 同步后的本地缓存用户。
    if (user.avatar && /^https?:\/\//i.test(user.avatar)) await cacheRemoteAvatar(user.avatar)
    appendLog(data, 'auth', user.username, 'Update profile')
    writeData(data)
    return toUserProfile(user)
  })
  ipcMain.handle('avatar:resolve', async (_event, remoteUrl: string) => {
    if (!remoteUrl) return ''
    if (remoteUrl.startsWith('data:') || remoteUrl.startsWith('file:') || remoteUrl.startsWith('blob:')) return remoteUrl
    return (await cacheRemoteAvatar(remoteUrl)) || remoteUrl
  })
  ipcMain.handle('auth:update-password', async (_event, payload: { oldPassword: string; newPassword: string }) => {
    const data = readData()
    // 当前应用数据。
    const user = getCurrentUser(data)
    // 当前登录用户。
    if (!payload.newPassword || payload.newPassword.length < 6) throw new Error('New password must be at least 6 characters')
    // 原密码校验与改密都在服务端完成，本地没有密码哈希可比对。
    await requestServer(data.settings, '/api/user/password', { method: 'PUT', body: JSON.stringify({ oldPassword: payload.oldPassword || '', newPassword: payload.newPassword }) })
    // 改密后旧 token 仍有效，这里主动用新密码换一次令牌，保证本地登录态与新密码一致。
    await loginAgainstServer(data, { username: user.username, password: payload.newPassword })
    appendLog(data, 'auth', user.username, 'Update password')
    writeData(data)
    return true
  })
  ipcMain.handle('quick-link:save', (_event, payload: Partial<QuickLink>) => { const data = readData(); if (payload.id) data.quickLinks = data.quickLinks.map((item) => item.id === payload.id ? { ...item, ...payload } as QuickLink : item); else data.quickLinks.unshift({ id: nextId(data.quickLinks), title: payload.title || 'Untitled link', url: payload.url || 'https://example.com', icon: payload.icon, keywords: payload.keywords || '', category: payload.category || 'Default', sortOrder: payload.sortOrder || 0, openCount: 0, favorite: Boolean(payload.favorite), status: 1, createdAt: new Date().toISOString() }); appendLog(data, 'quick_link', payload.title || 'Quick link', payload.id ? 'Update quick link' : 'Create quick link'); writeData(data); return data.quickLinks })
  ipcMain.handle('quick-link:delete', (_event, id: number) => { const data = readData(); data.quickLinks = data.quickLinks.filter((item) => item.id !== id); appendLog(data, 'quick_link', String(id), 'Delete quick link'); writeData(data); return data.quickLinks })
  ipcMain.handle('quick-link:open', async (_event, id: number) => { const data = readData(); const link = data.quickLinks.find((item) => item.id === id); if (link) { link.openCount += 1; appendLog(data, 'quick_link', link.title, 'Open ' + link.url); writeData(data); await shell.openExternal(link.url) } return data.quickLinks })
  ipcMain.handle('command:save', (_event, payload: Partial<CommandRecord>) => { const data = readData(); if (payload.id) data.commands = data.commands.map((item) => item.id === payload.id ? { ...item, ...payload } as CommandRecord : item); else data.commands.unshift({ id: nextId(data.commands), name: payload.name || 'Untitled command', key: payload.key || '', type: payload.type || 'open_url', value: payload.value || '', runCount: 0, createdAt: new Date().toISOString() }); appendLog(data, 'command', payload.name || 'Command', payload.id ? 'Update command' : 'Create command'); writeData(data); return data.commands })
  ipcMain.handle('command:delete', (_event, id: number) => { const data = readData(); data.commands = data.commands.filter((item) => item.id !== id); appendLog(data, 'command', String(id), 'Delete command'); writeData(data); return data.commands })
  ipcMain.handle('command:run', async (_event, id: number) => { const data = readData(); const command = data.commands.find((item) => item.id === id); if (!command) return data.commands; await executeCommand(command); command.runCount += 1; appendLog(data, 'command', command.name, 'Run command'); writeData(data); return data.commands })
  ipcMain.handle('clipboard:copy', (_event, text: string) => { clipboard.writeText(text); return true })
  ipcMain.handle('clipboard:favorite', (_event, id: number) => { const data = readData(); data.clipboard = data.clipboard.map((item) => item.id === id ? { ...item, favorite: !item.favorite } : item); writeData(data); return data.clipboard })
  ipcMain.handle('clipboard:delete', (_event, id: number) => { const data = readData(); data.clipboard = data.clipboard.filter((item) => item.id !== id); writeData(data); return data.clipboard })
  ipcMain.handle('clipboard:clear', () => { const data = readData(); data.clipboard = []; appendLog(data, 'clipboard', 'all', 'Clear clipboard'); writeData(data); return data.clipboard })
  ipcMain.handle('plugin:toggle', (_event, code: string) => { const data = readData(); const target = data.plugins.find((item) => item.code === code); if (!target || target.pluginType === 'builtin' || isOfficialPluginCode(code)) return data.plugins; data.plugins = data.plugins.map((item) => item.code === code ? { ...item, enabled: !item.enabled } : item); appendLog(data, 'plugin', code, 'Toggle plugin'); writeData(data); return data.plugins })
  ipcMain.handle('plugin:delete', (_event, code: string) => {
    const data = readData()
    // 当前应用数据。
    const plugin = data.plugins.find((item) => item.code === code)
    // 待删除插件。
    if (!plugin || plugin.pluginType === 'builtin') return data.plugins
    // 官方插件随客户端默认安装，不允许卸载。
    if (isOfficialPluginCode(code)) throw new Error('官方插件不可卸载')
    const pluginName = plugin.name
    // 删除前保留名称，用于清理搜索历史。
    data.plugins = data.plugins.filter((item) => item.code !== code)
    purgePluginRelatedRecords(data, code, pluginName)
    appendLog(data, 'plugin', code, 'Delete local plugin')
    writeData(data)
    return data.plugins
  })
  ipcMain.handle('plugin:save-config', (_event, payload: { code: string; config: Record<string, string | number | boolean> }) => { const data = readData(); data.plugins = data.plugins.map((item) => item.code === payload.code ? { ...item, config: payload.config } : item); appendLog(data, 'plugin', payload.code, 'Save plugin config'); writeData(data); return data.plugins })
  ipcMain.handle('encoding:hash', (_event, payload: { algorithm: string; text: string }) => {
    const algorithm = payload.algorithm.toLowerCase()
    // 当前哈希算法。
    const supportedAlgorithms = new Set(['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512'])
    // 支持的哈希算法集合。
    if (!supportedAlgorithms.has(algorithm)) throw new Error('不支持的哈希算法')
    return createHash(algorithm).update(payload.text, 'utf8').digest('hex')
  })
  ipcMain.handle('plugin:import', async () => { const result = await dialog.showOpenDialog({ title: 'Select plugin manifest', filters: [{ name: 'Plugin Manifest', extensions: ['json'] }], properties: ['openFile'] }); if (result.canceled || !result.filePaths[0]) return readData().plugins; const manifest = readPluginManifest(result.filePaths[0]); const data = readData(); const plugin: PluginRecord = { id: nextId(data.plugins), name: manifest.name, code: manifest.code, description: manifest.description || 'Local plugin', keywords: manifest.keywords || [manifest.code], enabled: true, pluginType: 'local', entry: manifest.entry, icon: manifest.icon, version: manifest.version || '1.0.0', author: manifest.author, permissions: manifest.permissions || [], config: manifest.config || {} }; data.plugins = data.plugins.filter((item) => item.code !== plugin.code); data.plugins.push(plugin); appendLog(data, 'plugin', plugin.code, 'Import local plugin'); writeData(data); return data.plugins })
  /**
   * 从官方商店安装远程 Vue 插件（仅写入元数据 + entryUrl，运行时异步组件加载）。
   */
  ipcMain.handle('plugin:install-remote', (_event, payload: { code: string; name: string; description?: string; entryUrl: string; version?: string; author?: string; icon?: string; keywords?: string[]; permissions?: string[]; config?: Record<string, string | number | boolean>; tone?: string; clipboardRules?: PluginClipboardRule[]; features?: PluginFeatureItem[] }) => {
    try {
      const data = readData()
      // 当前应用数据。
      const plain = payload && typeof payload === 'object' ? JSON.parse(JSON.stringify(payload)) as typeof payload : null
      // 去除不可克隆/Proxy 字段后的纯载荷。
      if (!plain) throw new Error('安装参数无效')
      const code = String(plain.code || '').trim()
      // 插件编码。
      const entryUrl = String(plain.entryUrl || '').trim()
      // 远程 ESM 入口。
      if (!code) throw new Error('插件编码不能为空')
      if (!entryUrl || !/^https?:\/\//i.test(entryUrl)) throw new Error('无效的远程插件入口地址：' + (entryUrl || '(空)'))
      if (builtinPluginCodes.has(code)) throw new Error('内置插件无需安装')
      if (isOfficialPluginCode(code)) throw new Error('官方插件已默认安装，无需安装')
      const existing = data.plugins.find((item) => item.code === code)
      // 已存在的同编码插件。
      const clipboardRules = Array.isArray(plain.clipboardRules)
        ? plain.clipboardRules.map((rule) => ({
            name: String(rule.name || '规则'),
            pattern: String(rule.pattern || ''),
            example: String(rule.example || ''),
            action: String(rule.action || ''),
            matchType: rule.matchType,
            regex: rule.regex != null ? String(rule.regex) : undefined,
            regexFlags: rule.regexFlags != null ? String(rule.regexFlags) : undefined
          }))
        : (existing?.clipboardRules || [])
      // 剪贴板自动识别规则。
      const features = Array.isArray(plain.features)
        ? plain.features.map((feature) => ({
            name: String(feature.name || '功能'),
            description: String(feature.description || ''),
            code: feature.code != null ? String(feature.code) : undefined,
            cmds: Array.isArray(feature.cmds) ? feature.cmds : undefined
          }))
        : (existing?.features || [])
      // 功能点与触发指令（features[].cmds）。
      const nextPlugin: PluginRecord = {
        id: existing?.id || nextId(data.plugins),
        name: String(plain.name || existing?.name || code).trim() || code,
        code,
        description: String(plain.description || existing?.description || 'Remote Vue plugin'),
        keywords: Array.isArray(plain.keywords) && plain.keywords.length ? plain.keywords.map(String) : (existing?.keywords || [code]),
        enabled: true,
        pluginType: 'remote',
        entry: entryUrl,
        icon: plain.icon != null ? String(plain.icon) : existing?.icon,
        tone: plain.tone != null ? String(plain.tone) : existing?.tone,
        version: String(plain.version || existing?.version || '1.0.0'),
        author: String(plain.author || existing?.author || 'AToolBox Official'),
        permissions: Array.isArray(plain.permissions) ? plain.permissions.map(String) : (existing?.permissions || []),
        config: plain.config && typeof plain.config === 'object' ? plain.config : (existing?.config || {}),
        clipboardRules,
        features
      }
      // 安装/更新后的远程插件记录（同 code 覆盖名称与入口）。
      data.plugins = data.plugins.filter((item) => item.code !== code)
      data.plugins.push(nextPlugin)
      appendLog(data, 'plugin', code, 'Install remote store plugin')
      writeData(data)
      return data.plugins
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '安装官方插件失败')
    }
  })
  /**
   * 拉取官方商店目录（服务端种子 / 后续开发者后台）。
   */
  ipcMain.handle('store:list-plugins', async (_event, query?: { keyword?: string; category?: string; sort?: string }) => {
    try {
      const data = readData()
      // 当前设置（API 基址）。
      const baseUrl = String(data.settings.apiBaseUrl || 'http://localhost:3000').replace(/\/$/, '')
      // 后端地址。
      const params = new URLSearchParams()
      // 查询参数。
      if (query?.keyword) params.set('keyword', String(query.keyword))
      if (query?.category) params.set('category', String(query.category))
      if (query?.sort) params.set('sort', String(query.sort))
      const url = `${baseUrl}/api/store/plugins${params.toString() ? `?${params}` : ''}`
      // 商店列表 URL。
      const response = await fetch(url)
      // HTTP 响应。
      if (!response.ok) throw new Error(`商店接口请求失败（${response.status}），请确认后端已启动：${baseUrl}`)
      const body = await response.json() as { code?: number; message?: string; data?: unknown }
      // 统一响应体。
      if (body.code !== 200) throw new Error(body.message || '商店接口返回错误')
      return Array.isArray(body.data) ? body.data : []
    } catch (error) {
      const message = error instanceof Error ? error.message : '商店目录加载失败'
      // 错误文案。
      if (/fetch failed|ECONNREFUSED|ENOTFOUND|network/i.test(message)) {
        throw new Error('无法连接商店，请检查网络后重试')
      }
      throw new Error(message)
    }
  })
  /**
   * 拉取官方商店插件详情。
   */
  ipcMain.handle('store:get-plugin', async (_event, code: string) => {
    const data = readData()
    // 当前设置。
    const pluginCode = String(code || '').trim()
    // 插件编码。
    if (!pluginCode) throw new Error('插件编码不能为空')
    const baseUrl = String(data.settings.apiBaseUrl || 'http://localhost:3000').replace(/\/$/, '')
    // 后端地址。
    const response = await fetch(`${baseUrl}/api/store/plugins/${encodeURIComponent(pluginCode)}`)
    // HTTP 响应。
    if (response.status === 404) throw new Error('商店中未找到该插件')
    if (!response.ok) throw new Error(`商店详情请求失败（${response.status}）`)
    const body = await response.json() as { code?: number; message?: string; data?: unknown }
    // 统一响应体。
    if (body.code !== 200) throw new Error(body.message || '商店详情返回错误')
    return body.data
  })
  /**
   * 安装成功后上报商店下载计数（失败静默，不影响安装流程）。
   */
  ipcMain.handle('store:report-download', async (_event, code: string) => {
    try {
      const data = readData()
      // 当前设置。
      const pluginCode = String(code || '').trim()
      // 插件编码。
      if (!pluginCode) return false
      const baseUrl = String(data.settings.apiBaseUrl || 'http://localhost:3000').replace(/\/$/, '')
      // 后端地址。
      const response = await fetch(`${baseUrl}/api/store/plugins/${encodeURIComponent(pluginCode)}/download`, { method: 'POST' })
      // HTTP 响应。
      return response.ok
    } catch {
      return false
    }
  })
  /**
   * 仅预览窗口透明度，不写入设置文件。
   * 用于设置页拖动滑块时实时预览；松开后由渲染层恢复为已保存值。
   */
  ipcMain.handle('window:set-opacity', (_event, opacity: number) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    const normalized = Math.min(100, Math.max(30, Math.round(Number(opacity) || defaultSettings.opacity)))
    // 规范化后的透明度百分比。
    mainWindow.setOpacity(normalized / 100)
    return true
  })
  ipcMain.handle('settings:save', async (_event, settings: Settings) => {
    const data = readData()
    // 当前应用数据。
    const previousSettings = data.settings
    // 保存前的设置，用于失败时恢复。
    data.settings = normalizeSettings(settings)
    appendLog(data, 'settings', 'preferences', 'Save settings')
    writeData(data)
    mainWindow?.setOpacity(data.settings.opacity / 100)
    syncMainWindowBackgroundColor()
    shortcutSuspendedForRecording = false
    registerShortcut()
    if (!shortcutRegistered) {
      data.settings = previousSettings
      writeData(data)
      mainWindow?.setOpacity(previousSettings.opacity / 100)
      registerShortcut()
      throw new Error('快捷键已被系统或其他应用占用')
    }
    try {
      applyAutoLaunch(data.settings.autoLaunch)
    } catch (error) {
      data.settings = { ...data.settings, autoLaunch: previousSettings.autoLaunch }
      writeData(data)
      try {
        applyAutoLaunch(previousSettings.autoLaunch)
      } catch {
        // 回滚系统登录项失败时保留本地设置回退。
      }
      throw error instanceof Error ? error : new Error('开机自启配置失败')
    }
    if (data.settings.syncEnabled && data.settings.serverToken) await requestServer(data.settings, '/api/user/settings', { method: 'PUT', body: JSON.stringify({ settings: data.settings }) })
    return data.settings
  })
  ipcMain.handle('settings:auto-launch-status', () => {
    const data = readData()
    // 当前应用数据。
    const status = getAutoLaunchStatus()
    // 系统开机启动状态。
    return {
      configured: Boolean(data.settings.autoLaunch),
      openAtLogin: status.openAtLogin,
      executableWillLaunchAtLogin: status.executableWillLaunchAtLogin,
      wasOpenedAtLogin: status.wasOpenedAtLogin,
      isPackaged: app.isPackaged
    }
  })
  ipcMain.handle('settings:check-update', async () => checkApplicationUpdate(readData().settings))
  ipcMain.handle('data:export', async () => runWithVisibleNativeDialog(async (ownerWindow) => {
    const result = ownerWindow
      ? await dialog.showSaveDialog(ownerWindow, { title: 'Export AToolBox data', defaultPath: 'atoolbox-backup-' + new Date().toISOString().slice(0, 10) + '.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
      : await dialog.showSaveDialog({ title: 'Export AToolBox data', defaultPath: 'atoolbox-backup-' + new Date().toISOString().slice(0, 10) + '.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
    // 数据导出文件选择结果。
    if (result.canceled || !result.filePath) return false
    return exportDataToPath(result.filePath)
  }))
  ipcMain.handle('data:import', async () => runWithVisibleNativeDialog(async (ownerWindow) => {
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, { title: 'Import AToolBox data', filters: [{ name: 'AToolBox Backup', extensions: ['json', 'zip'] }], properties: ['openFile'] })
      : await dialog.showOpenDialog({ title: 'Import AToolBox data', filters: [{ name: 'AToolBox Backup', extensions: ['json', 'zip'] }], properties: ['openFile'] })
    // 数据导入文件选择结果。
    if (result.canceled || !result.filePaths[0]) return readData()
    return importDataFromPath(result.filePaths[0])
  }))
  ipcMain.handle('webdav:test', async (_event, settings: WebDavConnectionSettings) => testWebDavConnection(settings))
  ipcMain.handle('webdav:backup', async (_event, settings: WebDavConnectionSettings) => {
    const data = readData()
    // 当前应用数据。
    data.settings.webdavUrl = settings.url
    data.settings.webdavUsername = settings.username
    data.settings.webdavPassword = settings.password
    data.settings.webdavRemotePath = settings.remotePath
    writeData(data)
    const result = await uploadWebDavBackup(getWebDavConnectionSettings(data.settings), createWebDavBackupData(data), app.getVersion())
    // WebDAV 备份上传结果。
    appendLog(data, 'webdav_backup', result.remotePath, `Upload ZIP backup (${result.size} bytes)`)
    writeData(data)
    return result
  })
  ipcMain.handle('webdav:list-backups', async (_event, settings: WebDavConnectionSettings) => listWebDavBackups(settings))
  ipcMain.handle('webdav:restore', async (_event, payload: { settings: WebDavConnectionSettings; remoteFilePath: string }) => restoreWebDavBackup(payload.settings, payload.remoteFilePath))
  ipcMain.handle('sync:test', async () => requestServer<{ connected: boolean; storageMode: string; database: string }>(readData().settings, '/api/health/db'))
  ipcMain.handle('sync:login', async (_event, payload: { username: string; password: string }) => { const data = readData(); const user = await loginAgainstServer(data, payload); appendLog(data, 'auth', user.username, 'Login from sync settings'); writeData(data); return data.settings })
  ipcMain.handle('sync:pull', async () => { const data = readData(); const quickLinks = await requestServer<QuickLink[]>(data.settings, '/api/quick-links'); const plugins = await requestServer<PluginRecord[]>(data.settings, '/api/plugins'); const nextData = { ...data, quickLinks, plugins: mergeDefaultPlugins(plugins, data.settings.apiBaseUrl) }; writeData(nextData); return { ...nextData, users: [], currentUser: toUserProfile(nextData.users.find((user) => user.id === nextData.currentUserId)) } })
  ipcMain.handle('application:list', () => listLocalApplicationsDeduped())
  ipcMain.handle('application:open', async (_event, applicationPath: string) => launchApplicationAndHideWindow(() => openLocalApplication(applicationPath)))
  ipcMain.handle('application:show-item-in-folder', (_event, applicationPath: string) => showLocalApplicationInFolder(applicationPath))
  ipcMain.handle('application:open-as-admin', async (_event, applicationPath: string) => launchApplicationAndHideWindow(() => openLocalApplicationAsAdmin(applicationPath)))
  ipcMain.handle('recent-launcher:list', () => readData().recentLaunchers)
  ipcMain.handle('recent-launcher:add', (_event, payload: RecentLauncherPayload) => {
    const data = readData()
    // 本地应用数据。
    const recentLaunchers = addRecentLauncherRecord(data, payload)
    // 更新后的最近启动记录。
    writeData(data)
    return recentLaunchers
  })
  ipcMain.handle('recent-launcher:delete', (_event, id: number) => {
    const data = readData()
    // 本地应用数据。
    const recentLaunchers = deleteRecentLauncherRecord(data, id)
    // 删除后的最近启动记录。
    appendLog(data, 'recent_launcher', String(id), 'Delete recent launcher')
    writeData(data)
    return recentLaunchers
  })
  ipcMain.handle('launcher-pin:list', () => getCurrentUserPinnedLaunchers(readData()))
  ipcMain.handle('launcher-pin:toggle', (_event, payload: PinnedLauncherPayload) => { const data = readData(); const pinnedLaunchers = togglePinnedLauncherRecord(data, payload); appendLog(data, 'launcher_pin', payload.title, pinnedLaunchers.some((item) => item.itemKey === payload.itemKey) ? 'Pin launcher' : 'Unpin launcher'); writeData(data); return pinnedLaunchers })
  ipcMain.handle('launcher-pin:delete', (_event, itemKey: string) => { const data = readData(); const pinnedLaunchers = deletePinnedLauncherRecord(data, itemKey); appendLog(data, 'launcher_pin', itemKey, 'Delete pinned launcher'); writeData(data); return pinnedLaunchers })
  ipcMain.handle('log:list', () => readData().logs)
  ipcMain.handle('log:clear', () => { const data = readData(); data.logs = []; writeData(data); return data.logs })
  ipcMain.handle('search-history:list', () => readData().searchHistory)
  ipcMain.handle('search-history:add', (_event, payload: Omit<SearchHistoryRecord, 'id' | 'createdAt'>) => {
    const data = readData()
    // 本地应用数据。
    const searchHistory = addSearchHistoryRecord(data, payload)
    // 更新后的搜索历史。
    writeData(data)
    return searchHistory
  })
  ipcMain.handle('search-history:delete', (_event, id: number) => { const data = readData(); data.searchHistory = data.searchHistory.filter((item) => item.id !== id); appendLog(data, 'search_history', String(id), 'Delete search history'); writeData(data); return data.searchHistory })
  ipcMain.handle('search-history:clear', () => { const data = readData(); data.searchHistory = []; writeData(data); return data.searchHistory })
  ipcMain.handle('shortcut:suspend-recording', () => suspendShortcutForRecording())
  ipcMain.handle('shortcut:resume-recording', () => resumeShortcutAfterRecording())
  // 渲染层完成隐藏态会话重置后回执：标记界面已是初始态，并显示等待中的窗口。
  ipcMain.on('window:session-reset-done', () => {
    mainWindowSessionClean = true
    flushPendingShow()
  })
  ipcMain.handle('theme:system', () => nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  ipcMain.handle('screen:pick-color', () => pickScreenColorFromScreen())
  ipcMain.handle('screen-pick:image', (event) => screenPickImages.get(event.sender.id) || '')
  ipcMain.on('screen-pick:complete', (_event, hex: unknown) => finishScreenPick(typeof hex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex.toUpperCase() : null))
  ipcMain.handle('float-image:show', (_event, dataUrl: string) => showFloatImageWindow(dataUrl))
  ipcMain.handle('float-image:data', (event) => floatImageSources.get(event.sender.id) || '')
  ipcMain.on('float-image:resize', (event, payload: { width?: unknown; height?: unknown }) => resizeFloatImageWindow(event.sender.id, payload))
  ipcMain.on('float-image:drag-begin', (event, mode: unknown) => beginFloatImageDrag(event.sender.id, mode))
  ipcMain.on('float-image:drag-update', (event) => updateFloatImageDrag(event.sender.id))
  ipcMain.on('float-image:drag-end', (event) => endFloatImageDrag(event.sender.id))
  ipcMain.on('float-image:menu', (event) => showFloatImageMenu(event.sender.id))
  ipcMain.on('float-image:close', (event) => findFloatImageWindow(event.sender.id)?.close())
  ipcMain.handle('notification:show', (_event, payload: { title?: unknown; body?: unknown }) => {
    return showSystemNotification(String(payload?.title || 'AToolBox'), String(payload?.body || ''))
  })
  ipcMain.handle('window:resize-height', (_event, payload: WindowHeightPayload) => resizeMainWindowHeight(payload))
  ipcMain.handle('window:hold-visible', () => acquireMainWindowVisibilityLock())
  ipcMain.handle('window:release-visible', () => releaseMainWindowVisibilityLock())
  ipcMain.handle('window:minimize', () => hideMainWindow())
  ipcMain.handle('window:close', () => app.quit())
}

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('AToolBox')
  // 移除默认应用菜单，避免 View > Reload / Ctrl+R 触发刷新。
  Menu.setApplicationMenu(null)
  createWindow()
  createTray()
  registerIpc()
  registerShortcut()
  startClipboardWatcher()
  try {
    applyAutoLaunch(readData().settings.autoLaunch)
  } catch (error) {
    console.warn('[AToolBox] Failed to apply auto launch on startup:', error)
  }
  nativeTheme.on('updated', () => {
    syncMainWindowBackgroundColor()
    mainWindow?.webContents.send('theme:system-changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  })
  const shouldShowForSmoke = process.env.ATOOLBOX_SMOKE === '1'
  // 烟测环境是否需要主动显示主窗口。
  if (shouldShowForSmoke) {
    showMainWindow()
    setTimeout(emitSmokeStatus, 1500)
  }
})
app.on('window-all-closed', () => { hideMainWindow() })
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopWindowHeightAnimation(); if (clipboardTimer) clearInterval(clipboardTimer) })

