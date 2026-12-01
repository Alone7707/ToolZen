<script setup lang='ts'>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { ArrowLeft, Code2, ExternalLink, HeartHandshake, FileText, LoaderCircle, MessageSquare, Search, Settings as SettingsIcon, Store, UserRound, X } from 'lucide-vue-next'
import StatusToast from './components/common/StatusToast.vue'
import AvatarCropDialog from './components/common/AvatarCropDialog.vue'
import AppUpdateProgressDialog from './components/common/AppUpdateProgressDialog.vue'
import ContextMenuPanel from './components/common/ContextMenuPanel.vue'
import ConfirmDialog from './components/common/ConfirmDialog.vue'
import LauncherHomeBoard from './components/launcher/LauncherHomeBoard.vue'
import SearchResultsGrid from './components/launcher/SearchResultsGrid.vue'
import AccountAuthPanel from './components/account/AccountAuthPanel.vue'
import AccountProfilePanel from './components/account/AccountProfilePanel.vue'
import DeveloperApplyPanel from './components/account/DeveloperApplyPanel.vue'
import DonationPanel from './components/account/DonationPanel.vue'
import FeedbackPanel from './components/account/FeedbackPanel.vue'
import PreferencesPanel from './components/settings/PreferencesPanel.vue'
import PluginStorePage from './components/plugins/PluginStorePage.vue'
import PluginFrameBar from './components/plugins/PluginFrameBar.vue'
import BuiltinPluginHost from './components/plugins/BuiltinPluginHost.vue'
import RemotePluginHost from './components/plugins/RemotePluginHost.vue'
import EncodingAssistantPlugin from './components/plugins/builtin/EncodingAssistantPlugin.vue'
import { createAuthForm, createProfileForm, useAvatarUpload } from './composables/useAvatarUpload'
import { useAsyncAction } from './composables/useAsyncAction'
import { useFeedbackShots } from './composables/useFeedbackShots'
import { useStatusToast } from './composables/useStatusToast'
import { useTitleBarStyle } from './composables/useTitleBarStyle'
import { useWindowDragSurface } from './composables/useWindowDragSurface'
// 插件会话持有：渲染层的隐藏重置计时必须认它，否则「隐藏但别卸载」挡不住。
import { isSessionHoldActive } from './utils/sessionHold'
// 插件推送注册表：插件与宿主在同一个渲染进程里，搜索时直接同步问它，不必走 IPC。
import { collectMainPushItems, hasMainPushProvider, notifyMainPushSelect } from './utils/mainPushRegistry'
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
  detectWebUrl,
  filterByKeyword,
  getApplicationItemKey,
  getEncodingOperationDefinition,
  getLauncherIcon,
  getLauncherTone,
  isEncodingLauncherItem,
  isEncodingOperation,
  matchKeyword,
  normalizeResultTitle
} from './utils/launcher'
import { PLUGIN_REDIRECT_EVENT, type PluginRedirectDetail } from './utils/pluginApi'
import { resolvePluginIconSource, handlePluginIconError } from './utils/pluginIcon'
import { formatReleaseNotesForPlainText } from './utils/releaseNotes'
import { detectEncodingOperation, encodingOperations, executeEncodingOperation } from './utils/encoding'
import { clearRemotePluginCache } from './utils/remotePlugins'
import { resolvePluginUpdate } from './utils/pluginUpdate'
import { getPluginFileEnterAction, hasPluginFileRules } from './utils/pluginFileMatches'

const windowQuery = new URLSearchParams(window.location.search)
// 本窗口的启动参数。

/**
 * 判断当前渲染窗口所属的桌面平台。
 */
function getRendererPlatform(): 'mac' | 'linux' | 'windows' {
  const platformIdentity = `${navigator.platform} ${navigator.userAgent}`.toLowerCase()
  // 浏览器暴露的平台标识。
  if (platformIdentity.includes('mac')) return 'mac'
  if (platformIdentity.includes('linux')) return 'linux'
  return 'windows'
}

/**
 * 返回当前平台的默认全局快捷键。
 */
function getPlatformDefaultShortcut(): string {
  const platform = getRendererPlatform()
  // 当前渲染窗口平台。
  if (platform === 'mac') return 'Alt+Space'
  if (platform === 'linux') return 'Control+Alt+Space'
  return 'CommandOrControl+Space'
}

/**
 * 本次渲染是不是「个人中心独立窗口」形态（?window=account）。
 *
 * 同一份 App.vue 兼两种形态：启动器形态照旧，独立窗口形态只留个人中心那一块。
 * 判定放在模块顶层——一个窗口从生到死都不会换形态，模板和逻辑都直接读这个常量。
 */
const isAccountWindow = windowQuery.get('window') === 'account'

/**
 * 独立窗口开窗时被指定停在哪个子页（分离时带上当前子页，收回时反向传一次）。
 */
function readInitialPersonalCenterView(): PersonalCenterView {
  const view = windowQuery.get('view')
  // URL 上带过来的子页名。
  return view === 'developer' || view === 'feedback' || view === 'donation' || view === 'settings' ? view : 'account'
}

/**
 * 把主进程给的子页名收敛成合法值（IPC 那头是 string）。
 */
function normalizePersonalCenterView(view: string): PersonalCenterView {
  return view === 'developer' || view === 'feedback' || view === 'donation' || view === 'settings' ? view : 'account'
}

const { statusMessage, setStatus } = useStatusToast()
// 全局状态提示。
const keyword = ref('')
// 全局搜索关键词。
const imageCandidate = ref('')
// 剪贴板 / 粘贴识别到的图片候选（data URL），供悬浮图片等声明 image 规则的插件使用。
const isImageCandidateLoading = ref(false)
// 粘贴图片是否正在读取或等待缩略图解码。
let imageCandidateReader: FileReader | null = null
// 当前图片读取器，用于重复粘贴或取消时中断上一轮读取。
let imageCandidateReadVersion = 0
// 图片读取版本号，防止旧读取结果覆盖最新一次粘贴。
let imageCandidateLoadingTimer = 0
// 剪贴板图片加载态的兜底定时器句柄。
const clipboardImageLoadingTimeoutMs = 8000
// 加载态兜底时长：主进程正常都会补一条状态事件，这里只是防止意外时一直转圈。
const clipboardFiles = ref<string[]>([])
// 剪贴板文件候选（绝对路径），供声明 matchType:'file' 或 file 指令的插件使用。
const clipboardFileMetadata = ref<Map<string, PluginFileEntry>>(new Map())
// 文件候选的真实类型与扩展名，防止把同名文件夹识别成文件。
let clipboardFileReadVersion = 0
// 当前候选读取版本，忽略已取消或被新候选替代的异步元数据。
const currentUser = ref<UserProfile | null>(null)
// 当前登录用户。
const activeView = ref<ViewKey>('search')
// 当前工作区视图。
const manualLauncherSelectionId = ref('')
// 方向键选中的启动项；为空时跟随当前列表的第一项。
const personalCenterOpen = ref(isAccountWindow)
// 个人中心全屏页面是否打开（独立窗口形态下它就是这个窗口的全部内容，恒为打开）。
const personalCenterView = ref<PersonalCenterView>(isAccountWindow ? readInitialPersonalCenterView() : 'account')
// 个人中心当前页面。
const pluginStoreOpen = ref(false)
// 插件商店独立全屏页面是否打开。
const authMode = ref<'login' | 'register'>('login')
// 当前认证模式。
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
  profileForm,
  currentUser,
  setStatus
})
// 头像上传与裁剪。
const {
  shotFileInput,
  shots: feedbackShots,
  isShotUploading: isFeedbackShotUploading,
  openShotPicker: openFeedbackShotPicker,
  handleShotFileChange: handleFeedbackShotFileChange,
  removeShot: removeFeedbackShot,
  resetShots: resetFeedbackShots
} = useFeedbackShots({ setStatus })
// 反馈截图的选择与上传。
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
const pluginUpdateFallbackTried = new Set<string>()
// 已经做过「入口失效 → 切商店最新版」兜底的尝试键（code@entry）。
// 没有它会出死循环：商店也拿不到时（离线），每次加载失败都再兜底一次，来回重试。
const builtinWorkspacePluginCodes = new Set(['json_toolbox', 'color_picker', 'float_image', 'ai_chat', 'ai_translate'])
// 使用独立内置组件工作区的官方插件编码。
const encodingOperation = ref<EncodingOperation>('base64_decode')
// 当前编码助手操作。
const pluginInput = ref('')
// 插件输入文本。
const pluginOutput = ref('')
// 插件输出文本。
const pluginConfigText = ref('{}')
// 插件配置编辑文本。
const remotePluginSeedText = ref('')
const remotePluginEnterAction = ref<PluginEnterAction | null>(null)
// 远程插件本次打开的进入动作（feature cmds 命中信息，供 onPluginEnter）。
// 打开远程插件时带入的剪贴板/搜索文本（粘贴自动格式化由插件自行处理）。
const remotePluginSubtitle = ref('')
// 三方插件用 api.setSubtitle 写在宿主标题栏上的当前功能名；换插件时清空。
const builtinWorkspaceSubtitles: Record<string, string> = { json_toolbox: '格式化与转换', color_picker: '屏幕取色', float_image: '图片置顶', ai_chat: '多模型对话', ai_translate: '多语言流式翻译' }
// 内置工作区插件的功能副标题：文案沿用它们各自撤掉的那条工具栏里的浅色标签。
const detachablePluginCodes = new Set(['encoding_assistant', 'json_toolbox', 'ai_chat', 'ai_translate'])
// 支持双击标题栏分离的官方插件；取色面板与悬浮图片本来就没有分离能力，双击不做事。
const applicationUpdateState = ref<AppUpdateState>({
  currentVersion: '',
  latestVersion: null,
  updateAvailable: false,
  notes: '',
  sizeBytes: 0,
  sha256: '',
  downloadUrl: null,
  publishedAt: null,
  message: '',
  checkedAt: '',
  upgradeRequired: false,
  upgradeReason: '',
  phase: 'idle',
  progress: 0,
  downloadedBytes: 0
})
// 主进程维护的应用更新状态。
const applicationUpdateConfirmOpen = ref(false)
// 手动检查发现新版本后的确认框状态。
const applicationUpdateManualCheckPending = ref(false)
// 手动点「检查更新」后到结果回来这段时间；静默检查不置位，免得开机时把启动器顶上来。
const applicationUpdatePending = ref(false)
// 手动检查查到新版本后是否还欠着一次处理：置位后主窗体按住失焦不隐藏，直到用户取消确认框 /
// 取消下载 / 改去浏览器下载，或者装完退出。静默检查不置位——每日后台查到的新版本不该让窗口
// 从此不再自动收起。进程重启后也不置位，此时红点还在，用户想看自然会去点。
const isWebDavBusy = ref(false)
// WebDAV 操作是否正在执行。
const webDavBackups = ref<WebDavBackupFile[]>([])
// WebDAV 远程 ZIP 备份列表。
const selectedWebDavBackupPath = ref('')
// 当前选择的 WebDAV 备份文件路径。
const isRecordingShortcut = ref(false)
// 快捷键录制状态。
const shortcutRecordingTarget = ref<'app' | 'color_picker'>('app')
// 这次录的是谁的快捷键：应用自己的呼出键（app），还是取色面板的全局取色快捷键。
/** 呼出后多久内把「无修饰键的裸主键」当成触发键泄漏（毫秒）。 */
const shortcutLeakGuardMs = 600
/** 泄漏防护的截止时间戳；0 表示当前不在防护期内。 */
let shortcutLeakGuardUntil = 0
const settings = reactive<Settings>({ shortcut: getPlatformDefaultShortcut(), colorPickerShortcut: '', theme: 'system', titleBarStyle: 'win', launcherLayout: 'grid', searchHistoryEnabled: true, maxSearchHistory: 100, opacity: 96, sessionResetSeconds: 30, autoLaunch: false, autoUpdate: true, floatBallEnabled: true, floatBallAutoStart: true, apiBaseUrl: import.meta.env.DEV ? 'http://localhost:15192' : 'https://api.toolzen.top', syncEnabled: false, serverToken: '', webdavUrl: '', webdavUsername: '', webdavPassword: '', webdavRemotePath: '/ToolZen/backups' })
// 应用设置。首屏占位值，主进程 loadData 后会被真实设置覆盖，这里也按环境区分免得闪一下错地址。
const defaultTitleBarStyle = ref<'mac' | 'win'>('win')
// 本机平台默认的标题栏风格。标题栏风格没有「跟随系统」这一档，恢复默认与选项标注都得靠它。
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
let removeShortcutClipboardImageCandidateListener: (() => void) | null = null
// 快捷键唤出剪贴板图片候选监听器清理函数。
let removeShortcutClipboardImageStateListener: (() => void) | null = null
// 快捷键唤出剪贴板图片读取状态监听器清理函数。
let removeShortcutClipboardFileCandidateListener: (() => void) | null = null
// 快捷键唤出剪贴板文件候选监听器清理函数。
let removeSystemThemeChangedListener: (() => void) | null = null
// 主进程系统主题变化事件清理方法。
let removeApplicationUpdateStateListener: (() => void) | null = null
// 主进程应用更新状态事件清理方法。
let removeWindowHiddenListener: (() => void) | null = null
// 主窗口隐藏事件清理方法。
let removeWindowShownListener: (() => void) | null = null
// 主窗口显示事件清理方法。
let removeApplicationsChangedListener: (() => void) | null = null
// 本机应用列表变更事件清理方法。
let removeApplicationIconsUpdatedListener: (() => void) | null = null
// 本机应用图标补齐事件清理方法。
let removeWindowSessionResetListener: (() => void) | null = null
// 显示前会话重置事件清理方法。
let removeWindowFocusSearchListener: (() => void) | null = null
// 主窗口请求聚焦搜索框事件清理方法。
let removeSessionExpiredListener: (() => void) | null = null
// 登录态失效事件清理方法。
let removeDevPluginsChangedListener: (() => void) | null = null
// 调试插件登记变化事件清理方法。
let removePluginOpenRequestListener: (() => void) | null = null
// 主进程要求打开某个插件的事件清理方法。
let removeAccountWindowMaximizedChangedListener: (() => void) | null = null
// 个人中心窗口最大化状态事件清理方法。
let removeAccountWindowChangedListener: (() => void) | null = null
// 个人中心窗口开关事件清理方法。
let removeAccountWindowViewRequestListener: (() => void) | null = null
// 个人中心窗口子页切换请求事件清理方法。
let removePersonalCenterOpenRequestListener: (() => void) | null = null
// 内嵌个人中心打开请求事件清理方法。
let removeAppDataChangedListener: (() => void) | null = null
// 本地数据跨窗口变更事件清理方法。
let removeFeedbackUnreadListener: (() => void) | null = null
// 反馈未读数推送事件清理方法。
let adaptiveHeightTimer: number | null = null
// 主窗口高度更新防抖定时器。
let pluginFrameLoadingTimer: number | null = null
// 插件页过场遮罩的兜底撤除定时器。
let adaptiveHeightInitialized = false
// 主窗口是否已完成首次无动画高度同步。
let workspaceMutationObserver: MutationObserver | null = null
// 工作区内容变化监听器。
let windowSessionResetTimer: number | null = null
// 隐藏后延迟重置界面状态的定时器。
const adaptiveWindowMinimumHeight = 140
// 普通工作区最小窗口高度（仅防止拖拽/空态过小，正常高度完全由内容决定）。
const settingsWindowMinimumHeight = 580
// 设置模态窗口打开时的最小窗口高度。
const pluginWindowHeight = 640
// 插件工作区固定窗口高度。
const pluginFrameLoadingTimeoutMs = 3000
// 过场遮罩的兜底上限。高度过渡最长 600ms，三方插件的模块加载没有上限，
// 超过这个时间就把遮罩撤掉、让插件自己那套加载/失败提示接手——遮罩绝不许卡在屏幕上。
const mainWindowMaximumHeight = 720
// 主窗口高度硬上限，需与主进程 mainWindowMaximumHeight 保持一致：
// 超出部分会被主进程直接裁掉，网格末行会被从标签中间切断。
const defaultSessionResetSeconds = 30
// 窗口隐藏后重置为初始状态的默认秒数。
const enabledPlugins = computed(() => plugins.value.filter((plugin) => plugin.enabled))
// 已启用插件。
const selectedPlugin = computed(() => plugins.value.find((plugin) => plugin.code === selectedPluginCode.value) || plugins.value[0])
// 当前插件。
const pluginWorkspaceRef = ref<{ requestDetach?: () => void } | null>(null)
// 当前插件工作区组件实例（编码助手 / 内置插件宿主 / 三方插件宿主同时只存在一个）：
// 标题栏双击分离时顺着它问插件「现在要带走什么」，载荷仍由插件自己组装。
const pluginFrameTitle = computed(() => {
  if (selectedPlugin.value?.code === 'encoding_assistant') return '编码助手'
  if (isSelectedBuiltinWorkspacePlugin() || isSelectedRemoteVuePlugin()) return selectedPlugin.value?.name || '插件'
  return '插件'
})
// 宿主标题栏上的插件名；落到旧插件管理页那一支时只写「插件」。
const pluginFrameIcon = computed(() => {
  if (selectedPlugin.value?.code === 'encoding_assistant') return encodingTileIcon()
  if (isSelectedBuiltinWorkspacePlugin() || isSelectedRemoteVuePlugin()) return pluginTileIcon(selectedPlugin.value)
  return pluginTileIcon(undefined, '插件')
})
// 宿主标题栏上的插件图标，与启动器磁贴、商店卡片共用同一套一体化图标。
const pluginFrameSubtitle = computed(() => {
  if (selectedPlugin.value?.code === 'encoding_assistant') return getEncodingDefinition(encodingOperation.value).label
  if (isSelectedBuiltinWorkspacePlugin()) return builtinWorkspaceSubtitles[selectedPlugin.value?.code || ''] || ''
  if (isSelectedRemoteVuePlugin()) return remotePluginSubtitle.value
  return ''
})
// 宿主标题栏上的当前功能名：官方插件由宿主给定，三方插件来自 api.setSubtitle。
const pluginFrameCanDetach = computed(() => {
  if (isSelectedRemoteVuePlugin()) return true
  const code = selectedPlugin.value?.code || ''
  // 当前插件编码。
  return (code === 'encoding_assistant' || isSelectedBuiltinWorkspacePlugin()) && detachablePluginCodes.has(code)
})
// 当前插件支不支持双击分离，与改动前「哪些插件的工具栏接了 dblclick」一一对应。
const pluginFrameHeightPending = ref(false)
// 进插件页后主窗口的高度过渡还没落地。
const pluginFrameContentPending = ref(false)
// 三方插件的远程模块还没出结果（加载成功或失败都算出了结果）。
const pluginFrameLoading = computed(() => pluginFrameHeightPending.value || pluginFrameContentPending.value)
// 进插件页时的过场遮罩。插件内容照旧立刻挂载、该拉的远程模块照旧在后台拉，只是先被这层
// 不透底的幕布盖住：主窗体从启动器高度长到 640 要走一段过渡，不盖住的话用户会先看见插件
// 按旧高度画一遍、再被窗口顶开，那一下很像界面坏了。
const pluginFrameLoadingMessage = ref('插件加载中…')
// 过场遮罩上的那行字。平时是「插件加载中…」，命中自动更新时改成「正在更新插件…」，
// 让用户知道这次多等的几百毫秒花在哪，而不是以为卡住了。
const filteredApplications = computed(() => filterByKeyword(applications.value, [keyword.value], (item) => [item.name, item.path, item.keywords]))
// 过滤后的本机应用。
const filteredLogs = computed(() => filterByKeyword(logs.value, [keyword.value], (item) => [item.type, item.target, item.detail]))
// 过滤后的日志。
const searchResults = computed<SearchResult[]>(() => buildSearchResults(keyword.value))
// 全局搜索结果。
const themeClass = computed(() => settings.theme === 'system' ? systemTheme.value : settings.theme)
// 实际渲染主题。
const { titleBarClass } = useTitleBarStyle()
// 自绘标题栏的风格类（mac / win）。启动器形态用不到它，但组合式函数只在 setup 里能注册收尾，
// 这里无条件调一次，代价只是主窗体多挂一个空转的监听。
const isAccountWindowMaximized = ref(false)
// 个人中心独立窗口自身是否已最大化：决定标题栏最大化按钮的图形与外壳圆角。
const accountWindowOpen = ref(false)
// 启动器侧：个人中心独立窗口是否活着。活着时点头像只把它叫到前面，不在启动器里再开一份。
const appShellClass = computed(() => isAccountWindow
  ? [themeClass.value, 'plugin-window-shell', 'account-window-shell', titleBarClass.value, { 'is-maximized': isAccountWindowMaximized.value }]
  : [themeClass.value])
// 根节点类名：独立窗口形态直接复用插件窗口那套「标题栏 + 内容」两行外壳。
const { handlers: personalCenterHeaderDrag, dragging: isPersonalCenterHeaderDragging } = useWindowDragSurface(() => !isAccountWindow)
// 个人中心顶栏在启动器里既要能拖窗口、又要接双击分离，只能走 JS 拖动通道：
// 换成 -webkit-app-region: drag 的话按下就被系统当成拖原生标题栏，DOM 侧收不到 dblclick。
const { handlers: accountWindowTitlebarDrag, dragging: isAccountWindowTitlebarDragging } = useWindowDragSurface(() => isAccountWindow)
// 个人中心独立窗口标题栏拖动事件与状态。
const localApplicationsByKey = computed(() => new Map(applications.value.map((item) => [getApplicationItemKey(item), item] as const)))
// 本机应用按启动项键建立的索引。
const visibleSearchHistory = computed(() => {
  const applicationPaths = new Set(applications.value.map((item) => item.path.trim().toLowerCase()))
  // 搜索历史的应用描述存的是启动入口路径。
  return searchHistory.value.filter((item) => item.resultType !== '应用' || applicationPaths.has(item.description.trim().toLowerCase()))
})
// 搜索中可展示的历史记录。
const recentLauncherTiles = computed<LauncherTile[]>(() => buildRecentLauncherTiles())
// 最近使用启动项。
const visiblePinnedLaunchers = computed(() => pinnedLaunchers.value.flatMap((item, sourceIndex) => {
  const launcher = resolveLocalLauncher(item)
  // 使用本机入口补全后的固定项。
  return launcher ? [{ launcher, sourceIndex }] : []
}).slice(0, 18))
// 可展示的固定项及它们在完整列表里的位置。
const pinnedLauncherTiles = computed<LauncherTile[]>(() => buildPinnedLauncherTiles())
// 固定启动项。
const showPinnedSection = computed(() => Boolean(currentUser.value && pinnedLauncherTiles.value.length > 0))
// 是否显示固定启动项。
const contextMenuStyle = computed(() => ({ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }))
// 右键菜单定位样式。
const hasSearchKeyword = computed(() => keyword.value.trim().length > 0)
// 是否正在搜索。
const hasApplicationUpdate = computed(() => applicationUpdateState.value.updateAvailable)
// 是否存在高于当前版本的新版本，用于两处红点。
const isApplicationUpdateRequired = computed(() => Boolean(applicationUpdateState.value.upgradeRequired))
// 当前版本是否已低于服务端要求的最低支持线：这时红点必须在，哪怕没有更高版本可装。
const hasPendingApplicationUpdate = computed(() => hasApplicationUpdate.value || isApplicationUpdateRequired.value)
// 「有需要用户处理的更新事项」：红点、菜单入口都用它，避免「必须升级」时反而不提示。
const isApplicationUpdateBusy = computed(() => applicationUpdateState.value.phase === 'checking' || applicationUpdateState.value.phase === 'downloading' || applicationUpdateState.value.phase === 'ready')
// 更新检查、下载或启动安装器是否正在进行。
const applicationUpdateDescription = computed(() => {
  const state = applicationUpdateState.value
  // 当前待确认的更新状态。
  const packageText = state.sizeBytes > 0 ? formatApplicationUpdateSize(state.sizeBytes) : '未知大小'
  // 安装包大小文案。
  const releaseNotes = formatReleaseNotesForPlainText(state.notes) || '暂无更新说明'
  // 当前目标版本的更新内容。Release 正文是 Markdown，而这里只能按 pre-wrap 直出，先拍平成纯文本。
  return `当前版本：${state.currentVersion || '未知'}\n目标版本：${state.latestVersion || '未知'}\n安装包：${packageText}\n\n更新内容：\n${releaseNotes}`
})
// 新版本确认框的版本信息、安装包大小与更新内容。
const applicationUpdateBrowserDownloadUrl = computed(() => {
  const downloadPath = applicationUpdateState.value.downloadUrl
  // 服务端返回的安装包相对或绝对地址。
  if (!downloadPath) return ''
  try {
    const baseUrl = new URL((settings.apiBaseUrl || 'https://api.toolzen.top').replace(/\/+$/, '') + '/')
    // 当前客户端使用的业务服务地址。
    const downloadUrl = new URL(downloadPath, baseUrl)
    // 可交给系统浏览器的完整安装包地址。
    return downloadUrl.protocol === 'http:' || downloadUrl.protocol === 'https:' ? downloadUrl.toString() : ''
  } catch {
    return ''
  }
})
// 下载弹窗中的浏览器备用下载地址。
const isApplicationUpdateDownloading = computed(() => applicationUpdateState.value.phase === 'downloading')
// 是否还处在可中断的下载阶段；校验与拉起安装器那一步撤不回来。
const applicationUpdateDownloadOpen = computed(() => isApplicationUpdateDownloading.value || applicationUpdateState.value.phase === 'ready')
// 下载进度弹窗是否显示。直接由主进程阶段推导而不另存一个 ref：会话重置、个人中心开合、
// 开发期热重载都不会让弹窗和真实下载状态错位，取消或失败后主进程一改阶段它自己就收了。
const applicationUpdateDownloadedText = computed(() => formatApplicationUpdateSize(applicationUpdateState.value.downloadedBytes))
// 已下载体积文案。
const applicationUpdateTotalText = computed(() => applicationUpdateState.value.sizeBytes > 0 ? formatApplicationUpdateSize(applicationUpdateState.value.sizeBytes) : '')
// 安装包总体积文案；服务端没给大小时留空，免得显示成「/ 未知」。
const applicationUpdateHoldsWindow = computed(() => personalCenterOpen.value && (applicationUpdateManualCheckPending.value || applicationUpdateConfirmOpen.value))
// 检查更新与确认框是否需要主窗体顶住失焦隐藏。下载阶段主进程自己占着锁，这里不管。
// 不看 phase === 'checking'：静默检查也是那个阶段，占锁会顺手把隐藏着的启动器唤出来。
// 必须带上 personalCenterOpen：检查更新按钮和确认框整段都挂在个人中心那层 v-if 里，个人中心一关
// 它们就不在屏幕上了，锁再占着就是纯漏。曾经漏过一次——从确认框直接点进插件商店，个人中心被关掉、
// 确认框连卸载都不通知，ref 留在 true，主窗体从此不再失焦隐藏、快捷键按下去只是把它收起来。
const shouldShowSearchResults = computed(() => hasSearchKeyword.value || hasImageCandidate.value || hasFileCandidate.value)
// 是否应该显示搜索结果网格：输入了关键词、有图片候选或有文件候选。
const isLauncherHome = computed(() => !personalCenterOpen.value && !pluginStoreOpen.value && activeView.value === 'search')
// 主窗体是否停在启动器主页面（搜索页）。快捷键唤出时要不要读剪贴板看的就是它：个人中心与插件商店都是
// 盖在搜索页上面的浮层，它们开着的时候用户看的是那一层，不算停在主页面。
const isAuthPage = computed(() => personalCenterOpen.value && personalCenterView.value === 'account' && !currentUser.value)
// 个人中心是不是停在登录 / 注册页。用户会切去密码管理器、邮箱里看一眼验证码，回来窗口不能已经没了。
const mainWindowBlurHold = computed(() => isAuthPage.value || applicationUpdatePending.value)
// 主窗体上有没有「用户正在办的事」：登录注册页，或查到新版本后还没装也没忽略的那段时间。
// 按住的是失焦不隐藏，不负责把窗口唤出来——这两件事都不该让隐藏着的启动器自己弹上屏幕。
const searchResultsTitle = computed(() => {
  if (hasSearchKeyword.value) return '搜索结果'
  if (hasImageCandidate.value && hasFileCandidate.value) return '剪贴板内容'
  if (hasFileCandidate.value) return '剪贴板文件'
  if (hasImageCandidate.value) return '剪贴板图片'
  return '搜索结果'
})
// 结果网格标题根据关键词与候选类型区分文件、图片及混合内容。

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
    action: () => openApplication(item.path, item.launchCommand, item.launchArgs)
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
    await openApplication(item.applicationPath, item.applicationLaunchCommand, item.applicationLaunchArgs)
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
  keyword.value = item.keyword || item.title
}

