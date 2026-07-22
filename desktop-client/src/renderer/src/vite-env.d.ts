/// <reference types="vite/client" />

type UserProfile = {
  id: number
  username: string
  nickname: string
  email?: string | null
  avatar?: string | null
  status?: number
  lastLoginTime?: string | null
}

type QuickLink = {
  id: number
  title: string
  url: string
  keywords: string
  category: string
  openCount: number
  favorite: boolean
  createdAt: string
}

type ClipboardRecord = {
  id: number
  content: string
  favorite: boolean
  sourceApp: string
  createdAt: string
}

type CommandRecord = {
  id: number
  name: string
  key: string
  type: 'open_url' | 'open_path' | 'open_app' | 'open_file' | 'script'
  value: string
  runCount: number
  createdAt: string
}

/** 插件剪贴板自动识别规则（可执行匹配）。 */
type PluginClipboardRule = {
  name: string
  /** 人类可读匹配说明（商店展示）。 */
  pattern: string
  example: string
  action: string
  /**
   * 匹配类型：
   * - json：可被 JSON.parse 的对象/数组
   * - regex：使用 regex 字段
   * - url：http(s) URL
   * - timestamp：10/13 位 Unix 时间戳
   * - color：#RGB / rgb() / hsl()
   */
  matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color'
  /** matchType=regex 时的正则（可不含首尾 /）。 */
  regex?: string
  /** 正则标志，默认 i。 */
  regexFlags?: string
}

type PluginRecord = {
  id: number
  name: string
  code: string
  description: string
  keywords: string[]
  enabled: boolean
  pluginType?: 'builtin' | 'local' | 'remote'
  /** 本地路径或远程 ESM 入口 URL。 */
  entry?: string
  icon?: string
  version?: string
  author?: string
  permissions?: string[]
  config?: Record<string, string | number | boolean>
  /** 剪贴板自动识别规则（安装自商店时写入）。 */
  clipboardRules?: PluginClipboardRule[]
}

/** 官方商店目录条目（接口返回）。 */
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
  features: Array<{ name: string; description: string }>
  clipboardRules: PluginClipboardRule[]
  packageHint: string
  entryUrl?: string
  keywords?: string[]
  permissions?: string[]
}

type LocalApplication = {
  id: string
  name: string
  path: string
  keywords: string
  icon?: string
  targetPath?: string
  iconPath?: string
}

type OperationLog = {
  id: number
  type: string
  target: string
  detail: string
  createdAt: string
}

type SearchHistoryRecord = {
  id: number
  keyword: string
  resultType: string
  title: string
  description: string
  createdAt: string
}

type LauncherItemType = 'app' | 'plugin' | 'link' | 'command' | 'history'

type RecentLauncherType = 'app' | 'plugin'

type RecentLauncher = {
  id: number
  itemKey: string
  itemType: RecentLauncherType
  title: string
  description: string
  icon?: string
  applicationPath?: string
  targetPath?: string
  pluginCode?: string
  lastUsedAt: string
}

type RecentLauncherPayload = Omit<RecentLauncher, 'id' | 'lastUsedAt'>

type PinnedLauncher = {
  id: number
  userId: number
  itemKey: string
  itemType: LauncherItemType
  title: string
  description: string
  icon?: string
  keyword?: string
  applicationPath?: string
  targetPath?: string
  createdAt: string
}

type PinnedLauncherPayload = Omit<PinnedLauncher, 'id' | 'userId' | 'createdAt'>

type Settings = {
  shortcut: string
  theme: 'light' | 'dark' | 'system'
  clipboardEnabled: boolean
  clipboardAutoCleanup: boolean
  clipboardRetentionHours: number
  clipboardFilterSensitive: boolean
  searchHistoryEnabled: boolean
  maxClipboard: number
  maxSearchHistory: number
  opacity: number
  sessionResetSeconds: number
  autoLaunch: boolean
  autoUpdate: boolean
  apiBaseUrl: string
  syncEnabled: boolean
  serverToken: string
  webdavUrl: string
  webdavUsername: string
  webdavPassword: string
  webdavRemotePath: string
}

type WebDavConnectionSettings = {
  url: string
  username: string
  password: string
  remotePath: string
}

type WebDavBackupResult = {
  fileName: string
  remotePath: string
  size: number
  createdAt: string
}

type WebDavBackupFile = {
  fileName: string
  remotePath: string
  size: number
  lastModified: string
}

type SyncHealth = {
  connected: boolean
  storageMode: string
  database: string
}

type UpdateCheckResult = {
  currentVersion: string
  updateAvailable: boolean
  message: string
  checkedAt: string
}

type EyeDropperConstructor = new () => {
  open: () => Promise<{ sRGBHex: string }>
}

interface Window {
  EyeDropper?: EyeDropperConstructor
}

type AppData = {
  users: unknown[]
  currentUserId: number | null
  currentUser: UserProfile | null
  quickLinks: QuickLink[]
  clipboard: ClipboardRecord[]
  commands: CommandRecord[]
  plugins: PluginRecord[]
  logs: OperationLog[]
  searchHistory: SearchHistoryRecord[]
  recentLaunchers: RecentLauncher[]
  pinnedLaunchers: PinnedLauncher[]
  settings: Settings
}

