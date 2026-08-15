/// <reference types="vite/client" />

type UserProfile = {
  id: number
  username: string
  nickname: string
  email?: string | null
  avatar?: string | null
  /** 稳定的头像来源地址；显示地址可能是本地缓存的 data URL，比对换没换头像要看这个。 */
  avatarSource?: string | null
  status?: number
  /** 服务端角色。个人中心据此决定显示「申请插件开发者」还是「开发者专区」。 */
  role?: UserRole
  /** 实际生效的开发者权限；管理员与创始人天然包含。 */
  isDeveloper?: boolean
  lastLoginTime?: string | null
}

/** 服务端账号角色。 */
type UserRole = 'user' | 'developer' | 'admin' | 'founder'

/** 插件开发者申请的联系方式类型。 */
type DeveloperContactType = 'qq' | 'wechat' | 'phone'

/** 插件开发者申请记录。 */
type DeveloperApplication = {
  id: number
  userId: number
  plan: string
  contactType: DeveloperContactType
  contact: string
  status: 'pending' | 'approved' | 'rejected'
  reviewNote: string | null
  reviewedBy: number | null
  reviewedByName: string | null
  reviewedAt: string | null
  createdAt: string
}

/** 提交申请的表单载荷。 */
type DeveloperApplicationInput = {
  plan: string
  contactType: DeveloperContactType
  contact: string
}

/** 申请查询与提交的统一返回：申请记录 + 服务端最新角色。 */
type DeveloperApplicationState = {
  application: DeveloperApplication | null
  role: UserRole
  isDeveloper: boolean
  currentUser: UserProfile | null
}

/** 本地调试插件状态。 */
type DevPluginStatus = {
  code: string
  name: string
  /** 插件根目录的绝对路径。 */
  directory: string
  /** 包内入口相对路径。 */
  entryFile: string
  version: string
  description: string
  icon?: string
  keywords: string[]
  permissions: string[]
  config: Record<string, string | number | boolean>
  /** 重载序号，每次重新登记递增；拼进入口 URL 用来击穿模块缓存。 */
  revision: number
  addedAt: string
  /** 目录是否还在；被移走或删掉时为 false。 */
  available: boolean
  /** 当前托管端口下的运行时入口地址。 */
  entryUrl: string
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
   * - image：剪贴板 / 粘贴的图片内容（data:image URL）
   */
  matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color' | 'image'
  /** matchType=regex 时的正则（可不含首尾 /）。 */
  regex?: string
  /** 正则标志，默认 i。 */
  regexFlags?: string
}

/** 功能触发指令（对齐 uTools features[].cmds）。 */
type PluginFeatureCmd =
  | string
  | { type: 'regex'; match: string; flags?: string }
  | { type: 'over'; minLength?: number; maxLength?: number }
  | { type: 'img' }

/** 插件功能点（cmds 声明该功能如何被主搜索触发）。 */
type PluginFeatureItem = {
  name: string
  description: string
  /** 功能编码（进入插件时通过 enterAction.code 回传）。 */
  code?: string
  /** 触发指令：字符串关键字 / regex / over / img。 */
  cmds?: PluginFeatureCmd[]
}

/** 插件打开时的进入动作（对齐 uTools onPluginEnter 参数）。 */
type PluginEnterAction = {
  /** 命中的 feature code；主入口为 'main'，剪贴板识别为 'clipboard'。 */
  code: string
  /** 触发方式。 */
  type: 'open' | 'text' | 'regex' | 'over' | 'img'
  /** 携带内容：搜索词 / 命中文本 / 图片 dataUrl。 */
  payload: string
}

/** 插件请求分离为独立窗口时允许传入的受控参数。 */
type PluginWindowOpenPayload = {
  pluginCode: string
  title?: string
  featureCode?: string
  initialText?: string
  initialOutput?: string
  width?: number
  height?: number
}

/** 主进程为独立插件窗口绑定的可信上下文。 */
type PluginWindowContext = {
  pluginCode: string
  pluginName: string
  pluginType: 'builtin' | 'local' | 'remote'
  entry?: string
  version?: string
  config: Record<string, string | number | boolean>
  featureCode: string
  initialText: string
  initialOutput: string
  title: string
  theme: 'light' | 'dark' | 'system'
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
  /** 商店卡片主题色（安装自商店时写入，启动器磁贴同色）。 */
  tone?: string
  /** 剪贴板自动识别规则（安装自商店时写入）。 */
  clipboardRules?: PluginClipboardRule[]
  /** 功能点与触发指令（安装自商店时写入）。 */
  features?: PluginFeatureItem[]
  /** 官方标记；仅 pluginType=builtin 的插件随客户端交付且不可卸载。 */
  official?: boolean
}