/**
 * 再次运行最近启动项。
 */
async function runRecentLauncher(item: RecentLauncher): Promise<void> {
  if (item.itemType === 'app' && item.applicationPath) {
    await openApplication(item.applicationPath, item.applicationLaunchCommand, item.applicationLaunchArgs)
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
 * 插件图标：图标与底色一体（字符烘焙渐变底，图片图标透明底）。
 * 商店卡片与所有插件入口共用同一实现。
 */
function pluginTileIcon(plugin?: PluginRecord, fallbackTitle = ''): string {
  return resolvePluginIconSource(plugin?.icon, plugin?.tone, fallbackTitle || plugin?.name || '', plugin?.code)
}

/**
 * 编码助手（内置插件）及其独立功能的统一图标。
 */
function encodingTileIcon(): string {
  const plugin = plugins.value.find((item) => item.code === 'encoding_assistant')
  // 内置编码助手记录。
  return resolvePluginIconSource(plugin?.icon || '<>', plugin?.tone || 'sky', '编码助手', 'encoding_assistant')
}

/**
 * 「打开网址」结果的统一图标。
 */
function webTileIcon(): string {
  return resolvePluginIconSource('🌐', 'sky', '网址')
}

/**
 * 启动项磁贴视觉：插件项用与商店完全相同的一体化图标（图标 + 底色烘焙在图片内）。
 * 图片型图标透明底原样使用，不再叠加 CSS 底色。
 */
function resolveLauncherTileVisual(item: { itemType: string; itemKey: string; title: string; icon?: string; pluginCode?: string }, index: number): { icon: string; iconUrl?: string; tone: string } {
  if (item.itemType === 'plugin') {
    if (isEncodingLauncherItem(item.itemKey)) {
      return { icon: getLauncherIcon(item.title), iconUrl: encodingTileIcon(), tone: 'sky' }
    }
    const pluginCode = (item.pluginCode || item.itemKey.replace('plugin:', '')).split('#')[0]
    // 磁贴对应的插件编码。
    const plugin = plugins.value.find((candidate) => candidate.code === pluginCode)
    // 已安装插件记录。
    if (plugin) {
      const tone = plugin.tone || getLauncherTone(index)
      // 插件主题色（旧记录回退轮换色）。
      return { icon: getLauncherIcon(item.title), iconUrl: resolvePluginIconSource(plugin.icon || item.icon, tone, item.title, plugin.code), tone }
    }
  }
  return { icon: getLauncherIcon(item.title), iconUrl: item.icon, tone: getLauncherTone(index) }
}

/**
 * 将应用记录匹配到当前设备的启动入口，保留其他类型的启动项。
 */
function resolveLocalLauncher<T extends RecentLauncher | PinnedLauncher>(item: T): T | undefined {
  if (item.itemType !== 'app') return item
  const application = localApplicationsByKey.value.get(item.itemKey)
  // 与记录对应的本机应用。
  if (!application) return undefined
  return {
    ...item,
    title: application.name,
    description: application.path,
    icon: application.icon || item.icon,
    applicationPath: application.path,
    targetPath: application.targetPath,
    applicationLaunchCommand: application.launchCommand,
    applicationLaunchArgs: application.launchArgs
  }
}

/**
 * 构建最近使用启动项磁贴。
 */
function buildRecentLauncherTiles(): LauncherTile[] {
  const launchers = recentLaunchers.value.map(resolveLocalLauncher).filter((item) => item !== undefined)
  // 能在本机使用的最近启动项。
  return launchers.map((item, index) => ({ id: 'recent-tile-' + item.id, itemKey: item.itemKey, itemType: item.itemType, title: item.title, detail: item.description, description: item.description, ...resolveLauncherTileVisual(item, index), applicationPath: item.applicationPath, targetPath: item.targetPath, applicationLaunchCommand: item.applicationLaunchCommand, applicationLaunchArgs: item.applicationLaunchArgs, action: () => runRecentLauncher(item) }))
}

/**
 * 构建固定启动项。
 */
function buildPinnedLauncherTiles(): LauncherTile[] {
  return visiblePinnedLaunchers.value.map(({ launcher: item }, index) => ({ id: 'pin-tile-' + item.id, itemKey: item.itemKey, itemType: item.itemType, title: item.title, detail: item.description, description: item.description, ...resolveLauncherTileVisual(item, index), keyword: item.keyword, applicationPath: item.applicationPath, targetPath: item.targetPath, applicationLaunchCommand: item.applicationLaunchCommand, applicationLaunchArgs: item.applicationLaunchArgs, action: () => runPinnedLauncher(item) }))
}

/**
 * 拖拽重排已固定启动项。
 *
 * 先改本地数组，松手那一帧就到位，持久化放后面慢慢走——主进程往返要是失败，
 * 再按原顺序复位。顺序写不进去总比界面先卡半拍强。
 */
function reorderPinnedLaunchers(payload: { fromIndex: number; toIndex: number }): void {
  const previous = pinnedLaunchers.value
  // 重排前的记录，写库失败时拿回这套顺序。
  const fromIndex = payload.fromIndex
  // 拖拽卡片的原下标。
  const toIndex = payload.toIndex
  // 目标下标（按卡片离场后的位置算）。
  const visibleSlots = visiblePinnedLaunchers.value.map(({ sourceIndex }) => sourceIndex)
  // 可拖动卡片在完整记录列表里的位置。
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= visibleSlots.length || toIndex >= visibleSlots.length) return
  const reorderedSlots = [...visibleSlots]
  // 拖拽后的可见记录次序。
  reorderedSlots.splice(toIndex, 0, reorderedSlots.splice(fromIndex, 1)[0])
  const next = [...previous]
  // 将可见记录放回原有槽位，隐藏记录留在原位。
  visibleSlots.forEach((slot, index) => { next[slot] = previous[reorderedSlots[index]] })
  pinnedLaunchers.value = next
  void persistPinnedLauncherOrder(previous, next)
}

/**
 * 把固定项的新顺序写进主进程。
 *
 * 传整份清单而不是一次位移：主进程照这份清单重排当前用户的记录，没点名的（理论上没有）
 * 排最后，其他账号的记录一个不动。回来的是什么就用什么，免得两端顺序各说各话。
 */
async function persistPinnedLauncherOrder(previous: PinnedLauncher[], next: PinnedLauncher[]): Promise<void> {
  try {
    pinnedLaunchers.value = await window.toolzen.reorderPinnedLaunchers(next.map((item) => item.itemKey))
  } catch (error) {
    pinnedLaunchers.value = previous
    setStatus(error instanceof Error ? error.message : '固定项顺序保存失败')
  }
}

/**
 * 运行启动器图标动作。
 */
async function runLauncherTile(tile: LauncherTile): Promise<void> {
  await tile.action()
}

/** 最近使用/已固定网格展开后最多显示的行数，超出则在网格内滚动。 */
const maxExpandedLauncherRows = 3
/** 列表排布展开后最多显示的行数。一行只有 46px，按图标网格那 3 行算只有 150px 上下，
 *  展开跟没展开差不多；10 行约 500px，正好用满窗口高度上限，再多的交给网格自身滚动。 */
const maxExpandedLauncherListRows = 10
/** 列表排布收起时显示的行数。图标网格收起是 1 行 8 列共 8 项，列表一行只装 1 项，
 *  同样收成 1 行就只剩一个条目，收起态给 5 行才有可比的信息量。 */
const collapsedLauncherListRows = 5
/** 图标网格收起时显示的行数。 */
const collapsedLauncherGridRows = 1

/**
 * 读取某个网格在当前排布下的收起行数与展开行数上限。
 * 判定看的是元素上的 .tile-grid-list，而不是 settings.launcherLayout：CSS 的列数、行高
 * 全跟着这个类走，读同一个来源才不会在切换那一拍按旧排布的行数量新排布的行高。
 */
function resolveLauncherRowCounts(gridElement: HTMLElement): { collapsedRows: number; maxExpandedRows: number } {
  if (gridElement.classList.contains('tile-grid-list')) return { collapsedRows: collapsedLauncherListRows, maxExpandedRows: maxExpandedLauncherListRows }
  return { collapsedRows: collapsedLauncherGridRows, maxExpandedRows: maxExpandedLauncherRows }
}
/** 网格高度过渡时长（毫秒），与 style.css 中的 transition 保持同一来源。 */
const launcherGridTransitionMs = 200
/** 网格高度过渡曲线。 */
const launcherGridTransitionEasing = 'cubic-bezier(0.23, 1, 0.32, 1)'
/** 收起态单行高度回退值，与 style.css 中 .recent-grid/.pinned-grid 的 max-height 对应。 */
const collapsedLauncherRowFallback = 95

/**
 * 主窗口当前实际可用的高度上限。
 * 主进程会再按屏幕工作区收一次口（min(mainWindowMaximumHeight, workArea - 32)），
 * 这里必须用同一个值算行数：只按 720 估算，在低分辨率/高缩放屏上会多放一行，
 * 窗口被主进程截到工作区高度，末行就从标签中间切断。
 */
function getAvailableWindowMaximumHeight(): number {
  const workAreaHeight = window.screen?.availHeight || 0
  // 当前屏幕工作区高度（DIP，与主进程 workArea.height 同一坐标系）。
  if (workAreaHeight <= 0) return mainWindowMaximumHeight
  return Math.max(adaptiveWindowMinimumHeight, Math.min(mainWindowMaximumHeight, workAreaHeight - 32))
}

/**
 * 计算网格展开时可用的行数上限。
 * 除了 maxExpandedLauncherRows，还要受主窗口高度上限约束：窗口高度是内容
 * 自适应的，但主进程有硬上限，超出会被直接裁掉，末行就会从标签中间被切断。
 * 因此这里把「网格之外的固定开销」（标题栏、section 标题行、板块间距、
 * padding，以及另一个同时展开的网格）先扣掉，再换算成还能放下几整行。
 */
function resolveExpandedRowLimit(gridElement: HTMLElement, rowHeight: number, rowGap: number): number {
  const maxRows = resolveLauncherRowCounts(gridElement).maxExpandedRows
  // 当前排布允许的行数上限。
  if (rowHeight <= 0) return maxRows
  const panelElement = document.querySelector<HTMLElement>('.workspace > .panel')
  // 工作区内容容器。
  const titlebarHeight = document.querySelector<HTMLElement>('.titlebar')?.getBoundingClientRect().height || 76
  // 标题与搜索区高度。
  if (!panelElement) return maxRows
  const panelBounds = panelElement.getBoundingClientRect()
  // 内容容器边界。
  const paddingBottom = Number.parseFloat(getComputedStyle(panelElement).paddingBottom) || 0
  // 内容容器底部内边距。
  const contentBottom = Array.from(panelElement.children)
    .filter((child): child is HTMLElement => child instanceof HTMLElement && getComputedStyle(child).position !== 'fixed')
    .reduce((maximumBottom, child) => Math.max(maximumBottom, child.getBoundingClientRect().bottom), panelBounds.top)
  // 当前所有内容的最底部坐标。
  const currentContentHeight = Math.ceil(contentBottom - panelBounds.top + paddingBottom)
  // 当前内容高度（含本网格当前可见高度）。
  const currentGridHeight = Math.round(gridElement.getBoundingClientRect().height)
  // 本网格当前占用高度。
  const overheadHeight = titlebarHeight + currentContentHeight - currentGridHeight + Math.round(getPendingLauncherGridDelta(gridElement))
  // 除本网格外的固定开销（另一个网格若正在过渡，按它的终点高度折算，
  // 否则会把中间帧当成开销，行数上限跟着抖）。
  const availableForGrid = getAvailableWindowMaximumHeight() - overheadHeight
  // 留给本网格的可用高度。
  const fittableRows = Math.floor((availableForGrid + rowGap) / (rowHeight + rowGap))
  // 可用高度能容纳的整行数。
  return Math.max(1, Math.min(maxRows, fittableRows))
}

/**
 * 读取 CSS 排布实际使用的列数，供网格裁剪和键盘导航共用。
 */
function getLauncherGridColumnCount(styles: CSSStyleDeclaration): number {
  return Math.max(1, styles.gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length)
}

/**
 * 读取网格收起/展开高度（不改写当前 max-height，避免打断过渡）。
 * 收起高度与展开高度都按整行算，行数由 resolveLauncherRowCounts 按当前排布给出
 * （图标网格 1 行 / 3 行，列表 5 行 / 10 行）。
 * 展开高度还要再受主窗口高度上限允许的行数约束，避免最后一行被窗口裁剪从标签中间切断；
 * 超出部分交给网格自身滚动。
 */
function measureLauncherGridHeights(gridElement: HTMLElement): { collapsed: number; expanded: number; collapsedCount: number; scrollable: boolean } {
  const firstTile = gridElement.querySelector<HTMLElement>('.launcher-tile')
  // 第一项图标。
  const styles = window.getComputedStyle(gridElement)
  // 网格样式。
  const collapsedFallback = Number.parseFloat(styles.maxHeight) || collapsedLauncherRowFallback
  // 收起高度回退值。
  if (!firstTile) return { collapsed: collapsedFallback, expanded: collapsedFallback, collapsedCount: 0, scrollable: false }
  const rowHeight = Math.ceil(firstTile.getBoundingClientRect().height)
  // 单行高度。
  const rowGap = Number.parseFloat(styles.rowGap) || 0
  // 行间距。
  // 完整高度按「行数 × 行高」算：网格是等宽等高的固定列，行数可由列数与项目数推出，
  // 不必再离屏克隆整个网格（克隆会重建所有 <img>，每次测量都要走一遍布局）。
  const columnCount = getLauncherGridColumnCount(styles)
  // 网格列数（computed 值已解析为具体像素列表）。
  const rowCount = Math.max(1, Math.ceil(gridElement.children.length / columnCount))
  // 内容实际占用行数。
  const rowCounts = resolveLauncherRowCounts(gridElement)
  // 当前排布的收起行数与展开行数上限。
  const wholeRowsHeight = (rows: number): number => rowHeight * rows + rowGap * (rows - 1)
  // N 整行的高度：行高 ×N + 行间距 ×(N-1)，保证收起与展开后都不出现半行。
  const fullHeight = wholeRowsHeight(rowCount)
  // 完整内容高度。
  // 收起行数不能超过实际行数：列表排布收起给 5 行，但只有 2 项时按 5 行留高度
  // 会在下面空出 3 行的白，收起态反而比内容还高。
  const collapsed = wholeRowsHeight(Math.min(rowCounts.collapsedRows, rowCount))
  // 收起高度。
  const collapsedCount = Math.min(gridElement.children.length, rowCounts.collapsedRows * columnCount)
  // 与收起高度对应的可交互图标数。
  const rowLimit = resolveExpandedRowLimit(gridElement, rowHeight, rowGap)
  // 受窗口高度上限约束后的行数上限。
  const maxExpanded = wholeRowsHeight(rowLimit)
  // 展开高度上限。
  const expanded = Math.min(Math.max(collapsed, fullHeight), Math.max(collapsed, maxExpanded))
  // 实际展开高度。收起行数可能比窗口能放下的行数还多（矮屏 + 列表排布），
  // 那时展开高度取收起高度，展开按钮由 hasOverflow 自己判掉。
  return { collapsed: Math.max(1, collapsed), expanded, collapsedCount, scrollable: fullHeight > Math.max(collapsed, maxExpanded) + 1 }
}

/**
 * 网格高度过渡的运行时状态。
 * 过去用三个 WeakMap 分别记「动画中集合 / 收尾定时器 / 目标高度」，三份状态要靠
 * 手工保持一致，任一处漏删都会让后续同步按旧目标写高度。这里合成一份，
 * 建立与结束各只有一个入口。
 */
interface LauncherGridMotion {
  /** 过渡终点高度。 */
  target: number
  /** 兜底收尾定时器，用于 transitionend 丢事件（元素被隐藏/移除）时收场。 */
  timer: number
  /** 解绑 transitionend 监听。 */
  detach: () => void
}

/** 正在播放高度过渡的网格及其终点，避免外部同步冲掉动画。 */
const launcherGridMotions = new WeakMap<HTMLElement, LauncherGridMotion>()

/**
 * 网格是否正在播放高度过渡。
 */
function isLauncherGridAnimating(gridElement: HTMLElement | null): boolean {
  return gridElement !== null && launcherGridMotions.has(gridElement)
}

/**
 * 结束网格高度过渡：解绑监听、清定时器、把高度落到终点。
 * settle 为 true 表示过渡自然播完，此时再校一次窗口高度——动画期间的被动同步
 * 是跳过的，期间若有内容变化需要在这里补上；正常情况下算出的高度与过渡开始时
 * 已经下发的那次相同，主进程会直接判定无需改动，不会出现第二段伸缩。
 */
function endLauncherGridMotion(gridElement: HTMLElement, settle: boolean): void {
  const motion = launcherGridMotions.get(gridElement)
  // 当前过渡状态。
  if (!motion) return
  launcherGridMotions.delete(gridElement)
  window.clearTimeout(motion.timer)
  motion.detach()
  gridElement.style.maxHeight = `${motion.target}px`
  if (settle) scheduleAdaptiveWindowHeight()
}

/**
 * 播放一次网格高度过渡。
 * 起点先用 transition:none 落地并强制回流，确保浏览器拿到的是真实起点：
 * 否则连续点击展开/收起时，新过渡会从上一段动画的中间值起跳，观感上时长被截短。
 */
function startLauncherGridMotion(gridElement: HTMLElement, fromHeight: number, toHeight: number): void {
  gridElement.style.transition = 'none'
  gridElement.style.maxHeight = `${fromHeight}px`
  void gridElement.offsetHeight
  // 读一次布局强制回流，让起点高度先提交。
  gridElement.style.transition = `max-height ${launcherGridTransitionMs}ms ${launcherGridTransitionEasing}`
  gridElement.style.maxHeight = `${toHeight}px`
  const handleTransitionEnd = (event: TransitionEvent): void => {
    if (event.target !== gridElement || event.propertyName !== 'max-height') return
    endLauncherGridMotion(gridElement, true)
  }
  gridElement.addEventListener('transitionend', handleTransitionEnd)
  launcherGridMotions.set(gridElement, {
    target: toHeight,
    timer: window.setTimeout(() => endLauncherGridMotion(gridElement, true), launcherGridTransitionMs + 60),
    detach: () => gridElement.removeEventListener('transitionend', handleTransitionEnd)
  })
}

/**
 * 计算网格此刻应有的高度与滚动状态。
 * 返回 null 表示网格当前不可见（如个人中心/商店页把主页 display:none），
 * 此时测量到的高度全是 0，写入会把网格压成 1px。
 */
function resolveLauncherGridState(gridElement: HTMLElement, expanded: boolean): { height: number; hasOverflow: boolean; collapsedCount: number; scrollable: boolean } | null {
  if (gridElement.getBoundingClientRect().width < 1) return null
  const heights = measureLauncherGridHeights(gridElement)
  // 收起/展开高度。
  const hasOverflow = heights.expanded > heights.collapsed + 1
  // 是否超过一行。
  const shouldExpand = expanded && hasOverflow
  // 是否真的需要展开。
  return { height: shouldExpand ? heights.expanded : heights.collapsed, hasOverflow, collapsedCount: heights.collapsedCount, scrollable: shouldExpand && heights.scrollable }
}

/**
 * 同步网格 max-height，并汇报是否溢出。
 * animate=false 直接落地（内容变化、初始化、隐藏页恢复），必须显式关掉过渡，
 * 否则会连带播一段没人等待的动画；animate=true 播放一次过渡，
 * 窗口高度由调用方在同一帧按终点一次调到位。
 */
function syncLauncherGridHeight(section: LauncherGridSection, animate = false): boolean | null {
  const gridElement = section.element.value
  // 需要同步窗口高度的网格。
  if (!gridElement) return null
  const state = resolveLauncherGridState(gridElement, section.expanded.value)
  // 目标高度与滚动状态。
  if (!state) return null
  section.collapsedCount.value = state.collapsedCount
  if (!animate && isLauncherGridAnimating(gridElement)) return state.hasOverflow
  // 过渡中的被动同步只汇报溢出状态，不打断正在播放的动画。
  const fromHeight = Math.max(1, Math.round(gridElement.getBoundingClientRect().height) || state.height)
  // 过渡起点：当前可见高度。必须在结束上一段过渡之前量——endLauncherGridMotion
  // 会把 max-height 落到上一段的终点，量晚了起点就变成上一段终点，
  // 连续点击展开/收起时会先瞬跳到完整高度再往回收。
  endLauncherGridMotion(gridElement, false)
  // 展开且内容超过行数上限时才允许滚动；收起态始终裁剪。
  gridElement.classList.toggle('scrollable', state.scrollable)
  if (!state.scrollable) gridElement.scrollTop = 0
  // 收起前把滚动位置归零，否则裁剪后露出的是中间某行而不是第一行。
  if (!animate || Math.abs(fromHeight - state.height) < 2) {
    gridElement.style.transition = 'none'
    gridElement.style.maxHeight = `${state.height}px`
    return state.hasOverflow
  }
  startLauncherGridMotion(gridElement, fromHeight, state.height)
  return state.hasOverflow
}

/**
 * 最近使用/已固定两个网格的展开状态描述，用于共用同一套同步逻辑。
 */
interface LauncherGridSection {
  /** 网格 DOM 引用。 */
  element: Ref<HTMLElement | null>
  /** 是否展开。 */
  expanded: Ref<boolean>
  /** 是否超过一行（决定展开按钮是否可用）。 */
  hasOverflow: Ref<boolean>
  /** 收起时可交互的图标数。 */
  collapsedCount: Ref<number>
  /** 下一次展开状态变化是否跳过动画，由会话重置等非交互场景置位。 */
  skipNextAnimation: boolean
}

/** 最近使用网格。 */
const recentGridSection: LauncherGridSection = { element: recentGridElement, expanded: isRecentExpanded, hasOverflow: hasRecentOverflow, collapsedCount: ref(0), skipNextAnimation: false }
/** 已固定网格。 */
const pinnedGridSection: LauncherGridSection = { element: pinnedGridElement, expanded: isPinnedExpanded, hasOverflow: hasPinnedOverflow, collapsedCount: ref(0), skipNextAnimation: false }
/** 全部需要跟随内容/窗口变化同步高度的网格。 */
const launcherGridSections: LauncherGridSection[] = [recentGridSection, pinnedGridSection]

/**
 * 根据实际网格高度更新溢出状态并回写当前高度（不播放动画）。
 */
function updateLauncherOverflow(section: LauncherGridSection): void {
  const grid = section.element.value
  // 目标网格。
  if (isLauncherGridAnimating(grid)) return
  const hasOverflow = syncLauncherGridHeight(section)
  // 是否超过一行（null 表示网格不可见，保持现状）。
  if (hasOverflow === null) return
  section.hasOverflow.value = hasOverflow
  if (!hasOverflow && section.expanded.value) {
    section.skipNextAnimation = true
    // 内容缩到一行以内导致的自动收起：高度已经落地，不需要再补一段动画。
    section.expanded.value = false
  }
}

/**
 * 记录最近使用网格元素，并在子组件模板引用完成后刷新溢出状态。
 */
function handleRecentGridElement(element: HTMLElement | null): void {
  recentGridElement.value = element
  if (!element) return
  void nextTick(() => {
    if (recentGridElement.value !== element) return
    updateLauncherOverflow(recentGridSection)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (recentGridElement.value === element) updateLauncherOverflow(recentGridSection)
      })
    })
  })
}

/**
 * 记录已固定网格元素，并在子组件模板引用完成后刷新溢出状态。
 */
function handlePinnedGridElement(element: HTMLElement | null): void {
  pinnedGridElement.value = element
  if (!element) return
  void nextTick(() => {
    if (pinnedGridElement.value !== element) return
    updateLauncherOverflow(pinnedGridSection)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (pinnedGridElement.value === element) updateLauncherOverflow(pinnedGridSection)
      })
    })
  })
}

/**
 * 切换网格展开状态。只翻转状态，动画交给 expanded 的 watch 统一播放，
 * 避免这里和 watch 各触发一次过渡导致动画被重启。
 */
function toggleLauncherExpanded(section: LauncherGridSection): void {
  if (!section.hasOverflow.value) return
  section.expanded.value = !section.expanded.value
}

/**
 * 同步全部网格溢出状态（内容变化、窗口尺寸变化时调用）。
 */
function updateAllLauncherOverflow(): void {
  launcherGridSections.forEach(updateLauncherOverflow)
}

/**
 * 收起全部网格（会话重置、启动应用后回到搜索态）。
 * 这些场景窗口正要隐藏或刚切过视图，播动画没有意义，
 * 只会让紧随其后的窗口高度同步量到中间帧。
 */
function collapseAllLauncherGrids(): void {
  launcherGridSections.forEach((section) => {
    if (!section.expanded.value) return
    section.skipNextAnimation = true
    section.expanded.value = false
  })
}

/**
 * 过渡中的网格「终点高度 − 当前高度」之和（带符号，可为负）。
 * 网格过渡期间窗口高度同步在刚起步时执行，直接量到的必然是中间帧：
 * 展开时窗口偏矮会切掉末行；收起时窗口偏高，于是先缩到一个比一行高二十来像素的
 * 高度、等动画结束再缩一次。两个方向都按终点折算，窗口高度才会一次到位。
 * excludedGrid 用于排除调用方自身（算行数上限时只关心别的网格造成的开销）。
 */
function getPendingLauncherGridDelta(excludedGrid?: HTMLElement): number {
  return launcherGridSections.reduce((delta, section) => {
    const grid = section.element.value
    // 目标网格。
    if (!grid || grid === excludedGrid) return delta
    const motion = launcherGridMotions.get(grid)
    // 过渡状态（未在过渡中则为 undefined）。
    if (!motion) return delta
    return delta + (motion.target - grid.getBoundingClientRect().height)
  }, 0)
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
  return { itemKey: item.itemKey, itemType: item.itemType, title: item.title, description: item.description, icon: item.iconUrl, keyword: item.keyword, applicationPath: item.applicationPath, targetPath: item.targetPath, applicationLaunchCommand: item.applicationLaunchCommand, applicationLaunchArgs: item.applicationLaunchArgs }
}

/**
 * 暂停当前全局快捷键并开始录制。
 */
