/**
 * 三方插件宿主 API（对齐 uTools window.utools 概念）：
 * - 每个打开的插件实例获得独立 api 对象（按插件 code 隔离存储命名空间）
 * - 通过 RemotePluginHost 以 prop `api` 传入远程组件
 * - onPluginEnter / onPluginOut 由宿主在挂载/进入动作变化/卸载时触发
 *
 * 能力 ↔ uTools 对照：
 *   copyText            ← utools.copyText
 *   hideMainWindow      ← utools.hideMainWindow
 *   outPlugin           ← utools.outPlugin
 *   detachWindow        ← ToolZen 独立插件窗口
 *   redirect            ← utools.redirect
 *   showNotification    ← utools.showNotification
 *   registerShortcut    ← ToolZen 全局快捷键（插件实例活着期间生效）
 *   toast               ← ToolZen 主应用全局状态提示
 *   onPluginEnter/Out   ← utools.onPluginEnter / onPluginOut
 *   db / dbStorage      ← utools.db / utools.dbStorage（localStorage 按插件隔离）
 *   screenColorPick     ← utools.screenColorPick
 *   shellOpenExternal   ← utools.shellOpenExternal
 *   showOpenDialog / showSaveDialog / shellBeep ← uTools 文件对话框与系统提示音
 *   getPathForFile      ← utools.getPathForFile（拖进来的文件反查本地路径）
 *   file.scan/exists/reveal/rename/grant ← uTools getCopyedFiles / 批量改名的受控子集
 *   network.fetch       ← 宿主主进程代发网络请求（不受 CORS 限制，需声明 network:fetch）
 *   readClipboardFiles  ← utools.getCopyedFiles 的文件部分
 *   getPrimaryDisplay / getAllDisplays / 坐标换算 ← uTools 屏幕 API
 *   isDarkColors        ← utools.isDarkColors
 *   setSubtitle         ← ToolZen 宿主标题栏副标题
 *   setDetachPayload    ← ToolZen 双击标题栏分离时带走的内容
 *   readClipboardText/Image、copyClipboardImage ← utools.getCopyedFiles / copyImage 的受控子集
 *   onThemeChange、onWindowShow/Hide、onPluginDetach ← uTools 事件与主题监听
 *   setFeature / getFeatures / removeFeature ← utools.setFeature 等（运行期增删搜索入口）
 *   onMainPush          ← utools.onMainPush（往主搜索框推结果）
 *   onPluginReady       ← utools.onPluginReady（插件代码就绪握手）
 *   ai                  ← utools.ai（调平台模型，支持流式与函数调用；需 ai:chat）
 *   allAiModels         ← 平台可用模型清单（不消耗额度、不需要权限）
 *   registerTool        ← utools.registerTool（把插件能力交给模型调用；需 ai:tools）
 *   getPluginInfo、getPluginConfig、getWindowType、getAppVersion、isWindows/isMacOS/isLinux
 *   ports.list / ports.kill ← 枚举本机监听端口、结束占用端口的进程（后者**破坏性**，
 *                              只按 PID 定位；需 ports:read / ports:kill）
 *
 * 插件在主窗体里跑的时候，标题栏（图标 / 插件名 / 返回启动器 / 拖动 / 双击分离）由宿主画，
 * 插件不用也不该自绘（见 components/plugins/PluginFrameBar.vue）。插件能往那条顶栏里塞的
 * 只有两样东西：setSubtitle 写当前功能名，setDetachPayload 交出「双击分离时带走什么」。
 */

// 网络能力的具体实现单独成模块：内置插件拿不到 api.network，也要用同一份。
import { createHostNetworkFetch } from './hostNetworkFetch'
// 会话重置持有的登记表：渲染层的隐藏定时器要认它，否则持有挡不住插件页被卸载。
import { acquireSessionHold, releaseSessionHold } from './sessionHold'
import { peekHandoff } from './streamHandoff'
// 「往主搜索框推结果」的注册表：注册 / 注销都走它，宿主搜索时按它取各插件的结果。
// 注册表本身不在这里实现（见 mainPushRegistry），本模块只负责权限门、异常隔离与退出注销。
import { registerMainPushProvider } from './mainPushRegistry'
// AI 工具的进程内注册表：registerTool 登记、ai() 的工具循环里取出定义与执行都在这里。
// 工具与宿主（AI 对话）跑在同一个渲染进程里，模型要调工具时宿主就在本进程内直接调 handler，
// 跨进程走一圈纯属白等——这也是 ai() 的工具循环不经过主进程的原因。
import {
  executePluginTool,
  listPluginTools,
  registerPluginTool,
  unregisterPluginTools,
  type PluginToolContext,
  type PluginToolDefinition
} from './pluginToolRegistry'
// 能力清单与兼容性判定的实现在 shared/：主进程发商店请求时也要用同一个 apiLevel。
import { HOST_API_LEVEL, hostSupportsCapability, listHostCapabilities } from '../../../shared/pluginCapabilities'

/** 插件进入动作（见 vite-env.d.ts 的 PluginEnterAction）。 */
export type PluginApiEnterAction = PluginEnterAction

/** 跨插件跳转事件名（App.vue 监听并打开目标插件）。 */
export const PLUGIN_REDIRECT_EVENT = 'toolzen:plugin-redirect'

/** 跨插件跳转事件载荷。 */
export type PluginRedirectDetail = { code: string; payload?: string }

/** 插件请求分离窗口时可配置的受控参数。 */
export type PluginDetachWindowOptions = {
  title?: string
  featureCode?: string
  initialText?: string
  width?: number
  height?: number
}

/** 插件注册的分离载荷提供者：宿主要分离时问它一次「现在的内容是什么」。 */
export type PluginDetachPayloadProvider = () => PluginDetachWindowOptions | null | void

/**
 * 插件推给主搜索框的一条结果。
 *
 * 与全局 ambient 的 `PluginMainPushItem` 结构一致（那份是给 .vue 与 d.ts 用的），
 * 这里转出别名是为了让 `ToolZenPluginApi.onMainPush` 的签名能自洽地表达「注册表要什么」，
 * 插件侧写 `api.onMainPush(...)` 时也能拿到同一个形状。
 */
export type MainPushItem = PluginMainPushItem

/** 插件运行环境信息。 */
export type PluginInfo = {
  code: string
  name: string
  version: string
  type: 'builtin' | 'local' | 'remote'
}

/** 顶栏副标题的长度上限；再长顶栏放不下，也会把插件名挤走。 */
const PLUGIN_SUBTITLE_MAX_LENGTH = 40

/** 插件本地存储 key 前缀（按插件 code 隔离）。 */
const PLUGIN_DB_PREFIX = 'toolzen-plugin-db:'

/** 屏幕采集权限：枚举采集源、按源取流、区域选区、录制期保持会话都归它管。 */
const SCREEN_CAPTURE_PERMISSION = 'screen:capture'

/**
 * 读取文件内容的权限。
 *
 * 刻意与 `file:read` 分开：后者自 1 级起就发给插件了，用途只有元信息。若把「读字节」
 * 并进同一个权限名，已发布插件会静默获得读任意文件内容的能力——用户当初同意的是
 * 「读文件信息」，不是「读文件内容」。
 */
const FILE_READ_CONTENT_PERMISSION = 'file:read-content'

/** 局域网发现权限：播报与搜索都归它管。 */
const LAN_DISCOVER_PERMISSION = 'lan:discover'

/**
 * 网段扫描权限。
 *
 * 刻意与 `lan:discover` 分开，两者是**不同的事**：`lan:discover` 是「让同网段的 ToolZen
 * 看见我 / 我去找它们」，两端都装了客户端才有可能有结果，报文只在自己人之间往来；
 * 扫描是「把这一个网段上有哪些设备问一遍」，对方装没装 ToolZen 都无所谓，会真的朝
 * 网段里每一台机器发起连接。
 *
 * 若并进同一个权限名，已发布的插件会静默获得扫全网段的能力——用户当初同意的是
 * 「参与局域网发现」，不是「用我的电脑去探测整个网段」。加一个名字，商店与用户才看得到这次授权升级。
 */
const LAN_SCAN_PERMISSION = 'lan:scan'

/**
 * 枚举本机监听端口的权限。
 *
 * 只读，风险与 `lan:scan` 同级：它列的是这台机器上有哪些服务在听、以及占用它们的进程名与 PID。
 */
const PORTS_READ_PERMISSION = 'ports:read'

/**
 * 结束占用端口的进程的权限。
 *
 * **这是整个插件 API 面里唯一会杀掉用户机器上正在运行的进程的能力**，所以刻意与 `ports:read`
 * 分开：一个只想「看看 3000 端口被谁占了」的插件不该因此拿到杀进程的权力——用户看到
 * 「需要结束进程」这项授权时，大概率会直接不敢装。两个名字，商店与用户授权页才看得到这次授权升级。
 */
const PORTS_KILL_PERMISSION = 'ports:kill'

/** 结束进程结果的合法原因码（与契约逐字对齐）；意外的字符串不透给插件。 */
const PORT_KILL_RESULT_CODES = ['not-confirmed', 'invalid', 'not-found', 'denied', 'failed'] as const

/**
 * 模拟键盘鼠标的权限。
 *
 * **这是整个插件 API 面里唯一能操作操作系统输入设备的能力**：它能让按键真的落到用户
 * 当前正在用的那个窗口里。风险等级比 `ports:kill` 更高——杀进程只影响一个进程，
 * 而这能往用户的文档、聊天窗口、终端里敲进内容。
 */
const INPUT_SIMULATE_PERMISSION = 'input:simulate'

/**
 * 把内容粘贴进其它程序的权限。
 *
 * 刻意与 `input:simulate` 分开：
 * - 前者只是「往当前焦点发按键/鼠标事件」，用户能马上看见、能随时打断；
 * - 这一项会**改写用户剪贴板**，并**把焦点从宿主交还给别的程序**——它能让一段内容凭空
 *   出现在用户没预期的应用里；用户剪贴板里的东西被换掉之后，粘到别处就成了另一份内容。
 *
 * 合成一个名字的话，一个只想「帮我点一下按钮」的插件也得拿到「往任意程序里粘内容」的权力，
 * 用户在商店里看到这项授权时会直接不敢装。
 */
const INPUT_PASTE_PERMISSION = 'input:paste'

/** 输入模拟结果里允许出现的原因码；意外的字符串不透给插件。 */
const INPUT_RESULT_CODES = ['invalid', 'unsupported', 'no-target', 'no-focus', 'failed'] as const

/**
 * 文档型数据库的权限。
 *
 * 与遗留的 `api.db.get/put/remove`（localStorage 键值）不是一件事：那三个自 1 级起就发出来了，
 * 存的是插件自己的小配置；这一项把数据存进**宿主的数据目录**，会持续占用户的磁盘，
 * 而且没有「用户交出来过」这个前提。所以要单开一个名字，用户在商店里才看得到这次授权升级。
 */
const DB_DOCUMENTS_PERMISSION = 'db:documents'

/**
 * 附件的权限。
 *
 * 与 `db:documents` 分开：附件是二进制，单个 10 MB，比一条 JSON 文档（1 MB）重一个数量级。
 * 合成一个名字的话，一个只想记几条配置的插件也会顺带拿到「往用户磁盘写几十兆」的权力。
 */
const DB_ATTACHMENTS_PERMISSION = 'db:attachments'

/** 数据库结果里允许出现的原因码；意外的字符串不透给插件。 */
const DB_RESULT_CODES = ['invalid', 'conflict', 'not-found', 'quota', 'failed'] as const

/**
 * 系统外壳权限：打开路径、移进回收站、取文件图标都归它管。
 *
 * 刻意与 `file:write` 分开，三条**都会动用户系统里真实的东西**：打开路径会拉起关联程序、
 * 回收站会真的把文件移走、取图标会读任意路径的元信息。`file:write` 自 1 级起就发给插件了，
 * 若并进同一个名字，已发布的插件会静默获得「删文件」的能力——用户当初同意的是「写文件」。
 */
const SYSTEM_SHELL_PERMISSION = 'system:shell'

/**
 * 把文件写进剪贴板的权限。
 *
 * 刻意与 `clipboard:write` 分开：后者是「写文本」，用户同意的是这个。把文件放进剪贴板是
 * 另一件事——用户在资源管理器里 Ctrl+V 会真的粘出这些文件的副本，影响面比一段文本大得多。
 */
const CLIPBOARD_WRITE_FILES_PERMISSION = 'clipboard:write-files'

/**
 * 定时任务权限。
 *
 * 刻意不复用任何既有名字：它让插件在**用户没打开它的时候**被系统拉起——这是权限模型里最需要
 * 用户知情的一类能力，必须有自己独立的名字，商店标注与用户授权页才看得到这次授权升级。
 */
const SCHEDULE_REQUEST_PERMISSION = 'schedule:request'

/**
 * 运行期增删搜索入口的权限。
 *
 * 刻意不复用任何既有名字：它让插件**改主界面上用户能看到的搜索入口**——用户当初同意的是别的事。
 * 这类「影响用户所见界面」的能力必须有自己的名字，商店与用户才看得到这次授权升级。
 */
const FEATURE_DYNAMIC_PERMISSION = 'feature:dynamic'

/**
 * 向主搜索框推送结果的权限。
 *
 * 与 `feature:dynamic` 分开：后者是「改自己的搜索入口」，这条是「往别人的搜索结果里塞条目」。
 * 两件事、两个名字，商店里分别标注。
 */
const FEATURE_MAINPUSH_PERMISSION = 'feature:mainpush'

/**
 * 调用平台 AI 模型的权限。
 *
 * **它消耗的是平台的付费额度**，是所有插件能力里唯一「按次花钱」的一项，所以必须有自己独立的名字，
 * 商店标注与用户授权页才看得到这次授权升级。插件走的是**单独的额度档**（服务端新表），烧光自己
 * 那一档不会影响用户的内置对话——但仍然是真金白银，名字必须显式。
 */
const AI_CHAT_PERMISSION = 'ai:chat'

/**
 * 把插件能力注册成 AI 工具的权限。
 *
 * 与 `ai:chat` 分开：后者是「插件去调模型」，这条是「把插件的能力交给模型来调」。两件事、两个名字，
 * 商店里分别标注——用户可能只愿意让插件问模型，而不愿意让模型反过来操作插件里的东西。
 */
const AI_TOOLS_PERMISSION = 'ai:tools'

/**
 * 工具循环的轮数上限。
 *
 * 模型调工具 → 工具结果回喂 → 模型再调……两个互相触发的工具（A 的结果让模型去调 B，B 又调回 A）
 * 会无限循环下去，而**每一轮都是一次真金白银的上游请求**。8 轮足够覆盖「查一下 → 算一下 → 答」
 * 这类正常的多步任务，又不至于让一次误配的插件把额度烧穿。
 */
const PLUGIN_AI_MAX_TOOL_ROUNDS = 8

/** 合法的思考强度取值（与契约逐字对齐）。 */
const PLUGIN_AI_REASONING_EFFORTS = ['none', 'low', 'medium', 'high'] as const

/** 思考强度的合法取值类型。 */
type PluginAiReasoningEffort = (typeof PLUGIN_AI_REASONING_EFFORTS)[number]

/**
 * 插件就绪回调的能力名。
 *
 * 它**不是权限**：宿主告诉插件「你已经被挂载」而已，不读也不改用户数据，无需用户知情同意。
 * 登记它只为让老宿主被 `requires` 拦下——见 pluginCapabilities 的 `plugin:ready`。
 * 所以这里不当权限门用，只做「老宿主有没有这条接口」的兼容探测。
 */
const PLUGIN_READY_CAPABILITY = 'plugin:ready'

/**
 * 判断是不是绝对路径。
 *
 * 外壳类操作（打开 / 回收站 / 取图标）只受理绝对路径：它们会动用户系统里真实的东西，而相对
 * 路径的含义随进程 cwd 而变，与其让主进程去猜一个半成品，不如在渲染层就挡掉、根本不发 IPC。
 * 判据收得宽一点——Windows 盘符、UNC（`\\server\share`）、POSIX 的 `/` 开头都算，
 * 插件可能在任何平台上跑。
 */
function isAbsolutePath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')
}

// 能力清单与兼容性判定原样转出（实现在 shared/pluginCapabilities），插件与既有调用方
// 不用改导入路径。
export {
  HOST_API_LEVEL,
  HOST_CAPABILITY_LEVELS,
  HOST_CAPABILITY_LABELS,
  hostSupportsCapability,
  capabilityApiLevel,
  listHostCapabilities,
  describeCapability,
  normalizeCapabilityList,
  normalizeMinApiLevel,
  evaluatePluginCompatibility,
  type PluginCompatibility,
  type PluginCompatibilityRequirement
} from '../../../shared/pluginCapabilities'

// AI 工具的类型从注册表原样转出（实现在 pluginToolRegistry）：插件写 registerTool 时拿到的形状，
// 与注册表内部收窄用的形状必须是同一份，两处各写一份迟早会漂。
export type { PluginToolDefinition, PluginToolParameter, PluginToolContext, PluginToolHandler } from './pluginToolRegistry'

/** 一条发给模型的对话消息。 */
export type PluginAiMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** assistant 消息上的工具调用请求（模型要求调用工具时才有）。 */
  toolCalls?: { id: string; name: string; arguments: string }[]
  /** role 为 tool 时，这条结果对应哪次工具调用。 */
  toolCallId?: string
}

/** 调用平台 AI 的选项。 */
export type PluginAiOptions = {
  /** 对话消息；至少要有一条 user。 */
  messages: PluginAiMessage[]
  /** 模型 id（取自 allAiModels）；不传用平台默认模型。 */
  model?: string
  /** 思考强度；'none' 表示关闭思考。 */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
  /** 参与函数调用的工具名（由 registerTool 注册）；不传或空数组表示不要工具。 */
  tools?: string[]
}

/** 一次对话的结果。 */
export type PluginAiResult = {
  /** 模型累计的完整回复文本。 */
  content: string
  /** 累计的思考内容（部分模型才单独回传）。 */
  reasoningContent?: string
  /** 实际使用的模型 id。 */
  model: string
  /** 本次一共发起了几轮上游请求（有工具调用时会大于 1）。 */
  rounds: number
}

/** 流式回调收到的分块。 */
export type PluginAiStreamChunk = {
  /** 本次增量文本。 */
  delta: string
  /** 模型 id。 */
  model: string
}

/** 一个可用的平台模型（额度按插件档算，与内置对话分开）。 */
export type PluginAiModel = {
  id: string
  label: string
  /** 这个模型今天还剩几次（插件额度）。 */
  remaining: number
  /** 是否不限量。 */
  unlimited: boolean
  /** 是否支持图片输入。 */
  vision?: boolean
}

/**
 * `api.ai()` 返回的对象：本身是 Promise（可直接 await），额外带一个 `abort()`。
 *
 * 与 uTools 的 `AiPromise` 同形——那里也是「一个能 await 的 Promise，上面挂一个中止方法」。
 * 这样插件既能写 `const r = await api.ai(...)`，也能写 `const p = api.ai(...); p.abort()`。
 */
export type PluginAiCall = Promise<PluginAiResult> & { abort: () => void }

/** 插件请求的采集流参数。 */
export type PluginCaptureStreamOptions = {
  /** 要采集的源 id，来自 desktopCapturer.getSources。 */
  sourceId?: string
  /** 源类型，仅作参考（真实类型由主进程按 sourceId 解析）。 */
  kind?: 'screen' | 'window'
  /** 要混入的音轨。 */
  audio?: { speaker?: boolean; microphone?: boolean }
  /** 目标帧率。 */
  fps?: number
  width?: number
  height?: number
}