/** 版本更新记录条目（商店详情展示）。 */
type StoreChangelogEntry = { version: string; date?: string; notes: string }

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
  /** 官方标记；是否随客户端内置由 builtin 单独决定。 */
  official?: boolean
  /** 平台推荐标记；仅由后台运营配置。 */
  featured?: boolean
  runtime: 'vue' | 'builtin'
  features: PluginFeatureItem[]
  clipboardRules: PluginClipboardRule[]
  packageHint: string
  entryUrl?: string
  keywords?: string[]
  permissions?: string[]
  /** 插件主页 / 仓库地址。 */
  homepage?: string
  /** 截图 URL 列表（详情轮播）。 */
  screenshots?: string[]
  /** 版本更新记录（新→旧）。 */
  changelog?: StoreChangelogEntry[]
  /** 平均评分（0-5）。 */
  rating?: number
  /** 评分人数。 */
  ratingCount?: number
  /** 数值下载量。 */
  downloadCount?: number
  /** 最近更新时间（ISO）。 */
  updatedAt?: string
  /** 首次发布时间（ISO）。 */
  publishedAt?: string
}

type LocalApplication = {
  id: string
  name: string
  path: string
  keywords: string
  icon?: string
  /** 图标缓存键；主进程后台补齐图标时按它把图片对上号。 */
  iconKey?: string
  targetPath?: string
  iconPath?: string
  /** 快捷方式登记的启动参数；同一个 exe 的不同入口只能靠它区分。 */
  shortcutArgs?: string
  launchCommand?: string
  launchArgs?: string[]
}

type ApplicationLaunchPayload = {
  path: string
  launchCommand?: string
  launchArgs?: string[]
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

type LauncherItemType = 'app' | 'plugin' | 'history' | 'web'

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
  applicationLaunchCommand?: string
  applicationLaunchArgs?: string[]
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
  applicationLaunchCommand?: string
  applicationLaunchArgs?: string[]
  createdAt: string
}

type PinnedLauncherPayload = Omit<PinnedLauncher, 'id' | 'userId' | 'createdAt'>

type Settings = {
  shortcut: string
  theme: 'light' | 'dark' | 'system'
  searchHistoryEnabled: boolean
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
  latestVersion: string | null
  updateAvailable: boolean
  notes: string
  sizeBytes: number
  sha256: string
  downloadUrl: string | null
  publishedAt: string | null
  message: string
  checkedAt: string
}

type AppUpdateState = UpdateCheckResult & {
  phase: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
  progress: number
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
  plugins: PluginRecord[]
  logs: OperationLog[]
  searchHistory: SearchHistoryRecord[]
  recentLaunchers: RecentLauncher[]
  pinnedLaunchers: PinnedLauncher[]
  settings: Settings
}