async function startShortcutRecording(target: 'app' | 'color_picker' = 'app'): Promise<void> {
  if (isRecordingShortcut.value) return
  shortcutRecordingTarget.value = target
  isRecordingShortcut.value = true
  try {
    const suspended = await window.toolzen.suspendGlobalShortcut()
    // 全局快捷键是否已暂停。
    if (!suspended) throw new Error('默认快捷键已被系统或其他应用占用')
    setStatus('请按下快捷键组合，Esc 取消')
  } catch (error) {
    isRecordingShortcut.value = false
    shortcutRecordingTarget.value = 'app'
    await window.toolzen.resumeGlobalShortcut()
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
  shortcutRecordingTarget.value = 'app'
  if (wasRecording) await window.toolzen.resumeGlobalShortcut()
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
  const isMac = getRendererPlatform() === 'mac'
  // 是否使用 macOS 键盘符号显示。
  const labels: Record<string, string> = isMac
    ? { CommandOrControl: '⌘', Command: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' }
    : { CommandOrControl: 'Ctrl', Command: 'Meta', Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Super: 'Win' }
  // Electron 修饰键到界面文案的映射。
  return shortcut.split('+').map((part) => labels[part] || part).join('+')
}

/**
 * 判断这次键盘事件是不是「应用自己的全局唤起键泄漏进来的」。
 *
 * **为什么需要这个。** 这条路径在 Linux 上由 xdg-desktop-portal 接管（见 portalShortcut.ts），
 * 而 portal 绑成功之后代码会**主动摘掉 X11 的 grab**，免得 X11 焦点在时两个来源各触发一次。
 * 代价是：触发键不再被 X 层吃掉，会照常投递给刚拿到焦点的窗口。
 * 于是「按住 Ctrl+Alt+Space 呼出」时，主键 space 的**自动重复**（按住不放内核会连发）一路灌进
 * 搜索框，表现成「一呼出就无限输入空格」——换成 Ctrl+Shift+J 就是无限 J。
 *
 * **判据不能只看修饰键。** 实测（uinput 合成按键 + 在渲染层挂捕获探针）泄漏进来的事件长这样：
 * `{"key":" ","ctrl":false,"alt":false,"shift":false,"repeat":true}`——修饰键在窗口拿到焦点
 * **之前**就已经按下了，等按键开始往窗口里投递时修饰键状态全是 false。
 * 所以只认两件事：主键与配置一致、且没有任何修饰键按下。在这个前提下，
 * 「自动重复」一定是触发键按住不放造成的；首次那一下则靠呼出后的短时间窗兜住。
 *
 * 命中后把时间窗续期，于是「一直按住」期间会一直被挡住，松开后窗口自然过期；
 * 用户随后正常敲键盘（有修饰键、或不在窗口内）不受影响。
 *
 * **只在 Linux 上生效。** 这条泄漏是 portal 路径独有的：Windows 的 `RegisterHotKey`、
 * macOS 的 Carbon hotkey 都会在系统层把触发键吃掉，按键根本到不了窗口，
 * 不存在这个问题。别把这份「吞掉主键」的逻辑带到那两个平台上。
 */
function isAppGlobalShortcutEvent(event: KeyboardEvent): boolean {
  if (getRendererPlatform() !== 'linux') return false
  const configured = settings.shortcut
  if (!configured) return false
  const parts = configured.split('+').map((part) => part.trim()).filter(Boolean)
  const configuredKey = (parts[parts.length - 1] || '').toLowerCase()
  if (!configuredKey) return false
  if (normalizeShortcutKey(event).toLowerCase() !== configuredKey) return false
  // 有修饰键按下的不是这条路径（泄漏事件里修饰键状态已丢）。
  if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return false
  // 按住触发键时内核连发的那一串：主键的自动重复。
  if (event.repeat) {
    shortcutLeakGuardUntil = Date.now() + shortcutLeakGuardMs
    return true
  }
  // 首次泄漏：窗口刚呼出的一小段窗口内出现的裸主键。
  if (Date.now() >= shortcutLeakGuardUntil) return false
  shortcutLeakGuardUntil = Date.now() + shortcutLeakGuardMs
  return true
}

/**
 * 从键盘事件生成 Electron 快捷键。
 */
function buildShortcutFromEvent(event: KeyboardEvent): string {
  const modifiers: string[] = []
  // 快捷键修饰键列表。
  const isMac = getRendererPlatform() === 'mac'
  // 是否按 macOS 修饰键语义记录。
  if (event.ctrlKey) modifiers.push('Control')
  if (event.metaKey) modifiers.push(isMac ? 'Command' : 'Super')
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
    const modifierHint = getRendererPlatform() === 'mac' ? 'Command、Control、Option、Shift' : 'Ctrl、Alt、Shift'
    // 当前平台的修饰键提示。
    setStatus(`请使用 ${modifierHint} 或功能键组合`)
    return
  }
  await saveRecordedShortcut(shortcut)
}

/**
 * 保存录制得到的快捷键并恢复全局监听。
 */
async function saveRecordedShortcut(shortcut: string): Promise<void> {
  if (shortcutRecordingTarget.value === 'color_picker') {
    await saveColorPickerShortcut(shortcut)
    return
  }
  const previousShortcut = settings.shortcut
  // 保存前的快捷键，用于注册失败时恢复。
  settings.shortcut = shortcut
  isRecordingShortcut.value = false
  try {
    await saveSettings()
    setStatus('快捷键已生效：' + formatShortcutLabel(shortcut))
  } catch (error) {
    settings.shortcut = previousShortcut
    await window.toolzen.resumeGlobalShortcut()
    setStatus(error instanceof Error ? error.message : '快捷键保存失败')
  }
}

/**
 * 保存取色面板录制的全局取色快捷键。
 *
 * 登记由主进程按设置来做，登记不上时它会整份回滚并抛出可读原因，这里只负责把本地设置还原。
 */
async function saveColorPickerShortcut(shortcut: string): Promise<void> {
  const previousShortcut = settings.colorPickerShortcut
  // 保存前的取色快捷键，用于注册失败时恢复。
  settings.colorPickerShortcut = shortcut
  isRecordingShortcut.value = false
  shortcutRecordingTarget.value = 'app'
  try {
    await saveSettings()
    setStatus('取色快捷键已生效：' + formatShortcutLabel(shortcut))
  } catch (error) {
    settings.colorPickerShortcut = previousShortcut
    await window.toolzen.resumeGlobalShortcut()
    setStatus(error instanceof Error ? error.message : '取色快捷键保存失败')
  }
}

/**
 * 清除取色面板的全局取色快捷键。
 */
async function clearColorPickerShortcut(): Promise<void> {
  if (!settings.colorPickerShortcut) return
  const previousShortcut = settings.colorPickerShortcut
  // 清除前的取色快捷键，用于失败时恢复。
  settings.colorPickerShortcut = ''
  try {
    await saveSettings()
    setStatus('已取消取色快捷键')
  } catch (error) {
    settings.colorPickerShortcut = previousShortcut
    setStatus(error instanceof Error ? error.message : '取色快捷键取消失败')
  }
}

/**
 * 处理主进程捕获到的系统级快捷键。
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
  pinnedLaunchers.value = await window.toolzen.togglePinnedLauncher(toPinnedLauncherPayload(item))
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
  recentLaunchers.value = await window.toolzen.deleteRecentLauncher(recentItem.id)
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
  await window.toolzen.showApplicationInFolder(applicationPath)
  hideContextMenu()
}

/**
 * 以管理员身份打开右键目标。
 */
async function openContextApplicationAsAdmin(): Promise<void> {
  const applicationPath = contextMenu.item?.applicationPath
  // 本机应用路径。
  if (!applicationPath) return
  await window.toolzen.openApplicationAsAdmin({ path: applicationPath, launchCommand: contextMenu.item?.applicationLaunchCommand, launchArgs: contextMenu.item?.applicationLaunchArgs })
  resetSearchAfterApplicationLaunch()
  await recordApplicationLaunch(applicationPath, contextMenu.item?.applicationLaunchCommand, contextMenu.item?.applicationLaunchArgs)
  setStatus('已请求管理员身份打开')
  hideContextMenu()
}

type LauncherNavItem = {
  id: string
  activate: () => Promise<void> | void
}
// 键盘可以执行的启动项。

type LauncherNavGroup = {
  items: LauncherNavItem[]
  getGrid: () => HTMLElement | null
}
// 同一个网格中的启动项，换区时从新的一行开始计算。

const recentNavigableCount = computed(() => isRecentExpanded.value ? recentLauncherTiles.value.length : recentGridSection.collapsedCount.value)
// 最近使用区允许操作的图标数。
const pinnedNavigableCount = computed(() => isPinnedExpanded.value ? pinnedLauncherTiles.value.length : pinnedGridSection.collapsedCount.value)
// 固定区允许操作的图标数。

/**
 * 当前是否处于可键盘导航的主搜索页。
 */
function canNavigateLaunchers(): boolean {
  return !isAccountWindow && !personalCenterOpen.value && !pluginStoreOpen.value && isSearchView()
}

const navigableLauncherGroups = computed<LauncherNavGroup[]>(() => {
  if (!canNavigateLaunchers()) return []
  if (shouldShowSearchResults.value) {
    return [{
      items: searchResults.value.map((result) => ({ id: result.id, activate: () => runSearchResult(result) })),
      getGrid: () => document.querySelector<HTMLElement>('.search-results-panel .icon-result-grid')
    }]
  }
  return [
    {
      items: recentLauncherTiles.value.slice(0, recentNavigableCount.value).map((tile) => ({ id: tile.id, activate: () => runLauncherTile(tile) })),
      getGrid: () => recentGridElement.value
    },
    {
      items: showPinnedSection.value
        ? pinnedLauncherTiles.value.slice(0, pinnedNavigableCount.value).map((tile) => ({ id: tile.id, activate: () => runLauncherTile(tile) }))
        : [],
      getGrid: () => pinnedGridElement.value
    }
  ]
})
// 各区的实际导航范围；展开时允许滚动到后续行。

const navigableLauncherItems = computed(() => navigableLauncherGroups.value.flatMap((group) => group.items))
// 当前可执行的启动项，供回车和预选状态同步使用。
const selectedLauncher = computed(() => {
  const items = navigableLauncherItems.value
  // 按当前显示顺序排列的可导航项。
  return items.find((item) => item.id === manualLauncherSelectionId.value) ?? items[0]
})
// 优先使用有效的手动选择，否则实时跟随首项。
const selectedLauncherId = computed(() => selectedLauncher.value?.id ?? '')
// 与回车动作对应的框选标识。

/**
 * 按各区实际列数分行，避免固定区被拼进最近使用的最后一行。
 */
function getLauncherNavigationRows(): LauncherNavItem[][] {
  const rows: LauncherNavItem[][] = []
  // 从上到下排列的可导航行。
  for (const group of navigableLauncherGroups.value) {
    if (group.items.length === 0) continue
    const grid = group.getGrid()
    // 当前区对应的网格。
    const columns = grid ? getLauncherGridColumnCount(window.getComputedStyle(grid)) : 1
    // 当前排布下每行容纳的启动项数。
    for (let index = 0; index < group.items.length; index += columns) {
      rows.push(group.items.slice(index, index + columns))
    }
  }
  return rows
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
 * 左右在行内环绕，上下沿当前列移动，只经过当前可操作的启动项。
 */
function moveLauncherSelectionByArrow(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
  const rows = getLauncherNavigationRows()
  // 界面上可以导航的行。
  if (!rows.length) return
  const row = rows.find((items) => items.some((item) => item.id === selectedLauncherId.value)) || rows[0]
  // 当前行；原选中项不在范围内时回到第一行。
  const column = Math.max(0, row.findIndex((item) => item.id === selectedLauncherId.value))
  // 当前选中项的列号。
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  // 是否在行内移动。
  const candidates = horizontal ? row : rows.flatMap((items) => items[column] ? [items[column]] : [])
  // 按本次移动轴排列的候选项。
  const position = Math.max(0, candidates.indexOf(row[column]))
  // 当前项在该轴上的位置。
  const delta = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1
  // 移动方向。
  manualLauncherSelectionId.value = candidates[(position + delta + candidates.length) % candidates.length].id
  ensureSelectedLauncherVisible()
}

/**
 * 回车打开当前框选的启动项。
 */
async function activateSelectedLauncher(): Promise<void> {
  await selectedLauncher.value?.activate()
}

/**
 * 收起、换视图或候选变化后清除已不可操作的手动选择。
 */
function syncSelectedLauncher(): void {
  const selectedId = manualLauncherSelectionId.value
  // 本次要检查的手动选中项标识。
  if (selectedId && !navigableLauncherItems.value.some((item) => item.id === selectedId)) {
    manualLauncherSelectionId.value = ''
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
  // 应用自己的全局唤起键不该被当成输入内容（按住时它会被内核连发，一路灌进搜索框）。
  if (isAppGlobalShortcutEvent(event)) {
    event.preventDefault()
    return
  }
  if (navigableLauncherItems.value.length > 0) {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      moveLauncherSelectionByArrow(event.key)
      return
    }
    if (event.key === 'Enter' && !event.isComposing && !(event.target instanceof HTMLElement && event.target.closest('button'))) {
      event.preventDefault()
      event.stopPropagation()
      void activateSelectedLauncher()
      return
    }
  }
  if (event.key === 'Backspace' && (imageCandidate.value || isImageCandidateLoading.value || clipboardFiles.value.length) && activeView.value === 'search') {
    // 退格删候选：与 Esc、点 ✕ 同一件事，只是手不用离开键盘。
    // 只在「焦点在搜索框里、且搜索框是空的」时接管——搜索框里有字时退格是删字，
    // 用户在插件页的输入框里打字更不该被这里吃掉一个字符。
    const activeElement = document.activeElement
    // 当前聚焦的元素。
    const searchInput = document.querySelector<HTMLInputElement>('.search-box input')
    // 主搜索输入框。
    if (searchInput && activeElement === searchInput && !keyword.value) {
      event.preventDefault()
      event.stopPropagation()
      if (imageCandidate.value || isImageCandidateLoading.value) dismissImageCandidate()
      else dismissFileCandidate()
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
  // 下载进度弹窗盖在所有浮层之上，Esc 在这里到头：几百 MB 的下载不能被一次误按取消掉，
  // 想中断必须点「取消下载」；同时也不能让 Esc 穿过去把背后的个人中心关了。
  if (applicationUpdateDownloadOpen.value) return
  // 头像裁剪弹层是最上层浮层，Esc 只关闭它（等同「取消」），不冒泡到个人中心。
  if (avatarCropOpen.value) {
    // 上传中不允许中断，与「取消」按钮的禁用态保持一致。
    if (!isAvatarUploading.value) closeAvatarCrop()
    return
  }
  // 应用更新确认框只关闭自身，不连带退出个人中心。
  if (applicationUpdateConfirmOpen.value) {
    cancelApplicationUpdate()
    return
  }
  // 放弃修改确认框优先响应 Esc（等同「取消」，保留草稿）。
  if (discardProfileConfirmOpen.value) {
    cancelDiscardProfileChanges()
    return
  }
  if (pluginStoreOpen.value) {
    closePluginStore()
    return
  }
  if (personalCenterOpen.value) {
    // 子页面先退回账号页，再按一次才关掉整个个人中心。
    if (personalCenterView.value !== 'account') selectPersonalCenterView('account')
    else requestClosePersonalCenter()
    return
  }
  if (activeView.value !== 'search') {
    switchView('search')
    return
  }
  if (imageCandidate.value || isImageCandidateLoading.value) {
    dismissImageCandidate()
    return
  }
  if (clipboardFiles.value.length) {
    dismissFileCandidate()
    return
  }
  if (keyword.value.trim()) {
    keyword.value = ''
    manualLauncherSelectionId.value = ''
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
  // 兜底的「Esc 收起窗口」只对启动器成立：window:minimize 不看 sender，独立窗口按下去
  // 收起的会是主窗体。此形态下上面那条个人中心分支已经把 Esc 接走了，正常走不到这里。
  if (isAccountWindow) return
  void window.toolzen.minimizeWindow()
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
 * 构建插件功能指令（features[].cmds，对齐 uTools）搜索结果：
 * - 字符串关键字：与输入词双向前缀匹配（输入 cmd 即出现该功能）
 * - regex / over：输入整体命中时以"快捷指令"形式建议
 * - img 指令由搜索框内的图片候选处理，此处跳过
 */
function buildFeatureCmdMatches(word: string): SearchResult[] {
  const trimmed = word.trim()
  // 规范化输入。
  if (!trimmed) return []
  const lower = trimmed.toLowerCase()
  // 小写输入。
  const results: SearchResult[] = []
  // 指令命中结果。
  for (const plugin of enabledPlugins.value) {
    /*
     * 静态声明（manifest / 商店）与运行期动态增删的入口一起看。
     *
     * 两份都遍历而不是先合并成一个数组：合并要在每次搜索时新建数组（这个函数在每次
     * 打字时都跑），而分开遍历只是多一层循环，没有额外分配。
     */
    const allFeatures = [...(plugin.features || []), ...(plugin.dynamicFeatures || [])]
    for (const feature of allFeatures) {
      const featureCode = feature.code || 'main'
      // 回传给插件的功能编码。
      for (const cmd of feature.cmds || []) {
        if (typeof cmd === 'string') {
          const cmdKeyword = cmd.toLowerCase()
          // 关键字指令。
          if (!(cmdKeyword === lower || cmdKeyword.startsWith(lower) || lower.startsWith(cmdKeyword))) continue
          results.push({
            id: 'plugin-cmd-' + plugin.code + '-' + featureCode + '-' + cmd,
            itemKey: 'plugin:' + plugin.code + '#' + featureCode,
            itemType: 'plugin',
            type: '插件指令',
            title: feature.name,
            description: plugin.name + (feature.description ? ' · ' + feature.description : ''),
            icon: pluginTileIcon(plugin),
            action: () => openPlugin(plugin.code, trimmed, { code: featureCode, type: 'text', payload: trimmed })
          })
          break
        }
        if (cmd.type === 'regex' && cmd.match) {
          try {
            if (!new RegExp(cmd.match, cmd.flags || 'i').test(trimmed)) continue
          } catch {
            continue
          }
          results.push({
            id: 'plugin-cmd-' + plugin.code + '-' + featureCode + '-regex',
            itemKey: 'plugin:' + plugin.code + '#' + featureCode,
            itemType: 'plugin',
            type: '快捷指令',
            title: feature.name,
            description: plugin.name + (feature.description ? ' · ' + feature.description : ''),
            icon: pluginTileIcon(plugin),
            action: () => openPlugin(plugin.code, trimmed, { code: featureCode, type: 'regex', payload: trimmed })
          })
          break
        }
        if (cmd.type === 'over') {
          if (trimmed.length < (cmd.minLength ?? 1) || trimmed.length > (cmd.maxLength ?? 10000)) continue
          results.push({
            id: 'plugin-cmd-' + plugin.code + '-' + featureCode + '-over',
            itemKey: 'plugin:' + plugin.code + '#' + featureCode,
            itemType: 'plugin',
            type: '快捷指令',
            title: feature.name,
            description: plugin.name + (feature.description ? ' · ' + feature.description : ''),
            icon: pluginTileIcon(plugin),
            action: () => openPlugin(plugin.code, trimmed, { code: featureCode, type: 'over', payload: trimmed })
          })
          break
        }
      }
    }
  }
  return results.slice(0, 8)
}

/**
 * 构建剪贴板图片候选对应的插件结果。
 * 与文本命中剪贴板规则一样以「快捷识别」形式出现在结果网格里，点选即把图片交给该插件。
 */
function buildImageCandidateResults(): SearchResult[] {
  if (!hasImageCandidate.value) return []
  return imageCandidatePlugins.value.map((plugin) => ({
    id: 'plugin-image-' + plugin.code,
    itemKey: 'plugin:' + plugin.code,
    itemType: 'plugin' as const,
    type: '快捷识别',
    title: plugin.name,
    description: '处理剪贴板图片',
    icon: pluginTileIcon(plugin),
    action: () => openImageCandidatePlugin(plugin)
  }))
}

/**
 * 构建剪贴板文件候选对应的插件结果。
 * 与图片候选同一路数：以「快捷识别」形式出现在结果网格最前，点选即把文件列表交给该插件。
 */
function buildFileCandidateResults(): SearchResult[] {
  if (!hasFileCandidate.value) return []
  return clipboardFileMatches.value.map(({ plugin, enterAction }) => {
    const files = enterAction.files || []
    // 此插件实际接收的匹配文件。
    const summary = files.length === 1
      ? (files[0].split(/[\\/]/).pop() || '1 个文件')
      : '共 ' + files.length + ' 个文件'
    // 卡片只统计过滤后的文件数量。
    return {
      id: 'plugin-file-' + plugin.code,
      itemKey: 'plugin:' + plugin.code,
      itemType: 'plugin' as const,
      type: '快捷识别',
      title: plugin.name,
      description: '处理剪贴板文件（' + summary + '）',
      icon: pluginTileIcon(plugin),
      action: () => openFileCandidatePlugin(plugin)
    }
  })
}

/**
 * 构建插件推送的搜索结果（`onMainPush`）。
 *
 * 与 `buildFeatureCmdMatches` 的分工：那个是「插件声明的入口被关键字命中」，
 * 结果是「打开这个插件」；这个是「插件**此刻**想推给你的内容」，结果是「执行插件指定的动作」。
 *
 * **只问已经注册了推送实现的插件**（`hasMainPushProvider`）：宿主不能为了搜索去凭空
 * 唤起一个没在跑的插件——那会让每次打字都拉起一堆东西。所以这里只问在场的，
 * 「在场」由预挂载机制保证（声明了 mainPush 的插件在启动器打开时就被挂起来）。
 *
 * 同步调用、逐个隔离异常：注册表那层已经收窄过（provider 抛错回空数组、条数上限 8），
 * 这里只负责把结果拼成搜索结果项。
 */
function buildMainPushResults(word: string): SearchResult[] {
  const trimmed = word.trim()
  // 规范化输入。
  // 空输入不问插件：那会让启动器一打开就收到一堆「热门推荐」之类的推送，把最近使用挤掉。
  if (!trimmed) return []
  const results: SearchResult[] = []
  for (const plugin of enabledPlugins.value) {
    if (!hasMainPushProvider(plugin.code)) continue
    for (const item of collectMainPushItems(plugin.code, trimmed)) {
      results.push({
        id: 'plugin-push-' + plugin.code + '-' + item.id,
        itemKey: 'plugin:' + plugin.code + '~push:' + item.id,
        itemType: 'plugin',
        type: '插件推送',
        title: item.title,
        description: item.description || plugin.name,
        // 推送项没给图标就退回插件自己的图标，至少让用户知道这条是谁推的。
        icon: item.icon || pluginTileIcon(plugin),
        action: () => {
          // 先告诉插件「用户选了这条」，再进入插件——顺序不能反：插件可能要靠这次回调
          // 把选中项记下来，进入之后立刻读。反过来读到的就是空。
          notifyMainPushSelect(plugin.code, item.id)
          openPlugin(plugin.code)
        }
      })
    }
  }
  return results
}

/**
 * 需要预挂载的插件：声明了「参与搜索框推送」的那些。
 *
 * 判据是**任意一条功能声明了 `mainPush: true`**。只在启动器首页挂载，而且上限 3 个——
 * 预挂载意味着这些插件的代码真的在跑（各自的定时器、网络请求都在动），数量不设上限
 * 会让「打开启动器」变成「启动一批插件」。
 *
 * 取前 3 个的顺序按插件表顺序（用户在插件列表里看到的顺序），不是随机取：
 * 用户能看到「谁被挂起来了」，出了问题也解释得清。
 */
const PRELOADED_PLUGIN_LIMIT = 3
// 预挂载插件的数量上限。

const preloadPluginCodes = computed(() => {
  if (!isLauncherHome.value) return []
  return enabledPlugins.value
    .filter((plugin) => (plugin.features || []).some((feature) => feature.mainPush === true))
    .slice(0, PRELOADED_PLUGIN_LIMIT)
    .map((plugin) => plugin.code)
})
// 当前应当预挂载的插件编码列表。

/**
 * 预挂载插件的宿主参数。
 *
 * 与真正打开插件时传给 RemotePluginHost 的是同一批字段——预挂载走的就是同一个组件，
 * 只是 `preload` 为真时不派发 onPluginEnter、界面也隐藏着。
 *
 * 没有 entry 的插件（内置工作区那类）不进这个列表：它们不是远程 ESM，
 * 走的是另一条渲染通路，也就没有「代码跑起来注册推送回调」这回事。
 */
const preloadPlugins = computed(() => preloadPluginCodes.value
  .map((code) => plugins.value.find((plugin) => plugin.code === code))
  .filter((plugin): plugin is PluginRecord => Boolean(plugin && plugin.entry)))

/** 构建全局搜索结果。 */
function buildSearchResults(word: string): SearchResult[] {
  const results: SearchResult[] = []
  // 搜索结果集合。
  const imageCandidateMatches = buildImageCandidateResults()
  // 图片候选插件结果，始终排在最前。
  const fileCandidateMatches = buildFileCandidateResults()
  // 文件候选插件结果，与图片候选并列最前。
  const topCandidateMatches = [...imageCandidateMatches, ...fileCandidateMatches]
  // 剪贴板候选（图片 + 文件），排在所有常规结果之前。
  // 没输关键词时空词会命中全部条目，此时只展示剪贴板候选，避免整个列表被倒出来。
  if (topCandidateMatches.length && !word.trim()) return topCandidateMatches
  const webUrl = detectWebUrl(word)
  // 输入识别出的网址（已补全协议）。
  const webUrlMatches: SearchResult[] = webUrl
    ? [{ id: 'web-url', itemKey: 'web:' + webUrl, itemType: 'web' as const, type: '网页', title: '打开网址', description: webUrl, icon: webTileIcon(), action: () => openWebUrl(webUrl) }]
    : []
  // 手输网址的意图最明确，排在剪贴板图片候选与全部常规匹配之前。
  const pluginMatches = rankSearchItems(enabledPlugins.value, word, (plugin) => [plugin.name, plugin.code, plugin.description, plugin.keywords.join(',')]).map((plugin) => ({ id: 'plugin-' + plugin.code, itemKey: 'plugin:' + plugin.code, itemType: 'plugin' as const, type: '插件', title: plugin.name, description: plugin.description, icon: plugin.code === 'encoding_assistant' ? encodingTileIcon() : pluginTileIcon(plugin), action: () => openPlugin(plugin.code) }))
  // 插件匹配结果。
  const encodingOperationMatches = rankSearchItems(encodingOperations, word, (operation) => [operation.label, operation.code, operation.keywords.join(',')]).map((operation) => ({ id: 'encoding-operation-' + operation.code, itemKey: 'encoding:' + operation.code, itemType: 'plugin' as const, type: '编码助手', title: operation.label, description: '编码助手独立功能', icon: encodingTileIcon(), action: () => openEncodingAssistant(operation.code, '') }))
  // 编码助手独立功能匹配结果。
  const historyMatches = rankSearchItems(visibleSearchHistory.value, word, (item) => [item.keyword, item.title, item.description, item.resultType], () => 0, (item) => item.createdAt).slice(0, 8).map((item) => ({ id: 'history-' + item.id, itemKey: 'history:' + item.id, itemType: 'history' as const, type: '历史', title: item.title, description: item.description, keyword: item.keyword, historyId: item.id, action: () => { keyword.value = item.keyword } }))
  // 历史匹配结果。
  const appMatches = rankSearchItems(applications.value, word, (item) => [item.name, item.path, item.keywords, item.targetPath]).slice(0, 12).map((item) => ({ ...buildApplicationContextItem(item), id: 'app-' + item.id, type: '应用', icon: item.icon }))
  // 应用匹配结果。
  const encodingMatch = detectEncodingOperation(word)
  // 当前输入识别出的编码操作。
  if (encodingMatch) {
    const operationDefinition = getEncodingDefinition(encodingMatch.operation)
    // 自动识别功能对应的展示定义。
    results.push({ id: 'encoding-detect-' + encodingMatch.operation, itemKey: 'encoding:' + encodingMatch.operation, itemType: 'plugin', type: '快捷解码', title: operationDefinition.label, description: encodingMatch.description, icon: encodingTileIcon(), action: () => openEncodingAssistant(encodingMatch.operation, word, true) })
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
      icon: pluginTileIcon(pluginClipboardMatch.plugin),
      action: () => openPlugin(pluginClipboardMatch.plugin.code, word, { code: 'clipboard', type: 'text', payload: word })
    })
  }
  const featureCmdMatches = buildFeatureCmdMatches(word)
  // 插件功能指令命中结果。
  const mainPushMatches = buildMainPushResults(word)
  // 插件主动推送的结果，排在其他常规结果之前——插件是在响应用户此刻的输入，
  // 比「名字里恰好含这个词的应用」更贴近意图。
  results.push(...mainPushMatches, ...featureCmdMatches, ...encodingOperationMatches, ...pluginMatches, ...historyMatches, ...appMatches)
  const rankedResults = dedupeSearchResults(results).filter((result) => !topCandidateMatches.some((item) => item.itemKey === result.itemKey) && !webUrlMatches.some((item) => normalizeResultTitle(item.title) === normalizeResultTitle(result.title)))
  // 常规结果，剔除与剪贴板候选插件、置顶网址项重复的条目，避免同一入口出现两张卡片。
  // 网址项绕过了 dedupeSearchResults 以保证置顶，重复只能在这里剔除。
  return [...webUrlMatches, ...topCandidateMatches, ...rankedResults].slice(0, 50)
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
  if (matchType === 'image') return /^data:image\//i.test(trimmedValue)
  // file 规则不走文本匹配：剪贴板里是文件时由主进程读路径、按候选插件列表处理（见 clipboardFilePlugins）。
  if (matchType === 'file') return false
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

const imageCandidatePlugins = computed<PluginRecord[]>(() =>
  enabledPlugins.value.filter((plugin) =>
    (plugin.clipboardRules || []).some((rule) => rule.matchType === 'image')
    || (plugin.features || []).some((feature) => (feature.cmds || []).some((cmd) => typeof cmd === 'object' && cmd.type === 'img'))
  )
)
// 声明了图片识别规则或 img 指令的已启用插件（如悬浮图片）。

const hasImageCandidate = computed(() => Boolean(imageCandidate.value) && imageCandidatePlugins.value.length > 0)
// 图片候选是否真正可用（有图片且有可处理它的插件）。

/**
 * 声明了文件识别规则或 file 指令的已启用插件。
 *
 * 复制文件后呼出主窗体时，宿主把剪贴板里的路径交给它们——插件自己不碰剪贴板也能拿到文件列表，
 * 这正是「没有它时入口根本不出现」的那类能力。
 */
const clipboardFilePlugins = computed<PluginRecord[]>(() => enabledPlugins.value.filter(hasPluginFileRules))
// 声明文件能力的插件，用于接收新一批候选前的能力判断。

const clipboardFileMatches = computed(() => clipboardFilePlugins.value.flatMap((plugin) => {
  const enterAction = getPluginFileEnterAction(plugin, clipboardFiles.value, clipboardFileMetadata.value)
  // 与点击入口时共用的匹配文件和进入动作。
  return enterAction ? [{ plugin, enterAction }] : []
}))
// 当前文件确实命中的插件入口；没有匹配文件时不生成卡片。

const hasFileCandidate = computed(() => clipboardFileMatches.value.length > 0)
// 文件候选是否真正可用（剪贴板里有文件且有可处理它的插件）。

const searchPlaceholder = computed(() => isImageCandidateLoading.value
  ? '正在读取图片…'
  : hasImageCandidate.value || hasFileCandidate.value ? '选择工具处理剪贴板内容' : '搜索应用、插件和指令')
// 搜索框占位提示：候选期间说明操作，可处理图片 / 文件的插件以普通结果形式排在下方网格。

/**
 * 快捷键唤出时剪贴板图片的读取状态。
 *
 * 主进程读出图片要等窗口稳定（读图加 PNG 编码占主线程），从唤出到图填进搜索框之间有一两秒
 * 什么都没有，用户以为快捷键没生效。这条事件就是那段空档的交代：pending 立刻亮加载态，
 * empty 收掉（没图可读、图太大、或与上一张相同）。
 */
function handleShortcutClipboardImageState(phase: 'pending' | 'empty'): void {
  if (phase !== 'pending') {
    window.clearTimeout(imageCandidateLoadingTimer)
    imageCandidateLoadingTimer = 0
    isImageCandidateLoading.value = false
    return
  }
  // 没有能处理图片的插件时不必亮：亮了下面也是空的，等于骗人。
  if (!imageCandidatePlugins.value.length) return
  // 已经在展示一张图了就别切成加载态，免得把刚到手的缩略图闪掉。
  if (imageCandidate.value) return
  switchView('search')
  isImageCandidateLoading.value = true
  // 兜底：主进程那边万一没回音（比如窗口在这中间被收起），别让加载态一直挂着。
  window.clearTimeout(imageCandidateLoadingTimer)
  imageCandidateLoadingTimer = window.setTimeout(() => {
    imageCandidateLoadingTimer = 0
    isImageCandidateLoading.value = false
  }, clipboardImageLoadingTimeoutMs)
}

/**
 * 快捷键唤出时：剪贴板为图片且有插件声明 image 规则，则在搜索框内挂出图片候选。
 */
function handleShortcutClipboardImageCandidate(dataUrl: string): void {
  if (!/^data:image\//i.test(dataUrl)) return
  if (!imageCandidatePlugins.value.length) return
  imageCandidateReadVersion += 1
  imageCandidateReader?.abort()
  imageCandidateReader = null
  window.clearTimeout(imageCandidateLoadingTimer)
  imageCandidateLoadingTimer = 0
  isImageCandidateLoading.value = false
  hideContextMenu()
  switchView('search')
  imageCandidate.value = dataUrl
  focusSearchInput()
}

/**
 * 快捷键唤出时：剪贴板里是文件且有插件声明 file 能力，则在结果网格里挂出文件候选。
 *
 * 读文件要起一次 PowerShell，所以主进程这条事件来得比窗口晚；空数组既表示「剪贴板里没有文件」，
 * 也是这次读取的收尾信号，收到就把上一次的候选收掉。
 */
async function handleShortcutClipboardFileCandidate(paths: string[]): Promise<void> {
  const list = (Array.isArray(paths) ? paths : []).map((item) => String(item || '').trim()).filter(Boolean)
  // 主进程送过来的绝对路径。
  if (!list.length || !clipboardFilePlugins.value.length) {
    await setClipboardFileCandidatePaths([])
    return
  }
  if (!await setClipboardFileCandidatePaths(list) || !hasFileCandidate.value) return
  switchView('search')
  focusSearchInput()
}

/** 保存候选路径并读取真实元数据；读取结果只应用于仍然有效的当前候选。 */
async function setClipboardFileCandidatePaths(paths: string[], grant = false): Promise<boolean> {
  const readVersion = ++clipboardFileReadVersion
  // 本次候选更新的版本号。
  clipboardFiles.value = paths
  clipboardFileMetadata.value = new Map()
  if (!paths.length) return true
  try {
    if (grant) await window.toolzen.fileGrant(paths)
    const entries = await window.toolzen.inspectFileCandidates(paths)
    // 不展开目录的原始路径元数据。
    if (readVersion !== clipboardFileReadVersion) return false
    clipboardFileMetadata.value = new Map(entries.map((entry) => [entry.path, entry]))
  } catch {
    // 元数据不可用时只保留未配置过滤的旧行为，带扩展名的规则不会接收未知类型路径。
  }
  return readVersion === clipboardFileReadVersion
}

/**
 * 用文件候选打开目标插件：把路径作为本次进入动作交给它。
 */
function openFileCandidatePlugin(plugin: PluginRecord): void {
  const enterAction = getPluginFileEnterAction(plugin, clipboardFiles.value, clipboardFileMetadata.value)
  // 重新匹配当前候选，确保只传入该入口接收的文件。
  if (!enterAction) return
  void openPlugin(plugin.code, enterAction.payload, enterAction)
}

/**
 * Esc / 退格移除搜索框内的文件候选，并把焦点交回输入框继续输入。
 */
function dismissFileCandidate(): void {
  clipboardFileReadVersion += 1
  clipboardFiles.value = []
  clipboardFileMetadata.value = new Map()
  focusSearchInput()
}

/**
 * 粘贴进来的是文件（非图片）时按文件候选处理：反查路径、登记授权，交给声明 file 能力的插件。
 *
 * 返回是否已经接管这次粘贴；接管了就不再走后面的图片分支。
 */
function handlePastedFiles(event: ClipboardEvent, droppedFiles: File[]): boolean {
  if (!droppedFiles.length || !clipboardFilePlugins.value.length) return false
  // 粘贴进来的文件对应的本地绝对路径。
  const paths = droppedFiles.map((file) => String(window.toolzen.getDroppedPath(file) || '')).filter(Boolean)
  if (!paths.length) return false
  event.preventDefault()
  // 粘贴路径先登记授权，再读取类型与扩展名用于候选过滤。
  void setClipboardFileCandidatePaths(paths, true)
  switchView('search')
  focusSearchInput()
  return true
}

/**
 * 搜索框粘贴：读取为 data URL 并在搜索框内挂出图片候选。
 */
function handleSearchPaste(event: ClipboardEvent): void {
  // 粘贴内容里的全部文件。
  const pastedFiles = Array.from(event.clipboardData?.files || [])
  const imageFile = pastedFiles.find((file) => file.type.startsWith('image/'))
  // 复制来的一批文件（图片文件仍走图片候选，保持原有行为）。
  const droppedFiles = pastedFiles.filter((file) => !file.type.startsWith('image/'))
  if (!imageFile && handlePastedFiles(event, droppedFiles)) return
  // 粘贴内容中的图片文件。
  if (!imageFile || !imageCandidatePlugins.value.length) return
  event.preventDefault()
  imageCandidateReadVersion += 1
  imageCandidateReader?.abort()
  const readVersion = imageCandidateReadVersion
  // 本次读取版本，用于忽略已经被后续粘贴替代的回调。
  const reader = new FileReader()
  // 图片读取器。
  imageCandidateReader = reader
  imageCandidate.value = ''
  isImageCandidateLoading.value = true
  reader.onload = () => {
    if (readVersion !== imageCandidateReadVersion) return
    imageCandidateReader = null
    const dataUrl = String(reader.result || '')
    // 图片 data URL。
    if (/^data:image\//i.test(dataUrl)) {
      imageCandidate.value = dataUrl
      return
    }
    isImageCandidateLoading.value = false
    setStatus('图片读取失败，请重新粘贴')
  }
  reader.onerror = () => {
    if (readVersion !== imageCandidateReadVersion) return
    imageCandidateReader = null
    isImageCandidateLoading.value = false
    setStatus('图片读取失败，请重新粘贴')
  }
  reader.readAsDataURL(imageFile)
}

/**
 * 在粘贴图片缩略图完成解码后结束加载反馈。
 */
function handleImageCandidateThumbnailLoad(): void {
  if (!imageCandidate.value) return
  isImageCandidateLoading.value = false
}

/**
 * 处理粘贴图片缩略图解码失败并清理不可用候选。
 */
function handleImageCandidateThumbnailError(): void {
  imageCandidate.value = ''
  isImageCandidateLoading.value = false
  setStatus('图片预览失败，请重新粘贴')
}

/**
 * 用图片候选打开目标插件，并清除搜索框内的候选。
 */
function openImageCandidatePlugin(plugin: PluginRecord): void {
  const seed = imageCandidate.value
  // 本次传给插件的图片内容。
  imageCandidateReadVersion += 1
  imageCandidateReader?.abort()
  imageCandidateReader = null
  isImageCandidateLoading.value = false
  imageCandidate.value = ''
  const imgFeature = (plugin.features || []).find((feature) => (feature.cmds || []).some((cmd) => typeof cmd === 'object' && cmd.type === 'img'))
  // 声明 img 指令的功能。
  void openPlugin(plugin.code, seed, { code: imgFeature?.code || 'clipboard', type: 'img', payload: seed })
}

/**
 * Esc 移除搜索框内的图片候选，并把焦点交回输入框继续输入。
 */
function dismissImageCandidate(): void {
  imageCandidateReadVersion += 1
  imageCandidateReader?.abort()
  imageCandidateReader = null
  isImageCandidateLoading.value = false
  imageCandidate.value = ''
  focusSearchInput()
}

/**
 * 一键清空搜索框文字并回到首个候选。
 * 图片候选自带移除入口，这里不连带清掉，避免误伤刚粘贴的图片。
 */
function clearKeyword(): void {
  if (!keyword.value) return
  keyword.value = ''
  manualLauncherSelectionId.value = ''
  focusSearchInput()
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
  if (isRecordingShortcut.value) void stopShortcutRecording()
  hideContextMenu()
  if (pluginStoreOpen.value) pluginStoreOpen.value = false
  if (personalCenterOpen.value) {
    personalCenterOpen.value = false
    personalCenterView.value = 'account'
  }
  // 会话重置属于系统行为，不弹未保存确认，直接丢弃资料草稿。
  discardProfileConfirmOpen.value = false
  pendingPersonalCenterAction = null
  resetProfileFormFromUser()
  authMode.value = 'login'
  resetAuthForm()
  // 会话重置后再唤出，登录面板应回到干净的登录态。
  activeView.value = 'search'
  keyword.value = ''
  imageCandidateReadVersion += 1
  imageCandidateReader?.abort()
  imageCandidateReader = null
  isImageCandidateLoading.value = false
  imageCandidate.value = ''
  statusMessage.value = ''
  applicationUpdateConfirmOpen.value = false
  isWebDavBusy.value = false
  selectedWebDavBackupPath.value = ''
  selectedPluginCode.value = 'encoding_assistant'
  encodingOperation.value = 'base64_decode'
  pluginInput.value = ''
  pluginOutput.value = ''
  pluginConfigText.value = '{}'
  // 会话重置直接把视图拨回搜索页（没走 switchView），插件页那层过场遮罩得在这里一并收掉。
  finishPluginFrameLoading()
  collapseAllLauncherGrids()
  scheduleAdaptiveWindowHeight()
}

/**
 * 主窗口隐藏后启动会话重置计时。
 *
 * 有插件持着会话（比如正在录制）时不启动计时：它要的是「窗口藏起来但别把我卸载掉」。
 * 持有释放后不会补跑一次重置——那时窗口可能已经重新显示，补跑只会把用户正在看的界面清掉。
 */
function handleWindowHidden(): void {
  // 隐藏时先清掉上次的方向键选择，避免再次显示时闪现旧框选。
  manualLauncherSelectionId.value = ''
  clearWindowSessionResetTimer()
  if (isSessionHoldActive()) return
  const resetDelayMs = getSessionResetDelayMs()
  // 当前设置对应的重置等待毫秒数。
  if (resetDelayMs <= 0) {
    resetSessionWhileHidden()
    return
  }
  windowSessionResetTimer = window.setTimeout(() => {
    windowSessionResetTimer = null
    resetSessionWhileHidden()
  }, resetDelayMs)
}

/**
 * 插件在窗口隐藏期间申请 / 释放会话持有。
 *
 * 除了记下持有，还要处理两个时序：
 *  - 申请时：把已经排上的重置计时取消掉，否则它到点照样会把插件页卸掉；
 *  - 释放时：若窗口此刻仍是隐藏的，重新起一次计时——插件录完了、窗口还收着，
 *    该重置还是要重置。
 */
function syncSessionHoldFromPlugin(): void {
  if (isSessionHoldActive()) {
    clearWindowSessionResetTimer()
    // 主进程那侧也要知道：它决定「显示前要不要等渲染层重置」。
    void window.toolzen?.holdSessionReset?.(true)
    return
  }
  void window.toolzen?.holdSessionReset?.(false)
  // 窗口此刻是否仍收着，问主进程：渲染层自己没跟踪可见性，另起一个标志会两边失真。
  void window.toolzen?.isWindowActive?.().then((active) => {
    // 仍是隐藏的：重新排一次重置，别让「插件释放了持有」变成「永远不重置」。
    if (!active) handleWindowHidden()
  }).catch(() => undefined)
}

/**
 * 把焦点落到主搜索输入框，并把光标移到文本末尾。
 *
 * 只在输入框可见（标题栏没被 display: none 盖掉、也没被卸载）时能落上去，
 * 所以调用方要么确认已经停在主页，要么等撤层的那一帧过去后再调。
 */
function applySearchInputFocus(): void {
  const searchInput = document.querySelector<HTMLInputElement>('.search-box input')
  // 主搜索输入框。
  if (!searchInput) return
  // 已经聚焦就别再 focus()：会再触发一次 focus 事件，把「聚焦搜索框即回搜索页」那条链路白跑一遍。
  if (document.activeElement !== searchInput) searchInput.focus()
  const valueLength = searchInput.value.length
  // 光标移动到文本末尾，避免全选覆盖已有内容。
  searchInput.setSelectionRange(valueLength, valueLength)
}

/**
 * 聚焦主搜索输入框，便于快捷键唤出后立即输入。
 */
function focusSearchInput(): void {
  void nextTick(() => {
    window.setTimeout(() => {
      if (personalCenterOpen.value || pluginStoreOpen.value) return
      if (activeView.value === 'plugins') return
      applySearchInputFocus()
    }, 0)
  })
}

/**
 * 从插件商店 / 插件页 / 个人中心返回启动器主页后，把焦点还给搜索框。
 *
 * 窗口唤出那条路径（focusSearchInput）只认「窗口被重新显示」，用户在同一个窗口里点返回时它不会被触发；
 * 而这几个页面要么整页盖住输入框（display: none），要么把整条标题栏卸载，浏览器在元素不可见时
 * 会把它身上的焦点一并丢掉——回到主页若不再落一次，用户得先手动点一下输入框才能接着打字。
 *
 * 等一帧再落焦点：撤掉的那层要等 Vue 打完补丁、样式重新算完，元素可见之前 focus() 是空操作。
 * 落之前再确认一次「确实停在主页」——从商店里点开插件时商店先关、插件页随后才挂上，
 * 中间这一帧不能把本该属于插件的焦点抢过来。
 */
function restoreLauncherSearchFocus(): void {
  void nextTick(() => {
    window.requestAnimationFrame(() => {
      if (!isLauncherHome.value) return
      applySearchInputFocus()
    })
  })
}

/**
 * 在窗口隐藏期间重置界面：重置后把窗口高度一并改到初始态，再向主进程回执。
 * 主进程据此确认界面已是初始态：按时重置过的场景下次唤出零延迟直接显示；
 * 若是显示前补重置（window:session-reset），主进程收到回执才显示窗口。
 * 高度不走 80ms 防抖与过渡动画，避免窗口显示后再伸缩。
 */
function resetSessionWhileHidden(): void {
  resetWindowSessionState()
  void nextTick().then(async () => {
    if (adaptiveHeightTimer !== null) {
      window.clearTimeout(adaptiveHeightTimer)
      adaptiveHeightTimer = null
    }
    // 置 false 让本次高度同步跳过过渡动画（隐藏态动画既看不见又拖慢回执）；
    // syncAdaptiveWindowHeight 内部会把它重新置真，后续交互仍有动画。
    adaptiveHeightInitialized = false
    try {
      await syncAdaptiveWindowHeight()
    } finally {
      window.toolzen.notifyWindowSessionResetDone()
    }
  })
}

/**
 * 主进程要求在窗口显示前补做会话重置（隐藏期间定时器被系统挂起等场景）。
 */
function handleWindowSessionReset(): void {
  clearWindowSessionResetTimer()
  resetSessionWhileHidden()
}

/**
 * 主窗口重新显示时取消待执行的会话重置，并应用呼出时的默认框选和焦点。
 */
function handleWindowShown(): void {
  clearWindowSessionResetTimer()
  handleWindowFocusSearch()
}

/**
 * 主进程推来最新的本机应用列表（新装或卸载软件后触发）。
 */
function handleApplicationsChanged(payload: unknown): void {
  if (!Array.isArray(payload)) return
  applications.value = payload as LocalApplication[]
}

/**
 * 主进程补齐了一批应用图标：按图标缓存键就地贴到对应的应用上。
 *
 * 一张图标可能被多个入口共用（同一个程序的开始菜单项与桌面快捷方式），
 * 所以要遍历整份列表而不是找到一个就停。
 */
function handleApplicationIconsUpdated(icons: Record<string, string>): void {
  if (!icons || typeof icons !== 'object') return
  let changed = false
  // 本次是否真的更新了图标。
  const nextApplications = applications.value.map((item) => {
    const icon = item.iconKey ? icons[item.iconKey] : undefined
    // 本轮补齐到的图标。
    if (!icon || item.icon === icon) return item
    changed = true
    return { ...item, icon }
  })
  if (changed) applications.value = nextApplications
}

/** 唤出时重新拉取应用列表的最小间隔。目录监听是主路径，这里只是兜底，
 *  不必每次唤出都扫盘。 */
const applicationRefreshIntervalMs = 3000
let lastApplicationRefreshAt = 0
// 最近一次主动拉取应用列表的时间戳。

/**
 * 窗口唤出时按需刷新本机应用列表。
 *
 * 历史上这份列表只在启动和登录时各拉一次，之后整个会话都不再更新，
 * 于是新装的软件必须重启客户端才搜得到。目录监听失效时由这里兜底。
 */
async function refreshApplicationsOnDemand(): Promise<void> {
  const now = Date.now()
  // 当前时间戳。
  if (now - lastApplicationRefreshAt < applicationRefreshIntervalMs) return
  lastApplicationRefreshAt = now
  try {
    applications.value = await window.toolzen.listApplications(true)
  } catch {
    // 刷新失败保留上一份列表：搜不到新软件也好过整个应用列表变空。
  }
}

/**
 * 窗口呼出或重新聚焦时，默认框选第一项并让搜索框接收输入。
 */
function handleWindowFocusSearch(): void {
  // 呼出后短时间内挡住触发键泄漏，避免把它当成搜索输入。
  shortcutLeakGuardUntil = Date.now() + shortcutLeakGuardMs
  manualLauncherSelectionId.value = ''
  ensureSelectedLauncherVisible()
  focusSearchInput()
  void refreshApplicationsOnDemand()
}

/**
 * 计算当前工作区内容需要的自然高度。
 * 高度完全由内容底边决定，仅留极小保底防止空面板塌陷。
 */
function getAdaptiveContentHeight(): number {
  const contentElement = document.querySelector<HTMLElement>('.workspace > .panel, .workspace > .grid-page, .workspace > .plugin-page')
  // 当前工作区内容容器。
  if (!contentElement) return 48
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
  return Math.max(32, Math.ceil(contentBottom - contentBounds.top + paddingBottom))
}

/**
 * 进插件页：挂上过场遮罩，并立刻把高度这一段发出去。
 *
 * 只在「从别的视图进来」时挂：同一页里换插件（api.redirect、换编码助手功能）窗口高度根本不变，
 * 挂了只是白闪一下。waitForRemoteContent 给三方插件用——它们的模块还要现拉，遮罩多等一手，
 * 免得「插件加载中」刚撤掉又接上一句「正在加载远程插件…」。
 *
 * 高度走 flush 不走防抖：插件页的目标高度是个常量（pluginWindowHeight），没什么要量的，
 * 而防抖会被插件挂载时的 DOM 变动一次次顶到后面——窗口迟迟不动，遮罩就跟着一直挂着。
 */
function beginPluginFrameLoading(waitForRemoteContent: boolean): void {
  // 独立窗口没有这条框架：它自己有外壳标题栏，高度也不由主窗体那套过渡管。
  if (isAccountWindow) return
  pluginFrameLoadingMessage.value = '插件加载中…'
  pluginFrameHeightPending.value = true
  pluginFrameContentPending.value = waitForRemoteContent
  if (pluginFrameLoadingTimer !== null) window.clearTimeout(pluginFrameLoadingTimer)
  pluginFrameLoadingTimer = window.setTimeout(() => finishPluginFrameLoading(), pluginFrameLoadingTimeoutMs)
  flushAdaptiveWindowHeight()
}

/** 高度过渡落地：过场遮罩「等高度」这一半可以放了。 */
function settlePluginFrameHeight(): void {
  pluginFrameHeightPending.value = false
  clearPluginFrameLoadingTimer()
}

/** 三方插件的模块有结果了：过场遮罩「等内容」这一半可以放了。 */
function settlePluginFrameContent(): void {
  pluginFrameContentPending.value = false
  clearPluginFrameLoadingTimer()
}

/** 撤掉整层过场遮罩（离开插件页、或兜底超时）。 */
function finishPluginFrameLoading(): void {
  pluginFrameHeightPending.value = false
  pluginFrameContentPending.value = false
  clearPluginFrameLoadingTimer()
}

/** 两半都放完了就把兜底定时器收掉，别留着到期后空跑一次。 */
function clearPluginFrameLoadingTimer(): void {
  if (pluginFrameLoadingTimer === null || pluginFrameLoading.value) return
  window.clearTimeout(pluginFrameLoadingTimer)
  pluginFrameLoadingTimer = null
}

/**
 * 根据当前内容同步主窗口高度。
 * durationMs 用于让窗口边框与内容自身的过渡同时长收尾（如网格展开/收起的 300ms）。
 */
async function syncAdaptiveWindowHeight(durationMs?: number): Promise<void> {
  // 独立窗口形态下一律不改高度：主进程的 window:resize-height 不看 sender、只调主窗体，
  // 这里不拦住的话，个人中心窗口一动就把启动器的高度改了。
  if (isAccountWindow) return
  const shouldAnimate = adaptiveHeightInitialized && durationMs !== 0
  // 本次高度同步是否使用过渡动画（durationMs 显式传 0 表示直接落地）。
  adaptiveHeightInitialized = true
  if (personalCenterOpen.value || pluginStoreOpen.value) {
    await window.toolzen.resizeWindowHeight({ height: settingsWindowMinimumHeight, minimumHeight: settingsWindowMinimumHeight, animate: shouldAnimate, durationMs })
    return
  }
  if (activeView.value === 'plugins') {
    await window.toolzen.resizeWindowHeight({ height: pluginWindowHeight, minimumHeight: pluginWindowHeight, animate: shouldAnimate, durationMs })
    // 主进程要等窗口边界真正落到 640 才回这一句（见 resizeMainWindowHeight），所以这里就是
    // 「高度过渡完成」那一刻——过场遮罩到这里揭开，插件内容一露面就已经在最终高度上了。
    settlePluginFrameHeight()
    return
  }
  const titlebarElement = document.querySelector<HTMLElement>('.titlebar')
  // 主窗口标题与搜索区域。
  const titlebarHeight = titlebarElement?.getBoundingClientRect().height || 76
  // 主窗口标题与搜索区域高度。
  updateAllLauncherOverflow()
  // 测量前先按当前可见状态恢复网格 max-height（个人中心/商店期间的隐藏测量可能留下脏值）。
  const contentHeight = getAdaptiveContentHeight() + Math.round(getPendingLauncherGridDelta())
  // 内容高度：网格过渡未结束时按终点折算（展开为正、收起为负），
  // 窗口高度一次到位，不再出现「先到中间值再落位」的两段式伸缩。
  const requestedHeight = Math.max(adaptiveWindowMinimumHeight, Math.ceil(titlebarHeight + contentHeight))
  // 当前工作区请求的窗口高度。
  await window.toolzen.resizeWindowHeight({ height: requestedHeight, minimumHeight: adaptiveWindowMinimumHeight, animate: shouldAnimate, durationMs })
}

/**
 * 防抖调度主窗口高度更新。
 * 拉长防抖并合并 MutationObserver 高频触发，避免高度抖动掉帧。
 */
function scheduleAdaptiveWindowHeight(): void {
  if (adaptiveHeightTimer !== null) window.clearTimeout(adaptiveHeightTimer)
  adaptiveHeightTimer = window.setTimeout(() => {
    adaptiveHeightTimer = null
    void nextTick().then(() => {
      // 连等两帧，确保新布局已提交并渲染完成后再调整窗口高度，
      // 避免窗口先变高、内容后到位而暴露未绘制区域（Windows 分层窗口鬼影）。
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          void syncAdaptiveWindowHeight()
        })
      })
    })
  }, 80)
}

/**
 * 立即同步主窗口高度（跳过防抖与等帧）。
 * 展开/收起必须和网格过渡同帧发起：走 80ms 防抖会先量到过渡的中间帧下发一次，
 * 动画收尾再下发一次，用户看到的就是高度分两段变化。这里只等 Vue 把 DOM 补完，
 * 高度按过渡终点折算，一次下发到位。
 * durationMs 透传给主进程，让窗口边框与网格过渡同时长、同曲线收尾。
 */
function flushAdaptiveWindowHeight(durationMs?: number): void {
  if (adaptiveHeightTimer !== null) {
    window.clearTimeout(adaptiveHeightTimer)
    adaptiveHeightTimer = null
  }
  void nextTick().then(() => {
    void syncAdaptiveWindowHeight(durationMs)
  })
}

/**
 * 打开个人中心的指定页面，已分离时优先显示独立窗口。
 */
function openPersonalCenter(view: PersonalCenterView = 'account'): void {
  // 个人中心已经分离到独立窗口了：导航入口只把那个窗口叫到前面，全程只存在一份个人中心。
  if (accountWindowOpen.value) {
    void focusAccountWindow(view)
    return
  }
  pluginStoreOpen.value = false
  personalCenterView.value = view
  personalCenterOpen.value = true
  hideContextMenu()
  scheduleAdaptiveWindowHeight()
  void refreshCurrentUserProfile()
  // 启动时服务端不可达的话开关是读不到的（侧栏就少了打赏那一项），每次打开个人中心补一次；
  // 已经读到过就是空转，不会重复发请求。
  void loadDonationConfig()
}

/**
 * 把已经分离出去的个人中心窗口叫到前面，并让它切到指定子页。
 *
 * 唤起失败（窗口刚好被关掉、主进程报错）时清掉标记并退回内嵌打开：
 * 保留调用方指定的页面。
 */
async function focusAccountWindow(view: PersonalCenterView): Promise<void> {
  try {
    if (await window.toolzen.openAccountWindow(view)) return
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '个人中心窗口唤起失败')
  }
  accountWindowOpen.value = false
  openPersonalCenter(view)
}

/**
 * 打开「应用更新」入口。
 *
 * 商店里点了「需更新客户端」的插件时走这里：把用户送到真正能升级的地方
 * （个人中心 - 设置，那一页的「检查更新」旁边就是「必须升级」的说明）。
 *
 * 与 RemotePluginHost 提示页上那颗「前往更新」同一个去处——同一个诉求不该有两个答案。
 * 独立窗口已经开着就把它叫到前面并切到设置页，否则内嵌打开。
 */
function openApplicationUpdateEntry(): void {
  if (accountWindowOpen.value) {
    void focusAccountWindow('settings')
    return
  }
  openPersonalCenter()
  requestSelectPersonalCenterView('settings')
}

/**
 * 双击个人中心顶栏：把个人中心搬到独立窗口。
 *
 * 顺序和插件分离那两处一致——先确认独立窗口真开出来了，再关掉内嵌的这一份，
 * 免得开窗失败时用户手里两边都没有。
 */
async function detachPersonalCenter(): Promise<void> {
  if (isAccountWindow) return
  if (guardUnsavedProfile({ type: 'detach' })) return
  try {
    if (!await window.toolzen.openAccountWindow(personalCenterView.value)) {
      setStatus('个人中心窗口打开失败')
      return
    }
    accountWindowOpen.value = true
    closePersonalCenter()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '个人中心窗口打开失败')
  }
}