/** 传给远程插件组件的宿主 API 形态。 */
export type ToolZenPluginApi = {
  /** 当前插件 code。 */
  pluginCode: string
  /** 复制文本（走主进程，窗口失焦也可用）。 */
  copyText: (text: string) => Promise<boolean>
  /** 读取系统剪贴板纯文本；没有内容时返回空串。 */
  readClipboardText: () => Promise<string>
  /** 读取系统剪贴板图片 Data URL；没有图片时返回空串。 */
  readClipboardImage: () => Promise<string>
  /** 清空系统剪贴板。 */
  clearClipboard: () => Promise<boolean>
  /** 将图片 Data URL 写入系统剪贴板。 */
  copyClipboardImage: (dataUrl: string) => Promise<boolean>
  /** 系统通知。 */
  showNotification: (body: string, title?: string) => Promise<boolean>
  /**
   * 本插件的宿主窗口此刻是否处于激活状态（已聚焦、可见、未最小化）。
   *
   * 插件页被宿主卸载之后（用户回到启动器、或独立插件窗口关掉）就不再有插件代码在跑了，
   * 所以拿它判断「用户还在不在看这个插件」通常就够了。需要区分「主窗口仍是前台、但用户已经
   * 切回启动器页面」这类情况时，再结合自己的挂载状态。
   */
  isWindowActive: () => Promise<boolean>
  /**
   * 注册一个系统级全局快捷键，写法见 Electron Accelerator，例如 `'CommandOrControl+Shift+K'`。
   *
   * 成功返回 `true`。写法不合法、组合键已经归宿主自己的呼出快捷键或别的插件窗口所有、
   * 或者系统里被别的应用占着时返回 `false`。至少要带一个修饰键：单键注册会把整个系统的那个键
   * 抢走，宿主不受理。
   *
   * 这条快捷键跟着插件实例走：插件退出（组件卸载、返回启动器、独立窗口关闭）时宿主自动注销，
   * 插件不用在 `onPluginOut` 里额外收尾。回调在插件所在窗口的渲染层执行，主窗口收起后只要插件
   * 页还没被会话重置卸载就照样会触发——插件可以借此调用 `api.showMainWindow()` 把自己唤回来。
   */
  registerShortcut: (accelerator: string, callback: () => void) => Promise<boolean>
  /** 注销全局快捷键；不传参数时注销本插件在这个窗口注册的全部快捷键。 */
  unregisterShortcut: (accelerator?: string) => Promise<boolean>
  /** 在 ToolZen 宿主窗口显示短暂的全局提示。 */
  toast: (message: string, durationMs?: number) => void
  /** 显示文件选择对话框；需要 file:dialog。 */
  showOpenDialog: (options?: PluginOpenDialogOptions) => Promise<string[]>
  /** 显示文件保存对话框；需要 file:dialog。 */
  showSaveDialog: (options?: PluginSaveDialogOptions) => Promise<string>
  /**
   * 读取剪贴板里的文件绝对路径；没有文件时返回空数组。需要 clipboard:read。
   *
   * Windows 上要多起一次 PowerShell 才拿得到完整列表（系统只把多文件放在 CF_HDROP 里，
   * Electron 的剪贴板读不到），一次约 0.5s，宿主带 1 秒缓存；别放在循环或定时器里。
   */
  readClipboardFiles: () => Promise<string[]>
  /**
   * 把拖拽 / 拖放进来的浏览器 File 反查成本地绝对路径（Electron 32 起 File.path 已移除）。
   *
   * 拿不到路径（比如拖的是浏览器里的选区）时返回空串。不需要权限：文件是用户自己拖进来的。
   */
  getPathForFile: (file: File) => string
  /**
   * 文件能力。read / scan / exists / reveal 需要 file:read；grant / rename 需要 file:write。
   *
   * 写操作还有一层运行期护栏：rename 只肯动「本次会话里用户确实交出来过的路径」——
   * 剪贴板里的文件、文件对话框选中的路径、拖放/粘贴登记过的路径、以及本插件事先 grant 过的路径。
   */
  file: {
    /**
     * 读取一批路径的元数据（名称 / 大小 / 修改时间 / 是否目录 / 主名与扩展名）。
     *
     * 目录一律展开成它的下一级子项，options.recursive 为 true 时继续往下钻；
     * options.includeDirectories 决定目录要不要作为条目出现（默认 false，只回文件）；
     * 读不动或已缺失的路径进 errors（EACCES / ENOENT），不会让整批扫不出来。
     */
    scan: (paths: string[], options?: PluginFileScanOptions) => Promise<PluginFileScanResult>
    /** 批量判断路径是否存在；exists 与入参一一对应，用于标出「同名文件已存在」。 */
    exists: (paths: string[]) => Promise<PluginFileExistsResult>
    /**
     * 批量重命名。
     *
     * 先 dryRun 预检（结果里 planned 表示会这么改、skipped/failed 带上原因），确认后再真跑一遍；
     * 返回的 applied 是真正落地的映射，反着再调一次就是撤销。单项失败不影响其它项。
     */
    rename: (request: PluginFileRenameRequest) => Promise<PluginFileRenameResult>
    /** 把一批路径登记进本次会话的授权范围，返回收下的与拒掉的（只收绝对路径）。 */
    grant: (paths: string[]) => Promise<PluginFileGrantResult>
    /** 在资源管理器 / 访达里定位一个路径；路径已被删掉时退回打开它所在的目录。 */
    reveal: (path: string) => Promise<boolean>
    /**
     * 把二进制内容写入磁盘，返回真实落盘路径。需要 file:write。
     *
     * 只受理**本次会话里用户确实交出来过的路径**——`showSaveDialog` 选中的、剪贴板里的
     * 文件、拖放/粘贴登记过的、或本插件事先 `grant` 过的。插件自己拼的路径一律回
     * `not-granted`，这是与 `rename` 同一层的护栏（防误操作，不是防恶意插件）。
     *
     * 传 `offset` 即可从中间续写（边收边落盘），不传则是「从 0 整份覆盖」的老语义。
     */
    write: (request: PluginFileWriteRequest) => Promise<PluginFileWriteResult>
    /**
     * 按偏移读取文件内容，返回这一段字节。需要 `file:read-content`。
     *
     * **与 `scan` 不是同一项权限**：`scan` 只给元信息，这个方法给的是**文件内容本身**，
     * 所以宿主单开了一项权限，商店与用户都能看到这次授权升级。
     *
     * 授权护栏与 `write` 同级：只读本次会话里用户确实交出来过的路径，
     * 没 `grant` 过的路径一律 `not-granted`。拖进来的文件要先 `getPathForFile` + `grant`。
     *
     * 循环读的写法（`size` 与 `eof` 就是为它准备的，不必先 scan 一次）：
     * ```js
     * let offset = 0
     * for (;;) {
     *   const chunk = await api.file.read({ path, offset, length: 4 * 1024 * 1024 })
     *   if (!chunk.ok) throw new Error(chunk.message)
     *   if (chunk.data.byteLength) send(chunk.data)
     *   offset += chunk.data.byteLength
     *   if (chunk.eof) break
     * }
     * ```
     */
    read: (request: PluginFileReadRequest) => Promise<PluginFileReadResult>
  }
  /**
   * 局域网自动发现。需要 `lan:discover`。
   *
   * 宿主在管理范围组播地址上收发小报文，**同一网段**的 ToolZen 之间可以互相看见，
   * 不用用户手工复制粘贴连接码。不经过任何服务器，也不出本地网络。
   *
   * 前提是网络允许组播：企业 WiFi、访客网络、部分路由器会屏蔽它，此时
   * `advertise` / `discover` 会如实回 `ok: false`（`code: 'unavailable'`），
   * 插件应当退回到「手工交换连接码」那条路，而不是卡在「正在搜索」。
   *
   * 载荷（`payload`）最长 2048 字符，正好够放一条 SDP 连接码；更大的内容请走已经建立的数据通道。
   */
  lan: {
    /** 开始播报自己；返回的 id 交给 stop。窗口销毁时宿主自动收摊。 */
    advertise: (request: PluginLanAdvertiseRequest) => Promise<PluginLanAdvertiseResult>
    /**
     * 搜一轮同网段的对端，等 `timeoutMs` 后返回这一轮听到的清单。
     *
     * 语义是「探一次、等一会儿、把听到的给你」，不是持续订阅。要长期盯着就自己隔几秒调一次
     * ——一次调用只占一个短窗口，不会在插件被卸载后还留一条监听。
     */
    discover: (request: PluginLanDiscoverRequest) => Promise<PluginLanDiscoverResult>
    /** 停止播报；不传 id 时停掉本插件在当前窗口登记的全部广告。 */
    stop: (id?: string) => Promise<boolean>
    /**
     * 列出当前可扫的网卡与网段（IPv4、不含回环）。需要 `lan:scan`。
     *
     * 每一项带 `networkId`（如 `192.168.1.0/24`）与 `isDefault`。**选网段用 `networkId`，
     * 不要用地址**：换网之后地址可能还落在同一段里，而网段标识是识别「换网了」的可靠依据。
     * 多网卡机器上优先展示 `isDefault` 为 true 的那条——它才是路由器所在的那块网卡，
     * VPN / WSL / Hyper-V / Docker 都会造出额外的私有网段，还常常排在最前面。
     *
     * `kind` 是启发式判定的类型（虚拟网卡优先于有线，因为 `vEthernet` 里也含 `ethernet`），
     * 只用于显示，别拿它做逻辑判断。
     */
    getInterfaces: () => Promise<PluginLanInterface[]>
    /**
     * 扫一轮指定网段。需要 `lan:scan`。
     *
     * 语义与 `discover` 一致：**扫一轮、等一会儿、把这一轮的结果给你**，不是持续订阅。
     * `interfaceId` 与 `networkId` 都取自 `getInterfaces()`，且 `networkId` 必须逐字命中
     * 本机某块网卡**当前**的网段——插件能扫的范围，与这台电脑此刻所在的网络完全重合。
     *
     * 结果里每台设备都带**本轮的响应证据**（`evidence`）：要么某个端口完成了 TCP 握手
     * （`port-open`），要么对方回了 RST（`host-rejected`，端口没开但这个 RST 是对方亲自回的）。
     * 两种都代表这一轮真的收到了对方的报文，**不会**拿系统 ARP 缓存里的旧条目充数——
     * 关机的机器在 ARP 表里能躺很久。`mac` 是在确认在线**之后**从邻居表补的，读不到就是空串。
     *
     * 超时（`code: 'timeout'`）时 `devices` 是**已经扫到的那部分**，不是空的：大网段上
     * 时间不够是常态，把扫到的一半丢掉才是真的浪费。插件应当照常展示，并提示结果可能不全。
     */
    scan: (request: PluginLanScanRequest) => Promise<PluginLanScanResult>
    /**
     * 取消一轮还在跑的扫描，成功返回 true。需要 `lan:scan`。
     *
     * **只取消得动本插件实例发起的那些**：同一个窗口里另一个插件、或者别的窗口，
     * 拿了 `requestId` 也停不了。插件退出（组件卸载、窗口关闭）时宿主会自动收掉
     * 它名下所有还在跑的扫描，插件不必在 `onPluginOut` 里额外收尾。
     *
     * 找不到就返回 false——已经跑完、已经被取消过、或者压根不是自己发起的，都算找不到。
     */
    cancelScan: (requestId: string) => Promise<boolean>
  }
  /**
   * 端口与进程能力。`list` 需要 `ports:read`，`kill` 需要 `ports:kill`。
   *
   * 这一组是「排查端口占用」的完整回路：`list` 找出谁在听，`kill` 把那个进程结束掉。
   * 两项权限刻意分开——只读的那一半风险与 `lan:scan` 同级，而 `kill` 是**破坏性**的（见下）。
   */
  ports: {
    /**
     * 枚举本机所有监听端口（IPv4 与 IPv6、tcp 与 udp 都在内）。需要 `ports:read`。
     *
     * 只读，不碰进程、不改系统状态。每一条带监听地址、端口、协议、PID、进程名与进程路径；
     * 进程信息是**尽力而为**：端口一定准，读不到属主时那一行照样回来，只是 `pid` 为 0、
     * 进程名与路径是空串——插件要据此显示「未知进程」，而不是整块列表都不可用。
     *
     * 实现要起一次系统命令（Windows 走 netstat，Linux 走 ss，macOS 走 lsof），几百毫秒起步，
     * **别放进轮询或定时器里高频调**：用户看列表时按需刷新一次就够了。
     *
     * 没权限 / 老宿主没有这条接口时回 `{ ok: false, ports: [], message: ... }`，插件据此
     * 显示「当前客户端不支持」而不是抛异常。平台不支持或命令不可用时同样回 `ok: false` +
     * `message`，不是空数组——「查不了」和「一个端口都没有」是两件事。
     */
    list: () => Promise<PortListResult>
    /**
     * 结束一个占用端口的进程。需要 `ports:kill`。
     *
     * **有破坏性：它会杀掉用户机器上正在运行的进程。** 杀错了，用户正在调试的 dev server、
     * 本地数据库、甚至别的应用凭空消失，未保存的工作可能一起没了。这是整个插件 API 面里
     * 唯一有这种后果的能力，所以下面几条都是硬约束，不是建议。
     *
     * **`confirmed: true` 是硬性要求。** 宿主**不会**替插件弹确认框——只有插件知道用户点的是
     * 「结束 node.exe（PID 4820）」还是「关掉这个面板」。插件必须自己先向用户展示**要结束哪个
     * 进程**（进程名 + PID + 端口）并取得明确同意，再把 `confirmed: true` 传进来。
     * 没带或不为 `true` 时宿主直接回 `{ ok: false, code: 'not-confirmed' }`，什么都不做。
     *
     * **只按 PID 定位。** 传 `port` 只是为了让结果与日志更可读，宿主**不会**「按端口找进程再杀」：
     * 一个端口可能同时被多个进程监听（SO_REUSEPORT、双栈下 tcp/tcp6 各占一条），而且端口会被
     * 快速复用——从 `list()` 到用户点确认之间，3000 后面很可能已经换了一个进程。按端口杀
     * 在这种场景下必然误伤。
     *
     * **结束的是整个进程，不是「关掉那个端口」。** 进程可能还有别的用途（一个 dev server
     * 同时监听 3000 / 3001 / 9229 很常见），杀之前要让用户知道这一点，而不是只说「释放这个端口」。
     *
     * `pid` 必须是正整数；非法时渲染层直接回 `{ ok: false, code: 'invalid' }`，不走 IPC。
     * `force` 为 true 表示强杀（SIGKILL / TerminateProcess），进程来不及收尾、临时文件与
     * 未落盘的写入都可能丢；留给「普通结束被拒或超时」的兜底，别默认开。
     *
     * 结果里的 `pid` 是实际结束的进程，`code` 说明失败原因（`not-found` / `denied` / `failed`）。
     * 没权限 / 老宿主没有这条接口时回 `{ ok: false, code: 'invalid', message: '需要声明 ports:kill 权限' }`。
     */
    kill: (request: PortKillRequest) => Promise<PortKillResult>
  }
  /**
   * 模拟键盘与鼠标。需要 `input:simulate`。
   *
   * **这是整个插件 API 面里唯一能操作操作系统输入设备的能力。** 调用的那一刻，按键与鼠标
   * 事件是真的发到系统上的——用户正在用的那个窗口会收到它们，就像他自己按的一样。
   * 所以这一组的每个方法都遵守同一份契约：
   *
   * - **影响的是「当前焦点所在的窗口」**，不是插件自己。插件窗口有焦点时，按键会落回插件里
   *   （通常不是作者想要的）——需要往别的程序里输入时用 `input.paste.*` 那一组，它会把焦点交还出去。
   * - **一律不抛错**，结果是 `{ ok, code?, message? }`。失败（原生模块不可用、参数不合法、
   *   平台不支持）都属于插件该据以降级的正常分支，不必写 try/catch。
   * - **平台差异**：三个平台都有实现，但**只有 Windows 做过端到端实测**。macOS 需要用户
   *   在「系统设置 → 隐私与安全性 → 辅助功能」里授权本应用，Linux 在 Wayland 下可能被拒。
   *   拿不准时先用 `input.isAvailable()` 问一句。
   */
  input: {
    /**
     * 当前环境是否支持输入模拟。
     *
     * **不需要权限**（只回答「这台机器能不能」，不产生任何动作）。原生模块加载失败时
     * 回 false——插件据此把相关入口藏起来，而不是等用户点了才报一句看不懂的错误。
     */
    isAvailable: () => Promise<boolean>
    /**
     * 模拟按下并松开一个键，可同时按住若干修饰键。需要 `input:simulate`。
     *
     * 键名沿用 uTools 的小写短名：`'enter'` / `'esc'` / `'tab'` / `'space'` / `'up'` / `'f1'`；
     * 单个字母数字直接写 `'v'` / `'5'`；符号写 `'-'` / `'/'` / `'['` 等。修饰键：
     * `'ctrl'` / `'shift'` / `'alt'` / `'command'`（macOS 上等价 `'cmd'` / `'meta'`）。
     *
     * ```js
     * await api.input.tapKey('v', ['ctrl'])   // Windows/Linux 粘贴
     * await api.input.tapKey('v', ['command']) // macOS 粘贴
     * ```
     *
     * **一项修饰键认不出来就整次拒绝**，不是「跳过坏的那个」——半个组合键比不按更糟：
     * 用户以为按了 Ctrl+V，实际只按了 V，一个 `v` 就敲进他的文档。
     *
     * 不管成功失败，宿主都会保证按键被松开（底层卡住时 `finally` 里强制 release），
     * 不会把某个键按死在用户机器上。
     */
    tapKey: (key: string, modifiers?: string[]) => Promise<PluginInputSimulateResult>
    /**
     * 把鼠标移到屏幕坐标。需要 `input:simulate`。
     *
     * 坐标是**物理像素**，与 `api.getCursorScreenPoint()` 同一套（多显示器下负坐标合法）。
     * 只接受真正的数字：字符串 `'100'` 会被拒——坐标上的宽容转换等于把写错的调用变成
     * 「鼠标飞到屏幕左上角点了一下」。
     */
    moveMouse: (x: number, y: number) => Promise<PluginInputSimulateResult>
    /**
     * 在指定坐标点击鼠标。需要 `input:simulate`。
     *
     * `x` / `y` **要么都给、要么都不给**（不给就在当前鼠标位置点）。只给一个会被拒——
     * 「x 用给的、y 用当前的」这种半吊子行为更难排查。
     *
     * 把「移动 + 点击」合成一次调用比分开两次更稳：中间不会出现「鼠标已经移过去但还没点」
     * 的可见中间态。
     */
    click: (x?: number, y?: number) => Promise<PluginInputSimulateResult>
    /** 在指定坐标（或当前位置）双击。需要 `input:simulate`。 */
    doubleClick: (x?: number, y?: number) => Promise<PluginInputSimulateResult>
    /** 在指定坐标（或当前位置）右键单击。需要 `input:simulate`。 */
    rightClick: (x?: number, y?: number) => Promise<PluginInputSimulateResult>
    /**
     * 逐字模拟键盘输入（**不走剪贴板**）。需要 `input:simulate`。
     *
     * **只支持 ASCII 可打印字符**（外加换行与制表符）。中文、Emoji 没有对应的物理键，
     * 底层打不出来；中文输入法还会截走字符键，把 `z` 变成 `z'`。检测到非 ASCII 时**直接拒绝**，
     * 而不是「尽力打出一部分」——半截内容比不打更糟。需要 Unicode 请用 `input.paste.text`。
     *
     * 长度上限 500 字符：模拟按键是逐字符的，几千字会占用用户机器好几秒，期间键盘都被占着。
     *
     * 保留这条接口的理由：有些程序（终端、密码框）不接受粘贴，只接受按键。
     */
    typeText: (text: string) => Promise<PluginInputSimulateResult>
    /**
     * 把文件拖出插件窗口，交给别的程序。需要 `input:simulate`。
     *
     * **必须在 `dragstart` 里调用，并且先 `preventDefault()`**：
     *
     * ```js
     * function onDragStart(event) {
     *   event.preventDefault()
     *   api.input.startDrag(['C:\\path\\to\\file.txt'])
     * }
     * ```
     *
     * 原因：Electron 的拖拽只有「文件交给系统」这一半，真正的拖动由系统在**鼠标按住**的
     * 状态下完成。不在真实鼠标事件里调用，就什么都不会发生，也不报错。
     */
    startDrag: (paths: string[]) => Promise<PluginInputSimulateResult>
    /**
     * 把内容粘贴进用户刚才在用的外部程序。需要 `input:paste`。
     *
     * 这一组不是「往当前焦点发按键」，而是**一整套交接**：收起宿主窗口 → 把系统焦点
     * 交还给用户唤起宿主之前正在用的那个程序 → 复核交还成功 → 才模拟粘贴。
     *
     * **安全护栏（不是建议，是硬约束）**：交还焦点失败时（目标程序已关闭、被系统前台锁拒绝）
     * 一律**中止**并回 `code: 'no-focus'`，**绝不盲打**。把内容打给一个用户没预期的窗口，
     * 比「什么都没粘上」糟糕得多。
     *
     * **会临时改写用户剪贴板**，粘贴完成后立刻写回原内容。唯一保不住的情况是目标程序
     * **异步**读取剪贴板（少数应用会延迟到下一次事件循环），那属于目标程序的行为。
     *
     * 没有可用目标窗口时回 `code: 'no-target'`——典型原因是用户直接从桌面启动器里打开插件、
     * 之前没在任何外部程序里操作过。
     */
    paste: {
      /** 把一段文本粘进外部程序。需要 `input:paste`。空文本直接回 `invalid`。 */
      text: (text: string) => Promise<PluginInputSimulateResult>
      /**
       * 把一批文件（或文件夹）粘进外部程序。需要 `input:paste`。
       *
       * 不存在的路径会被剔除；一条有效的都不剩时回 `invalid`，**不会**用空列表覆盖剪贴板。
       */
      files: (paths: string[]) => Promise<PluginInputSimulateResult>
      /**
       * 把图片粘进外部程序。需要 `input:paste`。
       *
       * 三种入参都接受：文件路径、`data:` URL、或原始字节数组（`Uint8Array` / `number[]`）。
       * 最常见的用法是配合 `api.readClipboardImage()` 或 `api.renderQrCode()` 的返回。
       */
      image: (source: string | Uint8Array | number[]) => Promise<PluginInputSimulateResult>
    }
  }
  /**
   * 读取本机网卡地址。**不需要权限**（只读、不含用户数据）。
   *
   * 用途是排查「两台电脑不在同一网段」这类失败：界面上把本机地址显示出来，
   * 用户对一眼就知道问题在哪。仍登记为 `lan:discover` 能力，让老宿主能被 `requires` 拦下。
   */
  getLocalAddresses: () => Promise<PluginLocalAddress[]>
  /**
   * 把一段文本渲染成二维码 PNG Data URL。**不需要权限**（纯计算，不碰用户数据）。
   *
   * 典型用途是把长连接码变成二维码，对端扫码即可，省掉「复制长文本漏字符」这一类问题。
   * 返回的地址可直接喂给 `copyClipboardImage`，也可以塞进 `<img src>`。
   */
  renderQrCode: (request: PluginQrCodeRequest) => Promise<PluginQrCodeResult>
  /**
   * 屏幕采集能力。需要 screen:capture。
   *
   * 插件跑在宿主渲染进程里，但**采集源无法在渲染层枚举**（W3C 规范明确禁止
   * `enumerateDevices` 暴露它们），所以枚举走主进程；而按源取流只能靠
   * `navigator.mediaDevices.getDisplayMedia()`——它由宿主安装的 request handler 授权。
   */
  desktopCapturer: {
    /**
     * 枚举可录制的屏幕与窗口（标题、缩略图、应用图标）。
     *
     * 屏幕源与窗口源一起回；`thumbnailSize` 给 0 表示不要缩略图，枚举更快。
     * 窗口录制必须先枚举再选源，这是唯一的通路。
     */
    getSources: (options?: PluginDesktopSourcesOptions) => Promise<PluginDesktopSource[]>
  }
  /**
   * 按源取流。需要 screen:capture。
   *
   * 内部先把「这次要录哪个源」告诉主进程，再调 `getDisplayMedia` —— 因为
   * `getDisplayMedia` 按规范不接受 deviceId，插件没法在调用时直接指定源。
   *
   * **必须在用户手势里调用**（规范要求 transient user activation，且文档要处于聚焦状态）。
   * `audio.speaker` 请求系统回环音频：Windows 可靠；macOS 需要 14.2+ 且宿主 Info.plist 带
   * `NSAudioCaptureUsageDescription`；Linux 不支持，会被静默忽略。
   */
  capture: {
    getStream: (options?: PluginCaptureStreamOptions) => Promise<MediaStream>
  }
  /**
   * 系统级媒体权限状态。需要 screen:capture。
   *
   * 被系统拒绝（macOS 的 TCC、Windows 的隐私总开关）时渲染层只会看到一个
   * `NotAllowedError`，拿这个才能给出「去系统设置里授权」这种可操作提示。
   */
  systemPreferences: {
    getMediaAccessStatus: (type: PluginMediaAccessType) => Promise<PluginMediaAccessStatus>
  }
  /**
   * 桌面级区域选区。需要 screen:capture。
   *
   * 宿主在所有显示器之上开一层透明置顶覆盖层，用户在**真实桌面**上框选；
   * 返回屏幕坐标（DIP）矩形，取消时返回 null。拿到后配合 `screen.getDisplayMatching`
   * 即可换算到采集流内的位置。
   */
  overlay: {
    selectRegion: () => Promise<PluginScreenRect | null>
  }
  /**
   * 阻止主窗口隐藏后的会话重置，让插件页留在内存里。**不需要任何权限。**
   *
   * 主窗口收起后，宿主默认会在「设置 - 会话重置」的等待时间（默认 30 秒）后把界面重置回
   * 搜索首页——插件页随之被卸载。后台任务型插件（录制、导出、长轮询、批量处理）会因此中断。
   *
   * 用法：开始长任务时 `holdSessionReset(true)`，结束时 `holdSessionReset(false)`。
   * 建议配合 `onPluginOut` 兜底释放，避免插件被切走时把持有留在那里。
   *
   * 与权限无关是刻意的：它只是「别把我卸载掉」，不读也不改用户的任何数据，不需要用户知情同意。
   * 宿主会做三件事兜底：同一插件重复 hold 不会叠加、插件页卸载时自动释放、主窗口重新显示后
   * 持有不再影响下一次隐藏（下次隐藏会重新计时）。
   */
  holdSessionReset: (held: boolean) => Promise<boolean>
  /**
   * 置顶悬浮窗：在所有应用之上开一个小窗，加载**本插件自己的产物**。需要 `screen:capture`。
   *
   * 用途是录屏期间的控制条这类「要浮在桌面最上层、不在任务栏、还要盖得住别的应用」的界面。
   * 分工是**窗口能力归宿主、样式归插件**：宿主负责置顶 / 透明无边框 / 不进任务栏 /
   * 拖动跟手 / 排除自身采集，插件在自己的产物里渲染那条控制条。
   *
   * 悬浮窗里跑的是同一份插件代码，靠 `api.getWindowType() === 'float'` 认出自己那一侧，
   * 只渲染控制条而不是完整界面；两个窗口之间用 `api.postFloatMessage` / `api.onFloatMessage` 通信。
   */
  floatWindow: {
    /**
     * 打开悬浮窗（同一插件同时只留一个，重复调用会把它拎到前面）。
     *
     * 默认 `excludeFromCapture: true` —— **不允许这个窗口出现在屏幕录制里**。
     * 不做这件事的话，用户录完会发现录像里有一条控制条在飘，而且永久留在成品里。
     */
    open: (options?: PluginFloatWindowOptions) => Promise<boolean>
    /** 关闭悬浮窗。停止任务时必须真的关掉，否则屏幕上会永久留一条浮着的窗口。 */
    close: () => Promise<boolean>
    /** 按内容重新量一次尺寸；只改尺寸不动位置。 */
    resize: (size: { width: number; height: number }) => Promise<boolean>
    /**
     * 拖动三个信令：按下 → 拖动中（每次 pointermove）→ 抬手。
     *
     * 位移由宿主按**屏幕坐标**算：多屏 + 混合 DPI 下渲染层拿不到准确的全局坐标，
     * 自己算会在跨屏时漂。
     */
    beginDrag: () => void
    updateDrag: () => void
    endDrag: () => void
  }
  /**
   * 发一条消息给「另一个」插件窗口。需要 `screen:capture`。
   *
   * 方向由宿主按发送者身份判定：主窗口发出去 → 悬浮窗收到；悬浮窗发出去 → 主窗口收到。
   * 两个窗口调的是同一个方法，插件不用自己判断方向。
   */
  postFloatMessage: (payload: unknown) => Promise<boolean>
  /** 接收另一个插件窗口发来的消息；返回取消函数。需要 `screen:capture`。 */
  onFloatMessage: (callback: (payload: unknown) => void) => () => void
  /**
   * 网络能力。需要 network:fetch。
   *
   * 与浏览器 fetch 同名同形，区别是请求由宿主主进程发出，因此不受同源策略约束——
   * 自建网关、官方接口这类不返回 CORS 头的服务，只有走这里才调得通。
   * 响应体会边收边推，流式对话（SSE）的逐字输出与直连时一样。
   */
  network: {
    /**
     * 发起一次网络请求，返回与浏览器一致的 Response（含可读的 body 流）。
     *
     * 只接受 http / https；请求不带宿主的 cookie；body 只支持字符串，请自行序列化。
     * 失败时按 fetch 的约定抛错：中断是 AbortError，其余是带 code 的 TypeError。
     */
    fetch: (input: string | Request, init?: RequestInit) => Promise<Response>
  }
  /** 播放系统提示音。 */
  shellBeep: () => Promise<boolean>
  /** 最小化主窗口。 */
  hideMainWindow: () => void
  /**
   * 收起主窗口，并让本插件页**不被会话重置卸载**。**不需要任何权限。**
   *
   * 「隐藏窗口 + 别重置我」是后台任务型插件最常见的组合（录制、导出、长轮询、批量处理），
   * 所以并成一次调用——分开调容易漏掉后一步，漏了的后果是任务在 30 秒后被静默中断。
   *
   * 语义上等价于 `holdSessionReset(true)` 之后 `hideMainWindow()`。释放用
   * `holdSessionReset(false)`；插件页卸载时宿主也会自动释放。
   *
   * @param hold 默认 true；传 false 表示「收起窗口，但照常按会话重置时间卸载我」。
   */
  hideMainWindowKeepAlive: (hold?: boolean) => void
  /** 显示并聚焦主窗口。 */
  showMainWindow: () => Promise<boolean>
  /** 退出当前插件（返回搜索首页）。 */
  outPlugin: () => void
  /** 将当前插件分离为可调整尺寸且不随主窗体失焦隐藏的独立窗口。 */
  detachWindow: (options?: PluginDetachWindowOptions) => Promise<boolean>
  /** 调整主窗口内容高度；独立窗口中返回 0。 */
  setExpendHeight: (height: number, options?: { minimumHeight?: number; animate?: boolean; durationMs?: number }) => Promise<number>
  /** 当前插件实例是否已经运行在独立窗口中。 */
  isDetachedWindow: () => boolean
  /** 跳转到另一个已安装插件，payload 作为其 initialText。 */
  redirect: (code: string, payload?: string) => void
  /** 当前进入动作（等价 onPluginEnter 首次参数）。 */
  getEnterAction: () => PluginApiEnterAction
  /** 注册进入回调（挂载与再次进入均触发）；返回取消函数。 */
  onPluginEnter: (callback: (action: PluginApiEnterAction) => void) => () => void
  /** 注册退出回调（组件卸载触发）；返回取消函数。 */
  onPluginOut: (callback: () => void) => () => void
  /** 注册插件分离事件；返回取消函数。 */
  onPluginDetach: (callback: () => void) => () => void
  /** 注册主题变化事件；返回取消函数。 */
  onThemeChange: (callback: (theme: 'light' | 'dark') => void) => () => void
  /** 注册主窗口显示事件；返回取消函数。 */
  onWindowShow: (callback: () => void) => () => void
  /** 注册主窗口隐藏事件；返回取消函数。 */
  onWindowHide: (callback: () => void) => () => void
  /**
   * 申请一个定时任务（按 `code` 去重，同 code 再调就是覆盖旧规则）。需要 `schedule:request`。
   *
   * 任务归宿主所有、由**主进程**调度：插件窗口关掉、甚至用户压根没打开过插件，到点了照样会
   * 被系统拉起。所以这不是「渲染层的 setInterval」——插件不需要、也不该自己在页里守着定时器。
   *
   * 触发规则 `trigger` 是毫秒时间戳（一次性）或 `{ cron, startTime?, endTime? }`（周期性）。
   * 是否放行由宿主按权限与配额决定，结果里 `ok` 为假时 `message` 说明原因。
   *
   * 名字与 uTools 的 `utools.requestSchedule` 逐字对齐（这一组四个方法都在顶层、不加命名空间），
   * 存量插件迁移时不必改调用点。
   */
  requestSchedule: (schedule: PluginScheduleRequest) => Promise<PluginScheduleResult>
  /** 列出本插件已申请的全部定时任务；老宿主或主进程回错形状时回 `[]`。需要 `schedule:request`。 */
  getSchedules: () => Promise<PluginScheduleInfo[]>
  /**
   * 移除一个已申请的定时任务，返回是否真的移除了。需要 `schedule:request`。
   *
   * **与 uTools 不同：不存在的 code 不抛错，只回 `false`** —— 插件作者更希望拿到一个布尔值，
   * 而不是为一个「本来就没了」的任务去接异常。
   */
  removeSchedule: (code: string) => Promise<boolean>
  /**
   * 订阅定时任务触发；返回取消函数。需要 `schedule:request`。
   *
   * 宿主把**全部**插件的触发都广播到窗口（主进程分不清窗口里挂的是哪个插件），这里按
   * `pluginCode` 过滤，插件只会收到自己那一条。订阅跟着插件实例走：插件退出时自动退订，
   * 不必在 `onPluginOut` 里收尾。
   *
   * 名字与 uTools 的 `utools.onScheduleTrigger` 对齐。
   */
  onScheduleTrigger: (callback: (action: { code: string }) => void) => () => void
  /**
   * 注册一个「主搜索框推送」回调。需要 `feature:mainpush`。
   *
   * 语义照 uTools：用户在**主搜索框**打字时宿主调这个回调，插件同步返回一组结果项；
   * 用户选中某条后，宿主再回调 `onSelect(id)`（`id` 原样来自该条结果项）。
   *
   * 回调是**同步返回数组**的（uTools 也是同步的）：它在每次按键的搜索热路径上被调用，
   * 不能是 async——返回 Promise 会被当成「没有结果」。所以别在里面做网络请求或重活。
   *
   * 与 `onPluginEnter` 这类事件订阅不是一回事：**它不是订阅**，是「把一段逻辑登记给宿主，
   * 等宿主搜索时来问」。因此不经过 bridgeCleanupCallbacks，但返回的取消函数同样有效；
   * 插件退出（组件卸载）时宿主会自动注销，不必在 `onPluginOut` 里额外收尾。
   *
   * 没权限、老宿主不支持、或 callback 不是函数时回一个空的取消函数，插件照样能安全调用与清理。
   */
  onMainPush: (callback: (query: string) => MainPushItem[], onSelect?: (id: string) => void) => () => void
  /**
   * 运行期新增 / 覆盖一个搜索入口。需要 `feature:dynamic`。
   *
   * 同一 `code` 再调就是覆盖旧规则。`pluginCode` 由宿主注入，插件伪造不了——插件跑在主窗口
   * 渲染层，主进程从 sender 认不出是哪个插件，只能靠入参自报身份（同 `schedule` 那批的做法）。
   *
   * 没权限 / 老宿主不支持 / 入参形状不对时一律回 `false`，插件据此走降级分支。
   */
  setFeature: (feature: PluginFeatureItem) => Promise<boolean>
  /** 列出本插件当前登记的搜索入口；不传 codes 返回全部。需要 `feature:dynamic`。 */
  getFeatures: (codes?: string[]) => Promise<PluginFeatureItem[]>
  /**
   * 移除一个已登记的搜索入口，返回是否真的移除了。需要 `feature:dynamic`。
   *
   * **与 uTools 不同：不存在的 code 不抛错，只回 `false`** —— 插件作者更希望拿到一个布尔值，
   * 而不是为一个「本来就没了」的入口去接异常（口径同 `removeSchedule`）。
   */
  removeFeature: (code: string) => Promise<boolean>
  /**
   * 注册「插件代码已加载完成」回调。需要 `plugin:ready`（只作兼容探测，不是权限门）。
   *
   * 远程插件是异步加载的，插件在 `setup()` 里注册，而「已就绪」的信号可能先到也可能后到。
   * 所以这里做成**注册时若已就绪就立刻触发一次**——正是本文件 `onThemeChange` 的既有做法。
   *
   * 老宿主没有这条接口时回一个空的取消函数（回调永不触发），插件不必自己判版本。
   */
  onPluginReady: (callback: () => void) => () => void
  /**
   * 调用平台 AI 模型。需要 `ai:chat`。
   *
   * 对齐 uTools 的 `utools.ai(options[, streamCallback])`：
   * - 不传 `streamCallback`：一次性 resolve 成 {@link PluginAiResult}。
   * - 传了 `streamCallback`：流式，逐块回调 {@link PluginAiStreamChunk}，最终仍 resolve 成结果。
   *
   * 返回的是一个**带 `abort()` 的 Promise**（同 uTools 的 AiPromise）：调用 `abort()` 中止本次对话，
   * 那个 Promise 会以 `name === 'AbortError'` 的错误 reject（uTools 也是这么做的，插件据此区分
   * 「用户主动停了」与「出错了」）。`abort()` 之后可以安全地重复调，不会再有副作用。
   *
   * **工具循环**：`options.tools` 是工具名数组（由 `registerTool` 注册）。宿主把这些工具转成模型
   * 认识的格式随请求发出去；模型回 `tool_calls` 时宿主就地执行对应工具、把结果作为 `role: 'tool'`
   * 的消息回喂，**循环直到模型不再要求工具**（上限 8 轮，见 PLUGIN_AI_MAX_TOOL_ROUNDS）。
   * 返回值里的 `rounds` 是实际发起的上游请求轮数。
   *
   * **额度**：走的是插件自己的额度档（服务端新表），与用户的内置对话分开——插件烧光自己那档
   * 不会影响用户的内置对话。但仍然是付费服务，别在循环或定时器里无脑调。
   *
   * 老宿主没有这条接口时 reject 一个说明性错误（不是回空值）：调用方需要知道失败原因，
   * 空值没法表达「这台客户端还不支持」。没声明 `ai:chat` 时同样 reject。
   */
  ai: (options: PluginAiOptions, streamCallback?: (chunk: PluginAiStreamChunk) => void) => PluginAiCall
  /**
   * 列出平台当前可用的模型清单（每条带插件额度的剩余次数）。**不需要权限**。
   *
   * 不需要权限是刻意的：它只是列一下有哪些模型可用，**不消耗任何额度、不读用户数据**，
   * 与 `getApiLevel` 同类。真正消耗额度的是 `ai()`，那一步才过权限门。
   *
   * 未登录时服务端回空清单，插件据此显示登录引导（`[]` 是正常结果，不是错误）。
   * 老宿主没有这条接口、或主进程回错形状时也回 `[]`，插件不必自己判类型。
   */
  allAiModels: () => Promise<PluginAiModel[]>
  /**
   * 注册一个供模型调用的工具。需要 `ai:tools`。
   *
   * 签名比 uTools 的 `utools.registerTool(name, handler)` 多一个显式的**完整定义对象**
   * （含 `name` / `description` / `parameters`）：模型靠 description 决定什么时候调这个工具，
   * 没有描述的工具基本没用，所以把它提成必填的第一参数，而不是一个可省的第三参数。
   *
   * 成功回 `true`；没权限、定义不合法（name 或 description 为空）、handler 不是函数时回 `false`，
   * 插件据此走降级分支（例如不把工具名放进 `ai()` 的 `options.tools`）。
   *
   * **不返回注销函数**：工具跟着插件实例走，插件退出时由 `emitOut` 统一注销（见那里的说明），
   * 插件不必在 `onPluginOut` 里额外收尾。同名再注册就是覆盖旧实现（与 uTools 一致）。
   */
  registerTool: (definition: PluginToolDefinition, handler: (context: PluginToolContext) => unknown) => boolean
  /**
   * 存储。两套并存：
   * - `get` / `put` / `remove`：**同步**的键值接口（localStorage 语义，遗留）；
   * - `documents` / `attachments` / `usage`：**异步**的文档型与二进制存储，带 `_rev` 冲突检测。
   *
   * 新代码请用后者。前者不会移除（自 1 级起就发给插件了），但不能升级成后者——
   * 它是同步的，而文档型必须走 IPC，同名方法既同步又异步会让老代码拿到一个 Promise。
   */
  db: {
    get: <T = unknown>(key: string) => T | null
    put: (key: string, value: unknown) => boolean
    remove: (key: string) => boolean
    /** 文档型数据库。需要 `db:documents`。 */
    documents: {
      get: (id: string) => Promise<PluginDbDoc | null>
      put: (doc: PluginDbDoc) => Promise<PluginDbResult>
      remove: (target: string | PluginDbDoc) => Promise<PluginDbResult>
      bulkDocs: (docs: PluginDbDoc[]) => Promise<PluginDbResult[]>
      allDocs: (filter?: string | string[]) => Promise<PluginDbDoc[]>
    }
    /** 二进制附件。需要 `db:attachments`。 */
    attachments: {
      post: (id: string, data: Uint8Array | ArrayBuffer | number[], type?: string) => Promise<PluginDbResult>
      get: (id: string) => Promise<Uint8Array | null>
      getType: (id: string) => Promise<string | null>
      remove: (id: string) => Promise<boolean>
    }
    /** 当前插件的存储占用与上限（字节）。**不需要权限**。 */
    usage: () => Promise<{ usedBytes: number; limitBytes: number }>
  }
  /** 字符串存储（localStorage 语义，按插件隔离）。 */
  dbStorage: {
    getItem: (key: string) => string | null
    setItem: (key: string, value: string) => void
    removeItem: (key: string) => void
  }
  /** 全屏取色；取消返回 null。 */
  screenColorPick: () => Promise<{ hex: string } | null>
  /** 读取主屏幕信息。 */
  getPrimaryDisplay: () => Promise<PluginDisplayInfo>
  /** 读取全部屏幕信息。 */
  getAllDisplays: () => Promise<PluginDisplayInfo[]>
  /** 读取当前鼠标的屏幕坐标。 */
  getCursorScreenPoint: () => Promise<PluginScreenPoint>
  /** 读取距离指定点最近的屏幕信息。 */
  getDisplayNearestPoint: (point: PluginScreenPoint) => Promise<PluginDisplayInfo>
  /** 读取与指定矩形相交最多的屏幕信息。 */
  getDisplayMatching: (rect: PluginScreenRect) => Promise<PluginDisplayInfo>
  /** 将屏幕像素坐标转换为 DIP 坐标。 */
  screenToDipPoint: (point: PluginScreenPoint) => Promise<PluginScreenPoint>
  /** 将 DIP 坐标转换为屏幕像素坐标。 */
  dipToScreenPoint: (point: PluginScreenPoint) => Promise<PluginScreenPoint>
  /** 将屏幕像素矩形转换为 DIP 矩形。 */
  screenToDipRect: (rect: PluginScreenRect) => Promise<PluginScreenRect>
  /** 将 DIP 矩形转换为屏幕像素矩形。 */
  dipToScreenRect: (rect: PluginScreenRect) => Promise<PluginScreenRect>
  /** 用系统默认方式打开外部链接。 */
  shellOpenExternal: (url: string) => Promise<boolean>
  /**
   * 把一批本地文件放进系统剪贴板。需要 `clipboard:write-files`。
   *
   * 是「复制」不是「移动」：用户在资源管理器里 Ctrl+V 会粘出这些文件的副本。
   *
   * 与 `copyText` 不是同一项权限，也不共用入口：那个进的是文本，用户同意的是这个；把文件放进
   * 剪贴板是另一件事，粘出去会真的产生副本。没权限、老宿主不支持、或过滤后一条路径都不剩时
   * 一律回 `false`，插件据此走「换个方式交给用户」的降级分支。
   */
  copyFile: (paths: string[]) => Promise<boolean>
  /**
   * 用系统默认程序打开一个本地路径（文件或目录）。需要 `system:shell`。
   *
   * 与 `shellOpenExternal` 的分工：那个只认 http(s) 链接、固定走浏览器，这个交给系统 shell
   * 按文件关联决定用什么打开——打开 .pdf 就是 PDF 阅读器，打开目录就是文件管理器。
   *
   * 只受理**绝对路径**：相对路径的含义随进程 cwd 而变，与其让主进程去猜，不如在渲染层直接
   * 回 `false`、根本不发 IPC。这条会真的拉起系统里的程序，所以宁可少放行也不要放过。
   */
  shellOpenPath: (path: string) => Promise<boolean>
  /**
   * 把一个文件或目录移进系统回收站。需要 `system:shell`。
   *
   * **有破坏性**：这是用户可见的删除动作（进回收站，不是永久删除）。宿主不做二次确认，
   * 确认的责任在插件——别在用户没点确认的情况下自己调。
   *
   * 只受理**绝对路径**，相对路径直接回 `false`；路径已被别的程序移走时也回 `false`。
   */
  shellTrashItem: (path: string) => Promise<boolean>
  /**
   * 取一个文件或目录的系统图标，返回 PNG Data URL；取不到时返回空串。需要 `system:shell`。
   *
   * 归 `system:shell` 而不是只读能力：它按路径向系统要图标，等于读任意路径的元信息。
   *
   * 只受理**绝对路径**。`size` 是期望边长（像素），省略或给非法值时由宿主用默认值；列表里
   * 别动辄要 256，小图取回来更快。失败（老宿主不支持、取不到、路径非法）都回空串，
   * 插件据此退回自己的占位图标。
   */
  getFileIcon: (path: string, size?: number) => Promise<string>
  /**
   * 读取本机的设备标识。**不需要权限**（不含用户数据，只是个不透明的设备指纹）。
   *
   * 这是**设备级**标识：同一台机器上所有插件、所有账号拿到的都是同一个值，只适合区分
   * 「这台电脑」（例如记住本机配置）。它不是账号标识，也不是每个插件一个，别拿它当用户 ID 用
   * ——换台机器就变了。老宿主没有这条接口时回空串。
   */
  getNativeId: () => Promise<string>
  /**
   * 读取当前插件的本地数据目录（绝对路径），可读可写、长期保留。**不需要权限**。
   *
   * 目录由宿主按插件 code 隔离，插件不需要（也不应该）自己拼路径——自己拼容易拼到别的插件
   * 甚至宿主的目录上去。卸载插件时这个目录会被一并清掉。老宿主没有这条接口时回空串。
   */
  getPluginLocalDataPath: () => Promise<string>
  /**
   * 读取当前插件的临时目录（绝对路径），适合放可随时丢弃的中间文件。**不需要权限**。
   *
   * 与 `getPluginLocalDataPath` 一样按插件 code 隔离；区别是这个目录的内容随时可能被系统或
   * 宿主清理，要长期保留的东西别放这儿。老宿主没有这条接口时回空串。
   */
  getPluginTempPath: () => Promise<string>
  /** 当前是否深色主题。 */
  isDarkColors: () => boolean
  /** 写宿主标题栏上的副标题（当前功能名）；传空串即清掉。独立窗口里是无害的空操作。 */
  setSubtitle: (text: string) => void
  /** 注册「双击标题栏分离时带走什么」；传 null 取消注册，此时落回本次进入动作的默认值。 */
  setDetachPayload: (provider: PluginDetachPayloadProvider | null) => void
  /** 读取当前插件的身份和运行类型。 */
  getPluginInfo: () => PluginInfo
  /** 读取安装时保存的插件配置副本。 */
  getPluginConfig: <T extends Record<string, unknown> = Record<string, unknown>>() => T
  /** 读取当前插件窗口类型。 */
  /**
   * 当前插件实例跑在哪种窗口里：主窗体 `'main'`、独立窗口 `'detach'`、置顶悬浮窗 `'float'`。
   *
   * 悬浮窗里跑的是同一份插件代码，靠它认出自己那一侧只渲染控制条。
   * 不需要权限：它只是读自己的窗口类型。
   */
  getWindowType: () => 'main' | 'detach' | 'float'
  /** 读取应用名称。 */
  getAppName: () => Promise<string>
  /** 读取应用版本。 */
  getAppVersion: () => Promise<string>
  /**
   * 读取宿主 API 级别（apiLevel）。
   *
   * **不需要权限**：它只是宿主自报家门，不读也不改用户数据。
   *
   * 与 `getAppVersion()` 的分工：版本号是给人看的（「你的客户端是 0.0.28」），
   * apiLevel 是给代码判断的（「你的宿主会不会屏幕采集」）。判断能力请用 apiLevel 或
   * `hasCapability()`，**不要去解析版本号**——版本号里既有修 bug 也有加能力，
   * 拿它当能力判据迟早会误判。
   *
   * 老宿主（apiLevel 这个概念之前发的版本）没有这个方法，插件会拿到 `undefined`，
   * 所以探测要写成 `typeof api.getApiLevel === 'function' ? api.getApiLevel() : 1`，
   * 或者干脆用 `hasCapability()` 的兜底写法（见 spec §5.2）。
   */
  getApiLevel: () => number
  /**
   * 宿主是否具备某个能力（能力名见 spec §5.1，与 permissions 同名）。
   *
   * **不需要权限**：它只回答「宿主会不会」，不代表插件被授权使用。
   * 真实调用仍然要过权限门，两者是两件事。
   *
   * 与 `getApiLevel()` 一样，老宿主没有这个方法，务必用 spec §5.2 的
   * `supports()` 兜底写法调用，别直接 `api.hasCapability(...)`——老宿主上那是 TypeError。
   */
  hasCapability: (name: string) => boolean
  /** 列出宿主全部能力名（按首次出现的 apiLevel 排序）。同样受老宿主缺方法的影响。 */
  getCapabilities: () => string[]
  /** 读取运行平台。 */
  getPlatform: () => string
  /**
   * 读取系统标准目录（视频 / 下载 / 桌面 / 文档 / 图片 / 主目录）。
   *
   * 用途：插件需要在「系统约定的位置」读写文件时（例如录屏结束后自动保存到
   * 系统视频目录）。插件跑在渲染进程里，拿不到 Electron 的 app.getPath，
   * 也算不出用户主目录，所以这些路径只能由宿主提供。
   *
   * 个别目录在部分系统上可能为空串（Linux 未配 XDG_VIDEOS_DIR、无桌面环境等），
   * 调用方应当有降级方案。**不需要任何权限**：这些是系统公开目录，不含用户数据；
   * 真正要写文件仍然要过 file:write 权限门与 file.grant 授权护栏。
   */
  getStandardPaths: () => Promise<{
    videos: string
    downloads: string
    desktop: string
    documents: string
    pictures: string
    home: string
  }>
  /** 是否在本地调试插件环境中运行。 */
  isDev: () => boolean
  /** 当前系统是否为 macOS。 */
  isMacOS: () => boolean
  /** 当前系统是否为 Windows。 */
  isWindows: () => boolean
  /** 当前系统是否为 Linux。 */
  isLinux: () => boolean
}

