<script setup lang='ts'>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { CodeXml, MoreVertical, Search, Settings as SettingsIcon, Store, UserRound, X } from 'lucide-vue-next'
import StatusToast from './components/common/StatusToast.vue'
import AvatarCircleButton from './components/common/AvatarCircleButton.vue'
import AvatarCropDialog from './components/common/AvatarCropDialog.vue'
import ContextMenuPanel from './components/common/ContextMenuPanel.vue'
import LauncherHomeBoard from './components/launcher/LauncherHomeBoard.vue'
import SearchResultsGrid from './components/launcher/SearchResultsGrid.vue'
import AccountAuthPanel from './components/account/AccountAuthPanel.vue'
import AccountProfilePanel from './components/account/AccountProfilePanel.vue'
import PreferencesPanel from './components/settings/PreferencesPanel.vue'
import PluginStorePage from './components/plugins/PluginStorePage.vue'
import RemotePluginHost from './components/plugins/RemotePluginHost.vue'
import { createAuthForm, createProfileForm, useAvatarUpload } from './composables/useAvatarUpload'
import { useStatusToast } from './composables/useStatusToast'
import type {
  ContextMenuState,
  EncodingOperation,
  EncodingOperationDefinition,
  LauncherContextItem,
  LauncherTile,
  PersonalCenterView,
  SearchRankSource,
  SearchResult,
  ViewKey,
  ViewTarget
} from './types/ui'
import {
  buildApplicationContextBase,
  dedupeSearchResults,
  filterByKeyword,
  getApplicationItemKey,
  getEncodingOperationDefinition,
  getLauncherIcon,
  getLauncherTone,
  getNumericIdFromItemKey,
  isEncodingLauncherItem,
  isEncodingOperation,
  matchKeyword,
  normalizeResultTitle
} from './utils/launcher'

const { statusMessage, setStatus } = useStatusToast()
// 全局状态提示。
const keyword = ref('')
// 全局搜索关键词。
const currentUser = ref<UserProfile | null>(null)
// 当前登录用户。
const activeView = ref<ViewKey>('search')
// 当前工作区视图。
const selectedLauncherIndex = ref(-1)
// 键盘预选中的启动项索引（主页或搜索结果）。
const personalCenterOpen = ref(false)
// 个人中心全屏页面是否打开。
const personalCenterView = ref<PersonalCenterView>('account')
// 个人中心当前页面。
const pluginStoreOpen = ref(false)
// 插件商店独立全屏页面是否打开。
const authMode = ref<'login' | 'register'>('login')
// 当前认证模式。
const authError = ref('')
// 认证错误信息。
const authForm = createAuthForm()
// 登录注册表单。
const profileForm = createProfileForm()
// 用户资料表单。
const {
  avatarFileInput,
  isAvatarUploading,
  avatarCropOpen,
  avatarCropImageUrl,
  avatarCropZoom,
  avatarCropImageStyle,
  openAvatarPicker,
  closeAvatarCrop,
  handleAvatarFileChange,
  startAvatarCropDrag,
  moveAvatarCropDrag,
  endAvatarCropDrag,
  handleAvatarCropZoomChange,
  confirmAvatarCropUpload
} = useAvatarUpload({
  authForm,
  profileForm,
  currentUser,
  setStatus
})
// 头像上传与裁剪。
const quickLinks = ref<QuickLink[]>([])
// 快捷网页列表。
const clipboardItems = ref<ClipboardRecord[]>([])
// 剪贴板历史。
const commands = ref<CommandRecord[]>([])
// 自定义命令列表。
const plugins = ref<PluginRecord[]>([])
// 插件列表。
const logs = ref<OperationLog[]>([])
// 操作日志列表。
const searchHistory = ref<SearchHistoryRecord[]>([])
// 搜索历史列表。
const applications = ref<LocalApplication[]>([])
// 本地应用列表。
const recentLaunchers = ref<RecentLauncher[]>([])
// 本程序最近启动的应用和插件。
const recentGridElement = ref<HTMLElement | null>(null)
// 最近使用图标网格元素。
	const isRecentExpanded = ref(false)
	// 最近使用列表展开状态。
	const hasRecentOverflow = ref(false)
	// 最近使用列表是否超过一行。
	const pinnedGridElement = ref<HTMLElement | null>(null)
	// 已固定图标网格元素。
	const isPinnedExpanded = ref(false)
	// 已固定列表展开状态。
	const hasPinnedOverflow = ref(false)
	// 已固定列表是否超过一行。
	const pinnedLaunchers = ref<PinnedLauncher[]>([])
	// 当前账号固定启动项。