/**
 * 独立窗口形态：最小化自己。
 */
function handleAccountWindowMinimize(): void {
  void window.toolzen.minimizeAccountWindow()
}

/**
 * 独立窗口形态：在最大化与还原之间切换自己。
 */
async function handleAccountWindowToggleMaximize(): Promise<void> {
  try {
    const state = await window.toolzen.toggleAccountWindowMaximize()
    // 切换后的原生状态。
    if (state) isAccountWindowMaximized.value = state.maximized
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '窗口状态切换失败')
  }
}

/**
 * 独立窗口形态：把个人中心收回启动器（分离的反向操作）。
 */
async function reattachPersonalCenter(): Promise<void> {
  try {
    await window.toolzen.reattachAccountWindow(personalCenterView.value)
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '收回启动器失败')
  }
}

/**
 * 启动器形态：独立窗口要收回来了，按它给的子页把内嵌个人中心打开。
 */
function handlePersonalCenterOpenRequest(view: PersonalCenterView): void {
  // 独立窗口紧接着就关，这里先按「已经关了」处理：不然 openPersonalCenter 那条聚焦分支
  // 会把这次打开又弹回那个正在关闭的窗口。
  accountWindowOpen.value = false
  hideContextMenu()
  selectPersonalCenterView(view)
}