/** 宿主侧持有的插件 API 上下文（含触发入口）。 */
export type PluginApiContext = {
  api: ToolZenPluginApi
  /** 宿主触发进入回调。 */
  emitEnter: (action: PluginApiEnterAction) => void
  /** 宿主触发退出回调并清空监听。 */
  emitOut: () => void
  /** 宿主触发插件分离回调。 */
  emitDetach: () => void
  /** 宿主触发主题变化回调。 */
  emitTheme: (theme: 'light' | 'dark') => void
  /**
   * 宿主告知「插件代码已就绪」，触发所有 onPluginReady 回调（幂等：只触发一次）。
   *
   * 宿主在插件代码加载完成后调它；`options.pluginReady` 为真时，上下文创建后也会自动走一次，
   * 所以正常路径下宿主不必显式调。显式入口留给「信号在上下文创建之后才到」的时序。
   */
  emitReady: () => void
  /** 取插件注册的分离载荷；没注册或取的时候抛异常都返回 null（宿主随即落回默认值）。 */
  getDetachPayload: () => PluginDetachWindowOptions | null
}

/**
 * 收窄插件交出的分离载荷。
 *
 * 只放行 detachWindow 本来就允许的那几个字段：插件不能借这条路换掉自己的身份（pluginCode）
 * 或指定任意页面地址，口径与 detachWindow 的入参一致。
 */