type AToolBoxApi = {
  getData: () => Promise<AppData>
  registerUser: (payload: { username: string; password: string; nickname?: string; email?: string; avatar?: string }) => Promise<UserProfile>
  loginUser: (payload: { username: string; password: string }) => Promise<UserProfile>
  logoutUser: () => Promise<boolean>
  updateUserProfile: (payload: { nickname: string; email?: string; avatar?: string }) => Promise<UserProfile>
  updateUserPassword: (payload: { oldPassword: string; newPassword: string }) => Promise<boolean>
  uploadAvatar: (payload: { dataBase64: string; mimeType?: string; fileName?: string }) => Promise<{ url: string; src: string }>
  resolveAvatar: (remoteUrl: string) => Promise<string>
  onAvatarCacheReady: (callback: (payload: { sourceUrl: string; dataUrl: string }) => void) => () => void
  saveQuickLink: (payload: Partial<QuickLink>) => Promise<QuickLink[]>
  deleteQuickLink: (id: number) => Promise<QuickLink[]>
  openQuickLink: (id: number) => Promise<QuickLink[]>
  saveCommand: (payload: Partial<CommandRecord>) => Promise<CommandRecord[]>
  deleteCommand: (id: number) => Promise<CommandRecord[]>
  runCommand: (id: number) => Promise<CommandRecord[]>
  copyClipboard: (text: string) => Promise<boolean>
  favoriteClipboard: (id: number) => Promise<ClipboardRecord[]>
  deleteClipboard: (id: number) => Promise<ClipboardRecord[]>
  clearClipboard: () => Promise<ClipboardRecord[]>
  togglePlugin: (code: string) => Promise<PluginRecord[]>
  importPlugin: () => Promise<PluginRecord[]>
  /** 安装官方远程 Vue 插件（元数据 + entryUrl）。 */
  installRemotePlugin: (payload: {
    code: string
    name: string
    description?: string
    entryUrl: string
    version?: string
    author?: string
    icon?: string
    keywords?: string[]
    permissions?: string[]
    config?: Record<string, string | number | boolean>
    clipboardRules?: PluginClipboardRule[]
  }) => Promise<PluginRecord[]>
  /** 拉取官方商店目录。 */
  listStorePlugins: (query?: { keyword?: string; category?: string }) => Promise<StoreCatalogItem[]>
  /** 拉取官方商店插件详情。 */
  getStorePlugin: (code: string) => Promise<StoreCatalogItem>
  deletePlugin: (code: string) => Promise<PluginRecord[]>
  savePluginConfig: (payload: { code: string; config: Record<string, string | number | boolean> }) => Promise<PluginRecord[]>
  hashText: (payload: { algorithm: string; text: string }) => Promise<string>
  saveSettings: (settings: Settings) => Promise<Settings>
  /** 仅预览窗口透明度（不写入设置）。 */
  previewWindowOpacity: (opacity: number) => Promise<boolean>
  getAutoLaunchStatus: () => Promise<{ configured: boolean; openAtLogin: boolean; executableWillLaunchAtLogin: boolean; wasOpenedAtLogin: boolean; isPackaged: boolean }>
  getSystemTheme: () => Promise<'light' | 'dark'>
  onSystemThemeChanged: (callback: (theme: 'light' | 'dark') => void) => () => void
  onWindowHidden: (callback: () => void) => () => void
  onWindowShown: (callback: () => void) => () => void
  onWindowFocusSearch: (callback: () => void) => () => void
  checkUpdate: () => Promise<UpdateCheckResult>
  exportData: () => Promise<boolean>
  importData: () => Promise<AppData>
  testWebDavConnection: (settings: WebDavConnectionSettings) => Promise<{ connected: true; remotePath: string }>
  backupToWebDav: (settings: WebDavConnectionSettings) => Promise<WebDavBackupResult>
  listWebDavBackups: (settings: WebDavConnectionSettings) => Promise<WebDavBackupFile[]>
  restoreWebDavBackup: (payload: { settings: WebDavConnectionSettings; remoteFilePath: string }) => Promise<AppData>
  testSyncConnection: () => Promise<SyncHealth>
  loginServer: (payload: { username: string; password: string }) => Promise<Settings>
  pullServerData: () => Promise<AppData>
  listApplications: () => Promise<LocalApplication[]>
  openApplication: (applicationPath: string) => Promise<boolean>
  showApplicationInFolder: (applicationPath: string) => Promise<boolean>
  openApplicationAsAdmin: (applicationPath: string) => Promise<boolean>
  listRecentLaunchers: () => Promise<RecentLauncher[]>
  addRecentLauncher: (payload: RecentLauncherPayload) => Promise<RecentLauncher[]>
  deleteRecentLauncher: (id: number) => Promise<RecentLauncher[]>
  listPinnedLaunchers: () => Promise<PinnedLauncher[]>
  togglePinnedLauncher: (payload: PinnedLauncherPayload) => Promise<PinnedLauncher[]>
  deletePinnedLauncher: (itemKey: string) => Promise<PinnedLauncher[]>
  listLogs: () => Promise<OperationLog[]>
  clearLogs: () => Promise<OperationLog[]>
  listSearchHistory: () => Promise<SearchHistoryRecord[]>
  addSearchHistory: (payload: Omit<SearchHistoryRecord, 'id' | 'createdAt'>) => Promise<SearchHistoryRecord[]>
  deleteSearchHistory: (id: number) => Promise<SearchHistoryRecord[]>
  clearSearchHistory: () => Promise<SearchHistoryRecord[]>
  suspendGlobalShortcut: () => Promise<boolean>
  resumeGlobalShortcut: () => Promise<boolean>
  onShortcutRecordingCaptured: (callback: (shortcut: string) => void) => () => void
  onShortcutClipboardCandidate: (callback: (text: string) => void) => () => void
  resizeWindowHeight: (payload: { height: number; minimumHeight?: number; animate?: boolean }) => Promise<number>
  holdWindowVisible: () => Promise<boolean>
  releaseWindowVisible: () => Promise<boolean>
  minimizeWindow: () => Promise<void>
  closeWindow: () => Promise<void>
  onClipboardChanged: (callback: (items: ClipboardRecord[]) => void) => void
}

interface Window {
  atoolbox: AToolBoxApi
}