/**
 * 把重新拉到的资料并回当前账号。
 *
 * 头像单独处理：只要来源地址没变，就保留原来那个显示地址不动。主进程给的显示地址
 * 在缓存未命中时是远程 URL、命中后是 data URL，同一张图前后两次拿到的字符串不同——
 * 换过去会让 AvatarCircleButton 的 watch 重跑一遍解析，头像白闪一下。
 */
function mergeRefreshedProfile(next: UserProfile): void {
  const previous = currentUser.value
  // 刷新前的账号资料。
  if (!previous) return

  // 必须赶在覆盖 currentUser 之前问：这个 computed 是拿 profileForm 和 currentUser 比的，
  // 先换掉基准再问「有没有草稿」，原本同步的表单会一律被判成有改动，于是永远不回填——
  // 而头像绑的是 profileForm.avatar || currentUser.avatar，表单里那张旧图会一直压着新的。
  const hadDraft = hasUnsavedProfileChanges.value
  // 刷新前用户是否正在编辑。
  const sameAvatar = Boolean(previous.avatarSource) && previous.avatarSource === next.avatarSource
  // 头像来源是否没变。
  currentUser.value = sameAvatar ? { ...next, avatar: previous.avatar } : next

  // 正在编辑就不动表单：这次刷新是「顺手对齐」，不该把用户打了一半的字冲掉。
  if (!hadDraft) resetProfileFormFromUser()
}

/**
 * 打开个人中心时重新拉一次账号资料。
 *
 * 资料可能在后台管理或另一台设备上改过，客户端不问就一直显示旧的。失败不打扰用户：
 * 这不是他主动发起的操作，离线时本地缓存照样能看，弹一条错误只是噪声。
 */
async function refreshCurrentUserProfile(): Promise<void> {
  if (!currentUser.value) return
  try {
    const profile = await window.toolzen.refreshUserProfile()
    // 服务端上的最新资料，未登录时为 null。
    if (profile) mergeRefreshedProfile(profile)
  } catch {
    // 静默：离线或令牌失效都由各自的路径处理（后者会走 auth:session-expired）。
  }
}

/**
 * 账号资料是否存在未保存修改。
 * 头像在裁剪确认时即已落库，故不计入草稿；仅比对昵称、邮箱与密码字段。
 */
const hasUnsavedProfileChanges = computed(() => {
  if (!currentUser.value) return false
  if (profileForm.oldPassword.trim() || profileForm.newPassword.trim()) return true
  return profileForm.nickname !== (currentUser.value.nickname || '')
    || profileForm.email !== (currentUser.value.email || '')
})

/** 放弃修改确认框是否打开。 */
const discardProfileConfirmOpen = ref(false)

/** 恢复默认设置确认框是否打开。 */
const resetPreferencesConfirmOpen = ref(false)

/** 确认放弃草稿后要继续执行的动作。 */
type PersonalCenterPendingAction =
  | { type: 'close' }
  | { type: 'detach' }
  | { type: 'reattach' }
  | { type: 'view'; view: PersonalCenterView }

/** 确认放弃后要继续执行的动作。 */
let pendingPersonalCenterAction: PersonalCenterPendingAction | null = null

/**
 * 把资料表单回滚到账号当前值。
 */
function resetProfileFormFromUser(): void {
  profileForm.nickname = currentUser.value?.nickname || ''
  profileForm.email = currentUser.value?.email || ''
  profileForm.avatar = currentUser.value?.avatar || ''
  profileForm.oldPassword = ''
  profileForm.newPassword = ''
}

/**
 * 离开账号页前的未保存拦截：有草稿则先弹确认框并挂起动作。
 * 返回 true 表示已拦截，调用方应立即结束。
 */
function guardUnsavedProfile(action: PersonalCenterPendingAction): boolean {
  if (personalCenterView.value !== 'account') return false
  if (!hasUnsavedProfileChanges.value) return false
  pendingPersonalCenterAction = action
  discardProfileConfirmOpen.value = true
  return true
}

/**
 * 关闭确认框并放弃草稿，继续执行挂起的动作。
 */
function confirmDiscardProfileChanges(): void {
  discardProfileConfirmOpen.value = false
  resetProfileFormFromUser()
  const action = pendingPersonalCenterAction
  // 挂起的目标动作。
  pendingPersonalCenterAction = null
  if (!action) return
  if (action.type === 'close') closePersonalCenter()
  else if (action.type === 'detach') void detachPersonalCenter()
  else if (action.type === 'reattach') void reattachPersonalCenter()
  else selectPersonalCenterView(action.view)
}

/**
 * 取消放弃：留在当前页并保留草稿。
 */
function cancelDiscardProfileChanges(): void {
  discardProfileConfirmOpen.value = false
  pendingPersonalCenterAction = null
}

/**
 * 侧栏切换入口：先做未保存拦截。
 */
function requestSelectPersonalCenterView(view: PersonalCenterView): void {
  if (view === personalCenterView.value) return
  if (guardUnsavedProfile({ type: 'view', view })) return
  selectPersonalCenterView(view)
}

/**
 * 关闭个人中心入口（✕ 与 Esc）：先做未保存拦截。
 */
function requestClosePersonalCenter(): void {
  if (guardUnsavedProfile({ type: 'close' })) return
  closePersonalCenter()
}

/**
 * 侧栏左下角那颗返回键：启动器里是关掉个人中心，独立窗口里是收回启动器。
 *
 * 独立窗口里那颗按钮已经撤掉（见模板里的注释），所以下面 isAccountWindow 那条分支眼下没有
 * UI 入口。整条收回链路仍然接着不动——渲染层这个函数、preload 的 reattachAccountWindow、
 * 主进程的 account-window:reattach（关掉独立窗口并让启动器打开同一子页），烟测直接调那条
 * API 覆盖它。要把收回重新摆到界面上（换个位置、进右键菜单）时不必重新接一遍线。
 */
function handlePersonalCenterBack(): void {
  if (!isAccountWindow) {
    requestClosePersonalCenter()
    return
  }
  if (guardUnsavedProfile({ type: 'reattach' })) return
  void reattachPersonalCenter()
}

/**
 * 侧栏「开发者专区 / 申请插件开发者」那一项的入口。
 *
 * 开发者账号打开独立窗口而不是切换内嵌页：调试插件要反复在编辑器和插件之间来回切，
 * 启动器一失焦就收起，这一页留在里面根本用不下去。非开发者仍走内嵌的申请页。
 */
function requestOpenDeveloperEntry(): void {
  if (!isDeveloperAccount.value) {
    requestSelectPersonalCenterView('developer')
    return
  }
  void openDeveloperWindow()
}

/**
 * 切换个人中心内的账号、开发者、反馈或设置页面（不打开插件商店）。
 */
function selectPersonalCenterView(view: PersonalCenterView): void {
  if (pluginStoreOpen.value) pluginStoreOpen.value = false
  if (personalCenterView.value === 'settings' && view !== 'settings' && isRecordingShortcut.value) void stopShortcutRecording()
  personalCenterView.value = view
  // 开发者那一栏的内容全靠服务端的角色与申请状态决定，进来才拉，不进就不发请求。
  if (view === 'developer') void loadDeveloperState()
  // 反馈同理。每次进来都从列表开始，而不是停在上次看的那条工单上。
  if (view === 'feedback') {
    feedbackDetail.value = null
    void loadFeedbackList()
  }
  // 收款码可能刚在后台换过，进这一页时对齐一次；已经读到的话这次是空转，真要重拉走面板上的「刷新」。
  if (view === 'donation') void loadDonationConfig()
  if (!personalCenterOpen.value) {
    personalCenterOpen.value = true
    scheduleAdaptiveWindowHeight()
    // 只在「从关闭到打开」这一下刷新资料；已经打开时来回切侧栏不必反复请求。
    void refreshCurrentUserProfile()
    void loadDonationConfig()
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
 * 把商店目录项拼成 plugin:install-remote 的安装载荷。
 *
 * 抽出来是因为有两条路要用：用户在商店点「安装」，以及打开插件前的自动更新。
 * 两边各写一份的话，字段迟早对不齐——自动更新漏了 permissions / clipboardRules 这类字段，
 * 更新完插件就变成「权限全丢、剪贴板规则失效」，而用户只会觉得更新把它弄坏了。
 *
 * 必须返回可结构化克隆的纯对象：Vue 响应式 Proxy 经 IPC 会失败。
 * 返回类型直接从 installRemotePlugin 的签名取，避免两处各写一份结构声明后走样。
 */
type StoreInstallPayload = Parameters<typeof window.toolzen.installRemotePlugin>[0]

function buildStoreInstallPayload(item: StoreCatalogItem): StoreInstallPayload {
  return {
    code: String(item.code || '').trim(),
    name: String(item.name || '').trim(),
    description: String(item.description || ''),
    entryUrl: String(item.entryUrl || '').trim(),
    official: Boolean(item.official),
    version: String(item.version || '1.0.0'),
    author: String(item.author || 'ToolZen Official'),
    icon: item.icon != null ? String(item.icon) : undefined,
    tone: item.tone ? String(item.tone) : undefined,
    keywords: [...(item.keywords || item.tags || [])].map(String),
    permissions: [...(item.permissions || [])].map(String),
    // 兼容性声明随安装写入本地元数据：老客户端装到「要求新能力」的插件时，
    // 打开前就能给出可解释的提示，而不是加载到一半炸掉。
    minApiLevel: Number.isFinite(Number(item.minApiLevel)) && Number(item.minApiLevel) > 0
      ? Math.floor(Number(item.minApiLevel))
      : undefined,
    requires: [...(item.requires || [])].map(String),
    optional: [...(item.optional || [])].map(String),
    clipboardRules: Array.isArray(item.clipboardRules)
      ? item.clipboardRules.map((rule) => ({
          name: String(rule.name || '规则'),
          pattern: String(rule.pattern || ''),
          example: String(rule.example || ''),
          action: String(rule.action || ''),
          matchType: rule.matchType,
          extensions: Array.isArray(rule.extensions) ? [...rule.extensions].map(String) : undefined,
          regex: rule.regex != null ? String(rule.regex) : undefined,
          regexFlags: rule.regexFlags != null ? String(rule.regexFlags) : undefined
        }))
      : [],
    features: Array.isArray(item.features)
      ? item.features.map((feature) => ({
          name: String(feature.name || '功能'),
          description: String(feature.description || ''),
          code: feature.code != null ? String(feature.code) : undefined,
          cmds: Array.isArray(feature.cmds)
            ? (JSON.parse(JSON.stringify(feature.cmds)) as PluginFeatureCmd[])
            : undefined
        }))
      : []
  }
}

/**
 * 从商店安装官方远程 Vue 插件。
 * 完整插件包与图标保存到本地后才登记，打开时从磁盘加载。
 */
async function downloadOfficialPluginFromStore(item: StoreCatalogItem): Promise<void> {
  // 只有客户端内置插件直接打开；官方托管远程插件仍需安装。
  if (item.builtin || item.runtime === 'builtin' || plugins.value.some((plugin) => plugin.code === item.code && plugin.pluginType === 'builtin')) {
    await openInstalledPluginFromStore(item.code)
    return
  }
  if (!currentUser.value) {
    setStatus('请先登录账号再安装插件')
    openPersonalCenter()
    return
  }
  const entryUrl = String(item.entryUrl || '').trim()
  // 远程 ESM 入口（去响应式后的纯字符串）。
  if (!entryUrl) {
    setStatus('该插件未提供远程入口地址')
    return
  }
  if (typeof window.toolzen.installRemotePlugin !== 'function') {
    setStatus('客户端未就绪：请完全重启应用后再安装（软重载不够）')
    return
  }
  try {
    // 安装载荷（纯数据）。
    const payload = buildStoreInstallPayload(item)
    plugins.value = await window.toolzen.installRemotePlugin(payload)
    if (typeof window.toolzen.reportStoreDownload === 'function') {
      void window.toolzen.reportStoreDownload(String(payload.code || ''))
      // 上报下载计数（失败静默）。
    }
    setStatus('已安装插件「' + payload.name + '」')
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : (typeof error === 'object' && error && 'message' in error)
        ? String((error as { message: unknown }).message)
        : String(error || '安装插件失败')
    // 归一化 IPC 错误文案。
    setStatus(message.includes('No handler') || message.includes('plugin:install-remote')
      ? '安装通道未注册：请完全退出后重启应用'
      : message)
  }
}

/**
 * 判断当前选中插件是否通过异步 Vue 组件宿主加载。
 *
 * 已安装插件使用 toolzen-plugin:// 本地资源入口，远程与本地调试插件使用 http(s) 入口，
 * 三者均交给 RemotePluginHost 加载，避免已安装插件误入旧插件管理页。
 * 历史 local 记录中的普通磁盘路径仍不进入此分支。
 */
function isSelectedRemoteVuePlugin(): boolean {
  const plugin = selectedPlugin.value
  // 当前插件。
  return Boolean(
    plugin
    && (plugin.pluginType === 'remote' || plugin.pluginType === 'local')
    && plugin.entry
    && /^(?:https?|toolzen-plugin):\/\//i.test(plugin.entry)
  )
}

/**
 * 当前选中插件是否使用客户端内置组件工作区。
 */
function isSelectedBuiltinWorkspacePlugin(): boolean {
  const plugin = selectedPlugin.value
  // 当前插件。
  return Boolean(plugin && plugin.pluginType === 'builtin' && builtinWorkspacePluginCodes.has(plugin.code))
}

/**
 * 关闭个人中心并恢复内容自适应高度。
 */
function closePersonalCenter(): void {
  if (isRecordingShortcut.value) void stopShortcutRecording()
  // 独立窗口形态下个人中心就是这个窗口的全部内容，「关闭」只能是关窗，不然会剩一个空壳。
  if (isAccountWindow) {
    void window.toolzen.closeAccountWindow()
    return
  }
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
    // 离开插件页：过场遮罩连同它的兜底定时器一起收掉，不留给下一次进来。
    finishPluginFrameLoading()
  }
  activeView.value = view
  scheduleAdaptiveWindowHeight()
}

/**
 * 加载应用数据。
 *
 * options.keepEditing 是给「另一个窗口改了本地数据」这条路径用的：正在编辑的设置表单
 * 与资料草稿不覆盖，其余照常对齐——两个窗口共用同一份数据，重读时不能把用户填了一半的
 * 表单抹掉。
 */
async function loadData(options: { keepEditing?: boolean } = {}): Promise<void> {
  const keepSettings = Boolean(options.keepEditing) && personalCenterOpen.value && personalCenterView.value === 'settings'
  // 设置页正开着：settings 直接绑在表单上，这一轮不动它。
  const keepProfileDraft = Boolean(options.keepEditing) && hasUnsavedProfileChanges.value
  // 资料页有未保存草稿：必须在覆盖 currentUser 之前判断，之后这个比较就失真了。
  const data = await window.toolzen.getData()
  // 应用持久化数据。
  currentUser.value = data.currentUser
  plugins.value = data.plugins
  logs.value = data.logs
  searchHistory.value = data.searchHistory
  recentLaunchers.value = data.recentLaunchers
  pinnedLaunchers.value = data.pinnedLaunchers
  if (!keepSettings) {
    Object.assign(settings, data.settings)
    committedWindowOpacity.value = normalizeWindowOpacity(settings.opacity)
    // 同步已提交透明度基准，供预览松开后回退。
  }
  if (!keepProfileDraft) {
    profileForm.nickname = data.currentUser?.nickname || ''
    profileForm.email = data.currentUser?.email || ''
    profileForm.avatar = data.currentUser?.avatar || ''
  }
  if (!selectedPlugin.value && plugins.value.length > 0) selectedPluginCode.value = plugins.value[0].code
}

/**
 * 另一个窗口改了本地数据：重新拉一次，让启动器与个人中心窗口看到同一份。
 */
async function handleAppDataChanged(): Promise<void> {
  try {
    await loadData({ keepEditing: true })
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '数据同步失败')
  }
}

/**
 * 加载辅助数据。
 */
async function loadAuxiliaryData(): Promise<void> {
  try {
    const [nextApplications, nextLogs, nextSearchHistory, nextRecentLaunchers, nextPinnedLaunchers] = await Promise.all([
      window.toolzen.listApplications(),
      window.toolzen.listLogs(),
      window.toolzen.listSearchHistory(),
      window.toolzen.listRecentLaunchers(),
      window.toolzen.listPinnedLaunchers()
    ])
    // 并行读取后的启动器辅助数据。
    applications.value = nextApplications
    logs.value = nextLogs
    searchHistory.value = nextSearchHistory
    recentLaunchers.value = nextRecentLaunchers
    pinnedLaunchers.value = nextPinnedLaunchers
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '辅助数据加载失败')
  }
}

/**
 * 提交登录或注册。
 */
async function performAuthSubmit(): Promise<void> {
  const isRegister = authMode.value === 'register'
  // 本次提交是否为注册。
  try {
    currentUser.value = isRegister
      ? await window.toolzen.registerUser({
        username: authForm.username,
        password: authForm.password,
        nickname: authForm.nickname,
        email: authForm.email.trim(),
        emailCode: authForm.emailCode.trim()
      })
      : await window.toolzen.loginUser({ username: authForm.username, password: authForm.password })
    await loadData()
    await loadAuxiliaryData()
    // 登录后静默对齐一次开发者身份，否则侧栏会把已有的开发者也显示成「申请插件开发者」。
    void loadDeveloperState(true)
    // 未读数同样得先对齐：官方在上次退出后回复过的话，侧栏这会儿就该亮红点。
    void refreshFeedbackUnread()
    resetAuthForm()
    // 登录成功后立即清掉凭据，避免退出登录时旧信息又出现在表单里。
    setStatus(isRegister ? '注册成功，已自动登录' : '登录成功')
  } catch (error) {
    // 登录要连服务端，失败信息可能较长（含服务端地址），给足阅读时间。
    setStatus(error instanceof Error ? error.message : (isRegister ? '注册失败' : '登录失败'), 6000)
  }
}

const { pending: isAuthSubmitting, run: submitAuth } = useAsyncAction(performAuthSubmit)
// 登录/注册提交：请求期间禁用按钮，并拦截连点重复提交。

/**
 * 上报客户端本地日志。
 */
async function performUploadClientLogs(): Promise<void> {
  try {
    const result = await window.toolzen.uploadClientLogs()
    // 服务端返回的日志上报结果。
    await loadAuxiliaryData()
    setStatus(`应用日志已上报（编号 ${result.id}，共 ${result.logCount} 条）`, 6000)
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '应用日志上报失败', 6000)
  }
}

const { pending: isUploadingLogs, run: uploadClientLogs } = useAsyncAction(performUploadClientLogs)
// 客户端日志上报：请求期间禁用账号区域按钮，并拦截重复提交。

const emailCodeCountdown = ref(0)
// 验证码重发冷却剩余秒数，0 表示可再次发送。
let emailCodeCountdownTimer: number | null = null
// 冷却倒计时定时器。

/**
 * 停止验证码重发倒计时。
 */
function clearEmailCodeCountdown(): void {
  if (emailCodeCountdownTimer !== null) {
    window.clearInterval(emailCodeCountdownTimer)
    emailCodeCountdownTimer = null
  }
  emailCodeCountdown.value = 0
}

/**
 * 启动验证码重发倒计时。
 */
function startEmailCodeCountdown(seconds: number): void {
  clearEmailCodeCountdown()
  emailCodeCountdown.value = Math.max(0, Math.floor(seconds))
  if (!emailCodeCountdown.value) return
  emailCodeCountdownTimer = window.setInterval(() => {
    emailCodeCountdown.value -= 1
    if (emailCodeCountdown.value <= 0) clearEmailCodeCountdown()
  }, 1000)
}

/**
 * 请求注册邮箱验证码。
 */
async function performSendEmailCode(): Promise<void> {
  const email = authForm.email.trim()
  // 待验证邮箱。
  if (!email) {
    setStatus('请先填写邮箱')
    return
  }
  try {
    const result = await window.toolzen.sendRegisterEmailCode({ email })
    // 验证码下发结果。
    startEmailCodeCountdown(result.resendSeconds)
    setStatus(
      result.devCodeLogged
        ? '服务端未配置 SMTP，验证码已打印到后端控制台'
        : `验证码已发送至 ${email}，${Math.round(result.ttlSeconds / 60)} 分钟内有效`,
      6000
    )
  } catch (error) {
    // 发信要连服务端与 SMTP，失败信息可能较长，给足阅读时间。
    setStatus(error instanceof Error ? error.message : '验证码发送失败', 6000)
  }
}

const { pending: isSendingEmailCode, run: sendEmailCode } = useAsyncAction(performSendEmailCode)
// 验证码发送：请求期间禁用按钮，并拦截连点重复发送。

/**
 * 清空登录 / 注册表单，避免用户名密码在切换或退出后残留。
 */
function resetAuthForm(): void {
  Object.assign(authForm, { username: '', password: '', nickname: '', email: '', emailCode: '' })
  clearEmailCodeCountdown()
  // 表单清空等同于放弃这次注册，冷却也一并归零，换个邮箱可以立刻重发。
}

/**
 * 设置认证模式为登录。
 */
function setLoginMode(): void {
  if (authMode.value !== 'login') resetAuthForm()
  // 仅在真正切换时清空，重复点击当前标签不该清掉正在输入的内容。
  authMode.value = 'login'
}

/**
 * 设置认证模式为注册。
 */
function setRegisterMode(): void {
  if (authMode.value !== 'register') resetAuthForm()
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
 * 判断是否插件视图。
 */
function isPluginsView(): boolean {
  return isView('plugins')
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
  if (authMode.value === 'login') setRegisterMode()
  else setLoginMode()
}

/**
 * 退出当前账号。
 */
async function performLogout(): Promise<void> {
  try {
    await window.toolzen.logoutUser()
    plugins.value = plugins.value.filter((plugin) => plugin.pluginType === 'builtin')
    // 退出后立即移除界面中的非内置插件，避免等待数据重载期间仍可打开。
    await loadData()
    // 退出后立即同步主进程清理后的插件列表，只保留官方内置插件。
    currentUser.value = null
    pinnedLaunchers.value = []
    resetDeveloperState()
    // 换账号后开发者身份必然不同，留着上一位的状态会让侧栏显示错误的入口。
    resetFeedbackState()
    // 工单和未读数同理，都是上一位账号的东西。
    authMode.value = 'login'
    resetAuthForm()
    // 退出后账号页会切回登录/注册面板，这里保证它是干净的登录态。
    resetProfileFormFromUser()
    hideContextMenu()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '退出登录失败')
  }
}

const { pending: isLoggingOut, run: logout } = useAsyncAction(performLogout)
// 退出登录：请求期间禁用按钮，并拦截连点。

/**
 * 服务端拒绝了本地令牌：主进程那边已经把登录态清干净，这里把界面对齐。
 *
 * 令牌有效期 7 天，过期时客户端不会收到任何通知——不做这次对齐，界面会一直显示
 * 已登录，而每个要联网的操作都报错，用户根本看不出该去重新登录。
 */
function handleSessionExpired(): void {
  void loadData()
  // 令牌失效后立即同步主进程清理后的插件列表，只保留官方内置插件。
  plugins.value = plugins.value.filter((plugin) => plugin.pluginType === 'builtin')
  // 令牌失效后立即移除界面中的非内置插件。
  if (!currentUser.value) return
  currentUser.value = null
  pinnedLaunchers.value = []
  resetDeveloperState()
  resetFeedbackState()
  authMode.value = 'login'
  resetAuthForm()
  resetProfileFormFromUser()
  setStatus('登录状态已过期，请重新登录', 6000)
}

/**
 * 隐藏主窗口。
 */
async function minimizeWindow(): Promise<void> {
  await window.toolzen.minimizeWindow()
}

/**
 * 退出应用。
 */
async function closeWindow(): Promise<void> {
  await window.toolzen.closeWindow()
}

/**
 * 执行搜索结果动作。
 */