function sanitizeDetachPayload(value: unknown): PluginDetachWindowOptions | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  // 插件给出的原始载荷。
  const payload: PluginDetachWindowOptions = {}
  // 收窄后的载荷。
  if (typeof source.title === 'string') payload.title = source.title
  if (typeof source.featureCode === 'string') payload.featureCode = source.featureCode
  if (source.initialText != null) payload.initialText = String(source.initialText)
  if (typeof source.width === 'number' && Number.isFinite(source.width)) payload.width = source.width
  if (typeof source.height === 'number' && Number.isFinite(source.height)) payload.height = source.height
  return Object.keys(payload).length > 0 ? payload : null
}

/**
 * 收窄一条搜索入口（入参与出参共用）。
 *
 * 只做「形状完全不对就挡掉」这一层：`name` 必须是非空字符串，`code` 给了就得是字符串，
 * `cmds` 给了就得是数组。**不在这里做重校验**——主进程侧才是权威（它要落盘、要与商店里的
 * 声明对账），渲染层做重了只会和主进程两套口径打架。收不住的字段原样透传，让主进程去判。
 *
 * 出入参共用一份是刻意的：setFeature 送上去的和 getFeatures 收回来的必须是同一个形状，
 * 两处各写一份迟早会漂。
 */
function sanitizeFeatureItem(value: unknown): PluginFeatureItem | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const name = String(source.name ?? '').trim()
  // 功能名（必填）。
  if (!name) return null
  // 收窄后的搜索入口；description 缺省补空串，与 ambient 类型里它是必填对齐。
  const item: PluginFeatureItem = { name, description: source.description == null ? '' : String(source.description) }
  if (typeof source.code === 'string') item.code = source.code
  if (Array.isArray(source.cmds)) item.cmds = source.cmds as PluginFeatureCmd[]
  // mainPush 只在显式 true 时带上：它是「参不参与推送」的开关，含糊值一律当不参与。
  if (source.mainPush === true) item.mainPush = true
  return item
}

/**
 * 收窄一条监听端口记录。
 *
 * 端口与协议是**定位用的真值**，缺了就整条丢掉而不是补默认值——补一个 `port: 0` 的条目，
 * 插件会把它显示出来，用户看到一个不存在的端口比少看到一条更糟。进程信息恰好相反，
 * 主进程本来就只做「尽力而为」，读不到时按契约补 `pid: 0` 与空串，条目照样保留。
 */
function sanitizePortEntry(value: unknown): PortEntry | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const port = Number(source.port)
  // 端口号必须是 1–65535 的整数。
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  // 协议只认契约里的两个取值；其他字符串（比如 'tcp6'）不透给插件。
  const protocol = source.protocol === 'udp' ? 'udp' : source.protocol === 'tcp' ? 'tcp' : null
  if (!protocol) return null
  // PID 按数字收；非法值兜底 0（契约里 0 就是「读不到属主」）。
  const rawPid = Number(source.pid)
  return {
    address: String(source.address ?? ''),
    port,
    protocol,
    pid: Number.isInteger(rawPid) && rawPid >= 0 ? rawPid : 0,
    processName: String(source.processName ?? ''),
    processPath: String(source.processPath ?? '')
  }
}

/**
 * 收窄结束进程的结果。
 *
 * 主进程能回的东西比契约多（可能带上未被声明的字段），所以逐字段重建而不是原样透传：
 * 插件拿到的形状必须与类型声明完全一致，否则它会开始依赖一个没写进契约的字段。
 */
function sanitizePortKillResult(value: unknown, fallbackMessage: string): PortKillResult {
  if (!value || typeof value !== 'object') return { ok: false, code: 'failed', message: fallbackMessage }
  const source = value as Record<string, unknown>
  const rawCode = typeof source.code === 'string' ? source.code : ''
  // 只放行契约里的五个原因码；意外的字符串按「没给原因」处理。
  const code = (PORT_KILL_RESULT_CODES as readonly string[]).includes(rawCode) ? (rawCode as PortKillResult['code']) : undefined
  const pid = Number(source.pid)
  // 实际结束的 PID；主进程没回或回了非法值就不带。
  const result: PortKillResult = { ok: source.ok === true }
  if (code) result.code = code
  const message = source.message == null ? '' : String(source.message)
  // 成功的调用没有 message 是正常的；失败时必须给一句可读原因，空串也当没给。
  if (message) result.message = message
  else if (source.ok !== true) result.message = fallbackMessage
  if (Number.isInteger(pid) && pid > 0) result.pid = pid
  return result
}

/**
 * 收窄输入模拟的结果。
 *
 * 与 `sanitizePortKillResult` 同一个理由：主进程能回的东西比契约多，逐字段重建而不是原样透传，
 * 插件拿到的形状必须与类型声明完全一致。
 *
 * 失败时**必须**给一句可读原因：插件多半会把 `message` 直接显示给用户，
 * 一句空话（「操作失败」）比「交还焦点失败」难排查得多。
 */
function sanitizeInputResult(value: unknown, fallbackMessage: string): PluginInputSimulateResult {
  if (!value || typeof value !== 'object') return { ok: false, code: 'failed', message: fallbackMessage }
  const source = value as Record<string, unknown>
  const rawCode = typeof source.code === 'string' ? source.code : ''
  // 只放行契约里的五个原因码；意外的字符串按「没给原因」处理。
  const code = (INPUT_RESULT_CODES as readonly string[]).includes(rawCode) ? (rawCode as PluginInputSimulateResult['code']) : undefined
  const ok = source.ok === true
  const result: PluginInputSimulateResult = { ok }
  if (code) result.code = code
  const message = source.message == null ? '' : String(source.message)
  if (message) result.message = message
  else if (!ok) result.message = fallbackMessage
  return result
}

/** 没权限 / 老宿主不支持时统一的失败结果。 */
function inputPermissionFailure(permission: string): PluginInputSimulateResult {
  return { ok: false, code: 'unsupported', message: `需要声明 ${permission} 权限，或当前宿主版本不支持输入模拟` }
}

/**
 * 一次输入模拟调用的通用包装：权限门 → 调桥 → 收窄。
 *
 * 权限门放在**最前面**：没权限时既不产生动作、也不走一趟 IPC。这一步不能省——
 * 主进程那道门是兜底，插件作者该看到的错误要尽早在渲染层出现。
 */
async function runInputCall(
  permission: string,
  allowed: boolean,
  bridge: (() => Promise<unknown>) | undefined,
  fallbackMessage: string
): Promise<PluginInputSimulateResult> {
  // 权限判定由调用点算好传进来：`hasPermission` 是 createPluginApi 内部的闭包
  // （它要读这个插件实例的 manifest），模块级函数够不着。
  if (!allowed) return inputPermissionFailure(permission)
  if (!bridge) return inputPermissionFailure(permission)
  try {
    return sanitizeInputResult(await bridge(), fallbackMessage)
  } catch (error) {
    // 桥接层已经收过一次错，这里兜住真正意外的抛错（比如通道不存在）。
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/** 把路径数组复制成普通数组：插件常把 Vue 的响应式数组直接递进来，而 Proxy 过不了 IPC。 */
function toPlainPathList(paths: unknown): string[] {
  if (!Array.isArray(paths)) return []
  return Array.from(paths).map((item) => String(item ?? '')).filter((item) => item !== '')
}

/**
 * 把各种「字节」入参归一成普通数字数组。
 *
 * 三种来源都要认：`Uint8Array` / 其它 TypedArray（`ArrayBuffer.isView`）、`ArrayBuffer`、
 * 普通数组。**视图要按 byteOffset / byteLength 取**——`subarray` 出来的视图，它的 buffer
 * 可能比视图本身大，整块复制会把不属于它的字节一起带过去。
 *
 * 统一转 `number[]` 而不是直传 `Uint8Array`：Electron 虽然支持，但主进程那边要同时认
 * Buffer / 普通数组 / 各种视图，统一之后少一处平台差异；而且 Vue 的响应式数组是 Proxy，
 * 原样过 IPC 会报 "An object could not be cloned."。
 */
function toByteArray(data: unknown): number[] | null {
  if (data instanceof ArrayBuffer) return Array.from(new Uint8Array(data))
  if (ArrayBuffer.isView(data)) return Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  if (Array.isArray(data) && data.every((item) => typeof item === 'number')) {
    // Vue 的响应式数组是 Proxy：Array.from 复制一份普通数组再交出去。
    return Array.from(data as number[])
  }
  return null
}

/**
 * 收窄数据库写入结果。
 *
 * 与 `sanitizePortKillResult` / `sanitizeInputResult` 同一个理由：主进程能回的东西比契约多，
 * 逐字段重建而不是原样透传，插件拿到的形状必须与类型声明完全一致。
 */
function sanitizeDbResult(value: unknown, fallbackMessage: string): PluginDbResult {
  if (!value || typeof value !== 'object') return { ok: false, id: '', code: 'failed', message: fallbackMessage }
  const source = value as Record<string, unknown>
  const id = typeof source.id === 'string' ? source.id : ''
  const ok = source.ok === true
  const result: PluginDbResult = { ok, id }
  const rawCode = typeof source.code === 'string' ? source.code : ''
  // 只放行契约里的五个原因码；意外的字符串按「没给原因」处理。
  if ((DB_RESULT_CODES as readonly string[]).includes(rawCode)) result.code = rawCode as PluginDbResult['code']
  const rev = typeof source.rev === 'string' ? source.rev : ''
  if (rev) result.rev = rev
  const message = source.message == null ? '' : String(source.message)
  if (message) result.message = message
  else if (!ok) result.message = fallbackMessage
  return result
}

/**
 * 把图片入参归一成「字符串或普通数字数组」。
 *
 * 三种来源都要处理：
 * - 字符串（路径 / data URL）原样交出去；
 * - `Uint8Array` / `ArrayBuffer` / 其它 TypedArray：转成 `number[]`。视图的 buffer 可能比视图
 *   本身大（subarray），所以按 `byteOffset` / `byteLength` 取，不能整块复制；
 * - 普通数组：可能来自 Vue 的响应式数组（Proxy），`Array.from` 复制一份再交出去。
 *
 * 为什么不在渲染层直接传 `Uint8Array`：Electron 的结构化克隆确实支持它，但主进程那边要同时
 * 认 Buffer、普通数组、以及各种视图——统一成 `number[]` 少一处「这个平台怎么表现」的猜测。
 */
function normalizeImageSource(source: unknown): string | number[] {
  if (typeof source === 'string') return source
  if (source instanceof ArrayBuffer) return Array.from(new Uint8Array(source))
  if (ArrayBuffer.isView(source)) {
    return Array.from(new Uint8Array(source.buffer, source.byteOffset, source.byteLength))
  }
  if (Array.isArray(source)) return Array.from(source as number[])
  return []
}

/**
 * 插件隔离存储 key。
 */
function scopedStorageKey(pluginCode: string, key: string): string {
  return PLUGIN_DB_PREFIX + pluginCode + ':' + String(key || '')
}

/** 读取插件隔离存储。 */
function readScopedStorage(pluginCode: string, key: string): string | null {
  const currentKey = scopedStorageKey(pluginCode, key)
  // ToolZen 当前存储键。
  return localStorage.getItem(currentKey)
}

/** 删除插件隔离存储键。 */
function removeScopedStorage(pluginCode: string, key: string): void {
  localStorage.removeItem(scopedStorageKey(pluginCode, key))
}

/**
 * 构造「对话已中止」错误。
 *
 * 名字取 `AbortError` 是刻意的：uTools 的 AiPromise 被 abort 后也以同名错误 reject，
 * 插件里「catch 住 AbortError 就当用户主动停了」这段存量代码才能原样迁移过来。
 */
function createPluginAiAbortError(): Error {
  const error = new Error('对话已中止')
  error.name = 'AbortError'
  return error
}

/**
 * 收窄一条插件交来的对话消息。
 *
 * 只放行契约里的四个 role，content 一律转字符串——插件很可能把富文本、数字甚至对象塞进 content，
 * 而这些最终要原样发到上游，形状不对的整条丢掉比发出去让上游报错更可控。
 * toolCalls / toolCallId 只在形状对时才带上：它们是工具循环回喂给模型的消息，错一条模型就认不回。
 */
function sanitizeAiMessage(value: unknown): PluginAiMessage | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const role = String(source.role || '')
  // role 必须在四个合法值里，其余（拼错、数字、缺省）整条丢。
  if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') return null
  const message: PluginAiMessage = { role, content: source.content == null ? '' : String(source.content) }
  if (Array.isArray(source.toolCalls)) {
    // 逐条收窄工具调用；缺 id 或 name 的整条丢，arguments 统一成字符串（上游认字符串）。
    const calls = source.toolCalls
      .map((item) => {
        if (!item || typeof item !== 'object') return null
        const call = item as Record<string, unknown>
        const id = String(call.id || '')
        const name = String(call.name || '')
        if (!id || !name) return null
        return { id, name, arguments: call.arguments == null ? '{}' : String(call.arguments) }
      })
      .filter((call): call is { id: string; name: string; arguments: string } => call !== null)
    if (calls.length) message.toolCalls = calls
  }
  if (source.toolCallId != null) message.toolCallId = String(source.toolCallId)
  return message
}

/**
 * 把插件点名的工具转成主进程要的 OpenAI 兼容格式。
 *
 * `options.tools` 给的是**工具名数组**，真正的定义在注册表里，所以先用 `listPluginTools` 取回本插件
 * 的全部定义再按名字筛——插件只该调到自己的工具，注册表也本就按 pluginCode 隔离。
 * 没有 parameters 的补一个空 object schema：上游的 normalizeTools 认这个形状，缺了它有些网关会报错。
 */
function buildAiToolDefinitions(pluginCode: string, names: string[]): { type: 'function'; function: { name: string; description: string; parameters: unknown } }[] {
  const available = listPluginTools(pluginCode)
  // 本插件已注册的全部定义，按名字建索引后按插件点名的顺序取。
  const byName = new Map(available.map((item) => [item.name, item]))
  const result: { type: 'function'; function: { name: string; description: string; parameters: unknown } }[] = []
  for (const name of names) {
    const definition = byName.get(name)
    // 点名的工具没注册过：跳过，别把空定义发给模型（模型调不动它，白占上下文）。
    if (!definition) continue
    result.push({
      type: 'function',
      function: {
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters ?? { type: 'object', properties: {} }
      }
    })
  }
  return result
}

/** 模型要求调用的一次工具：名字 + 原样的 JSON 参数串。 */
type PluginAiToolCall = { id: string; name: string; arguments: string }

/** OpenAI 兼容响应里的工具调用分片；流式时 arguments 逐段拼，非流式时一次给全。 */
type PluginAiToolCallDelta = { index?: number; id?: string; function?: { name?: string; arguments?: string } }

/** OpenAI 兼容响应的一条 choice；流式取 delta，非流式取 message，两者字段同名同义。 */
type PluginAiChoice = {
  delta?: { content?: string; reasoning_content?: string; reasoning?: string; tool_calls?: PluginAiToolCallDelta[] }
  message?: { content?: string; reasoning_content?: string; reasoning?: string; tool_calls?: PluginAiToolCallDelta[] }
}

/**
 * 解析插件 AI 那一侧推回来的响应文本。
 *
 * 为什么解析在渲染层、而不是主进程：宿主那侧（同内置对话）只把上游响应体**原样转发**，
 * 既不知道上游是 SSE 还是一整包 JSON，也不做协议解析——把「转发」和「解析」分开，
 * 后台把上游从 OpenAI 换成 Anthropic 时这层才不用跟着改。所以这里按 OpenAI 兼容格式收。
 *
 * 一个解析器只管**一轮**：它带自己的行缓冲与工具累加表，上一轮的半截数据绝不能漏进下一轮
 * （这正是「订阅实例级、解析每轮新建」的原因）。`push` 收增量，`flush` 在一轮结束时把
 * 残留缓冲冲出来（非流式的一整包 JSON 就在这里被解析）。
 */
function createPluginAiSseParser(handlers: {
  onDelta: (text: string) => void
  onReasoning: (text: string) => void
  onToolCalls: (calls: PluginAiToolCall[]) => void
  onModel: (model: string) => void
}): { push: (text: string) => void; flush: () => void } {
  const toolCalls = new Map<number, PluginAiToolCall>()
  // 本轮累加到的工具调用，按出现序号索引。
  let nextIndex = 0
  // 没有显式 index 时（非流式）自增用的序号。
  let buffer = ''
  // 还没凑齐一帧的残留文本。
  let sawEvent = false
  // 是否见过 SSE 帧；用来判断 flush 时剩下的是尾帧还是「一整包 JSON」。
  let finished = false
  // 是否已经收到 [DONE]。

  /** 按序号取（没有就建）一条工具调用。 */
  function entry(key: number): PluginAiToolCall {
    let item = toolCalls.get(key)
    if (!item) {
      item = { id: '', name: '', arguments: '' }
      toolCalls.set(key, item)
    }
    return item
  }

  /** 解析一条 choice（流式的 delta 与非流式的 message 同构，一套逻辑吃下）。 */
  function consumeChoice(choice: PluginAiChoice | undefined): void {
    const piece = choice?.delta ?? choice?.message
    if (!piece) return
    if (typeof piece.content === 'string' && piece.content) handlers.onDelta(piece.content)
    // reasoning_content / reasoning：DeepSeek、商汤等网关的思考字段，两种命名都兼容。
    const reasoning = piece.reasoning_content ?? piece.reasoning
    if (typeof reasoning === 'string' && reasoning) handlers.onReasoning(reasoning)
    if (Array.isArray(piece.tool_calls)) {
      for (const call of piece.tool_calls) {
        if (!call) continue
        const item = entry(typeof call.index === 'number' ? call.index : nextIndex++)
        if (typeof call.id === 'string' && call.id) item.id = call.id
        const fn = call.function
        if (fn) {
          if (typeof fn.name === 'string' && fn.name) item.name = fn.name
          // arguments 是分片：流式逐段拼，非流式一次拼完。
          if (typeof fn.arguments === 'string') item.arguments += fn.arguments
        }
      }
    }
  }

  /** 解析一条 data 载荷；坏 JSON 直接跳过，不让一帧畸形数据打断整条流。 */
  function consumePayload(payload: string): void {
    const trimmed = payload.trim()
    if (!trimmed) return
    if (trimmed === '[DONE]') {
      finished = true
      return
    }
    let json: { model?: string; choices?: PluginAiChoice[] }
    try {
      json = JSON.parse(trimmed) as { model?: string; choices?: PluginAiChoice[] }
    } catch {
      return
    }
    // 上游每包都会带 model：用它回填实际模型（插件没指定时就是平台默认模型的那个 id）。
    if (typeof json.model === 'string' && json.model) handlers.onModel(json.model)
    const choices = json.choices
    if (Array.isArray(choices)) consumeChoice(choices[0])
  }

  /** 解析一帧 SSE（可能含多行 data）。 */
  function consumeFrame(block: string): void {
    const parts: string[] = []
    for (const rawLine of block.split('\n')) {
      const matched = rawLine.match(/^data\s*:\s?(.*)$/)
      if (matched) parts.push(matched[1])
    }
    if (!parts.length) return
    sawEvent = true
    consumePayload(parts.join('\n'))
  }

  /** 把缓冲里已经凑齐的帧都吃掉。 */
  function drainFrames(): void {
    let index = buffer.indexOf('\n\n')
    while (index !== -1) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      consumeFrame(block)
      index = buffer.indexOf('\n\n')
    }
  }

  /** 交付本轮累计的工具调用（按序号排序，丢掉没名字的）。 */
  function emitToolCalls(): void {
    if (!toolCalls.size) return
    const list = [...toolCalls.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([, item]) => item)
      .filter((item) => item.name)
    toolCalls.clear()
    if (list.length) handlers.onToolCalls(list)
  }

  return {
    push(text) {
      if (finished) return
      // 统一换行：CRLF 会把帧边界 \n\n 拆散。
      buffer += String(text || '').replace(/\r/g, '')
      drainFrames()
    },
    flush() {
      const rest = buffer.trim()
      buffer = ''
      if (!finished && rest) {
        if (sawEvent || rest.startsWith('data:')) {
          // 尾帧：有些实现最后一条事件没有空行收尾。
          consumeFrame(rest)
        } else {
          // 非流式的一整包 JSON。
          consumePayload(rest)
        }
      }
      emitToolCalls()
    }
  }
}