type AToolBoxApi = {
  getData: () => Promise<AppData>
  registerUser: (payload: { username: string; password: string; nickname?: string; email: string; emailCode: string }) => Promise<UserProfile>
  /** 注册前请求邮箱验证码，返回有效期与重发冷却（秒）。 */
  sendRegisterEmailCode: (payload: { email: string }) => Promise<{ ttlSeconds: number; resendSeconds: number; devCodeLogged: boolean }>
  loginUser: (payload: { username: string; password: string }) => Promise<UserProfile>
  logoutUser: () => Promise<boolean>
  /** 服务端拒绝了本地令牌（过期 / 账号被停用）时触发，此时本地登录态已被清空。 */
  onSessionExpired: (callback: () => void) => () => void
  updateUserProfile: (payload: { nickname: string; email?: string; avatar?: string }) => Promise<UserProfile>
  /** 重新拉取当前账号资料；未登录时返回 null。 */
  refreshUserProfile: () => Promise<UserProfile | null>
  updateUserPassword: (payload: { oldPassword: string; newPassword: string }) => Promise<boolean>
  uploadAvatar: (payload: { dataBase64: string; mimeType?: string; fileName?: string }) => Promise<{ url: string; src: string }>
  resolveAvatar: (remoteUrl: string) => Promise<string>
  onAvatarCacheReady: (callback: (payload: { sourceUrl: string; dataUrl: string }) => void) => () => void
  copyClipboard: (text: string) => Promise<boolean>
  /** 读取当前账号的插件开发者申请与最新角色。 */
  getDeveloperApplication: () => Promise<DeveloperApplicationState>
  /** 提交插件开发者申请。 */
  submitDeveloperApplication: (payload: DeveloperApplicationInput) => Promise<DeveloperApplicationState>
  /** 列出本地调试插件，并确保静态托管服务已启动。 */
  listDevPlugins: () => Promise<{ devPlugins: DevPluginStatus[]; plugins: PluginRecord[]; port: number }>
  /** 选择插件根目录并登记为调试插件；取消选择时 canceled 为 true。 */
  addDevPlugin: () => Promise<{ canceled: boolean; devPlugins: DevPluginStatus[]; plugins: PluginRecord[]; record?: DevPluginStatus }>
  /** 移除一个调试插件登记。 */
  removeDevPlugin: (code: string) => Promise<{ devPlugins: DevPluginStatus[]; plugins: PluginRecord[] }>
  /** 重新读取该调试插件目录下的 manifest.json。 */
  reloadDevPlugin: (code: string) => Promise<{ devPlugins: DevPluginStatus[]; plugins: PluginRecord[]; record: DevPluginStatus }>
  /** 在系统文件管理器中打开该调试插件目录。 */
  openDevPluginDirectory: (code: string) => Promise<boolean>
  togglePlugin: (code: string) => Promise<PluginRecord[]>
  importPlugin: () => Promise<PluginRecord[]>
  /** 安装官方远程 Vue 插件（元数据 + entryUrl）。 */
  installRemotePlugin: (payload: {
    code: string
    name: string
    description?: string
    entryUrl: string
    official?: boolean
    version?: string
    author?: string
    icon?: string
    keywords?: string[]
    permissions?: string[]
    config?: Record<string, string | number | boolean>
    tone?: string
    clipboardRules?: PluginClipboardRule[]
    features?: PluginFeatureItem[]
  }) => Promise<PluginRecord[]>
  /** 拉取官方商店目录。 */
  listStorePlugins: (query?: { keyword?: string; category?: string; sort?: string }) => Promise<StoreCatalogItem[]>
  /** 拉取官方商店插件详情。 */
  getStorePlugin: (code: string) => Promise<StoreCatalogItem>
  /** 安装成功后上报商店下载计数（失败静默）。 */
  reportStoreDownload: (code: string) => Promise<boolean>
  deletePlugin: (code: string) => Promise<PluginRecord[]>
  savePluginConfig: (payload: { code: string; config: Record<string, string | number | boolean> }) => Promise<PluginRecord[]>
  hashText: (payload: { algorithm: string; text: string }) => Promise<string>
  /** 为已安装且启用的插件打开受控独立窗口。 */
  openPluginWindow: (payload: PluginWindowOpenPayload) => Promise<boolean>
  /** 获取主进程绑定到当前独立窗口的插件上下文。 */
  getPluginWindowContext: () => Promise<PluginWindowContext | null>
  /** 获取当前独立插件窗口的最大化状态。 */
  getPluginWindowState: () => Promise<{ maximized: boolean } | null>
  /** 最小化当前独立插件窗口。 */
  minimizePluginWindow: () => Promise<boolean>
  /** 切换当前独立插件窗口的最大化与还原状态。 */
  togglePluginWindowMaximize: () => Promise<{ maximized: boolean } | null>
  /** 监听当前独立插件窗口的最大化状态变化。 */
  onPluginWindowMaximizedChanged: (callback: (maximized: boolean) => void) => () => void
  /** 关闭当前独立插件窗口；主窗体调用时不执行关闭。 */
  closePluginWindow: () => Promise<boolean>
  /** 全屏取色（Electron 内替代原生 EyeDropper；null 表示取消）。 */
  pickScreenColor: () => Promise<{ sRGBHex: string } | null>
  /** 读取取色覆盖窗当前光标附近的小块像素（仅覆盖窗使用）。 */
  sampleScreenPick: (payload: { x: number; y: number }) => Promise<{ width: number; height: number; rgba: Uint8Array; hex: string } | null>
  /** 接收取色截图就绪、清理状态与首帧光标位置（仅覆盖窗使用）。 */
  onScreenPickState: (callback: (state: { ready: boolean; x?: number; y?: number }) => void) => () => void
  /** 取色覆盖窗回传取色结果（仅覆盖窗使用）。 */
  completeScreenPick: (hex: string | null) => void
  /** 发送系统通知。 */
  showNotification: (payload: { title: string; body?: string }) => Promise<boolean>
  /** 悬浮图片：创建置顶图片窗口。 */
  showFloatImage: (dataUrl: string) => Promise<boolean>
  /** 悬浮图片窗口读取自身图片内容（仅悬浮窗使用）。 */
  getFloatImageData: () => Promise<string>
  /** 悬浮图片窗口请求等比缩放（仅悬浮窗使用）。 */
  resizeFloatImage: (size: { width: number; height: number }) => void
  /** 悬浮图片窗口开始拖拽移动 / 缩放（仅悬浮窗使用）。 */
  beginFloatImageDrag: (mode: string) => void
  /** 悬浮图片窗口拖拽中跟随光标更新（仅悬浮窗使用）。 */
  updateFloatImageDrag: () => void
  /** 悬浮图片窗口结束拖拽（仅悬浮窗使用）。 */
  endFloatImageDrag: () => void
  /** 悬浮图片窗口弹出右键菜单（仅悬浮窗使用）。 */
  showFloatImageMenu: () => void
  /** 悬浮图片窗口请求关闭自身（仅悬浮窗使用）。 */
  closeFloatImage: () => void
  /** 快捷键唤出时剪贴板图片候选。 */
  onShortcutClipboardImageCandidate: (callback: (dataUrl: string) => void) => () => void
  saveSettings: (settings: Settings) => Promise<Settings>
  /** 仅预览窗口透明度（不写入设置）。 */
  previewWindowOpacity: (opacity: number) => Promise<boolean>
  getAutoLaunchStatus: () => Promise<{ configured: boolean; openAtLogin: boolean; executableWillLaunchAtLogin: boolean; wasOpenedAtLogin: boolean; isPackaged: boolean }>
  getSystemTheme: () => Promise<'light' | 'dark'>
  onThemeSettingChanged: (callback: (theme: 'light' | 'dark' | 'system') => void) => () => void
  onSystemThemeChanged: (callback: (theme: 'light' | 'dark') => void) => () => void
  onWindowHidden: (callback: () => void) => () => void
  onWindowShown: (callback: () => void) => () => void
  onApplicationsChanged: (callback: (applications: unknown) => void) => () => void
  onApplicationIconsUpdated: (callback: (icons: Record<string, string>) => void) => () => void
  onWindowSessionReset: (callback: () => void) => () => void
  notifyWindowSessionResetDone: () => void
  onWindowFocusSearch: (callback: () => void) => () => void
  getUpdateState: () => Promise<AppUpdateState>
  checkUpdate: () => Promise<UpdateCheckResult>
  downloadUpdate: () => Promise<boolean>
  onUpdateStateChanged: (callback: (state: AppUpdateState) => void) => () => void
  exportData: () => Promise<boolean>
  importData: () => Promise<AppData>
  testWebDavConnection: (settings: WebDavConnectionSettings) => Promise<{ connected: true; remotePath: string }>
  backupToWebDav: (settings: WebDavConnectionSettings) => Promise<WebDavBackupResult>
  listWebDavBackups: (settings: WebDavConnectionSettings) => Promise<WebDavBackupFile[]>
  restoreWebDavBackup: (payload: { settings: WebDavConnectionSettings; remoteFilePath: string }) => Promise<AppData>
  testSyncConnection: () => Promise<SyncHealth>
  loginServer: (payload: { username: string; password: string }) => Promise<Settings>
  pullServerData: () => Promise<AppData>
  listApplications: (forceRescan?: boolean) => Promise<LocalApplication[]>
  openApplication: (payload: string | ApplicationLaunchPayload) => Promise<boolean>
  showApplicationInFolder: (applicationPath: string) => Promise<boolean>
  openApplicationAsAdmin: (payload: string | ApplicationLaunchPayload) => Promise<boolean>
  openExternalUrl: (url: string) => Promise<boolean>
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
  resizeWindowHeight: (payload: { height: number; minimumHeight?: number; animate?: boolean; durationMs?: number }) => Promise<number>
  holdWindowVisible: () => Promise<boolean>
  releaseWindowVisible: () => Promise<boolean>
  minimizeWindow: () => Promise<void>
  closeWindow: () => Promise<void>
}

interface Window {
  atoolbox: AToolBoxApi
}