async function runSearchResult(result: SearchResult): Promise<void> {
  const searchKeyword = keyword.value || result.title
  // 执行搜索结果前保存的搜索关键词。
  await result.action()
  // 搜索历史只收「应用」。插件、编码功能这些本身就是搜索结果里的独立条目，
  // 再记一笔只会重复出一张没有图标、点了仅回填输入框的卡片；而它们的 keyword
  // 存的往往是被处理的原文（Base64 密文、带 token 的长 URL），既是垃圾也是隐私风险。
  // 历史项自己更不能记：它的动作只是把原关键词填回输入框重新搜一次，
  // 记账会让同一条记录每点一次就复制一条，把有用的历史挤出上限。
  // 主进程的 addSearchHistoryRecord 有同样的闸门，这里提前挡掉只是为了少发一次 IPC。
  if (result.type !== '应用') return
  searchHistory.value = await window.toolzen.addSearchHistory({ keyword: searchKeyword, resultType: result.type, title: result.title, description: result.description })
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
 * 没有显式进入动作时，按当前上下文拼一个默认的。
 *
 * 剪贴板里正放着一批文件、插件又声明了 clipboard:read 时按文件进入：用户「复制文件 → 唤起 →
 * 搜插件名 → 回车」这条路也就拿得到文件列表，不必非得点那张快捷识别卡片。
 */
function buildDefaultEnterAction(plugin: PluginRecord, seed: string): PluginEnterAction {
  const files = clipboardFiles.value
  // 当前剪贴板里的文件候选。
  if (!seed && files.length && (plugin.permissions || []).includes('clipboard:read')) {
    const enterAction = getPluginFileEnterAction(plugin, files, clipboardFileMetadata.value)
    // 按插件名称打开时同样应用文件规则，避免绕过扩展名限制。
    if (enterAction) return enterAction
    if (!hasPluginFileRules(plugin)) return { code: 'clipboard', type: 'file', payload: files.join('\n'), files: [...files] }
  }
  return { code: 'main', type: seed ? 'text' : 'open', payload: seed }
}

/**
 * 打开插件并记录插件本身；seedText 传给本次打开的组件插件；
 * enterAction 为 feature cmds 命中信息（省略时按纯打开/文本进入构造）。
 */
async function openPlugin(code: string, seedText = '', enterAction?: PluginEnterAction): Promise<void> {
  // 这个插件要是已经开成独立窗口了，就把它调到前面，主窗体这边什么都不做：
  // 再开一份的话两边各改各的（会话、草稿都不互通），用户会以为哪边坏了。
  // 放在 encoding_assistant 那个分支之前——它也是能分离的。
  if (await window.toolzen.enterPluginWindow({ pluginCode: code, initialText: seedText.trim() })) return
  if (code === 'encoding_assistant') {
    await openEncodingAssistant(encodingOperation.value, seedText)
    return
  }
  let plugin = plugins.value.find((item) => item.code === code)
  // 当前打开的插件。
  if (!plugin) {
    setStatus('插件不存在或已卸载')
    return
  }
  if (plugin.pluginType === 'remote' && /^toolzen-plugin:\/\//i.test(plugin.entry || '') && typeof window.toolzen.ensureLocalPlugin === 'function') {
    const installed = await window.toolzen.ensureLocalPlugin(code)
    // 从本地记录取回后台已完成的更新，不发起商店请求。
    plugins.value = installed
    plugin = installed.find((item) => item.code === code)
    if (!plugin) return
  }
  selectedPluginCode.value = code
  const enteringPluginView = activeView.value !== 'plugins'
  // 是不是从别的视图进来的：只有这一种情况窗口高度要变，也只有这一种要挂过场遮罩。
  activeView.value = 'plugins'
  // 遮罩要在插件内容第一次绘制之前就立起来，所以紧跟着切视图这一句，不等后面的 await。
  if (enteringPluginView) beginPluginFrameLoading(isSelectedRemoteVuePlugin())
  // 打开前的自动更新：先查商店有没有新版本，有就装上再进。
  // 必须在下面把 selectedPluginCode 定下来之后、插件真正挂载之前做——
  // RemotePluginHost 是按 selectedPlugin 的 entry/version 加载模块的，先更新完再让它挂载，
  // 就不会出现「加载旧版本 → 更新 → 再加载一次」的双份网络开销。
  const updated = await ensurePluginUpToDate(plugin)
  // 更新后的插件记录（entry/version 可能是新的）。
  const effectivePlugin = updated || plugin
  const seed = seedText.trim()
  // 规范化后的初始输入。
  remotePluginSeedText.value = seed
  // 远程插件本次打开的初始文本（剪贴板识别 / 搜索）。
  remotePluginSubtitle.value = ''
  // 上一个插件写在标题栏上的副标题不能留给下一个插件，等它自己再调 setSubtitle。
  remotePluginEnterAction.value = enterAction || buildDefaultEnterAction(effectivePlugin, seed)
  // 本次进入动作（供插件 onPluginEnter / getEnterAction）。
  if (seed) pluginInput.value = seed
  keyword.value = ''
  // 内容仅用于本次打开，离开搜索页后立即清除搜索框副本。
  recentLaunchers.value = await window.toolzen.addRecentLauncher({
    itemKey: 'plugin:' + effectivePlugin.code,
    itemType: 'plugin',
    title: effectivePlugin.name,
    description: effectivePlugin.description,
    icon: getPluginIconUrl(effectivePlugin),
    pluginCode: effectivePlugin.code
  })
  scheduleAdaptiveWindowHeight()
}

/**
 * 本地副本直接打开；旧记录先落盘，版本更新由启动或网络恢复后的后台任务处理。
 * 下载失败继续保留当前版本，后台更新避开正在使用的插件。
 */
async function ensurePluginUpToDate(plugin: PluginRecord, background = false): Promise<PluginRecord | null> {
  // 只有商店托管的三方远程插件才谈得上更新：内置插件随客户端走，本地调试插件归开发者专区管。
  if (plugin.pluginType !== 'remote') return null
  if (/^toolzen-plugin:\/\//i.test(plugin.entry || '') && !background) return null
  if (background && activeView.value === 'plugins' && selectedPluginCode.value === plugin.code) return null
  if (typeof window.toolzen.getStorePlugin !== 'function') return null
  // 无网络时直接跳过，别让插件在离线状态下多等一次超时。
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null
  try {
    if (!/^toolzen-plugin:\/\//i.test(plugin.entry || '') && typeof window.toolzen.ensureLocalPlugin === 'function') {
      const nextPlugins = await window.toolzen.ensureLocalPlugin(plugin.code)
      // 已完整保存到本地的历史安装记录。
      const local = nextPlugins.find((item) => item.code === plugin.code)
      // 当前插件的本地副本。
      plugins.value = nextPlugins
      if (local && /^toolzen-plugin:\/\//i.test(local.entry || '')) {
        if (!background) return local
        plugin = local
      }
    }
    const catalogItem = await window.toolzen.getStorePlugin(plugin.code) as StoreCatalogItem | null
    // 用于更新判定的公开商店版本。
    const decision = resolvePluginUpdate(
      { code: plugin.code, version: plugin.version, entry: plugin.remoteEntry || plugin.entry },
      catalogItem || undefined
    )
    // 商店是否发布了比当前本地安装更新的版本。
    if (!decision.needed || !decision.entryUrl) return null
    // 命中更新：把遮罩文案换成「正在更新」，让用户知道这次多等的是什么。
    if (!background) pluginFrameLoadingMessage.value = `正在更新「${plugin.name}」…`
    const item = catalogItem as StoreCatalogItem
    // 需要安装的完整商店版本。
    const payload = buildStoreInstallPayload(item)
    // 交给主进程下载并保存的安装参数。
    const nextPlugins = await window.toolzen.installRemotePlugin(payload)
    // 已经落盘的新版本列表。
    const activePlugin = plugins.value.find((entry) => entry.code === selectedPluginCode.value)
    // 后台下载期间可能已经打开的插件，当前使用保持原版本。
    plugins.value = background && activeView.value === 'plugins' && activePlugin
      ? nextPlugins.map((entry) => entry.code === activePlugin.code ? activePlugin : entry)
      : nextPlugins
    // 旧版本的模块缓存要清掉：不清的话下面按新 entry/version 加载时，
    // 万一 entry 没变（只改了内容）会命中旧模块。
    clearRemotePluginCache(String(plugin.entry || '').trim() || undefined)
    const refreshed = nextPlugins.find((entry) => entry.code === plugin.code) || null
    // 已安装的新版本记录。
    if (refreshed && !background) setStatus(`已更新「${refreshed.name}」到 v${refreshed.version}`)
    return refreshed
  } catch (error) {
    // 更新失败一律静默放行：用户要的是打开插件，不是看一条更新失败的红字。
    // 真加载不了时，下面那条「入口取不到 → 回退到商店最新版」的兜底会接手。
    console.warn('[plugin-update] 打开前自动更新未完成：' + (error instanceof Error ? error.message : String(error)))
    return null
  }
}

let refreshingInstalledPluginFiles = false
// 启动、账号变化与网络恢复共用一次后台下载，避免重复迁移。

/** 在后台迁移旧安装并更新空闲插件，离线与下载失败均保留原记录。 */
async function refreshInstalledPluginFiles(): Promise<void> {
  if (refreshingInstalledPluginFiles || !currentUser.value || navigator.onLine === false
    || typeof window.toolzen.ensureLocalPlugin !== 'function') return
  refreshingInstalledPluginFiles = true
  const userId = currentUser.value.id
  // 发起后台任务的账号，账号切换后停止后续处理。
  try {
    for (const plugin of [...plugins.value]) { // 逐个完成本地留存，避免同时下载大量包。
      if (currentUser.value?.id !== userId) break
      if (plugin.pluginType !== 'remote') continue
      try {
        const nextPlugins = await window.toolzen.ensureLocalPlugin(plugin.code)
        // 已保存或已修复的安装记录。
        if (currentUser.value?.id !== userId) break
        const current = nextPlugins.find((item) => item.code === plugin.code)
        // 本次后台下载使用的当前插件版本。
        const activePlugin = plugins.value.find((item) => item.code === selectedPluginCode.value)
        // 当前正在使用的本地插件，后台处理其他插件时保留它的版本。
        plugins.value = activeView.value === 'plugins' && activePlugin && /^toolzen-plugin:\/\//i.test(activePlugin.entry || '')
          ? nextPlugins.map((item) => item.code === activePlugin.code ? activePlugin : item)
          : nextPlugins
        if (current) await ensurePluginUpToDate(current, true)
      } catch (error) {
        // 网络不可达时不改变已安装插件，也不向用户显示安装错误。
        console.warn('[plugin-local] 本地留存未完成：' + (error instanceof Error ? error.message : String(error)))
      }
    }
  } finally {
    refreshingInstalledPluginFiles = false
  }
}

/** 网络恢复时继续保存历史安装的插件文件和图标。 */
function handleInstalledPluginOnline(): void {
  void refreshInstalledPluginFiles()
}

watch(() => currentUser.value?.id, () => { if (!isAccountWindow) void refreshInstalledPluginFiles() })

/**
 * 插件 api.redirect 跨插件跳转（pluginApi 派发的自定义事件）。
 */
function handlePluginRedirect(event: Event): void {
  const detail = (event as CustomEvent<PluginRedirectDetail>).detail
  // 跳转载荷。
  if (!detail?.code) return
  void openPlugin(detail.code, detail.payload || '', { code: 'redirect', type: detail.payload ? 'text' : 'open', payload: detail.payload || '' })
}

/**
 * 开发者专区点「打开调试」：主进程唤出本窗体后，要求在这里打开那个调试插件。
 *
 * 主进程已经按插件表校验过一遍，这里只负责把界面推到插件页。仍要自己刷一次插件表：
 * 插件是刚登记 / 刚重载的时候，本窗体可能还停在旧的 plugins 上，openPlugin 会判成「插件不存在」。
 * 个人中心与插件商店是盖在工作区上的浮层，不收起来就看不到插件页。
 */
async function handlePluginOpenRequest(payload: { pluginCode: string }): Promise<void> {
  const code = String(payload?.pluginCode || '').trim()
  // 待打开的插件编码。
  if (!code) return
  if (!plugins.value.some((item) => item.code === code)) await loadDevPlugins(true)
  if (personalCenterOpen.value) closePersonalCenter()
  if (pluginStoreOpen.value) closePluginStore()
  await openPlugin(code)
}

/**
 * 远程插件模块加载失败时的兜底：本地入口取不到，就切到商店最新版入口重试一次。
 *
 * 为什么需要它：服务端只保留最近几个版本的文件，而用户本地记录的 entry 指向的是
 * **他安装那一刻的版本**。装了 2.0.4 的人，在 2.0.4 被清理掉之后打开插件，拿到的就是
 * 一句 `Failed to fetch dynamically imported module`——网络没问题、插件也没坏，
 * 只是那个版本的文件已经不在了。用户对此无能为力，只能自己发现「商店里有新版、重装一下」。
 *
 * 这里替他做掉：问一次商店，把入口切到最新版并重装元数据，然后重挂组件。
 *
 * 三个必须守住的前提：
 *   - 每个插件**每次打开只兜底一次**：否则商店也拿不到时（离线）会来回重试成死循环
 *   - 只对商店托管的三方远程插件做：内置插件随客户端走、本地调试插件归开发者专区管
 *   - 兜底失败就维持原来的错误提示：至少要让用户看到「加载失败」和重试按钮，而不是一片空白
 */
async function handleRemotePluginLoadFailed(message: string): Promise<void> {
  const plugin = selectedPlugin.value
  if (!plugin) return
  if (plugin.pluginType !== 'remote' || plugin.official === true) return
  if (typeof window.toolzen.getStorePlugin !== 'function') return
  // 每次打开只兜底一次：用「插件 code + 当前 entry」做键，
  // 换插件或换入口后允许再兜底一次，同一个入口不重复试。
  const attemptKey = `${plugin.code}@${plugin.entry || ''}`
  if (pluginUpdateFallbackTried.has(attemptKey)) return
  pluginUpdateFallbackTried.add(attemptKey)
  try {
    const catalogItem = await window.toolzen.getStorePlugin(plugin.code) as StoreCatalogItem | null
    const nextEntry = String(catalogItem?.entryUrl || '').trim()
    const nextVersion = String(catalogItem?.version || '').trim()
    // 商店也没给出不同的入口，就没有可切的东西，保留原错误。
    if (!nextEntry || nextEntry === String(plugin.entry || '').trim()) return
    pluginFrameLoadingMessage.value = `正在更新「${plugin.name}」…`
    const payload = buildStoreInstallPayload(catalogItem as StoreCatalogItem)
    const nextPlugins = await window.toolzen.installRemotePlugin(payload)
    plugins.value = nextPlugins
    clearRemotePluginCache(String(plugin.entry || '').trim() || undefined)
    // 重挂 RemotePluginHost：entry/version 变了，watch 会清掉错误并重新加载。
    selectedPluginCode.value = ''
    await nextTick()
    selectedPluginCode.value = plugin.code
    setStatus(`「${plugin.name}」的本地版本已失效，已切换到 v${nextVersion || '最新版'}`)
  } catch (error) {
    // 兜底本身失败（离线、服务端异常）就维持原样：用户至少还能看到错误与「重新加载插件」。
    console.warn('[plugin-update] 入口失效兜底未成功：' + (error instanceof Error ? error.message : String(error)))
    // 让下次打开还能再试一次——这一次失败可能是瞬时的网络问题。
    pluginUpdateFallbackTried.delete(attemptKey)
  }
}

/**
 * 打开编码助手并带入待处理文本；autoRun 为 true 时自动执行转换。
 */
async function openEncodingAssistant(operation: EncodingOperation, input: string, autoRun = false): Promise<void> {
  const enteringPluginView = activeView.value !== 'plugins'
  // 是不是从别的视图进来的：换功能（已经在插件页里）窗口高度不变，不必挂过场遮罩。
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
  // 编码助手是内置组件，挂载不用等网络，遮罩只等窗口高度落地。
  if (enteringPluginView) beginPluginFrameLoading(false)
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
  recentLaunchers.value = await window.toolzen.addRecentLauncher({ itemKey: 'encoding:' + operation, itemType: 'plugin', title: operationDefinition.label, description: '编码助手', pluginCode: 'encoding_assistant:' + operation })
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
 * 宿主标题栏「返回启动器」：按当前插件分支走各自现成的退出路径。
 */
function closePluginFrame(): void {
  if (selectedPlugin.value?.code === 'encoding_assistant') {
    closeEncodingAssistant()
    return
  }
  switchView('search')
}

/**
 * 宿主标题栏双击分离：把动作转给当前插件工作区组件。
 *
 * 顶栏归宿主，但分离要带走的内容只有插件自己知道，所以统一契约是插件组件暴露 requestDetach，
 * 宿主顺着这条链路调下来（三方插件那份由 RemotePluginHost 提供，插件不写代码也能被分离）。
 */
function detachPluginFrame(): void {
  pluginWorkspaceRef.value?.requestDetach?.()
}

/**
 * 将当前编码助手功能分离为不随主窗体失焦隐藏的独立窗口。
 */
async function detachEncodingAssistant(options: { featureCode: string; initialText: string; initialOutput: string }): Promise<void> {
  const operationDefinition = getEncodingDefinition(encodingOperation.value)
  // 当前编码助手功能定义。
  try {
    const opened = await window.toolzen.openPluginWindow({
      pluginCode: 'encoding_assistant',
      featureCode: options.featureCode,
      initialText: options.initialText,
      initialOutput: options.initialOutput,
      title: `编码助手 · ${operationDefinition.label}`,
      width: 920,
      height: 720
    })
    // 独立窗口是否已创建或聚焦。
    if (opened) closeEncodingAssistant()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '编码助手分离失败')
  }
}

/**
 * 将当前内置插件分离为独立窗口。
 *
 * options.handoff 是插件交出来的流交接描述（正在生成时才有）：独立窗口是全新的渲染进程，
 * 这一轮跑到哪儿只有主进程那条流知道，所以要把流一起交过去，否则回答会停在分离那一刻。
 */
async function detachBuiltinPlugin(options: { featureCode: string; initialText: string; initialOutput?: string; handoff?: PluginStreamHandoff | null }): Promise<void> {
  const plugin = selectedPlugin.value
  // 当前准备分离的内置插件。
  if (!plugin) return
  try {
    const opened = await window.toolzen.openPluginWindow({
      pluginCode: plugin.code,
      featureCode: options.featureCode || remotePluginEnterAction.value?.code || 'main',
      initialText: options.initialText,
      // 插件已经产出的内容（翻译的译文、编码助手的输出）：不带过去的话，分离一下结果就没了。
      initialOutput: options.initialOutput || '',
      title: plugin.name,
      width: 960,
      height: 720,
      handoff: options.handoff || null
    })
    // 独立窗口是否已创建或聚焦。
    if (opened) switchView('search')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '插件分离失败')
  }
}

/**
 * 切换插件启用状态。
 */
async function togglePlugin(code: string) {
  plugins.value = await window.toolzen.togglePlugin(code)
  setStatus('插件状态已更新')
}

/**
 * 导入本地插件目录（与开发者专区里登记调试插件是同一条路径）。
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
  try {
    const nextPlugins = await window.toolzen.importPlugin()
    // 主进程返回的最新插件列表（取消对话框时通常仍为原列表）。
    plugins.value = nextPlugins
    // 覆盖同一个编码时总数不变，所以这里只把「确实多了一个」当作新增来报。
    if (nextPlugins.length > previousCount) {
      setStatus('插件已导入')
      return
    }
    if (pluginStoreOpen.value) {
      setStatus('未选择插件或已取消导入')
    }
  } catch (error) {
    // 选错目录（没有 manifest.json、入口不存在、编码与内置插件冲突）都从这里出来，
    // 主进程给的错误已经说清是哪一条，原样透出比再包一层「导入失败」有用。
    setStatus(toErrorMessage(error, '导入插件失败'), 5000)
  }
}

// ---- 反馈与意见 ----

const feedbackItems = ref<FeedbackRecord[]>([])
// 当前账号提交过的反馈列表。
const feedbackDetail = ref<FeedbackDetail | null>(null)
// 正在查看的那条工单；null 表示停在列表。
const feedbackUnread = ref(0)
// 未读回复条数，侧栏红点看它。由主进程轮询推送，也在每次请求回包时顺手更新。
const isFeedbackLoading = ref(false)
// 列表加载中。
const isFeedbackDetailLoading = ref(false)
// 详情加载中。
const isFeedbackSubmitting = ref(false)
// 新反馈提交中。
const isFeedbackReplying = ref(false)
// 追问提交中。
const feedbackError = ref('')
// 反馈面板的错误提示。

/**
 * 只把未读条数对齐一次，不动列表。
 *
 * 主进程有一条轮询会主动推未读数，这里补的是它推不到的时机：刚登录、刚启动。
 * 静默失败——红点少亮一会儿不值得弹一条错误，下一轮轮询会补上。
 */
async function refreshFeedbackUnread(): Promise<void> {
  if (!currentUser.value) return
  try {
    feedbackUnread.value = await window.toolzen.getFeedbackUnread()
  } catch {
    // 服务端不可达时保持上一次的数字。
  }
}

/**
 * 清空反馈相关状态。换账号时必须调用，否则会把上一位的工单留给下一位。
 */
function resetFeedbackState(): void {
  feedbackItems.value = []
  feedbackDetail.value = null
  feedbackUnread.value = 0
  feedbackError.value = ''
  resetFeedbackShots()
  if (personalCenterView.value === 'feedback') personalCenterView.value = 'account'
}

/**
 * 拉取反馈列表。
 *
 * silent 用于启动与登录后的预热：那两处用户并没有主动要看这一页，服务端不可达时弹一条
 * 错误只是噪声，等他真点进来再报。
 */
async function loadFeedbackList(silent = false): Promise<void> {
  if (!currentUser.value) return
  isFeedbackLoading.value = true
  if (!silent) feedbackError.value = ''
  try {
    const state = await window.toolzen.listFeedback()
    // 反馈列表与未读条数。
    feedbackItems.value = state.items
    feedbackUnread.value = state.unread
  } catch (error) {
    if (!silent) feedbackError.value = toErrorMessage(error, '读取反馈列表失败')
  } finally {
    isFeedbackLoading.value = false
  }
}

/**
 * 打开一条工单的对话。
 *
 * 服务端在这次请求里就把这条的未读位清了，所以本地也要同步改掉列表里那一行——
 * 否则退回列表还挂着红点，得再刷一次才消失。
 */
async function openFeedbackDetail(id: number): Promise<void> {
  isFeedbackDetailLoading.value = true
  feedbackError.value = ''
  try {
    const state = await window.toolzen.getFeedbackDetail(id)
    // 工单详情与未读条数。
    feedbackDetail.value = state.item
    feedbackUnread.value = state.unread
    feedbackItems.value = feedbackItems.value.map(
      (item) => (item.id === id ? { ...item, userUnread: false } : item)
    )
  } catch (error) {
    feedbackError.value = toErrorMessage(error, '读取反馈详情失败')
  } finally {
    isFeedbackDetailLoading.value = false
  }
}

/** 从对话退回列表，顺手把列表刷新到最新（状态可能刚被追问推回待处理）。 */
function closeFeedbackDetail(): void {
  feedbackDetail.value = null
  feedbackError.value = ''
  void loadFeedbackList(true)
}

/** 提交一条新反馈。成功后直接落在这条工单的对话里，不用再从列表找回去。 */
async function submitFeedback(payload: FeedbackInput): Promise<void> {
  isFeedbackSubmitting.value = true
  feedbackError.value = ''
  try {
    const state = await window.toolzen.submitFeedback(payload)
    // 新建的工单与未读条数。
    feedbackDetail.value = state.item
    feedbackUnread.value = state.unread
    resetFeedbackShots()
    setStatus('反馈已提交，官方回复后会在这里提醒你')
    await loadFeedbackList(true)
  } catch (error) {
    feedbackError.value = toErrorMessage(error, '提交反馈失败')
  } finally {
    isFeedbackSubmitting.value = false
  }
}

/** 在当前工单下追问。 */
async function replyFeedback(content: string): Promise<void> {
  const id = feedbackDetail.value?.id
  // 当前工单 ID。
  if (!id) return
  isFeedbackReplying.value = true
  feedbackError.value = ''
  try {
    const state = await window.toolzen.replyFeedback({ id, content })
    // 追问后的工单与未读条数。
    feedbackDetail.value = state.item
    feedbackUnread.value = state.unread
    setStatus('追问已提交')
    await loadFeedbackList(true)
  } catch (error) {
    feedbackError.value = toErrorMessage(error, '提交追问失败')
  } finally {
    isFeedbackReplying.value = false
  }
}

// ---- 打赏 ----

const donationConfig = ref<DonationConfig | null>(null)
// 后台「系统设置 - 打赏」的当前配置，null 表示还没成功读到（开关状态未知）。
const isDonationLoading = ref(false)
// 配置读取中。
const donationError = ref('')
// 打赏面板的错误提示，一般是连不上服务端。

/**
 * 侧栏那一项要不要出现。
 *
 * 判据只有后台开关，与登录态无关——打赏不需要账号。配置还没读到或临时读取失败时先保留入口，
 * 让已安装客户端在服务端抖动时仍能进入页面并手动刷新，而不是把菜单静默隐藏。
 */
const donationEnabled = computed(() => Boolean(donationConfig.value?.enabled))

/**
 * 侧栏那一项的可见性。
 *
 * 比 donationEnabled 多一种情况：已经停在打赏页上（独立窗口带着 ?view=donation 起来、
 * 或配置读取失败）时那一项也得在，否则右侧明明是打赏页、左侧却没有一项是选中的。
 */
const isDonationNavVisible = computed(() => donationConfig.value === null || donationEnabled.value || personalCenterView.value === 'donation')

/**
 * 读取打赏配置。
 *
 * force 给面板上的「刷新」用：后台刚换了收款码，用户手上这份还是旧的——这一下会穿过主进程那层
 * 缓存直连服务端并重新下载收款码。平时（打开个人中心、点进这一页）不强制，读到一次就够，
 * 不必每次切侧栏都发一遍请求；主进程那边还落了盘，重开软件也不会再打扰图床（「没开」那条负结果除外，
 * 它只压 60 秒）。
 * 失败时不清掉已经读到的配置——一次网络抖动不该让整项菜单消失。
 */
async function loadDonationConfig(force = false): Promise<void> {
  if (isDonationLoading.value) return
  // 手上这份是「没开」时不算数，要重新确认：入口恰恰是关着的时候才不出现，而能强制刷新的那颗按钮
  // 就在进不去的打赏页里——不重新问一次，用户在后台打开开关后只能重启客户端才看得见。
  // 重新问的代价由主进程兜着：负结果的缓存只有 60 秒，短时间内反复开个人中心不会反复打服务端。
  if (donationConfig.value && !force && donationConfig.value.enabled) return
  isDonationLoading.value = true
  donationError.value = ''
  try {
    donationConfig.value = await window.toolzen.getDonationConfig(force)
    // 后台把开关关掉了：正停在这一页的人要退回账号页，不能留在一个菜单里已经没有的页面上。
    if (!donationConfig.value.enabled && personalCenterView.value === 'donation') personalCenterView.value = 'account'
  } catch (error) {
    donationError.value = toErrorMessage(error, '读取打赏配置失败')
  } finally {
    isDonationLoading.value = false
  }
}

// ---- 开发者专区 ----

const developerApplication = ref<DeveloperApplication | null>(null)
// 当前账号最近一次插件开发者申请，null 表示从未申请。
const isDeveloperStateLoading = ref(false)
// 申请状态加载中。
const isDeveloperSubmitting = ref(false)
// 申请提交中。
const developerError = ref('')
// 申请面板的错误提示。

/**
 * 当前账号是否具备插件开发者权限（管理员与创始人天然具备）。
 *
 * 从 currentUser 推导而不是等接口回包：角色随账号资料一起缓存在本地，接口只负责把它
 * 刷新到最新。若单独用一个 ref 存服务端结果，开发者在启动瞬间会先看到「申请插件开发者」，
 * 服务端不可达时更是一直停在那个错误的入口上。
 */
const isDeveloperAccount = computed(() => Boolean(currentUser.value?.isDeveloper))

/**
 * 当前账号是否管理员 / 创始人。
 *
 * 商店的「审核专区」按它显示：待审插件是还没发布的代码，只有能审核的人才该看到入口。
 * 与开发者权限分开判——开发者只能管自己的插件，审核要看所有人的待审件。
 * 真正的闸门在服务端（要 plugins.view），这里只决定要不要画出那个入口。
 */
const isReviewerAccount = computed(() => {
  const role = currentUser.value?.role
  return role === 'admin' || role === 'founder'
})

/** 个人中心侧栏那一项的文案，也是「申请」与「专区」两态的唯一判据。 */
const developerNavLabel = computed(() => (isDeveloperAccount.value ? '开发者专区' : '申请插件开发者'))

/** 个人中心顶部标题。五个子页面各自一句，堆在模板里的三元表达式已经读不动了。 */
const personalCenterTitle = computed(() => {
  if (personalCenterView.value === 'developer') return developerNavLabel.value
  if (personalCenterView.value === 'feedback') return '反馈与意见'
  if (personalCenterView.value === 'donation') return '打赏'
  return personalCenterView.value === 'account' ? '我的账号' : '设置'
})

/** 个人中心顶部副标题。 */
const personalCenterSubtitle = computed(() => {
  if (personalCenterView.value === 'developer') {
    // 与卡片内的说明分工：这里讲「要做什么」，卡片里讲「通过后能得到什么」，避免两处重复。
    return isDeveloperAccount.value ? '在独立窗口中调试本地插件并进入开发者后台' : '说明你想做的插件，并留一个联系方式'
  }
  if (personalCenterView.value === 'feedback') {
    return feedbackDetail.value ? '这条反馈的完整对话' : '提建议、报问题，官方会在这里回复你'
  }
  if (personalCenterView.value === 'donation') return '完全自愿，打不打赏都能用全部功能'
  if (personalCenterView.value === 'account') {
    return currentUser.value ? '管理账号资料和安全信息' : '登录后可安装插件并同步账号数据'
  }
  return '调整启动、主题和同步选项'
})

/** 把 IPC 错误收敛成一句可读文案。 */
function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

/**
 * 清空开发者相关状态。换账号时必须调用，否则会把上一位的身份留给下一位。
 *
 * 不必清开发者身份：它由 currentUser 推导，登出把 currentUser 置空就一起没了。
 */
function resetDeveloperState(): void {
  developerApplication.value = null
  developerError.value = ''
  if (personalCenterView.value === 'developer') personalCenterView.value = 'account'
}

/**
 * 读取申请状态与角色。
 *
 * 角色以服务端为准：管理员通过申请后客户端收不到任何通知，只有这次请求能把本地缓存的
 * 角色刷新掉，侧栏那一项才会从「申请插件开发者」翻成「开发者专区」。
 *
 * silent 用于启动与登录后的预热：那两处用户并没有主动要看这一页，服务端不可达时
 * 弹一条错误只是噪声，等他真点进来再报。
 */
async function loadDeveloperState(silent = false): Promise<void> {
  if (!currentUser.value) return
  isDeveloperStateLoading.value = true
  developerError.value = ''
  try {
    const state = await window.toolzen.getDeveloperApplication()
    // 服务端返回的申请与角色。
    developerApplication.value = state.application
    // 覆盖 currentUser 就等于更新了开发者身份：isDeveloperAccount 从它推导。
    if (state.currentUser) currentUser.value = state.currentUser
    if (state.isDeveloper) await loadDevPlugins(silent)
  } catch (error) {
    if (!silent) developerError.value = toErrorMessage(error, '读取申请状态失败')
  } finally {
    isDeveloperStateLoading.value = false
  }
}

/** 提交插件开发者申请。 */
async function submitDeveloperApplication(payload: DeveloperApplicationInput): Promise<void> {
  isDeveloperSubmitting.value = true
  developerError.value = ''
  try {
    const state = await window.toolzen.submitDeveloperApplication(payload)
    // 提交结果。角色不会因为提交而改变，这里只更新申请记录。
    developerApplication.value = state.application
    setStatus('申请已提交，请等待审核')
  } catch (error) {
    developerError.value = toErrorMessage(error, '提交申请失败')
  } finally {
    isDeveloperSubmitting.value = false
  }
}

/**
 * 启动本地调试插件的托管服务，并把调试插件同步进启动器的插件列表。
 *
 * 调试插件的登记、重载与移除都搬到了开发者专区独立窗口，启动器这边只关心两件事：
 * 列表里有它们，以及托管服务已经起来——它们的入口是 127.0.0.1 上的 http 地址，
 * 服务没起来点开就是一个加载失败的空插件。
 */
async function loadDevPlugins(silent = false): Promise<void> {
  try {
    const result = await window.toolzen.listDevPlugins()
    plugins.value = result.plugins
  } catch (error) {
    if (!silent) developerError.value = toErrorMessage(error, '读取调试插件失败')
  }
}

/**
 * 打开（或聚焦）开发者专区独立窗口。
 *
 * 是否允许打开由主进程按服务端角色判定，这里只负责把失败原因说清楚——
 * 本地缓存的角色可能已经被后台撤销。
 */
async function openDeveloperWindow(): Promise<void> {
  developerError.value = ''
  try {
    const opened = await window.toolzen.openDeveloperWindow()
    // 主进程是否打开了窗口。
    if (!opened) developerError.value = '打开开发者专区失败，请稍后重试'
  } catch (error) {
    developerError.value = toErrorMessage(error, '打开开发者专区失败')
    setStatus(developerError.value, 5000)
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
    plugins.value = await window.toolzen.deletePlugin(code)
    recentLaunchers.value = await window.toolzen.listRecentLaunchers()
    pinnedLaunchers.value = await window.toolzen.listPinnedLaunchers()
    searchHistory.value = await window.toolzen.listSearchHistory()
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
    plugins.value = await window.toolzen.savePluginConfig({ code: selectedPlugin.value.code, config })
    setStatus('插件配置已保存')
  } catch {
    setStatus('插件配置不是有效 JSON')
  }
}

/**
 * 执行编码助手当前操作。
 */
async function runEncodingAssistant(): Promise<void> {
  pluginOutput.value = await executeEncodingOperation(encodingOperation.value, pluginInput.value, (payload) => window.toolzen.hashText(payload))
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
  await window.toolzen.copyClipboard(pluginOutput.value)
  setStatus('插件输出已复制')
}

/**
 * 记录本程序启动的本地应用。
 */
async function recordApplicationLaunch(applicationPath: string, launchCommand?: string, launchArgs?: string[]): Promise<void> {
  const normalizedPath = applicationPath.trim().toLowerCase()
  // 用于匹配的应用路径。
  const normalizedCommand = launchCommand?.trim().toLowerCase() || ''
  // 用于区分同一路径下不同入口的启动命令。
  const normalizedArgs = launchArgs || []
  // 用于区分带参数系统工具的启动参数。
  const matchedApplication = applications.value.find((item) => {
    if (item.path.trim().toLowerCase() !== normalizedPath) return false
    const itemCommand = item.launchCommand?.trim().toLowerCase() || ''
    // 列表项登记的启动命令。
    const itemArgs = item.launchArgs || []
    // 列表项登记的启动参数。
    return itemCommand === normalizedCommand && itemArgs.length === normalizedArgs.length && itemArgs.every((arg, index) => arg === normalizedArgs[index])
  })
  // 精确匹配到的本地应用。
  const application = matchedApplication || (!launchCommand && normalizedArgs.length === 0
    ? applications.value.find((item) => item.path.trim().toLowerCase() === normalizedPath)
    : undefined)
  // 当前启动的本地应用。
  if (!application) return
  recentLaunchers.value = await window.toolzen.addRecentLauncher({ itemKey: getApplicationItemKey(application), itemType: 'app', title: application.name, description: application.path, icon: application.icon, applicationPath: application.path, targetPath: application.targetPath, applicationLaunchCommand: application.launchCommand, applicationLaunchArgs: application.launchArgs })
}

/**
 * 重置本机应用启动后的搜索界面状态。
 */
function resetSearchAfterApplicationLaunch(): void {
  keyword.value = ''
  activeView.value = 'search'
  collapseAllLauncherGrids()
  hideContextMenu()
  scheduleAdaptiveWindowHeight()
}

/**
 * 打开本地应用并记录最近使用。
 */
async function openApplication(applicationPath: string, launchCommand?: string, launchArgs?: string[]): Promise<void> {
  const launchPayload: ApplicationLaunchPayload = { path: applicationPath, launchCommand, launchArgs }
  // 本次应用启动载荷。
  try {
    await window.toolzen.openApplication(launchPayload)
    resetSearchAfterApplicationLaunch()
    await recordApplicationLaunch(applicationPath, launchCommand, launchArgs)
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '应用打开失败')
  }
}