/**
 * 一次在飞的插件 AI 对话（一轮上游请求）。
 *
 * 把桥上的 chunk / done / error 三个事件收敛成一次 Promise 结算：chunk 转交 onChunk（解析增量），
 * done / error 调 resolve / reject。`aborted` 先置位再中止，是为了让随后到达的
 * `done{aborted:true}` 与我们自己发起的 abort 走同一个结算分支——两边都调 settle，靠 settled 去重，
 * 谁先到都行，绝不会结算两次。
 */
type PendingPluginAiRequest = {
  requestId: string
  settled: boolean
  aborted: boolean
  onChunk: (chunk: string) => void
  resolve: () => void
  reject: (error: Error) => void
}

/**
 * 创建一个插件实例的宿主 API 上下文。
 */
export function createPluginApiContext(options: {
  pluginCode: string
  pluginName?: string
  pluginVersion?: string
  pluginType?: 'builtin' | 'local' | 'remote'
  pluginConfig?: Record<string, string | number | boolean>
  permissions?: string[]
  getEnterAction: () => PluginApiEnterAction
  isDarkColors?: () => boolean
  getPlatform?: () => string
  isDev?: boolean
  closeCurrentPlugin?: () => void
  /**
   * 本插件实例所在的窗口形态。
   *
   * 主窗体与独立窗口靠 `closeCurrentPlugin` 推断，悬浮窗必须显式给 'float'——
   * 插件靠 `getWindowType()` 区分「我该渲染完整界面还是那条控制条」。
   */
  windowType?: 'main' | 'detach' | 'float'
  onSubtitleChange?: (text: string) => void
  onToast?: (message: string, durationMs?: number) => void
  /**
   * 本插件的会话重置持有发生变化时回调。
   *
   * 宿主据此取消 / 重排渲染层的隐藏重置计时——光记下持有是不够的，
   * 真正卸载插件页的是那个定时器。
   */
  onSessionHoldChange?: () => void
  /** 插件代码是否已加载完成（预挂载 / 正常进入都会置位）。 */
  pluginReady?: boolean
}): PluginApiContext {
  const { pluginCode } = options
  // 目标插件编码。
  let sessionHoldToken: symbol | null = null
  // 本插件实例的会话持有令牌；null 表示当前没持有。

  /**
   * 申请 / 释放本插件实例的会话持有。
   *
   * 每个插件实例一个令牌：重复 hold 不会叠加（同一个令牌 Set 去重），
   * emitOut 时按令牌释放，也不会误伤同时持有会话的别的插件。
   * 返回释放后的持有状态（true 表示当前仍持有）。
   */
  function setSessionHold(held: boolean): boolean {
    if (held) {
      if (!sessionHoldToken) {
        sessionHoldToken = Symbol('plugin-session-hold:' + pluginCode)
        acquireSessionHold(sessionHoldToken)
        options.onSessionHoldChange?.()
      }
      return true
    }
    if (sessionHoldToken) {
      releaseSessionHold(sessionHoldToken)
      sessionHoldToken = null
      options.onSessionHoldChange?.()
    }
    return false
  }
  const enterCallbacks = new Set<(action: PluginApiEnterAction) => void>()
  // 进入回调集合。
  const outCallbacks = new Set<() => void>()
  // 退出回调集合。
  const detachCallbacks = new Set<() => void>()
  // 分离回调集合。
  const themeCallbacks = new Set<(theme: 'light' | 'dark') => void>()
  // 主题回调集合。
  const showCallbacks = new Set<() => void>()
  // 主窗口显示回调集合。
  const hideCallbacks = new Set<() => void>()
  // 主窗口隐藏回调集合。
  const readyCallbacks = new Set<() => void>()
  // 插件就绪回调集合。
  let pluginReadyEmitted = false
  // 「已就绪」是否已经广播过；置位后注册的 onPluginReady 会立刻触发一次（幂等）。
  let unregisterMainPush: (() => void) | null = null
  // 本插件实例在主搜索框推送注册表里的注销函数；null 表示当前没注册。
  const bridgeCleanupCallbacks = new Set<() => void>()
  // 底层 bridge 事件清理函数集合。
  const shortcutHandlers = new Map<string, () => void>()
  // 插件注册的全局快捷键回调：组合键 → 回调。
  let removeShortcutTriggerListener: (() => void) | null = null
  // 宿主触发全局快捷键的事件清理函数。
  let removeShortcutReleasedListener: (() => void) | null = null
  // 宿主收回全局快捷键的事件清理函数。
  let currentTheme: 'light' | 'dark' = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  // 插件当前主题。
  let detachPayloadProvider: PluginDetachPayloadProvider | null = null
  // 插件注册的分离载荷提供者。
  const activeLanScans = new Map<string, symbol>()
  // 这个插件实例正在跑的网段扫描：requestId → 这一次调用的令牌。
  //
  // 用 Map 而不是 Set，是因为**同一个 requestId 可以先后跑两次**：插件取消一轮之后立刻用
  // 同一个 id 重开是常见写法。用 Set 时，第一次调用的 finally 会在第二次已经登记之后执行，
  // 把第二次的登记一起删掉——插件退出时那一轮就漏掉不取消了。令牌让每次收尾只摘自己那一次。

  /** 判断插件是否声明了指定权限。 */
  function hasPermission(permission: string): boolean {
    return options.permissions?.includes(permission) ?? false
  }

  const pendingAiRequests = new Map<string, PendingPluginAiRequest>()
  // 这个插件实例在飞的插件 AI 请求：requestId → 结算器。
  //
  // 按 requestId 分发是这套订阅的关键：桥把**全部**插件的 AI 事件都广播到这个窗口，本模块只认
  // 自己名下那几个 requestId（下面 emitPluginAiChunk/Done/Error 里判）。一个插件实例同时可能跑
  // 好几条对话（用户并发发起），各轮的 requestId 也不同，所以必须是 Map 而不是单槽。
  //
  // 为什么订阅挂在上下文创建时、而不是每次 ai() 调用时现挂：见 subscribePluginAiBridge 的说明。

  /**
   * 结算一条在飞的 AI 请求；返回是否真的结算了（已经结算过就回 false）。
   *
   * 抽出来是因为 done / error / abort 三条路都要「置 settled → 摘表 → 调 resolve 或 reject」，
   * 谁先到谁结算，其余一律空转。**先摘表再回调**：回调里可能又发起了下一轮请求，那一刻这条
   * 旧的登记不该还挂在表上。
   */
  function settlePendingAi(request: PendingPluginAiRequest, finish: (pending: PendingPluginAiRequest) => void): boolean {
    if (request.settled) return false
    request.settled = true
    if (pendingAiRequests.get(request.requestId) === request) pendingAiRequests.delete(request.requestId)
    finish(request)
    return true
  }

  /**
   * 桥推来一块增量：认领后交给对应的 onChunk。
   *
   * 只按 requestId 过滤，**不看 settled**：极端情况下最后一块可能紧跟在 done 之后到，而 onChunk
   * 是纯累加（不结算），多收一块不会出错；反倒是在这里加 settled 判断会让「done 早于末块」时
   * 丢掉内容。回调异常就地吞掉——插件解析增量时的 bug 不该把宿主这条广播打断。
   */
  function emitPluginAiChunk(payload: { requestId: string; chunk: string }): void {
    const pending = pendingAiRequests.get(String(payload?.requestId || ''))
    if (!pending) return
    try {
      pending.onChunk(String(payload?.chunk || ''))
    } catch (error) {
      console.error('[plugin:' + pluginCode + '] ai 流式回调异常', error)
    }
  }

  /** 桥推来结束：正常结束就交付本轮结果；被中止则以 AbortError 收尾（与 uTools 一致）。 */
  function emitPluginAiDone(payload: { requestId: string; aborted: boolean }): void {
    const pending = pendingAiRequests.get(String(payload?.requestId || ''))
    if (!pending) return
    // 我们自己发起的中止（pending.aborted）与桥报的中止（payload.aborted）是同一件事，任一成立即算中止。
    const aborted = pending.aborted || payload?.aborted === true
    settlePendingAi(pending, (item) => {
      if (aborted) item.reject(createPluginAiAbortError())
      else item.resolve()
    })
  }

  /** 桥推来失败：以说明性错误结算。 */
  function emitPluginAiError(payload: { requestId: string; message: string }): void {
    const pending = pendingAiRequests.get(String(payload?.requestId || ''))
    if (!pending) return
    settlePendingAi(pending, (item) => item.reject(new Error(String(payload?.message || '平台 AI 调用失败'))))
  }

  let unsubscribePluginAiBridge: (() => void) | null = null
  // 本实例那组插件 AI 订阅的退订函数；只在第一次真正用到时挂，emitOut 时退订。

  /**
   * 挂上本插件实例的插件 AI 事件订阅（一组三条，幂等）。
   *
   * **必须在任何一轮请求发出之前就挂好，而且整条工具循环共用这一组**——这是本批最容易写错的地方：
   * 若每一轮现挂现退，会出现「第一块增量比订阅先到」的竞态（桥起流后立刻推第一块，而渲染层此时
   * 还在 await startPluginAiChat 的返回值）。改成实例级持久订阅、按 requestId 分发就没有这个窗口。
   *
   * 订阅跟着插件实例走：登记进 bridgeCleanupCallbacks，emitOut 时随其它清理一起退订。
   */
  function subscribePluginAiBridge(): void {
    if (unsubscribePluginAiBridge) return
    const bridge = window.toolzen
    if (!bridge?.onPluginAiChunk || !bridge.onPluginAiDone || !bridge.onPluginAiError) return
    const removeChunk = bridge.onPluginAiChunk(emitPluginAiChunk)
    const removeDone = bridge.onPluginAiDone(emitPluginAiDone)
    const removeError = bridge.onPluginAiError(emitPluginAiError)
    unsubscribePluginAiBridge = () => {
      removeChunk()
      removeDone()
      removeError()
    }
    bridgeCleanupCallbacks.add(unsubscribePluginAiBridge)
  }

  /**
   * 跑一轮上游请求并等它结束。
   *
   * 顺序刻意是「先登记、后起流」：登记之后桥推来的任何一块都找得到归属，而 startPluginAiChat
   * 要到 invoke 回来才有 requestId——若反过来，起流与登记之间到达的增量会因为查不到表项被丢掉。
   * startPluginAiChat 失败（未登录、老宿主）时把登记摘掉并原样抛出。
   */
  async function runPluginAiRound(payload: {
    messages: PluginAiMessage[]
    model?: string
    tools?: { type: 'function'; function: { name: string; description: string; parameters: unknown } }[]
    stream: boolean
    reasoningEffort?: PluginAiReasoningEffort
    onChunk: (chunk: string) => void
    /** 起流并登记之后回调一次，把这一轮的结算器交给调用方（abort() 要按它去中止上游）。 */
    onStart: (pending: PendingPluginAiRequest) => void
  }): Promise<void> {
    const bridge = window.toolzen
    // 这里再判一次是因为 subscribePluginAiBridge 可能因老宿主缺接口而没挂上——那样就不该起流。
    if (!bridge?.startPluginAiChat) throw new Error('当前宿主版本不支持插件 AI 能力')
    const pending: PendingPluginAiRequest = {
      requestId: '',
      settled: false,
      aborted: false,
      onChunk: payload.onChunk,
      resolve: () => {},
      reject: () => {}
    }
    const promise = new Promise<void>((resolve, reject) => {
      pending.resolve = resolve
      pending.reject = reject
    })
    const requestId = String(await bridge.startPluginAiChat({
      pluginCode,
      messages: payload.messages,
      // 空模型不带上：主进程据此落回平台默认模型，带空串反而会让它去查一个不存在的 id。
      model: payload.model,
      tools: payload.tools,
      stream: payload.stream,
      reasoningEffort: payload.reasoningEffort
    }))
    // 宿主没回 id 就没法认领任何事件，直接失败，别让这个 Promise 永远悬着。
    if (!requestId) throw new Error('宿主没有返回请求 id')
    pending.requestId = requestId
    pendingAiRequests.set(requestId, pending)
    // 登记完成，把结算器交出去——此刻起 abort() 才找得到要中止的这一轮。
    payload.onStart(pending)
    try {
      return await promise
    } finally {
      // 兜底摘除：正常路径上 settlePendingAi 已经摘过，这里再摘一次对空表是无害的。
      if (pendingAiRequests.get(requestId) === pending) pendingAiRequests.delete(requestId)
    }
  }

  const api: ToolZenPluginApi = {
    pluginCode,
    copyText: async (text) => {
      const value = String(text ?? '')
      // 待复制文本。
      if (!value || !hasPermission('clipboard:write')) return false
      if (window.toolzen?.copyClipboard) return window.toolzen.copyClipboard(value)
      await navigator.clipboard.writeText(value)
      return true
    },
    readClipboardText: async () => {
      if (!hasPermission('clipboard:read')) return ''
      if (!window.toolzen?.readClipboardText) return navigator.clipboard?.readText?.() || ''
      return String(await window.toolzen.readClipboardText() || '')
    },
    readClipboardImage: async () => {
      if (!hasPermission('clipboard:read')) return ''
      if (!window.toolzen?.readClipboardImage) return ''
      return String(await window.toolzen.readClipboardImage() || '')
    },
    clearClipboard: async () => {
      if (!hasPermission('clipboard:write') || !window.toolzen?.clearClipboard) return false
      return Boolean(await window.toolzen.clearClipboard())
    },
    copyClipboardImage: async (dataUrl) => {
      const value = String(dataUrl || '').trim()
      // 待复制的图片 Data URL。
      if (!hasPermission('clipboard:write') || !/^data:image\/[\w.+-]+;base64,/i.test(value) || !window.toolzen?.copyClipboardImage) return false
      return Boolean(await window.toolzen.copyClipboardImage(value))
    },
    showNotification: async (body, title) => {
      return window.toolzen.showNotification({ title: title || options.pluginName || pluginCode, body: String(body ?? '') })
    },
    toast: (message, durationMs) => {
      const text = String(message ?? '').trim()
      // 过滤空提示，避免宿主创建无内容的 Toast。
      if (!text) return
      options.onToast?.(text, durationMs)
    },
    isWindowActive: async () => {
      if (!window.toolzen?.isWindowActive) return false
      return Boolean(await window.toolzen.isWindowActive())
    },
    registerShortcut: async (accelerator, callback) => {
      const value = String(accelerator ?? '').trim()
      // 插件交来的组合键。
      if (!value || typeof callback !== 'function' || !window.toolzen?.registerPluginShortcut) return false
      bindShortcutEvents()
      const previousHandler = shortcutHandlers.get(value)
      // 同一个组合键上一次注册的回调，注册失败时要还回去。
      shortcutHandlers.set(value, callback)
      const result = await window.toolzen.registerPluginShortcut(value)
      // 主进程给出的注册结果。
      if (!result?.ok) {
        if (previousHandler) shortcutHandlers.set(value, previousHandler)
        else shortcutHandlers.delete(value)
        console.warn('[plugin:' + pluginCode + '] 全局快捷键注册失败：' + value + '（' + String(result?.reason || 'unknown') + '）')
        return false
      }
      return true
    },
    unregisterShortcut: async (accelerator) => {
      if (!window.toolzen?.unregisterPluginShortcut) return false
      const value = String(accelerator ?? '').trim()
      // 插件交来的组合键；空串就是注销全部。
      if (value) shortcutHandlers.delete(value)
      else shortcutHandlers.clear()
      return Boolean(await window.toolzen.unregisterPluginShortcut(value))
    },
    showOpenDialog: async (dialogOptions = {}) => {
      if (!hasPermission('file:dialog') || !window.toolzen?.showOpenDialog) return []
      const result = await window.toolzen.showOpenDialog(dialogOptions)
      // 用户选择的文件或目录路径。
      return Array.isArray(result) ? result.map(String) : []
    },
    showSaveDialog: async (dialogOptions = {}) => {
      if (!hasPermission('file:dialog') || !window.toolzen?.showSaveDialog) return ''
      return String(await window.toolzen.showSaveDialog(dialogOptions) || '')
    },
    readClipboardFiles: async () => {
      if (!hasPermission('clipboard:read') || !window.toolzen?.readClipboardFiles) return []
      // 主进程读出来的文件路径。
      const result = await window.toolzen.readClipboardFiles()
      return Array.isArray(result) ? result.map(String) : []
    },
    getPathForFile: (file) => {
      if (!file || !window.toolzen?.getDroppedPath) return ''
      try {
        return String(window.toolzen.getDroppedPath(file) || '')
      } catch {
        return ''
      }
    },
    file: {
      scan: async (paths, scanOptions = {}) => {
        // 收窄后的待扫描路径。
        const targets = (Array.isArray(paths) ? paths : []).map((item) => String(item || '').trim()).filter(Boolean)
        // 没权限时给契约里的空信封 + NOT_SUPPORTED，插件据此显示「当前宿主版本不支持」。
        if (!hasPermission('file:read') || !window.toolzen?.fileScan) return { ok: false, code: 'NOT_SUPPORTED' as const, entries: [], errors: [{ path: '', code: 'NOT_SUPPORTED' }], truncated: false }
        if (!targets.length) return { ok: true, entries: [], errors: [], truncated: false }
        const result = await window.toolzen.fileScan({ paths: targets, options: scanOptions })
        return result && typeof result === 'object' ? result : { ok: false, code: 'INTERNAL' as const, entries: [], errors: [], truncated: false }
      },
      exists: async (paths) => {
        // 收窄后的待判断路径。
        const targets = (Array.isArray(paths) ? paths : []).map((item) => String(item || ''))
        if (!targets.length) return { ok: true, exists: [] }
        if (!hasPermission('file:read') || !window.toolzen?.fileExists) return { ok: false, code: 'NOT_SUPPORTED' as const, exists: targets.map(() => false) }
        const result = await window.toolzen.fileExists(targets)
        // 长度对不上时按「都不存在」处理，避免插件拿到错位的下标。
        const exists = Array.isArray(result?.exists) && result.exists.length === targets.length ? result.exists.map(Boolean) : targets.map(() => false)
        return { ok: result?.ok !== false, exists }
      },
      rename: async (request) => {
        const dryRun = request?.dryRun === true
        // 收窄后的重命名条目；缺 from / to 的直接不往下传。
        const items = (Array.isArray(request?.items) ? request.items : [])
          .map((item) => ({ from: String(item?.from || '').trim(), to: String(item?.to || '').trim() }))
          .filter((item) => item.from && item.to)
        // 没权限时返回同样的形状：results / items / applied 都有，插件怎么解构都不会炸。
        if (!hasPermission('file:write') || !window.toolzen?.fileRename) {
          return {
            ok: false,
            code: 'NOT_SUPPORTED' as const,
            dryRun,
            results: items.map((item) => ({ ...item, ok: false, code: 'NOT_SUPPORTED' as const })),
            succeeded: 0,
            failed: items.length,
            items: items.map((item) => ({ ...item, status: 'failed' as const, reason: 'permission-denied' })),
            applied: []
          }
        }
        if (!items.length) return { ok: true, dryRun, results: [], succeeded: 0, failed: 0, items: [], applied: [] }
        const result = await window.toolzen.fileRename({ ...request, items })
        return result && typeof result === 'object' ? result : { ok: false, code: 'INTERNAL' as const, dryRun, results: [], succeeded: 0, failed: items.length, items: [], applied: [] }
      },
      grant: async (paths) => {
        // 收窄后的待授权路径。
        const targets = (Array.isArray(paths) ? paths : []).map((item) => String(item || '').trim()).filter(Boolean)
        if (!targets.length) return { ok: true, granted: [], rejected: [] }
        if (!hasPermission('file:write') || !window.toolzen?.fileGrant) {
          return { ok: false, granted: [], rejected: targets.map((path) => ({ path, reason: 'permission-denied' })) }
        }
        const result = await window.toolzen.fileGrant(targets)
        return result && typeof result === 'object' ? result : { ok: false, granted: [], rejected: [] }
      },
      reveal: async (path) => {
        const target = String(path || '').trim()
        if (!target || !hasPermission('file:read') || !window.toolzen?.fileReveal) return false
        return Boolean(await window.toolzen.fileReveal(target))
      },
      write: async (request) => {
        const target = String(request?.path || '').trim()
        // 收窄后的目标路径。
        if (!target || !window.toolzen?.writeFileContent) return { ok: false, code: 'invalid', message: '需要一个绝对路径' }
        // 权限门在渲染层：没声明 file:write 的插件直接拒，口径与 grant / rename 一致。
        if (!hasPermission('file:write')) return { ok: false, code: 'not-granted', message: '需要声明 file:write 权限' }
        const data = request?.data
        // 插件交来的二进制内容。
        if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) {
          return { ok: false, code: 'invalid', message: 'data 必须是 ArrayBuffer 或 TypedArray' }
        }
        const result = await window.toolzen.writeFileContent({
          path: target,
          name: request?.name != null ? String(request.name) : undefined,
          data,
          mimeType: request?.mimeType != null ? String(request.mimeType) : undefined,
          // 续写相关的两个字段按需带上：不带 offset 时主进程走老语义（从 0 整份覆盖并截断）。
          offset: Number.isFinite(Number(request?.offset)) && request?.offset != null ? Math.max(0, Math.floor(Number(request.offset))) : undefined,
          truncate: request?.truncate === true ? true : undefined
        })
        return result && typeof result === 'object' ? result : { ok: false, code: 'failed', message: '写入失败' }
      },
      read: async (request) => {
        const target = String(request?.path || '').trim()
        // 收窄后的目标路径。
        if (!target) return { ok: false, code: 'invalid', message: '需要一个绝对路径' }
        // 权限门在渲染层：没声明 file:read-content 的插件直接拒，口径与 write 一致。
        if (!hasPermission(FILE_READ_CONTENT_PERMISSION) || !window.toolzen?.readFileContent) {
          return { ok: false, code: 'invalid', message: '需要声明 file:read-content 权限' }
        }
        // 偏移与长度都要是非负数字；非法值在渲染层就挡掉，别让主进程去猜。
        const offset = request?.offset == null ? undefined : Number(request.offset)
        // 起始偏移。
        const length = request?.length == null ? undefined : Number(request.length)
        // 读取长度。
        if (offset !== undefined && (!Number.isFinite(offset) || offset < 0)) return { ok: false, code: 'invalid', message: 'offset 须为不小于 0 的数字' }
        if (length !== undefined && (!Number.isFinite(length) || length < 0)) return { ok: false, code: 'invalid', message: 'length 须为不小于 0 的数字' }
        const result = await window.toolzen.readFileContent({
          path: target,
          offset: offset === undefined ? undefined : Math.floor(offset),
          length: length === undefined ? undefined : Math.floor(length)
        })
        return result && typeof result === 'object' ? result : { ok: false, code: 'failed', message: '读取失败' }
      }
    },
    lan: {
      advertise: async (request) => {
        const service = String(request?.service || '').trim()
        // 服务标识。
        if (!service) return { ok: false, code: 'invalid', message: 'service 不能为空' }
        if (!hasPermission(LAN_DISCOVER_PERMISSION) || !window.toolzen?.advertiseLanService) {
          return { ok: false, code: 'invalid', message: '需要声明 lan:discover 权限' }
        }
        const result = await window.toolzen.advertiseLanService({
          service,
          name: request?.name != null ? String(request.name) : undefined,
          payload: request?.payload != null ? String(request.payload) : undefined
        })
        return result && typeof result === 'object' ? result : { ok: false, code: 'failed', message: '播报失败' }
      },
      discover: async (request) => {
        const service = String(request?.service || '').trim()
        // 服务标识。
        if (!service) return { ok: false, code: 'invalid', message: 'service 不能为空', peers: [] }
        if (!hasPermission(LAN_DISCOVER_PERMISSION) || !window.toolzen?.discoverLanService) {
          return { ok: false, code: 'invalid', message: '需要声明 lan:discover 权限', peers: [] }
        }
        const timeout = request?.timeoutMs == null ? undefined : Number(request.timeoutMs)
        // 等待时长。
        const result = await window.toolzen.discoverLanService({
          service,
          timeoutMs: timeout !== undefined && Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : undefined
        })
        // 对端清单必须是数组：主进程回错形状时退回空，插件不必自己判类型。
        if (!result || typeof result !== 'object') return { ok: false, code: 'failed', message: '发现失败', peers: [] }
        return { ...result, peers: Array.isArray(result.peers) ? result.peers : [] }
      },
      stop: async (id) => {
        if (!hasPermission(LAN_DISCOVER_PERMISSION) || !window.toolzen?.stopLanService) return false
        const result = await window.toolzen.stopLanService(id != null && String(id).trim() ? { id: String(id).trim() } : {})
        return Boolean(result?.ok)
      },
      getInterfaces: async () => {
        // 没权限 / 老宿主没有这条接口时回空数组，插件据此走「读不到」的降级分支，不必抛。
        if (!hasPermission(LAN_SCAN_PERMISSION) || !window.toolzen?.getLanInterfaces) return []
        try {
          const result = await window.toolzen.getLanInterfaces()
          return Array.isArray(result) ? result : []
        } catch {
          return []
        }
      },
      scan: async (request) => {
        const requestId = String(request?.requestId || '').trim()
        // 本轮扫描的标识。
        const interfaceId = String(request?.interfaceId || '').trim()
        // 目标网卡。
        const networkId = String(request?.networkId || '').trim()
        // 目标网段。
        // 形状不对的在渲染层就挡掉，别让主进程去猜一个半成品请求。
        const empty = (code: string, message: string): PluginLanScanResult => ({
          ok: false,
          requestId,
          devices: [],
          scannedAt: Date.now(),
          coverage: { interfaceId, networkId, total: 0, probed: 0, truncated: false, elapsedMs: 0 },
          code,
          message
        })
        if (!requestId || !interfaceId || !networkId) return empty('invalid', '需要 requestId、interfaceId 与 networkId')
        if (!hasPermission(LAN_SCAN_PERMISSION) || !window.toolzen?.scanLan) {
          return empty('invalid', '需要声明 lan:scan 权限')
        }
        const timeout = request?.timeoutMs == null ? undefined : Number(request.timeoutMs)
        // 时长上限。
        // 登记进本实例的在跑表：插件被卸载时（emitOut）要按它逐个取消。
        const token = Symbol('lan-scan:' + requestId)
        activeLanScans.set(requestId, token)
        try {
          const result = await window.toolzen.scanLan({
            requestId,
            interfaceId,
            networkId,
            timeoutMs: timeout !== undefined && Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : undefined,
            // 身份由宿主注入，插件伪造不了：主进程按它归属扫描，取消时才分得清是谁的。
            pluginCode
          } as PluginLanScanRequest)
          if (!result || typeof result !== 'object') return empty('failed', '扫描失败')
          // 设备清单必须是数组：主进程回错形状时退回空，插件不必自己判类型。
          return { ...result, devices: Array.isArray(result.devices) ? result.devices : [] }
        } finally {
          // 只摘自己那一次：同一个 requestId 可能已经被下一次调用重新登记了。
          if (activeLanScans.get(requestId) === token) activeLanScans.delete(requestId)
        }
      },
      cancelScan: async (requestId) => {
        const target = String(requestId || '').trim()
        // 要取消的扫描标识。
        if (!target || !hasPermission(LAN_SCAN_PERMISSION) || !window.toolzen?.cancelLanScan) return false
        try {
          const cancelled = Boolean(await window.toolzen.cancelLanScan({ requestId: target, pluginCode } as { requestId: string }))
          // 取消成功就把它从登记表里摘掉——emitOut 不必再为一个已经停掉的扫描走一趟 IPC。
          if (cancelled) activeLanScans.delete(target)
          return cancelled
        } catch {
          return false
        }
      }
    },
    ports: {
      list: async () => {
        // 没权限 / 老宿主没有这条接口时回契约形状的空结果，插件据此显示「当前宿主版本不支持」。
        if (!hasPermission(PORTS_READ_PERMISSION) || !window.toolzen?.listListeningPorts) {
          return { ok: false, ports: [], message: '需要声明 ports:read 权限' }
        }
        try {
          const result = await window.toolzen.listListeningPorts()
          // 契约允许两种形态：老一些的实现直接回数组，新的回 { ok, ports, message }。
          if (Array.isArray(result)) {
            return { ok: true, ports: result.map(sanitizePortEntry).filter((entry): entry is PortEntry => entry !== null) }
          }
          if (!result || typeof result !== 'object') {
            return { ok: false, ports: [], message: '端口枚举返回了无法识别的结果' }
          }
          // 逐条收窄：端口或协议不对的整条丢掉，而不是让插件拿到一条画不出来的记录。
          const ports = (Array.isArray(result.ports) ? result.ports : [])
            .map(sanitizePortEntry)
            .filter((entry): entry is PortEntry => entry !== null)
          // ok 为假时 message 必须可读——插件要拿它告诉用户「查不了」而不是「没有端口」。
          if (result.ok === false) {
            return { ok: false, ports, message: result.message == null ? '端口枚举失败' : String(result.message) }
          }
          return { ok: true, ports, ...(result.message == null ? {} : { message: String(result.message) }) }
        } catch (error) {
          // 主进程抛错（缺 netstat/lsof、命令被拒等）也收成契约形状：这是只读调用，不该让插件接异常。
          return { ok: false, ports: [], message: error instanceof Error ? error.message : String(error) }
        }
      },
      kill: async (request) => {
        /*
         * 本地先挡两道，都不走 IPC。
         *
         * 理由有两层：一是 `confirmed` 是破坏性操作的确认凭据，为一次注定被拒的请求跑一趟
         * IPC 没有意义；二是这两条拒绝要**立刻**出现在插件作者的调试器里，而不是等主进程
         * 绕一圈回来。主进程那边仍会各自再挡一次——这里只是让错误更早、更清楚。
         */
        if (request?.confirmed !== true) {
          return { ok: false, code: 'not-confirmed', message: '需要先向用户确认要结束哪个进程，再传 confirmed: true' }
        }
        const pid = Number(request?.pid)
        // 正整数才算合法 PID；0 是契约里的「没有属主」，不该被当成可结束的目标。
        if (!Number.isInteger(pid) || pid <= 0) {
          return { ok: false, code: 'invalid', message: 'pid 必须是正整数' }
        }
        if (!hasPermission(PORTS_KILL_PERMISSION) || !window.toolzen?.killPortProcess) {
          return { ok: false, code: 'invalid', message: '需要声明 ports:kill 权限' }
        }
        const port = Number(request?.port)
        // 附带的端口，仅用于结果与日志；非法值不传，别让主进程收到一个半成品。
        const protocol = request?.protocol === 'udp' ? 'udp' : request?.protocol === 'tcp' ? 'tcp' : undefined
        try {
          const result = await window.toolzen.killPortProcess({
            pid,
            // 只按 PID 定位；port / protocol 纯粹是回报用的上下文。
            port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined,
            protocol,
            // force 只在显式 true 时带上：含糊值一律当普通结束，避免误强杀。
            force: request?.force === true ? true : undefined,
            confirmed: true,
            // pluginCode 由宿主注入，插件伪造不了：主进程据此做权限门与操作审计。
            pluginCode
          })
          return sanitizePortKillResult(result, '结束进程失败')
        } catch (error) {
          // 主进程抛错（进程已退出、权限不足等）也收成契约形状，插件不用为一个失败的分支接异常。
          return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
        }
      }
    },
    input: {
      isAvailable: async () => {
        // 不需要权限：只回答「这台机器能不能」，不产生任何动作。
        if (!window.toolzen?.isInputSimulationAvailable) return false
        try {
          return Boolean(await window.toolzen.isInputSimulationAvailable())
        } catch {
          // 探测失败按「不支持」处理：插件会走降级分支，比抛错好收拾。
          return false
        }
      },
      tapKey: async (key, modifiers) => runInputCall(
        INPUT_SIMULATE_PERMISSION,
        hasPermission(INPUT_SIMULATE_PERMISSION),
        window.toolzen?.inputSimulateKey
          ? () => window.toolzen.inputSimulateKey({ key: String(key ?? ''), modifiers: Array.isArray(modifiers) ? Array.from(modifiers).map((item) => String(item ?? '')) : [] })
          : undefined,
        '模拟按键失败'
      ),
      moveMouse: async (x, y) => runInputCall(
        INPUT_SIMULATE_PERMISSION,
        hasPermission(INPUT_SIMULATE_PERMISSION),
        window.toolzen?.inputSimulateMouseMove
          // 坐标不做本地转换：收窄在主进程统一做，渲染层提前转成数字反而会掩盖
          // 「插件传了字符串」这种契约违规（Number('') === 0，鼠标会飞到左上角）。
          ? () => window.toolzen.inputSimulateMouseMove({ x, y } as { x: number; y: number })
          : undefined,
        '移动鼠标失败'
      ),
      click: async (x, y) => runInputCall(
        INPUT_SIMULATE_PERMISSION,
        hasPermission(INPUT_SIMULATE_PERMISSION),
        window.toolzen?.inputSimulateMouseClick
          ? () => window.toolzen.inputSimulateMouseClick({ action: 'click', x, y })
          : undefined,
        '点击鼠标失败'
      ),
      doubleClick: async (x, y) => runInputCall(
        INPUT_SIMULATE_PERMISSION,
        hasPermission(INPUT_SIMULATE_PERMISSION),
        window.toolzen?.inputSimulateMouseClick
          ? () => window.toolzen.inputSimulateMouseClick({ action: 'double-click', x, y })
          : undefined,
        '双击鼠标失败'
      ),
      rightClick: async (x, y) => runInputCall(
        INPUT_SIMULATE_PERMISSION,
        hasPermission(INPUT_SIMULATE_PERMISSION),
        window.toolzen?.inputSimulateMouseClick
          ? () => window.toolzen.inputSimulateMouseClick({ action: 'right-click', x, y })
          : undefined,
        '右键点击失败'
      ),
      typeText: async (text) => runInputCall(
        INPUT_SIMULATE_PERMISSION,
        hasPermission(INPUT_SIMULATE_PERMISSION),
        window.toolzen?.inputTypeText
          ? () => window.toolzen.inputTypeText({ text: String(text ?? ''), pluginCode })
          : undefined,
        '模拟输入失败'
      ),
      startDrag: async (paths) => {
        // 空列表本地就拒：没有文件可拖，走一趟 IPC 也只会得到同样的结论。
        const plain = toPlainPathList(paths)
        if (!plain.length) return { ok: false, code: 'invalid', message: '没有可拖拽的文件路径' }
        return runInputCall(
          INPUT_SIMULATE_PERMISSION,
          hasPermission(INPUT_SIMULATE_PERMISSION),
          window.toolzen?.inputStartDrag
            ? () => window.toolzen.inputStartDrag({ paths: plain, pluginCode })
            : undefined,
          '开始拖拽失败'
        )
      },
      paste: {
        text: async (text) => runInputCall(
          INPUT_PASTE_PERMISSION,
          hasPermission(INPUT_PASTE_PERMISSION),
          window.toolzen?.inputPasteText
            ? () => window.toolzen.inputPasteText({ text: String(text ?? ''), pluginCode })
            : undefined,
          '粘贴文本失败'
        ),
        files: async (paths) => {
          const plain = toPlainPathList(paths)
          if (!plain.length) return { ok: false, code: 'invalid', message: '没有可粘贴的文件路径' }
          return runInputCall(
            INPUT_PASTE_PERMISSION,
            hasPermission(INPUT_PASTE_PERMISSION),
            window.toolzen?.inputPasteFiles
              ? () => window.toolzen.inputPasteFiles({ paths: plain, pluginCode })
              : undefined,
            '粘贴文件失败'
          )
        },
        image: async (source) => runInputCall(
          INPUT_PASTE_PERMISSION,
          hasPermission(INPUT_PASTE_PERMISSION),
          window.toolzen?.inputPasteImage
            ? () => window.toolzen.inputPasteImage({ source: normalizeImageSource(source), pluginCode })
            : undefined,
          '粘贴图片失败'
        )
      }
    },
    getLocalAddresses: async () => {
      // 不需要权限；老宿主没有这条接口时回空数组，插件据此走「读不到」的降级分支。
      if (!window.toolzen?.getLocalAddresses) return []
      try {
        const result = await window.toolzen.getLocalAddresses()
        return Array.isArray(result) ? result : []
      } catch {
        return []
      }
    },
    renderQrCode: async (request) => {
      const text = String(request?.text ?? '')
      // 空文本直接短路：主进程那边也会拒，没必要走一趟 IPC。
      if (!text) return { ok: false, code: 'invalid', message: 'text 不能为空' }
      if (!window.toolzen?.renderQrCode) return { ok: false, code: 'invalid', message: '当前宿主版本不支持生成二维码' }
      const result = await window.toolzen.renderQrCode({
        text,
        size: request?.size,
        margin: request?.margin,
        level: request?.level
      })
      return result && typeof result === 'object' ? result : { ok: false, code: 'failed', message: '生成二维码失败' }
    },
    desktopCapturer: {
      getSources: async (options = {}) => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || !window.toolzen?.getDesktopSources) return []
        const result = await window.toolzen.getDesktopSources(options)
        // 主进程回的一定是数组；拿不到就回空，让插件走「无法枚举」的降级分支。
        return Array.isArray(result) ? result : []
      }
    },
    capture: {
      getStream: async (options = {}) => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION)) throw new Error('需要声明 screen:capture 权限才能采集屏幕')
        if (!window.toolzen?.selectCaptureSource) throw new Error('当前宿主版本不支持屏幕采集')
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
          throw new Error('当前环境不支持 getDisplayMedia')
        }
        const wantSpeaker = Boolean(options.audio?.speaker)
        // 先把「这次要录哪个源」告诉主进程：getDisplayMedia 按规范不接受 deviceId，
        // 插件没法在调用时指定源，只能由宿主那边的 request handler 据此授权。
        await window.toolzen.selectCaptureSource({ sourceId: String(options.sourceId || ''), speaker: wantSpeaker })
        const video: MediaTrackConstraints = {}
        if (Number.isFinite(options.fps) && Number(options.fps) > 0) video.frameRate = Number(options.fps)
        if (Number.isFinite(options.width) && Number(options.width) > 0) video.width = { ideal: Number(options.width) }
        if (Number.isFinite(options.height) && Number(options.height) > 0) video.height = { ideal: Number(options.height) }
        // audio 只表达「要不要音轨」，具体给麦克风还是系统回环由主进程的 handler 决定。
        const stream = await navigator.mediaDevices.getDisplayMedia({ video, audio: wantSpeaker })
        // 请求了系统声音但主进程没给（Linux 一律不给、macOS 缺 plist 时会静默失败），
        // 这里如实告诉插件，别让它以为「勾了扬声器就一定录到了」。
        if (wantSpeaker && stream.getAudioTracks().length === 0) {
          console.warn('[plugin:' + pluginCode + '] 请求了系统声音，但宿主没有给出音轨（Linux 不支持 loopback；macOS 需要 14.2+ 且 Info.plist 带 NSAudioCaptureUsageDescription）')
        }
        return stream
      }
    },
    systemPreferences: {
      getMediaAccessStatus: async (type) => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || !window.toolzen?.getMediaAccessStatus) return 'unknown'
        const status = String(await window.toolzen.getMediaAccessStatus(type) || '')
        // 只认契约里的五个取值，别把意外字符串透给插件。
        return (['not-determined', 'granted', 'denied', 'restricted', 'unknown'].includes(status) ? status : 'unknown') as PluginMediaAccessStatus
      }
    },
    overlay: {
      selectRegion: async () => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || !window.toolzen?.selectScreenRegion) return null
        const rect = await window.toolzen.selectScreenRegion()
        // 取消或宿主不支持时回 null；矩形必须四项都是有限数字才算数。
        if (!rect || typeof rect !== 'object') return null
        const x = Number(rect.x)
        // 选区左上角横坐标。
        const y = Number(rect.y)
        // 选区左上角纵坐标。
        const width = Number(rect.width)
        // 选区宽度。
        const height = Number(rect.height)
        // 选区高度。
        if (![x, y, width, height].every((value) => Number.isFinite(value)) || width <= 0 || height <= 0) return null
        return { x, y, width, height }
      }
    },
    holdSessionReset: async (held) => setSessionHold(Boolean(held)),
    floatWindow: {
      open: async (windowOptions = {}) => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || !window.toolzen?.openPluginFloatWindow) return false
        /*
         * 必须带上 pluginCode —— 与 detachWindow 同一个道理，但这里更容易漏：
         * 主窗体**没有**登记在 pluginWindowContexts 里，主进程解析插件身份的唯一来源
         * 就是 payload.pluginCode。不带的话会抛「无效的插件编码」，
         * 表现是「插件在主窗口里点开始录制，什么都没有发生」。
         *
         * 这个值来自宿主的 createPluginApiContext，不是插件传进来的，插件伪造不了。
         */
        return Boolean(await window.toolzen.openPluginFloatWindow({ ...windowOptions, pluginCode }))
      },
      close: async () => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || !window.toolzen?.closePluginFloatWindow) return false
        /*
         * 带上 pluginCode：**主窗口替悬浮窗关**时，主进程按 sender 查不到身份
         * （主窗体既不在 pluginFloatWindows 也不在 pluginWindowContexts 里）。
         * 漏了它，停止录制时控制器关不掉，会在桌面上永久留着。
         */
        return Boolean(await window.toolzen.closePluginFloatWindow({ pluginCode }))
      },
      resize: async (size) => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || !window.toolzen?.resizePluginFloatWindow) return false
        const width = Number(size?.width)
        // 请求的宽度。
        const height = Number(size?.height)
        // 请求的高度。
        // 非有限值直接回绝：宿主那边虽然也会收窄，但没必要为一次无意义的调用走一趟 IPC。
        if (!Number.isFinite(width) || !Number.isFinite(height)) return false
        return Boolean(await window.toolzen.resizePluginFloatWindow({ width, height }))
      },
      beginDrag: () => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION)) return
        window.toolzen?.beginPluginFloatDrag?.()
      },
      updateDrag: () => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION)) return
        window.toolzen?.updatePluginFloatDrag?.()
      },
      endDrag: () => {
        if (!hasPermission(SCREEN_CAPTURE_PERMISSION)) return
        window.toolzen?.endPluginFloatDrag?.()
      }
    },
    postFloatMessage: async (payload) => {
      if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || !window.toolzen?.postPluginFloatMessage) return false
      /*
       * 主窗口推状态时也要报身份：主进程按 sender 反查不到它（见 close 那段）。
       * 漏了它，计时推不过去，悬浮窗永远停在 00:00。
       *
       * 合并时让 payload 里已有的 pluginCode 不覆盖我们注入的那个 —— 那个值来自
       * 宿主自己的 createPluginApiContext，插件伪造不了。
       */
      const body = payload && typeof payload === 'object' ? { pluginCode, ...payload } : { pluginCode, payload }
      return Boolean(await window.toolzen.postPluginFloatMessage(body))
    },
    onFloatMessage: (callback) => {
      // 没权限 / 宿主不支持时回一个空的取消函数，插件照样能安全调用与清理。
      if (!hasPermission(SCREEN_CAPTURE_PERMISSION) || typeof callback !== 'function' || !window.toolzen?.onPluginFloatMessage) {
        return () => undefined
      }
      const remove = window.toolzen.onPluginFloatMessage((payload) => {
        try {
          callback(payload)
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onFloatMessage 回调异常', error)
        }
      })
      // 跟着插件实例走：插件退出时自动退订，插件不必在 onPluginOut 里收尾。
      bridgeCleanupCallbacks.add(remove)
      return () => {
        bridgeCleanupCallbacks.delete(remove)
        remove()
      }
    },
    network: {
      // 权限门在这里：声明过 network:fetch 才放行，具体实现与内置插件共用一份。
      fetch: createHostNetworkFetch(() => hasPermission('network:fetch'))
    },
    shellBeep: async () => {
      if (!window.toolzen?.shellBeep) return false
      return Boolean(await window.toolzen.shellBeep())
    },
    copyFile: async (paths) => {
      // 收窄后的待复制路径。
      const targets = (Array.isArray(paths) ? paths : []).map((item) => String(item || '').trim()).filter(Boolean)
      // 一条路径都不剩就别走 IPC；至少要有一条非空绝对路径才继续（相对路径让主进程去猜 cwd 没有意义）。
      if (!targets.length || !targets.some((path) => isAbsolutePath(path))) return false
      if (!hasPermission(CLIPBOARD_WRITE_FILES_PERMISSION) || !window.toolzen?.copyFiles) return false
      return Boolean(await window.toolzen.copyFiles(targets))
    },
    shellOpenPath: async (path) => {
      const target = String(path || '').trim()
      // 待打开路径。
      if (!target || !isAbsolutePath(target)) return false
      if (!hasPermission(SYSTEM_SHELL_PERMISSION) || !window.toolzen?.shellOpenPath) return false
      try {
        return Boolean(await window.toolzen.shellOpenPath(target))
      } catch {
        return false
      }
    },
    shellTrashItem: async (path) => {
      const target = String(path || '').trim()
      // 待移入回收站的路径。
      if (!target || !isAbsolutePath(target)) return false
      if (!hasPermission(SYSTEM_SHELL_PERMISSION) || !window.toolzen?.shellTrashItem) return false
      try {
        return Boolean(await window.toolzen.shellTrashItem(target))
      } catch {
        return false
      }
    },
    getFileIcon: async (path, size) => {
      const target = String(path || '').trim()
      // 待取图标的路径。
      if (!target || !isAbsolutePath(target)) return ''
      if (!hasPermission(SYSTEM_SHELL_PERMISSION) || !window.toolzen?.getFileIcon) return ''
      const numericSize = size == null ? undefined : Number(size)
      // 期望边长。
      try {
        // 非法尺寸（非有限、<=0）就不传，让主进程用它自己的默认值。
        const result = await window.toolzen.getFileIcon({
          path: target,
          size: numericSize !== undefined && Number.isFinite(numericSize) && numericSize > 0 ? Math.floor(numericSize) : undefined
        })
        return String(result || '')
      } catch {
        return ''
      }
    },
    getNativeId: async () => {
      // 不需要权限；老宿主没有这条接口时回空串，插件据此走降级分支。
      if (!window.toolzen?.getNativeId) return ''
      try {
        return String(await window.toolzen.getNativeId() || '')
      } catch {
        return ''
      }
    },
    getPluginLocalDataPath: async () => {
      if (!window.toolzen?.getPluginLocalDataPath) return ''
      try {
        return String(await window.toolzen.getPluginLocalDataPath() || '')
      } catch {
        return ''
      }
    },
    getPluginTempPath: async () => {
      if (!window.toolzen?.getPluginTempPath) return ''
      try {
        return String(await window.toolzen.getPluginTempPath() || '')
      } catch {
        return ''
      }
    },
    hideMainWindow: () => {
      void window.toolzen.minimizeWindow()
    },
    hideMainWindowKeepAlive: (hold = true) => {
      // 先取持有再收窗口：反过来的话，收窗口那一下可能已经把隐藏定时器排上了。
      setSessionHold(hold)
      void window.toolzen.minimizeWindow()
    },
    showMainWindow: async () => {
      if (!window.toolzen?.showMainWindow) return false
      return Boolean(await window.toolzen.showMainWindow())
    },
    outPlugin: () => {
      if (options.closeCurrentPlugin) {
        options.closeCurrentPlugin()
        return
      }
      // 宿主全局监听 Escape 关闭插件工作区（与官方取色面板一致的退出方式）。
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    },
    detachWindow: async (windowOptions = {}) => {
      if (options.closeCurrentPlugin) return false
      const action = options.getEnterAction()
      // 当前插件进入动作，用于补齐独立窗口上下文。
      const request: PluginWindowOpenPayload = {
        pluginCode,
        title: windowOptions.title,
        featureCode: windowOptions.featureCode || action.code,
        initialText: windowOptions.initialText ?? action.payload,
        width: windowOptions.width,
        height: windowOptions.height,
        // 正在跑的流一起交过去：独立窗口是全新的渲染进程，插件那边解析到一半的响应带不过去，
        // 但主进程那条流还在，挂回来就能接着出。插件不写一行代码也有这条保障。
        handoff: peekHandoff()
      }
      // 仅包含当前插件身份与受控窗口参数的分离请求。
      const opened = await window.toolzen.openPluginWindow(request)
      // 独立窗口是否已创建或聚焦。
      if (opened) {
        emitCallbacks(detachCallbacks)
        // 独立窗口创建成功后通知插件。
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      }
      return opened
    },
    setExpendHeight: async (height, resizeOptions = {}) => {
      if (options.closeCurrentPlugin || !window.toolzen?.resizeWindowHeight) return 0
      const numericHeight = Number(height)
      // 插件请求的主窗口高度。
      if (!Number.isFinite(numericHeight)) return 0
      return Number(await window.toolzen.resizeWindowHeight({ ...resizeOptions, height: numericHeight }) || 0)
    },
    isDetachedWindow: () => Boolean(options.closeCurrentPlugin),
    redirect: (code, payload) => {
      const detail: PluginRedirectDetail = { code: String(code || '').trim(), payload: payload == null ? undefined : String(payload) }
      // 跳转载荷。
      if (!detail.code) return
      window.dispatchEvent(new CustomEvent<PluginRedirectDetail>(PLUGIN_REDIRECT_EVENT, { detail }))
    },
    getEnterAction: () => options.getEnterAction(),
    onPluginEnter: (callback) => {
      enterCallbacks.add(callback)
      return () => enterCallbacks.delete(callback)
    },
    onPluginOut: (callback) => {
      outCallbacks.add(callback)
      return () => outCallbacks.delete(callback)
    },
    onPluginDetach: (callback) => {
      detachCallbacks.add(callback)
      return () => detachCallbacks.delete(callback)
    },
    onThemeChange: (callback) => {
      themeCallbacks.add(callback)
      try {
        callback(currentTheme)
      } catch (error) {
        console.error('[plugin:' + pluginCode + '] onThemeChange 回调异常', error)
      }
      return () => themeCallbacks.delete(callback)
    },
    onWindowShow: (callback) => {
      showCallbacks.add(callback)
      return () => showCallbacks.delete(callback)
    },
    onWindowHide: (callback) => {
      hideCallbacks.add(callback)
      return () => hideCallbacks.delete(callback)
    },
    requestSchedule: async (schedule) => {
      if (!hasPermission(SCHEDULE_REQUEST_PERMISSION) || !window.toolzen?.requestSchedule) {
        return { ok: false, message: '需要声明 schedule:request 权限' }
      }
      // pluginCode 由宿主注入，插件伪造不了：主进程据此把任务归属到这个插件，触发时才找得到该拉起谁。
      const result = await window.toolzen.requestSchedule({ ...schedule, pluginCode })
      // 主进程回的可能是错的形状：收窄成契约里的三个字段，形状不对就当没成功。
      if (!result || typeof result !== 'object') return { ok: false, message: '申请定时任务失败' }
      return {
        ok: result.ok === true,
        code: result.code == null ? undefined : String(result.code),
        message: result.message == null ? undefined : String(result.message)
      }
    },
    getSchedules: async () => {
      // 没权限 / 老宿主没有这条接口时回空数组，插件据此走「读不到」的降级分支，不必抛。
      if (!hasPermission(SCHEDULE_REQUEST_PERMISSION) || !window.toolzen?.getSchedules) return []
      try {
        const result = await window.toolzen.getSchedules({ pluginCode })
        // 主进程回错形状时退回空数组，插件不必自己判类型。
        return Array.isArray(result) ? result : []
      } catch {
        return []
      }
    },
    removeSchedule: async (code) => {
      const target = String(code || '').trim()
      // 要移除的任务标识。
      if (!target || !hasPermission(SCHEDULE_REQUEST_PERMISSION) || !window.toolzen?.removeSchedule) return false
      try {
        // 不存在的 code 不抛错、只回 false —— 与 uTools 的差异，见类型声明里的说明。
        return Boolean(await window.toolzen.removeSchedule({ code: target, pluginCode }))
      } catch {
        return false
      }
    },
    onScheduleTrigger: (callback) => {
      // 没权限 / 宿主不支持 / callback 不是函数时回一个空的取消函数，插件照样能安全调用与清理。
      if (!hasPermission(SCHEDULE_REQUEST_PERMISSION) || typeof callback !== 'function' || !window.toolzen?.onScheduleTrigger) {
        return () => undefined
      }
      const remove = window.toolzen.onScheduleTrigger((payload) => {
        // 宿主把全部插件的触发都广播到窗口，这里只认自己的那一条。
        if (String(payload?.pluginCode || '') !== pluginCode) return
        try {
          callback({ code: String(payload?.code || '') })
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onScheduleTrigger 回调异常', error)
        }
      })
      // 跟着插件实例走：插件退出时自动退订，插件不必在 onPluginOut 里收尾。
      bridgeCleanupCallbacks.add(remove)
      return () => {
        bridgeCleanupCallbacks.delete(remove)
        remove()
      }
    },
    onMainPush: (callback, onSelect) => {
      // 没权限 / callback 不是函数时回空取消函数，插件照样能安全调用与清理。
      if (!hasPermission(FEATURE_MAINPUSH_PERMISSION) || typeof callback !== 'function') return () => undefined
      /*
       * 把回调包一层：宿主搜索时调的是它，异常在这里就地消化。
       *
       * 搜索是按键热路径，插件回调抛异常会冒到宿主那一步、把整轮搜索打断，所以必须吞掉。
       * 同步返回数组是契约：插件回 Promise 一律当「这一轮没有结果」，别让异步结果混进来。
       */
      const provider = (query: string): MainPushItem[] => {
        try {
          const result = callback(query)
          return Array.isArray(result) ? result : []
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onMainPush 回调异常', error)
          return []
        }
      }
      // onSelect 也包一层，同样的道理：选中回调由用户交互触发，抛出去会打断宿主的选中流程。
      const selectHandler = typeof onSelect === 'function'
        ? (id: string) => {
            try {
              onSelect(id)
            } catch (error) {
              console.error('[plugin:' + pluginCode + '] onMainPush onSelect 回调异常', error)
            }
          }
        : undefined
      /*
       * 同一插件实例只留一份注册：再注册一次就把上一份换掉。
       *
       * 先注销旧的再登记新的，而不是叠两份——否则插件在 setup 里热重载或重复注册时，
       * 搜索会拿到两批重复结果，且只有后注册的那份取消函数有效、前一份永远摘不掉。
       */
      unregisterMainPush?.()
      const unregister = registerMainPushProvider(pluginCode, provider, selectHandler)
      unregisterMainPush = unregister
      return () => {
        // 只有自己仍是「当前那一份」时才真去注销：被下一次注册换掉、或已经被 emitOut 摘过之后，
        // 这份早已不在注册表里，再调一次可能误伤新那份（取决于注册表按什么键摘除）。
        if (unregisterMainPush !== unregister) return
        unregisterMainPush = null
        unregister()
      }
    },
    setFeature: async (feature) => {
      // 入参先收窄：形状完全不对的（没有 name）在渲染层就挡掉，别把半成品透给主进程。
      const item = sanitizeFeatureItem(feature)
      // 没权限 / 老宿主不支持 / 形状不对时一律回 false，插件据此走降级分支。
      if (!item || !hasPermission(FEATURE_DYNAMIC_PERMISSION) || !window.toolzen?.setPluginFeature) return false
      try {
        // pluginCode 由宿主注入，插件伪造不了：主进程据此把入口归属到这个插件。
        return Boolean(await window.toolzen.setPluginFeature({ pluginCode, feature: item }))
      } catch {
        return false
      }
    },
    getFeatures: async (codes) => {
      // 没权限 / 老宿主没有这条接口时回空数组，插件据此走「读不到」的降级分支，不必抛。
      if (!hasPermission(FEATURE_DYNAMIC_PERMISSION) || !window.toolzen?.getPluginFeatures) return []
      // 只放行非空字符串，别让半成品 codes 透给主进程；空数组与不传等价（都表示「全部」）。
      const wanted = Array.isArray(codes) ? codes.map((item) => String(item || '').trim()).filter(Boolean) : undefined
      try {
        const result = await window.toolzen.getPluginFeatures(wanted?.length ? { pluginCode, codes: wanted } : { pluginCode })
        // 主进程回错形状时退回空数组，插件不必自己判类型。
        if (!Array.isArray(result)) return []
        // 逐条收窄；形状不对的整条丢掉，而不是让插件拿到半条。
        return result.map(sanitizeFeatureItem).filter((item): item is PluginFeatureItem => item !== null)
      } catch {
        return []
      }
    },
    removeFeature: async (code) => {
      const target = String(code || '').trim()
      // 要移除的入口标识。
      if (!target || !hasPermission(FEATURE_DYNAMIC_PERMISSION) || !window.toolzen?.removePluginFeature) return false
      try {
        // 不存在的 code 不抛错、只回 false —— 与 uTools 的差异，见类型声明里的说明。
        return Boolean(await window.toolzen.removePluginFeature({ pluginCode, code: target }))
      } catch {
        return false
      }
    },
    onPluginReady: (callback) => {
      // 老宿主没有这条接口 / callback 不是函数时回空取消函数，插件照样能安全调用与清理。
      if (typeof callback !== 'function' || !hostSupportsCapability(PLUGIN_READY_CAPABILITY)) return () => undefined
      readyCallbacks.add(callback)
      /*
       * 注册时若已就绪就立刻补触发一次。
       *
       * 远程插件异步加载，「已就绪」的信号可能早于插件注册回调到达——照 onThemeChange 的做法，
       * 在注册点补一发，插件才不会永远等不到那次初始化。
       */
      if (pluginReadyEmitted) {
        try {
          callback()
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onPluginReady 回调异常', error)
        }
      }
      return () => readyCallbacks.delete(callback)
    },
    ai: (aiOptions, streamCallback) => {
      /*
       * 契约：ai() 返回一个「能 await 的 Promise，上面挂一个 abort()」。
       *
       * 用显式的 resolve/reject 造出这个 Promise（而不是 async 函数），是因为 abort 要能从中
       * 途把它了结掉——async 函数返回的 Promise 只能由函数体自己 resolve，外面插不进手。
       */
      let resolveCall: (result: PluginAiResult) => void = () => {}
      let rejectCall: (error: Error) => void = () => {}
      const call = new Promise<PluginAiResult>((resolve, reject) => {
        resolveCall = resolve
        rejectCall = reject
      }) as PluginAiCall
      // 本次对话当前在飞的那一轮；abort() 要按它去中止上游。
      let activeRound: PendingPluginAiRequest | null = null
      // 是否已经中止：置位后循环的每一轮开头都会立刻以 AbortError 收尾。
      let aborted = false

      call.abort = () => {
        // 幂等：已经中止过就直接返回，别重复发 IPC、也别重复 reject。
        if (aborted) return
        aborted = true
        // 显式标注类型：activeRound 在别处的闭包里被赋值，这里不做窄化，按声明类型处理。
        const target: PendingPluginAiRequest | null = activeRound
        // 先自己把这一轮结算掉，再通知上游中止：桥随后的 done{aborted:true} 会被 settled 去重，
        // 而万一宿主那侧因为窗口销毁压根没回 done，这次结算也已经把 Promise 了结了，不会悬住。
        if (target) settlePendingAi(target, (item) => item.reject(createPluginAiAbortError()))
        // 在飞的请求要真的掐掉上游，否则用户以为停了、模型还在后台跑、额度还在烧。
        if (target?.requestId) void window.toolzen?.abortPluginAiChat?.(target.requestId)
      }

      // 异步跑整条工具循环；结果通过上面的 resolve/reject 交付。
      void (async () => {
        try {
          // 老宿主没有这套接口时抛说明性错误（不是回空值）：调用方需要知道「这台客户端不支持」。
          if (!window.toolzen?.startPluginAiChat || !window.toolzen?.onPluginAiChunk || !window.toolzen?.onPluginAiDone || !window.toolzen?.onPluginAiError) {
            throw new Error('当前宿主版本不支持插件 AI 能力')
          }
          // 权限门：没声明 ai:chat 直接拒。调用方必须知道失败原因，回空值没法表达「你没权限」。
          if (!hasPermission(AI_CHAT_PERMISSION)) throw new Error('需要声明 ai:chat 权限才能调用 AI')

          // 逐条收窄消息；形状不对的整条丢掉，别把半成品发到上游。
          const messages: PluginAiMessage[] = (Array.isArray(aiOptions?.messages) ? aiOptions.messages : [])
            .map(sanitizeAiMessage)
            .filter((item): item is PluginAiMessage => item !== null)
          // 一条都没有就没必要走一趟 IPC——上游对空 messages 只会报错。
          if (!messages.length) throw new Error('messages 不能为空')

          const model = typeof aiOptions?.model === 'string' ? aiOptions.model.trim() : ''
          // 目标模型；空串交给主进程落回默认模型。
          const stream = typeof streamCallback === 'function'
          // 有流式回调才走流式：两者必须成对，只有回调不给 stream 上游不会逐块推。
          const reasoningEffort = PLUGIN_AI_REASONING_EFFORTS.includes(aiOptions?.reasoningEffort as PluginAiReasoningEffort)
            ? (aiOptions?.reasoningEffort as PluginAiReasoningEffort)
            : undefined
          // 只认四个合法值；其余（拼错、数字）一律不带。
          const toolNames = (Array.isArray(aiOptions?.tools) ? aiOptions.tools : []).map((item) => String(item || '').trim()).filter(Boolean)
          // 插件点名的工具名；空项过滤掉。
          const toolDefinitions = toolNames.length ? buildAiToolDefinitions(pluginCode, toolNames) : []
          // 转换后的工具定义（OpenAI 兼容格式）。

          // 订阅必须在起流之前挂上（幂等）：第一块增量可能比 startPluginAiChat 的返回值先到。
          subscribePluginAiBridge()

          // 累计的正文与思考内容；每一轮的增量都往里拼，循环结束时一起交付。
          let content = ''
          let reasoningContent = ''
          let usedModel = model
          let rounds = 0

          /*
           * 工具循环：模型要调工具就执行、把结果回喂，再问一轮，直到它不再要工具。
           *
           * 上限 8 轮是硬约束（见 PLUGIN_AI_MAX_TOOL_ROUNDS）：两个互相触发的工具会无限循环，
           * 而每一轮都是真金白银的上游请求。到顶就带着已经累计的正文收尾（rounds 会等于上限），
           * 而不是继续烧下去——调用方从 rounds 看得出来这次是被上限截断的。
           */
          while (rounds < PLUGIN_AI_MAX_TOOL_ROUNDS) {
            if (aborted) throw createPluginAiAbortError()
            rounds += 1
            // 本轮的正文 / 思考 / 工具调用三路累加器。
            const toolCalls: PluginAiToolCall[] = []
            /*
             * 本轮的 SSE 解析器。
             *
             * 订阅是**实例级**的（上面一次挂好，按 requestId 分发），但**解析必须每一轮一个**：
             * 桥推来的是一段段原始 SSE 文本（宿主那侧只转发不解），解析器带着自己的行缓冲，
             * 上一轮的半截缓冲绝不能漏进下一轮。
             */
            const parser = createPluginAiSseParser({
              onDelta: (text) => {
                content += text
                // 只有插件要了流式才逐块回调；非流式时照样累加，只是不通知。
                if (stream) streamCallback({ delta: text, model: usedModel })
              },
              onReasoning: (text) => {
                reasoningContent += text
              },
              onToolCalls: (calls) => {
                // 一轮里模型要调的工具在流结束时一次性交付。
                for (const call of calls) toolCalls.push(call)
              },
              onModel: (actualModel) => {
                // 上游每包都带 model，用它回填实际用的模型（插件没指定时就是默认模型的 id）。
                usedModel = actualModel
              }
            })
            await runPluginAiRound({
              messages,
              model: usedModel || undefined,
              tools: toolDefinitions.length ? toolDefinitions : undefined,
              stream,
              reasoningEffort,
              onChunk: (chunk) => parser.push(chunk),
              // 记下本轮的结算器：abort() 按它把这一轮结算掉、并按 requestId 掐掉上游。
              onStart: (pending) => {
                activeRound = pending
              }
            })
            // 一轮结束：把残留缓冲与累计的工具调用冲出来（非流式的一整包 JSON 也在这里被解析）。
            // 实际用的模型由解析器从响应里回填，不用在这里再取。
            parser.flush()
            // 这一轮已经结束，之后到来的 abort 该落到下一轮（或空转），别误结算已完成的这一轮。
            activeRound = null

            // 模型没要工具：这一轮就是最终答复，循环结束。
            if (!toolCalls.length) break

            // 把这一轮助手消息（含 tool_calls）与每条工具结果一起追加进对话，供下一轮带上。
            messages.push({ role: 'assistant', content: '', toolCalls: toolCalls.map((item) => ({ ...item })) })
            for (const toolCall of toolCalls) {
              // 执行工具；executePluginTool 内部把「没这个工具 / 参数不是 JSON / handler 抛异常」
              // 都收敛成一句给模型看的错误文本，绝不抛——模型看得到就能自己纠正重试。
              const result = await executePluginTool(pluginCode, toolCall.name, toolCall.arguments)
              messages.push({ role: 'tool', content: result, toolCallId: toolCall.id })
            }
            // 回到循环开头：再问模型一轮。
          }

          resolveCall({
            content,
            // 空串就整个省掉：契约里 reasoningContent 是可选的，回空串与不回是两回事。
            reasoningContent: reasoningContent || undefined,
            model: usedModel,
            rounds
          })
        } catch (error) {
          rejectCall(error instanceof Error ? error : new Error(String(error)))
        }
      })()

      return call
    },
    allAiModels: async () => {
      // 不需要权限：只是列一下有哪些模型可用，不消耗任何额度、不读用户数据（与 getApiLevel 同类）。
      // 老宿主没有这条接口时回空数组，插件据此走降级分支。
      if (!window.toolzen?.getPluginAiModels) return []
      try {
        const result = await window.toolzen.getPluginAiModels()
        // 主进程回错形状时退回空数组，插件不必自己判类型。
        return Array.isArray(result) ? result : []
      } catch {
        return []
      }
    },
    registerTool: (definition, handler) => {
      // 没权限 / 定义不合法 / handler 不是函数时一律回 false，插件据此走降级分支。
      if (!hasPermission(AI_TOOLS_PERMISSION) || typeof handler !== 'function') return false
      // 定义必须带非空的 name 与 description——模型靠描述决定何时调用，缺一个这条工具就没用。
      const name = typeof definition?.name === 'string' ? definition.name.trim() : ''
      // 工具名。
      const description = typeof definition?.description === 'string' ? definition.description.trim() : ''
      // 给模型看的说明。
      if (!name || !description) return false
      // 交给注册表；它内部还会再收窄一遍（三方插件的定义不可信），这里先挡一道省得白跑。
      registerPluginTool(pluginCode, { ...definition, name, description }, handler)
      return true
    },
    db: {
      /**
       * 键值读取（**同步、遗留接口**）。
       *
       * 数据存在 localStorage 里，与文档型数据库是两套。新的代码请用 `db.documents`——
       * 那个才有 `_rev` 冲突检测、批量操作与体积上限。
       *
       * 为什么这个不移除：它自 1 级起就发给插件了，删掉会让已发布插件直接崩。
       * 为什么不让它「升级」成文档型：它是**同步**的，而文档型必须走 IPC（异步）。
       * 同一个方法名既同步又异步，老代码 `const v = api.db.get('k')` 会拿到一个 Promise——
       * 读不到数据却不报错，是比崩溃更难查的那种坏。
       */
      get: <T = unknown>(key: string): T | null => {
        try {
          const raw = readScopedStorage(pluginCode, key)
          // 序列化文档。
          return raw == null ? null : (JSON.parse(raw) as T)
        } catch {
          return null
        }
      },
      /** 键值写入（**同步、遗留接口**）。新代码请用 `db.documents.put`。 */
      put: (key, value) => {
        try {
          localStorage.setItem(scopedStorageKey(pluginCode, key), JSON.stringify(value ?? null))
          return true
        } catch {
          return false
        }
      },
      /** 键值删除（**同步、遗留接口**）。 */
      remove: (key) => {
        removeScopedStorage(pluginCode, key)
        return true
      },
      /**
       * 文档型数据库。需要 `db:documents`。
       *
       * 与上面三个键值方法的区别（也是为什么要分成两套）：
       * - 按 `_id` 存**整条文档**，宿主维护 `_rev` 版本号；更新时必须回传上次的 `_rev`，
       *   对不上就回 `conflict`——**这是唯一能防住「两个窗口同时写、后写的静默覆盖先写的」的机制**；
       * - 有批量操作（`bulkDocs` / `allDocs`），几百条记录一次往返；
       * - 存在主进程的数据目录里，有明确的体积上限（单条 1 MB、单插件总量 100 MB）。
       *
       * 数据**不跨设备同步**，也不随插件卸载保留（卸载时随数据目录一起清理）。
       */
      documents: {
        /**
         * 按 `_id` 取一条文档；不存在回 `null`。
         *
         * `_id` 只能包含字母、数字、`.`、`_`、`-`，长度 1-200。**冒号不行**——
         * 它在 Windows 上是文件名里的非法字符（NTFS 的备用数据流分隔符），插件在
         * macOS / Linux 上测得好好的，到 Windows 用户那里会全部写入失败。
         */
        get: async (id: string): Promise<PluginDbDoc | null> => {
          if (!hasPermission(DB_DOCUMENTS_PERMISSION) || !window.toolzen?.dbGetDocument) return null
          try {
            const result = await window.toolzen.dbGetDocument({ id: String(id ?? ''), pluginCode })
            return result && typeof result === 'object' ? (result as PluginDbDoc) : null
          } catch {
            return null
          }
        },
        /**
         * 新建或更新一条文档。需要 `db:documents`。
         *
         * **新建**：只给 `_id`，成功时返回的 `rev` 就是这一版。若同 id 已存在，回 `conflict`
         * （两个实例同时「新建」同一条时，不会有一方静默获胜）。
         *
         * **更新**：必须带上上次拿到的 `_rev`，成功后会换一个新的。不带或带错一律 `conflict`。
         *
         * 拿到 `conflict` 不是错误，是**正常分支**——重新 `get` 一次、合并、再写即可。
         */
        put: async (doc: PluginDbDoc): Promise<PluginDbResult> => {
          if (!hasPermission(DB_DOCUMENTS_PERMISSION)) return { ok: false, id: '', code: 'invalid', message: '需要声明 db:documents 权限' }
          if (!window.toolzen?.dbPutDocument) return { ok: false, id: '', code: 'invalid', message: '当前宿主版本不支持文档型数据库' }
          try {
            return sanitizeDbResult(await window.toolzen.dbPutDocument({ doc, pluginCode }), '写入文档失败')
          } catch (error) {
            return { ok: false, id: '', code: 'failed', message: error instanceof Error ? error.message : String(error) }
          }
        },
        /**
         * 删除一条文档。需要 `db:documents`。
         *
         * 传 id 字符串：无条件删。传 `{ _id, _rev }`：`_rev` 对不上就 `conflict`
         * （「确认删的是我读到的那个」）。
         */
        remove: async (target: string | PluginDbDoc): Promise<PluginDbResult> => {
          if (!hasPermission(DB_DOCUMENTS_PERMISSION)) return { ok: false, id: '', code: 'invalid', message: '需要声明 db:documents 权限' }
          if (!window.toolzen?.dbRemoveDocument) return { ok: false, id: '', code: 'invalid', message: '当前宿主版本不支持文档型数据库' }
          try {
            return sanitizeDbResult(await window.toolzen.dbRemoveDocument({ target, pluginCode }), '删除文档失败')
          } catch (error) {
            return { ok: false, id: '', code: 'failed', message: error instanceof Error ? error.message : String(error) }
          }
        },
        /**
         * 批量增改删。需要 `db:documents`。
         *
         * **逐条独立**：一条失败不影响其它条，结果按入参顺序一一对应。
         * 删除用 `{ _id, _deleted: true }`。
         */
        bulkDocs: async (docs: PluginDbDoc[]): Promise<PluginDbResult[]> => {
          if (!hasPermission(DB_DOCUMENTS_PERMISSION)) return [{ ok: false, id: '', code: 'invalid', message: '需要声明 db:documents 权限' }]
          if (!window.toolzen?.dbBulkDocuments) return [{ ok: false, id: '', code: 'invalid', message: '当前宿主版本不支持文档型数据库' }]
          try {
            const results = await window.toolzen.dbBulkDocuments({ docs: Array.isArray(docs) ? Array.from(docs) : [], pluginCode })
            return Array.isArray(results) ? results.map((item) => sanitizeDbResult(item, '批量写入失败')) : []
          } catch (error) {
            return [{ ok: false, id: '', code: 'failed', message: error instanceof Error ? error.message : String(error) }]
          }
        },
        /**
         * 批量读取。需要 `db:documents`。
         *
         * `filter` 三种形态：省略 = 全部；字符串 = 按 `_id` 前缀；数组 = 按 id 逐个取。
         * 结果按 `_id` 升序，保证同一份数据每次读到的顺序一致。
         */
        allDocs: async (filter?: string | string[]): Promise<PluginDbDoc[]> => {
          if (!hasPermission(DB_DOCUMENTS_PERMISSION) || !window.toolzen?.dbAllDocuments) return []
          try {
            const results = await window.toolzen.dbAllDocuments({ filter, pluginCode })
            return Array.isArray(results) ? (results as PluginDbDoc[]) : []
          } catch {
            return []
          }
        }
      },
      /**
       * 附件（二进制）。需要 `db:attachments`。
       *
       * 与文档分开的权限：附件单个上限 10 MB，比一条 JSON 文档（1 MB）重得多。
       * 只想记几条配置的插件不该顺带拿到往用户磁盘塞几十兆的能力。
       *
       * **只建不改**：同一个 id 已存在时 `post` 回 `conflict`。理由是这个接口的典型用法是
       * 一次性写入一张图 / 一个导出文件，允许覆盖就意味着一份已经发给别人的引用可能在背后被换掉。
       * 要换内容就换个 id（`remove` 之后重建也可以）。
       */
      attachments: {
        /**
         * 存一个附件。需要 `db:attachments`。
         *
         * `data` 接受 `Uint8Array` / `ArrayBuffer` / `number[]`；`type` 是 MIME 字符串
         * （如 `image/png`），省略时按 `application/octet-stream`。
         */
        post: async (id: string, data: Uint8Array | ArrayBuffer | number[], type?: string): Promise<PluginDbResult> => {
          if (!hasPermission(DB_ATTACHMENTS_PERMISSION)) return { ok: false, id: String(id ?? ''), code: 'invalid', message: '需要声明 db:attachments 权限' }
          if (!window.toolzen?.dbPostAttachment) return { ok: false, id: String(id ?? ''), code: 'invalid', message: '当前宿主版本不支持附件' }
          try {
            // 统一转成普通数字数组：Vue 的响应式数组是 Proxy，原样过 IPC 会报
            // "An object could not be cloned."；Uint8Array 转过去也少一处平台差异。
            const bytes = toByteArray(data)
            if (!bytes) return { ok: false, id: String(id ?? ''), code: 'invalid', message: 'data 必须是 Uint8Array / ArrayBuffer / 数字数组' }
            return sanitizeDbResult(await window.toolzen.dbPostAttachment({ id: String(id ?? ''), data: bytes, type: String(type || 'application/octet-stream'), pluginCode }), '写入附件失败')
          } catch (error) {
            return { ok: false, id: String(id ?? ''), code: 'failed', message: error instanceof Error ? error.message : String(error) }
          }
        },
        /** 读附件本体；不存在回 `null`。返回 `Uint8Array`，可直接喂给 Blob / canvas。需要 `db:attachments`。 */
        get: async (id: string): Promise<Uint8Array | null> => {
          if (!hasPermission(DB_ATTACHMENTS_PERMISSION) || !window.toolzen?.dbGetAttachment) return null
          try {
            const bytes = await window.toolzen.dbGetAttachment({ id: String(id ?? ''), pluginCode })
            return Array.isArray(bytes) ? new Uint8Array(bytes) : null
          } catch {
            return null
          }
        },
        /** 读附件的 MIME；不存在回 `null`。需要 `db:attachments`。 */
        getType: async (id: string): Promise<string | null> => {
          if (!hasPermission(DB_ATTACHMENTS_PERMISSION) || !window.toolzen?.dbGetAttachmentType) return null
          try {
            const type = await window.toolzen.dbGetAttachmentType({ id: String(id ?? ''), pluginCode })
            return typeof type === 'string' && type ? type : null
          } catch {
            return null
          }
        },
        /**
         * 删除一个附件，成功回 `true`。需要 `db:attachments`。
         *
         * 宿主侧删掉之后就能重建同 id 的附件；配额也会随之回收。
         */
        remove: async (id: string): Promise<boolean> => {
          if (!hasPermission(DB_ATTACHMENTS_PERMISSION) || !window.toolzen?.dbRemoveAttachment) return false
          try {
            return Boolean(await window.toolzen.dbRemoveAttachment({ id: String(id ?? ''), pluginCode }))
          } catch {
            return false
          }
        }
      },
      /**
       * 当前插件的存储占用（字节）与上限。**不需要权限**——只是读一个数字，看不到任何内容。
       *
       * 用途：写入前先看一眼还剩多少，而不是写到一半才发现满了。
       */
      usage: async (): Promise<{ usedBytes: number; limitBytes: number }> => {
        if (!window.toolzen?.dbStorageUsage) return { usedBytes: 0, limitBytes: 0 }
        try {
          const result = await window.toolzen.dbStorageUsage({ pluginCode })
          const usedBytes = Number(result?.usedBytes)
          const limitBytes = Number(result?.limitBytes)
          return {
            usedBytes: Number.isFinite(usedBytes) ? usedBytes : 0,
            limitBytes: Number.isFinite(limitBytes) ? limitBytes : 0
          }
        } catch {
          return { usedBytes: 0, limitBytes: 0 }
        }
      }
    },
    dbStorage: {
      getItem: (key) => readScopedStorage(pluginCode, key),
      setItem: (key, value) => localStorage.setItem(scopedStorageKey(pluginCode, key), String(value ?? '')),
      removeItem: (key) => removeScopedStorage(pluginCode, key)
    },
    screenColorPick: async () => {
      const result = await window.toolzen.pickScreenColor()
      // 主进程取色结果。
      return result?.sRGBHex ? { hex: result.sRGBHex } : null
    },
    getPrimaryDisplay: async () => window.toolzen.getPrimaryDisplay(),
    getAllDisplays: async () => window.toolzen.getAllDisplays(),
    getCursorScreenPoint: async () => window.toolzen.getCursorScreenPoint(),
    getDisplayNearestPoint: async (point) => window.toolzen.getDisplayNearestPoint(point),
    getDisplayMatching: async (rect) => window.toolzen.getDisplayMatching(rect),
    screenToDipPoint: async (point) => window.toolzen.screenToDipPoint(point),
    dipToScreenPoint: async (point) => window.toolzen.dipToScreenPoint(point),
    screenToDipRect: async (rect) => window.toolzen.screenToDipRect(rect),
    dipToScreenRect: async (rect) => window.toolzen.dipToScreenRect(rect),
    shellOpenExternal: async (url) => {
      const target = String(url || '').trim()
      // 外链地址。
      if (!/^https?:\/\//i.test(target)) return false
      try {
        return Boolean(await window.toolzen.shellOpenExternal(target))
      } catch {
        return false
      }
    },
    isDarkColors: () => (options.isDarkColors ? options.isDarkColors() : window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false),
    setSubtitle: (text) => {
      const value = String(text ?? '').trim().slice(0, PLUGIN_SUBTITLE_MAX_LENGTH)
      // 收窄后的副标题。
      options.onSubtitleChange?.(value)
    },
    setDetachPayload: (provider) => {
      detachPayloadProvider = typeof provider === 'function' ? provider : null
    },
    getPluginInfo: () => ({
      code: pluginCode,
      name: options.pluginName || pluginCode,
      version: options.pluginVersion || '1.0.0',
      type: options.pluginType || 'remote'
    }),
    getPluginConfig: <T extends Record<string, unknown> = Record<string, unknown>>() => ({ ...(options.pluginConfig || {}) } as T),
    getWindowType: () => options.windowType || (options.closeCurrentPlugin ? 'detach' : 'main'),
    getAppName: async () => String(await window.toolzen?.getAppName?.() || 'ToolZen'),
    getAppVersion: async () => String(await window.toolzen?.getAppVersion?.() || ''),
    // 这几条是「宿主自报家门」，值就是本模块的常量：渲染层与主进程同一个构建产物发出去，
    // 所以不需要过 IPC。这也意味着插件拿到的答案必然与它正在跑的宿主一致，不会自相矛盾。
    getApiLevel: () => HOST_API_LEVEL,
    hasCapability: (name) => hostSupportsCapability(name),
    getCapabilities: () => listHostCapabilities(),
    getPlatform: () => options.getPlatform?.() || window.toolzen?.getPlatform?.() || navigator.platform,
    getStandardPaths: async () => {
      // 老宿主没有这条接口时回一份全空对象，插件据此走降级链，不会炸。
      const empty = { videos: '', downloads: '', desktop: '', documents: '', pictures: '', home: '' }
      if (!window.toolzen?.getStandardPaths) return empty
      try {
        const result = await window.toolzen.getStandardPaths()
        if (!result || typeof result !== 'object') return empty
        const read = (value: unknown) => (typeof value === 'string' ? value : '')
        return {
          videos: read(result.videos),
          downloads: read(result.downloads),
          desktop: read(result.desktop),
          documents: read(result.documents),
          pictures: read(result.pictures),
          home: read(result.home)
        }
      } catch {
        return empty
      }
    },
    isDev: () => Boolean(options.isDev),
    isMacOS: () => /mac/i.test(options.getPlatform?.() || window.toolzen?.getPlatform?.() || navigator.platform),
    isWindows: () => /win/i.test(options.getPlatform?.() || window.toolzen?.getPlatform?.() || navigator.platform),
    isLinux: () => /linux/i.test(options.getPlatform?.() || window.toolzen?.getPlatform?.() || navigator.platform)
  }

  /** 触发一组插件回调并隔离异常。 */
  function emitCallbacks<T extends (...args: never[]) => void>(callbacks: Set<T>, ...args: Parameters<T>): void {
    for (const callback of callbacks) {
      try {
        callback(...args)
      } catch (error) {
        console.error('[plugin:' + pluginCode + '] 插件事件回调异常', error)
      }
    }
  }

  /** 订阅宿主 bridge 的窗口显示和隐藏事件。 */
  function bindBridgeEvents(): void {
    const removeShown = window.toolzen?.onWindowShown?.(() => emitCallbacks(showCallbacks))
    // 主窗口显示事件清理函数。
    const removeHidden = window.toolzen?.onWindowHidden?.(() => emitCallbacks(hideCallbacks))
    // 主窗口隐藏事件清理函数。
    if (removeShown) bridgeCleanupCallbacks.add(removeShown)
    if (removeHidden) bridgeCleanupCallbacks.add(removeHidden)
  }

  /**
   * 订阅宿主的全局快捷键事件。
   *
   * 挂在第一次注册成功之后：没注册过快捷键的插件页不该为了这条订阅多付一份监听。
   */
  function bindShortcutEvents(): void {
    if (removeShortcutTriggerListener || removeShortcutReleasedListener) return
    removeShortcutTriggerListener = window.toolzen?.onPluginShortcutTriggered?.((payload) => {
      const handler = shortcutHandlers.get(String(payload?.accelerator || ''))
      // 这条组合键对应的插件回调。
      if (!handler) return
      try {
        handler()
      } catch (error) {
        console.error('[plugin:' + pluginCode + '] 全局快捷键回调异常', error)
      }
    }) || null
    removeShortcutReleasedListener = window.toolzen?.onPluginShortcutReleased?.((payload) => {
      const accelerator = String(payload?.accelerator || '')
      // 宿主收回的那条组合键。
      if (!shortcutHandlers.delete(accelerator)) return
      console.warn('[plugin:' + pluginCode + '] 全局快捷键已失效：' + accelerator + '（' + String(payload?.reason || '') + '）')
    }) || null
  }

  /*
   * 向宿主报到：本插件实例（这个窗口）已经挂载，可以接收定时任务触发。
   *
   * 必须在任何订阅之前发：主进程触发时不知道插件页有没有挂载，会把「触发时没人在听」的那些
   * 任务在报到后补发过来——报到晚了会漏掉补发的那一批。用可选调用，老宿主没有这个方法。
   * 不加权限门：这只是「我在这儿」的报到，不读也不改用户数据（与 holdSessionReset 同类）。
   */
  void window.toolzen?.ackScheduleReady?.({ pluginCode })

  bindBridgeEvents()

  /**
   * 广播「插件代码已就绪」，幂等：只在第一次真正触发。
   *
   * 幂等是刻意的：`options.pluginReady` 与宿主后续的 `emitReady()` 可能都到，插件的一次性
   * 初始化不该跑两遍（有些插件在就绪回调里发网络请求、建定时器）。
   */
  function emitReady(): void {
    if (pluginReadyEmitted) return
    pluginReadyEmitted = true
    // 用当前快照遍历：回调里再注册 onPluginReady 会走到「已置位→立刻触发」那条路，
    // 不该被这一轮重复触发。
    for (const callback of [...readyCallbacks]) {
      try {
        callback()
      } catch (error) {
        console.error('[plugin:' + pluginCode + '] onPluginReady 回调异常', error)
      }
    }
  }

  /*
   * 上下文创建时若已就绪就立刻广播一次。
   *
   * 放在 bindBridgeEvents() 之后：此刻 api 对象已完整、事件订阅已就位，插件在回调里做的
   * 初始化（订阅、读存储）不会踩到半成品。宿主后续的 emitReady() 走同一个函数，同样幂等。
   */
  if (options.pluginReady) emitReady()

  return {
    api,
    emitReady,
    emitDetach: () => emitCallbacks(detachCallbacks),
    emitTheme: (theme) => {
      currentTheme = theme
      emitCallbacks(themeCallbacks, theme)
    },
    getDetachPayload: () => {
      if (!detachPayloadProvider) return null
      try {
        return sanitizeDetachPayload(detachPayloadProvider())
      } catch (error) {
        console.error('[plugin:' + pluginCode + '] setDetachPayload 回调异常', error)
        return null
      }
    },
    emitEnter: (action) => {
      for (const callback of enterCallbacks) {
        try {
          callback(action)
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onPluginEnter 回调异常', error)
        }
      }
    },
    emitOut: () => {
      for (const callback of outCallbacks) {
        try {
          callback()
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onPluginOut 回调异常', error)
        }
      }
      enterCallbacks.clear()
      outCallbacks.clear()
      detachCallbacks.clear()
      themeCallbacks.clear()
      showCallbacks.clear()
      hideCallbacks.clear()
      // 就绪回调是一次性的：插件都退了，留着它只会在下一次 emitReady（理论上不会再有）时误触发。
      readyCallbacks.clear()
      /*
       * 插件退出了，它挂在主搜索框推送注册表里的 provider 要摘掉。
       *
       * 不摘的话：用户切到别的插件之后，主搜索框每次打字还会调到这个已经死掉的插件回调——
       * 它引用的组件早已卸载，轻则白跑一遍、重则抛异常把整轮搜索打断。这与快捷键、会话持有
       * 是同一类「插件退出必须还回去」的资源，只是宿主不经过 bridgeCleanupCallbacks 管它。
       */
      unregisterMainPush?.()
      unregisterMainPush = null
      /*
       * 插件退出了，它注册的 AI 工具要一起注销。
       *
       * 不注销的后果与上面 mainPush 那条一模一样：插件页已经卸载，可它的工具还挂在注册表里，
       * 下一次**任何**插件发起对话时，宿主会把一个已死插件的工具发给模型；模型一旦调用它，
       * handler 引用的组件早已不在，轻则报错、重则把整轮对话打断。工具跟着插件实例走，这里统一收摊。
       */
      unregisterPluginTools(pluginCode)
      // 插件退出了，它占着的系统快捷键要还回去，别留一条按下去没人接的热键。
      if (shortcutHandlers.size) {
        shortcutHandlers.clear()
        void window.toolzen?.unregisterPluginShortcut?.('')
      }
      removeShortcutTriggerListener?.()
      removeShortcutTriggerListener = null
      removeShortcutReleasedListener?.()
      removeShortcutReleasedListener = null
      for (const cleanup of bridgeCleanupCallbacks) cleanup()
      bridgeCleanupCallbacks.clear()
      detachPayloadProvider = null
      /*
       * 插件退出了，它名下还在跑的网段扫描要一起收掉。
       *
       * 扫描是主进程在等网络，用的是**这个窗口**的连接：插件页被卸载之后已经没有代码
       * 在等结果了，那些连接不该继续朝网段里发。主进程在 webContents 销毁时也兜了一层，
       * 但那条只在窗口关掉时触发——用户切到别的插件时窗口还在，这里才是主要的那道。
       */
      if (activeLanScans.size) {
        const scans = [...activeLanScans.keys()]
        activeLanScans.clear()
        for (const scanRequestId of scans) {
          try {
            void window.toolzen?.cancelLanScan?.({ requestId: scanRequestId, pluginCode } as { requestId: string })
          } catch {
            // 取消不出去就算了：主进程那边仍会随窗口销毁兜底。
          }
        }
      }
      // 插件退出了，它占着的会话持有要还回去。
      // 不还的话：插件 A hold 之后用户切到插件 B，主窗口那个 webContents 是复用的，
      // 持有会一直挂在上面，会话从此再也不重置——只能重启客户端。
      if (sessionHoldToken) {
        releaseSessionHold(sessionHoldToken)
        sessionHoldToken = null
        options.onSessionHoldChange?.()
      }
    }
  }
}