const selectedPluginCode = ref('encoding_assistant')
// 当前选中插件编码。
const encodingOperation = ref<EncodingOperation>('base64_decode')
// 当前编码助手操作。
const pluginInput = ref('')
// 插件输入文本。
const pluginOutput = ref('')
// 插件输出文本。
const pluginConfigText = ref('{}')
// 插件配置编辑文本。
const remotePluginSeedText = ref('')
// 打开远程插件时带入的剪贴板/搜索文本（粘贴自动格式化由插件自行处理）。
const updateMessage = ref('')
// 更新检查结果。
const webDavMessage = ref('')
// WebDAV 连接与备份状态。
const isWebDavBusy = ref(false)
// WebDAV 操作是否正在执行。
const webDavBackups = ref<WebDavBackupFile[]>([])
// WebDAV 远程 ZIP 备份列表。
const selectedWebDavBackupPath = ref('')
// 当前选择的 WebDAV 备份文件路径。
const isRecordingShortcut = ref(false)
// 快捷键录制状态。
const settings = reactive<Settings>({ shortcut: 'CommandOrControl+Space', theme: 'system', clipboardEnabled: true, clipboardAutoCleanup: true, clipboardRetentionHours: 168, clipboardFilterSensitive: true, searchHistoryEnabled: true, maxClipboard: 100, maxSearchHistory: 100, opacity: 96, sessionResetSeconds: 30, autoLaunch: false, autoUpdate: false, apiBaseUrl: 'http://localhost:3000', syncEnabled: false, serverToken: '', webdavUrl: '', webdavUsername: '', webdavPassword: '', webdavRemotePath: '/AToolBox/backups' })
// 应用设置。
const linkForm = reactive<Partial<QuickLink>>({ title: '', url: '', keywords: '', category: 'Default', favorite: false })
// 快捷网页编辑表单。
const commandForm = reactive<Partial<CommandRecord>>({ name: '', key: '', type: 'open_url', value: '' })
// 自定义命令编辑表单。
const contextMenu = reactive<ContextMenuState>({ visible: false, x: 0, y: 0, item: null })
// 启动项右键菜单状态。
const systemTheme = ref<'light' | 'dark'>(getSystemTheme())
// 当前系统主题。
let themeMediaQuery: MediaQueryList | null = null
// 系统主题媒体查询监听器。
let removeShortcutRecordingCapturedListener: (() => void) | null = null
// 快捷键录制捕获事件清理方法。
let removeShortcutClipboardCandidateListener: (() => void) | null = null
// 快捷键唤出剪贴板候选事件清理方法。
let removeSystemThemeChangedListener: (() => void) | null = null
// 主进程系统主题变化事件清理方法。
let removeWindowHiddenListener: (() => void) | null = null
// 主窗口隐藏事件清理方法。
let removeWindowShownListener: (() => void) | null = null
// 主窗口显示事件清理方法。
let removeWindowFocusSearchListener: (() => void) | null = null
// 主窗口请求聚焦搜索框事件清理方法。
let adaptiveHeightTimer: number | null = null
// 主窗口高度更新防抖定时器。
let adaptiveHeightInitialized = false
// 主窗口是否已完成首次无动画高度同步。
let workspaceMutationObserver: MutationObserver | null = null
// 工作区内容变化监听器。
let windowHiddenAt = 0
// 主窗口最近一次隐藏的时间戳。
let windowSessionResetTimer: number | null = null
// 隐藏后延迟重置界面状态的定时器。
const adaptiveWindowMinimumHeight = 220
// 普通工作区最小窗口高度。
const settingsWindowMinimumHeight = 580
// 设置模态窗口打开时的最小窗口高度。
const pluginWindowHeight = 640
// 插件工作区固定窗口高度。
const defaultSessionResetSeconds = 30
// 窗口隐藏后重置为初始状态的默认秒数。
const encodingOperations: EncodingOperationDefinition[] = [
  { code: 'date', label: 'Date time(日期时间转换)', keywords: ['date', 'time', 'timestamp', '时间戳', '日期', '编码助手'], inputPlaceholder: '输入日期、秒时间戳或毫秒时间戳', outputPlaceholder: '转换结果' },
  { code: 'uuid', label: 'UUID generate(UUID生成)', keywords: ['uuid', 'random', '唯一值', '生成', '编码助手'], inputPlaceholder: '无需输入，直接生成 UUID', outputPlaceholder: 'UUID 结果' },
  { code: 'guid', label: 'GUID generate(GUID生成)', keywords: ['guid', 'random', '唯一值', '生成', '编码助手'], inputPlaceholder: '无需输入，直接生成 GUID', outputPlaceholder: 'GUID 结果' },
  { code: 'md5', label: 'MD5 encrypt(MD5加密)', keywords: ['md5', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 MD5 的字符串', outputPlaceholder: 'MD5 结果' },
  { code: 'sha1', label: 'SHA1 encrypt(SHA1加密)', keywords: ['sha1', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA1 的字符串', outputPlaceholder: 'SHA1 结果' },
  { code: 'sha224', label: 'SHA224 encrypt(SHA224加密)', keywords: ['sha224', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA224 的字符串', outputPlaceholder: 'SHA224 结果' },
  { code: 'sha256', label: 'SHA256 encrypt(SHA256加密)', keywords: ['sha256', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA256 的字符串', outputPlaceholder: 'SHA256 结果' },
  { code: 'sha384', label: 'SHA384 encrypt(SHA384加密)', keywords: ['sha384', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA384 的字符串', outputPlaceholder: 'SHA384 结果' },
  { code: 'sha512', label: 'SHA512 encrypt(SHA512加密)', keywords: ['sha512', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA512 的字符串', outputPlaceholder: 'SHA512 结果' },
  { code: 'base64_encode', label: 'Base64 encode(编码)', keywords: ['base64', 'encode', '编码', '编码助手'], inputPlaceholder: '输入需要进行 Base64 编码的字符串', outputPlaceholder: 'Base64 编码结果' },
  { code: 'base64_decode', label: 'Base64 decode(解码)', keywords: ['base64', 'decode', '解码', '编码助手'], inputPlaceholder: '输入需要进行 Base64 解码的字符串', outputPlaceholder: 'Base64 解码结果' },
  { code: 'url_encode', label: 'URL encode(编码)', keywords: ['url', 'encode', 'uri', '网址编码', '编码助手'], inputPlaceholder: '输入需要进行 URL 编码的字符串', outputPlaceholder: 'URL 编码结果' },
  { code: 'url_decode', label: 'URL decode(解码)', keywords: ['url', 'decode', 'uri', '网址解码', '编码助手'], inputPlaceholder: '输入需要进行 URL 解码的字符串', outputPlaceholder: 'URL 解码结果' },
  { code: 'unicode_encode', label: 'Unicode encode(编码)', keywords: ['unicode', 'encode', '万国码', '编码助手'], inputPlaceholder: '输入需要转换为 Unicode 的字符串', outputPlaceholder: 'Unicode 编码结果' },
  { code: 'unicode_decode', label: 'Unicode decode(解码)', keywords: ['unicode', 'decode', '万国码', '编码助手'], inputPlaceholder: '输入需要还原的 Unicode 转义字符串', outputPlaceholder: 'Unicode 解码结果' },
  { code: 'number_convert', label: 'Number convert(进制转换)', keywords: ['number', 'binary', 'hex', '进制', '二进制', '十六进制', '编码助手'], inputPlaceholder: '输入整数或带 0x、0o、0b 前缀的数字', outputPlaceholder: '进制转换结果' },
  { code: 'html_encode', label: 'HTML entity encode(实体编码)', keywords: ['html', 'entity', 'encode', '实体编码', '编码助手'], inputPlaceholder: '输入需要转换为 HTML 实体的字符串', outputPlaceholder: 'HTML 实体编码结果' },
  { code: 'html_decode', label: 'HTML entity decode(实体解码)', keywords: ['html', 'entity', 'decode', '实体解码', '编码助手'], inputPlaceholder: '输入需要还原的 HTML 实体字符串', outputPlaceholder: 'HTML 实体解码结果' }
]
// 可独立搜索和运行的编码助手功能。


const enabledPlugins = computed(() => plugins.value.filter((plugin) => plugin.enabled))
// 已启用插件。
const selectedPlugin = computed(() => plugins.value.find((plugin) => plugin.code === selectedPluginCode.value) || plugins.value[0])
// 当前插件。
const selectedEncodingOperation = computed(() => encodingOperations.find((operation) => operation.code === encodingOperation.value) || encodingOperations[0])
// 当前打开的编码助手独立功能。
const filteredLinks = computed(() => filterByKeyword(quickLinks.value, [keyword.value], (item) => [item.title, item.url, item.keywords, item.category]))
// 过滤后的快捷网页。
const filteredClipboard = computed(() => filterByKeyword(clipboardItems.value, [keyword.value], (item) => [item.content, item.sourceApp]))
// 过滤后的剪贴板记录。
const filteredCommands = computed(() => filterByKeyword(commands.value, [keyword.value], (item) => [item.name, item.key, item.value, item.type]))
// 过滤后的命令。
const filteredApplications = computed(() => filterByKeyword(applications.value, [keyword.value], (item) => [item.name, item.path, item.keywords]))
// 过滤后的本机应用。
const filteredLogs = computed(() => filterByKeyword(logs.value, [keyword.value], (item) => [item.type, item.target, item.detail]))
// 过滤后的日志。
const searchResults = computed<SearchResult[]>(() => buildSearchResults(keyword.value))
// 全局搜索结果。
const themeClass = computed(() => settings.theme === 'system' ? systemTheme.value : settings.theme)
// 实际渲染主题。
const recentLauncherTiles = computed<LauncherTile[]>(() => buildRecentLauncherTiles())
// 最近使用启动项。
const pinnedLauncherTiles = computed<LauncherTile[]>(() => buildPinnedLauncherTiles())
// 固定启动项。
const showPinnedSection = computed(() => Boolean(currentUser.value && pinnedLauncherTiles.value.length > 0))
// 是否显示固定启动项。
const contextMenuStyle = computed(() => ({ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }))
// 右键菜单定位样式。
const hasSearchKeyword = computed(() => keyword.value.trim().length > 0)
// 是否正在搜索。

/**
 * 获取当前系统主题。
 */
function getSystemTheme(): 'light' | 'dark' {
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

/**
 * 同步系统主题变化。
 */
function syncSystemTheme(): void {
  systemTheme.value = getSystemTheme()
}

/**
 * 构建应用启动上下文。
 */
function buildApplicationContextItem(item: LocalApplication): LauncherContextItem {
  return {
    ...buildApplicationContextBase(item),
    action: () => openApplication(item.path)
  }
}

/**
 * 编码助手功能定义查询包装。
 */
function getEncodingDefinition(operation: EncodingOperation): EncodingOperationDefinition {
  return getEncodingOperationDefinition(operation, encodingOperations)
}

/**
 * 判断编码操作编码是否有效。
 */
function isValidEncodingOperation(value: string): value is EncodingOperation {
  return isEncodingOperation(value, encodingOperations)
}


/**
 * 运行固定启动项。
 */
async function runPinnedLauncher(item: PinnedLauncher): Promise<void> {
  if (item.itemType === 'app' && item.applicationPath) {
    await openApplication(item.applicationPath)
    return
  }
  if (item.itemType === 'plugin') {
    if (isEncodingLauncherItem(item.itemKey)) {
      const operation = item.itemKey.replace('encoding:', '')
      // 固定项对应的编码助手功能编码。
      if (isValidEncodingOperation(operation)) await openEncodingAssistant(operation, '')
      return
    }
    await openPlugin(item.itemKey.replace('plugin:', ''))
    return
  }
  if (item.itemType === 'link') {
    await openQuickLink(getNumericIdFromItemKey(item.itemKey, 'link'))
    return
  }
  if (item.itemType === 'command') {
    await runCommand(getNumericIdFromItemKey(item.itemKey, 'command'))
    return
  }
  keyword.value = item.keyword || item.title
}

/**
 * 再次运行最近启动项。
 */
async function runRecentLauncher(item: RecentLauncher): Promise<void> {
  if (item.itemType === 'app' && item.applicationPath) {
    await openApplication(item.applicationPath)
    return
  }
  if (item.itemType === 'plugin' && item.pluginCode) {
    if (item.pluginCode.startsWith('encoding_assistant:')) {
      const operation = item.pluginCode.replace('encoding_assistant:', '')
      // 最近使用项对应的编码助手功能编码。
      if (isValidEncodingOperation(operation)) await openEncodingAssistant(operation, '')
      return
    }
    const baseCode = item.pluginCode.split('#')[0]
    // 去掉 seed 后缀后的插件编码。
    if (!plugins.value.some((plugin) => plugin.code === baseCode)) {
      setStatus('该插件已卸载')
      return
    }
    await openPlugin(baseCode)
  }
}

/**
 * 构建最近使用启动项。
 */
function buildRecentLauncherTiles(): LauncherTile[] {
  return recentLaunchers.value.map((item, index) => ({ id: 'recent-tile-' + item.id, itemKey: item.itemKey, itemType: item.itemType, title: item.title, detail: item.description, description: item.description, icon: getLauncherIcon(item.title), iconUrl: item.icon, tone: getLauncherTone(index), applicationPath: item.applicationPath, targetPath: item.targetPath, action: () => runRecentLauncher(item) }))
}

/**
 * 构建固定启动项。
 */
function buildPinnedLauncherTiles(): LauncherTile[] {
  return pinnedLaunchers.value.slice(0, 18).map((item, index) => ({ id: 'pin-tile-' + item.id, itemKey: item.itemKey, itemType: item.itemType, title: item.title, detail: item.description, description: item.description, icon: getLauncherIcon(item.title), iconUrl: item.icon, tone: getLauncherTone(index), keyword: item.keyword, applicationPath: item.applicationPath, targetPath: item.targetPath, action: () => runPinnedLauncher(item) }))
}

/**
 * 运行启动器图标动作。
 */
async function runLauncherTile(tile: LauncherTile): Promise<void> {
  await tile.action()
}

/**
 * 读取网格收起/展开高度。
 */
function measureLauncherGridHeights(gridElement: HTMLElement): { collapsed: number; expanded: number } {
  const firstTile = gridElement.querySelector<HTMLElement>('.launcher-tile')
  // 第一项图标。
  const styles = window.getComputedStyle(gridElement)
  // 网格样式。
  const collapsedFallback = Number.parseFloat(styles.maxHeight) || 96
  // 收起高度回退值。
  if (!firstTile) return { collapsed: collapsedFallback, expanded: collapsedFallback }
  const collapsed = Math.ceil(firstTile.getBoundingClientRect().height)
  // 单行高度。
  const previousMaxHeight = gridElement.style.maxHeight
  // 临时放开高度以测量完整内容。
  const previousOverflow = gridElement.style.overflow
  gridElement.style.maxHeight = 'none'
  gridElement.style.overflow = 'hidden'
  const expanded = Math.ceil(gridElement.scrollHeight)
  // 完整内容高度。
  gridElement.style.maxHeight = previousMaxHeight
  gridElement.style.overflow = previousOverflow
  return { collapsed: Math.max(1, collapsed), expanded: Math.max(collapsed, expanded) }
}

/**
 * 同步网格当前 max-height，并判断是否溢出。
 */
function syncLauncherGridHeight(gridElement: HTMLElement | null, expanded: boolean): boolean {
  if (!gridElement) return false
  const heights = measureLauncherGridHeights(gridElement)
  // 收起/展开高度。
  const hasOverflow = heights.expanded > heights.collapsed + 1
  // 是否超过一行。
  gridElement.style.maxHeight = `${expanded && hasOverflow ? heights.expanded : heights.collapsed}px`
  return hasOverflow
}

/**
 * 根据实际网格高度更新最近列表溢出状态。
 */
function updateRecentOverflow(): void {
  const hasOverflow = syncLauncherGridHeight(recentGridElement.value, isRecentExpanded.value)
  // 最近使用是否超过一行。
  hasRecentOverflow.value = hasOverflow
  if (!hasOverflow) isRecentExpanded.value = false
}

/**
 * 切换最近列表展开状态。
 */
function toggleRecentExpanded(): void {
  if (!hasRecentOverflow.value) return
  isRecentExpanded.value = !isRecentExpanded.value
  syncLauncherGridHeight(recentGridElement.value, isRecentExpanded.value)
  scheduleAdaptiveWindowHeight()
}

/**
 * 根据实际网格高度更新已固定列表溢出状态。
 */
function updatePinnedOverflow(): void {
  const hasOverflow = syncLauncherGridHeight(pinnedGridElement.value, isPinnedExpanded.value)
  // 已固定是否超过一行。
  hasPinnedOverflow.value = hasOverflow
  if (!hasOverflow) isPinnedExpanded.value = false
}

/**
 * 切换已固定列表展开状态（仍在主页，不跳转插件页）。
 */
function togglePinnedExpanded(): void {
  if (!hasPinnedOverflow.value) return
  isPinnedExpanded.value = !isPinnedExpanded.value
  syncLauncherGridHeight(pinnedGridElement.value, isPinnedExpanded.value)
  scheduleAdaptiveWindowHeight()
}
/**
 * 隐藏启动项右键菜单。
 */
function hideContextMenu(): void {
  contextMenu.visible = false
  contextMenu.item = null
}

/**
 * 显示启动项右键菜单。
 */
function showLauncherContextMenu(event: MouseEvent, item: LauncherContextItem): void {
  if (!currentUser.value) {
    setStatus('登录后可固定和管理启动项')
    return
  }
  const menuWidth = 224
  // 右键菜单预估宽度。
  const menuHeight = 164
  // 右键菜单预估高度。
  contextMenu.x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8))
  contextMenu.y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))
  contextMenu.item = item
  contextMenu.visible = true
}

/**
 * 判断启动项是否已固定。
 */
function isLauncherPinned(item: LauncherContextItem | null): boolean {
  if (!item) return false
  return pinnedLaunchers.value.some((pinnedItem) => pinnedItem.itemKey === item.itemKey)
}

/**
 * 获取右键目标对应的最近启动记录。
 */
function getContextRecentLauncher(): RecentLauncher | undefined {
  const itemKey = contextMenu.item?.itemKey
  // 当前右键启动项键。
  if (!itemKey) return undefined
  return recentLaunchers.value.find((item) => item.itemKey === itemKey)
}

/**
 * 判断右键目标是否可删除最近使用记录。
 */
function canDeleteContextRecent(): boolean {
  return Boolean(getContextRecentLauncher())
}

/**
 * 判断右键目标是否为本机应用。
 */
function isContextApplication(): boolean {
  return Boolean(contextMenu.item?.itemType === 'app' && contextMenu.item.applicationPath)
}

/**
 * 生成固定启动项载荷。
 */
function toPinnedLauncherPayload(item: LauncherContextItem): PinnedLauncherPayload {
  return { itemKey: item.itemKey, itemType: item.itemType, title: item.title, description: item.description, icon: item.iconUrl, keyword: item.keyword, applicationPath: item.applicationPath, targetPath: item.targetPath }
}

/**
 * 暂停当前全局快捷键并开始录制。
 */
async function startShortcutRecording(): Promise<void> {
  if (isRecordingShortcut.value) return
  isRecordingShortcut.value = true
  try {
    const suspended = await window.atoolbox.suspendGlobalShortcut()
    // 全局快捷键是否已暂停。
    if (!suspended) throw new Error('Ctrl+Space 已被系统或其他应用占用')
    setStatus('请按下快捷键组合，Esc 取消')
  } catch (error) {
    isRecordingShortcut.value = false
    await window.atoolbox.resumeGlobalShortcut()
    setStatus(error instanceof Error ? error.message : '快捷键录制启动失败')
  }
}

/**
 * 停止录制并恢复当前全局快捷键。
 */
async function stopShortcutRecording(): Promise<void> {
  const wasRecording = isRecordingShortcut.value
  // 停止前是否处于录制状态。
  isRecordingShortcut.value = false
  if (wasRecording) await window.atoolbox.resumeGlobalShortcut()
}

/**
 * 判断按键是否只是修饰键。
 */
function isModifierOnlyKey(key: string): boolean {
  return ['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(key)
}

/**
 * 转换按键为 Electron 快捷键主键。
 */
function normalizeShortcutKey(event: KeyboardEvent): string {
  const keyMap: Record<string, string> = { ' ': 'Space', Spacebar: 'Space', Escape: 'Esc', Esc: 'Esc', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Delete: 'Delete', Backspace: 'Backspace', Enter: 'Enter', Tab: 'Tab', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', '+': 'Plus' }
  // 浏览器按键到 Electron Accelerator 主键的映射。
  if (keyMap[event.key]) return keyMap[event.key]
  const functionKeyPattern = /^F([1-9]|1\d|2[0-4])$/
  // 功能键匹配规则。
  if (functionKeyPattern.test(event.key)) return event.key
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase()
  if (/^\d$/.test(event.key)) return event.key
  return event.code.replace(/^Key/, '').replace(/^Digit/, '')
}

/**
 * 将 Electron 快捷键格式转换为当前界面的显示文本。
 */
function formatShortcutLabel(shortcut: string): string {
  return shortcut.replace('CommandOrControl', 'Ctrl')
}

/**
 * 从键盘事件生成 Electron 快捷键。
 */
function buildShortcutFromEvent(event: KeyboardEvent): string {
  const modifiers: string[] = []
  // 快捷键修饰键列表。
  if (event.ctrlKey || event.metaKey) modifiers.push('CommandOrControl')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  const mainKey = normalizeShortcutKey(event)
  // 快捷键主键。
  return [...modifiers, mainKey].join('+')
}

/**
 * 处理录制中的快捷键按键。
 */
async function recordShortcutFromEvent(event: KeyboardEvent): Promise<void> {
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Escape') {
    await stopShortcutRecording()
    setStatus('已取消快捷键录制')
    return
  }
  if (isModifierOnlyKey(event.key)) return
  const shortcut = buildShortcutFromEvent(event)
  // 录制得到的快捷键。
  const hasModifier = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
  // 是否包含修饰键。
  const isFunctionKey = /^F([1-9]|1\d|2[0-4])$/.test(normalizeShortcutKey(event))
  // 是否为功能键。
  if (!hasModifier && !isFunctionKey) {
    setStatus('请使用 Ctrl、Alt、Shift 或功能键组合')
    return
  }
  await saveRecordedShortcut(shortcut)
}

/**
 * 保存录制得到的快捷键并恢复全局监听。
 */
async function saveRecordedShortcut(shortcut: string): Promise<void> {
  const previousShortcut = settings.shortcut
  // 保存前的快捷键，用于注册失败时恢复。
  settings.shortcut = shortcut
  isRecordingShortcut.value = false
  try {
    await saveSettings()
    setStatus('快捷键已生效：' + formatShortcutLabel(shortcut))
  } catch (error) {
    settings.shortcut = previousShortcut
    await window.atoolbox.resumeGlobalShortcut()
    setStatus(error instanceof Error ? error.message : '快捷键保存失败')
  }
}

/**
 * 处理主进程捕获到的 Ctrl+Space。
 */
function handleShortcutRecordingCaptured(shortcut: string): void {
  if (!isRecordingShortcut.value) return
  void saveRecordedShortcut(shortcut)
}

/**
 * 离开设置页时结束快捷键录制。
 */
function handleShortcutRecordingViewChange(view: ViewTarget): void {
  if (view !== 'settings' && isRecordingShortcut.value) void stopShortcutRecording()
}

/**
 * 切换右键目标固定状态。
 */
async function toggleContextPinned(): Promise<void> {
  const item = contextMenu.item
  // 当前右键启动项。
  if (!item) return
  const wasPinned = isLauncherPinned(item)
  // 切换前是否已固定。
  pinnedLaunchers.value = await window.atoolbox.togglePinnedLauncher(toPinnedLauncherPayload(item))
  setStatus(wasPinned ? '已取消固定' : '已固定到搜索框')
  hideContextMenu()
}

/**
 * 删除右键目标对应的最近使用记录。
 */
async function deleteContextRecent(): Promise<void> {
  const recentItem = getContextRecentLauncher()
  // 待删除的最近启动记录。
  if (!recentItem) return
  recentLaunchers.value = await window.atoolbox.deleteRecentLauncher(recentItem.id)
  setStatus('使用记录已删除')
  hideContextMenu()
}

/**
 * 打开右键目标文件位置。
 */
async function showContextApplicationInFolder(): Promise<void> {
  const applicationPath = contextMenu.item?.applicationPath
  // 本机应用路径。
  if (!applicationPath) return
  await window.atoolbox.showApplicationInFolder(applicationPath)
  hideContextMenu()
}

/**
 * 以管理员身份打开右键目标。
 */
async function openContextApplicationAsAdmin(): Promise<void> {
  const applicationPath = contextMenu.item?.applicationPath
  // 本机应用路径。
  if (!applicationPath) return
  await window.atoolbox.openApplicationAsAdmin(applicationPath)
  resetSearchAfterApplicationLaunch()
  await recordApplicationLaunch(applicationPath)
  setStatus('已请求管理员身份打开')
  hideContextMenu()
}

type LauncherNavItem = {
  id: string
  activate: () => Promise<void> | void
}
// 键盘可导航的启动项。

/**
 * 当前是否处于可键盘导航的主搜索页。
 */
function canNavigateLaunchers(): boolean {
  return !personalCenterOpen.value && !pluginStoreOpen.value && isSearchView()
}

/**
 * 获取当前页面可导航启动项（主页最近/固定，或搜索结果）。
 */
function getNavigableLauncherItems(): LauncherNavItem[] {
  if (!canNavigateLaunchers()) return []
  if (hasSearchKeyword.value) {
    return searchResults.value.map((result) => ({
      id: result.id,
      activate: () => runSearchResult(result)
    }))
  }
  return [
    ...recentLauncherTiles.value.map((tile) => ({
      id: tile.id,
      activate: () => runLauncherTile(tile)
    })),
    ...pinnedLauncherTiles.value.map((tile) => ({
      id: tile.id,
      activate: () => runLauncherTile(tile)
    }))
  ]
}

/**
 * 获取当前导航列表对应的 DOM 卡片节点。
 */
function getNavigableLauncherTileElements(): HTMLElement[] {
  if (hasSearchKeyword.value) {
    return Array.from(document.querySelectorAll<HTMLElement>('.search-results-panel .icon-result-tile'))
  }
  return Array.from(document.querySelectorAll<HTMLElement>('.launcher-board .launcher-tile'))
}

/**
 * 计算指定网格内的列数。
 */
function getGridColumnCount(tiles: HTMLElement[]): number {
  if (tiles.length < 2) return 1
  const firstTop = tiles[0].getBoundingClientRect().top
  // 第一行卡片顶部坐标。
  let columns = 0
  for (const tile of tiles) {
    if (Math.abs(tile.getBoundingClientRect().top - firstTop) > 2) break
    columns += 1
  }
  return Math.max(1, columns)
}

/**
 * 获取当前预选项所在网格的列数；无法识别时回退到整表列数。
 */
function getActiveLauncherColumnCount(index: number): number {
  const tiles = getNavigableLauncherTileElements()
  // 当前全部可导航卡片。
  if (tiles.length === 0) return 1
  const currentTile = tiles[Math.max(0, Math.min(index, tiles.length - 1))]
  // 当前预选卡片。
  const grid = currentTile?.closest('.tile-grid, .icon-result-grid, .search-results-panel')
  // 当前卡片所属网格。
  if (grid) {
    const gridTiles = Array.from(grid.querySelectorAll<HTMLElement>('.launcher-tile, .icon-result-tile'))
    // 当前网格内的卡片。
    if (gridTiles.length > 0) return getGridColumnCount(gridTiles)
  }
  return getGridColumnCount(tiles)
}

/**
 * 在网格中按方向键环绕移动选中索引。
 */
function moveIndexInGrid(index: number, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', count: number, columns: number): number {
  if (count <= 0) return -1
  const safeIndex = index >= 0 && index < count ? index : 0
  // 合法的当前索引。
  const row = Math.floor(safeIndex / columns)
  // 当前行。
  const col = safeIndex % columns
  // 当前列。
  const totalRows = Math.ceil(count / columns)
  // 总行数。

  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const rowStart = row * columns
    // 当前行起始索引。
    const rowCount = Math.min(columns, count - rowStart)
    // 当前行实际元素数（最后一行可能不足）。
    const offset = safeIndex - rowStart
    // 当前行内偏移。
    const delta = key === 'ArrowLeft' ? -1 : 1
    // 行内移动方向。
    return rowStart + ((offset + delta + rowCount) % rowCount)
  }

  const columnItems: number[] = []
  // 同一列上的全部索引。
  for (let nextRow = 0; nextRow < totalRows; nextRow += 1) {
    const candidate = nextRow * columns + col
    // 当前列候选索引。
    if (candidate < count) columnItems.push(candidate)
  }
  if (columnItems.length === 0) return safeIndex
  const position = columnItems.indexOf(safeIndex)
  // 当前项在列中的位置。
  const safePosition = position >= 0 ? position : 0
  const delta = key === 'ArrowUp' ? -1 : 1
  // 列内移动方向。
  return columnItems[(safePosition + delta + columnItems.length) % columnItems.length]
}

/**
 * 将预选中的启动项滚入可视区域。
 */
function ensureSelectedLauncherVisible(): void {
  void nextTick(() => {
    document.querySelector<HTMLElement>('.launcher-tile.selected, .icon-result-tile.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}

/**
 * 使用方向键移动启动项预选中（支持边界环绕）。
 */
function moveLauncherSelectionByArrow(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
  const items = getNavigableLauncherItems()
  // 当前可导航启动项。
  if (items.length === 0) {
    selectedLauncherIndex.value = -1
    return
  }
  const columns = getActiveLauncherColumnCount(selectedLauncherIndex.value)
  // 当前网格列数。
  selectedLauncherIndex.value = moveIndexInGrid(selectedLauncherIndex.value, key, items.length, columns)
  ensureSelectedLauncherVisible()
}

/**
 * 打开当前预选中的启动项；无预选时打开第一项。
 */
async function activateSelectedLauncher(): Promise<void> {
  const items = getNavigableLauncherItems()
  // 当前可导航启动项。
  if (items.length === 0) return
  const targetIndex = selectedLauncherIndex.value >= 0 && selectedLauncherIndex.value < items.length
    ? selectedLauncherIndex.value
    : 0
  // 最终执行的启动项索引。
  selectedLauncherIndex.value = targetIndex
  await items[targetIndex].activate()
}

/**
 * 同步启动项预选中索引，保证始终落在合法范围。
 */
function syncSelectedLauncherIndex(): void {
  const count = getNavigableLauncherItems().length
  // 当前可导航数量。
  if (count === 0) {
    selectedLauncherIndex.value = -1
    return
  }
  if (selectedLauncherIndex.value < 0 || selectedLauncherIndex.value >= count) {
    selectedLauncherIndex.value = 0
  }
}

/**
 * 处理全局键盘导航与关闭行为。
 */
function handleGlobalKeydown(event: KeyboardEvent): void {
  if (isRecordingShortcut.value) {
    void recordShortcutFromEvent(event)
    return
  }
  if (canNavigateLaunchers() && getNavigableLauncherItems().length > 0) {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      moveLauncherSelectionByArrow(event.key)
      return
    }
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      void activateSelectedLauncher()
      return
    }
  }
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  if (contextMenu.visible) {
    hideContextMenu()
    return
  }
  if (pluginStoreOpen.value) {
    closePluginStore()
    return
  }
  if (personalCenterOpen.value) {
    if (personalCenterView.value === 'settings') selectPersonalCenterView('account')
    else closePersonalCenter()
    return
  }
  if (activeView.value !== 'search') {
    switchView('search')
    return
  }
  if (keyword.value.trim()) {
    keyword.value = ''
    selectedLauncherIndex.value = 0
    return
  }
  if (isRecentExpanded.value) {
    isRecentExpanded.value = false
    return
  }
  if (isPinnedExpanded.value) {
    isPinnedExpanded.value = false
    return
  }
  void window.atoolbox.minimizeWindow()
}

/**
 * 计算搜索命中等级。
 */
function getSearchMatchRank(values: Array<string | number | boolean | undefined | null>, word: string): number {
  const normalizedWord = word.trim().toLowerCase()
  // 标准化关键词。
  if (!normalizedWord) return 0
  const normalizedValues = values.map((value) => String(value ?? '').toLowerCase()).filter(Boolean)
  // 标准化候选字段。
  if (normalizedValues.some((value) => value === normalizedWord)) return 0
  if (normalizedValues.some((value) => value.startsWith(normalizedWord))) return 1
  if (normalizedValues.some((value) => value.includes(normalizedWord))) return 2
  return 99
}

/**
 * 解析创建时间用于排序。
 */
function getSortableTime(value?: string): number {
  const timestamp = value ? new Date(value).getTime() : 0
  // 可排序时间戳。
  return Number.isFinite(timestamp) ? timestamp : 0
}

/**
 * 按命中等级、使用频率和最近时间排序搜索候选。
 */
function rankSearchItems<T>(items: T[], word: string, pick: (item: T) => Array<string | number | boolean | undefined | null>, getUsage: (item: T) => number = () => 0, getTime: (item: T) => string | undefined = () => undefined): T[] {
  const rankedItems: Array<SearchRankSource<T>> = items.map((item) => ({ item, rank: getSearchMatchRank(pick(item), word), usage: getUsage(item), time: getSortableTime(getTime(item)) }))
  // 带排序元信息的候选项。
  return rankedItems
    .filter((entry) => entry.rank < 99)
    .sort((left, right) => left.rank - right.rank || right.usage - left.usage || right.time - left.time)
    .map((entry) => entry.item)
}

/**
 * 构建全局搜索结果。
 */
function buildSearchResults(word: string): SearchResult[] {
  const results: SearchResult[] = []
  // 搜索结果集合。
  const pluginMatches = rankSearchItems(enabledPlugins.value, word, (plugin) => [plugin.name, plugin.code, plugin.description, plugin.keywords.join(',')]).map((plugin) => ({ id: 'plugin-' + plugin.code, itemKey: 'plugin:' + plugin.code, itemType: 'plugin' as const, type: '插件', title: plugin.name, description: plugin.description, action: () => openPlugin(plugin.code) }))
  // 插件匹配结果。
  const encodingOperationMatches = rankSearchItems(encodingOperations, word, (operation) => [operation.label, operation.code, operation.keywords.join(',')]).map((operation) => ({ id: 'encoding-operation-' + operation.code, itemKey: 'encoding:' + operation.code, itemType: 'plugin' as const, type: '编码助手', title: operation.label, description: '编码助手独立功能', action: () => openEncodingAssistant(operation.code, '') }))
  // 编码助手独立功能匹配结果。
  const linkMatches = rankSearchItems(quickLinks.value, word, (item) => [item.title, item.url, item.keywords, item.category], (item) => item.openCount, (item) => item.createdAt).map((item) => ({ id: 'link-' + item.id, itemKey: 'link:' + item.id, itemType: 'link' as const, type: '网页', title: item.title, description: item.url, action: () => openQuickLink(item.id) }))
  // 网页匹配结果。
  const commandMatches = rankSearchItems(commands.value, word, (item) => [item.name, item.key, item.value, item.type], (item) => item.runCount, (item) => item.createdAt).map((item) => ({ id: 'command-' + item.id, itemKey: 'command:' + item.id, itemType: 'command' as const, type: '命令', title: item.name, description: item.value, action: () => runCommand(item.id) }))
  // 命令匹配结果。
  const historyMatches = rankSearchItems(searchHistory.value, word, (item) => [item.keyword, item.title, item.description, item.resultType], () => 0, (item) => item.createdAt).slice(0, 8).map((item) => ({ id: 'history-' + item.id, itemKey: 'history:' + item.id, itemType: 'history' as const, type: '历史', title: item.title, description: item.description, keyword: item.keyword, historyId: item.id, action: () => { keyword.value = item.keyword } }))
  // 历史匹配结果。
  const appMatches = rankSearchItems(applications.value, word, (item) => [item.name, item.path, item.keywords, item.targetPath]).slice(0, 12).map((item) => ({ ...buildApplicationContextItem(item), id: 'app-' + item.id, type: '应用', icon: item.icon }))
  // 应用匹配结果。
  const encodingMatch = detectEncodingOperation(word)
  // 当前输入识别出的编码操作。
  if (encodingMatch) {
    const operationDefinition = getEncodingDefinition(encodingMatch.operation)
    // 自动识别功能对应的展示定义。
    results.push({ id: 'encoding-detect-' + encodingMatch.operation, itemKey: 'encoding:' + encodingMatch.operation, itemType: 'plugin', type: '快捷解码', title: operationDefinition.label, description: encodingMatch.description, action: () => openEncodingAssistant(encodingMatch.operation, word, true) })
  }
  const pluginClipboardMatch = detectPluginClipboardMatch(word)
  // 已安装插件的剪贴板规则命中（如 JSON）。
  if (pluginClipboardMatch) {
    results.push({
      id: 'plugin-detect-' + pluginClipboardMatch.plugin.code + '-' + pluginClipboardMatch.rule.name,
      itemKey: 'plugin:' + pluginClipboardMatch.plugin.code,
      itemType: 'plugin',
      type: '快捷识别',
      title: pluginClipboardMatch.plugin.name,
      description: pluginClipboardMatch.rule.action || pluginClipboardMatch.rule.pattern,
      icon: getPluginIconUrl(pluginClipboardMatch.plugin),
      action: () => openPlugin(pluginClipboardMatch.plugin.code, word)
    })
  }
  results.push(...encodingOperationMatches, ...pluginMatches, ...linkMatches, ...commandMatches, ...historyMatches, ...appMatches)
  return dedupeSearchResults(results).slice(0, 50)
}

/**
 * 判断文本是否匹配单条剪贴板规则。
 */
function matchClipboardRule(value: string, rule: PluginClipboardRule): boolean {
  const trimmedValue = value.trim()
  // 去空白文本。
  if (!trimmedValue) return false
  const matchType = rule.matchType || (rule.regex ? 'regex' : '')
  // 规则类型。
  if (matchType === 'json') {
    if (!/^[\[{]/.test(trimmedValue)) return false
    try {
      const parsed = JSON.parse(trimmedValue)
      // 解析结果。
      return parsed !== null && (typeof parsed === 'object' || Array.isArray(parsed))
    } catch {
      return false
    }
  }
  if (matchType === 'url') return /^https?:\/\/\S+/i.test(trimmedValue)
  if (matchType === 'timestamp') return /^\d{10}$|^\d{13}$/.test(trimmedValue)
  if (matchType === 'color') {
    return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmedValue)
      || /^rgba?\(/i.test(trimmedValue)
      || /^hsla?\(/i.test(trimmedValue)
  }
  if (matchType === 'regex' && rule.regex) {
    try {
      return new RegExp(rule.regex, rule.regexFlags || 'i').test(trimmedValue)
    } catch {
      return false
    }
  }
  return false
}

/**
 * 在已启用插件中查找第一条命中的剪贴板规则。
 */
function detectPluginClipboardMatch(value: string): { plugin: PluginRecord; rule: PluginClipboardRule } | null {
  for (const plugin of enabledPlugins.value) {
    if (plugin.code === 'encoding_assistant') continue
    const rules = plugin.clipboardRules || []
    // 插件声明的规则列表。
    for (const rule of rules) {
      if (matchClipboardRule(value, rule)) return { plugin, rule }
    }
  }
  return null
}

/**
 * 判断字符串是否包含可读文本。
 */
function isReadableDecodedText(value: string): boolean {
  if (!value || value.length > 10000) return false
  const controlCharacterCount = Array.from(value).filter((character) => character.charCodeAt(0) < 9 || (character.charCodeAt(0) > 13 && character.charCodeAt(0) < 32)).length
  // 解码结果中的控制字符数量。
  return controlCharacterCount <= Math.max(1, Math.floor(value.length * 0.02))
}

/**
 * 使用 UTF-8 规则解码 Base64 文本。
 */
function decodeBase64(value: string): string {
  const binary = atob(value)
  // Base64 解码后的二进制字符串。
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  // UTF-8 字节数组。
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/**
 * 识别输入内容对应的编码助手快捷操作。
 */
function detectEncodingOperation(value: string): { operation: EncodingOperation; title: string; description: string } | null {
  const trimmedValue = value.trim()
  // 去除首尾空白后的输入。
  if (!trimmedValue) return null
  if (/\\u[0-9a-f]{4}/i.test(trimmedValue)) return { operation: 'unicode_decode', title: 'Unicode 解码', description: '识别到 Unicode 转义字符串' }
  if (/&#(?:x[0-9a-f]+|[0-9]+);|&(amp|lt|gt|quot|apos|nbsp);/i.test(trimmedValue)) return { operation: 'html_decode', title: 'HTML 实体解码', description: '识别到 HTML 实体字符串' }
  if (/%[0-9a-f]{2}/i.test(trimmedValue)) {
    try {
      const decodedValue = decodeURIComponent(trimmedValue)
      // URL 解码后的文本。
      if (decodedValue !== trimmedValue) return { operation: 'url_decode', title: 'URL 解码', description: '识别到 URL 编码字符串' }
    } catch {
      return null
    }
  }
  if (trimmedValue.length >= 8 && trimmedValue.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(trimmedValue)) {
    try {
      const decodedValue = decodeBase64(trimmedValue)
      // Base64 解码后的文本。
      if (isReadableDecodedText(decodedValue) && decodedValue !== trimmedValue) return { operation: 'base64_decode', title: 'Base64 解码', description: '识别到 Base64 编码字符串' }
    } catch {
      return null
    }
  }
  return null
}

let lastHandledClipboardCandidate = ''
// 最近一次已自动填入搜索框的剪贴板候选，避免相同内容反复呼出时重复粘贴。

/**
 * 快捷键唤出时：若剪贴板内容匹配编码工具，仅填入搜索框供选择；
 * 用户进入编码工具后再自动执行转换，不直接跳进插件页。
 * 同一段剪贴板内容只处理一次。
 */
function handleShortcutClipboardCandidate(text: string): void {
  const candidateText = text.trim()
  // 快捷键唤出时读取的剪贴板候选文本。
  if (!candidateText || candidateText === lastHandledClipboardCandidate) return
  const encodingMatch = detectEncodingOperation(candidateText)
  // 剪贴板内容对应的编码助手功能。
  const pluginClipboardMatch = detectPluginClipboardMatch(candidateText)
  // 剪贴板内容对应的已安装插件规则。
  if (!encodingMatch && !pluginClipboardMatch) return
  lastHandledClipboardCandidate = candidateText
  hideContextMenu()
  switchView('search')
  keyword.value = candidateText
  void nextTick(() => {
    const searchInput = document.querySelector<HTMLInputElement>('.search-box input')
    // 自动填入剪贴板内容后的主搜索框。
    searchInput?.focus()
  })
}

/**
 * 读取窗口隐藏后重置秒数，默认 30，范围 0-3600。
 * 0 表示隐藏后立即重置。
 */
function getSessionResetSeconds(): number {
  const rawValue = Number(settings.sessionResetSeconds)
  // 设置页填写的重置秒数。
  if (Number.isNaN(rawValue)) return defaultSessionResetSeconds
  return Math.min(3600, Math.max(0, Math.round(rawValue)))
}

/**
 * 读取窗口隐藏后重置等待毫秒数。
 */
function getSessionResetDelayMs(): number {
  return getSessionResetSeconds() * 1000
}

/**
 * 取消隐藏后的会话重置定时器。
 */
function clearWindowSessionResetTimer(): void {
  if (windowSessionResetTimer === null) return
  window.clearTimeout(windowSessionResetTimer)
  windowSessionResetTimer = null
}

/**
 * 将界面恢复到初始搜索态。
 * 保留账号登录、设置和业务数据，只清理本次会话的交互状态。
 */
function resetWindowSessionState(): void {
  clearWindowSessionResetTimer()
  windowHiddenAt = 0
  if (isRecordingShortcut.value) void stopShortcutRecording()
  hideContextMenu()
  if (pluginStoreOpen.value) pluginStoreOpen.value = false
  if (personalCenterOpen.value) {
    personalCenterOpen.value = false
    personalCenterView.value = 'account'
  }
  activeView.value = 'search'
  keyword.value = ''
  selectedLauncherIndex.value = -1
  statusMessage.value = ''
  authError.value = ''
  updateMessage.value = ''
  webDavMessage.value = ''
  isWebDavBusy.value = false
  selectedWebDavBackupPath.value = ''
  selectedPluginCode.value = 'encoding_assistant'
  encodingOperation.value = 'base64_decode'
  pluginInput.value = ''
  pluginOutput.value = ''
  pluginConfigText.value = '{}'
  isRecentExpanded.value = false
  isPinnedExpanded.value = false
  resetLinkForm()
  resetCommandForm()
  scheduleAdaptiveWindowHeight()
}

/**
 * 主窗口隐藏后启动会话重置计时。
 */
function handleWindowHidden(): void {
  windowHiddenAt = Date.now()
  clearWindowSessionResetTimer()
  const resetDelayMs = getSessionResetDelayMs()
  // 当前设置对应的重置等待毫秒数。
  if (resetDelayMs <= 0) {
    resetWindowSessionState()
    return
  }
  windowSessionResetTimer = window.setTimeout(() => {
    windowSessionResetTimer = null
    resetWindowSessionState()
  }, resetDelayMs)
}

/**
 * 聚焦主搜索输入框，便于快捷键唤出后立即输入。
 */
function focusSearchInput(): void {
  void nextTick(() => {
    window.setTimeout(() => {
  if (personalCenterOpen.value || pluginStoreOpen.value) return
  if (activeView.value === 'plugins') return
  const searchInput = document.querySelector<HTMLInputElement>('.search-box input')
      // 主搜索输入框。
      if (!searchInput) return
      searchInput.focus()
      const valueLength = searchInput.value.length
      // 光标移动到文本末尾，避免全选覆盖已有内容。
      searchInput.setSelectionRange(valueLength, valueLength)
    }, 0)
  })
}

/**
 * 主窗口重新显示时：若已超时则重置，否则取消待执行重置。
 */
function handleWindowShown(): void {
  const hiddenDuration = windowHiddenAt > 0 ? Date.now() - windowHiddenAt : 0
  // 本次隐藏持续时长。
  const resetDelayMs = getSessionResetDelayMs()
  // 当前设置对应的重置等待毫秒数。
  clearWindowSessionResetTimer()
  if (hiddenDuration >= resetDelayMs) {
    resetWindowSessionState()
    focusSearchInput()
    return
  }
  windowHiddenAt = 0
  focusSearchInput()
}

/**
 * 快捷键/托盘唤出时聚焦搜索框。
 */
function handleWindowFocusSearch(): void {
  focusSearchInput()
}

/**
 * 计算当前工作区内容需要的自然高度。
 */
function getAdaptiveContentHeight(): number {
  const contentElement = document.querySelector<HTMLElement>('.workspace > .panel, .workspace > .grid-page, .workspace > .plugin-page')
  // 当前工作区内容容器。
  if (!contentElement) return 120
  const contentBounds = contentElement.getBoundingClientRect()
  // 当前工作区内容容器边界。
  const contentChildren = Array.from(contentElement.children).filter((child): child is HTMLElement => child instanceof HTMLElement && getComputedStyle(child).position !== 'fixed')
  // 参与高度计算的直接子元素。
  const contentStyle = getComputedStyle(contentElement)
  // 当前工作区内容容器计算样式。
  const paddingBottom = Number.parseFloat(contentStyle.paddingBottom) || 0
  // 当前工作区底部内边距。
  const contentBottom = contentChildren.reduce((maximumBottom, child) => Math.max(maximumBottom, child.getBoundingClientRect().bottom), contentBounds.top)
  // 所有工作区子元素的最底部坐标。
  return Math.max(120, Math.ceil(contentBottom - contentBounds.top + paddingBottom))
}

/**
 * 根据当前内容同步主窗口高度。
 */
async function syncAdaptiveWindowHeight(): Promise<void> {
  const shouldAnimate = adaptiveHeightInitialized
  // 本次高度同步是否使用过渡动画。
  adaptiveHeightInitialized = true
  if (personalCenterOpen.value || pluginStoreOpen.value) {
    await window.atoolbox.resizeWindowHeight({ height: settingsWindowMinimumHeight, minimumHeight: settingsWindowMinimumHeight, animate: shouldAnimate })
    return
  }
  if (activeView.value === 'plugins') {
    await window.atoolbox.resizeWindowHeight({ height: pluginWindowHeight, minimumHeight: pluginWindowHeight, animate: shouldAnimate })
    return
  }
  const titlebarElement = document.querySelector<HTMLElement>('.titlebar')
  // 主窗口标题与搜索区域。
  const titlebarHeight = titlebarElement?.getBoundingClientRect().height || 76
  // 主窗口标题与搜索区域高度。
  const requestedHeight = Math.max(adaptiveWindowMinimumHeight, Math.ceil(titlebarHeight + getAdaptiveContentHeight()))
  // 当前工作区请求的窗口高度。
  await window.atoolbox.resizeWindowHeight({ height: requestedHeight, minimumHeight: adaptiveWindowMinimumHeight, animate: shouldAnimate })
}

/**
 * 防抖调度主窗口高度更新。
 * 拉长防抖并合并 MutationObserver 高频触发，避免高度抖动掉帧。
 */
function scheduleAdaptiveWindowHeight(): void {
  if (adaptiveHeightTimer !== null) window.clearTimeout(adaptiveHeightTimer)
  adaptiveHeightTimer = window.setTimeout(() => {
    adaptiveHeightTimer = null
    void nextTick().then(syncAdaptiveWindowHeight)
  }, 80)
}

/**
 * 打开应用内个人中心页面。
 */
function openPersonalCenter(): void {
  pluginStoreOpen.value = false
  personalCenterView.value = 'account'
  personalCenterOpen.value = true
  hideContextMenu()
  scheduleAdaptiveWindowHeight()
}

/**
 * 切换个人中心内的账号或设置页面（不打开插件商店）。
 */
function selectPersonalCenterView(view: PersonalCenterView): void {
  if (pluginStoreOpen.value) pluginStoreOpen.value = false
  if (personalCenterView.value === 'settings' && view !== 'settings' && isRecordingShortcut.value) void stopShortcutRecording()
  personalCenterView.value = view
  if (!personalCenterOpen.value) {
    personalCenterOpen.value = true
    scheduleAdaptiveWindowHeight()
  }
}

/**
 * 打开独立插件商店页面（不替换个人中心右侧内容区）。
 */
function openPluginStore(): void {
  hideContextMenu()
  if (isRecordingShortcut.value) void stopShortcutRecording()
  personalCenterOpen.value = false
  pluginStoreOpen.value = true
  scheduleAdaptiveWindowHeight()
}

/**
 * 关闭插件商店并恢复内容自适应高度。
 */
function closePluginStore(): void {
  pluginStoreOpen.value = false
  scheduleAdaptiveWindowHeight()
}

/**
 * 从商店打开已安装 / 内置插件。
 */
async function openInstalledPluginFromStore(code: string): Promise<void> {
  pluginStoreOpen.value = false
  await openPlugin(code)
  scheduleAdaptiveWindowHeight()
}

/**
 * 从商店安装官方远程 Vue 插件。
 * 仅写入元数据 + entryUrl；打开时 defineAsyncComponent 加载。
 */
async function downloadOfficialPluginFromStore(item: StoreCatalogItem): Promise<void> {
  if (!currentUser.value) {
    setStatus('请先登录账号再安装官方插件')
    openPersonalCenter()
    return
  }
  if (item.builtin || item.code === 'encoding_assistant') {
    await openInstalledPluginFromStore(item.code)
    return
  }
  const entryUrl = String(item.entryUrl || '').trim()
  // 远程 ESM 入口（去响应式后的纯字符串）。
  if (!entryUrl) {
    setStatus('该插件未提供远程入口地址')
    return
  }
  if (typeof window.atoolbox.installRemotePlugin !== 'function') {
    setStatus('客户端未就绪：请完全重启应用后再安装（软重载不够）')
    return
  }
  try {
    // 必须传可结构化克隆的纯对象；Vue 响应式 Proxy 经 IPC 会失败。
    const payload = {
      code: String(item.code || '').trim(),
      name: String(item.name || '').trim(),
      description: String(item.description || ''),
      entryUrl,
      version: String(item.version || '1.0.0'),
      author: String(item.author || 'AToolBox Official'),
      icon: item.icon != null ? String(item.icon) : undefined,
      keywords: [...(item.keywords || item.tags || [])].map(String),
      permissions: [...(item.permissions || [])].map(String),
      clipboardRules: Array.isArray(item.clipboardRules)
        ? item.clipboardRules.map((rule) => ({
            name: String(rule.name || '规则'),
            pattern: String(rule.pattern || ''),
            example: String(rule.example || ''),
            action: String(rule.action || ''),
            matchType: rule.matchType,
            regex: rule.regex != null ? String(rule.regex) : undefined,
            regexFlags: rule.regexFlags != null ? String(rule.regexFlags) : undefined
          }))
        : []
    }
    // 安装载荷（纯数据）。
    plugins.value = await window.atoolbox.installRemotePlugin(payload)
    setStatus('已安装官方插件「' + payload.name + '」')
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : (typeof error === 'object' && error && 'message' in error)
        ? String((error as { message: unknown }).message)
        : String(error || '安装官方插件失败')
    // 归一化 IPC 错误文案。
    setStatus(message.includes('No handler') || message.includes('plugin:install-remote')
      ? '安装通道未注册：请完全退出后重启应用'
      : message)
  }
}

/**
 * 当前选中插件是否为可异步加载的远程 Vue 插件。
 */
function isSelectedRemoteVuePlugin(): boolean {
  const plugin = selectedPlugin.value
  // 当前插件。
  return Boolean(plugin && plugin.pluginType === 'remote' && plugin.entry && /^https?:\/\//i.test(plugin.entry))
}

/**
 * 关闭个人中心并恢复内容自适应高度。
 */
function closePersonalCenter(): void {
  if (isRecordingShortcut.value) void stopShortcutRecording()
  personalCenterOpen.value = false
  personalCenterView.value = 'account'
  scheduleAdaptiveWindowHeight()
}

/**
 * 切换主视图。
 */
function switchView(view: ViewTarget): void {
  if (view === 'settings') {
    openPersonalCenter()
    return
  }
  if (pluginStoreOpen.value) closePluginStore()
  if (personalCenterOpen.value) closePersonalCenter()
  handleShortcutRecordingViewChange(view)
  if (activeView.value === 'plugins' && view !== 'plugins') {
    remotePluginSeedText.value = ''
    pluginInput.value = ''
    pluginOutput.value = ''
  }
  activeView.value = view
  scheduleAdaptiveWindowHeight()
}

/**
 * 加载应用数据。
 */
async function loadData(): Promise<void> {
  const data = await window.atoolbox.getData()
  // 应用持久化数据。
  currentUser.value = data.currentUser
  quickLinks.value = data.quickLinks
  clipboardItems.value = data.clipboard
  commands.value = data.commands
  plugins.value = data.plugins
  logs.value = data.logs
  searchHistory.value = data.searchHistory
  recentLaunchers.value = data.recentLaunchers
  pinnedLaunchers.value = data.pinnedLaunchers
  Object.assign(settings, data.settings)
  committedWindowOpacity.value = normalizeWindowOpacity(settings.opacity)
  // 同步已提交透明度基准，供预览松开后回退。
  profileForm.nickname = data.currentUser?.nickname || ''
  profileForm.email = data.currentUser?.email || ''
  profileForm.avatar = data.currentUser?.avatar || ''
  if (!selectedPlugin.value && plugins.value.length > 0) selectedPluginCode.value = plugins.value[0].code
}

/**
 * 加载辅助数据。
 */
async function loadAuxiliaryData(): Promise<void> {
  try {
    applications.value = await window.atoolbox.listApplications()
    logs.value = await window.atoolbox.listLogs()
    searchHistory.value = await window.atoolbox.listSearchHistory()
    recentLaunchers.value = await window.atoolbox.listRecentLaunchers()
    pinnedLaunchers.value = await window.atoolbox.listPinnedLaunchers()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '辅助数据加载失败')
  }
}

/**
 * 提交登录或注册。
 */
async function submitAuth(): Promise<void> {
  authError.value = ''
  try {
    currentUser.value = authMode.value === 'register'
      ? await window.atoolbox.registerUser({ ...authForm })
      : await window.atoolbox.loginUser({ username: authForm.username, password: authForm.password })
    await loadData()
    await loadAuxiliaryData()
  } catch (error) {
    authError.value = error instanceof Error ? error.message : '认证失败'
  }
}

/**
 * 设置认证模式为登录。
 */
function setLoginMode(): void {
  authMode.value = 'login'
}

/**
 * 设置认证模式为注册。
 */
function setRegisterMode(): void {
  authMode.value = 'register'
}

/**
 * 判断当前是否登录模式。
 */
function isLoginMode(): boolean {
  return authMode.value === 'login'
}

/**
 * 打开搜索视图。
 */
function openSearchView(): void {
  switchView('search')
}

/**
 * 判断当前视图。
 */
function isView(view: ViewKey): boolean {
  return activeView.value === view
}

/**
 * 判断是否搜索视图。
 */
function isSearchView(): boolean {
  return isView('search')
}

/**
 * 判断是否应用视图。
 */
function isAppsView(): boolean {
  return isView('apps')
}

/**
 * 判断是否网页视图。
 */
function isLinksView(): boolean {
  return isView('links')
}

/**
 * 判断是否插件视图。
 */
function isPluginsView(): boolean {
  return isView('plugins')
}

/**
 * 判断是否剪贴板视图。
 */
function isClipboardView(): boolean {
  return isView('clipboard')
}

/**
 * 判断是否命令视图。
 */
function isCommandsView(): boolean {
  return isView('commands')
}

/**
 * 判断是否日志视图。
 */
function isLogsView(): boolean {
  return isView('logs')
}


/**
 * 判断当前插件是否可删除。
 */
function canDeleteSelectedPlugin(): boolean {
  const plugin = selectedPlugin.value
  // 当前插件。
  if (!plugin) return false
  return plugin.pluginType === 'local' || plugin.pluginType === 'remote'
}

/**
 * 判断当前插件是否内置可信插件。
 */
function isSelectedPluginTrustedBuiltin(): boolean {
  return selectedPlugin.value?.pluginType === 'builtin' || !selectedPlugin.value?.pluginType
}


/**
 * 判断当前是否注册模式。
 */
function isRegisterMode(): boolean {
  return authMode.value === 'register'
}

/**
 * 切换登录和注册模式。
 */
function toggleAuthMode(): void {
  authMode.value = authMode.value === 'login' ? 'register' : 'login'
}

/**
 * 退出当前账号。
 */
async function logout(): Promise<void> {
  await window.atoolbox.logoutUser()
  currentUser.value = null
  pinnedLaunchers.value = []
  hideContextMenu()
}

/**
 * 隐藏主窗口。
 */
async function minimizeWindow(): Promise<void> {
  await window.atoolbox.minimizeWindow()
}

/**
 * 退出应用。
 */
async function closeWindow(): Promise<void> {
  await window.atoolbox.closeWindow()
}

/**
 * 执行搜索结果动作。
 */
async function runSearchResult(result: SearchResult): Promise<void> {
  const searchKeyword = keyword.value || result.title
  // 执行搜索结果前保存的搜索关键词。
  await result.action()
  if (result.type === '快捷识别') return
  // 快捷识别的原始内容可能包含完整文档或隐私数据，不写入搜索历史。
  searchHistory.value = await window.atoolbox.addSearchHistory({ keyword: searchKeyword, resultType: result.type, title: result.title, description: result.description })
}

/**
 * 重置快捷网页表单。
 */
function resetLinkForm(): void {
  Object.assign(linkForm, { id: undefined, title: '', url: '', keywords: '', category: 'Default', favorite: false })
}

/**
 * 编辑快捷网页。
 */
function editLink(item: QuickLink): void {
  Object.assign(linkForm, { ...item })
  activeView.value = 'links'
}

/**
 * 保存快捷网页。
 */
async function saveLink() {
  quickLinks.value = await window.atoolbox.saveQuickLink({ ...linkForm })
  resetLinkForm()
  setStatus('快捷网页已保存')
}

/**
 * 删除快捷网页。
 */
async function deleteLink(id: number) {
  quickLinks.value = await window.atoolbox.deleteQuickLink(id)
  setStatus('快捷网页已删除')
}

/**
 * 打开快捷网页。
 */
async function openQuickLink(id: number) {
  quickLinks.value = await window.atoolbox.openQuickLink(id)
  setStatus('已打开网页')
}

/**
 * 获取插件可展示图标地址。
 */
function getPluginIconUrl(plugin: PluginRecord): string | undefined {
  const icon = plugin.icon?.trim()
  // 插件图标配置。
  if (!icon) return undefined
  return /^(data:image\/|https?:\/\/|file:\/\/)/i.test(icon) ? icon : undefined
}

/**
 * 打开插件并记录插件本身；seedText 仅传给本次打开的远程插件。
 */
async function openPlugin(code: string, seedText = ''): Promise<void> {
  if (code === 'encoding_assistant') {
    await openEncodingAssistant(encodingOperation.value, seedText)
    return
  }
  const plugin = plugins.value.find((item) => item.code === code)
  // 当前打开的插件。
  if (!plugin) {
    setStatus('插件不存在或已卸载')
    return
  }
  selectedPluginCode.value = code
  activeView.value = 'plugins'
  const seed = seedText.trim()
  // 规范化后的初始输入。
  remotePluginSeedText.value = seed
  // 远程插件本次打开的初始文本（剪贴板识别 / 搜索）。
  if (seed) pluginInput.value = seed
  keyword.value = ''
  // 内容仅用于本次打开，离开搜索页后立即清除搜索框副本。
  recentLaunchers.value = await window.atoolbox.addRecentLauncher({
    itemKey: 'plugin:' + plugin.code,
    itemType: 'plugin',
    title: plugin.name,
    description: plugin.description,
    icon: getPluginIconUrl(plugin),
    pluginCode: plugin.code
  })
  scheduleAdaptiveWindowHeight()
}

/**
 * 打开编码助手并带入待处理文本；autoRun 为 true 时自动执行转换。
 */
async function openEncodingAssistant(operation: EncodingOperation, input: string, autoRun = false): Promise<void> {
  selectedPluginCode.value = 'encoding_assistant'
  // 编码助手插件编码。
  encodingOperation.value = operation
  // 自动识别得到的操作。
  pluginInput.value = input
  // 待处理文本。
  pluginOutput.value = ''
  // 清理上一次输出。
  keyword.value = ''
  // 打开插件页后清理主搜索关键词。
  activeView.value = 'plugins'
  // 切换到插件视图。
  scheduleAdaptiveWindowHeight()
  await recordRecentEncodingOperation(operation)
  if (autoRun && input.trim()) {
    // 剪贴板/搜索识别打开时自动执行，无需再点「执行转换」。
    await nextTick()
    await runPlugin()
  }
}

/**
 * 记录编码助手独立功能的最近使用项。
 */
async function recordRecentEncodingOperation(operation: EncodingOperation): Promise<void> {
  const plugin = plugins.value.find((item) => item.code === 'encoding_assistant')
  // 编码助手插件。
  if (!plugin) return
  const operationDefinition = getEncodingDefinition(operation)
  // 当前运行的编码助手独立功能。
  recentLaunchers.value = await window.atoolbox.addRecentLauncher({ itemKey: 'encoding:' + operation, itemType: 'plugin', title: operationDefinition.label, description: '编码助手', pluginCode: 'encoding_assistant:' + operation })
}

/**
 * 关闭编码助手独立功能并返回搜索首页。
 */
function closeEncodingAssistant(): void {
  pluginOutput.value = ''
  // 清理当前功能输出。
  switchView('search')
}

/**
 * 切换插件启用状态。
 */
async function togglePlugin(code: string) {
  plugins.value = await window.atoolbox.togglePlugin(code)
  setStatus('插件状态已更新')
}

/**
 * 导入本地插件。
 * 从插件商店触发时保持商店打开，便于继续浏览/打开刚导入的插件。
 */
async function importPlugin() {
  if (!currentUser.value) {
    setStatus('请先登录账号再导入或安装插件')
    // 未登录时引导账号页；若从商店进入会关闭商店。
    openPersonalCenter()
    return
  }
  const previousCount = plugins.value.length
  // 导入前插件数量，用于判断是否实际新增。
  const nextPlugins = await window.atoolbox.importPlugin()
  // 主进程返回的最新插件列表（取消对话框时通常仍为原列表）。
  plugins.value = nextPlugins
  if (nextPlugins.length > previousCount) {
    setStatus('插件已导入')
    return
  }
  if (pluginStoreOpen.value) {
    setStatus('未选择插件或已取消导入')
  }
}

/**
 * 删除/卸载本地或远程插件，并同步清理最近使用 / 固定 / 搜索历史。
 */
async function deletePlugin(code: string) {
  const plugin = plugins.value.find((item) => item.code === code)
  // 待卸载插件。
  if (!plugin) {
    setStatus('未找到该插件')
    return
  }
  if (plugin.pluginType === 'builtin' || code === 'encoding_assistant') {
    setStatus('内置插件不可卸载')
    return
  }
  try {
    plugins.value = await window.atoolbox.deletePlugin(code)
    recentLaunchers.value = await window.atoolbox.listRecentLaunchers()
    pinnedLaunchers.value = await window.atoolbox.listPinnedLaunchers()
    searchHistory.value = await window.atoolbox.listSearchHistory()
    if (selectedPluginCode.value === code) {
      selectedPluginCode.value = plugins.value[0]?.code || 'encoding_assistant'
      remotePluginSeedText.value = ''
      if (activeView.value === 'plugins') switchView('search')
    }
    setStatus('已卸载插件「' + plugin.name + '」')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '卸载插件失败')
  }
}

/**
 * 从商店卸载已安装插件。
 */
async function uninstallPluginFromStore(code: string): Promise<void> {
  await deletePlugin(code)
}

/**
 * 保存插件配置。
 */
async function savePluginConfig() {
  if (!selectedPlugin.value) return
  try {
    const config = JSON.parse(pluginConfigText.value || '{}') as Record<string, string | number | boolean>
    // 插件配置对象。
    plugins.value = await window.atoolbox.savePluginConfig({ code: selectedPlugin.value.code, config })
    setStatus('插件配置已保存')
  } catch {
    setStatus('插件配置不是有效 JSON')
  }
}

/**
 * 使用 UTF-8 规则编码 Base64 文本。
 */
function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  // UTF-8 字节数组。
  const chunks: string[] = []
  // 分块组装二进制字符串，避免长文本展开参数过多。
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
  }
  return btoa(chunks.join(''))
}

/**
 * 将文本转换为 Unicode 转义序列。
 */
function encodeUnicode(value: string): string {
  const codeUnits = Array.from(value, (_, index) => value.charCodeAt(index))
  // 按 UTF-16 代码单元读取字符，兼容补充平面字符。
  return codeUnits.map((codeUnit) => `\\u${codeUnit.toString(16).padStart(4, '0')}`).join('')
}

/**
 * 解码 Unicode 转义序列。
 */
function decodeUnicode(value: string): string {
  return value.replace(/\\u([0-9a-f]{4})/gi, (_match, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
}

/**
 * 将文本编码为 HTML 实体。
 */
function encodeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character] || character))
}

/**
 * 将 HTML 实体还原为普通文本。
 */
function decodeHtml(value: string): string {
  const element = document.createElement('textarea')
  // 用于解析 HTML 实体的临时元素。
  element.innerHTML = value
  return element.value
}

/**
 * 将常见进制数字转换为二、八、十、十六进制。
 */
function convertNumberBases(value: string): string {
  const normalizedValue = value.trim().replace(/_/g, '')
  // 标准化后的数字输入。
  const numberValue = Number(normalizedValue)
  // 解析后的数字值。
  if (!normalizedValue || !Number.isInteger(numberValue) || !Number.isSafeInteger(numberValue)) throw new Error('请输入有效的整数或 0x、0o、0b 前缀数字')
  return [`二进制：${numberValue.toString(2)}`, `八进制：${numberValue.toString(8)}`, `十进制：${numberValue}`, `十六进制：${numberValue.toString(16).toUpperCase()}`].join('\n')
}

/**
 * 执行编码助手当前操作。
 */
async function runEncodingAssistant(): Promise<void> {
  const input = pluginInput.value
  // 当前输入文本。
  if (!input && !['uuid', 'guid', 'date'].includes(encodingOperation.value)) throw new Error('请输入要处理的内容')
  switch (encodingOperation.value) {
    case 'date': {
      const numericValue = Number(input.trim())
      // 可能存在的时间戳。
      const dateValue = input.trim() && Number.isFinite(numericValue) ? new Date(numericValue > 9999999999 ? numericValue : numericValue * 1000) : new Date(input || Date.now())
      // 转换后的日期对象。
      if (Number.isNaN(dateValue.getTime())) throw new Error('无法识别日期或时间戳')
      pluginOutput.value = [`本地时间：${dateValue.toLocaleString()}`, `ISO：${dateValue.toISOString()}`, `Unix 秒：${Math.floor(dateValue.getTime() / 1000)}`, `Unix 毫秒：${dateValue.getTime()}`].join('\n')
      return
    }
    case 'uuid':
    case 'guid':
      pluginOutput.value = crypto.randomUUID()
      return
    case 'md5':
    case 'sha1':
    case 'sha224':
    case 'sha256':
    case 'sha384':
    case 'sha512':
      pluginOutput.value = await window.atoolbox.hashText({ algorithm: encodingOperation.value, text: input })
      return
    case 'base64_encode':
      pluginOutput.value = encodeBase64(input)
      return
    case 'base64_decode':
      pluginOutput.value = decodeBase64(input.trim())
      return
    case 'url_encode':
      pluginOutput.value = encodeURIComponent(input)
      return
    case 'url_decode':
      pluginOutput.value = decodeURIComponent(input)
      return
    case 'unicode_encode':
      pluginOutput.value = encodeUnicode(input)
      return
    case 'unicode_decode':
      pluginOutput.value = decodeUnicode(input)
      return
    case 'number_convert':
      pluginOutput.value = convertNumberBases(input)
      return
    case 'html_encode':
      pluginOutput.value = encodeHtml(input)
      return
    case 'html_decode':
      pluginOutput.value = decodeHtml(input)
      return
  }
}

/**
 * 运行当前插件。
 */
async function runPlugin(): Promise<void> {
  const plugin = selectedPlugin.value
  // 当前插件。
  if (!plugin) return
  try {
    if (plugin.code === 'encoding_assistant') await runEncodingAssistant()
    else pluginOutput.value = '该插件已安装，可通过配置入口扩展执行逻辑。'
  } catch (error) {
    pluginOutput.value = error instanceof Error ? error.message : '插件执行失败'
  }
}

/**
 * 复制插件输出。
 */
async function copyPluginOutput() {
  await window.atoolbox.copyClipboard(pluginOutput.value)
  setStatus('插件输出已复制')
}

/**
 * 复制剪贴板记录。
 */
async function copyClipboardItem(content: string) {
  await window.atoolbox.copyClipboard(content)
  setStatus('内容已复制')
}

/**
 * 收藏剪贴板记录。
 */
async function favoriteClipboard(id: number) {
  clipboardItems.value = await window.atoolbox.favoriteClipboard(id)
}

/**
 * 删除剪贴板记录。
 */
async function deleteClipboard(id: number) {
  clipboardItems.value = await window.atoolbox.deleteClipboard(id)
}

/**
 * 清空剪贴板。
 */
async function clearClipboard() {
  clipboardItems.value = await window.atoolbox.clearClipboard()
}

/**
 * 重置命令表单。
 */
function resetCommandForm(): void {
  Object.assign(commandForm, { id: undefined, name: '', key: '', type: 'open_url', value: '' })
}

/**
 * 编辑命令。
 */
function editCommand(item: CommandRecord): void {
  Object.assign(commandForm, { ...item })
  activeView.value = 'commands'
}

/**
 * 保存命令。
 */
async function saveCommand() {
  commands.value = await window.atoolbox.saveCommand({ ...commandForm })
  resetCommandForm()
  setStatus('命令已保存')
}

/**
 * 删除命令。
 */
async function deleteCommand(id: number) {
  commands.value = await window.atoolbox.deleteCommand(id)
  setStatus('命令已删除')
}

/**
 * 运行命令。
 */
async function runCommand(id: number) {
  try {
    commands.value = await window.atoolbox.runCommand(id)
    setStatus('命令已执行')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '命令执行失败')
  }
}

/**
 * 记录本程序启动的本地应用。
 */
async function recordApplicationLaunch(applicationPath: string): Promise<void> {
  const application = applications.value.find((item) => item.path === applicationPath)
  // 当前启动的本地应用。
  if (!application) return
  recentLaunchers.value = await window.atoolbox.addRecentLauncher({ itemKey: getApplicationItemKey(application), itemType: 'app', title: application.name, description: application.path, icon: application.icon, applicationPath: application.path, targetPath: application.targetPath })
}

/**
 * 重置本机应用启动后的搜索界面状态。
 */
function resetSearchAfterApplicationLaunch(): void {
  keyword.value = ''
  activeView.value = 'search'
  isRecentExpanded.value = false
  isPinnedExpanded.value = false
  hideContextMenu()
  scheduleAdaptiveWindowHeight()
}

/**
 * 打开本地应用并记录最近使用。
 */
async function openApplication(applicationPath: string): Promise<void> {
  try {
    await window.atoolbox.openApplication(applicationPath)
    resetSearchAfterApplicationLaunch()
    await recordApplicationLaunch(applicationPath)
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '应用打开失败')
  }
}

/**
 * 保存用户资料。
 */
async function saveProfile() {
  try {
    currentUser.value = await window.atoolbox.updateUserProfile({ nickname: profileForm.nickname, email: profileForm.email, avatar: profileForm.avatar })
    profileForm.avatar = currentUser.value?.avatar || profileForm.avatar
    setStatus('账号资料已保存')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '账号资料保存失败')
  }
}

/**
 * 修改密码。
 */
async function savePassword(): Promise<void> {
  await window.atoolbox.updateUserPassword({ oldPassword: profileForm.oldPassword, newPassword: profileForm.newPassword })
  profileForm.oldPassword = ''
  profileForm.newPassword = ''
  setStatus('密码已修改')
}

/**
 * 保存设置。
 */
/** 已落盘并应用到窗口的透明度（预览松开后恢复到此值）。 */
const committedWindowOpacity = ref(96)

/**
 * 规范化窗口透明度百分比。
 */
function normalizeWindowOpacity(value: number): number {
  return Math.min(100, Math.max(30, Math.round(Number(value) || 96)))
}

/**
 * 拖动滑块时预览窗口透明度（不写设置）。
 */
async function previewWindowOpacity(value: number): Promise<void> {
  const nextValue = normalizeWindowOpacity(value)
  // 预览用透明度。
  settings.opacity = nextValue
  await window.atoolbox.previewWindowOpacity(nextValue)
}

/**
 * 松开滑块：窗口恢复为已保存透明度；表单草稿 settings.opacity 保持用户所选值。
 */
async function endWindowOpacityPreview(): Promise<void> {
  await window.atoolbox.previewWindowOpacity(committedWindowOpacity.value)
}

async function saveSettings(): Promise<void> {
  try {
    settings.opacity = normalizeWindowOpacity(settings.opacity)
    Object.assign(settings, await window.atoolbox.saveSettings({ ...settings }))
    committedWindowOpacity.value = normalizeWindowOpacity(settings.opacity)
    // 保存成功后更新已提交透明度基准。
    if (!settings.autoLaunch) {
      setStatus('设置已保存')
      return
    }
    const autoLaunchStatus = await window.atoolbox.getAutoLaunchStatus()
    // 保存后回读的系统开机自启状态。
    if (autoLaunchStatus.openAtLogin || autoLaunchStatus.executableWillLaunchAtLogin) {
      setStatus(autoLaunchStatus.isPackaged ? '设置已保存，开机自启已启用' : '设置已保存，开发模式开机自启已写入（打包版更稳定）')
      return
    }
    setStatus('设置已保存，但系统未确认开机自启，请检查启动项权限')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '设置保存失败')
  }
}

/**
 * 检查更新。
 */
async function checkUpdate(): Promise<void> {
  const result = await window.atoolbox.checkUpdate()
  // 更新检查结果。
  updateMessage.value = result.message + '（' + result.currentVersion + '）'
}

/**
 * 导出数据。
 */
async function exportData(): Promise<void> {
  const ok = await window.atoolbox.exportData()
  // 导出结果。
  if (ok) setStatus('数据已导出')
}

/**
 * 导入数据。
 */
async function importData(): Promise<void> {
  const data = await window.atoolbox.importData()
  // 导入后的数据。
  quickLinks.value = data.quickLinks
  clipboardItems.value = data.clipboard
  commands.value = data.commands
  plugins.value = data.plugins
  searchHistory.value = data.searchHistory
  recentLaunchers.value = data.recentLaunchers
  pinnedLaunchers.value = data.pinnedLaunchers
  Object.assign(settings, data.settings)
  committedWindowOpacity.value = normalizeWindowOpacity(settings.opacity)
  // 导入后同步透明度基准。
  setStatus('数据已导入')
}

/**
 * 读取当前 WebDAV 连接配置。
 */
function getWebDavConnectionSettings(): WebDavConnectionSettings {
  return { url: settings.webdavUrl, username: settings.webdavUsername, password: settings.webdavPassword, remotePath: settings.webdavRemotePath }
}

/**
 * 测试 WebDAV 连接和远程目录访问权限。
 */
async function testWebDav(): Promise<void> {
  if (isWebDavBusy.value) return
  isWebDavBusy.value = true
  webDavMessage.value = '正在连接 WebDAV...'
  try {
    const result = await window.atoolbox.testWebDavConnection(getWebDavConnectionSettings())
    // WebDAV 连接测试结果。
    webDavMessage.value = '连接正常：' + result.remotePath
  } catch (error) {
    webDavMessage.value = error instanceof Error ? error.message : 'WebDAV 连接失败'
  } finally {
    isWebDavBusy.value = false
  }
}

/**
 * 将当前应用数据压缩为 ZIP 并上传到 WebDAV。
 */
async function backupToWebDav(): Promise<void> {
  if (isWebDavBusy.value) return
  isWebDavBusy.value = true
  webDavMessage.value = '正在压缩并上传备份...'
  try {
    const result = await window.atoolbox.backupToWebDav(getWebDavConnectionSettings())
    // WebDAV 备份上传结果。
    webDavBackups.value = await window.atoolbox.listWebDavBackups(getWebDavConnectionSettings())
    selectedWebDavBackupPath.value = result.remotePath
    webDavMessage.value = `备份完成：${result.fileName}（${Math.max(1, Math.round(result.size / 1024))} KB）`
  } catch (error) {
    webDavMessage.value = error instanceof Error ? error.message : 'WebDAV 备份失败'
  } finally {
    isWebDavBusy.value = false
  }
}

/**
 * 读取 WebDAV 远程目录中的 ZIP 备份列表。
 */
async function loadWebDavBackups(): Promise<void> {
  if (isWebDavBusy.value) return
  isWebDavBusy.value = true
  webDavMessage.value = '正在读取 WebDAV 备份列表...'
  try {
    webDavBackups.value = await window.atoolbox.listWebDavBackups(getWebDavConnectionSettings())
    const selectedBackupExists = webDavBackups.value.some((item) => item.remotePath === selectedWebDavBackupPath.value)
    // 当前选择的备份是否仍存在。
    if (!selectedBackupExists) selectedWebDavBackupPath.value = webDavBackups.value[0]?.remotePath || ''
    webDavMessage.value = webDavBackups.value.length > 0 ? `已找到 ${webDavBackups.value.length} 个 ZIP 备份` : '远程目录中暂无 ZIP 备份'
  } catch (error) {
    webDavMessage.value = error instanceof Error ? error.message : '读取 WebDAV 备份列表失败'
  } finally {
    isWebDavBusy.value = false
  }
}

/**
 * 从当前选择的 WebDAV ZIP 备份还原应用数据。
 */
async function restoreSelectedWebDavBackup(): Promise<void> {
  if (isWebDavBusy.value || !selectedWebDavBackupPath.value) return
  const selectedBackup = webDavBackups.value.find((item) => item.remotePath === selectedWebDavBackupPath.value)
  // 当前选择的 WebDAV 备份。
  await window.atoolbox.holdWindowVisible()
  try {
    if (!window.confirm(`确定使用 ${selectedBackup?.fileName || '所选 ZIP 备份'} 覆盖当前应用数据吗？`)) return
    isWebDavBusy.value = true
    webDavMessage.value = '正在下载并还原 ZIP 备份...'
    try {
      await window.atoolbox.restoreWebDavBackup({ settings: getWebDavConnectionSettings(), remoteFilePath: selectedWebDavBackupPath.value })
      await loadData()
      await loadAuxiliaryData()
      webDavMessage.value = `还原完成：${selectedBackup?.fileName || selectedWebDavBackupPath.value}`
      setStatus(`ZIP 备份还原成功：${selectedBackup?.fileName || selectedWebDavBackupPath.value}`, 6000)
    } catch (error) {
      const restoreErrorMessage = error instanceof Error ? error.message : 'WebDAV ZIP 备份还原失败'
      // WebDAV ZIP 备份还原错误提示。
      webDavMessage.value = restoreErrorMessage
      setStatus(restoreErrorMessage, 6000)
    } finally {
      isWebDavBusy.value = false
    }
  } finally {
    await window.atoolbox.releaseWindowVisible()
  }
}

/**
 * 清空日志。
 */
async function clearLogs(): Promise<void> {
  logs.value = await window.atoolbox.clearLogs()
}

/**
 * 清空搜索历史。
 */
async function clearSearchHistory(): Promise<void> {
  searchHistory.value = await window.atoolbox.clearSearchHistory()
}

watch([() => recentLauncherTiles.value.length, activeView, hasSearchKeyword], async () => {
  await nextTick()
  updateRecentOverflow()
  scheduleAdaptiveWindowHeight()
})
watch([() => pinnedLauncherTiles.value.length, activeView, hasSearchKeyword, showPinnedSection], async () => {
  await nextTick()
  updatePinnedOverflow()
  scheduleAdaptiveWindowHeight()
})
watch([isRecentExpanded, isPinnedExpanded], () => {
  syncLauncherGridHeight(recentGridElement.value, isRecentExpanded.value)
  syncLauncherGridHeight(pinnedGridElement.value, isPinnedExpanded.value)
  scheduleAdaptiveWindowHeight()
})
watch([keyword, () => searchResults.value.length, () => recentLauncherTiles.value.length, () => pinnedLauncherTiles.value.length, activeView, personalCenterOpen], () => {
  if (!canNavigateLaunchers()) {
    selectedLauncherIndex.value = -1
    return
  }
  if (selectedLauncherIndex.value < 0) selectedLauncherIndex.value = getNavigableLauncherItems().length > 0 ? 0 : -1
  else syncSelectedLauncherIndex()
})
watch(activeView, handleShortcutRecordingViewChange)

onMounted(async () => {
  themeMediaQuery = window.matchMedia?.('(prefers-color-scheme: light)') || null
  if (themeMediaQuery) themeMediaQuery.addEventListener('change', syncSystemTheme)
  systemTheme.value = await window.atoolbox.getSystemTheme()
  removeSystemThemeChangedListener = window.atoolbox.onSystemThemeChanged((theme) => {
    systemTheme.value = theme
  })
  window.addEventListener('click', hideContextMenu)
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('resize', updateRecentOverflow)
  removeShortcutRecordingCapturedListener = window.atoolbox.onShortcutRecordingCaptured(handleShortcutRecordingCaptured)
  removeShortcutClipboardCandidateListener = window.atoolbox.onShortcutClipboardCandidate(handleShortcutClipboardCandidate)
  removeWindowHiddenListener = window.atoolbox.onWindowHidden(handleWindowHidden)
  removeWindowShownListener = window.atoolbox.onWindowShown(handleWindowShown)
  removeWindowFocusSearchListener = window.atoolbox.onWindowFocusSearch(handleWindowFocusSearch)
  await loadData()
  await loadAuxiliaryData()
  await nextTick()
  const workspaceElement = document.querySelector('.workspace')
  // 用于监听内容变化的工作区根元素。
  if (workspaceElement) {
    // 仅监听结构变化，忽略 characterData，避免输入文字时频繁改高度。
    workspaceMutationObserver = new MutationObserver(scheduleAdaptiveWindowHeight)
    workspaceMutationObserver.observe(workspaceElement, { childList: true, subtree: true, characterData: false })
  }
  updateRecentOverflow()
  scheduleAdaptiveWindowHeight()
  window.atoolbox.onClipboardChanged((items) => {
    clipboardItems.value = items
  })
})

onUnmounted(() => {
  if (isRecordingShortcut.value) void stopShortcutRecording()
  closeAvatarCrop()
  clearWindowSessionResetTimer()
  removeShortcutRecordingCapturedListener?.()
  removeShortcutRecordingCapturedListener = null
  removeShortcutClipboardCandidateListener?.()
  removeShortcutClipboardCandidateListener = null
  removeWindowHiddenListener?.()
  removeWindowHiddenListener = null
  removeWindowShownListener?.()
  removeWindowShownListener = null
  removeWindowFocusSearchListener?.()
  removeWindowFocusSearchListener = null
  removeSystemThemeChangedListener?.()
  removeSystemThemeChangedListener = null
  workspaceMutationObserver?.disconnect()
  workspaceMutationObserver = null
  if (adaptiveHeightTimer !== null) window.clearTimeout(adaptiveHeightTimer)
  adaptiveHeightTimer = null
  if (themeMediaQuery) themeMediaQuery.removeEventListener('change', syncSystemTheme)
  window.removeEventListener('click', hideContextMenu)
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('resize', updateRecentOverflow)
})
</script>

<template>
  <main class='app-shell' :class='themeClass'>
    <StatusToast :message='statusMessage' />
    <section class='workspace'
      :class='{ "personal-center-active": personalCenterOpen, "plugin-store-active": pluginStoreOpen, "plugin-active": isPluginsView() }'>
      <header v-if='!isPluginsView() && !pluginStoreOpen' class='titlebar'>
        <div class='search-box'>
          <Search :size='28' class='search-mark' />
          <input v-model='keyword' placeholder='搜索功能 / 粘贴文件、图片' @focus='openSearchView' />
          <span v-if='statusMessage' class='search-status'>{{ statusMessage }}</span>
          <button
            type='button'
            class='titlebar-store-button'
            title='插件商店'
            aria-label='插件商店'
            @click='openPluginStore'
          >
            <Store :size='20' :stroke-width='2.25' />
          </button>
          <AvatarCircleButton
            size='sm'
            :avatar-url='currentUser?.avatar'
            :title='currentUser ? (currentUser.nickname || currentUser.username) : "账号与设置"'
            :show-hover-mask='false'
            @click='switchView("settings")'
          />
        </div>
      </header>

      <section v-if='isSearchView()' class='panel'>
        <LauncherHomeBoard
          v-if='!hasSearchKeyword'
          :recent-tiles='recentLauncherTiles'
          :pinned-tiles='pinnedLauncherTiles'
          :show-pinned='showPinnedSection'
          :has-recent-overflow='hasRecentOverflow'
          :is-recent-expanded='isRecentExpanded'
          :recent-count='recentLaunchers.length'
          :has-pinned-overflow='hasPinnedOverflow'
          :is-pinned-expanded='isPinnedExpanded'
          :pinned-count='pinnedLauncherTiles.length'
          :selected-index='selectedLauncherIndex'
          @toggle-recent='toggleRecentExpanded'
          @toggle-pinned='togglePinnedExpanded'
          @run-tile='runLauncherTile'
          @context-menu='(event, tile) => showLauncherContextMenu(event, tile)'
          @set-recent-grid='(el) => { recentGridElement = el }'
          @set-pinned-grid='(el) => { pinnedGridElement = el }'
        />
        <SearchResultsGrid
          v-else
          :results='searchResults'
          :selected-index='selectedLauncherIndex'
          @run='runSearchResult'
          @contextmenu='(event, result) => showLauncherContextMenu(event, result)'
        />
      </section>

      <section v-else-if='isAppsView()' class='grid-page'>
        <div class='section-actions'><button @click='loadAuxiliaryData'>刷新应用</button></div>
        <div class='icon-result-grid'>
          <button v-for='(item, index) in filteredApplications' :key='item.id' class='icon-result-tile'
            :title='item.name'
            @click='openApplication(item.path)'
            @contextmenu.prevent.stop='showLauncherContextMenu($event, buildApplicationContextItem(item))'>
            <img v-if='item.icon' class='tile-image' :src='item.icon' alt='' draggable='false' decoding='async' />
            <span v-else class='tile-icon' :class='getLauncherTone(index)'>{{ getLauncherIcon(item.name) }}</span>
            <strong>{{ item.name }}</strong>
          </button>
          <div v-if='filteredApplications.length === 0' class='empty-state'>没有扫描到本机应用</div>
        </div>
      </section>

      <section v-else-if='isLinksView()' class='grid-page'>
        <form class='editor' @submit.prevent='saveLink'>
          <input v-model='linkForm.title' placeholder='标题' required />
          <input v-model='linkForm.url' placeholder='https://example.com' required />
          <input v-model='linkForm.keywords' placeholder='关键词' />
          <input v-model='linkForm.category' placeholder='分类' />
          <button type='submit'>保存</button>
        </form>
        <div class='card-grid'>
          <article v-for='item in filteredLinks' :key='item.id' class='item-card'>
            <strong>{{ item.title }}</strong>
            <small>{{ item.category }} · {{ item.openCount }} 次</small>
            <p>{{ item.url }}</p>
            <div class='row-actions'><button @click='openQuickLink(item.id)'>打开</button><button
                @click='editLink(item)'>编辑</button><button @click='deleteLink(item.id)'>删除</button></div>
          </article>
        </div>
      </section>

      <section v-else-if='isPluginsView()' class='plugin-page'
        :class='{ "encoding-page": selectedPlugin?.code === "encoding_assistant" || isSelectedRemoteVuePlugin() }'>
        <div v-if='selectedPlugin?.code === "encoding_assistant"' class='encoding-workspace'>
          <header class='encoding-workspace-head'>
            <div class='encoding-tabs'>
              <span class='encoding-parent-tab'>
                <CodeXml :size='18' />编码助手
              </span>
              <span class='encoding-current-tab'>{{ selectedEncodingOperation.label }}<button type='button'
                  title='关闭当前功能' @click='closeEncodingAssistant'>
                  <X :size='18' />
                </button></span>
            </div>
            <div class='encoding-head-actions'>
              <button type='button' title='更多'>
                <MoreVertical :size='22' />
              </button>
              <span class='encoding-brand-icon'>
                <CodeXml :size='28' />
              </span>
            </div>
          </header>
          <section class='encoding-input-panel'>
            <textarea v-model='pluginInput' :placeholder='selectedEncodingOperation.inputPlaceholder'
              @keydown.ctrl.enter.prevent='runPlugin'></textarea>
            <div class='encoding-panel-actions'><button type='button' @click='runPlugin'>执行转换</button></div>
          </section>
          <section class='encoding-result-panel'>
            <div class='encoding-result-head'><span>{{ selectedEncodingOperation.outputPlaceholder }}</span><button
                type='button' :disabled='!pluginOutput' @click='copyPluginOutput'>复制结果</button></div>
            <pre :class='{ empty: !pluginOutput }'>{{ pluginOutput || '结果将在这里显示' }}</pre>
          </section>
        </div>
        <RemotePluginHost
          v-else-if='isSelectedRemoteVuePlugin() && selectedPlugin'
          class='remote-plugin-page-host'
          :entry-url='selectedPlugin.entry || ""'
          :plugin-name='selectedPlugin.name'
          :config='selectedPlugin.config || {}'
          :initial-text='remotePluginSeedText'
        />
        <template v-else>
          <div class='plugin-list'>
            <button v-for='plugin in plugins' :key='plugin.code' class='plugin-button'
              :class='{ active: selectedPluginCode === plugin.code }' @click='selectedPluginCode = plugin.code'>
              <strong>{{ plugin.icon || '◆' }} {{ plugin.name }}</strong>
              <small>{{ plugin.description }}</small>
            </button>
            <button class='plugin-button import-plugin' @click='importPlugin'>导入本地插件</button>
          </div>
          <div class='plugin-runner' v-if='selectedPlugin'>
            <div class='runner-head'>
              <h2>{{ selectedPlugin.name }}</h2><span>{{ selectedPlugin.enabled ? '已启用' : '已禁用' }}</span>
            </div>
            <div class='plugin-meta'>
              <span>类型：{{ selectedPlugin.pluginType || 'builtin' }}</span>
              <span>版本：{{ selectedPlugin.version || '1.0.0' }}</span>
              <span>作者：{{ selectedPlugin.author || 'system' }}</span>
              <span v-if='selectedPlugin.entry'>入口：{{ selectedPlugin.entry }}</span>
            </div>
            <div v-if='!isSelectedPluginTrustedBuiltin()' class='trust-note'>本地或远程插件仅在你确认来源可信时启用；脚本命令默认不会自动执行。</div>
            <div class='permission-list'>
              <strong>权限声明</strong>
              <span v-if='!selectedPlugin.permissions || selectedPlugin.permissions.length === 0'>未声明额外权限</span>
              <span v-for='permission in selectedPlugin.permissions' :key='permission'>{{ permission }}</span>
            </div>
            <div class='runner-toggles'><button @click='togglePlugin(selectedPlugin.code)'>切换启用</button><button
                v-if='canDeleteSelectedPlugin()' @click='deletePlugin(selectedPlugin.code)'>删除</button></div>
            <textarea v-model='pluginInput' placeholder='输入要处理的内容'></textarea>
            <div class='row-actions'><button @click='runPlugin'>运行插件</button><button
                @click='copyPluginOutput'>复制输出</button></div>
            <textarea v-model='pluginConfigText' class='config-editor' placeholder='{}'></textarea>
            <button @click='savePluginConfig'>保存配置</button>
            <pre>{{ pluginOutput }}</pre>
          </div>
        </template>
      </section>

      <section v-else-if='isClipboardView()' class='grid-page'>
        <div class='section-actions'><button @click='clearClipboard'>清空剪贴板</button></div>
        <div class='result-list'>
          <article v-for='item in filteredClipboard' :key='item.id' class='list-card'>
            <p>{{ item.content }}</p>
            <small>{{ item.sourceApp }} · {{ item.createdAt }}</small>
            <div class='row-actions'><button @click='copyClipboardItem(item.content)'>复制</button><button
                @click='favoriteClipboard(item.id)'>{{ item.favorite ? '取消收藏' : '收藏' }}</button><button
                @click='deleteClipboard(item.id)'>删除</button></div>
          </article>
        </div>
      </section>

      <section v-else-if='isCommandsView()' class='grid-page'>
        <form class='editor' @submit.prevent='saveCommand'>
          <input v-model='commandForm.name' placeholder='命令名' required />
          <input v-model='commandForm.key' placeholder='触发词' required />
          <select v-model='commandForm.type'>
            <option value='open_url'>网页</option>
            <option value='open_path'>路径</option>
            <option value='open_app'>应用</option>
            <option value='open_file'>文件</option>
            <option value='script'>脚本</option>
          </select>
          <input v-model='commandForm.value' placeholder='动作值' required />
          <button type='submit'>保存</button>
        </form>
        <div class='card-grid'>
          <article v-for='item in filteredCommands' :key='item.id' class='item-card'>
            <strong>{{ item.name }}</strong>
            <small>{{ item.key }} · {{ item.type }} · {{ item.runCount }} 次</small>
            <p>{{ item.value }}</p>
            <div class='row-actions'><button @click='runCommand(item.id)'>执行</button><button
                @click='editCommand(item)'>编辑</button><button @click='deleteCommand(item.id)'>删除</button></div>
          </article>
        </div>
      </section>

      <section v-else-if='isLogsView()' class='grid-page'>
        <div class='section-actions'><button @click='clearSearchHistory'>清空搜索历史</button><button
            @click='clearLogs'>清空日志</button></div>
        <div class='result-list'>
          <article v-for='item in filteredLogs' :key='item.id' class='list-card'>
            <strong>{{ item.type }} · {{ item.target }}</strong>
            <p>{{ item.detail }}</p>
            <small>{{ item.createdAt }}</small>
          </article>
        </div>
      </section>

      <section v-if='personalCenterOpen' class='settings-modal settings-center-modal personal-center-page'
        :class='themeClass' aria-label='个人中心'>
        <header class='settings-modal-header personal-center-header'>
          <div><strong>个人中心</strong><span>{{ personalCenterView === 'account' ? '账号信息' : '偏好设置' }}</span></div>
          <button type='button' class='settings-modal-close personal-center-close' title='关闭'
            @click='closePersonalCenter'>
            <X :size='18' />
          </button>
        </header>

        <div class='settings-center-layout'>
          <aside class='settings-sidebar'>
            <button type='button' class='settings-sidebar-button' :class='{ active: personalCenterView === "account" }'
              @click='selectPersonalCenterView("account")'>
              <UserRound :size='19' /><span>我的账号</span>
            </button>
            <button type='button' class='settings-sidebar-button settings-sidebar-settings'
              :class='{ active: personalCenterView === "settings" }' @click='selectPersonalCenterView("settings")'>
              <SettingsIcon :size='19' /><span>设置</span>
            </button>
          </aside>

          <main class='settings-center-content'>
            <section v-if='personalCenterView === "account"' class='settings-view settings-account-view'>
              <header class='settings-view-header'>
                <h2>我的账号</h2>
                <p>{{ currentUser ? '管理本地账号资料和安全信息' : '登录后可安装插件并同步账号数据' }}</p>
              </header>
              <AccountAuthPanel
                v-if='!currentUser'
                :auth-mode='authMode'
                :auth-form='authForm'
                :auth-error='authError'
                :is-avatar-uploading='isAvatarUploading'
                @set-login='setLoginMode'
                @set-register='setRegisterMode'
                @submit='submitAuth'
                @pick-avatar='openAvatarPicker("register")'
              />
              <AccountProfilePanel
                v-else
                :current-user='currentUser'
                :profile-form='profileForm'
                :is-avatar-uploading='isAvatarUploading'
                @pick-avatar='openAvatarPicker("profile")'
                @save-profile='saveProfile'
                @save-password='savePassword'
                @logout='logout'
              />
            </section>

            <PreferencesPanel
              v-else
              :settings='settings'
              :is-recording-shortcut='isRecordingShortcut'
              :shortcut-label='formatShortcutLabel(settings.shortcut)'
              :update-message='updateMessage'
              :web-dav-message='webDavMessage'
              :is-web-dav-busy='isWebDavBusy'
              :web-dav-backups='webDavBackups'
              :selected-web-dav-backup-path='selectedWebDavBackupPath'
              @update:selected-web-dav-backup-path='selectedWebDavBackupPath = $event'
              @start-shortcut-recording='startShortcutRecording'
              @save-settings='saveSettings'
              @preview-opacity='previewWindowOpacity'
              @end-opacity-preview='endWindowOpacityPreview'
              @test-webdav='testWebDav'
              @backup-webdav='backupToWebDav'
              @refresh-webdav='loadWebDavBackups'
              @restore-webdav='restoreSelectedWebDavBackup'
              @export-data='exportData'
              @import-data='importData'
              @check-update='checkUpdate'
            />
          </main>
        </div>
      </section>

      <PluginStorePage
        :open='pluginStoreOpen'
        :theme-class='themeClass'
        :installed-plugins='plugins'
        @close='closePluginStore'
        @download='downloadOfficialPluginFromStore'
        @open-installed='openInstalledPluginFromStore'
        @uninstall='uninstallPluginFromStore'
      />

      <ContextMenuPanel
        :visible='contextMenu.visible'
        :style-object='contextMenuStyle'
        :item='contextMenu.item'
        :can-delete-recent='canDeleteContextRecent()'
        :is-pinned='isLauncherPinned(contextMenu.item)'
        :is-application='isContextApplication()'
        @delete-recent='deleteContextRecent'
        @toggle-pin='toggleContextPinned'
        @show-in-folder='showContextApplicationInFolder'
        @open-as-admin='openContextApplicationAsAdmin'
      />

      <input ref='avatarFileInput' class='avatar-file-input' type='file' accept='image/*' @change='handleAvatarFileChange' />

      <AvatarCropDialog
        :open='avatarCropOpen'
        :image-url='avatarCropImageUrl'
        :image-style='avatarCropImageStyle'
        :zoom='avatarCropZoom'
        :uploading='isAvatarUploading'
        @update:zoom='avatarCropZoom = $event'
        @close='closeAvatarCrop'
        @confirm='confirmAvatarCropUpload'
        @drag-start='startAvatarCropDrag'
        @drag-move='moveAvatarCropDrag'
        @drag-end='endAvatarCropDrag'
        @zoom-change='handleAvatarCropZoomChange'
      />
    </section>
  </main>
</template>