/**
 * 用系统默认浏览器打开网址。
 */
async function openWebUrl(url: string): Promise<void> {
  try {
    await window.toolzen.openExternalUrl(url)
    resetSearchAfterApplicationLaunch()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '网址打开失败')
  }
}

/**
 * 保存用户资料。
 */
async function performSaveProfile(): Promise<void> {
  try {
    currentUser.value = await window.toolzen.updateUserProfile({ nickname: profileForm.nickname, email: profileForm.email, avatar: profileForm.avatar })
    profileForm.avatar = currentUser.value?.avatar || profileForm.avatar
    setStatus('账号资料已保存')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '账号资料保存失败')
  }
}

const { pending: isProfileSaving, run: saveProfile } = useAsyncAction(performSaveProfile)
// 保存资料：请求期间禁用按钮，并拦截连点。

/**
 * 修改密码。
 */
async function performSavePassword(): Promise<void> {
  if (!profileForm.oldPassword || !profileForm.newPassword) {
    setStatus('请填写旧密码和新密码')
    return
  }
  try {
    await window.toolzen.updateUserPassword({ oldPassword: profileForm.oldPassword, newPassword: profileForm.newPassword })
    profileForm.oldPassword = ''
    profileForm.newPassword = ''
    setStatus('密码已修改')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '密码修改失败')
  }
}

const { pending: isPasswordSaving, run: savePassword } = useAsyncAction(performSavePassword)
// 修改密码：请求期间禁用按钮，并拦截连点。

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
  await window.toolzen.previewWindowOpacity(nextValue)
}

/**
 * 松开滑块后取消透明度：窗口恢复为已保存透明度；表单草稿也回到已保存值。
 */
async function endWindowOpacityPreview(): Promise<void> {
  settings.opacity = committedWindowOpacity.value
  await window.toolzen.previewWindowOpacity(committedWindowOpacity.value)
}

/**
 * 应用透明度：持久化当前草稿值，更新已提交透明度基准。
 */
async function applyWindowOpacity(): Promise<void> {
  try {
    const nextValue = normalizeWindowOpacity(settings.opacity)
    settings.opacity = nextValue
    Object.assign(settings, await window.toolzen.saveSettings({ ...settings }))
    committedWindowOpacity.value = nextValue
    setStatus('透明度已应用')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '透明度应用失败')
  }
}

/** 偏好设置的出厂默认值，恢复默认时只覆盖这几项，WebDAV 与账号配置保持不动。 */
const defaultPreferences = {
  shortcut: getPlatformDefaultShortcut(),
  theme: 'system' as const,
  launcherLayout: 'grid' as const,
  opacity: 96,
  sessionResetSeconds: 30,
  autoLaunch: false,
  autoUpdate: true,
  floatBallEnabled: true,
  floatBallAutoStart: true
}

/**
 * 打开恢复默认设置确认框。
 */
function openResetPreferencesConfirm(): void {
  resetPreferencesConfirmOpen.value = true
}

/**
 * 取消恢复默认设置。
 */
function cancelResetPreferences(): void {
  resetPreferencesConfirmOpen.value = false
}

/**
 * 确认恢复默认：偏好项回到出厂值并立即落盘生效（透明度、快捷键、开机自启都由保存触发）。
 */
async function confirmResetPreferences(): Promise<void> {
  resetPreferencesConfirmOpen.value = false
  // 标题栏风格的「出厂值」是本机平台的风格，不是某个写死的值。
  Object.assign(settings, defaultPreferences, { titleBarStyle: defaultTitleBarStyle.value })
  try {
    Object.assign(settings, await window.toolzen.saveSettings({ ...settings }))
    committedWindowOpacity.value = normalizeWindowOpacity(settings.opacity)
    setStatus('已恢复默认设置')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '恢复默认设置失败')
  }
}

async function saveSettings(): Promise<void> {
  try {
    settings.opacity = normalizeWindowOpacity(settings.opacity)
    Object.assign(settings, await window.toolzen.saveSettings({ ...settings }))
    committedWindowOpacity.value = normalizeWindowOpacity(settings.opacity)
    // 保存成功后更新已提交透明度基准。
    if (!settings.autoLaunch) {
      setStatus('设置已保存')
      return
    }
    const autoLaunchStatus = await window.toolzen.getAutoLaunchStatus()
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
  if (isApplicationUpdateBusy.value) return
  setStatus('正在检查更新...')
  applicationUpdateManualCheckPending.value = true
  try {
    const result = await window.toolzen.checkUpdate()
    // 更新检查结果。
    applicationUpdateState.value = {
      ...applicationUpdateState.value,
      ...result,
      phase: result.updateAvailable ? 'available' : (result.message.startsWith('检查更新失败') ? 'error' : 'idle'),
      progress: 0
    }
    setStatus(`${result.message}（当前版本 ${result.currentVersion}）`, 5000)
    if (result.updateAvailable) {
      applicationUpdateConfirmOpen.value = true
      applicationUpdatePending.value = true
    }
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '检查更新失败', 6000)
  } finally {
    // 确认框紧接着接手占锁，同一次刷新内交接完成，中间不会松开一帧。
    applicationUpdateManualCheckPending.value = false
  }
}

/** 把安装包字节数格式化为紧凑的可读文本。 */
function formatApplicationUpdateSize(sizeBytes: number): string {
  const bytes = Math.max(0, Number(sizeBytes) || 0)
  // 规范化后的安装包字节数。
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** 接收静默检查或下载阶段的主进程状态，不主动打开确认框。 */
function handleApplicationUpdateState(state: AppUpdateState): void {
  applicationUpdateState.value = state
  // 下载与启动安装器阶段由进度弹窗承担展示，别再叠一层 toast 抢注意力。
  if (state.phase === 'error') setStatus(state.message, 6000)
}

/** 取消本次手动更新确认，保留红点供稍后处理。 */
function cancelApplicationUpdate(): void {
  applicationUpdateConfirmOpen.value = false
  applicationUpdatePending.value = false
}

/** 中断正在进行的安装包下载；主进程收尾后阶段会离开 downloading，弹窗自行关闭。 */
async function cancelApplicationUpdateDownload(): Promise<void> {
  if (!isApplicationUpdateDownloading.value) return
  const cancelled = await window.toolzen.cancelUpdate()
  // 主进程是否受理了本次取消。
  if (cancelled) {
    applicationUpdatePending.value = false
    setStatus('已取消下载', 4000)
  }
}

/** 转到系统浏览器下载安装包，并停止客户端内置下载。 */
async function openApplicationUpdateInBrowser(): Promise<void> {
  const downloadUrl = applicationUpdateBrowserDownloadUrl.value
  // 当前版本的浏览器下载地址。
  if (!downloadUrl) return
  try {
    const opened = await window.toolzen.shellOpenExternal(downloadUrl)
    // 系统浏览器是否成功接收下载地址。
    if (!opened) {
      setStatus('无法打开浏览器下载地址', 5000)
      return
    }
    if (isApplicationUpdateDownloading.value) await window.toolzen.cancelUpdate()
    // 交给系统浏览器之后这次更新就不在客户端里进行了，窗口回到正常的失焦收起。
    applicationUpdatePending.value = false
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '无法打开浏览器下载地址', 5000)
  }
}

/** 确认更新后交给主进程下载安装包、校验并启动安装器。 */
async function confirmApplicationUpdate(): Promise<void> {
  applicationUpdateConfirmOpen.value = false
  try {
    await window.toolzen.downloadUpdate()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '更新安装失败', 6000)
  }
}

/**
 * 导出数据。
 */
async function exportData(): Promise<void> {
  const ok = await window.toolzen.exportData()
  // 导出结果。
  if (ok) setStatus('数据已导出')
}

/**
 * 导入数据。
 */
async function importData(): Promise<void> {
  const data = await window.toolzen.importData()
  // 导入后的数据。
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
  setStatus('正在连接 WebDAV...')
  try {
    const result = await window.toolzen.testWebDavConnection(getWebDavConnectionSettings())
    // WebDAV 连接测试结果。
    setStatus('连接正常：' + result.remotePath, 5000)
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'WebDAV 连接失败', 6000)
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
  setStatus('正在压缩并上传备份...')
  try {
    const result = await window.toolzen.backupToWebDav(getWebDavConnectionSettings())
    // WebDAV 备份上传结果。
    webDavBackups.value = await window.toolzen.listWebDavBackups(getWebDavConnectionSettings())
    selectedWebDavBackupPath.value = result.remotePath
    setStatus(`备份完成：${result.fileName}（${Math.max(1, Math.round(result.size / 1024))} KB）`, 6000)
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'WebDAV 备份失败', 6000)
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
  setStatus('正在读取 WebDAV 备份列表...')
  try {
    webDavBackups.value = await window.toolzen.listWebDavBackups(getWebDavConnectionSettings())
    const selectedBackupExists = webDavBackups.value.some((item) => item.remotePath === selectedWebDavBackupPath.value)
    // 当前选择的备份是否仍存在。
    if (!selectedBackupExists) selectedWebDavBackupPath.value = webDavBackups.value[0]?.remotePath || ''
    setStatus(webDavBackups.value.length > 0 ? `已找到 ${webDavBackups.value.length} 个 ZIP 备份` : '远程目录中暂无 ZIP 备份')
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '读取 WebDAV 备份列表失败', 6000)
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
  // 这一对是为了「弹原生确认框期间主窗体不许被失焦收起」；独立窗口不需要，而且这两条 IPC
  // 只认主窗体，从这里调等于把启动器强行拽到屏幕上。
  if (!isAccountWindow) await window.toolzen.holdWindowVisible()
  try {
    if (!window.confirm(`确定使用 ${selectedBackup?.fileName || '所选 ZIP 备份'} 覆盖当前应用数据吗？`)) return
    isWebDavBusy.value = true
    setStatus('正在下载并还原 ZIP 备份...')
    try {
      await window.toolzen.restoreWebDavBackup({ settings: getWebDavConnectionSettings(), remoteFilePath: selectedWebDavBackupPath.value })
      await loadData()
      if (!isAccountWindow) await loadAuxiliaryData()
      setStatus(`ZIP 备份还原成功：${selectedBackup?.fileName || selectedWebDavBackupPath.value}`, 6000)
    } catch (error) {
      const restoreErrorMessage = error instanceof Error ? error.message : 'WebDAV ZIP 备份还原失败'
      // WebDAV ZIP 备份还原错误提示。
      setStatus(restoreErrorMessage, 6000)
    } finally {
      isWebDavBusy.value = false
    }
  } finally {
    if (!isAccountWindow) await window.toolzen.releaseWindowVisible()
  }
}

/**
 * 清空日志。
 */
async function clearLogs(): Promise<void> {
  logs.value = await window.toolzen.clearLogs()
}

/**
 * 清空搜索历史。
 */
async function clearSearchHistory(): Promise<void> {
  searchHistory.value = await window.toolzen.clearSearchHistory()
}

watch([() => recentLauncherTiles.value.length, activeView, shouldShowSearchResults], async () => {
  await nextTick()
  updateLauncherOverflow(recentGridSection)
  scheduleAdaptiveWindowHeight()
})
watch([() => pinnedLauncherTiles.value.length, activeView, shouldShowSearchResults, showPinnedSection], async () => {
  await nextTick()
  updateLauncherOverflow(pinnedGridSection)
  scheduleAdaptiveWindowHeight()
})
// 切换应用列表样式后重测两个网格：列数（8 → 1）和行高（95 → 48）同时变了，
// 溢出判定与收起高度都得重算，否则收起态会按旧行高裁，露出小半行或空出一片。
watch(() => settings.launcherLayout, async () => {
  await nextTick()
  updateAllLauncherOverflow()
  scheduleAdaptiveWindowHeight()
})
// 展开状态是过渡的唯一触发点：按钮只翻状态，网格动画与窗口高度都由这里同帧发起。
launcherGridSections.forEach((section) => {
  watch(section.expanded, () => {
    const activeElement = document.activeElement
    // 当前获得焦点的界面元素。
    const triggeredByKeyboard = activeElement instanceof HTMLElement && activeElement.classList.contains('launcher-expand-button') && activeElement.matches(':focus-visible')
    // 展开操作是否来自键盘，键盘高频操作保持即时响应。
    const animate = !section.skipNextAnimation && !triggeredByKeyboard && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // 本次是否播放过渡（会话重置等非交互场景直接落地）。
    section.skipNextAnimation = false
    syncLauncherGridHeight(section, animate)
    // 窗口高度与网格用同一时长，边框和内容一起伸缩，不再出现边框瞬跳、内容后到。
    flushAdaptiveWindowHeight(animate ? launcherGridTransitionMs : 0)
  })
})
watch(navigableLauncherItems, syncSelectedLauncher)
watch(activeView, handleShortcutRecordingViewChange)
// 个人中心一关，更新确认框跟着作废：它整段模板都在个人中心那层 v-if 里，关掉时组件被卸载而 ref
// 还是 true，下次打开会莫名弹出来（版本信息可能都过期了）。
watch(personalCenterOpen, (open) => {
  if (!open) applicationUpdateConfirmOpen.value = false
})
// 检查更新那一下和确认框开着的整段时间，主窗体都不许被失焦收起：安装包动辄几百 MB，
// 用户切去别处看一眼版本说明再回来，弹窗不该跟着窗口一起消失。
// immediate 是为了渲染层重载后把上一条命留下的槽还回去（主进程侧幂等，值没变就不做事）。
// 独立窗口不参与：那两头本来就常驻，而这条通道只认主窗体，从那边声明等于强行唤出启动器。
watch(applicationUpdateHoldsWindow, (held) => {
  if (isAccountWindow) return
  void window.toolzen.holdUpdateWindowVisible(held)
}, { immediate: true })
// 主进程只在「主窗体停在主页面」时才读剪贴板：用户在插件页、个人中心或商店里，快捷键唤出是回来看
// 手上那摊事的，拿剪贴板内容盖上去等于把他正在编辑的东西顶掉。状态随视图切换推给主进程。
// immediate 同样是为了渲染层重载后补一次声明（主进程默认放行，首帧就按真实视图纠正过来）。
watch(isLauncherHome, (isHome) => {
  if (isAccountWindow) return
  void window.toolzen.setClipboardInspectEnabled(isHome)
}, { immediate: true })
// 回到启动器主页这一下把焦点还给搜索框：商店 / 个人中心 / 插件页都是从主页走过去的一层整页，
// 撤掉时输入框要么被 display: none 盖住、要么随标题栏一起被卸载，焦点早就丢了。
// 只认 isLauncherHome（搜索页且没有浮层）这条边沿：切到应用页、或从商店直接进插件页都不算「回到主页」，
// 那两种情况下抢焦点会把用户正看的东西顶掉。
watch(isLauncherHome, (isHome) => {
  if (isHome) restoreLauncherSearchFocus()
})
// 登录注册页与待处理的更新期间，主窗体失焦不许自己收起来：用户是切去密码管理器 / 邮箱看验证码，
// 或者正打算更新，回来窗口不能已经没了。immediate 同样是为了渲染层重载后补一次声明。
watch(mainWindowBlurHold, (held) => {
  if (isAccountWindow) return
  void window.toolzen.holdWindowBlurVisible(held)
}, { immediate: true })

onMounted(async () => {
  themeMediaQuery = window.matchMedia?.('(prefers-color-scheme: light)') || null
  if (themeMediaQuery) themeMediaQuery.addEventListener('change', syncSystemTheme)
  systemTheme.value = await window.toolzen.getSystemTheme()
  defaultTitleBarStyle.value = await window.toolzen.getDefaultTitleBarStyle()
  removeSystemThemeChangedListener = window.toolzen.onSystemThemeChanged((theme) => {
    systemTheme.value = theme
  })
  window.addEventListener('keydown', handleGlobalKeydown)
  // 两种形态都要的几条：设置页要录快捷键、看更新状态，账号页要接登录态失效，
  // 本地数据被另一个窗口改了两边都得重读。
  removeShortcutRecordingCapturedListener = window.toolzen.onShortcutRecordingCaptured(handleShortcutRecordingCaptured)
  removeApplicationUpdateStateListener = window.toolzen.onUpdateStateChanged(handleApplicationUpdateState)
  removeSessionExpiredListener = window.toolzen.onSessionExpired(handleSessionExpired)
  removeAppDataChangedListener = window.toolzen.onAppDataChanged(() => { void handleAppDataChanged() })
  // 反馈未读数由主进程轮询后推送，两种形态都要接：启动器点头像那颗红点和个人中心侧栏那颗是同一个数。
  removeFeedbackUnreadListener = window.toolzen.onFeedbackUnreadChanged((unread) => {
    feedbackUnread.value = unread
  })
  if (isAccountWindow) {
    document.title = '个人中心'
    removeAccountWindowMaximizedChangedListener = window.toolzen.onAccountWindowMaximizedChanged((maximized) => {
      isAccountWindowMaximized.value = maximized
    })
    // 窗口已经开着时又被点了头像：切到请求的那个子页（未保存拦截照旧先跑）。
    removeAccountWindowViewRequestListener = window.toolzen.onAccountWindowViewRequest((view) => {
      requestSelectPersonalCenterView(normalizePersonalCenterView(view))
    })
    // 软重载后要把最大化态对回去，否则标题栏图形和实际窗口不一致。
    isAccountWindowMaximized.value = (await window.toolzen.getAccountWindowState()).maximized
  } else {
    window.addEventListener('click', hideContextMenu)
    window.addEventListener('resize', updateAllLauncherOverflow)
    window.addEventListener(PLUGIN_REDIRECT_EVENT, handlePluginRedirect)
    removeShortcutClipboardCandidateListener = window.toolzen.onShortcutClipboardCandidate(handleShortcutClipboardCandidate)
    removeShortcutClipboardImageCandidateListener = window.toolzen.onShortcutClipboardImageCandidate(handleShortcutClipboardImageCandidate)
    removeShortcutClipboardImageStateListener = window.toolzen.onShortcutClipboardImageState(handleShortcutClipboardImageState)
    removeShortcutClipboardFileCandidateListener = window.toolzen.onShortcutClipboardFileCandidate(handleShortcutClipboardFileCandidate)
    removeWindowHiddenListener = window.toolzen.onWindowHidden(handleWindowHidden)
    removeWindowShownListener = window.toolzen.onWindowShown(handleWindowShown)
    removeApplicationsChangedListener = window.toolzen.onApplicationsChanged(handleApplicationsChanged)
    removeApplicationIconsUpdatedListener = window.toolzen.onApplicationIconsUpdated(handleApplicationIconsUpdated)
    removeWindowSessionResetListener = window.toolzen.onWindowSessionReset(handleWindowSessionReset)
    removeWindowFocusSearchListener = window.toolzen.onWindowFocusSearch(handleWindowFocusSearch)
    // 开发者专区窗口里登记 / 移除调试插件后，启动器的插件列表要跟着变，否则磁贴还指着旧的入口。
    removeDevPluginsChangedListener = window.toolzen.onDevPluginsChanged(() => { void loadDevPlugins(true) })
    removePluginOpenRequestListener = window.toolzen.onPluginOpenRequest(handlePluginOpenRequest)
    removeAccountWindowChangedListener = window.toolzen.onAccountWindowChanged((open) => {
      accountWindowOpen.value = open
    })
    removePersonalCenterOpenRequestListener = window.toolzen.onPersonalCenterOpenRequest((view) => {
      handlePersonalCenterOpenRequest(normalizePersonalCenterView(view))
    })
    // 软重载后仍要知道个人中心是不是已经分离出去了，否则点头像会再开一份。
    accountWindowOpen.value = (await window.toolzen.getAccountWindowState()).open
  }
  applicationUpdateState.value = await window.toolzen.getUpdateState()
  await loadData()
  if (!isAccountWindow) void loadAuxiliaryData()
  if (!isAccountWindow) {
    window.addEventListener('online', handleInstalledPluginOnline)
    void refreshInstalledPluginFiles()
  }
  // 已登录时静默对齐一次开发者身份：侧栏那一项的文案取决于它，不能等用户点进去才知道。
  // 不 await——服务端不可达时不该拖慢启动，失败只影响那一项的文案。
  void loadDeveloperState(true)
  // 反馈未读数同理：侧栏那颗红点得在用户点进反馈页之前就亮起来。
  void refreshFeedbackUnread()
  // 打赏开关也一样：它决定侧栏最后那一项有没有，必须在用户打开个人中心之前就知道答案。
  void loadDonationConfig()
  // 以下都是启动器专属：自适应高度、启动项网格溢出测量在独立窗口里没有对应的界面。
  if (isAccountWindow) return
  await nextTick()
  const workspaceElement = document.querySelector('.workspace')
  // 用于监听内容变化的工作区根元素。
  if (workspaceElement) {
    // 仅监听结构变化，忽略 characterData，避免输入文字时频繁改高度。
    workspaceMutationObserver = new MutationObserver(scheduleAdaptiveWindowHeight)
    workspaceMutationObserver.observe(workspaceElement, { childList: true, subtree: true, characterData: false })
  }
  updateAllLauncherOverflow()
  scheduleAdaptiveWindowHeight()
})

onUnmounted(() => {
  window.removeEventListener('online', handleInstalledPluginOnline)
  if (isRecordingShortcut.value) void stopShortcutRecording()
  closeAvatarCrop()
  clearWindowSessionResetTimer()
  clearEmailCodeCountdown()
  removeShortcutRecordingCapturedListener?.()
  removeShortcutRecordingCapturedListener = null
  removeShortcutClipboardCandidateListener?.()
  removeShortcutClipboardCandidateListener = null
  removeShortcutClipboardImageCandidateListener?.()
  removeShortcutClipboardImageCandidateListener = null
  removeShortcutClipboardImageStateListener?.()
  removeShortcutClipboardImageStateListener = null
  removeShortcutClipboardFileCandidateListener?.()
  removeShortcutClipboardFileCandidateListener = null
  removeApplicationUpdateStateListener?.()
  removeApplicationUpdateStateListener = null
  removeWindowHiddenListener?.()
  removeWindowHiddenListener = null
  removeWindowShownListener?.()
  removeWindowShownListener = null
  removeApplicationsChangedListener?.()
  removeApplicationsChangedListener = null
  removeApplicationIconsUpdatedListener?.()
  removeApplicationIconsUpdatedListener = null
  removeWindowSessionResetListener?.()
  removeWindowSessionResetListener = null
  removeWindowFocusSearchListener?.()
  removeWindowFocusSearchListener = null
  removeSessionExpiredListener?.()
  removeSessionExpiredListener = null
  removeDevPluginsChangedListener?.()
  removeDevPluginsChangedListener = null
  removePluginOpenRequestListener?.()
  removePluginOpenRequestListener = null
  removeAccountWindowMaximizedChangedListener?.()
  removeAccountWindowMaximizedChangedListener = null
  removeAccountWindowChangedListener?.()
  removeAccountWindowChangedListener = null
  removeAccountWindowViewRequestListener?.()
  removeAccountWindowViewRequestListener = null
  removePersonalCenterOpenRequestListener?.()
  removePersonalCenterOpenRequestListener = null
  removeAppDataChangedListener?.()
  removeAppDataChangedListener = null
  removeFeedbackUnreadListener?.()
  removeFeedbackUnreadListener = null
  removeSystemThemeChangedListener?.()
  removeSystemThemeChangedListener = null
  workspaceMutationObserver?.disconnect()
  workspaceMutationObserver = null
  if (adaptiveHeightTimer !== null) window.clearTimeout(adaptiveHeightTimer)
  adaptiveHeightTimer = null
  if (themeMediaQuery) themeMediaQuery.removeEventListener('change', syncSystemTheme)
  window.removeEventListener('click', hideContextMenu)
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('resize', updateAllLauncherOverflow)
  window.removeEventListener(PLUGIN_REDIRECT_EVENT, handlePluginRedirect)
})
</script>

<template>
  <main class='app-shell toolzen-client' :class='appShellClass'>
    <StatusToast :message='statusMessage' />
    <!-- 独立窗口形态的自绘标题栏：DOM 顺序固定为 关闭 / 最小化 / 最大化，win 风格靠 CSS order 换位 -->
    <header
      v-if='isAccountWindow'
      class='plugin-window-titlebar'
      :class='{ "is-window-dragging": isAccountWindowTitlebarDragging }'
      v-on='accountWindowTitlebarDrag'
      @dblclick='handleAccountWindowToggleMaximize'
    >
      <div class='plugin-window-traffic-lights' role='group' aria-label='窗口控制' @dblclick.stop>
        <button type='button' class='plugin-window-control plugin-window-control-close' title='关闭' aria-label='关闭窗口' @click.stop='requestClosePersonalCenter'></button>
        <button type='button' class='plugin-window-control plugin-window-control-minimize' title='最小化' aria-label='最小化窗口' @click.stop='handleAccountWindowMinimize'></button>
        <button
          type='button'
          class='plugin-window-control plugin-window-control-zoom'
          :class='{ "is-maximized": isAccountWindowMaximized }'
          :title='isAccountWindowMaximized ? "还原" : "最大化"'
          :aria-label='isAccountWindowMaximized ? "还原窗口" : "最大化窗口"'
          @click.stop='handleAccountWindowToggleMaximize'
        ></button>
      </div>
      <strong class='plugin-window-title'>个人中心</strong>
      <span class='plugin-window-titlebar-balance' aria-hidden='true'></span>
    </header>
    <section class='workspace'
      :class='{ "personal-center-active": personalCenterOpen, "plugin-store-active": pluginStoreOpen, "plugin-active": isPluginsView(), "launcher-workspace": !isAccountWindow && !personalCenterOpen && !pluginStoreOpen && !isPluginsView() }'>
      <header v-if='!isAccountWindow && !isPluginsView() && !pluginStoreOpen' class='titlebar launcher-titlebar'>
        <div class='search-box' :class='{ "has-image-candidate": (hasImageCandidate || isImageCandidateLoading) && isSearchView() }'>
          <span class='launcher-window-grip' aria-hidden='true'>
            <Search :size='22' :stroke-width='1.75' />
          </span>
          <div class='search-field' :aria-busy='isImageCandidateLoading'>
            <!-- 剪贴板图片以缩略图挂件的形式停在输入框内，不再单独占一条提示栏 -->
            <span v-if='(hasImageCandidate || isImageCandidateLoading) && isSearchView()' class='search-image-chip' :class='{ "is-loading": isImageCandidateLoading }'>
              <img
                v-if='imageCandidate'
                class='search-image-chip-thumb'
                :class='{ "is-loading": isImageCandidateLoading }'
                :src='imageCandidate'
                alt='剪贴板图片预览'
                draggable='false'
                @load='handleImageCandidateThumbnailLoad'
                @error='handleImageCandidateThumbnailError'
              />
              <span v-if='isImageCandidateLoading' class='search-image-loading-indicator' role='status' aria-label='正在读取图片'>
                <LoaderCircle :size='16' :stroke-width='2.2' class='search-image-loading-spinner' aria-hidden='true' />
              </span>
              <button v-if='hasImageCandidate && !isImageCandidateLoading' type='button' class='launcher-candidate-dismiss' title='移除图片（Esc / 退格）' aria-label='移除图片' @mousedown.prevent @click='dismissImageCandidate'><X :size='14' aria-hidden='true' /></button>
            </span>
            <span v-else-if='hasFileCandidate && isSearchView()' class='launcher-file-chip'>
              <FileText :size='16' :stroke-width='1.75' aria-hidden='true' />
              <span>{{ clipboardFiles.length }} 个文件</span>
              <button type='button' class='launcher-candidate-dismiss' title='移除文件（Esc / 退格）' aria-label='移除文件' @mousedown.prevent @click='dismissFileCandidate'>
                <X :size='14' aria-hidden='true' />
              </button>
            </span>
            <input v-model='keyword' :placeholder='searchPlaceholder' aria-label='搜索应用、插件或指令' aria-describedby='launcher-keyboard-help' @focus='openSearchView' @paste='handleSearchPaste' />
            <button
              v-if='keyword'
              type='button'
              class='search-clear-button launcher-icon-button'
              title='清空搜索框（Esc）'
              aria-label='清空搜索框'
              @mousedown.prevent
              @click='clearKeyword'
            >
              <X :size='16' :stroke-width='1.75' aria-hidden='true' />
            </button>
          </div>
          <nav class='launcher-nav' aria-label='客户端导航'>
            <button type='button' class='launcher-icon-button' title='插件商店' aria-label='插件商店' @click='openPluginStore'>
              <Store :size='20' :stroke-width='1.75' aria-hidden='true' />
            </button>
            <button type='button' class='launcher-icon-button' title='设置' aria-label='设置' @click='openPersonalCenter("settings")'>
              <SettingsIcon :size='20' :stroke-width='1.75' aria-hidden='true' />
            </button>
          </nav>
        </div>
        <span id='launcher-keyboard-help' class='launcher-keyboard-help'>可粘贴内容，用方向键选择，按回车打开。</span>
      </header>

      <!-- 插件页没有搜索框那条 .titlebar，改由宿主给所有插件铺一条统一的标题栏
           （图标 / 插件名 / 功能副标题 / 返回启动器 / 按住拖窗口 / 双击分离）。
           位置必须在插件页那条 v-if / v-else-if 视图链之外，插进链子中间会把 v-else-if 断开。 -->
      <PluginFrameBar
        v-if='!isAccountWindow && isPluginsView()'
        :icon='pluginFrameIcon'
        :title='pluginFrameTitle'
        :version='selectedPlugin?.version'
        :subtitle='pluginFrameSubtitle'
        :can-detach='pluginFrameCanDetach'
        @back='closePluginFrame'
        @detach='detachPluginFrame'
      />

      <!-- 进插件页的过场遮罩。插件内容照旧立刻挂载（远程模块照旧在后台拉），只是先被这层
           不透底的幕布盖住，等窗口高度过渡落地才揭开——不盖的话用户会先看见插件按启动器那个
           矮高度画一遍、再被长高的窗口顶开，那一下很像界面坏了。
           位置同样必须在下面那条视图链之外（插进链子中间会把 v-else-if 断开）；它靠 CSS 显式
           占住第二行、与 .plugin-page 叠在同一个栅格格子里，写在链子前面也照样盖在插件上面
           （栅格项认 z-index）。顶栏那一行露在外面，所以盖着的时候「返回启动器」仍然点得到。 -->
      <div v-if='!isAccountWindow && isPluginsView() && pluginFrameLoading' class='plugin-frame-loading' role='status'>
        <p class='plugin-frame-loading-body'>
          <LoaderCircle :size='18' :stroke-width='2.2' class='plugin-frame-loading-spinner' aria-hidden='true' />
          {{ pluginFrameLoadingMessage }}
        </p>
      </div>

      <section v-if='!isAccountWindow && isSearchView()' class='panel'>
        <!--
          预挂载：声明了 mainPush 的插件在启动器首页时就把代码跑起来，
          这样用户在搜索框打字时它们的 onMainPush 回调才在。

          放在这里而不是插件页里：只在启动器首页需要（搜索就发生在这儿），
          离开首页就整批卸掉，插件不会在用户干别的事时一直跑着。

          界面用 CSS 隐藏（不是 v-if）：异步组件的 loader 只在组件**被渲染**时才执行，
          不渲染就等于插件代码永远不加载，注册表里永远是空的。
        -->
        <div v-if='preloadPlugins.length' class='plugin-preload-hosts' aria-hidden='true'>
          <RemotePluginHost
            v-for='plugin in preloadPlugins'
            :key='plugin.code + "@" + (plugin.version || "")'
            preload
            :entry-url='plugin.entry || ""'
            :plugin-name='plugin.name'
            :plugin-code='plugin.code'
            :version='plugin.version'
            :plugin-type='plugin.pluginType || "remote"'
            :config='plugin.config || {}'
            :permissions='plugin.permissions || []'
            :min-api-level='plugin.minApiLevel || 0'
            :requires='plugin.requires || []'
            :optional='plugin.optional || []'
            :dark='themeClass === "dark"'
          />
        </div>
        <LauncherHomeBoard
          v-if='!shouldShowSearchResults'
          :layout='settings.launcherLayout'
          :recent-tiles='recentLauncherTiles'
          :pinned-tiles='pinnedLauncherTiles'
          :show-pinned='showPinnedSection'
          :has-recent-overflow='hasRecentOverflow'
          :is-recent-expanded='isRecentExpanded'
          :has-pinned-overflow='hasPinnedOverflow'
          :is-pinned-expanded='isPinnedExpanded'
          :recent-navigable-count='recentNavigableCount'
          :pinned-navigable-count='pinnedNavigableCount'
          :selected-id='selectedLauncherId'
          @toggle-recent='toggleLauncherExpanded(recentGridSection)'
          @toggle-pinned='toggleLauncherExpanded(pinnedGridSection)'
          @run-tile='runLauncherTile'
          @context-menu='(event, tile) => showLauncherContextMenu(event, tile)'
          @set-recent-grid='handleRecentGridElement'
          @set-pinned-grid='handlePinnedGridElement'
          @reorder-pinned='reorderPinnedLaunchers'
        />
        <SearchResultsGrid
          v-else
          :layout='settings.launcherLayout'
          :results='searchResults'
          :selected-id='selectedLauncherId'
          :title='searchResultsTitle'
          @run='runSearchResult'
          @contextmenu='(event, result) => showLauncherContextMenu(event, result)'
        />
      </section>

      <section v-else-if='isAppsView()' class='grid-page'>
        <div class='section-actions'><button @click='loadAuxiliaryData'>刷新应用</button></div>
        <div class='icon-result-grid'>
          <button v-for='(item, index) in filteredApplications' :key='item.id' class='icon-result-tile'
            :title='item.name'
            @click='openApplication(item.path, item.launchCommand, item.launchArgs)'
            @contextmenu.prevent.stop='showLauncherContextMenu($event, buildApplicationContextItem(item))'>
            <img v-if='item.icon' class='tile-image' :src='item.icon' alt='' draggable='false' decoding='async' />
            <span v-else class='tile-icon' :class='getLauncherTone(index)'>{{ getLauncherIcon(item.name) }}</span>
            <strong>{{ item.name }}</strong>
          </button>
          <div v-if='filteredApplications.length === 0' class='empty-state'>没有扫描到本机应用</div>
        </div>
      </section>

      <section v-else-if='isPluginsView()' class='plugin-page'
        :class='{ "encoding-page": selectedPlugin?.code === "encoding_assistant" || isSelectedBuiltinWorkspacePlugin() || isSelectedRemoteVuePlugin() }'>
        <EncodingAssistantPlugin
          v-if='selectedPlugin?.code === "encoding_assistant"'
          ref='pluginWorkspaceRef'
          v-model:input='pluginInput'
          v-model:output='pluginOutput'
          :operation='encodingOperation'
          :initial-text='pluginInput'
          @detach='detachEncodingAssistant'
          @status='setStatus'
        />
        <BuiltinPluginHost
          v-else-if='isSelectedBuiltinWorkspacePlugin() && selectedPlugin'
          ref='pluginWorkspaceRef'
          class='builtin-plugin-page-host'
          :plugin-code='selectedPlugin.code'
          :feature-code='remotePluginEnterAction?.code || "main"'
          :feature-shortcut-label='formatShortcutLabel(settings.colorPickerShortcut)'
          :is-recording-feature-shortcut='isRecordingShortcut && shortcutRecordingTarget === "color_picker"'
          :initial-text='remotePluginSeedText'
          @detach='detachBuiltinPlugin'
          @status='setStatus'
          @start-feature-shortcut-recording='startShortcutRecording("color_picker")'
          @clear-feature-shortcut='clearColorPickerShortcut'
        />
        <RemotePluginHost
          v-else-if='isSelectedRemoteVuePlugin() && selectedPlugin'
          ref='pluginWorkspaceRef'
          class='remote-plugin-page-host'
          :entry-url='selectedPlugin.entry || ""'
          :plugin-name='selectedPlugin.name'
          :plugin-code='selectedPlugin.code'
          :version='selectedPlugin.version'
          :plugin-type='selectedPlugin.pluginType || "remote"'
          :config='selectedPlugin.config || {}'
          :permissions='selectedPlugin.permissions || []'
          :min-api-level='selectedPlugin.minApiLevel || 0'
          :requires='selectedPlugin.requires || []'
          :optional='selectedPlugin.optional || []'
          :initial-text='remotePluginSeedText'
          :enter-action='remotePluginEnterAction'
          :dark='themeClass === "dark"'
          @status='setStatus'
          @subtitle='remotePluginSubtitle = $event'
          @session-hold-change='syncSessionHoldFromPlugin'
          @ready='settlePluginFrameContent'
          @load-failed='handleRemotePluginLoadFailed'
        />
        <template v-else>
          <div class='plugin-list'>
            <button v-for='plugin in plugins' :key='plugin.code' class='plugin-button'
              :class='{ active: selectedPluginCode === plugin.code }' @click='selectedPluginCode = plugin.code'>
              <strong>
                <img class='plugin-button-icon' :src='pluginTileIcon(plugin)' alt='' draggable='false' decoding='async'
                  @error='handlePluginIconError($event, plugin.code, plugin.name, plugin.tone)' />
                {{ plugin.name }}
              </strong>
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
        <div class='settings-center-layout'>
          <aside class='settings-sidebar'>
            <div class='settings-sidebar-brand'>
              <span class='settings-sidebar-brand-copy'><strong>ToolZen</strong></span>
            </div>
            <nav class='settings-sidebar-nav' aria-label='个人中心导航'>
              <button type='button' class='settings-sidebar-button' :class='{ active: personalCenterView === "account" }'
                @click='requestSelectPersonalCenterView("account")'>
                <UserRound :size='18' /><span>我的账号</span>
              </button>
              <button v-if='currentUser' type='button' class='settings-sidebar-button'
                :class='{ active: personalCenterView === "developer" }'
                @click='requestOpenDeveloperEntry()'>
                <Code2 :size='18' /><span>{{ developerNavLabel }}</span>
                <ExternalLink v-if='isDeveloperAccount' :size='13' class='settings-sidebar-external' aria-label='在独立窗口中打开' />
              </button>
              <button v-if='currentUser' type='button' class='settings-sidebar-button settings-sidebar-feedback'
                :class='{ active: personalCenterView === "feedback" }'
                @click='requestSelectPersonalCenterView("feedback")'>
                <MessageSquare :size='18' /><span>反馈与意见</span>
                <i v-if='feedbackUnread' class='application-update-dot' aria-label='有新回复'></i>
              </button>
              <button type='button' class='settings-sidebar-button settings-sidebar-settings'
                :class='{ active: personalCenterView === "settings" }' @click='requestSelectPersonalCenterView("settings")'>
                <SettingsIcon :size='18' /><span>设置</span>
                <i v-if='hasPendingApplicationUpdate' class='application-update-dot' aria-label='有新版本'></i>
              </button>
              <!-- 打赏排在最后一项，并且由后台开关决定有没有：作者不想收打赏的时候，客户端连入口都不该出现。 -->
              <button v-if='isDonationNavVisible' type='button' class='settings-sidebar-button'
                :class='{ active: personalCenterView === "donation" }' @click='requestSelectPersonalCenterView("donation")'>
                <HeartHandshake :size='18' /><span>打赏</span>
              </button>
            </nav>
            <!-- 跟上面那颗 ✕ 同一个道理，这颗键也只在启动器里出现：那里它是「退出个人中心、回到搜索」。
                 独立窗口里它的含义是「收回启动器」——把这一页搬回启动器内嵌，可从托盘或悬浮球直接打开
                 设置窗口的人从没「分离」过什么，冒出来一个让窗口消失、启动器里却多出一份个人中心的按钮
                 只会让人以为自己点错了。收回那条链路本身没动（见 handlePersonalCenterBack），只是不再有按钮。 -->
            <button v-if='!isAccountWindow' type='button' class='settings-sidebar-back' @click='handlePersonalCenterBack'>
              <ArrowLeft :size='16' /><span>返回启动器</span>
            </button>
          </aside>

          <div class='settings-center-main'>
            <!-- 顶栏在启动器里既是拖窗口的把手、也是「双击分离」的手势区，所以走 JS 拖动通道；
                 独立窗口里它就是一条普通标题条，拖窗口交给上面那条自绘标题栏。 -->
            <header
              class='settings-modal-header personal-center-header'
              :class='{ "personal-center-drag-surface": !isAccountWindow, "is-window-dragging": isPersonalCenterHeaderDragging }'
              :title='isAccountWindow ? undefined : "按住空白处可拖动窗口，双击把个人中心搬到独立窗口，不随启动器失焦收起"'
              v-on='personalCenterHeaderDrag'
              @dblclick='detachPersonalCenter'
            >
              <div>
                <strong>{{ personalCenterTitle }}</strong>
                <span>{{ personalCenterSubtitle }}</span>
              </div>
              <!-- 这颗 ✕ 只在启动器里出现：那里它是唯一的关闭入口（除了 Esc 和左下角那颗返回键）。
                   独立窗口的自绘标题栏已经有一颗 ✕，而且点下去走的就是同一个 requestClosePersonalCenter，
                   两颗完全同义的 ✕ 上下叠在右上角，还得让人猜它们是不是一回事。开发者专区那个独立窗口
                   同源的顶栏里本来就没有这颗（见 DeveloperWindowApp.vue），这里跟它对齐。 -->
              <button v-if='!isAccountWindow' type='button' class='settings-modal-close personal-center-close' title='关闭'
                @click='requestClosePersonalCenter' @dblclick.stop>
                <X :size='18' />
              </button>
            </header>

            <main class='settings-center-content'>
              <section v-if='personalCenterView === "account"' class='settings-view settings-account-view'>
                <header class='settings-view-header'>
                  <h2>我的账号</h2>
                  <p>{{ currentUser ? '管理账号资料和安全信息' : '登录后可安装插件并同步账号数据' }}</p>
                </header>
                <AccountAuthPanel
                  v-if='!currentUser'
                  :auth-mode='authMode'
                  :auth-form='authForm'
                  :is-submitting='isAuthSubmitting'
                  :is-sending-email-code='isSendingEmailCode'
                  :email-code-countdown='emailCodeCountdown'
                  @set-login='setLoginMode'
                  @set-register='setRegisterMode'
                  @submit='submitAuth'
                  @send-email-code='sendEmailCode'
                />
                <AccountProfilePanel
                  v-else
                  :current-user='currentUser'
                  :profile-form='profileForm'
                  :is-avatar-uploading='isAvatarUploading'
                  :is-profile-saving='isProfileSaving'
                  :is-password-saving='isPasswordSaving'
                  :is-logging-out='isLoggingOut'
                  :is-uploading-logs='isUploadingLogs'
                  @pick-avatar='openAvatarPicker()'
                  @save-profile='saveProfile'
                  @save-password='savePassword'
                  @logout='logout'
                  @upload-logs='uploadClientLogs()'
                />
              </section>

              <section v-else-if='personalCenterView === "developer"' class='settings-view settings-account-view'>
                <header class='settings-view-header'>
                  <h2>{{ developerNavLabel }}</h2>
                  <p>{{ personalCenterSubtitle }}</p>
                </header>
                <div v-if='isDeveloperAccount' class='developer-panel'>
                  <section class='settings-card'>
                    <h2 class='settings-card-title'>
                      <Code2 :size='18' /><span>在独立窗口中打开</span>
                    </h2>
                    <p class='settings-card-desc'>
                      调试插件要在编辑器和插件之间来回切，而启动器一失焦就会收起，所以开发者专区改在独立窗口里打开：
                      它可以一直摆在屏幕一侧，还能把插件目录直接拖进去登记调试。
                    </p>
                    <div class='developer-admin-row'>
                      <button type='button' class='account-save-button' @click='openDeveloperWindow()'>
                        <ExternalLink :size='15' /><span>打开开发者专区</span>
                      </button>
                    </div>
                    <p v-if='developerError' class='developer-error'>
                      <span>{{ developerError }}</span>
                    </p>
                  </section>
                </div>
                <DeveloperApplyPanel
                  v-else
                  :application='developerApplication'
                  :is-loading='isDeveloperStateLoading'
                  :is-submitting='isDeveloperSubmitting'
                  :error='developerError'
                  @submit='submitDeveloperApplication'
                  @refresh='loadDeveloperState'
                />
              </section>

              <section v-else-if='personalCenterView === "feedback"' class='settings-view settings-account-view'>
                <header class='settings-view-header'>
                  <h2>反馈与意见</h2>
                  <p>{{ personalCenterSubtitle }}</p>
                </header>
                <FeedbackPanel
                  :items='feedbackItems'
                  :detail='feedbackDetail'
                  :shots='feedbackShots'
                  :contact-email='currentUser?.email || ""'
                  :is-loading='isFeedbackLoading'
                  :is-detail-loading='isFeedbackDetailLoading'
                  :is-submitting='isFeedbackSubmitting'
                  :is-replying='isFeedbackReplying'
                  :is-shot-uploading='isFeedbackShotUploading'
                  :error='feedbackError'
                  @submit='submitFeedback'
                  @reply='replyFeedback'
                  @open='openFeedbackDetail'
                  @back='closeFeedbackDetail'
                  @refresh='loadFeedbackList()'
                  @pick-shot='openFeedbackShotPicker()'
                  @remove-shot='removeFeedbackShot'
                />
              </section>

              <section v-else-if='personalCenterView === "donation"' class='settings-view settings-account-view'>
                <header class='settings-view-header'>
                  <h2>打赏</h2>
                  <p>{{ personalCenterSubtitle }}</p>
                </header>
                <DonationPanel
                  :alipay-qr='donationConfig?.alipayQr || ""'
                  :wechat-qr='donationConfig?.wechatQr || ""'
                  :is-loading='isDonationLoading'
                  :error='donationError'
                  @refresh='loadDonationConfig(true)'
                />
              </section>

              <PreferencesPanel
                v-else
                :settings='settings'
                :is-recording-shortcut='isRecordingShortcut'
                :shortcut-label='formatShortcutLabel(settings.shortcut)'
                :default-title-bar-style='defaultTitleBarStyle'
                :update-available='hasApplicationUpdate'
                :update-required='isApplicationUpdateRequired'
                :update-required-reason='applicationUpdateState.upgradeReason'
                :update-busy='isApplicationUpdateBusy'
                :update-progress='applicationUpdateState.progress'
                :is-web-dav-busy='isWebDavBusy'
                :web-dav-backups='webDavBackups'
                :selected-web-dav-backup-path='selectedWebDavBackupPath'
                @update:selected-web-dav-backup-path='selectedWebDavBackupPath = $event'
                @start-shortcut-recording='startShortcutRecording'
                @save-settings='saveSettings'
                @preview-opacity='previewWindowOpacity'
                @end-opacity-preview='endWindowOpacityPreview'
                @apply-opacity='applyWindowOpacity'
                @reset-preferences='openResetPreferencesConfirm'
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
        </div>

        <ConfirmDialog
          :open='discardProfileConfirmOpen'
          title='放弃未保存的修改？'
          description='个人资料有尚未保存的改动，离开后这些改动会丢失。'
          confirm-label='放弃修改'
          cancel-label='取消'
          @confirm='confirmDiscardProfileChanges'
          @cancel='cancelDiscardProfileChanges'
        />

        <ConfirmDialog
          :open='resetPreferencesConfirmOpen'
          title='恢复默认设置？'
          description='快捷键、主题、窗口透明度、隐藏重置、开机自启和自动更新都会回到默认值并立即生效，WebDAV 与账号配置不受影响。'
          confirm-label='恢复默认'
          cancel-label='取消'
          @confirm='confirmResetPreferences'
          @cancel='cancelResetPreferences'
        />

        <ConfirmDialog
          class='application-update-confirm'
          :open='applicationUpdateConfirmOpen'
          :title='`更新到 ${applicationUpdateState.latestVersion || "新版本"}？`'
          :description='applicationUpdateDescription'
          confirm-label='立即更新'
          cancel-label='稍后'
          @confirm='confirmApplicationUpdate'
          @cancel='cancelApplicationUpdate'
        />
      </section>

      <PluginStorePage
        v-if='!isAccountWindow'
        :open='pluginStoreOpen'
        :theme-class='themeClass'
        :installed-plugins='plugins'
        :authenticated='Boolean(currentUser)'
        :can-review='isReviewerAccount'
        @close='closePluginStore'
        @download='downloadOfficialPluginFromStore'
        @open-installed='openInstalledPluginFromStore'
        @uninstall='uninstallPluginFromStore'
        @status='setStatus'
        @upgrade='openApplicationUpdateEntry'
      />

      <ContextMenuPanel
        v-if='!isAccountWindow'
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

      <input ref='shotFileInput' class='avatar-file-input' type='file' accept='image/*' multiple
        @change='handleFeedbackShotFileChange' />

      <AvatarCropDialog
        :open='avatarCropOpen'
        :image-url='avatarCropImageUrl'
        :image-style='avatarCropImageStyle'
        :zoom='avatarCropZoom'
        :uploading='isAvatarUploading'
        :theme-class='themeClass'
        @update:zoom='avatarCropZoom = $event'
        @close='closeAvatarCrop'
        @confirm='confirmAvatarCropUpload'
        @drag-start='startAvatarCropDrag'
        @drag-move='moveAvatarCropDrag'
        @drag-end='endAvatarCropDrag'
        @zoom-change='handleAvatarCropZoomChange'
      />

      <!-- 下载进度弹窗挂在 workspace 这一层而不是个人中心里面：关掉个人中心时下载还在主进程跑，
           弹窗不能跟着一起卸载。 -->
      <AppUpdateProgressDialog
        :open='applicationUpdateDownloadOpen'
        :version='applicationUpdateState.latestVersion || ""'
        :progress='applicationUpdateState.progress'
        :downloaded-text='applicationUpdateDownloadedText'
        :total-text='applicationUpdateTotalText'
        :message='applicationUpdateState.message'
        :browser-download-url='applicationUpdateBrowserDownloadUrl'
        :cancellable='isApplicationUpdateDownloading'
        :theme-class='themeClass'
        @cancel='cancelApplicationUpdateDownload'
        @open-browser='openApplicationUpdateInBrowser'
      />
    </section>
  </main>
</template>
