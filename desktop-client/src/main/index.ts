import { app, BrowserWindow, Menu, Notification, Tray, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, net, session, shell, systemPreferences, webContents, type DesktopCapturerSource, type Display, type NativeImage, type Rectangle, type Session as PluginSession, type WebContents } from 'electron'
// 宿主能力级别：商店请求要带上去，服务端据此标注「需升级客户端」的插件。
// 与渲染层共用同一份定义（shared/），避免两处不一致。
import { HOST_API_LEVEL } from '../shared/pluginCapabilities'
import { normalizePluginFileExtensions } from '../shared/pluginFileRules'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { screen } from 'electron'
import { nativeTheme } from 'electron'
import { createServer as createHttpServer } from 'node:http'
import { spawn } from 'node:child_process'
import { chmodSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, watch, writeFileSync, type FSWatcher, type Stats } from 'node:fs'
import { hostname, networkInterfaces, tmpdir } from 'node:os'
import { open, readdir, writeFile, type FileHandle } from 'node:fs/promises'
import { createSocket, type Socket as DgramSocket } from 'node:dgram'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  buildDevPluginEntryUrl,
  ensureDevPluginServer,
  getDevPluginServerPort,
  removeDevPluginRoot,
  resolveDevPluginIconUrl,
  setDevPluginRoots
} from './devPluginServer'
import { setDevPluginChangeHandler, stopDevPluginWatcher, syncDevPluginWatchers } from './devPluginWatcher'
import { cacheInstalledPluginIcon, downloadInstalledPluginAssets, findInstalledPluginAssets, hasInstalledPluginAssets, initializeInstalledPluginAssets, registerInstalledPluginScheme, removeInstalledPluginAssets, resolveInstalledPluginFile } from './installedPluginAssets'

registerInstalledPluginScheme()
// 本地插件协议必须在 app ready 前声明，磁盘入口才能加载 ESM 与相对资源。
import { createWebDavBackupArchive, downloadWebDavBackup, listWebDavBackups, readWebDavBackupArchive, testWebDavConnection, uploadWebDavBackup, type WebDavConnectionSettings } from './webdavBackup'
import {
  chunkIconSources,
  cacheApplicationIcon,
  extractApplicationIcons,
  getApplicationIconCacheKey,
  iconExtractionBatchSize,
  initializeApplicationIconCache,
  readCachedApplicationIcon,
  type ApplicationIconSource
} from './appIcons'
// Linux 上用 xdg-desktop-portal 注册全局快捷键：X11 后端下 globalShortcut 依赖窗口焦点，主窗体一藏就失灵。
import { PortalShortcutBinding, isSamePortalTrigger, portalTriggerFromGtk, portalTriggerToGtk, shouldUsePortalShortcut, toPortalTrigger } from './portalShortcut'
// 子进程收尾：Windows 上必须杀进程树，child.kill() 会留下孤儿 PowerShell。
import { killProcessTree } from './childProcess'
/*
 * IPv4 网段扫描与网卡枚举。
 *
 * findDefaultRouteAddress 也在这里，本文件的 listLocalAddresses 用的就是它——两处都要
 * 「路由器在哪块网卡上」这一个判断，各写一份迟早会漂：「默认网卡」在插件界面上是一个标，
 * 在两个接口里必须指的是同一条。
 */
import { cancelLanScan, cancelLanScansForSender, findDefaultRouteAddress, listLanInterfaces, startLanScan } from './lanScan'
/*
 * 定时任务引擎。与 lanScan 同一路数：cron 解析、下一次触发时间、申请校验都是纯逻辑，
 * 单独成模块才能被烟测直接 import 验，不必为一个断言把整个主进程拉起来。
 */
import { applyRunResult, computeNextRun, normalizeScheduleRecord, validateScheduleRequest, type PluginScheduleRecord } from './pluginSchedule'
/*
 * 端口与进程。与 lanScan 同一路数：枚举与结束都不依赖 Electron（只调系统命令），
 * 单独成模块才能被烟测直接 import 验——这里最容易出错的恰恰是平台分支与参数收窄。
 */
import { killPortProcess, listListeningPorts, normalizeKillRequest } from './portScan'
/*
 * 输入模拟。原生模块（nut-js）在模块内部**按需加载**，不在顶层 import——它万一在某个平台上
 * 加载失败，不该把搜索、剪贴板这些毫无关系的主线功能一起带崩。
 *
 * 这里只拿它的公开函数与一个注入点（写文件到剪贴板），焦点捕获与交还的细节都留在模块里。
 */
/*
 * 插件文档型数据库。与 portScan / pluginSchedule 同一路数：纯逻辑、不碰 Electron，
 * 烟测能直接 import 跑真文件系统——这一层最容易写错的就是路径拼接与 _rev 冲突。
 */
import {
  bulkWriteDocuments as bulkWritePluginDocuments,
  listDocuments as listPluginDocuments,
  MAX_PLUGIN_STORAGE_BYTES,
  measureStorage as measurePluginStorage,
  postAttachment as postPluginAttachment,
  putDocument as putPluginDocument,
  readAttachment as readPluginAttachment,
  readAttachmentType as readPluginAttachmentType,
  readDocument as readPluginDocument,
  removeAttachment as removePluginAttachment,
  removeDocument as removePluginDocument
} from './pluginDb'
import {
  captureForegroundWindowForPaste,
  clickMouse,
  isInputSimulationAvailable,
  moveMouse,
  pasteFiles,
  pasteImage,
  pasteText,
  setClipboardFileWriter,
  startFileDrag,
  tapKey,
  typeText,
  type MouseAction
} from './inputSimulateHost'
/*
 * 二维码只取 qrcode 的两条深路径，不走它的主入口。
 *
 * 主入口（qrcode/lib/index.js → server.js）会连带 require 浏览器 canvas 渲染器与文件写盘分支，
 * 主进程里既用不到、又会在打包时把无关代码一起拉进来。核心编码 + PNG 渲染这两条就够。
 */
import * as qrCodeCore from 'qrcode/lib/core/qrcode'
import * as qrCodePng from 'qrcode/lib/renderer/png'

const toolZenUserDataPath = process.env.TOOLZEN_USER_DATA_PATH || join(app.getPath('appData'), 'ToolZen')
// ToolZen 当前用户数据目录；冒烟用环境变量指到隔离目录——下面这句 setPath 会盖掉 Chromium 的
// --user-data-dir，不给出口的话冒烟读写的就是用户真实那份（缓存、快捷键状态全在里面）。
app.setName('ToolZen')
app.setPath('userData', toolZenUserDataPath)
mkdirSync(toolZenUserDataPath, { recursive: true })

/**
 * 让 WebRTC 交出**真实局域网 IP 候选**，而不是 mDNS 混淆名。
 *
 * Chromium 默认开启 `WebRtcHideLocalIpsWithMdns`：SDP 里出现的是 `a2687d3a-….local`
 * 这种随机主机名而非 `192.168.x.x`。桌面浏览器上这是隐私保护，但插件的局域网直连
 * （WebRTC DataChannel 点对点传文件）会因此踩两个坑：
 *   1. 对端要靠多播 DNS 解析那个 .local 名，而企业 WiFi、访客网络、部分路由器**屏蔽多播**，
 *      解析不了 → ICE 一个候选都配不上 → 连接直接失败，且失败原因对用户完全不可读；
 *   2. 插件想提示「确认两台电脑在同一网段」时，SDP 里根本没有可展示的地址。
 *
 * 关掉它不影响走公网的 WebRTC：那类场景本来就用 STUN 拿 srflx 候选，与本地候选无关。
 *
 * 必须在 app ready **之前**追加：Chromium 只在初始化网络栈时读一次命令行开关，
 * 放到 whenReady 里就来不及了。用 getSwitchValue 读回已有值再拼，避免覆盖别的开关。
 */
{
  const existing = app.commandLine.getSwitchValue('disable-features')
  // 已经关过就不要重复追加（重复的 feature 名虽然无害，但会让命令行越来越长）。
  const disabled = existing.split(',').map((item) => item.trim()).filter(Boolean)
  if (!disabled.includes('WebRtcHideLocalIpsWithMdns')) {
    app.commandLine.appendSwitch('disable-features', [...disabled, 'WebRtcHideLocalIpsWithMdns'].join(','))
  }
}

/**
 * 判断用户是否在命令行上显式传过 `--ozone-platform`。
 *
 * **不能看 `app.commandLine.getSwitchValue`。** Chromium 在 C++ 侧有个
 * `ui::SetOzonePlatformForLinuxIfNeeded()`（由 Electron 的 `ElectronMainDelegate::PreSandboxStartup`
 * 调用），它在 **JS 跑起来之前**就按 `XDG_SESSION_TYPE` / `WAYLAND_DISPLAY` 把
 * `--ozone-platform=wayland` 追加进命令行。于是 Wayland 会话里 `getSwitchValue('ozone-platform')`
 * 恒为 `'wayland'`，**哪怕用户一个字都没传**——「用户没指定」永远判不出来。
 * 只有 `process.argv` 里出现过才算数。`--ozone-platform=x11` 与 `--ozone-platform x11` 都要认。
 */
function hasExplicitOzonePlatformSwitch(argv: string[]): boolean {
  return argv.some((arg) => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='))
}

/**
 * 判断当前是不是 Wayland 会话。
 *
 * 优先看 `XDG_SESSION_TYPE`；它缺失时（老会话、某些登录管理器）退回看 `WAYLAND_DISPLAY`。
 * 明确是 `x11` 时一律返回 false——X11 会话本来就在 X11 上，不需要折腾。
 */
function isWaylandSession(options: { sessionType: string; waylandDisplay: string }): boolean {
  const sessionType = options.sessionType.trim().toLowerCase()
  if (sessionType === 'x11') return false
  if (sessionType === 'wayland') return true
  return Boolean(options.waylandDisplay.trim())
}

/**
 * 决定要不要在启动前带上 `--ozone-platform=x11` **重新拉起自己**。纯函数，便于烟测直接验。
 *
 * **这是「Ubuntu 上悬浮球不置顶 + 拖不动」的根因修复。**
 *
 * Wayland 出于安全设计有两处硬限制，而这个应用的悬浮球全踩在上面：
 *   - **不置顶**：Chromium 的 Wayland 后端里 `SetZOrderLevel()` 是空操作，
 *     源码里带着 `TODO(crbug.com/374244479): Linux/Wayland doesn't support zorder level.`，
 *     它只把值存进成员变量，从不通知合成器。于是 `setAlwaysOnTop` 完全无效。
 *   - **拖不动**：`screen.getCursorScreenPoint()` 与 `win.setBounds()` 在 Wayland 上都不支持
 *     （electron.d.ts 逐条标着 `Not supported on Wayland (Linux)`）。位移恒为 0，
 *     永远越不过 FLOAT_BALL_DRAG_THRESHOLD（4px），每次拖动都被判成单击。
 *
 * **为什么必须「重启」而不是 `app.commandLine.appendSwitch`：**
 * ozone 平台在 C++ 的 `PreSandboxStartup()` 阶段就已选定，**早于任何 JS**，
 * JS 里补开关根本来不及；更糟的是那个开关会**被子进程继承**，于是浏览器进程留在 Wayland、
 * 渲染进程跑到 X11，两边对不上，**一个窗口都建不出来**（实测：主窗体与悬浮球一起消失）。
 * 唯一可靠的办法是在启动前就把参数放进命令行——所以这里用 `app.relaunch` 重新拉起。
 *
 * 实测（Electron 43.4.1 / Ubuntu 26.04，同一份代码）：
 *   Wayland：native handle `0x1`（假句柄），`getCursorScreenPoint()` → `{x:0,y:0}`
 *   X11    ：native handle `0x600004`，    `getCursorScreenPoint()` → `{x:953,y:516}`
 * 且 X11 下悬浮球始终压在普通窗口之上（连对方也 setAlwaysOnTop 时仍在上面）。
 *
 * 几个必须守住的边界见下面各条注释。
 */
function resolveOzoneRelaunch(options: {
  platform: string
  display: string
  sessionType: string
  waylandDisplay: string
  argv: string[]
  appImagePath: string
  execPath: string
  packaged: boolean
  smoke: boolean
}): { execPath: string; args: string[] } | null {
  // 只管 Linux：Windows / macOS 没有这套平台分歧。
  if (options.platform !== 'linux') return null
  /*
   * 只对打包版生效。
   *
   * 开发态是 electron-vite 拉起来的子进程，重启一次就脱离它，主进程热重载随之失效；
   * 而这条路径没法在非 Linux 上验，宁可不做。开发时想验这个行为，自己带上
   * `--ozone-platform=x11` 启动即可。
   */
  if (!options.packaged) return null
  /*
   * 烟测下不能重启。
   *
   * Electron 的 Linux relauncher 会把新进程的 stdout/stderr 都接到 `/dev/null`
   * （relauncher_linux.cc 里显式 `fds_to_remap` 到 STDERR_FILENO / STDOUT_FILENO），
   * 而烟测正是靠读 stdout 里的状态行取结果——重启一次状态行就永远等不到了。
   */
  if (options.smoke) return null
  // 用户在命令行显式指定过就原样尊重，一个字都不加（含显式要 wayland 的情况）。
  if (hasExplicitOzonePlatformSwitch(options.argv)) return null
  // 不是 Wayland 会话就不用切：X11 会话本来就在 X11 上，白重启一次。
  if (!isWaylandSession(options)) return null
  // 没有 X 服务（纯 Wayland、没装 XWayland）不能切：切过去连窗口都建不出来，比不置顶更糟。
  if (!options.display.trim()) return null
  /*
   * AppImage 的 execPath 指向临时挂载点（`/tmp/.mount_ToolZenXXXX/...`），
   * 而 relauncher 是**等父进程退出之后**才拉起新实例的——那时挂载点已经没了，重启必然失败。
   * 真实文件路径只在 APPIMAGE 环境变量里（与本文件 resolveAutoLaunchExecutablePath 同一件事）。
   * 相对路径不可信，退回 execPath。
   */
  const appImagePath = options.appImagePath.trim()
  const execPath = appImagePath && isAbsolute(appImagePath) ? appImagePath : options.execPath
  // 参数照抄原有那些（别丢掉 --user-data-dir 之类），末尾追加平台开关。
  // 追加之后子进程 argv 里就带上了它，hasExplicitOzonePlatformSwitch 会拦住二次重启，不会死循环。
  return { execPath, args: [...options.argv.slice(1), '--ozone-platform=x11'] }
}

/*
 * 判定要重启就立刻重启：必须赶在 app ready、窗口建出来之前，否则白建一轮窗口再退，
 * 用户会看到闪一下。这里只登记重启并退出，由 Electron 的 relauncher 等本进程退干净再拉起新实例。
 */
{
  const ozoneRelaunch = resolveOzoneRelaunch({
    platform: process.platform,
    display: process.env.DISPLAY || '',
    sessionType: process.env.XDG_SESSION_TYPE || '',
    waylandDisplay: process.env.WAYLAND_DISPLAY || '',
    argv: process.argv,
    appImagePath: process.env.APPIMAGE || '',
    execPath: process.execPath,
    packaged: app.isPackaged,
    smoke: process.env.TOOLZEN_SMOKE === '1'
  })
  if (ozoneRelaunch) {
    app.relaunch(ozoneRelaunch)
    app.exit(0)
  }
}

/**
 * 需要从系统任务栏隐藏的窗口在 Linux 上该用的 `type` 值；其它平台返回 undefined（不插手）。
 *
 * `skipTaskbar` 在 Linux 上是空操作：Electron 的 `NativeWindowViews::SetSkipTaskbar`
 * 整个函数体包在 `#if BUILDFLAG(IS_WIN)` 里，Linux 下调它什么都不做（electron.d.ts 也把
 * `skipTaskbar` 标成 `@platform darwin,win32`）。X11 下真正决定任务栏去留的是
 * `_NET_WM_STATE_SKIP_TASKBAR`，而 Chromium 只在窗口**不可激活**（`focusable: false`）时
 * 才顺手补上这个状态。主窗体与各覆盖层都必须能拿焦点，于是它们就稳稳地留在任务栏上
 * ——Windows 与 macOS 没有这个问题。
 *
 * 取值必须是 `utility`，不是直觉上的 `toolbar`。
 *
 * mutter 的 `meta_window_recalc_skip_features` 对 TOOLBAR / UTILITY / DOCK / MENU 一样强制
 * `skip_taskbar = TRUE`，所以单看「进不进任务栏」，toolbar 与 utility 没有区别，这也正是
 * 这轮之前选 toolbar 的原因。区别在 `_NET_WM_ALLOWED_ACTIONS`：mutter 给 TOOLBAR 报的集合里
 * **没有 `_NET_WM_ACTION_MOVE`**（实测 Ubuntu 26.04 / mutter，X11：
 * TOOLBAR = CHANGE_DESKTOP, ABOVE, BELOW），而 Chromium 的原生拖动区
 * （`-webkit-app-region: drag`）就是靠 `_NET_WM_MOVERESIZE` 走这条 action 的。窗口类型一旦
 * 是 toolbar，主窗体标题栏从此彻底拖不动，且**不报任何错**——XTest 实测按住标题栏拖 300px，
 * 普通窗口 `(100,100) → (375,284)`，同一份代码换成 toolbar 则停在 `(700,100)` 一动不动。
 * UTILITY 的集合里 MOVE / RESIZE / CLOSE 都在，同时照样带 SKIP_TASKBAR + SKIP_PAGER，
 * 「不进任务栏」与「拖得动」只有 utility 能同时满足。
 *
 * `type` 不影响聚焦：这两个类型都只在「映射那一刻」不被自动聚焦（window_state_on_map 里
 * `*takes_focus = FALSE`），应用随后显式 `focus()` 走的是 meta_window_focus，不受这条限制。
 * 实测（Ubuntu 26.04 / mutter，X11）：utility + focusable: true 的窗口反复 hide/show 后
 * 仍能 isFocused、`document.hasFocus()` 为真，键盘输入照常进得去输入框，且照样排在
 * 普通窗口之上。
 *
 * 代价是这类窗口会一并离开 Alt+Tab（GNOME 的 altTab.js 与 Ubuntu Dock 的
 * getInterestingWindows 都按 `!w.skip_taskbar` 过滤）。这是 toolbar 时期就有的行为，
 * 这轮没有改变它；对不参与 Alt+Tab 的主窗体、悬浮球、覆盖层正合适。
 *
 * 只认 linux：Windows 的主窗体靠 `skipTaskbar` 就够了，而给它加 `type`
 * 会顺手打上 WS_EX_TOOLWINDOW、把它从 Alt+Tab 里也摘掉——那是另一处行为变更，
 * 不该在这轮里顺手改掉。macOS 主窗体使用自己的面板类型，在 createWindow 中设置。
 */
function resolveTaskbarHiddenWindowType(platform: string): string | undefined {
  return platform === 'linux' ? 'utility' : undefined
}

/**
 * 悬浮球窗口的类型，**Windows 与 Linux 都要一个真值**。
 *
 * 不能用上面那个 resolveTaskbarHiddenWindowType：它刻意在 Windows 返回 undefined
 * （给主窗体用，主窗体需要留在 Alt+Tab 里）。悬浮球恰好相反——它本就不该出现在
 * 任务栏与 Alt+Tab 里，这是它的设计目标，不是顺带的副作用。
 *
 * **Windows 上的坑（实测）**：`skipTaskbar` 是 ITaskbarList::DeleteTab，只是「一次性把
 * 按钮摘掉」，不是窗口样式；而右键菜单要借焦点（setFocusable(true) + focus()，见
 * showFloatBallMenu），改完扩展样式再激活窗口，shell 会重新评估这个 HWND——顶层、
 * 无 owner、可激活，于是当场补一个任务栏按钮出来，菜单关掉它也不走。
 * 实测各取值的 GWL_EXSTYLE：
 *   type: undefined → 0x8000100（无 WS_EX_TOOLWINDOW，会被补按钮）
 *   type: 'toolbar' → 0x8000180（有 WS_EX_TOOLWINDOW=0x80，shell 从此不考虑它）
 *   type: 'utility' → 0x8000100（Windows 不认这个值）
 * 所以 Windows 必须传 'toolbar'；它是持久样式位，比事后补一刀可靠。
 */
function resolveFloatBallWindowType(platform: string): string {
  if (platform === 'win32') return 'toolbar'
  return resolveTaskbarHiddenWindowType(platform) || 'utility'
}

type UserRecord = { id: number; username: string; nickname: string; email?: string; avatar?: string; /** 服务端角色。个人中心据此决定显示「申请插件开发者」还是「开发者专区」。 */ role?: UserRole; createdAt: string; lastLoginAt?: string }
// 服务端账号的本地缓存。账号与密码由服务端权威保管，这里只留展示用的资料，绝不存任何凭据。
type UserRole = 'user' | 'developer' | 'admin' | 'founder'
type ServerUserProfile = { id: number; username: string; nickname: string; email?: string | null; avatar?: string | null; role?: string | null; isDeveloper?: boolean; lastLoginTime?: string | null }
type UserProfile = { id: number; username: string; nickname: string; email?: string; avatar?: string; /** 稳定的头像来源地址；显示地址可能是本地缓存的 data URL，比对换没换头像要看这个。 */ avatarSource?: string; role: UserRole; /** 实际生效的开发者权限；管理员与创始人天然包含。 */ isDeveloper: boolean }
type PluginClipboardRule = { name: string; pattern: string; example: string; action: string; matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color' | 'image' | 'file'; /** 文件规则可选的扩展名列表，含点且忽略大小写。 */ extensions?: string[]; regex?: string; regexFlags?: string }
type PluginFeatureCmd = string | { type: 'regex'; match: string; flags?: string } | { type: 'over'; minLength?: number; maxLength?: number } | { type: 'img' } | { type: 'file'; /** 仅接收指定扩展名的文件，配置后排除目录。 */ extensions?: string[] }
type PluginFeatureItem = { name: string; description: string; code?: string; cmds?: PluginFeatureCmd[] }
type PluginRecord = { id: number; name: string; code: string; description: string; keywords: string[]; enabled: boolean; pluginType?: 'builtin' | 'local' | 'remote'; entry?: string; /** 商店原始入口，仅下载、更新和修复时使用。 */ remoteEntry?: string; icon?: string; version?: string; author?: string; permissions?: string[]; /** 宿主 API 级别下限；0 / 缺省表示不挑宿主。 */ minApiLevel?: number; /** 硬依赖的宿主能力：老客户端据此拒绝打开。 */ requires?: string[]; /** 可选能力：缺了只降级，不拦截加载。 */ optional?: string[]; config?: Record<string, string | number | boolean>; tone?: string; clipboardRules?: PluginClipboardRule[]; features?: PluginFeatureItem[]; /**
   * 插件在运行期通过 `setFeature` 增删的搜索入口。
   *
   * **与 `features` 分开存**，不合并：`features` 来自 manifest / 商店，是插件的「出厂声明」，
   * 每次从服务端同步插件表时会被整体重写；动态功能是用户在本地跑出来的状态，合并进同一个
   * 数组会在下一次 sync 时被冲掉。分开存之后，同步只动 `features`，动态功能原地保留。
   *
   * 卸载 / 停用插件时由主进程清空——留着一份「插件已经没了、入口还在」的记录，搜索时会
   * 命中一个打不开的入口。
   */
  dynamicFeatures?: PluginFeatureItem[]; /** 官方标记；仅 builtin 插件随客户端交付且不可卸载。 */ official?: boolean }
type LocalApplication = { id: string; name: string; path: string; keywords: string; icon?: string; targetPath?: string; iconPath?: string; /** 快捷方式登记的启动参数；同一个 exe 的不同入口（如 OneNote 与便笺）只能靠它区分。 */ shortcutArgs?: string; launchCommand?: string; launchArgs?: string[] }
type ApplicationLaunchPayload = { path: string; launchCommand?: string; launchArgs?: string[] }
type WindowsSystemToolDefinition = { name: string; command: string; args?: string[]; keywords: string[] }
type ShortcutApplicationDetails = { targetPath: string; iconPath: string; /** 图标序号；负值是「按资源 ID 取」的 Windows 约定，不能当成普通下标丢掉。 */ iconIndex: number; /** 快捷方式的启动参数；同一个 exe 靠它区分出不同的应用入口。 */ args: string; /** 快捷方式的工作目录，用于把相对图标路径还原成绝对路径。 */ workingDirectory: string; /** Linux .desktop 展示名称。 */ displayName?: string; /** Linux .desktop 的实际启动命令。 */ launchCommand?: string; /** Linux .desktop 的启动参数。 */ launchArgs?: string[] }
/** 扫描阶段的应用；iconIndex 只在主进程内部用于定位图标，不必发给渲染层。 */
type ScannedApplication = Omit<LocalApplication, 'id' | 'icon'> & { iconIndex: number }
/** 完成图标解析后的应用。iconIndex 一路保留到后台补齐：补齐时若退回 0，
 *  算出的缓存键会和扫描时对不上，图标就永远补不回界面。 */
type ResolvedApplication = ScannedApplication & { id: string; icon?: string; /** 图标缓存键，供渲染层把后台补齐的图标对上号。 */ iconKey: string }
type OperationLog = { id: number; type: string; target: string; detail: string; createdAt: string }
type SearchHistoryRecord = { id: number; keyword: string; resultType: string; title: string; description: string; createdAt: string }
type LauncherItemType = 'app' | 'plugin' | 'history'
type RecentLauncherType = 'app' | 'plugin'
type RecentLauncherRecord = { id: number; itemKey: string; itemType: RecentLauncherType; title: string; description: string; icon?: string; applicationPath?: string; targetPath?: string; applicationLaunchCommand?: string; applicationLaunchArgs?: string[]; pluginCode?: string; lastUsedAt: string }
type RecentLauncherPayload = Omit<RecentLauncherRecord, 'id' | 'lastUsedAt'>
type PinnedLauncherRecord = { id: number; userId: number; itemKey: string; itemType: LauncherItemType; title: string; description: string; icon?: string; keyword?: string; applicationPath?: string; targetPath?: string; applicationLaunchCommand?: string; applicationLaunchArgs?: string[]; createdAt: string }
type PinnedLauncherPayload = Omit<PinnedLauncherRecord, 'id' | 'userId' | 'createdAt'>
type Settings = { shortcut: string; /** 取色面板的全局取色快捷键（Electron Accelerator）；空串表示没设。 */ colorPickerShortcut: string; theme: 'light' | 'dark' | 'system'; /** 独立窗口自绘标题栏的风格；缺失或非法时按本机平台补默认。 */ titleBarStyle: 'mac' | 'win'; /** 主界面启动项的排布方式：grid 为多列图标网格，list 为单列列表。 */ launcherLayout: 'grid' | 'list'; searchHistoryEnabled: boolean; maxSearchHistory: number; opacity: number; sessionResetSeconds: number; autoLaunch: boolean; autoUpdate: boolean; /** 是否显示桌面悬浮球。 */ floatBallEnabled: boolean; /** 启动时是否自动打开悬浮球。 */ floatBallAutoStart: boolean; apiBaseUrl: string; syncEnabled: boolean; serverToken: string; webdavUrl: string; webdavUsername: string; webdavPassword: string; webdavRemotePath: string }
type AppData = { users: UserRecord[]; currentUserId: number | null; plugins: PluginRecord[]; devPlugins: DevPluginRecord[]; logs: OperationLog[]; searchHistory: SearchHistoryRecord[]; recentLaunchers: RecentLauncherRecord[]; pinnedLaunchers: PinnedLauncherRecord[]; settings: Settings; /** 插件申请的定时任务；跟着本地数据一起持久化，客户端重启后仍然生效。 */ pluginSchedules: PluginScheduleRecord[] }
/**
 * 本地调试插件的登记信息。
 *
 * 只记「插件目录在哪」，不记入口 URL：托管端口每次启动都不同（listen(0)），
 * 存下来的 URL 重启后必然失效。运行时的 entry 由 applyDevPlugins 按当前端口现拼。
 */
type DevPluginRecord = { code: string; name: string; directory: string; /** 包内入口相对路径，如 index.js。 */ entryFile: string; version: string; description: string; icon?: string; keywords: string[]; permissions: string[]; config: Record<string, string | number | boolean>; /** 剪贴板自动识别规则；与商店插件同一份清单字段，别再让本地调试这条路漏掉。 */ clipboardRules: PluginClipboardRule[]; /** 功能点与触发指令（features[].cmds）。 */ features: PluginFeatureItem[]; /** 重载序号，每次重新登记递增；拼进入口 URL 用来击穿浏览器的模块缓存。 */ revision: number; addedAt: string }
/** 开发者专区展示的调试插件状态。 */
type DevPluginStatus = DevPluginRecord & { /** 目录是否还在；被移走或删掉时为 false。 */ available: boolean; entryUrl: string }
/** 服务端返回的插件开发者申请记录。 */
type DeveloperApplicationRecord = { id: number; userId: number; plan: string; contactType: 'qq' | 'wechat' | 'phone'; contact: string; status: 'pending' | 'approved' | 'rejected'; reviewNote: string | null; reviewedBy: number | null; reviewedByName: string | null; reviewedAt: string | null; createdAt: string }
/** 服务端返回的反馈对话记录（工单里的一条气泡）。 */
type FeedbackReplyRecord = { id: number; feedbackId: number; authorId: number; authorName: string; authorAvatar: string | null; isStaff: boolean; content: string; attachments: string[]; createdAt: string }
/** 服务端返回的反馈工单。 */
type FeedbackTicketRecord = { id: number; userId: number; type: string; title: string; content: string; attachments: string[]; appVersion: string; platform: string; arch: string; status: string; userUnread: boolean; adminUnread: boolean; replyCount: number; lastReplyAt: string | null; createdAt: string; updatedAt: string }
/** 带完整对话的反馈工单。 */
type FeedbackTicketDetail = FeedbackTicketRecord & { replies: FeedbackReplyRecord[] }
/** 反馈接口统一返回「这一条 / 这一批」加上当前账号的未读总数。 */
type FeedbackDetailPayload = { item: FeedbackTicketDetail; unread: number }
type ServerResponse<T> = { code: number; message: string; data: T }
type PluginManifest = { name: string; code: string; description?: string; keywords?: string[]; entry?: string; /** 商店原始入口，仅下载、更新和修复时使用。 */ remoteEntry?: string; icon?: string; version?: string; author?: string; permissions?: string[]; config?: Record<string, string | number | boolean>; clipboardRules?: unknown[]; features?: unknown[] }
type RendererSmokeStatus = { prefersReducedMotion: boolean; applicationImageCount: number; applicationLetterIconCount: number; qqImageCount: number; qqLetterIconCount: number; iconTitleWhiteSpace: string; launcherTitleWhiteSpace: string; navigationControlCount: number; profileButtonCount: number; profileButtonIsCircular: boolean; profileOpensSettings: boolean; launcherSearchFocusRestored: boolean; shortcutRerecordCtrlSpace: boolean; shortcutRecordingResetAfterViewChange: boolean; webDavUrlInputPresent: boolean; webDavRemotePathDefault: boolean; webDavTestButtonPresent: boolean; webDavBackupButtonPresent: boolean; webDavBackupSelectPresent: boolean; webDavRefreshButtonPresent: boolean; webDavRestoreButtonPresent: boolean; legacySyncButtonsAbsent: boolean; bodyFontSize: number; searchInputFontSize: number; searchBoxHeight: number; recentTileCount: number; recentTitles: string[]; recentToggleVisible: boolean; recentToggleText: string; recentInitiallyExpanded: boolean; recentCollapsedHeight: number; recentScrollHeight: number; recentFirstRowHeight: number; recentTileWidth: number; recentIconWidth: number; recentColumnGap: number; recentHeightTransitionSmooth: boolean; recentExpanded: boolean; recentExpandedHeight: number; recentExpandedScrollHeight: number; recentCollapseText: string; recentCollapsedAfterToggle: boolean; launcherLayoutSelectPresent: boolean; launcherLayoutDefaultsToGrid: boolean; listLayoutApplied: boolean; listLayoutColumnCount: number; listLayoutRowHeight: number; listLayoutRowWidth: number; listLayoutGridWidth: number; listLayoutIconLeftOfLabel: boolean; listLayoutDetailText: string; listLayoutDetailRightOfLabel: boolean; listLayoutDetailRightInset: number; gridLayoutDetailAbsent: boolean; listLayoutCollapsedHeight: number; listLayoutRowGap: number; listLayoutCollapsedRows: number; listLayoutToggleVisible: boolean; listLayoutExpandedHeight: number; listLayoutExpandedRows: number; listLayoutExpandedScrollHeight: number; listLayoutScrollableWhenExpanded: boolean; listLayoutScrollbarGutter: number; layoutRestoredToGrid: boolean; gridLayoutRowHeight: number; gridLayoutColumnCount: number } & PersonalCenterSmokeStatus

type PersonalCenterSmokeStatus = { personalCenterFillsWorkspace: boolean; personalCenterHasNoModalOverlay: boolean; personalCenterScrollable: boolean; personalCenterHeightTransitionSmooth: boolean; personalCenterOffsetLeft: number; personalCenterOffsetTop: number; personalCenterWidthDelta: number; personalCenterHeightDelta: number; settingsAccountDefaultVisible: boolean; accountPanelSingleColumn: boolean; accountSectionCount: number; accountSectionsDoNotOverlap: boolean; settingsSidebarNavigationWorks: boolean; settingsControlTypesGrouped: boolean; settingsToggleHeightsUniform: boolean; settingsSystemThemeFollowsOs: boolean; settingsUpdateEntryDotVisible: boolean; settingsUpdateCheckDotVisible: boolean; manualUpdateConfirmVisible: boolean; manualUpdateConfirmHasDetails: boolean; updateConfirmOpenBeforeLeaving: boolean; updateConfirmClosedAfterLeaving: boolean; updateConfirmAbsentOnReopen: boolean; availableWindowHeight: number; settingsWindowHeight: number; adaptiveWindowHeight: number; launcherSearchFocusRestored: boolean }
type WindowHeightPayload = { height: number; minimumHeight?: number; animate?: boolean; durationMs?: number }
type MainWindowShowOptions = { followCursorDisplay?: boolean; inspectClipboard?: boolean }
type PluginWindowOpenPayload = { pluginCode?: unknown; title?: unknown; featureCode?: unknown; initialText?: unknown; initialOutput?: unknown; width?: unknown; height?: unknown; /** 分离时要不要把正在跑的那条流一起交过去。 */ handoff?: unknown }
type PluginWindowContext = { pluginCode: string; pluginName: string; /** 插件记录的图标：字符图标、http(s) 图片地址，或包内相对路径解析出来的地址。 */ icon?: string; pluginType: 'builtin' | 'local' | 'remote'; entry?: string; version?: string; config: Record<string, string | number | boolean>; permissions: string[]; featureCode: string; initialText: string; initialOutput: string; title: string; theme: 'light' | 'dark' | 'system'; /** 窗口形态：独立插件窗口为 'detach'，置顶悬浮窗为 'float'；缺省即主窗体。 */ windowType?: 'detach' | 'float'; /** 要接续的那条流；用掉之后置空，窗口重载不该再挂一次。 */ handoff?: PluginStreamHandoff | null }
type PluginDialogFilter = { name?: unknown; extensions?: unknown }
type PluginOpenDialogOptions = { title?: unknown; defaultPath?: unknown; buttonLabel?: unknown; filters?: unknown; properties?: unknown }
type PluginSaveDialogOptions = { title?: unknown; defaultPath?: unknown; buttonLabel?: unknown; filters?: unknown }
type PluginScreenPoint = { x: number; y: number }
type PluginScreenRect = { x: number; y: number; width: number; height: number }
type ResolvedPluginWindowRequest = { context: PluginWindowContext; width: number; height: number }
type PluginWindowState = { maximized: boolean }
type AccountWindowView = 'account' | 'developer' | 'feedback' | 'donation' | 'settings'
type AccountWindowState = { open: boolean; maximized: boolean }
/** 打赏配置：后台「系统设置 - 打赏」下发，收款码给的是图床外链而不是图片本身。 */
type DonationConfig = { enabled: boolean; alipayQr: string; wechatQr: string }
type AppDataChangeReason = 'settings' | 'auth' | 'profile' | 'import' | 'restore'
type AppReleaseInfo = { id: number; version: string; notes: string; platform: string; arch: string; fileName: string; sizeBytes: number; sha256: string; status: 'draft' | 'published'; downloadUrl: string | null; publishedAt: string | null }
/**
 * 服务端在版本信息上追加的最低支持门槛（可选）。
 *
 * 老服务端不回这几个字段 → 全部 undefined → 一律判为「不需要升级」。
 * 这与服务端那边「客户端没报身份就不判」是同一个方向：把「没说」当「没事」，绝不误伤。
 */
type AppSupportThresholds = {
  minSupportedApiLevel?: number
  minSupportedVersion?: string
  upgradeRequired?: boolean
  upgradeReason?: string
}
type AppReleaseWithThresholds = AppReleaseInfo & AppSupportThresholds
type UpdateCheckResult = { currentVersion: string; latestVersion: string | null; updateAvailable: boolean; notes: string; sizeBytes: number; sha256: string; downloadUrl: string | null; publishedAt: string | null; message: string; checkedAt: string; /** 当前版本已低于服务端要求的最低支持线。 */ upgradeRequired: boolean; /** 需要升级时给用户看的原因。 */ upgradeReason: string }
type AppUpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
type AppUpdateState = UpdateCheckResult & { phase: AppUpdatePhase; progress: number; downloadedBytes: number }
let mainWindow: BrowserWindow | null = null
// 主窗口实例。
const pluginWindows = new Map<number, BrowserWindow>()
// 按 webContents 标识管理的独立窗口集合，每次分离请求对应一个窗口实例。
const pluginWindowContexts = new Map<number, PluginWindowContext>()
// 按 webContents 标识隔离的独立插件窗口可信上下文。
const pluginWindowIconSettledCallbacks = new Map<number, () => void>()
// 独立插件窗口「图标已定稿」的放行回调：窗口第一次显示前要等它一次，见 openPluginWindow 里的显示闸门。
type IndependentWindowState = { maximized: boolean; restoredBounds: Rectangle | null; bounds: Rectangle }
// 无边框独立窗口的最大化状态、还原前边界，以及应用侧记的当前边界。
const independentWindowStates = new WeakMap<BrowserWindow, IndependentWindowState>()
// 记录独立窗口状态；透明无边框窗口使用手动铺满工作区，不能依赖原生 maximize。

/**
 * 获取独立窗口状态记录；首次读取时以当前窗口边界初始化。
 */
function getIndependentWindowState(target: BrowserWindow): IndependentWindowState {
  const existing = independentWindowStates.get(target)
  // 已存在的独立窗口状态。
  if (existing) return existing
  const bounds = target.getBounds()
  // 新建独立窗口的初始边界。
  const state = { maximized: false, restoredBounds: bounds, bounds: { ...bounds } }
  independentWindowStates.set(target, state)
  return state
}

/**
 * 应用一次独立窗口边界，并把它记进应用侧记账。
 *
 * 拖动与还原都只认这份记账，绝不把向系统读回来的边界再写回去：DIP 与物理像素来回换算两头都是
 * 向外取整，读回来已经偏大一圈，写回去又大一档，于是每帧涨一点点——独立窗口原来走 setPosition
 * （它内部就是把当前尺寸读出来再写回去），实测拖 20 帧宽度涨 39px。
 */
function applyIndependentWindowBounds(target: BrowserWindow, bounds: Rectangle): void {
  getIndependentWindowState(target).bounds = { ...bounds }
  target.setBounds(bounds, false)
}

/**
 * 获取独立窗口所在显示器的工作区。
 */
function getIndependentWindowWorkArea(target: BrowserWindow): Rectangle {
  const bounds = target.getBounds()
  // 当前独立窗口边界。
  return screen.getDisplayMatching(bounds).workArea
}

/**
 * 窗口当前是否盖住了所在显示器的整个工作区。
 *
 * 这条判据专门用来把「放大后的那一帧」从正常边界里摘出去。不能拿工作区比等值：
 * 透明无边框窗口铺满时比工作区还大一圈——手工铺满多 1px 上下，系统原生放大在本机
 * 175% 缩放下四边各多 7px（工作区 1598x1029，原生放大后是 1612x1043），等值比法两头都漏。
 * 「盖住」这个口径对两种放大都成立。
 */
function coversIndependentWindowWorkArea(target: BrowserWindow): boolean {
  const bounds = target.getBounds()
  // 当前独立窗口边界。
  const workArea = getIndependentWindowWorkArea(target)
  // 当前显示器排除任务栏后的工作区。
  return bounds.x <= workArea.x
    && bounds.y <= workArea.y
    && bounds.x + bounds.width >= workArea.x + workArea.width
    && bounds.y + bounds.height >= workArea.y + workArea.height
}

/**
 * 把独立窗口接进状态记账。
 *
 * 自绘那条路（标题栏双击、控制按钮）走下面两个手工函数，一个原生事件都不产生；系统那一侧
 * 现在也不再让这些窗口放大（建窗口时写死 maximizable: false），这里留着两个原生监听是兜底：
 * 真被别的途径放大了，记账才不会还停在「没放大」，下一次切换也就不会把铺满后的矩形
 * 当成新的还原边界。
 *
 * 正常边界只能一路留意着记，因为放大之后根本问不出来：这类窗口被系统放大后 isMaximized()
 * 报 true，可 unmaximize / restore / setBounds 一个都推不动它（实测），getNormalBounds()
 * 给的也是放大后的矩形。
 */
function trackIndependentWindowState(target: BrowserWindow, notify: () => void): void {
  const state = getIndependentWindowState(target)
  // 该窗口的状态记录。
  const rememberNormalBounds = () => {
    if (target.isDestroyed() || state.maximized) return
    // 拖动中那几次变化是本进程刚写下去的，读回来只会把取整误差带进记账，下一次拖动再写回去就一点点涨。
    if (independentWindowDragSession?.window === target) return
    const bounds = target.getBounds()
    // 当前窗口边界。
    // 跟刚写下去的那份只差取整量级的，是本进程自己写出来的回声，不是用户改的边界。
    if (Math.abs(bounds.width - state.bounds.width) <= 2
      && Math.abs(bounds.height - state.bounds.height) <= 2
      && Math.abs(bounds.x - state.bounds.x) <= 2
      && Math.abs(bounds.y - state.bounds.y) <= 2) return
    state.bounds = { ...bounds }
    // 盖住工作区的那一帧不算正常边界：原生放大是先抛 resize / move、后抛 maximize，
    // 收到 maximize 时放大前的矩形已经问不回来了，只能按尺寸把这帧认出来。
    if (coversIndependentWindowWorkArea(target)) return
    state.restoredBounds = { ...bounds }
  }
  target.on('resize', rememberNormalBounds)
  target.on('move', rememberNormalBounds)
  target.on('maximize', () => {
    state.maximized = true
    // 系统放大的也要让渲染层知道，标题栏那颗按钮的图形跟着换。
    notify()
  })
  target.on('unmaximize', () => {
    state.maximized = false
    state.restoredBounds = { ...state.bounds }
    notify()
  })
}

/**
 * 判断这次切换该往哪个方向走。
 *
 * 主进程的记账是主判据，但窗口盖住工作区时也算「已放大」：把窗口铺满工作区的不止自绘这条路，
 * Snap、Win+Up 之类的系统动作一样做得到，而记账这时还是旧的。认出来才能还原——否则又会把
 * 铺满后的矩形当成新的还原边界，从此只能放大、不能缩小。
 */
function shouldMaximizeIndependentWindow(target: BrowserWindow): boolean {
  if (getIndependentWindowState(target).maximized) return false
  return !coversIndependentWindowWorkArea(target)
}

/**
 * 手动最大化透明无边框独立窗口。
 * Windows 对 transparent + frame:false 窗口的原生 maximize 支持不稳定，直接铺满当前显示器工作区。
 */
function maximizeIndependentWindow(target: BrowserWindow): void {
  const state = getIndependentWindowState(target)
  // 当前独立窗口状态。
  if (state.maximized || target.isDestroyed()) return
  state.restoredBounds = { ...state.bounds }
  // 最大化前的边界，用于还原。
  state.maximized = true
  // 先记账再改边界：紧接着那次 setBounds 会带出 resize / move，记账没落定就会被当成新的还原边界。
  applyIndependentWindowBounds(target, getIndependentWindowWorkArea(target))
}

/**
 * 手动还原透明无边框独立窗口。
 */
function restoreIndependentWindow(target: BrowserWindow): void {
  const state = getIndependentWindowState(target)
  // 当前独立窗口状态。
  if (!state.maximized || target.isDestroyed()) return
  const restoredBounds = state.restoredBounds
  // 最大化前保存的窗口边界。
  state.maximized = false
  // 同样先记账再改边界。
  if (restoredBounds) applyIndependentWindowBounds(target, restoredBounds)
}
let developerWindow: BrowserWindow | null = null
// 开发者专区独立窗口。全局单例：它是一个工作台而不是文档窗口，开第二个只会让两份列表互相覆盖。
let accountWindow: BrowserWindow | null = null
// 个人中心独立窗口（双击个人中心顶部分离出来的）。同样是全局单例：账号与设置只有一份，
// 开第二个就会出现两份表单同时编辑、后保存的把先保存的盖掉。
let mainWindowPresented = false
// 主窗口当前是否以用户可见、可交互状态呈现。
let mainWindowTargetOpacity = 1
// 主窗口显示时应恢复的用户配置透明度。
let tray: Tray | null = null
// 系统托盘实例。
// 最近一次采集的剪贴板文本。
let lastShortcutClipboardCandidate = ''
// 最近一次因快捷键唤出而推送给渲染层的剪贴板候选（相同内容只推一次）。
let lastShortcutClipboardImageHash = ''
// 最近一次推送的剪贴板图片指纹（相同图片只推一次）。
let shortcutClipboardImageTimer: NodeJS.Timeout | null = null
// 窗口稳定显示后再检查剪贴板图片的延迟定时器。
// 剪贴板轮询定时器。
let windowHeightAnimationTimer: NodeJS.Timeout | null = null
// 主窗口高度过渡动画定时器。
let windowHeightSettleResolvers: Array<() => void> = []
// 等待本轮高度过渡落地的回调（window:resize-height 的 Promise 就挂在这里）。
let windowHeightAnimationTarget: { y: number; height: number } | null = null
// 正在播放的高度动画的终点；再来一次同终点的请求就不重排动画，只跟着等落地。
let windowVisibilityLockCount = 0
// 需要保持主窗口显示的活动锁数量。
let windowVisibilityGuardUntil = 0
// 可见性锁释放后继续忽略失焦隐藏的截止时间。
let applicationUpdateVisibilityHeld = false
// 检查更新与更新确认框是否正占着可见性锁；单槽，渲染层重复声明不累加。
let applicationUpdateVisibilityClaimed = false
// 渲染层是否声明过占锁。只作烟测取证：证明那条 watch 真把状态推过来了，而不是光有主进程这一半。
let mainWindowClipboardInspectEnabled = true
// 主窗体是否停在启动器主页面（搜索页）。只有这种状态下，快捷键唤出才去读剪贴板。
let mainWindowBlurHoldActive = false
// 主窗体上是否有「用户正在办的事」（登录注册页、待处理的更新）正按着失焦不隐藏的挡板。
let mainWindowFocusGuardTimer: NodeJS.Timeout | null = null
// 主窗口唤出后等待系统焦点交接完成的保护定时器。
let mainWindowRevealTimer: NodeJS.Timeout | null = null
// 主窗口原生表面完成预显示后恢复可见内容的定时器。
let mainWindowHiddenAt = 0
// 主窗口最近一次隐藏的时间戳（0 表示当前可见或尚未隐藏过）。
let mainWindowSessionClean = true
// 渲染层是否已确认界面处于初始态（隐藏期间完成重置后由渲染层回执置真）。
let pendingShowOptions: MainWindowShowOptions | null = null
// 等待渲染层完成会话重置后再执行的显示动作参数。
let pendingShowTimer: NodeJS.Timeout | null = null
// 会话重置回执超时兜底定时器。
let shortcutRegistered = false
// 全局快捷键注册状态。
let shortcutSuspendedForRecording = false
// 录制期间是否暂停全局快捷键。
let shortcutRecordingCaptureRegistered = false
// 录制期间平台默认快捷键捕获是否注册成功。
let activeRegisteredShortcut = ''
// 当前已注册的全局快捷键。
const windowSystemMenuShortcut = 'Alt+Space'
// Windows 原生窗口系统菜单快捷键。
let windowSystemMenuShortcutRegistered = false
// 是否由窗口菜单拦截逻辑临时注册了 Alt+Space。


/** 一条插件全局快捷键登记项。 */
type PluginShortcutRegistration = {
  /** 插件给出的原始组合键：系统按它注册，热键触发时也按它原样回传给插件。 */
  accelerator: string
  /** 归一化组合键（修饰键排序、主键统一大小写），只用于判重。 */
  key: string
  /** 注册方 webContents id；窗口没了这条登记也就没了。 */
  ownerId: number
  /** 注册方插件编码，仅用于诊断。 */
  pluginCode: string
  /** 是否已经真的登记进系统；录制应用快捷键期间会被临时摘掉。 */
  claimed: boolean
}
const pluginShortcuts = new Map<string, PluginShortcutRegistration>()
// 插件注册的全局快捷键：归一化组合键 → 登记项。
const pluginShortcutOwnerIds = new Set<number>()
/** 系统里当前登记的取色面板快捷键（Electron Accelerator）；空串表示没登记。 */
let activeColorPickerShortcut = ''
/** 取色面板快捷键此刻有没有真的登记进系统。 */
let colorPickerShortcutRegistered = false
// 已经挂过「窗口销毁就回收」监听的注册方 webContents id。
let trayMenuLabels: string[] = []
// 系统托盘菜单标签。
let applicationUpdateTimer: NodeJS.Timeout | null = null
// 每日静默检查应用更新的定时器。
let applicationUpdateStartupTimer: NodeJS.Timeout | null = null
// 启动后首次静默检查的延迟定时器。
let availableApplicationRelease: AppReleaseInfo | null = null
// 当前检测到且高于本地版本的发布记录。
let applicationUpdateDownloadTask: Promise<boolean> | null = null
// 正在执行的安装包下载与启动任务，避免重复点击并发下载。
let applicationUpdateAbortController: AbortController | null = null
// 当前下载的中止句柄，供渲染层「取消下载」使用；只在下载阶段有效。
let applicationUpdateInstallerRunning = false
// 提权安装子进程是否还在跑。pkexec 给子进程设了 PR_SET_PDEATHSIG=SIGTERM，
// 本进程一退，正在装的 apt 会被内核杀掉、dpkg 可能停在半途，所以这段时间必须挡住退出。
const applicationUpdateIntervalMs = 24 * 60 * 60 * 1000
// 静默更新检查周期：24 小时。
const applicationUpdateStartupDelayMs = 6000
// 启动后延迟检查，避免与首屏数据加载争抢网络。
let feedbackUnreadTimer: NodeJS.Timeout | null = null
// 轮询反馈未读数的定时器。
let feedbackUnreadStartupTimer: NodeJS.Timeout | null = null
// 启动后首次拉取未读数的延迟定时器。
let feedbackUnreadCount = 0
// 最近一次已知的反馈未读数，用于判断是不是「又多了」。
const feedbackUnreadIntervalMs = 5 * 60 * 1000
// 反馈未读轮询周期：5 分钟。服务端没有推送通道，这个数是「回复后多久能看到红点」与请求量的折中。
const feedbackUnreadStartupDelayMs = 8000
// 启动后延迟拉取，排在更新检查之后，同样不与首屏抢网络。
const initialApplicationUpdateState: AppUpdateState = {
  currentVersion: app.getVersion(),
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
}
// 主进程启动时的更新状态。
let applicationUpdateState: AppUpdateState = initialApplicationUpdateState
// 当前应用更新状态，通过 IPC 向渲染层广播。

/**
 * 是否有需要用户处理的更新事项（有新版本，或已低于最低支持线）。
 *
 * 悬浮球红点、托盘菜单、账户页入口都该用这个而不是单看 updateAvailable：
 * 「必须升级」也可能在没有更高版本时成立（门槛按 apiLevel 卡），漏了它用户就完全没有提示。
 */
function hasPendingApplicationUpdate(state: AppUpdateState = applicationUpdateState): boolean {
  return state.updateAvailable || state.upgradeRequired
}

/** 在桌面冒烟环境注入一个可用版本，覆盖红点与手动确认框。 */
function seedSmokeApplicationUpdate(): void {
  if (process.env.TOOLZEN_SMOKE_UPDATE_AVAILABLE !== '1') return
  const release: AppReleaseInfo = {
    id: 9001,
    version: '9.9.9',
    notes: '桌面冒烟更新内容',
    platform: process.platform,
    arch: process.arch,
    fileName: 'ToolZen-Setup-9.9.9-x64.exe',
    sizeBytes: 12 * 1024 * 1024,
    sha256: '0'.repeat(64),
    status: 'published',
    downloadUrl: '/api/app/releases/9001/download',
    publishedAt: new Date().toISOString()
  }
  // 冒烟测试使用的虚拟已发布版本。
  availableApplicationRelease = release
  applicationUpdateState = {
    currentVersion: app.getVersion(),
    latestVersion: release.version,
    updateAvailable: true,
    notes: release.notes,
    sizeBytes: release.sizeBytes,
    sha256: release.sha256,
    downloadUrl: release.downloadUrl,
    publishedAt: release.publishedAt,
    message: `发现新版本 ${release.version}`,
    checkedAt: new Date().toISOString(),
    // 冒烟注入的是「有新版本」，不是「必须升级」——强制升级那条路径由专门的烟测覆盖，
    // 默认置 false 才不会让所有桌面冒烟都意外看到升级拦截。
    upgradeRequired: false,
    upgradeReason: '',
    phase: 'available',
    progress: 0,
    downloadedBytes: 0
  }
}

seedSmokeApplicationUpdate()
const mainWindowSkipsTaskbar = true
// 主窗口是否从系统任务栏隐藏。
const applicationIconPath = join(__dirname, '../../build', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
// 开发与打包运行时统一使用的应用图标资源路径。
const applicationUserModelId = 'com.alone.toolzen'
// Windows 任务栏分组身份，必须与 package.json 里 build.appId 一字不差。
// NSIS 安装器把 appId 当作 AppUserModelID 写进开始菜单/桌面快捷方式，任务栏按钮的图标、
// 固定（pin）、跳转列表都按这个 ID 找那份快捷方式。
//
// 只有安装版才认领它（见 whenReady 里的判断）：这个 ID 的意义是「绑定到安装器建的那份快捷方式」，
// 而开发态根本没有那份。开发态也报同一个 ID 的话，shell 会拿着它去开始菜单里找，找到谁算谁——
// 实测踩过一次：开发态运行让 Windows 留下一个指向 electron.exe 的同 ID 快捷方式，此后安装版启动，
// 任务栏图标被那份快捷方式抢走，显示成 Electron 原子标（窗口自己的 icon 其实一直是对的）。
const mainWindowWidth = 860
// 主窗口宽度（固定，窗口不可缩放）。
const mainWindowInitialHeight = 580
// 主窗口初始高度；实际高度随内容自适应。
const mainWindowMinimumWidth = 680
// 主窗口最小宽度。
const mainWindowMinimumHeight = 140
// 普通内容场景允许的最小窗口高度（高度以内容自适应为准，此值仅为硬下限）。
const mainWindowMaximumHeight = 720
// 主窗口自适应高度上限。
const mainWindowTopOffsetRatio = 0.2
// 主窗口顶部距离占当前显示器工作区高度的比例。
const mainWindowMinimumTopOffset = 48
// 低分辨率屏幕使用的最小顶部距离。
const mainWindowBottomMargin = 32
// 主窗口与当前显示器工作区底部保留的最小距离，与渲染层高度上限计算保持一致。
const mainWindowHeightAnimationDuration = 120
// 主窗口高度过渡动画默认时长（内容增删等轻微变化）。
const mainWindowHeightAnimationMaxDuration = 600
// 渲染层可请求的最长动画时长，防止异常值把窗口卡在动画里。
const mainWindowSessionResetTimeout = 400
// 等待渲染层完成隐藏态会话重置的最长毫秒数，超时直接显示窗口。
// 正常路径只需一次 nextTick + 高度同步（数毫秒），此值仅用于渲染层卡死时不阻塞唤出。
const shortcutClipboardImageDelayMs = 180
// 快捷键唤出稳定后再读取图片，快速反向隐藏时直接取消重型编码。
const mainWindowFocusGuardMs = 160
// Windows 显示窗口时完成焦点交接的保护时长。
const trayClickBlurGraceMs = 250
// 点击托盘图标先让主窗体失焦、blur 已把窗口收掉，这段时间内的托盘单击按「收起」处理，不再原地弹回来。
const mainWindowRevealDelayMs = 16
// Windows 为原生窗口表面完成首帧合成预留的单帧时长。
const screenPickCaptureSettleDelayMs = 24
// 主窗口原生隐藏后等待 DWM 完成一帧合成再抓屏的时长。
const mainWindowHeightAnimationFrameMs = 16
// 高度动画帧间隔（约 60fps，与渲染层 CSS 过渡同频，避免窗口边框比内容明显跳帧）。
const mainWindowHeightAnimationMinDelta = 4
// 小于该像素差时跳过动画，直接落地。
const pluginWindowMinimumWidth = 640
// 独立插件窗口最小宽度。
const pluginWindowMinimumHeight = 480
// 独立插件窗口最小高度。
const pluginWindowMaximumWidth = 1920
// 插件可请求的最大初始宽度。
const pluginWindowMaximumHeight = 1200
// 插件可请求的最大初始高度。
const pluginWindowMaximumInitialTextLength = 4 * 1024 * 1024
// 独立窗口允许携带的最大初始文本长度。
const pluginWindowIconMaximumDataUrlLength = 2 * 1024 * 1024
// 独立窗口图标 data URL 的长度上限：超过这个长度按无效处理，继续用 ToolZen 图标。
const pluginWindowIconMaximumSourceLength = 4096
// 独立窗口图标来源（图片地址）的长度上限。
const pluginWindowIconMaximumBytes = 4 * 1024 * 1024
// 远程图标允许下载的最大字节数。
const pluginWindowIconFetchTimeoutMs = 5000
// 远程图标下载超时。
const pluginWindowIconWaitMs = 1200
// 等窗口自己上报插件 logo 的最长时限。任务栏按钮是窗口第一次显示时建出来的，
// 图标要赶在那之前落到窗口上，否则 Explorer 可能一直用创建时的那个；
// 但图标只是装饰，等不到就按这个时限照常显示，绝不能因为它把窗口扣住。
const developerWindowMinimumWidth = 720
// 开发者专区窗口最小宽度：再窄下去调试插件那一行的四个按钮就会换行叠成两排。
const developerWindowMinimumHeight = 560
// 开发者专区窗口最小高度。
const accountWindowMinimumWidth = 860
// 个人中心窗口最小宽度：个人中心是「侧栏 + 内容」两栏布局，再窄侧栏就会把内容挤没。
const accountWindowMinimumHeight = 600
// 个人中心窗口最小高度。
const devPluginDropLimit = 8
// 单次拖拽最多登记的插件目录数量，避免误把一个装满目录的父文件夹整批拖进来。
const detachableBuiltinPluginCodes = new Set(['encoding_assistant', 'json_toolbox', 'ai_chat', 'ai_translate'])
// 当前提供独立窗口视图的内置插件编码。
const encodingAssistantFeatureCodes = new Set(['date', 'uuid', 'guid', 'md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'base64_encode', 'base64_decode', 'url_encode', 'url_decode', 'unicode_encode', 'unicode_decode', 'number_convert', 'html_encode', 'html_decode'])
// 编码助手允许作为独立窗口功能标识的编码。

const defaultPlugins: PluginRecord[] = [
  { id: 1, name: '编码助手', code: 'encoding_assistant', description: '编码、解码、哈希与常用格式转换', keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'], enabled: true, pluginType: 'builtin', official: true, version: '1.0.0', author: 'system', icon: '<>', tone: 'sky' }
]
// 内置插件清单。
const builtinPluginCodes = new Set(['encoding_assistant', 'json_toolbox', 'color_picker', 'float_image', 'ai_chat', 'ai_translate'])
// 随客户端交付并允许保留的官方内置插件编码。
const removedBuiltinPluginCodes = new Set(['json_formatter', 'base64_tool', 'url_codec', 'timestamp_converter', 'qrcode_generator', 'text_tool', 'calculator'])
// 已删除的旧版内置插件编码。
const devApiBaseUrl = 'http://localhost:15192'
// 开发环境的内置服务端地址：连本机 pnpm dev:server。
// 端口选在 15000 以上而不是随手挑个四位数：本机 MaxUserPort=15000，动态端口范围被压成
// 1024-15000，Hyper-V/winnat 就在这段里按一百个端口一块地动态预留。原来的 4392 被 4314-4413
// 整块吞掉，绑定时报 EACCES（不是被占用，是系统拒绝绑定），而且这份预留每次重启还会漂移。
// 放到动态范围之外就不会再被预留，实测 15192 与相邻端口都能正常绑定。
const prodApiBaseUrl = 'https://api.toolzen.top'
// 生产环境的内置服务端地址：连线上部署。
const builtinApiBaseUrls = new Set([
  devApiBaseUrl,
  prodApiBaseUrl,
  'https://toolzen.top',
  'https://www.toolzen.top',
  'http://toolzen.top',
  'http://www.toolzen.top',
  'https://tools.770733914.xyz',
  'http://127.0.0.1:15192',
  // 下面两个是旧端口 4392 的历史形态，必须留着：老 userData 里存的是它们，
  // 落在集合里才会被当成「用户没自定义过」重新解析到新端口，否则会一直连不上的旧地址。
  'http://localhost:4392',
  'http://127.0.0.1:4392',
  'http://127.0.0.1:3000',
  'http://192.3.90.246:3000',
  'http://localhost:3000'
])
// 历史与现行的内置地址集合。落在集合里的值一律视为「用户没自定义过」，
// 每次启动都重新按环境解析，这样同一份 userData 在 pnpm dev 与打包版之间来回切也能各连各的。
// 想在开发环境连线上，用 TOOLZEN_API_BASE_URL=https://api.toolzen.top pnpm dev 覆盖。

/**
 * 解析内置服务端地址：环境变量优先，其次按是否打包区分开发/生产。
 */
function resolveDefaultApiBaseUrl(): string {
  return (process.env.TOOLZEN_API_BASE_URL || (app.isPackaged ? prodApiBaseUrl : devApiBaseUrl)).replace(/\/+$/, '')
}

/**
 * 本机默认的独立窗口标题栏风格。
 *
 * 只有 macOS 用交通灯，Windows 与 Linux 一律按 win 风格来：Linux 各桌面环境的按钮
 * 造型不统一，但「按钮在右上角」是共同点，跟 win 风格是一路的。
 */
function getPlatformTitleBarStyle(): Settings['titleBarStyle'] {
  return process.platform === 'darwin' ? 'mac' : 'win'
}

/**
 * 返回当前操作系统不易与系统功能冲突的默认快捷键。
 */
function getPlatformDefaultShortcut(): string {
  if (process.platform === 'darwin') return 'Alt+Space'
  if (process.platform === 'linux') return 'Control+Alt+Space'
  return 'CommandOrControl+Space'
}

const defaultSettings: Settings = { shortcut: getPlatformDefaultShortcut(), colorPickerShortcut: '', theme: 'system', titleBarStyle: getPlatformTitleBarStyle(), launcherLayout: 'grid', searchHistoryEnabled: true, maxSearchHistory: 100, opacity: 96, sessionResetSeconds: 30, autoLaunch: false, autoUpdate: true, floatBallEnabled: true, floatBallAutoStart: true, apiBaseUrl: resolveDefaultApiBaseUrl(), syncEnabled: false, serverToken: '', webdavUrl: '', webdavUsername: '', webdavPassword: '', webdavRemotePath: '/ToolZen/backups' }
// 默认设置。
const defaultData: AppData = { users: [], currentUserId: null, plugins: defaultPlugins, devPlugins: [], logs: [], searchHistory: [], recentLaunchers: [], pinnedLaunchers: [], settings: defaultSettings, pluginSchedules: [] }
// 默认应用数据。

/**
 * 规范化全局快捷键，空值回落到默认配置。
 */
function normalizeShortcut(shortcut?: string): string {
  if (!shortcut) return defaultSettings.shortcut
  if (shortcut === 'CommandOrControl+Space' && defaultSettings.shortcut !== 'CommandOrControl+Space') return defaultSettings.shortcut
  return shortcut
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
 * 规范化服务端地址：去掉尾部斜杠；空值或内置地址回落到当前环境的默认值，
 * 用户手填的地址原样保留。
 */
function normalizeApiBaseUrl(value?: string): string {
  const trimmed = String(value || '').trim().replace(/\/+$/, '')
  // 去掉首尾空白与尾部斜杠后的地址。
  if (!trimmed || builtinApiBaseUrls.has(trimmed)) return defaultSettings.apiBaseUrl
  return trimmed
}

/**
 * 规范化独立窗口标题栏风格：只认 mac / win，其余（老配置里没有这个字段、或被人改坏）
 * 一律回落到本机平台的默认风格。
 */
function normalizeTitleBarStyle(value?: unknown): Settings['titleBarStyle'] {
  return value === 'mac' || value === 'win' ? value : getPlatformTitleBarStyle()
}

/**
 * 规范化启动项排布方式：只认 grid / list，其余（老配置没有这个字段、或被改坏）
 * 一律回落到 grid，也就是这个设置项加进来之前的唯一形态。
 */
function normalizeLauncherLayout(value?: unknown): Settings['launcherLayout'] {
  return value === 'grid' || value === 'list' ? value : 'grid'
}

/**
 * 规范化设置对象，补齐缺失字段并校正合法范围。
 */
function normalizeSettings(settings?: Partial<Settings> & Record<string, unknown>): Settings {
  const merged = {
    ...defaultSettings,
    ...(settings || {}),
    shortcut: normalizeShortcut(settings?.shortcut),
    colorPickerShortcut: normalizeColorPickerShortcut(settings?.colorPickerShortcut),
    sessionResetSeconds: normalizeSessionResetSeconds(settings?.sessionResetSeconds as number | undefined)
  }
  // 合并后的设置。
  // 清理历史误写入客户端的图床密钥字段，避免残留在本地配置。
  delete (merged as Record<string, unknown>).imageBedUrl
  delete (merged as Record<string, unknown>).imageBedToken
  return {
    shortcut: merged.shortcut,
    colorPickerShortcut: merged.colorPickerShortcut,
    theme: merged.theme,
    titleBarStyle: normalizeTitleBarStyle(merged.titleBarStyle),
    launcherLayout: normalizeLauncherLayout(merged.launcherLayout),
    searchHistoryEnabled: merged.searchHistoryEnabled,
    maxSearchHistory: merged.maxSearchHistory,
    opacity: merged.opacity,
    sessionResetSeconds: merged.sessionResetSeconds,
    autoLaunch: merged.autoLaunch,
    autoUpdate: merged.autoUpdate,
    // 老数据里没这个字段，缺失按「显示」补，与默认设置保持一致。
    floatBallEnabled: merged.floatBallEnabled !== false,
    floatBallAutoStart: merged.floatBallAutoStart !== false,
    apiBaseUrl: normalizeApiBaseUrl(merged.apiBaseUrl),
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
 * 把远程图片下载成 data URL。
 *
 * 只认 image/*：图床挂掉或地址被改成一个 HTML 错误页时，宁可当作没拿到，也别把一坨文本塞进 <img>。
 * 返回 null 表示这次没拿到，调用方各自决定是退回远程地址还是报错。
 */
async function downloadImageAsDataUrl(sourceUrl: string, fallbackMimeType: string, maximumBytes: number): Promise<string | null> {
  try {
    const response = await fetch(sourceUrl)
    // 远程图片响应。
    if (!response.ok) return null
    const mimeType = (response.headers.get('content-type') || fallbackMimeType).split(';')[0].trim() || fallbackMimeType
    // 图片 MIME。
    if (!mimeType.startsWith('image/')) return null
    const buffer = Buffer.from(await response.arrayBuffer())
    // 图片二进制。
    if (!buffer.length || buffer.length > maximumBytes) return null
    return `data:${mimeType};base64,${buffer.toString('base64')}`
  } catch {
    return null
  }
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
    const dataUrl = await downloadImageAsDataUrl(sourceUrl, 'image/jpeg', 8 * 1024 * 1024)
    // 本地 data URL。
    if (!dataUrl) return null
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

/** 打赏配置与收款码图片的本地缓存文件路径。 */
function getDonationCachePath(): string {
  return join(app.getPath('userData'), 'donation-cache.json')
}

type DonationCacheFile = {
  /** 上一次真正问过服务端的时间。 */
  fetchedAt: number
  /**
   * 这份缓存是问哪台服务端要来的。
   *
   * 同一份 userData 会被开发态与安装版共用，而内置地址在两边解析出来的默认值不同（开发态连本机 15192、
   * 安装版连线上）。开发态取回的「本机服务端没开打赏」若被安装版当成自己的答案，线上明明开着也照样没有入口。
   */
  baseUrl: string
  /** 服务端下发的打赏开关。 */
  enabled: boolean
  /** 服务端下发的支付宝收款码远程地址，原样存——它就是图片缓存的键。 */
  alipayQr: string
  /** 服务端下发的微信收款码远程地址。 */
  wechatQr: string
  /** 远程地址 → 本地 data URL。只留当前这两张，换过图的旧条目下次写入时自然消失。 */
  images: Record<string, string>
}

const donationConfigTtlMs = 6 * 60 * 60 * 1000
// 这段时间内不再问服务端。面板上的「刷新」按钮会带 force 直连，等不及的人随时能拿到最新的。
const donationDisabledTtlMs = 60 * 1000
// 「后台没开打赏」这条负结果只压 60 秒就重新确认。
// 负结果压满 6 小时的代价不是「图旧了」，而是入口整个不出现——而面板上那个能强制刷新的按钮，
// 恰恰在进不去的那个页面里。后台刚打开开关、用户却要等 6 小时，且重开软件读的还是这份缓存。
// 关着的时候没有任何图要下，重新确认一次的代价只是一条匿名 GET。
const donationConfigOfflineMaxAgeMs = 7 * 24 * 60 * 60 * 1000
// 连不上服务端时允许拿多旧的缓存顶上。收款码换过而客户端一直离线的话，旧码指向的账户可能已经废弃，
// 钱打错地方比看不到码严重得多，所以超过这个期限就老实报错，不拿陈年缓存糊弄。

/** 读取打赏本地缓存；文件不存在或坏了都当作没有。 */
function readDonationCache(): DonationCacheFile | null {
  const cachePath = getDonationCachePath()
  // 缓存文件路径。
  if (!existsSync(cachePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf-8')) as Partial<DonationCacheFile> | null
    // 缓存文件内容。
    if (!parsed || typeof parsed.fetchedAt !== 'number') return null
    return {
      fetchedAt: parsed.fetchedAt,
      baseUrl: String(parsed.baseUrl || ''),
      enabled: Boolean(parsed.enabled),
      alipayQr: String(parsed.alipayQr || ''),
      wechatQr: String(parsed.wechatQr || ''),
      images: parsed.images && typeof parsed.images === 'object' ? (parsed.images as Record<string, string>) : {}
    }
  } catch {
    return null
  }
}

/** 写入打赏本地缓存；写不进去只是下次还得重新下载，不该让这次读取失败。 */
function writeDonationCache(cache: DonationCacheFile): void {
  const cachePath = getDonationCachePath()
  // 缓存文件路径。
  try {
    mkdirSync(dirname(cachePath), { recursive: true })
    writeFileSync(cachePath, JSON.stringify(cache), 'utf-8')
  } catch {
    // 忽略：缓存是纯优化，写失败不影响本次显示。
  }
}

/** 把缓存里的远程地址换成本地 data URL 交给渲染层；没缓存到的那张退回远程地址，由 <img> 自己去取。 */
function toDisplayDonationConfig(cache: DonationCacheFile): DonationConfig {
  return {
    enabled: cache.enabled,
    alipayQr: cache.images[cache.alipayQr] || cache.alipayQr,
    wechatQr: cache.images[cache.wechatQr] || cache.wechatQr
  }
}

/**
 * 读取打赏配置，尽量不惊动服务端与图床。
 *
 * 为什么要缓存：这个接口有三个调用点（启动时判断要不要显示打赏入口、打开个人中心、切到打赏页），
 * 而两张收款码是图床外链，面板每挂载一次 <img> 就重新请求一次。原先每次开软件、每次进页面都是
 * 一串请求，而实际内容一年也变不了几次。
 *
 * 怎么保证不把钱打到废弃账户：图片按远程地址存，后台换了收款码就是换了地址（图床上传即新地址），
 * 缓存必然落空、重新下载，不存在「地址没变而图变了」的情形。开关与地址本身由 TTL 兜着，
 * 面板上的「刷新」按钮带 force 直连服务端。
 *
 * 两条不许省掉的判据：缓存只认自己那台服务端（baseUrl），「没开」这条负结果只压 60 秒。
 * 两者踩中的都是同一个坑——菜单不出现时用户没有任何自救手段，只能等。
 */
async function loadDonationConfigCached(force: boolean): Promise<DonationConfig> {
  const data = readData()
  // 当前应用数据。
  const baseUrl = (data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
  // 本次要问的服务端地址，与 requestServer 用的是同一套解析。
  const readCache = readDonationCache()
  // 落盘的缓存。
  const cache = readCache && readCache.baseUrl === baseUrl ? readCache : null
  // 属于当前服务端的缓存；地址对不上（开发态 ↔ 安装版、用户换了服务器）一律当作没有，
  // 连带那些图也不复用：它们是从另一台服务端下下来的。
  const cacheAge = cache ? Date.now() - cache.fetchedAt : Number.POSITIVE_INFINITY
  // 缓存年龄。系统时间被往前调过会得到负数，那种情况一律当作缓存不可信、重新问一次服务端。
  const cacheTtlMs = cache?.enabled ? donationConfigTtlMs : donationDisabledTtlMs
  // 这份缓存能顶多久：开着时压那两张图床外链，关着时只有一句「没开」，不值得压满。
  if (!force && cache && cacheAge >= 0 && cacheAge < cacheTtlMs) return toDisplayDonationConfig(cache)
  let remote: DonationConfig
  // 服务端下发的配置。
  try {
    remote = await requestServer<DonationConfig>(data.settings, '/api/app/donation')
  } catch (error) {
    if (cache && cacheAge >= 0 && cacheAge < donationConfigOfflineMaxAgeMs) return toDisplayDonationConfig(cache)
    throw error
  }
  const alipayQr = normalizeAvatarSourceUrl(String(remote?.alipayQr || ''))
  // 支付宝收款码地址；沿用头像那套地址规整，免得后台带上 ?t= 之类的参数就让缓存年年落空。
  const wechatQr = normalizeAvatarSourceUrl(String(remote?.wechatQr || ''))
  // 微信收款码地址。
  const images: Record<string, string> = {}
  // 本轮要留下的图片缓存。
  for (const sourceUrl of [alipayQr, wechatQr]) {
    if (!sourceUrl || images[sourceUrl]) continue
    if (sourceUrl.startsWith('data:')) {
      images[sourceUrl] = sourceUrl
      continue
    }
    const cached = cache?.images[sourceUrl]
    // 上一轮已经下载过的同一张图。
    if (cached) {
      images[sourceUrl] = cached
      continue
    }
    const dataUrl = await downloadImageAsDataUrl(sourceUrl, 'image/png', 4 * 1024 * 1024)
    // 新下载的收款码。
    if (dataUrl) images[sourceUrl] = dataUrl
  }
  const fresh: DonationCacheFile = { fetchedAt: Date.now(), baseUrl, enabled: Boolean(remote?.enabled), alipayQr, wechatQr, images }
  // 本轮结果。
  writeDonationCache(fresh)
  return toDisplayDonationConfig(fresh)
}

/** 收敛服务端下发的角色，未知值一律按普通用户处理。 */
function normalizeUserRole(raw: unknown): UserRole {
  const value = String(raw || '').trim().toLowerCase()
  // 规范化后的角色。
  return value === 'founder' || value === 'admin' || value === 'developer' ? value : 'user'
}

/**
 * 生成公开用户资料；头像优先返回本地缓存，避免每次进个人中心重新拉图。
 */
function toUserProfile(user: UserRecord | undefined): UserProfile | null {
  if (!user) return null
  const role = normalizeUserRole(user.role)
  // 缓存的角色。
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    email: user.email,
    avatar: resolveAvatarForDisplay(user.avatar),
    // 稳定的头像来源地址，用来判断「换没换过头像」。
    // 不能拿上面的 avatar 比：同一张图在缓存未命中时是远程 URL、命中后是 data URL，
    // 字符串不同但指的是同一张，照着它比会得出「头像变了」的错误结论。
    avatarSource: normalizeAvatarSourceUrl(user.avatar || '') || undefined,
    role,
    // 与服务端 isStoreDeveloper 同口径：管理员与创始人天然具备开发者权限。
    isDeveloper: role === 'developer' || role === 'admin' || role === 'founder'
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
    // 服务端每次都下发角色；缺字段时沿用上次缓存，避免旧版服务端把开发者刷回普通用户。
    role: profile.role == null ? existingUser?.role : normalizeUserRole(profile.role),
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
function getDataPath(): string { return process.env.TOOLZEN_DATA_PATH || join(app.getPath('userData'), 'toolzen-data.json') }
/**
 * 合并官方内置插件与用户导入插件，并清理旧版内置插件。
 */
/**
 * 官方内置插件种子（与服务端商店目录一致）：
 * 这些插件随客户端交付，不依赖服务端入口，不可安装或卸载。
 */
type OfficialBuiltinPluginSeed = Omit<PluginRecord, 'id' | 'entry'>

const officialBuiltinPluginSeeds: OfficialBuiltinPluginSeed[] = [
  {
    name: 'JSON',
    code: 'json_toolbox',
    description: '官方内置插件：支持 JSON 美化、压缩、校验及 URL Params 转换。',
    keywords: ['json', 'format', 'pretty', 'compress', 'url params', 'query string', 'JSON', '参数转换'],
    enabled: true,
    pluginType: 'builtin',
    official: true,
    version: '1.1.0',
    author: 'ToolZen Official',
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
    name: '取色面板',
    code: 'color_picker',
    description: '官方内置插件：一键全屏取色并复制 HEX 色值，可设置全局取色快捷键。',
    keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '拾色', '面板'],
    enabled: true,
    pluginType: 'builtin',
    official: true,
    version: '1.2.0',
    author: 'ToolZen Official',
    icon: '🎨',
    tone: 'rose',
    permissions: ['clipboard:write'],
    features: [
      { name: '取色面板', description: '一键全屏取色，查看最近取色并复制色值', code: 'main' },
      { name: '全屏取色', description: '打开插件直接开始屏幕取色，可取任意窗口颜色', code: 'pick_color', cmds: ['取色', 'color', 'cp'] },
      { name: '取色快捷键', description: '在面板里录制一个全局快捷键，任意应用中按下即取色并复制' },
      { name: '自动复制', description: '取色完成自动复制 HEX 到剪贴板' }
    ],
    clipboardRules: []
  },
  {
    name: '悬浮图片',
    code: 'float_image',
    description: '官方内置插件：把剪贴板或粘贴的图片悬浮在屏幕最上层，可拖动、滚轮缩放，Esc 关闭。',
    keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'],
    enabled: true,
    pluginType: 'builtin',
    official: true,
    version: '1.0.0',
    author: 'ToolZen Official',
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
  },
  {
    name: 'AI 对话',
    code: 'ai_chat',
    description: '官方内置插件：多服务商、多模型的 AI 对话助手。登录后可直接用平台内置服务（每日有免费次数），也可以添加自己的服务商与密钥。',
    keywords: ['ai', 'chat', '对话', '聊天', '问答', 'gpt', 'claude', 'gemini', 'deepseek', 'kimi', '大模型', '助手'],
    enabled: true,
    pluginType: 'builtin',
    official: true,
    version: '1.0.0',
    author: 'ToolZen Official',
    icon: '💬',
    tone: 'violet',
    // file:read-content 是「读取文档」工具要用的：它要按路径读 PDF/Word 等文件的内容。
    // 这项权限比 file:read（只给元信息）更高一级，所以在这里显式声明，用户在商店里能看到这次授权。
    permissions: ['network:fetch', 'clipboard:write', 'file:read-content'],
    features: [
      { name: 'AI 对话', description: '与平台内置模型或自备服务商的模型对话', code: 'main', cmds: ['AI对话', 'AI助手', 'AI聊天', 'AI chat', '对话', 'chat'] },
      { name: '流式回答', description: '回答逐字返回，生成过程中可随时停止' },
      { name: '多会话管理', description: '会话独立保存，可随时切换、重命名与删除' },
      { name: '图片与文件', description: '可粘贴图片、附带文本文件一起提问' },
      { name: '多服务商', description: '支持 OpenAI、Anthropic、Gemini 及各类 OpenAI 兼容网关' }
    ],
    clipboardRules: []
  },
  {
    name: 'AI翻译',
    code: 'ai_translate',
    description: '官方内置插件：流式 AI 翻译，支持多目标语言与格式保留。模型与密钥由后台统一配置，客户端不接触。',
    keywords: ['translate', '翻译', 'ai翻译', '英文翻译', '中译英', 'fy'],
    enabled: true,
    pluginType: 'builtin',
    official: true,
    version: '1.0.0',
    author: 'ToolZen Official',
    icon: 'A文',
    tone: 'mint',
    // 翻译不走插件的 network:fetch：请求由主进程签名转发到平台服务端，密钥留在服务端。
    // 只声明剪贴板两项（「粘贴」按钮与「复制译文」按钮）。
    permissions: ['clipboard:read', 'clipboard:write'],
    features: [
      { name: 'AI翻译', description: '流式翻译文本，保留原文的 Markdown 与占位符格式', code: 'main', cmds: ['翻译', 'fy', 'translate', 'ai翻译'] },
      { name: '多目标语言', description: '支持简体、繁体、英、日、韩、法、德、西、俄、葡十种目标语言' },
      { name: '自动识别源语言', description: '默认自动判断源语言，也可以手动指定' }
    ],
    // 外文文本落在搜索框里或剪贴板里时，把它认成「要翻译的东西」。
    //
    // 判定是「不含中日韩字符 + 至少含一个字母」：纯数字（时间戳、金额）、纯符号都不会命中，
    // 中文更不会。开头那两个否定环视是让位给更专门的插件——JSON 交给 JSON 工具箱、
    // 网址交给「打开网址」，翻译不该去抢它们已经处理得更好的输入。
    clipboardRules: [
      {
        name: '外文文本',
        pattern: '不含中日韩字符、且含字母的文本（纯数字不算）',
        example: 'Command failed with exit code',
        action: '调用 AI翻译',
        matchType: 'regex',
        regex: '^(?![\\[{<])(?!https?:\\/\\/)[^\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]*[A-Za-z\\u00c0-\\u024f\\u0370-\\u03ff\\u0400-\\u04ff][^\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]*$'
      }
    ]
  }
]

/** 官方插件编码：全部随客户端内置，均不可安装或卸载。 */
const officialPluginCodes = new Set<string>(builtinPluginCodes)

/**
 * 是否为官方插件（默认安装、不可卸载）。
 */
function isOfficialPluginCode(code: string): boolean {
  return officialPluginCodes.has(String(code || '').trim())
}

/**
 * 官方内置插件默认剪贴板规则（升级旧安装缺失规则）。
 */
const officialBuiltinClipboardRules: Record<string, PluginClipboardRule[]> = Object.fromEntries(
  officialBuiltinPluginSeeds.map((seed) => [seed.code, seed.clipboardRules || []])
)

/**
 * 官方内置插件默认主题色（升级旧安装缺失 tone，与商店 tone 一致）。
 */
const officialBuiltinTones: Record<string, string> = Object.fromEntries(
  officialBuiltinPluginSeeds.filter((seed) => seed.tone).map((seed) => [seed.code, String(seed.tone)])
)

/**
 * 补齐官方内置插件缺失的主题色。
 */
function ensureOfficialTone(plugin: PluginRecord): PluginRecord {
  if (plugin.tone) return plugin
  const tone = officialBuiltinTones[plugin.code]
  // 该编码的官方主题色。
  return tone ? { ...plugin, tone } : plugin
}

/**
 * 合并官方默认剪贴板规则到内置插件。
 */
function ensureOfficialClipboardRules(plugin: PluginRecord): PluginRecord {
  const defaults = officialBuiltinClipboardRules[plugin.code]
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
 * 合并官方内置插件种子并迁移旧版远程官方记录。
 */
function mergeDefaultPlugins(plugins: PluginRecord[]): PluginRecord[] {
  const pluginMap = new Map<string, PluginRecord>()
  // 按插件编码去重的插件映射。
  for (const plugin of defaultPlugins) pluginMap.set(plugin.code, plugin)
  for (const plugin of plugins) {
    if (plugin.pluginType === 'builtin' && !builtinPluginCodes.has(plugin.code)) continue
    pluginMap.set(plugin.code, { ...pluginMap.get(plugin.code), ...plugin })
  }
  // 官方插件按内置种子校正：清除旧远程入口，仅保留用户配置与稳定 ID。
  for (const seed of officialBuiltinPluginSeeds) {
    const existing = pluginMap.get(seed.code)
    // 本地已有记录（可能是旧版远程插件）。
    pluginMap.set(seed.code, {
      ...seed,
      id: existing?.id || nextId(Array.from(pluginMap.values())),
      config: existing?.config || {}
    })
  }
  return Array.from(pluginMap.values()).map(ensureOfficialClipboardRules).map(ensureOfficialTone)
}

/**
 * 清理未登录状态下的插件安装记录，只保留随客户端交付的官方内置插件。
 */
function normalizeUnauthenticatedPluginState(data: AppData): boolean {
  const before = JSON.stringify({
    currentUserId: data.currentUserId,
    serverToken: data.settings.serverToken,
    syncEnabled: data.settings.syncEnabled,
    plugins: data.plugins,
    devPlugins: data.devPlugins,
    recentLaunchers: data.recentLaunchers,
    pinnedLaunchers: data.pinnedLaunchers
  })
  // 清理前的会话与插件快照。
  const removedPluginCodes = data.plugins
    .filter((plugin) => plugin.pluginType !== 'builtin' && !builtinPluginCodes.has(plugin.code))
    .map((plugin) => plugin.code)
  // 即将移除的非内置插件编码。
  data.currentUserId = null
  data.settings.serverToken = ''
  data.settings.syncEnabled = false
  data.plugins = mergeDefaultPlugins(data.plugins.filter((plugin) => plugin.pluginType === 'builtin' || builtinPluginCodes.has(plugin.code)))
  data.devPlugins = []
  setDevPluginRoots([])
  syncDevPluginWatchers([])
  data.recentLaunchers = normalizeRecentLaunchers(data.recentLaunchers, data.plugins, data.devPlugins)
  data.pinnedLaunchers = normalizePinnedLaunchers(data.pinnedLaunchers, data.plugins)
  for (const code of removedPluginCodes) closePluginWindowsByCode(code)
  // 清理非内置插件后关闭仍打开的独立插件窗口。
  const after = JSON.stringify({
    currentUserId: data.currentUserId,
    serverToken: data.settings.serverToken,
    syncEnabled: data.settings.syncEnabled,
    plugins: data.plugins,
    devPlugins: data.devPlugins,
    recentLaunchers: data.recentLaunchers,
    pinnedLaunchers: data.pinnedLaunchers
  })
  // 清理后的会话与插件快照。
  return before !== after
}

/**
 * 校验桌面端当前会话仍可进行需要登录的插件操作。
 */
function assertAuthenticatedSession(data: AppData): void {
  if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
}

const pluginInstallQueues = new Map<string, Promise<unknown>>()
// 同编码的安装与旧记录迁移串行处理，避免相互覆盖完整安装记录。

/** 按插件编码串行执行安装任务，前一次失败不阻塞后续重试。 */
async function runSerializedPluginInstall<T>(code: string, action: () => Promise<T>): Promise<T> {
  const previous = pluginInstallQueues.get(code) || Promise.resolve()
  // 同编码的前一次安装任务。
  const pending = previous.catch(() => undefined).then(action)
  // 等待前次结束后执行的当前任务。
  pluginInstallQueues.set(code, pending)
  try {
    return await pending
  } finally {
    if (pluginInstallQueues.get(code) === pending) pluginInstallQueues.delete(code)
  }
}

/** 读取数据时恢复已经落盘的同版本插件，服务端同步不会把本地入口改回远端。 */
function applyInstalledPluginAssets(data: AppData): void {
  for (const plugin of data.plugins) { // 恢复每个商店插件的完整安装索引。
    if (plugin.pluginType !== 'remote' || hasInstalledPluginAssets(plugin.code, plugin.entry)) continue
    const remoteEntry = plugin.remoteEntry || plugin.entry || ''
    // 用于查找本地安装的原始下载入口。
    if (!/^https?:\/\//i.test(remoteEntry)) continue
    const assets = findInstalledPluginAssets({ code: plugin.code, entryUrl: remoteEntry, version: plugin.version || '1.0.0' })
    // 已保存的同编码、同入口、同版本资源。
    if (assets) Object.assign(plugin, assets)
  }
}

/** 为历史安装记录保存完整本地副本；下载期间卸载或切换账号时放弃写回。 */
async function ensureLocalInstalledPlugin(code: string): Promise<PluginRecord[]> {
  const snapshot = readData()
  // 有效本地副本直接返回，不等待同编码正在进行的后台网络下载。
  const installed = snapshot.plugins.find((item) => item.code === code)
  // 当前已经完成安装的插件。
  if (!installed || installed.pluginType !== 'remote' || hasInstalledPluginAssets(code, installed.entry)) return snapshot.plugins
  return runSerializedPluginInstall(code, async () => {
    const data = readData()
    // 下载前的安装记录与账号。
    const plugin = data.plugins.find((item) => item.code === code)
    // 需要迁移或修复的商店插件。
    if (!plugin || plugin.pluginType !== 'remote' || hasInstalledPluginAssets(code, plugin.entry)) return data.plugins
    assertAuthenticatedSession(data)
    const remoteEntry = plugin.remoteEntry || plugin.entry || ''
    // 原始下载入口；本地文件损坏时仍可据此重新安装。
    const assets = await downloadInstalledPluginAssets({ code, entryUrl: remoteEntry, version: plugin.version || '1.0.0', icon: plugin.icon, fallbackIcon: plugin.icon })
    // 全部下载完成后的稳定本地资源。
    const current = readData()
    // 下载期间可能发生过其他本地数据变更。
    const target = current.plugins.find((item) => item.code === code)
    // 仍在当前账号下安装的同一条插件。
    if (current.currentUserId !== data.currentUserId || !current.settings.serverToken || !target
      || (target.entry !== plugin.entry && target.entry !== assets.entry) || target.version !== plugin.version) return current.plugins
    Object.assign(target, assets)
    writeData(current)
    broadcastAppDataChanged('import')
    return current.plugins
  })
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
 * 汇总当前登记的调试插件编码。
 *
 * 这份名单只有主进程有：applyDevPlugins 把调试插件按 pluginType: 'local' 并进 plugins，
 * 到了渲染层它和普通本地插件一模一样，而渲染层的 AppData 里根本没有 devPlugins 字段。
 * 所以「最近使用别显示调试插件」这道闸门只能在主进程把。
 */
function collectDevPluginCodes(devPlugins: DevPluginRecord[] = []): Set<string> {
  return new Set(devPlugins.map((record) => String(record?.code || '').trim()).filter((code) => code.length > 0))
}

/**
 * 清理已删除插件、旧编码助手整体入口和开发者调试插件的最近使用记录。
 *
 * 调试插件是开发者临时登记的本地目录，改一版重登记一次、调完就撤，
 * 留在启动器的最近使用里只会攒下一堆点不开的磁贴，因此读出来就直接滤掉。
 * readData 末尾会把「规范化后与磁盘不一致」的结果落盘，所以这里滤掉即等于清掉。
 */
function normalizeRecentLaunchers(
  items: RecentLauncherRecord[],
  plugins: PluginRecord[] = [],
  devPlugins: DevPluginRecord[] = []
): RecentLauncherRecord[] {
  const installedCodes = new Set(plugins.map((plugin) => plugin.code))
  // 当前已安装插件编码。
  const devPluginCodes = collectDevPluginCodes(devPlugins)
  // 当前登记的调试插件编码。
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
    if (devPluginCodes.has(baseCode)) return []
    if (installedCodes.size > 0 && !installedCodes.has(baseCode) && !builtinPluginCodes.has(baseCode)) return []
    const itemKey = `plugin:${baseCode}`
    // 同一插件只保留最近的一条记录。
    if (seenPluginKeys.has(itemKey)) return []
    seenPluginKeys.add(itemKey)
    const plugin = plugins.find((candidate) => candidate.code === baseCode)
    // 当前插件元数据：名字和描述都按插件走，插件改过名以后旧记录不该还顶着老名字。
    return [{ ...cleanItem, itemKey, pluginCode: baseCode, title: plugin?.name || cleanItem.title, description: plugin?.description || cleanItem.description }]
  })
}

/** 允许进入搜索历史的结果类型。
 *
 *  只有「应用」够格。其余中文类型（插件、插件指令、编码助手、快捷解码、快捷识别、
 *  快捷指令、网页）都是调用插件或内置功能的记录，留着有两重害处：
 *  一是插件本身就是搜索结果里的独立条目，历史项只会重复出一张没有图标、
 *  点了仅把原文回填输入框的卡片；二是这类记录的 keyword 存的往往不是搜索词，
 *  而是被处理的原文——Base64 密文、带 token 的长 URL 都在里面，既是垃圾也是隐私风险。 */
const searchHistoryEligibleTypes = new Set(['应用'])

/**
 * 判断一条搜索结果是否够格写入搜索历史。
 */
function isSearchHistoryEligible(resultType: string): boolean {
  return searchHistoryEligibleTypes.has(resultType)
}

/**
 * 清理搜索历史中不该留存的记录。
 *
 * 读取时兜底：写入侧的规则是后来才收紧的，库里还躺着大量旧记录。
 */
function normalizeSearchHistory(items: SearchHistoryRecord[]): SearchHistoryRecord[] {
  return items.filter((item) => isSearchHistoryEligible(item.resultType))
}
/**
 * 清理已删除插件、旧编码助手整体入口和已下线快捷网页的固定记录。
 */
function normalizePinnedLaunchers(items: PinnedLauncherRecord[], plugins: PluginRecord[] = []): PinnedLauncherRecord[] {
  const installedCodes = new Set(plugins.map((plugin) => plugin.code))
  // 当前已安装插件编码。
  return items.flatMap((item) => {
    // 快捷网页已下线，旧库里固定的 link 项点了也没有去处，直接清掉。
    if ((item.itemType as string) === 'link' || item.itemKey.startsWith('link:')) return []
    if (item.itemType !== 'plugin' || !item.itemKey.startsWith('plugin:')) return [item]
    const baseCode = resolveBasePluginCode(undefined, item.itemKey)
    // 固定项对应的插件编码。
    if (!baseCode || baseCode === 'encoding_assistant') return []
    if (removedBuiltinPluginCodes.has(baseCode)) return []
    if (installedCodes.size > 0 && !installedCodes.has(baseCode) && !builtinPluginCodes.has(baseCode)) return []
    const plugin = plugins.find((candidate) => candidate.code === baseCode)
    // 当前插件元数据：固定项存的是标题快照，插件改过名要按插件元数据换掉。
    return [{ ...item, title: plugin?.name || item.title, description: plugin?.description || item.description }]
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
    initialData.plugins = mergeDefaultPlugins(initialData.plugins)
    return initialData
  }
  const parsedData = JSON.parse(readFileSync(dataPath, 'utf-8')) as Partial<AppData>
  // 磁盘原始数据。
  const legacyAccounts = hasLegacyLocalAccounts(parsedData.users)
  // 是否检测到旧版本地账号。
  const settings = normalizeSettings(parsedData.settings)
  // 规范化后的设置（官方插件入口按服务端地址拼接）。
  const plugins = mergeDefaultPlugins(parsedData.plugins || [])
  // 合并官方插件后的插件列表。
  const recentLaunchers = normalizeRecentLaunchers(parsedData.recentLaunchers || [], plugins, parsedData.devPlugins || [])
  // 清理旧版最近记录中的输入内容、重复插件项，以及开发者调试插件。
  const searchHistory = normalizeSearchHistory(parsedData.searchHistory || [])
  // 清理旧版快捷识别的原始内容，以及历史项自我复制出来的重复卡片。
  const settingsChanged = JSON.stringify(settings) !== JSON.stringify(parsedData.settings || {})
  // 是否将旧版官网地址迁移为当前 API 地址。
  const pluginSchedules = (Array.isArray(parsedData.pluginSchedules) ? parsedData.pluginSchedules : [])
    .map((item) => normalizeScheduleRecord(item))
    // 数据文件是明文 JSON，用户（或插件）可能手改过；逐条收窄，坏记录直接丢掉，
    // 而不是让它带着非法 cron 进到调度器里每轮都抛一次。
    .filter((item): item is PluginScheduleRecord => item !== null)
  // 收窄后的定时任务清单。
  const data: AppData = {
    ...structuredClone(defaultData),
    ...parsedData,
    users: parsedData.users || [],
    plugins,
    devPlugins: parsedData.devPlugins || [],
    logs: parsedData.logs || [],
    searchHistory,
    recentLaunchers,
    pinnedLaunchers: normalizePinnedLaunchers(parsedData.pinnedLaunchers || [], plugins),
    settings,
    pluginSchedules
  }
  // 登记的调试插件是它们在 plugins 里的唯一事实来源，读出来就立刻对齐一次。
  applyDevPlugins(data)
  applyInstalledPluginAssets(data)
  const unauthenticatedPluginStateChanged = !data.currentUserId || !data.settings.serverToken
    ? normalizeUnauthenticatedPluginState(data)
    : false
  // 未登录或令牌缺失时清理全部非内置插件安装状态。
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
    unauthenticatedPluginStateChanged
    || settingsChanged
    || JSON.stringify(data.recentLaunchers) !== JSON.stringify(parsedData.recentLaunchers || [])
    || JSON.stringify(searchHistory) !== JSON.stringify(parsedData.searchHistory || [])
    || JSON.stringify(plugins) !== JSON.stringify(parsedData.plugins || [])
    || pluginSchedules.length !== (Array.isArray(parsedData.pluginSchedules) ? parsedData.pluginSchedules.length : 0)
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
 * 把异常转换成适合写入应用日志的单行消息，避免把异常对象或过长响应直接写入本地数据。
 */
function formatErrorLogMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error || '')
  // 异常原始消息。
  return (message.replace(/\s+/g, ' ').trim() || fallback).slice(0, 500)
}

/**
 * 记录一次远程请求失败；日志只包含接口地址和错误，不包含请求体中的密码或令牌。
 */
function appendServerRequestError(settings: Settings, path: string, error: unknown): void {
  const data = readData()
  // 当前应用数据。
  const baseUrl = (settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
  // 失败请求使用的服务端地址。
  const detail = `${baseUrl}${path}：${formatErrorLogMessage(error, '远程请求失败')}`
  // 可读的错误详情。
  appendLog(data, 'server_error', path, detail)
  writeData(data)
}
/**
 * 令牌失效时清掉本地登录态，并通知渲染层退回未登录。
 *
 * 桌面端的「已登录」由两样东西共同支撑：本地缓存的账号资料（决定界面怎么显示）和
 * settings.serverToken（决定接口能不能调）。令牌 7 天到期后前者还在，界面便一直停在
 * 「看着已登录、每个操作都报错」的假象里。既然服务端已经明确拒绝，这里就把两者对齐。
 */
function clearExpiredServerSession(): void {
  const data = readData()
  // 当前应用数据。
  if (!data.settings.serverToken && data.currentUserId == null) return
  const user = data.users.find((item) => item.id === data.currentUserId)
  // 失效前的登录用户，仅用于留一条可追溯的日志。
  data.settings.serverToken = ''
  data.settings.syncEnabled = false
  data.currentUserId = null
  normalizeUnauthenticatedPluginState(data)
  // 令牌失效后清理所有非内置插件安装记录。
  appendLog(data, 'auth', user?.username || 'unknown', 'Server token rejected, cleared local session')
  writeData(data)
  mainWindow?.webContents.send('auth:session-expired')
  accountWindow?.webContents.send('auth:session-expired')
  closeDeveloperWindowForSessionEnd()
  resetFeedbackUnread()
}

/**
 * 登录态过期专用错误。
 *
 * 单独一个类型，是为了让启动时的后台预热请求能把它和真正的故障分开：出到这一步时
 * clearExpiredServerSession 已经清掉本地登录态、也已经通知渲染层退回未登录，
 * 那类没人在等结果的请求再往上抛，只会让 ipcMain.handle 在控制台留一串看着像崩溃的堆栈。
 * message 与原先逐字一致，用户亲手点出来的操作照旧能看到「请重新登录」。
 */
class SessionExpiredError extends Error {
  /** 创建一个登录态过期错误。 */
  constructor() {
    super('登录状态已过期，请重新登录')
  }
}

/**
 * 跑一次后台预热请求；登录态过期时返回 null，别的错照旧往上抛。
 *
 * 启动那一瞬间开发者身份、反馈红点这几路请求是并发出去的，令牌过期时它们会各自撞上
 * 同一个 401。第一个撞上的已经把登录态收拾干净了，其余的抛错除了在控制台刷屏没有别的作用。
 */
async function probeServer<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof SessionExpiredError) return null
    throw error
  }
}

/**
 * 请求远程服务。
 */
/**
 * 客户端版本头：告诉服务端「这个请求来自哪个客户端版本」。
 *
 * 服务端据此在商店目录里标注「需升级客户端」的插件（见 store.ts 的 annotateCatalogCompatibility）。
 * 老客户端不发这个头，服务端就当它支持一切——**不能反过来当它不支持**：
 * 那样会让所有还没升级的用户瞬间看到整个商店都不可用，比不加这个头糟得多。
 */
const CLIENT_VERSION_HEADER = 'X-ToolZen-App-Version'

/**
 * 客户端能力级别头：这是兼容判定的真正依据。
 *
 * 与上面那个版本号头的分工：版本号给人看/给后台统计（「还有多少人在 0.0.28」），
 * 这个数字才是「会不会某个能力」的机器判据。两个都发，服务端优先用这个。
 */
const CLIENT_API_LEVEL_HEADER = 'X-ToolZen-Api-Level'

/** 给一个请求头集合补上客户端身份（幂等；同一个 Headers 重复调用不会重复写）。 */
function applyClientCapabilityHeaders(headers: Headers): void {
  headers.set(CLIENT_API_LEVEL_HEADER, String(HOST_API_LEVEL))
  headers.set(CLIENT_VERSION_HEADER, app.getVersion())
}

/**
 * 调用服务端接口并解出统一响应体。
 */
async function requestServer<T>(settings: Settings, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  // 请求头。
  headers.set('Content-Type', 'application/json')
  applyClientCapabilityHeaders(headers)
  const token = settings.serverToken
  // 本次携带的登录令牌，空串表示这是一个匿名请求（登录、注册、发码）。
  if (token) headers.set('Authorization', 'Bearer ' + token)
  const baseUrl = (settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
  // 规范化后的服务端地址。
  let response: Response
  // 服务端响应。
  try {
    response = await fetch(baseUrl + path, { ...init, headers })
  } catch {
    const error = new Error('无法连接服务端 ' + baseUrl + '，请检查网络与「设置 - 服务端地址」')
    // 网络连接错误。
    appendServerRequestError(settings, path, error)
    throw error
  }

  // 判据是「带了令牌还被拒」而不是单看 401：登录密码打错同样返回 401，
  // 那条要如实报「用户名或密码错误」，不能被说成登录过期。
  if (response.status === 401 && token) {
    clearExpiredServerSession()
    throw new SessionExpiredError()
  }

  const payload = await response.json().catch(() => null) as ServerResponse<T> | null
  // 后端统一响应体。
  if (!response.ok || !payload || payload.code >= 400) {
    const error = new Error(payload?.message || '服务端返回异常（HTTP ' + response.status + '）')
    // HTTP 或响应格式错误。
    appendServerRequestError(settings, path, error)
    throw error
  }
  return payload.data
}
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
 * 按渲染层给的顺序重排当前登录用户的固定启动项。
 *
 * 固定项的顺序就是 data.pinnedLaunchers 的数组次序（新固定项 unshift 到最前），所以重排
 * 只需要换这几条记录的位置。别的账号的记录必须留在原下标上——整体重写数组的话，换账号
 * 登录时另一边的顺序会被顺手洗掉。清单里没点名的记录（理论上不该有）保持原有先后排最后。
 */
function reorderPinnedLauncherRecords(data: AppData, itemKeys: unknown): PinnedLauncherRecord[] {
  const user = getCurrentUser(data)
  // 当前登录用户。
  const order = new Map<string, number>()
  // 目标顺序：itemKey → 目标位置。
  for (const key of Array.isArray(itemKeys) ? itemKeys : []) {
    const itemKey = String(key || '').trim()
    // 本次请求里的固定项键。
    if (itemKey && !order.has(itemKey)) order.set(itemKey, order.size)
  }
  const slots: number[] = []
  // 当前用户的记录在总数组里占用的下标，升序。
  data.pinnedLaunchers.forEach((item, index) => { if (item.userId === user.id) slots.push(index) })
  const sorted = slots.map((index) => data.pinnedLaunchers[index]).sort((left, right) => {
    const leftRank = order.get(left.itemKey)
    // 左边记录的目标位置。
    const rightRank = order.get(right.itemKey)
    // 右边记录的目标位置。
    if (leftRank === undefined && rightRank === undefined) return 0
    if (leftRank === undefined) return 1
    if (rightRank === undefined) return -1
    return leftRank - rightRank
  })
  // 放回原来那批下标上，其他账号的记录一个不动。
  slots.forEach((index, position) => { data.pinnedLaunchers[index] = sorted[position] })
  return getCurrentUserPinnedLaunchers(data)
}

/**
 * 记录应用或插件的最近启动信息。
 */
function addRecentLauncherRecord(data: AppData, payload: RecentLauncherPayload): RecentLauncherRecord[] {
  // 调试插件不进最近使用。渲染层分不出调试插件和普通本地插件，进插件时是无条件上报的，
  // 所以写入侧的闸门放在这里；读取侧的 normalizeRecentLaunchers 负责清历史记录。
  // 直接返回现有列表，渲染层拿到的就是不含它的那一份。
  if (payload.itemType === 'plugin') {
    const devPluginCode = resolveBasePluginCode(payload.pluginCode, payload.itemKey)
    // 本次上报对应的插件编码。
    if (devPluginCode && collectDevPluginCodes(data.devPlugins).has(devPluginCode)) return data.recentLaunchers
  }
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
 * 追加搜索历史并按设置限制数量。
 */
function addSearchHistoryRecord(data: AppData, payload: Omit<SearchHistoryRecord, 'id' | 'createdAt'>): SearchHistoryRecord[] {
  if (!data.settings.searchHistoryEnabled) return data.searchHistory
  // 写入侧的权威闸门放在这里，渲染层那道只是为了少发一次 IPC。
  // 规则和 normalizeSearchHistory 同源，避免两处各写一份、日后改一处漏一处。
  if (!isSearchHistoryEligible(payload.resultType)) return data.searchHistory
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
 * 清单里允许出现的剪贴板识别类型；与 server/src/store.ts 的 CLIPBOARD_MATCH_TYPES 对齐。
 */
const pluginClipboardMatchTypes = ['json', 'regex', 'url', 'timestamp', 'color', 'image', 'file'] as const
/**
 * 清单里允许出现的功能点指令类型；与 PluginFeatureCmd 的联合类型对齐。
 */
const pluginFeatureCmdTypes = ['regex', 'over', 'img', 'file'] as const

/**
 * 归一化清单里的剪贴板识别规则。
 *
 * 商店安装（plugin:install-remote）与开发者专区的本地调试插件共用这一份：两条路径以前各写各的，
 * 本地调试那条干脆没接，插件在开发者专区里声明的识别规则与功能点指令一律失效。认不出来的规则丢掉
 * 而不是抛错——调试期清单写错一个字段不该让整个插件登记不上，但也不能悄悄留一条永远不匹配的死规则。
 */
function normalizePluginClipboardRules(value: unknown): PluginClipboardRule[] {
  if (!Array.isArray(value)) return []
  // 收下来的规则。
  const rules: PluginClipboardRule[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    // 原始规则对象。
    const rule = raw as Record<string, unknown>
    // 声明的匹配类型。
    const matchType = rule.matchType == null ? undefined : String(rule.matchType)
    if (matchType && !(pluginClipboardMatchTypes as readonly string[]).includes(matchType)) continue
    // matchType=regex 用的正则。
    const regex = rule.regex != null ? String(rule.regex) : undefined
    // 声明了 regex 却没有正则：这条永远匹配不上，直接丢。
    if (matchType === 'regex' && !regex) continue
    rules.push({
      name: String(rule.name || '规则'),
      pattern: String(rule.pattern || ''),
      example: String(rule.example || ''),
      action: String(rule.action || ''),
      matchType: matchType as PluginClipboardRule['matchType'],
      extensions: matchType === 'file' ? normalizePluginFileExtensions(rule.extensions) : undefined,
      regex,
      regexFlags: rule.regexFlags != null ? String(rule.regexFlags) : undefined
    })
  }
  return rules
}

/**
 * 归一化清单里的功能点与触发指令，口径同上。
 */
function normalizePluginFeatures(value: unknown): PluginFeatureItem[] {
  if (!Array.isArray(value)) return []
  // 收下来的功能点。
  const features: PluginFeatureItem[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    // 原始功能点对象。
    const feature = raw as Record<string, unknown>
    if (!feature.name) continue
    // 字符串指令原样保留，对象指令只认白名单里的 type。
    const cmds = Array.isArray(feature.cmds)
      ? feature.cmds.filter((cmd) => typeof cmd === 'string' || (Boolean(cmd) && typeof cmd === 'object' && (pluginFeatureCmdTypes as readonly string[]).includes(String((cmd as Record<string, unknown>).type))))
        .map((cmd) => typeof cmd === 'object' && cmd.type === 'file'
          ? { ...cmd, extensions: normalizePluginFileExtensions(cmd.extensions) } : cmd) as PluginFeatureCmd[]
      : undefined
    // 白名单指令与规范化后的文件扩展名配置。
    features.push({ name: String(feature.name), description: String(feature.description || ''), code: feature.code != null ? String(feature.code) : undefined, cmds })
  }
  return features
}

/** 单个插件的动态搜索入口条数上限。 */
const PLUGIN_DYNAMIC_FEATURE_LIMIT = 50

/**
 * 收窄插件交来的一条动态功能。
 *
 * 走 `normalizePluginFeatures` 同一个口径（单条包成数组喂给它），这样「什么算合法功能点」
 * 只有一份实现——manifest 的 features 与运行期的 setFeature 用同一套判据，不会出现
 * 「装的时候收、运行期不收」这类不一致。
 *
 * 额外要求 **`code` 必填**：动态功能是给 `removeFeature` 用的，没有 code 就删不掉，
 * 只能靠重装插件清理。manifest 里的 features 允许省 code（退化成 'main'），
 * 但那是静态声明，不存在「删不掉」的问题。
 */
function normalizePluginDynamicFeature(value: unknown): PluginFeatureItem | null {
  const normalized = normalizePluginFeatures([value])
  const feature = normalized[0]
  if (!feature) return null
  if (!feature.code || !feature.code.trim()) return null
  return feature
}

/**
 * 新增或覆盖一条动态搜索入口。
 *
 * 同 code 视为覆盖（与 uTools 的 setFeature 一致）：插件改一个入口的触发词时不必先删再加，
 * 那中间会有一个「入口短暂消失」的窗口，搜索时正好撞上就会漏掉它。
 */
function setPluginDynamicFeature(payload: unknown): boolean {
  const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const pluginCode = String(input.pluginCode || '').trim()
  // 归属插件编码（渲染层注入）。
  if (!pluginCode) return false
  const feature = normalizePluginDynamicFeature(input.feature)
  if (!feature) return false
  const data = readData()
  const plugin = data.plugins.find((item) => item.code === pluginCode)
  // 目标插件记录。
  if (!plugin) return false
  const current = Array.isArray(plugin.dynamicFeatures) ? plugin.dynamicFeatures : []
  const existingIndex = current.findIndex((item) => item.code === feature.code)
  // 同 code 的既有条目位置；-1 表示新增。
  if (existingIndex < 0 && current.length >= PLUGIN_DYNAMIC_FEATURE_LIMIT) return false
  const next = existingIndex >= 0
    ? current.map((item, index) => (index === existingIndex ? feature : item))
    : [...current, feature]
  data.plugins = data.plugins.map((item) => (item.code === pluginCode ? { ...item, dynamicFeatures: next } : item))
  appendLog(data, 'plugin', pluginCode, `Set dynamic feature ${feature.code}`)
  writeData(data)
  broadcastAppDataChanged('settings')
  return true
}

/** 读取某个插件已存的动态搜索入口（字段缺失或形状不对时回空数组）。 */
function readPluginDynamicFeatures(data: AppData, pluginCode: string): PluginFeatureItem[] {
  const plugin = data.plugins.find((item) => item.code === pluginCode)
  return Array.isArray(plugin?.dynamicFeatures) ? plugin.dynamicFeatures : []
}

/** 列出某个插件的动态搜索入口；`codes` 给了就只回这几条。 */
function listPluginDynamicFeatures(payload: unknown): PluginFeatureItem[] {
  const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const pluginCode = String(input.pluginCode || '').trim()
  if (!pluginCode) return []
  const current = readPluginDynamicFeatures(readData(), pluginCode)
  const requested = Array.isArray(input.codes) ? input.codes.map((item) => String(item || '')) : []
  // 没点名就全给；点名了按点名的顺序回，插件拿到的顺序与它问的一致。
  if (!requested.length) return current.map((item) => ({ ...item }))
  return requested
    .map((code) => current.find((item) => item.code === code))
    .filter((item): item is PluginFeatureItem => Boolean(item))
    .map((item) => ({ ...item }))
}

/** 移除一条动态搜索入口；不存在回 false。 */
function removePluginDynamicFeature(payload: unknown): boolean {
  const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const pluginCode = String(input.pluginCode || '').trim()
  const code = String(input.code || '').trim()
  if (!pluginCode || !code) return false
  const data = readData()
  const current = readPluginDynamicFeatures(data, pluginCode)
  const next = current.filter((item) => item.code !== code)
  if (next.length === current.length) return false
  data.plugins = data.plugins.map((item) => (item.code === pluginCode ? { ...item, dynamicFeatures: next } : item))
  appendLog(data, 'plugin', pluginCode, `Remove dynamic feature ${code}`)
  writeData(data)
  broadcastAppDataChanged('settings')
  return true
}

// 调试插件的静态托管服务见 ./devPluginServer：那里没有一行依赖 Electron，才能被冒烟脚本直接验证路径穿越。


/**
 * 把已登记的调试插件同步进插件列表。
 *
 * 每次 readData 都跑一遍，原因有二：sync:pull 会用服务端插件列表整体重建 plugins，
 * 调试插件不在服务端目录里会被冲掉；托管端口每次启动都变，存量记录里的 entry 必然过期。
 * 让这份登记做唯一事实来源，两个问题一起解决。
 */
function applyDevPlugins(data: AppData): void {
  const records = Array.isArray(data.devPlugins) ? data.devPlugins : []
  // 已登记的调试插件。
  data.devPlugins = records
  setDevPluginRoots(records.map((record) => [record.code, record.directory] as [string, string]))
  // 监听同一份登记表：dist 一变就自动重新登记，省掉手动点「重新加载」。幂等，读一次数据跑一次也没关系。
  syncDevPluginWatchers(records.map((record) => [record.code, record.directory] as [string, string]))
  if (!records.length) return

  const byCode = new Map(data.plugins.map((plugin) => [plugin.code, plugin]))
  // 现有插件按编码索引。
  // 从当前最大 ID 往上递增，而不是每次都 nextId(data.plugins)：后者读的是没被这轮循环
  // 改动过的原列表，一次挂两个新插件就会发出同一个 ID，启动器按 id 做 key 会渲染错行。
  let nextPluginId = nextId(data.plugins)
  // 下一个可用的插件 ID。
  for (const record of records) {
    // 目录被移走或删掉时不再挂进列表：留着只会得到一个点开必然报错的磁贴。
    if (!existsSync(join(record.directory, record.entryFile))) {
      byCode.delete(record.code)
      continue
    }
    const existing = byCode.get(record.code)
    // 同编码的已有插件记录。
    byCode.set(record.code, {
      ...existing,
      id: existing?.id || nextPluginId++,
      name: record.name,
      code: record.code,
      description: record.description,
      keywords: record.keywords.length ? record.keywords : [record.code],
      enabled: existing?.enabled ?? true,
      pluginType: 'local',
      entry: buildDevPluginEntryUrl(record.code, record.entryFile, record.revision),
      // 包内图标路径要补成静态服务地址，否则会被渲染层当成字符图标（顶栏显示「ic」）。
      icon: resolveDevPluginIconUrl(record.code, record.icon, record.directory),
      version: record.version,
      author: existing?.author || 'Local Debug',
      permissions: record.permissions,
      // 清单是调试插件的唯一事实来源：声明了什么就挂什么，别去继承旧记录的残留。
      clipboardRules: record.clipboardRules || [],
      features: record.features || [],
      config: existing?.config || record.config
    })
  }
  data.plugins = Array.from(byCode.values())
}

/** 生成开发者专区里展示的调试插件状态。 */
function listDevPluginStatus(data: AppData): DevPluginStatus[] {
  return (data.devPlugins || []).map((record) => ({
    ...record,
    // 开发者专区那一栏同样要看到真图标，所以这里也要解析，不能只给入口。
    icon: resolveDevPluginIconUrl(record.code, record.icon, record.directory),
    available: existsSync(join(record.directory, record.entryFile)),
    entryUrl: buildDevPluginEntryUrl(record.code, record.entryFile, record.revision)
  }))
}

/**
 * 校验选中的目录并生成一条调试插件登记。
 *
 * 校验口径与服务端的插件包校验对齐（编码格式、入口必须是包内 .js/.mjs），
 * 目的是让本地调试能跑通的插件，提交审核时不会再因为这些基本项被打回。
 */
function buildDevPluginRecord(directory: string): DevPluginRecord {
  const manifestPath = join(directory, 'manifest.json')
  // 插件清单路径。
  if (!existsSync(manifestPath)) throw new Error('所选目录下没有 manifest.json，请选择构建后的 dist 目录')

  const manifest = readPluginManifest(manifestPath)
  // 插件清单。
  const code = String(manifest.code || '').trim()
  // 插件编码。
  if (!/^[a-z][a-z0-9_]{1,49}$/.test(code)) throw new Error('插件编码需为 2-50 位小写字母开头的 snake_case')
  if (builtinPluginCodes.has(code)) throw new Error(`编码 ${code} 与内置插件冲突，请换一个`)
  if (isOfficialPluginCode(code)) throw new Error(`编码 ${code} 与官方插件冲突，请换一个`)

  const entryFile = String(manifest.entry || 'index.js').replace(/\\/g, '/').replace(/^\/+/, '')
  // 包内入口相对路径。
  if (entryFile.split('/').some((segment) => segment === '..')) throw new Error('入口路径不能跳出插件目录')
  if (!/\.(js|mjs)$/i.test(entryFile)) throw new Error('入口必须是包内的 .js 或 .mjs 文件')
  if (!existsSync(join(directory, entryFile))) throw new Error(`入口文件不存在：${entryFile}`)

  return {
    code,
    name: String(manifest.name || code).trim() || code,
    directory,
    entryFile,
    version: String(manifest.version || '1.0.0'),
    description: String(manifest.description || '本地调试插件'),
    icon: manifest.icon ? String(manifest.icon) : undefined,
    keywords: Array.isArray(manifest.keywords) ? manifest.keywords.map(String) : [code],
    permissions: Array.isArray(manifest.permissions) ? manifest.permissions.map(String) : [],
    config: manifest.config || {},
    clipboardRules: normalizePluginClipboardRules(manifest.clipboardRules),
    features: normalizePluginFeatures(manifest.features),
    revision: 1,
    addedAt: new Date().toISOString()
  }
}

/**
 * 登记（或按编码覆盖）一个调试插件目录，并把它挂进当前插件列表。
 *
 * 同编码覆盖而不是拒绝：调试期反复选同一个目录是常态，报「已存在」只会逼使用者
 * 先去删一遍再选一遍。
 */
async function registerDevPlugin(directory: string, options: { log?: boolean } = {}): Promise<{ devPlugins: DevPluginStatus[]; plugins: PluginRecord[]; record: DevPluginRecord }> {
  const record = buildDevPluginRecord(directory)
  // 校验通过的登记信息。
  await ensureDevPluginServer()

  const data = readData()
  // 当前应用数据。
  assertAuthenticatedSession(data)
  // 登记调试插件前再次确认当前登录态有效。
  const existing = (data.devPlugins || []).find((item) => item.code === record.code)
  // 同编码的已有登记。
  // 保留首次登记时间：这一栏是给人看「什么时候加进来的」，覆盖一次就重置会失去意义。
  // revision 反过来必须递增——重新选目录本身就是一次「请重新加载」。
  const next = { ...record, addedAt: existing?.addedAt || record.addedAt, revision: (existing?.revision || 0) + 1 }
  // 落库的登记信息。
  data.devPlugins = [...(data.devPlugins || []).filter((item) => item.code !== record.code), next]
  applyDevPlugins(data)
  // 自动重载一轮构建可能触发十几次，全写进操作日志会把用户真正做过的事挤出去（日志只留 500 条）。
  if (options.log !== false) appendLog(data, 'plugin', record.code, `Register debug plugin from ${directory}`)
  writeData(data)
  return { devPlugins: listDevPluginStatus(data), plugins: data.plugins, record: next }
}

const autoReloadingDevPlugins = new Set<string>()
// 正在自动重载的调试插件编码，防止同一轮构建的余波叠出多次登记。
const autoReloadPendingDevPlugins = new Set<string>()
// 重载进行中又来了新变化：记一笔，等这一轮收尾再补一次，不把最后一次改动丢掉。

/**
 * dist 目录变化后自动重新登记一个调试插件。
 *
 * 走的就是「重新加载」按钮那条路（registerDevPlugin → 刷独立窗口 → 广播），
 * 所以手动与自动两种方式拿到的结果完全一致，不存在两套刷新逻辑。
 *
 * 失败只记日志、不弹窗：构建到一半被监听到是常态（比如 manifest.json 还没写完），
 * 那时报错只是噪音——下一次构建完成会再触发一遍，成功了自然就好了。
 */
async function autoReloadDevPlugin(code: string): Promise<void> {
  if (autoReloadingDevPlugins.has(code)) {
    // 这一轮还没跑完：先记下，收尾时再补跑一次，免得两次构建挨得太近时后一次被吞掉。
    autoReloadPendingDevPlugins.add(code)
    return
  }
  const existing = (readData().devPlugins || []).find((item) => item.code === code)
  // 已登记的调试插件；期间被移除的话直接收工。
  if (!existing) return
  autoReloadingDevPlugins.add(code)
  try {
    const result = await registerDevPlugin(existing.directory, { log: false })
    // 重新登记的结果。
    refreshPluginWindowsByCode(result.record.code, result.plugins)
    broadcastDevPluginsChanged()
  } catch (error) {
    console.warn('[ToolZen] Auto reload debug plugin failed:', formatErrorLogMessage(error, '未知错误'))
  } finally {
    autoReloadingDevPlugins.delete(code)
    if (autoReloadPendingDevPlugins.delete(code)) void autoReloadDevPlugin(code)
  }
}

/**
 * 递归扫描快捷方式文件。
 */
function scanShortcutFiles(directory: string, files: string[] = []): string[] { if (!existsSync(directory)) return files; try { for (const entry of readdirSync(directory)) { const entryPath = join(directory, entry); const entryStat = statSync(entryPath); if (entryStat.isDirectory()) scanShortcutFiles(entryPath, files); if (entryStat.isFile() && isLaunchableApplicationFile(entry)) files.push(entryPath) } } catch { return files } return files }

/**
 * 递归扫描 macOS 应用包；应用包本身是目录，不能沿用 Windows 快捷方式扫描器。
 */
async function scanMacApplicationBundles(directory: string, files: string[] = []): Promise<string[]> {
  if (!existsSync(directory)) return files
  let entries
  // 当前目录下的目录项。
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return files
  }
  for (const entry of entries) {
    const entryPath = join(directory, entry.name)
    // 当前目录项的完整路径。
    if (entry.name.toLowerCase().endsWith('.app') && (entry.isDirectory() || entry.isSymbolicLink())) {
      files.push(entryPath)
      continue
    }
    if (!entry.isDirectory()) continue
    await scanMacApplicationBundles(entryPath, files)
  }
  return files
}

/**
 * 收集当前平台的应用入口路径。
 */
async function collectApplicationEntryPaths(applicationDirectories: string[]): Promise<string[]> {
  if (process.platform === 'darwin') {
    const directoryResults = await Promise.all(applicationDirectories.map((directory) => scanMacApplicationBundles(directory)))
    // 各 macOS 应用目录的异步扫描结果。
    return Array.from(new Set(directoryResults.flat()))
  }
  if (process.platform === 'linux') {
    return Array.from(new Set(applicationDirectories.flatMap((directory) => scanLinuxDesktopEntries(directory))))
  }
  return Array.from(new Set(applicationDirectories.flatMap((directory) => scanShortcutFiles(directory))))
}

/**
 * 递归扫描 Linux 的 .desktop 应用入口文件。
 */
function scanLinuxDesktopEntries(directory: string, files: string[] = []): string[] {
  if (!existsSync(directory)) return files
  try {
    for (const entry of readdirSync(directory)) {
      const entryPath = join(directory, entry)
      // 当前目录项的完整路径。
      const entryStat = statSync(entryPath)
      // 当前目录项状态。
      if (entryStat.isDirectory()) scanLinuxDesktopEntries(entryPath, files)
      else if (entryStat.isFile() && entry.toLowerCase().endsWith('.desktop')) files.push(entryPath)
    }
  } catch {
    return files
  }
  return files
}

/**
 * 判断文件是否为可启动的应用入口。
 */
function isLaunchableApplicationFile(fileName: string): boolean {
  const normalizedFileName = fileName.toLowerCase()
  // 标准化后的文件名。
  return normalizedFileName.endsWith('.lnk') || normalizedFileName.endsWith('.appref-ms') || normalizedFileName.endsWith('.app') || normalizedFileName.endsWith('.desktop')
}

/**
 * 提取本地应用展示名称。
 */
function getApplicationDisplayName(filePath: string): string {
  const fileName = basename(filePath) || 'Unknown'
  // 文件名。
  return fileName.replace(/\.(lnk|appref-ms|app|desktop)$/i, '')
}

/**
 * 展开 Windows 环境变量。
 */
function expandWindowsEnvironmentVariables(value: string): string {
  return value.replace(/%([^%]+)%/g, (_match, variableName: string) => process.env[variableName] || '')
}

/**
 * 规范化快捷方式图标路径。
 *
 * 不再按逗号切分：Electron 已经把图标序号单独放在 iconIndex 里，
 * 而路径本身完全可能含逗号（如「C:\Program Files\Foo, Inc\app.exe」），
 * 切一刀反而会把好路径截断。
 */
function normalizeShortcutIconPath(value: string): string {
  return expandWindowsEnvironmentVariables(value.trim())
}

/**
 * 把快捷方式登记的相对图标路径还原成绝对路径。
 *
 * 少数安装包会把图标写成「bin\app.ico」这种相对形式（nvm 就是），
 * 不还原就会因为找不到文件而整个应用没有图标。
 */
function resolveShortcutIconPath(iconPath: string, workingDirectory: string, targetPath: string): string {
  if (!iconPath) return ''
  if (isAbsolute(iconPath)) return iconPath
  const baseDirectories = [workingDirectory, targetPath ? dirname(targetPath) : ''].filter(Boolean)
  // 相对路径可能的基准目录，按可信度排序。
  for (const baseDirectory of baseDirectories) {
    const resolvedPath = join(baseDirectory, iconPath)
    // 按当前基准目录还原出的绝对路径。
    if (existsSync(resolvedPath)) return resolvedPath
  }
  return iconPath
}

let linuxIconSearchDirectories: { themes: string[]; pixmaps: string[] } | null = null
// Linux 图标搜索目录缓存，避免为每个 .desktop 重复枚举主题。

/**
 * 收集 Linux 图标主题与 pixmaps 目录。
 */
function getLinuxIconSearchDirectories(): { themes: string[]; pixmaps: string[] } {
  if (linuxIconSearchDirectories) return linuxIconSearchDirectories
  const dataHome = process.env.XDG_DATA_HOME || join(app.getPath('home'), '.local', 'share')
  // XDG 用户数据目录。
  const dataDirectories = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(delimiter).filter(Boolean)
  // XDG 系统数据目录。
  const iconRoots = [join(app.getPath('home'), '.icons'), join(dataHome, 'icons'), ...dataDirectories.map((directory) => join(directory, 'icons'))]
  // 图标主题根目录。
  const themeDirectories: string[] = []
  // 实际存在的图标主题目录。
  for (const iconRoot of iconRoots) {
    try {
      for (const entry of readdirSync(iconRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) themeDirectories.push(join(iconRoot, entry.name))
      }
    } catch {
      continue
    }
  }
  const pixmaps = [join(dataHome, 'pixmaps'), ...dataDirectories.map((directory) => join(directory, 'pixmaps'))].filter(existsSync)
  // 传统 pixmaps 图标目录。
  linuxIconSearchDirectories = { themes: themeDirectories, pixmaps }
  return linuxIconSearchDirectories
}

/**
 * 把 Linux .desktop 的 Icon 字段解析成可直接读取的图标文件。
 */
function resolveLinuxDesktopIconPath(iconValue: string, desktopFilePath: string): string {
  const icon = iconValue.trim()
  // .desktop 中登记的图标值。
  if (!icon) return ''
  if (isAbsolute(icon) && existsSync(icon)) return icon
  if (icon.includes('/')) {
    const relativePath = join(dirname(desktopFilePath), icon)
    // 相对 .desktop 文件还原出的图标路径。
    if (existsSync(relativePath)) return relativePath
  }
  const iconExtension = extname(icon)
  // 图标值自带的扩展名。
  const fileNames = iconExtension ? [icon] : [icon + '.png', icon + '.svg', icon + '.xpm']
  // 可能的图标文件名。
  const sizes = ['512x512', '256x256', '128x128', '96x96', '64x64', '48x48', '32x32', 'scalable', 'symbolic', '']
  // 按清晰度排序的主题尺寸目录。
  const contexts = ['apps', 'applications', 'legacy', 'categories', 'actions', 'devices', 'mimetypes', 'places', 'status']
  // 桌面入口可能使用的图标分类目录。
  const searchDirectories = getLinuxIconSearchDirectories()
  // Linux 图标搜索目录。
  for (const pixmapDirectory of searchDirectories.pixmaps) {
    for (const fileName of fileNames) {
      const candidate = join(pixmapDirectory, fileName)
      // pixmaps 下的候选图标。
      if (existsSync(candidate)) return candidate
    }
  }
  for (const themeDirectory of searchDirectories.themes) {
    for (const size of sizes) {
      for (const context of contexts) {
        for (const fileName of fileNames) {
          const candidate = join(themeDirectory, size, context, fileName)
          // 图标主题下的候选图标。
          if (existsSync(candidate)) return candidate
        }
      }
    }
  }
  return ''
}

/**
 * 解析 .desktop 的 Exec 命令行，移除桌面环境专用字段码并保留可执行参数。
 */
function parseDesktopExec(value: string): string[] {
  const args: string[] = []
  // 解析后的命令参数。
  let current = ''
  // 当前正在构建的参数。
  let quote = ''
  // 当前引号类型。
  let escaped = false
  // 下一个字符是否按字面处理。
  const pushCurrent = (): void => {
    if (current) args.push(current)
    current = ''
  }
  // 收束一个完整的参数。
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]
    // 当前字符。
    if (escaped) {
      current += character
      escaped = false
      continue
    }
    if (character === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (character === quote) quote = ''
      else current += character
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (/\s/.test(character)) {
      pushCurrent()
      continue
    }
    if (character === '%' && index + 1 < value.length) {
      const fieldCode = value[index + 1]
      // Desktop Entry 字段码，例如 %U、%f、%i；这些值由桌面环境注入，不能原样传给程序。
      index += 1
      if (fieldCode === '%') current += '%'
      continue
    }
    current += character
  }
  if (escaped) current += '\\'
  pushCurrent()
  return args
}

/**
 * 读取 Linux .desktop 文件并转换为统一的应用启动信息。
 */
function getLinuxDesktopApplicationDetails(filePath: string): ShortcutApplicationDetails | null {
  try {
    const lines = readFileSync(filePath, 'utf-8').split(/\r?\n/)
    // .desktop 文件行。
    let inDesktopEntry = false
    // 是否正在读取 Desktop Entry 段。
    let type = ''
    // 桌面入口类型。
    let name = ''
    // 应用名称。
    let localizedName = ''
    // 本地化名称兜底。
    let exec = ''
    // 应用启动命令。
    let icon = ''
    // 应用图标路径或名称。
    let workingDirectory = ''
    // 应用工作目录。
    let hidden = false
    // 是否隐藏入口。
    let noDisplay = false
    // 是否不在应用菜单显示。
    for (const line of lines) {
      const trimmed = line.trim()
      // 去掉空白后的配置行。
      if (trimmed === '[Desktop Entry]') {
        inDesktopEntry = true
        continue
      }
      if (trimmed.startsWith('[')) {
        inDesktopEntry = false
        continue
      }
      if (!inDesktopEntry || !trimmed || trimmed.startsWith('#')) continue
      const separator = trimmed.indexOf('=')
      // 配置键和值之间的分隔位置。
      if (separator <= 0) continue
      const key = trimmed.slice(0, separator)
      // 配置键。
      const value = trimmed.slice(separator + 1).trim()
      // 配置值。
      if (key === 'Type') type = value
      else if (key === 'Name') name = value
      else if (key.startsWith('Name[')) localizedName = localizedName || value
      else if (key === 'Exec') exec = value
      else if (key === 'Icon') icon = value
      else if (key === 'Path') workingDirectory = value
      else if (key === 'Hidden') hidden = value.toLowerCase() === 'true'
      else if (key === 'NoDisplay') noDisplay = value.toLowerCase() === 'true'
    }
    if ((type && type !== 'Application') || hidden || noDisplay) return null
    const commandParts = parseDesktopExec(exec)
    // 拆分后的可执行命令与参数。
    if (!commandParts.length) return null
    return {
      targetPath: filePath,
      iconPath: resolveLinuxDesktopIconPath(icon, filePath),
      iconIndex: 0,
      args: commandParts.slice(1).join(' '),
      workingDirectory,
      displayName: localizedName || name,
      launchCommand: commandParts[0],
      launchArgs: commandParts.slice(1)
    }
  } catch {
    return null
  }
}

/**
 * 读取快捷方式应用详情。
 */
function getShortcutApplicationDetails(filePath: string): ShortcutApplicationDetails {
  if (!filePath.toLowerCase().endsWith('.lnk')) return { targetPath: '', iconPath: '', iconIndex: 0, args: '', workingDirectory: '' }
  try {
    const shortcutDetails = shell.readShortcutLink(filePath)
    // 快捷方式详情。
    const targetPath = expandWindowsEnvironmentVariables(shortcutDetails.target || '')
    // 快捷方式目标路径。
    const workingDirectory = expandWindowsEnvironmentVariables(shortcutDetails.cwd || '')
    // 快捷方式工作目录。
    const iconPath = resolveShortcutIconPath(normalizeShortcutIconPath(shortcutDetails.icon || ''), workingDirectory, targetPath)
    // 快捷方式图标路径。
    return {
      targetPath,
      iconPath,
      iconIndex: Number.isFinite(shortcutDetails.iconIndex) ? Number(shortcutDetails.iconIndex) : 0,
      args: (shortcutDetails.args || '').trim(),
      workingDirectory
    }
  } catch {
    return { targetPath: '', iconPath: '', iconIndex: 0, args: '', workingDirectory: '' }
  }
}

/**
 * 生成应用去重键。
 *
 * 必须带上启动参数：不少入口共用同一个宿主程序，只靠目标路径去重会让
 * 后来的那个被静默吃掉（便笺被 OneNote 吃掉、PyDoc 被 Python 吃掉都是这么来的）。
 */
function getApplicationDedupeKey(filePath: string, name: string, targetPath: string, args: string): string {
  const normalizedTargetPath = targetPath.trim().toLowerCase()
  // 标准化目标路径。
  if (normalizedTargetPath) return normalizedTargetPath + '\u0000' + args.trim().toLowerCase()
  const normalizedName = name.trim().toLowerCase()
  // 标准化应用名称。
  return normalizedName || filePath.toLowerCase()
}

/**
 * 判断快捷方式是否为非启动入口。
 *
 * 只看应用名与目标文件名，不看快捷方式的完整路径：路径里任何一层目录带上
 * update / help 之类的词，都会让整个目录下的正常应用一起被误杀。
 */
function isNonLaunchShortcut(filePath: string, name: string, targetPath: string): boolean {
  const normalizedName = name.trim().toLowerCase()
  // 标准化快捷方式名称。
  const targetFileName = basename(targetPath.trim().toLowerCase())
  // 目标文件名。
  const metadataText = [normalizedName, targetFileName].join(' ')
  // 可用于判断的元信息文本。
  const blockedPattern = /\b(uninstall|uninstaller|unins|uninst|remove|repair|modify|maintenance|updater|manual|readme|license|homepage|documentation)\b/i
  // 非启动入口关键词。注意这里不含 cleanup：磁盘清理是正经的系统工具。
  if (blockedPattern.test(metadataText)) return true
  // 中文关键词只能用包含判断：\b 的词边界基于 [A-Za-z0-9_]，对中文恒不成立。
  const blockedChineseKeywords = ['卸载', '反安装', '移除', '修复', '帮助', '说明文档', '许可协议', '官网', '访问网站']
  // 非启动入口的中文关键词。
  if (blockedChineseKeywords.some((keyword) => normalizedName.includes(keyword))) return true
  if (targetFileName.startsWith('unins') || targetFileName.includes('uninstall')) return true
  return false
}

/**
 * 解码 Info.plist XML 字符串中的基础实体。
 */
function decodePlistXmlValue(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

/**
 * 从 macOS 应用包的 XML Info.plist 中读取主图标名称。
 * 二进制 plist 无法直接解析时返回空值，由资源目录枚举兜底。
 */
function readMacBundleIconName(applicationPath: string): string {
  const infoPlistPath = join(applicationPath, 'Contents', 'Info.plist')
  // 应用包元数据文件。
  try {
    const content = readFileSync(infoPlistPath, 'utf-8')
    // Info.plist 文本内容。
    const iconMatch = content.match(/<key>\s*CFBundleIcon(?:File|Name)\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/i)
    // 主图标字段匹配结果。
    return iconMatch ? decodePlistXmlValue(iconMatch[1].trim()) : ''
  } catch {
    return ''
  }
}

/**
 * 直接定位 macOS 应用包中的 ICNS 图标，避开可能触发原生崩溃的 app.getFileIcon。
 */
function resolveMacApplicationIconPath(applicationPath: string): string {
  if (!applicationPath.toLowerCase().endsWith('.app')) return ''
  const resourcesDirectory = join(applicationPath, 'Contents', 'Resources')
  // 应用包资源目录。
  if (!existsSync(resourcesDirectory)) return ''
  const configuredIconName = readMacBundleIconName(applicationPath)
  // Info.plist 登记的主图标名称。
  if (configuredIconName) {
    const normalizedIconName = configuredIconName.toLowerCase().endsWith('.icns') ? configuredIconName : configuredIconName + '.icns'
    // 补齐扩展名后的主图标文件名。
    const configuredIconPath = join(resourcesDirectory, normalizedIconName)
    // Info.plist 指向的主图标路径。
    if (existsSync(configuredIconPath)) return configuredIconPath
  }
  try {
    const iconCandidates = readdirSync(resourcesDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.icns'))
      .map((entry) => {
        const path = join(resourcesDirectory, entry.name)
        // 当前 ICNS 图标路径。
        let size = 0
        // 图标文件大小，用于优先选择包含更多清晰度层级的主图标。
        try { size = statSync(path).size } catch { size = 0 }
        return { path, size }
      })
      .sort((left, right) => right.size - left.size)
    // 资源目录内按文件大小降序排列的 ICNS 图标。
    return iconCandidates[0]?.path || ''
  } catch {
    return ''
  }
}

/**
 * 计算应用图标的来源文件与序号。
 *
 * 快捷方式登记的图标优先，其次是目标程序本身。图标序号只对前者有意义，
 * 退到目标程序时必须归零，否则会拿着别人的序号去别人的文件里取图标。
 */
function getApplicationIconSource(application: ScannedApplication): ApplicationIconSource {
  const iconPath = application.iconPath || ''
  // 快捷方式登记的图标路径。
  if (iconPath && existsSync(iconPath)) return { path: iconPath, index: application.iconIndex }
  if (process.platform === 'darwin') {
    const macIconPath = resolveMacApplicationIconPath(application.path)
    // macOS 应用包内的真实 ICNS 图标路径。
    if (macIconPath) return { path: macIconPath, index: 0 }
  }
  const targetPath = application.targetPath || ''
  // 应用目标路径。
  if (targetPath && existsSync(targetPath)) return { path: targetPath, index: 0 }
  return { path: application.path, index: 0 }
}

let applicationIconBackfillRunning = false
// 后台图标补齐是否正在进行，避免多次扫描叠加出并行的提取任务。
const nativeIconExtractionBatchSize = 8
// macOS/Linux 每批推送的图标数量；系统图标接口串行读取，避免 macOS ARM 线程池崩溃。
const macIconConversionTimeoutMs = 10000
// 单个 ICNS 转 PNG 的最长等待时间。

/**
 * 使用 macOS 系统自带 sips 将 ICNS 转成 PNG，避免调用 Electron 的 macOS 图标接口。
 */
async function convertMacIcnsToPng(iconPath: string, cacheKey: string): Promise<Buffer | undefined> {
  if (process.platform !== 'darwin' || !iconPath.toLowerCase().endsWith('.icns')) return undefined
  const temporaryDirectory = join(app.getPath('temp'), 'toolzen-mac-icon-cache')
  // macOS 图标转换临时目录。
  const outputPath = join(temporaryDirectory, cacheKey + '.png')
  // 当前图标的临时 PNG 路径。
  try {
    mkdirSync(temporaryDirectory, { recursive: true })
    unlinkSync(outputPath)
  } catch {
    // 输出文件不存在时无需清理，目录创建失败会在启动子进程时处理。
  }
  const converted = await new Promise<boolean>((resolve) => {
    const child = spawn('sips', ['-s', 'format', 'png', iconPath, '--out', outputPath], { stdio: 'ignore' })
    // 当前 ICNS 转换子进程。
    let settled = false
    // 转换结果是否已经完成。
    const timeoutTimer = setTimeout(() => {
      if (settled) return
      settled = true
      // macOS 的 sips 一般不会留子进程，但统一走进程树收尾，免得两套写法各自长歪。
      killProcessTree(child)
      resolve(false)
    }, macIconConversionTimeoutMs)
    // 转换超时定时器。
    child.on('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      resolve(false)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      resolve(code === 0 && existsSync(outputPath))
    })
  })
  if (!converted) return undefined
  try {
    return readFileSync(outputPath)
  } catch {
    return undefined
  } finally {
    try { unlinkSync(outputPath) } catch { /* 临时文件清理失败不影响图标缓存。 */ }
  }
}

/**
 * 串行提取 macOS 与 Linux 应用图标并写入缓存。
 *
 * macOS 只直接读取应用包内的 ICNS，完全避开 app.getFileIcon；该接口即使串行调用，
 * 在 macOS 26 ARM 上仍可能令 Electron 原生线程触发 SIGTRAP。Linux 保留系统接口兜底。
 */
async function extractNativeApplicationIcons(sources: ApplicationIconSource[]): Promise<Map<string, string>> {
  const extracted = new Map<string, string>()
  // 本批成功取得的图标。
  const uniqueSources = new Map<string, ApplicationIconSource>()
  // 按缓存键去重后的图标来源。
  for (const source of sources) {
    if (source.path) uniqueSources.set(getApplicationIconCacheKey(source), source)
  }
  for (const [cacheKey, source] of uniqueSources) {
    try {
      let dataUrl: string | undefined
      // 当前应用的缓存图标地址。
      if (process.platform === 'darwin') {
        const pngBuffer = await convertMacIcnsToPng(source.path, cacheKey)
        // sips 转换后的 PNG 数据。
        if (pngBuffer) dataUrl = cacheApplicationIcon(source, pngBuffer)
      } else {
        let icon = nativeImage.createFromPath(source.path)
        // 直接读取图片文件得到的图标。
        if (icon.isEmpty()) icon = await app.getFileIcon(source.path, { size: 'large' })
        if (!icon.isEmpty()) dataUrl = cacheApplicationIcon(source, icon.toPNG())
      }
      // 写入统一缓存后得到的图标地址。
      if (dataUrl) extracted.set(cacheKey, dataUrl)
    } catch {
      // 单个应用取图标失败时保留首字母兜底，不影响同批其他应用。
    }
  }
  return extracted
}

/**
 * 后台补齐尚未缓存的应用图标，每完成一批就推给界面。
 *
 * 不做数量限制：历史上单次只提取 60 张，应用多于这个数的机器上，剩下的会一直
 * 退到系统通用图标；而内存缓存又在重启后清空，于是「有些应用图标不对」反复出现。
 * 现在全部提取并落盘，只用分批来保证界面尽早看到图标。
 */
function scheduleApplicationIconBackfill(applications: ResolvedApplication[]): void {
  if (applicationIconBackfillRunning) return
  const missingSources = new Map<string, ApplicationIconSource>()
  // 尚无图标的应用图标来源，按缓存键去重。
  for (const applicationItem of applications) {
    if (applicationItem.icon) continue
    const source = getApplicationIconSource(applicationItem)
    // 当前应用的图标来源。
    if (!source.path) continue
    missingSources.set(getApplicationIconCacheKey(source), source)
  }
  if (missingSources.size === 0) return

  applicationIconBackfillRunning = true
  void (async () => {
    try {
      const batchSize = process.platform === 'win32' ? iconExtractionBatchSize : nativeIconExtractionBatchSize
      // 当前平台的图标回填批次大小。
      for (const batch of chunkIconSources(Array.from(missingSources.values()), batchSize)) {
        const extracted = process.platform === 'win32'
          ? await extractApplicationIcons(batch)
          : await extractNativeApplicationIcons(batch)
        // 本批提取到的图标。
        if (extracted.size === 0) continue
        broadcastApplicationIcons(extracted)
      }
    } finally {
      applicationIconBackfillRunning = false
    }
  })()
}

/** 冒烟预热的图标张数。一趟 PowerShell 就能跑完，够下面几条图标断言用。 */
const smokeIconWarmupCount = 8

/**
 * 冒烟专用：先同步提取一小批图标，把空的图标缓存烧热。
 *
 * 图标平时是「扫描先出列表、后台再慢慢补」的，scanLocalApplications 只交出已经落盘的那些。
 * 冒烟跑在隔离的 userData 里（见 scripts/smoke-desktop.mjs），icon-cache 是空的，
 * 不先等一批出来，那几条图标断言量到的必然是 0。反过来说，它们过去是靠开发机上那份
 * 用久了的缓存才绿的——「提取到底还灵不灵」其实一直没被测到。现在冷缓存上跑一遍，
 * 那段 PowerShell 提取脚本才算真的进了冒烟。
 *
 * 只取一小批、并且必须在建窗之前调用：
 * - 一小批是为了预算：整机几百张图标要跑好几趟 PowerShell，冒烟总共只有几十秒。
 * - 建窗之前是为了不打架：提取用的是 icon-cache/.tmp 下固定几个文件名（脚本、输入、结果），
 *   两趟同时跑会互相盖掉输入与结果。窗口一起来渲染层就拉应用列表、后台补齐随即启动，
 *   那之后再插一趟就是抢。
 * QQ 排在最前面：有三条断言专门盯着这一个应用，不能被别的应用挤出这一小批。
 */
async function warmApplicationIconsForSmoke(): Promise<void> {
  if (process.platform !== 'win32') return
  // 单独扫一次，不走 listLocalApplicationsDeduped：后者会顺手把后台补齐拉起来。
  const missing = (await scanLocalApplications()).filter((applicationItem) => !applicationItem.icon)
  // 尚无缓存图标的应用。
  const isQq = (name: string): boolean => name.trim().toLowerCase() === 'qq'
  const prioritized = [...missing.filter((item) => isQq(item.name)), ...missing.filter((item) => !isQq(item.name))].slice(0, smokeIconWarmupCount)
  // 本次预热的应用，QQ 优先。
  if (prioritized.length === 0) return
  await extractApplicationIcons(prioritized.map((applicationItem) => getApplicationIconSource(applicationItem)))
}

/**
 * 把新提取到的图标按缓存键推给渲染层。
 *
 * 推缓存键而不是整份列表：渲染层据此就地更新对应条目，既不打断当前的搜索输入，
 * 也不用为几张图标重传整个应用列表。
 */
function broadcastApplicationIcons(icons: Map<string, string>): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('application:icons-updated', Object.fromEntries(icons))
}

/**
 * 本机应用入口目录。
 */
function getApplicationScanDirectories(): string[] {
  if (process.platform === 'darwin') {
    return ['/Applications', '/System/Applications', join(app.getPath('home'), 'Applications')]
  }
  if (process.platform === 'linux') {
    const dataHome = process.env.XDG_DATA_HOME || join(app.getPath('home'), '.local', 'share')
    // XDG 用户数据目录，通常包含用户安装的 .desktop 文件。
    return [
      join(dataHome, 'applications'),
      '/usr/local/share/applications',
      '/usr/share/applications',
      app.getPath('desktop')
    ]
  }
  return [
    join(app.getPath('appData'), 'Microsoft\\Windows\\Start Menu\\Programs'),
    join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    app.getPath('desktop'),
    join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')
  ]
}

const applicationDirectoryWatchers: FSWatcher[] = []
// 已建立的应用目录监听器。
let applicationDirectoryChangeTimer: NodeJS.Timeout | null = null
// 目录变更的防抖定时器。

/** 目录变更后的防抖时长。一次软件安装会连续触发几十个文件事件，
 *  等它安静下来再扫，比每个事件都扫一遍划算得多。 */
const applicationDirectoryDebounceMs = 800

/**
 * 监听应用入口目录，让新装的软件不必等到下次启动就能被搜到。
 *
 * 监听建不起来（目录不存在、权限不足、平台不支持递归）时静默降级：
 * 窗口唤出时还有一次兜底刷新，不至于退回「必须重启客户端」的老问题。
 */
function watchApplicationDirectories(): void {
  if (process.platform !== 'win32' && process.platform !== 'darwin' && process.platform !== 'linux') return
  for (const directory of getApplicationScanDirectories()) {
    if (!existsSync(directory)) continue
    try {
      const watcher = watch(directory, { recursive: process.platform !== 'linux', persistent: false }, (_event, fileName) => {
        // 只关心应用入口文件；安装过程中的临时文件不必触发重扫。
        if (process.platform === 'win32' && fileName && !isLaunchableApplicationFile(String(fileName))) return
        if (applicationDirectoryChangeTimer) clearTimeout(applicationDirectoryChangeTimer)
        applicationDirectoryChangeTimer = setTimeout(() => {
          applicationDirectoryChangeTimer = null
          void listLocalApplicationsDeduped(true).then((applications) => {
            // 目录变更后的最新应用列表。
            if (!mainWindow || mainWindow.isDestroyed()) return
            mainWindow.webContents.send('application:changed', applications)
          }).catch(() => undefined)
        }, applicationDirectoryDebounceMs)
      })
      watcher.on('error', () => undefined)
      applicationDirectoryWatchers.push(watcher)
    } catch {
      continue
    }
  }
}

/**
 * 释放应用目录监听器。
 */
function stopWatchingApplicationDirectories(): void {
  if (applicationDirectoryChangeTimer) {
    clearTimeout(applicationDirectoryChangeTimer)
    applicationDirectoryChangeTimer = null
  }
  while (applicationDirectoryWatchers.length > 0) {
    try { applicationDirectoryWatchers.pop()?.close() } catch { continue }
  }
}

/**
 * 构建 Windows 系统管理工具候选项。
 *
 * Windows 的系统工具通常不是普通应用快捷方式：它们可能是 .msc、.cpl，
 * 或者需要参数的 rundll32/control 命令，所以不能只依赖开始菜单快捷方式扫描。
 */
function buildWindowsSystemApplications(): Array<Omit<LocalApplication, 'id' | 'icon'>> {
  if (process.platform !== 'win32') return []
  const windowsDirectory = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
  // Windows 系统目录。
  const systemDirectory = join(windowsDirectory, 'System32')
  // Windows System32 目录。
  const powershellPath = join(systemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // Windows PowerShell 可执行文件路径。
  const definitions: WindowsSystemToolDefinition[] = [
    { name: 'Windows 防火墙', command: join(systemDirectory, 'control.exe'), args: ['/name', 'Microsoft.WindowsFirewall'], keywords: ['防火墙', 'firewall', 'windows firewall', 'defender firewall'] },
    { name: '高级安全 Windows 防火墙', command: join(systemDirectory, 'wf.msc'), keywords: ['防火墙', '高级防火墙', 'advanced firewall', 'windows defender firewall', 'wf.msc'] },
    { name: '服务', command: join(systemDirectory, 'services.msc'), keywords: ['服务', '服务管理器', 'services', 'service', 'services.msc'] },
    { name: '环境变量', command: join(systemDirectory, 'rundll32.exe'), args: ['sysdm.cpl,EditEnvironmentVariables'], keywords: ['环境变量', '系统变量', '用户变量', 'environment variables', 'environment variable', 'env', 'path variable'] },
    { name: '系统属性', command: join(systemDirectory, 'sysdm.cpl'), keywords: ['系统属性', '高级系统设置', 'system properties', 'advanced system settings'] },
    { name: '任务管理器', command: join(systemDirectory, 'taskmgr.exe'), keywords: ['任务管理器', 'task manager', 'taskmgr'] },
    { name: '设备管理器', command: join(systemDirectory, 'devmgmt.msc'), keywords: ['设备管理器', '设备', '硬件', 'device manager', 'devmgmt'] },
    { name: '磁盘管理', command: join(systemDirectory, 'diskmgmt.msc'), keywords: ['磁盘管理', '磁盘', '分区', 'disk management', 'diskmgmt'] },
    { name: '计算机管理', command: join(systemDirectory, 'compmgmt.msc'), keywords: ['计算机管理', 'computer management', 'compmgmt'] },
    { name: '事件查看器', command: join(systemDirectory, 'eventvwr.msc'), keywords: ['事件查看器', '事件日志', '日志', 'event viewer', 'eventvwr'] },
    { name: '任务计划程序', command: join(systemDirectory, 'taskschd.msc'), keywords: ['任务计划', '计划任务', 'task scheduler', 'taskschd'] },
    { name: '注册表编辑器', command: join(systemDirectory, 'regedit.exe'), keywords: ['注册表', '注册表编辑器', 'registry', 'registry editor', 'regedit'] },
    { name: '系统信息', command: join(systemDirectory, 'msinfo32.exe'), keywords: ['系统信息', 'system information', 'msinfo32'] },
    { name: '资源监视器', command: join(systemDirectory, 'resmon.exe'), keywords: ['资源监视器', '资源', 'resource monitor', 'resmon'] },
    { name: '性能监视器', command: join(systemDirectory, 'perfmon.msc'), keywords: ['性能监视器', '性能', 'performance monitor', 'perfmon'] },
    { name: '本地安全策略', command: join(systemDirectory, 'secpol.msc'), keywords: ['本地安全策略', '安全策略', 'local security policy', 'secpol'] },
    { name: '组策略编辑器', command: join(systemDirectory, 'gpedit.msc'), keywords: ['组策略', '组策略编辑器', 'group policy', 'gpedit'] },
    { name: '网络连接', command: join(systemDirectory, 'ncpa.cpl'), keywords: ['网络连接', '网卡', '适配器', 'network connections', 'ncpa'] },
    { name: '程序和功能', command: join(systemDirectory, 'appwiz.cpl'), keywords: ['程序和功能', '卸载程序', '添加删除程序', 'programs and features', 'appwiz'] },
    { name: '电源选项', command: join(systemDirectory, 'powercfg.cpl'), keywords: ['电源选项', '电源', 'power options', 'powercfg'] },
    { name: '声音设置', command: join(systemDirectory, 'mmsys.cpl'), keywords: ['声音', '声音设置', '音频', 'sound', 'audio', 'mmsys'] },
    { name: '日期和时间', command: join(systemDirectory, 'timedate.cpl'), keywords: ['日期和时间', '时间设置', 'date and time', 'timedate'] },
    { name: 'Internet 选项', command: join(systemDirectory, 'inetcpl.cpl'), keywords: ['internet 选项', '浏览器设置', 'internet options', 'inetcpl'] },
    { name: '远程桌面连接', command: join(systemDirectory, 'mstsc.exe'), keywords: ['远程桌面', '远程连接', 'remote desktop', 'mstsc'] },
    { name: '控制面板', command: join(systemDirectory, 'control.exe'), keywords: ['控制面板', 'control panel', 'control'] },
    { name: '命令提示符', command: join(systemDirectory, 'cmd.exe'), keywords: ['命令提示符', '命令行', 'cmd', 'command prompt', 'terminal'] },
    { name: 'Windows PowerShell', command: powershellPath, keywords: ['powershell', 'powershell.exe', '命令行', '终端'] },
    { name: '证书管理器', command: join(systemDirectory, 'certmgr.msc'), keywords: ['证书管理器', '证书', 'certificate manager', 'certmgr'] },
    { name: '共享文件夹', command: join(systemDirectory, 'fsmgmt.msc'), keywords: ['共享文件夹', '共享', 'shared folders', 'fsmgmt'] },
    { name: '本地用户和组', command: join(systemDirectory, 'lusrmgr.msc'), keywords: ['本地用户', '用户和组', 'local users and groups', 'lusrmgr'] },
    { name: '打印管理', command: join(systemDirectory, 'printmanagement.msc'), keywords: ['打印管理', '打印机', 'print management', 'printmanagement'] }
  ]
  // Windows 系统工具定义。
  return definitions
    .filter((definition) => existsSync(definition.command))
    .map((definition) => {
      const keywords = [definition.name, definition.command, ...(definition.args || []), ...definition.keywords].join(',').toLowerCase()
      // 系统工具可搜索关键词。
      return {
        name: definition.name,
        path: definition.command,
        targetPath: definition.command,
        iconPath: definition.command,
        keywords,
        launchCommand: definition.command,
        launchArgs: definition.args
      }
    })
}

/**
 * 扫描本地应用快捷方式。
 *
 * 只做「列表」这一件事：图标取自磁盘缓存，命中不了就先空着，由
 * scheduleApplicationIconBackfill 在后台补齐后推给界面。扫描本身很快，
 * 不该被图标提取拖成秒级操作。
 */
async function scanLocalApplications(): Promise<ResolvedApplication[]> {
  const applicationDirectories = getApplicationScanDirectories()
  // 本机应用入口目录。
  const shortcutPaths = await collectApplicationEntryPaths(applicationDirectories)
  // 去重后的快捷方式路径。
  const applicationMap = new Map<string, ScannedApplication>()
  // 去重后的应用映射。
  // 不截断路径：截断会让新装软件因遍历顺序被静默丢弃，导致「搜不到」。
  for (const filePath of shortcutPaths.filter((shortcutPath) => isLaunchableApplicationFile(shortcutPath))) {
    const shortcutDetails = process.platform === 'darwin'
      ? { targetPath: filePath, iconPath: '', iconIndex: 0, args: '', workingDirectory: '', displayName: undefined }
      : process.platform === 'linux'
        ? getLinuxDesktopApplicationDetails(filePath)
      : getShortcutApplicationDetails(filePath)
    // 快捷方式应用详情。
    if (!shortcutDetails) continue
    const name = process.platform === 'linux'
      ? (shortcutDetails.displayName || getApplicationDisplayName(filePath))
      : getApplicationDisplayName(filePath)
    // 应用展示名称。
    const targetPath = shortcutDetails.targetPath
    // 应用目标路径。
    if (isNonLaunchShortcut(filePath, name, targetPath)) continue
    const dedupeKey = getApplicationDedupeKey(filePath, name, targetPath, shortcutDetails.args)
    // 应用去重键。
    if (!applicationMap.has(dedupeKey)) {
      applicationMap.set(dedupeKey, {
        name,
        path: filePath,
        targetPath,
        iconPath: shortcutDetails.iconPath,
        iconIndex: shortcutDetails.iconIndex,
        shortcutArgs: shortcutDetails.args,
        launchCommand: shortcutDetails.launchCommand,
        launchArgs: shortcutDetails.launchArgs,
        keywords: [name, filePath, targetPath, shortcutDetails.args].filter(Boolean).join(',').toLowerCase()
      })
    }
  }
  const scannedApplications = Array.from(applicationMap.values())
  // 扫描到的普通应用列表。
  const existingApplicationNames = new Set(scannedApplications.map((applicationItem) => applicationItem.name.trim().toLowerCase()))
  // 已存在的应用名称，用于避免系统工具与快捷方式重复显示。
  const systemApplications = buildWindowsSystemApplications()
    .filter((applicationItem) => !existingApplicationNames.has(applicationItem.name.trim().toLowerCase()))
    .map((applicationItem) => ({ ...applicationItem, iconIndex: 0, shortcutArgs: '' }))
  // 当前系统可用的管理工具列表。
  const applications = [...scannedApplications, ...systemApplications]
  // 合并后的本机应用与系统工具列表。
  return applications.map((applicationItem) => {
    const iconSource = getApplicationIconSource(applicationItem)
    // 当前应用的图标来源。
    return {
      ...applicationItem,
      // id 必须只由应用自身决定：图标补齐是增量推送的，用数组下标当 id
      // 会在列表长度变化时整体错位，图标就贴到别的应用上了。
      id: getApplicationStableId(applicationItem),
      // 图标缓存键随列表一起下发，后台补齐时渲染层才知道这张图属于谁。
      iconKey: getApplicationIconCacheKey(iconSource),
      icon: readCachedApplicationIcon(iconSource)
    }
  })
}

/**
 * 生成应用的稳定 id。
 *
 * 光用路径不够：控制面板与 Windows 防火墙都指向 control.exe，只是参数不同，
 * 不带上参数会撞出重复 id，列表渲染的 key 也就跟着重复了。
 */
function getApplicationStableId(application: ScannedApplication): string {
  const identity = [
    application.path.toLowerCase(),
    (application.launchCommand || '').toLowerCase(),
    (application.launchArgs || []).join(' ').toLowerCase(),
    (application.shortcutArgs || '').toLowerCase()
    // 分隔符写成转义而不是字面 NUL 字符：运行时完全等价，但字面 NUL 会让整个文件被当成
    // 二进制（编辑器、grep、各类工具一律失效），这个文件一万三千行，代价太大。
  ].join('\u0000')
  // 参与 id 计算的应用身份信息。
  return 'app-' + createHash('sha1').update(identity).digest('hex').slice(0, 16)
}

let cachedApplicationScan: ResolvedApplication[] | null = null
// 最近一次完成的扫描结果，用于短时间内直接复用。
let pendingApplicationScan: Promise<ResolvedApplication[]> | null = null
// 正在执行的扫描任务，用于合并并发请求。
let lastApplicationScanAt = 0
// 最近一次扫描完成的时间戳。

/** 扫描结果的复用窗口。窗口唤出与目录变更可能在同一瞬间到达，
 *  这段时间内直接复用上一次结果，避免连着扫两遍盘。 */
const applicationScanReuseWindowMs = 1500

/**
 * 列出本地应用；短时间内的重复请求共用同一次扫描，避免窗口频繁唤出时重复扫盘。
 */
async function listLocalApplicationsDeduped(forceRescan = false): Promise<ResolvedApplication[]> {
  const now = Date.now()
  // 当前时间戳。
  if (!forceRescan && cachedApplicationScan && now - lastApplicationScanAt < applicationScanReuseWindowMs) return cachedApplicationScan
  if (pendingApplicationScan) return pendingApplicationScan
  const scanTask = scanLocalApplications().then((applications) => {
    cachedApplicationScan = applications
    lastApplicationScanAt = Date.now()
    scheduleApplicationIconBackfill(applications)
    return applications
  })
  // 本轮唯一的应用扫描任务。
  pendingApplicationScan = scanTask
  try {
    return await scanTask
  } finally {
    if (pendingApplicationScan === scanTask) pendingApplicationScan = null
  }
}

/**
 * 规范化本机应用启动载荷，兼容旧版只传路径的调用方式。
 */
function normalizeApplicationLaunchPayload(payload: unknown): ApplicationLaunchPayload {
  if (typeof payload === 'string') return { path: payload.trim() }
  const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  // 外部传入的启动载荷。
  const path = String(record.path || '').trim()
  // 应用入口路径。
  const launchCommand = typeof record.launchCommand === 'string' ? record.launchCommand.trim() : ''
  // 带参数系统工具的实际命令路径。
  const launchArgs = Array.isArray(record.launchArgs) ? record.launchArgs.map((item) => String(item)) : []
  // 系统工具启动参数。
  return { path, launchCommand: launchCommand || undefined, launchArgs: launchArgs.length > 0 ? launchArgs : undefined }
}

/**
 * 打开本地应用入口。
 */
async function openLocalApplication(payload: unknown): Promise<boolean> {
  const launch = normalizeApplicationLaunchPayload(payload)
  // 规范化后的启动载荷。
  if (!launch.path) throw new Error('应用路径为空')
  const commandPath = launch.launchCommand || launch.path
  // 实际启动命令路径。
  if (launch.launchArgs?.length || (process.platform === 'linux' && launch.launchCommand)) {
    if (process.platform !== 'linux' && !existsSync(commandPath)) throw new Error('应用路径不存在')
    const child = spawn(commandPath, launch.launchArgs || [], { detached: true, stdio: 'ignore', windowsHide: true })
    // 带参数的系统工具进程。
    child.unref()
    return true
  }
  const errorMessage = await shell.openPath(commandPath)
  // 打开失败时 Electron 返回的错误文本。
  if (errorMessage) {
    throw new Error(errorMessage)
  }
  return true
}

/**
 * 用系统默认浏览器打开网址。
 * 这里是信任边界：远程插件代码与渲染层同域运行，协议必须在主进程独立校验，
 * 只放行 http/https，挡掉 file: / javascript: 之类的危险协议。
 */
async function openExternalWebUrl(url: string): Promise<boolean> {
  const parsed = new URL(String(url || '').trim())
  // 解析后的网址，格式非法时构造函数直接抛错。
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持打开 http/https 网址')
  await shell.openExternal(parsed.toString())
  return true
}

/** 将 Electron 显示器对象收窄为插件可读取的稳定结构。 */
function serializePluginDisplay(display: Display): Record<string, unknown> {
  return {
    id: display.id,
    bounds: { ...display.bounds },
    workArea: { ...display.workArea },
    workAreaSize: { ...display.workAreaSize },
    scaleFactor: display.scaleFactor,
    rotation: display.rotation,
    touchSupport: display.touchSupport
  }
}

/** 将插件提交的坐标点收窄为有限数值。 */
function normalizePluginScreenPoint(value: unknown): PluginScreenPoint {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  // 插件提交的坐标对象。
  const x = Number(source.x)
  // 横向屏幕坐标。
  const y = Number(source.y)
  // 纵向屏幕坐标。
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('坐标必须是有限数字')
  return { x, y }
}

/** 将插件提交的矩形收窄为有限数值。 */
function normalizePluginScreenRect(value: unknown): PluginScreenRect {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  // 插件提交的矩形对象。
  const x = Number(source.x)
  // 矩形左上角横坐标。
  const y = Number(source.y)
  // 矩形左上角纵坐标。
  const width = Number(source.width)
  // 矩形宽度。
  const height = Number(source.height)
  // 矩形高度。
  if (![x, y, width, height].every(Number.isFinite)) throw new Error('矩形必须使用有限数字')
  return { x, y, width, height }
}

/** 按当前平台换算插件屏幕坐标点；非 Windows 保持原值。 */
function convertPluginScreenPoint(value: unknown, direction: 'toDip' | 'toScreen'): PluginScreenPoint {
  const point = normalizePluginScreenPoint(value)
  // 已收窄的屏幕坐标点。
  if (process.platform !== 'win32') return point
  return direction === 'toDip' ? screen.screenToDipPoint(point) : screen.dipToScreenPoint(point)
}

/** 按当前平台换算插件屏幕矩形；非 Windows 保持原值。 */
function convertPluginScreenRect(value: unknown, direction: 'toDip' | 'toScreen'): PluginScreenRect {
  const rect = normalizePluginScreenRect(value)
  // 已收窄的屏幕矩形。
  if (process.platform !== 'win32') return rect
  return direction === 'toDip' ? screen.screenToDipRect(null, rect) : screen.dipToScreenRect(null, rect)
}

/** 收窄插件文件对话框过滤项，避免把任意对象直接传入 Electron。 */
function normalizePluginDialogFilters(value: unknown): Array<{ name: string; extensions: string[] }> {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const source = item as PluginDialogFilter
    // 当前过滤项。
    const name = String(source.name || '').trim()
    // 过滤项显示名称。
    const extensions = Array.isArray(source.extensions)
      ? source.extensions.map(String).map((extension) => extension.trim().replace(/^\.+/, '')).filter(Boolean).slice(0, 20)
      : []
    // 过滤项允许的扩展名。
    return name && extensions.length ? [{ name: name.slice(0, 80), extensions }] : []
  }).slice(0, 20)
}

/** 收窄插件文件打开对话框参数。 */
function normalizePluginOpenDialogOptions(value: unknown): Electron.OpenDialogOptions {
  const source = value && typeof value === 'object' ? value as PluginOpenDialogOptions : {}
  // 插件提交的打开对话框参数。
  const allowedProperties = new Set(['openFile', 'openDirectory', 'multiSelections', 'showHiddenFiles', 'createDirectory', 'promptToCreate', 'noResolveAliases', 'treatPackageAsDirectory'])
  // 允许传给 Electron 的文件选择特性。
  const properties = Array.isArray(source.properties)
    ? source.properties.map(String).filter((property): property is NonNullable<Electron.OpenDialogOptions['properties']>[number] => allowedProperties.has(property)).slice(0, 9)
    : ['openFile' as const]
  // 收窄后的文件选择特性。
  return {
    title: String(source.title || '').slice(0, 120) || undefined,
    defaultPath: String(source.defaultPath || '').slice(0, 1024) || undefined,
    buttonLabel: String(source.buttonLabel || '').slice(0, 40) || undefined,
    filters: normalizePluginDialogFilters(source.filters),
    properties
  }
}

/** 收窄插件文件保存对话框参数。 */
function normalizePluginSaveDialogOptions(value: unknown): Electron.SaveDialogOptions {
  const source = value && typeof value === 'object' ? value as PluginSaveDialogOptions : {}
  // 插件提交的保存对话框参数。
  return {
    title: String(source.title || '').slice(0, 120) || undefined,
    defaultPath: String(source.defaultPath || '').slice(0, 1024) || undefined,
    buttonLabel: String(source.buttonLabel || '').slice(0, 40) || undefined,
    filters: normalizePluginDialogFilters(source.filters)
  }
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
 * 以管理员身份打开本地应用或系统工具。
 */
async function openLocalApplicationAsAdmin(payload: unknown): Promise<boolean> {
  const launch = normalizeApplicationLaunchPayload(payload)
  // 规范化后的管理员启动载荷。
  const actionPath = launch.launchCommand || resolveLocalApplicationActionPath(launch.path)
  // 实际用于管理员启动的路径。
  if (!actionPath || !existsSync(actionPath)) throw new Error('应用路径不存在')
  if (process.platform !== 'win32') return openLocalApplication(launch)
  const launchArgs = launch.launchArgs || []
  // 管理员启动参数。
  const powershellScript = '$command = [Environment]::GetEnvironmentVariable("TOOLZEN_ADMIN_COMMAND"); $json = [Environment]::GetEnvironmentVariable("TOOLZEN_ADMIN_ARGS"); $arguments = @(); if ($json) { $arguments = ConvertFrom-Json $json }; Start-Process -FilePath $command -ArgumentList $arguments -Verb RunAs'
  // 通过环境变量传递参数，避免拼接用户输入造成命令注入。
  const child = spawn('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    powershellScript
  ], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, TOOLZEN_ADMIN_COMMAND: actionPath, TOOLZEN_ADMIN_ARGS: JSON.stringify(launchArgs) }
  })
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
 * 判断主窗口是否正在向用户呈现，以逻辑状态覆盖原生预显示阶段。
 *
 * 必须连 isDestroyed 一起判。mainWindow 只在 createWindow 里赋值，窗口销毁后这个变量仍然指着
 * 那个废对象、依旧是真值，光判非空等于把「已经销毁」当成「正在呈现」。这条路真崩过：更新下载完
 * 自动拉起安装包，安装器抢走焦点让主窗体失焦、武装最长 350ms 的失焦守卫，而安装器起来后 300ms
 * 就 app.quit()——窗口先销毁，守卫定时器随后烧到废对象的 isFocused() 上，主进程抛
 * Object has been destroyed，用户看到的就是那个 JavaScript 错误弹窗。
 * 这里是十几个调用方的共同入口，堵在这儿比在每个定时器回调里各补一次判断可靠。
 */
function isMainWindowPresented(): boolean {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindowPresented)
}

/**
 * 取消主窗口焦点交接保护检查。
 */
function clearMainWindowFocusGuard(): void {
  if (!mainWindowFocusGuardTimer) return
  clearTimeout(mainWindowFocusGuardTimer)
  mainWindowFocusGuardTimer = null
}

/**
 * 取消主窗口尚未完成的单帧预显示，防止快速反向切换后窗口再次出现。
 */
function clearMainWindowReveal(): void {
  if (!mainWindowRevealTimer) return
  clearTimeout(mainWindowRevealTimer)
  mainWindowRevealTimer = null
}

/**
 * 主窗体销毁后的收尾：变量置空，还挂着的定时器一并取消。
 *
 * 退出路上没有别人做这件事。`window-all-closed` 里确实会调 hideMainWindow 顺带清掉这些定时器，
 * 但 Electron 只在「关完窗还不打算退出」时才发那个事件——显式 app.quit() 是不发的，
 * 于是所有挂着的定时器都活到了窗口之后。
 *
 * 不复用 hideMainWindow：它还要 hide() 并给渲染层发 window:hidden，而这会儿窗口已经没了。
 */
function handleMainWindowClosed(): void {
  mainWindow = null
  mainWindowPresented = false
  windowVisibilityGuardUntil = 0
  stopWindowHeightAnimation()
  clearMainWindowFocusGuard()
  clearMainWindowReveal()
  clearShortcutClipboardImageInspection()
  clearPendingShow()
}

/**
 * 在系统完成窗口激活前忽略瞬时失焦，保护结束后补查真实焦点状态。
 */
function armMainWindowFocusGuard(): void {
  clearMainWindowFocusGuard()
  windowVisibilityGuardUntil = Math.max(windowVisibilityGuardUntil, Date.now() + mainWindowFocusGuardMs)
  const focusGuardDelay = Math.max(0, windowVisibilityGuardUntil - Date.now())
  // 当前实际需要等待的焦点保护时长。
  mainWindowFocusGuardTimer = setTimeout(() => {
    mainWindowFocusGuardTimer = null
    windowVisibilityGuardUntil = 0
    if (!isMainWindowPresented() || mainWindow?.isFocused() || windowVisibilityLockCount > 0) return
    hideMainWindow('blur')
  }, focusGuardDelay)
}

/**
 * 隐藏主窗口并通知渲染层。macOS 失焦时先让窗口透明，减少前台调度切换时可见的移动动画。
 */
function hideMainWindow(reason?: 'blur'): void {
  const wasPresented = isMainWindowPresented()
  // 隐藏前主窗口是否处于用户可见状态。
  mainWindowPresented = false
  stopWindowHeightAnimation()
  clearMainWindowFocusGuard()
  clearMainWindowReveal()
  windowVisibilityGuardUntil = 0
  clearShortcutClipboardImageInspection()
  clearPendingShow()
  if (!mainWindow || !wasPresented) return
  mainWindowHiddenAt = Date.now()
  mainWindowSessionClean = false
  if (reason === 'blur' && process.platform === 'darwin') mainWindow.setOpacity(0)
  mainWindow.hide()
  mainWindow.webContents.send('window:hidden')
}

/**
 * 粘贴到外部程序时收起主窗口。
 *
 * 直接复用 `hideMainWindow` 而不是 `mainWindow.hide()`：只有前者会通知渲染层、启动会话重置
 * 计时、清掉各种待处理的显隐状态。裸 hide 会让插件页在后台一直活着，用户下次唤出时看到的
 * 还是上次那个界面——这不是「收起」，是「假装收起」。
 *
 * 单独包一层是为了给调用点一个自解释的名字：`hideMainWindowForPaste` 出现在
 * `inputSimulate` 的入参里时，读代码的人一眼就知道这次隐藏是为了把焦点让出去。
 */
function hideMainWindowForPaste(): void {
  hideMainWindow()
}

/**
 * 计算主窗口在指定工作区内的固定顶部坐标。
 */
function getMainWindowFixedTop(workArea: Rectangle): number {
  const responsiveTopOffset = Math.round(workArea.height * mainWindowTopOffsetRatio)
  // 按当前屏幕工作区高度计算的顶部距离。
  const preferredTopOffset = Math.max(mainWindowMinimumTopOffset, responsiveTopOffset)
  // 经过低分辨率最小值保护后的顶部距离。
  const maximumTopOffset = Math.max(0, workArea.height - mainWindowMinimumHeight - mainWindowBottomMargin)
  // 保证最小窗口高度和底部安全边距后允许使用的最大顶部距离。
  return workArea.y + Math.min(preferredTopOffset, maximumTopOffset)
}

/**
 * 计算固定顶部坐标下可使用的最大窗口高度。
 */
function getMainWindowAvailableMaximumHeight(workArea: Rectangle): number {
  const fixedTop = getMainWindowFixedTop(workArea)
  // 当前工作区对应的主窗口固定顶部坐标。
  const availableHeight = workArea.y + workArea.height - fixedTop - mainWindowBottomMargin
  // 固定顶部坐标到工作区底部安全边距之间的可用高度。
  return Math.max(mainWindowMinimumHeight, Math.min(mainWindowMaximumHeight, availableHeight))
}

/**
 * 主窗体「应用侧认定」的窗口尺寸（DIP）。
 *
 * 为什么不直接问 getBounds：Chromium 在 DIP 与物理像素之间换算用的是「包住取整」——原点向下取整、
 * 尺寸向上取整，好让 DIP 矩形能盖住整数物理像素。非整数缩放（如 150%）下 getBounds → setBounds
 * 往返一次，宽高就各被撑大 1px；往返得越多撑得越大。拖动时每个 pointermove 都往返一次，窗口就会
 * 越拖越大；高度动画、按内容改高、唤出居中每调用一次也会让宽度悄悄 +1。
 * 所以尺寸改由这里记账：写边界时一并记下，要用时读记账值，永不拿系统读回的尺寸再写回去。
 */
let mainWindowAppliedSize: { width: number; height: number } | null = null

/**
 * 写入主窗体边界，并记下这一次应用的尺寸。
 * 所有改主窗体边界的地方都要走这里，否则记账值会和窗口真实尺寸脱节。
 */
function applyMainWindowBounds(bounds: { x: number; y: number; width: number; height: number }): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindowAppliedSize = { width: bounds.width, height: bounds.height }
  mainWindow.setBounds(bounds, false)
}

/**
 * 读取主窗体应用侧尺寸；还没记过账（窗口刚建好、边界一次没改过）就以系统当前尺寸开账。
 */
function readMainWindowSize(): { width: number; height: number } {
  if (!mainWindowAppliedSize && mainWindow && !mainWindow.isDestroyed()) {
    const bounds = mainWindow.getBounds()
    // 首次开账时的窗口边界。
    mainWindowAppliedSize = { width: bounds.width, height: bounds.height }
  }
  return mainWindowAppliedSize || { width: mainWindowMinimumWidth, height: mainWindowMinimumHeight }
}

/**
 * 将主窗口移动到鼠标所在屏幕的固定顶部位置，并保持水平居中。
 */
function positionMainWindowOnCursorDisplay(): void {
  if (!mainWindow) return
  const cursorPoint = screen.getCursorScreenPoint()
  // 当前鼠标屏幕坐标。
  const workArea = screen.getDisplayNearestPoint(cursorPoint).workArea
  // 鼠标所在显示器的可用工作区。
  const currentBounds = mainWindow.getBounds()
  // 主窗口当前边界，只取位置。
  const currentSize = readMainWindowSize()
  // 主窗口应用侧尺寸。
  const targetX = Math.round(workArea.x + (workArea.width - currentSize.width) / 2)
  // 目标水平居中坐标。
  const targetY = getMainWindowFixedTop(workArea)
  // 相对工作区顶部固定的目标坐标。
  const targetHeight = Math.min(currentSize.height, getMainWindowAvailableMaximumHeight(workArea))
  // 当前屏幕固定位置下允许保留的窗口高度。
  if (currentBounds.x === targetX && currentBounds.y === targetY && currentSize.height === targetHeight) return
  stopWindowHeightAnimation()
  const currentMinimumHeight = mainWindow.getMinimumSize()[1]
  // 当前主窗口最小高度限制。
  if (targetHeight < currentMinimumHeight) mainWindow.setMinimumSize(mainWindowMinimumWidth, targetHeight)
  applyMainWindowBounds({ x: targetX, y: targetY, width: currentSize.width, height: targetHeight })
}

/**
 * 判断显示前是否仍需等待渲染层重置。
 * 渲染层隐藏期间已按时重置并回执时无需再等，直接显示，唤出零延迟。
 */
function isSessionResetDue(): boolean {
  if (mainWindowHiddenAt === 0 || mainWindowSessionClean) return false
  // 可见性锁期间（原生对话框等）必须立即显示，不能为重置而延迟。
  if (windowVisibilityLockCount > 0) return false
  // 有插件正在录制并明确要求保持会话：这时候重置会把插件页卸载掉，录制直接断。
  if (sessionResetHolds.size > 0) return false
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
function applyMainWindowShow(options: MainWindowShowOptions): void {
  if (!mainWindow) return
  /*
   * 抢焦点**之前**把当前系统前台窗口记下来。
   *
   * 这是 hideMainWindowPaste* 三兄弟唯一靠谱的句柄来源：用户按下热键那一刻，前台还是他正在用的
   * 那个程序；等我们把窗口推上去、再想回头找「刚才那个」，就已经找不到了（Windows 实测：隐藏
   * 自己的窗口并不会把焦点自动还回去）。捕获本身是异步的、失败也不抛，所以不 await——
   * 这一步不该延迟唤出。
   */
  if (!isMainWindowPresented()) void captureForegroundWindowForPaste()
  if (options.followCursorDisplay) positionMainWindowOnCursorDisplay()
  const wasPresented = isMainWindowPresented()
  // 显示前窗口是否已经向用户呈现。
  mainWindowPresented = true
  mainWindowHiddenAt = 0
  if (wasPresented || mainWindow.isVisible()) {
    armMainWindowFocusGuard()
    mainWindow.setOpacity(mainWindowTargetOpacity)
    if (!mainWindow.isFocused()) mainWindow.focus()
    if (options.followCursorDisplay) mainWindow.webContents.send('window:focus-search')
    if (options.inspectClipboard) scheduleShortcutClipboardInspection()
    return
  }
  clearMainWindowReveal()
  armMainWindowFocusGuard()
  mainWindow.setOpacity(0)
  mainWindow.showInactive()
  invalidateMainWindow()
  mainWindowRevealTimer = setTimeout(() => {
    mainWindowRevealTimer = null
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindowPresented || !mainWindow.isVisible()) return
    armMainWindowFocusGuard()
    mainWindow.setOpacity(mainWindowTargetOpacity)
    mainWindow.focus()
    mainWindow.webContents.send('window:shown')
    if (options.inspectClipboard) scheduleShortcutClipboardInspection()
  }, mainWindowRevealDelayMs)
}

/**
 * 显示并聚焦主窗口；快捷键/托盘唤出时可跟随鼠标所在屏幕。
 * 若本次隐藏已超过会话重置时长，先让渲染层在隐藏状态下重置界面并回执，再显示窗口，
 * 避免用户看到上次的界面闪一下再跳回初始态。
 */
function showMainWindow(options: MainWindowShowOptions = {}): void {
  if (!mainWindow) return
  if (isMainWindowPresented() || !isSessionResetDue()) {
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
function acquireMainWindowVisibilityLock(reveal = true): boolean {
  windowVisibilityLockCount += 1
  // reveal 为 false 时只保持、不显示。
  //
  // 这把锁的语义是「持锁期间别让主窗口失焦收起」——它是**保持**，不是**显示**。
  // 混在一起会出事：下载更新是在个人中心独立窗口里发起的，那里加锁等于把主窗体顶到前台，
  // 用户点一下「立即更新」就被从他正待着的窗口里拽走。默认仍是 true，因为登录、注册
  // 那几处加锁本来就是为了把窗口叫出来。
  if (reveal) showMainWindow()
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

/**
 * 只按住「失焦不隐藏」，不顺手把主窗体拽上屏幕。
 *
 * 悬浮球弹右键菜单时要用：球本来是 focusable: false，菜单因此收不到焦点，
 * 点应用外面也就没人来取消它（见 showFloatBallMenu）。为了让菜单能被点掉，
 * 弹之前得临时把球变成可聚焦并 focus() 一下——而这一下会让开着的主窗体失焦、
 * 按规矩自动隐藏。所以只借上面那个计数器的挡板，不借它的 showMainWindow：
 * 用户是在球上点右键，不该顺带弹出主窗体。
 */
function holdMainWindowBlurHide(): void {
  windowVisibilityLockCount += 1
}

/**
 * 归还上面那把挡板，并补查一次真实焦点。
 *
 * 挡板按住的那段时间里主窗体的失焦事件被吃掉了，Windows 不会为同一次失焦再补发一遍，
 * 光减计数会让一个已经没焦点的主窗体一直留在屏幕上。armMainWindowFocusGuard 正好是
 * 「等一会儿再看真实焦点，还是没焦点就收掉」，菜单关掉之后焦点落在哪儿都能自圆其说：
 * 用户点回主窗体就留着，点到别处就照常隐藏。
 */
function releaseMainWindowBlurHide(): void {
  windowVisibilityLockCount = Math.max(0, windowVisibilityLockCount - 1)
  if (windowVisibilityLockCount === 0) armMainWindowFocusGuard()
}

/**
 * 按渲染层声明的状态占住「检查更新 / 更新确认框」这一把可见性锁。
 *
 * 不复用 window:hold-visible 那对计数锁：确认框要跨多次 IPC 往返一直开着，没有哪个
 * try/finally 兜得住它，而渲染层一旦重载（本地数据烟测恢复快照之后那次，或开发时手动刷新）
 * 计数就永久漏掉一把，失焦隐藏从此彻底失效。所以这里只有一个槽位且幂等——渲染层挂载时会再
 * 声明一次，上一条命留下的槽随即归还。声明值没变时直接返回，免得启动那一声 false 把隐藏着
 * 的启动器拽上屏幕。
 */
function setApplicationUpdateVisibilityHold(held: boolean): boolean {
  if (held) applicationUpdateVisibilityClaimed = true
  if (held === applicationUpdateVisibilityHeld) return held
  applicationUpdateVisibilityHeld = held
  if (held) acquireMainWindowVisibilityLock()
  else releaseMainWindowVisibilityLock()
  return held
}

/**
 * 按渲染层声明的状态决定快捷键唤出时要不要读剪贴板。
 *
 * 只认主窗体这一路：个人中心、开发者专区、插件独立窗口跑的也是同一份 App.vue，也都会推这个状态，
 * 放任它们写就成了互相覆盖——用户在主窗体停在搜索页、独立窗口停在设置页，读不读全看最后谁推的。
 * 认不出来（窗口还没建好、发送者不是主窗体）就维持原值，别把状态清成 false 让读剪贴板从此失效。
 */
function setMainWindowClipboardInspectEnabled(senderId: number, enabled: boolean): boolean {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.id !== senderId) return mainWindowClipboardInspectEnabled
  mainWindowClipboardInspectEnabled = enabled
  return enabled
}

/**
 * 按渲染层声明的状态按住「失焦不隐藏」，但不把窗口拽上屏幕。
 *
 * 与 setApplicationUpdateVisibilityHold 的区别就在这一点：那条走 acquireMainWindowVisibilityLock，
 * 会顺手 showMainWindow；这条借的是 holdMainWindowBlurHide 那把只挡失焦的挡板。登录/注册页里用户
 * 正敲密码、待处理的更新可能只是每日静默检查记下的，这两种情况下把隐藏着的启动器弹出来都是惊吓，
 * 而它们要的只是「别在我办事的时候自己消失」。
 *
 * 只认主窗体这一路：独立窗口本来就常驻，认它们的声明等于让别的窗口去按住主窗体的失焦。
 */
function setMainWindowBlurHold(senderId: number, held: boolean): boolean {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.id !== senderId) return mainWindowBlurHoldActive
  if (held === mainWindowBlurHoldActive) return held
  mainWindowBlurHoldActive = held
  if (held) holdMainWindowBlurHide()
  else releaseMainWindowBlurHide()
  return held
}

/**
 * 按 IPC 发送者挑一个能挂系统对话框的宿主窗口。
 *
 * 个人中心、开发者专区和插件独立窗口都可能发起原生对话框。常驻独立窗口直接作为 owner，
 * 主窗口则走可见性锁，避免启动器在对话框打开期间因失焦隐藏。
 */
async function runWithNativeDialogOwner<T>(senderId: number, action: (ownerWindow: BrowserWindow | null) => Promise<T>): Promise<T> {
  const senderWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === senderId)
  // IPC 发送者所属窗口。
  if (senderWindow && senderWindow !== mainWindow && !senderWindow.isDestroyed()) return action(senderWindow)
  return runWithVisibleNativeDialog(action)
}

let screenPickResolver: ((result: { sRGBHex: string } | null) => void) | null = null
// 屏幕取色完成回调（非空表示取色进行中）。
let screenPickOverlays: BrowserWindow[] = []
// 本次屏幕取色正在使用的覆盖窗口列表。
const screenPickOverlayPool = new Map<number, BrowserWindow>()
// 显示器 ID → 可复用的全屏取色覆盖窗口。
const screenPickSources = new Map<number, ScreenPickSource>()
// 覆盖窗口 webContents.id → 当前取色会话对应的屏幕截图。
let screenPickOverlayWarmup: Promise<BrowserWindow[]> | null = null
// 当前正在进行的取色覆盖窗口预热任务。
let screenPickCaptureWarmup: Promise<void> | null = null
// 当前正在进行的系统屏幕捕获后端预热任务。
let screenPickCapturePrimed = false
// 系统屏幕捕获后端是否已经完成首次轻量初始化。
let screenPickStarting = false
// 覆盖窗口或屏幕截图仍在准备时阻止重复启动取色。
let startupWarmupTimer: NodeJS.Timeout | null = null
// macOS 启动后延迟创建取色覆盖窗口的定时器。
const macStartupWarmupDelayMs = 2500
// 给 macOS 首次启动的系统校验与主界面初始化预留时间，避免同时争抢磁盘和图形资源。

type ScreenPickSource = {
  /** 当前显示器截图来源。 */
  source: DesktopCapturerSource
  /** 覆盖窗口使用的逻辑宽度。 */
  viewportWidth: number
  /** 覆盖窗口使用的逻辑高度。 */
  viewportHeight: number
}

type ScreenPickTarget = {
  /** 取色目标显示器。 */
  display: Display
  /** 目标显示器对应的覆盖窗口。 */
  overlay: BrowserWindow
  /** 目标显示器对应的无损截图。 */
  source: DesktopCapturerSource
}

type ScreenPickState = {
  /** 当前覆盖窗口是否可以开始采样。 */
  ready: boolean
  /** 光标在覆盖窗口内的初始横坐标。 */
  x?: number
  /** 光标在覆盖窗口内的初始纵坐标。 */
  y?: number
}

/**
 * 生成屏幕取色覆盖窗页面：窗口全透明（用户看到的是真实屏幕），
 * 截图保留在主进程，覆盖层仅按需请求光标附近的局部像素。
 * 左键取色、右键 / Esc 取消。
 */
function buildScreenPickOverlayHtml(): string {
  const script = [
    "const loupe=document.getElementById('loupe');",
    "const zoom=document.getElementById('zoom');",
    "const zctx=zoom.getContext('2d');",
    'const sampleCanvas=document.createElement("canvas");',
    '/* 放大镜复用的局部像素画布。 */',
    'const sampleContext=sampleCanvas.getContext("2d");',
    '/* 局部像素画布的绘制上下文。 */',
    "const hexLabel=document.getElementById('hex');",
    'const zoomSize=132;',
    '/* 放大镜里采样画布的边长。 */',
    'const loupeHeight=zoomSize+18;',
    '/* 放大镜整体高度：画布 + 底部色值条。 */',
    'const loupeGap=24;',
    '/* 放大镜与光标之间留出的距离。 */',
    "const gridShadowColor='rgba(0,0,0,.42)';",
    "const gridLightColor='rgba(255,255,255,.5)';",
    '/* 网格线两层颜色：先压深色再错开一像素压浅色，白底黑底各有一层看得见。 */',
    "const markerDarkColor='rgba(0,0,0,.85)';",
    "const markerLightColor='rgba(255,255,255,.95)';",
    '/* 中心像素标记的外圈深色与内圈浅色。 */',
    'const deviceRatio=Math.max(1,window.devicePixelRatio||1);',
    '/* 屏幕缩放比：1.25 / 1.5 / 1.75 这种小数也要认。 */',
    'const canvasPixelSize=Math.max(zoomSize,Math.round(zoomSize*deviceRatio));',
    '/* 画布后备像素边长：按物理像素开，高分屏上放大镜才是清晰的。 */',
    'zoom.width=canvasPixelSize;',
    'zoom.height=canvasPixelSize;',
    "zoom.style.width=zoomSize+'px';",
    "zoom.style.height=zoomSize+'px';",
    "let currentHex='';",
    'let latestPointer=null;',
    'let sampleScheduled=false;',
    'let sampleInFlight=false;',
    'let sampleSequence=0;',
    'function drawSample(sample,clientX,clientY){',
    'if(!sample||!sample.rgba)return;',
    'const raw=sample.rgba;',
    'const rgba=raw instanceof Uint8ClampedArray?raw:new Uint8ClampedArray(raw.data||raw);',
    'const imageData=new ImageData(rgba,sample.width,sample.height);',
    'if(sampleCanvas.width!==sample.width||sampleCanvas.height!==sample.height){sampleCanvas.width=sample.width;sampleCanvas.height=sample.height;}',
    'sampleContext.putImageData(imageData,0,0);',
    'currentHex=sample.hex;',
    'hexLabel.textContent=sample.hex;',
    'const columns=sample.width;',
    'const rows=sample.height;',
    '/* 采样块的列数与行数。 */',
    'const cell=canvasPixelSize/columns;',
    '/* 放大镜里每个采样像素占的物理像素边长。 */',
    'const lineWidth=Math.max(1,Math.round(canvasPixelSize/zoomSize));',
    '/* 网格线宽：至少 1 个物理像素，高分屏上也不至于细成一条灰影。 */',
    'const lineOffset=lineWidth%2===0?0:.5;',
    '/* 奇数线宽错开半个像素，线才不会糊成两像素。 */',
    'zctx.imageSmoothingEnabled=false;',
    'zctx.clearRect(0,0,canvasPixelSize,canvasPixelSize);',
    'zctx.drawImage(sampleCanvas,0,0,columns,rows,0,0,canvasPixelSize,canvasPixelSize);',
    'zctx.lineWidth=lineWidth;',
    'zctx.strokeStyle=gridShadowColor;',
    'zctx.beginPath();',
    'for(let column=1;column<columns;column+=1){const x=Math.round(column*cell)+lineOffset;zctx.moveTo(x,0);zctx.lineTo(x,canvasPixelSize);}',
    'for(let row=1;row<rows;row+=1){const y=Math.round(row*cell)+lineOffset;zctx.moveTo(0,y);zctx.lineTo(canvasPixelSize,y);}',
    'zctx.stroke();',
    'zctx.strokeStyle=gridLightColor;',
    'zctx.beginPath();',
    'for(let column=1;column<columns;column+=1){const x=Math.round(column*cell)+lineWidth+lineOffset;zctx.moveTo(x,0);zctx.lineTo(x,canvasPixelSize);}',
    'for(let row=1;row<rows;row+=1){const y=Math.round(row*cell)+lineWidth+lineOffset;zctx.moveTo(0,y);zctx.lineTo(canvasPixelSize,y);}',
    'zctx.stroke();',
    'const markerColumn=Number.isFinite(sample.centerX)?sample.centerX:Math.floor(columns/2);',
    'const markerRow=Number.isFinite(sample.centerY)?sample.centerY:Math.floor(rows/2);',
    '/* 中心像素在采样块里的下标。 */',
    'const markerLeft=Math.round(markerColumn*cell);',
    'const markerTop=Math.round(markerRow*cell);',
    'zctx.lineWidth=lineWidth*2;',
    'zctx.strokeStyle=markerDarkColor;',
    'zctx.strokeRect(markerLeft-lineWidth,markerTop-lineWidth,cell+lineWidth*2,cell+lineWidth*2);',
    'zctx.lineWidth=lineWidth;',
    'zctx.strokeStyle=markerLightColor;',
    'zctx.strokeRect(markerLeft-lineWidth/2,markerTop-lineWidth/2,cell+lineWidth,cell+lineWidth);',
    'const left=clientX+zoomSize+loupeGap>window.innerWidth?clientX-zoomSize-loupeGap:clientX+loupeGap;',
    'const top=clientY+loupeHeight+loupeGap>window.innerHeight?clientY-loupeHeight-loupeGap:clientY+loupeGap;',
    "loupe.style.transform='translate('+left+'px,'+top+'px)';",
    "loupe.style.display='flex';",
    '}',
    'async function requestSample(){',
    'sampleScheduled=false;',
    'if(!latestPointer||sampleInFlight)return;',
    'const point=latestPointer;',
    'const sequence=++sampleSequence;',
    'sampleInFlight=true;',
    'let sample=null;',
    '/* 当前光标位置返回的局部像素。 */',
    'try{sample=await window.toolzen.sampleScreenPick({x:point.x,y:point.y});}catch{}',
    'sampleInFlight=false;',
    'if(sequence===sampleSequence&&sample)drawSample(sample,point.x,point.y);',
    'if(latestPointer&&(latestPointer.x!==point.x||latestPointer.y!==point.y))scheduleSample();',
    '}',
    'function scheduleSample(){',
    'if(sampleScheduled||sampleInFlight)return;',
    'sampleScheduled=true;',
    'requestAnimationFrame(requestSample);',
    '}',
    "document.addEventListener('mousemove',(event)=>{",
    'latestPointer={x:event.clientX,y:event.clientY};',
    'scheduleSample();',
    '});',
    "document.addEventListener('mousedown',(event)=>{",
    'if(event.button===0&&currentHex){window.toolzen.completeScreenPick(currentHex);return;}',
    'if(event.button===2)window.toolzen.completeScreenPick(null);',
    '});',
    "document.addEventListener('contextmenu',(event)=>event.preventDefault());",
    "document.addEventListener('keydown',(event)=>{if(event.key==='Escape')window.toolzen.completeScreenPick(null);});",
    'window.toolzen.onScreenPickState((state)=>{',
    'const payload=typeof state==="boolean"?{ready:state}:state;',
    '/* 当前取色会话状态。 */',
    'if(payload&&payload.ready){',
    'if(Number.isFinite(payload.x)&&Number.isFinite(payload.y))latestPointer={x:payload.x,y:payload.y};',
    'scheduleSample();return;',
    '}',
    "loupe.style.display='none';currentHex='';latestPointer=null;sampleSequence+=1;",
    '});'
  ].join('')
  // 覆盖窗内联脚本。
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;cursor:crosshair;}',
    '#loupe{position:fixed;left:0;top:0;display:none;flex-direction:column;pointer-events:none;border-radius:10px;overflow:hidden;box-shadow:0 0 0 1px rgba(0,0,0,.62),0 0 0 2px rgba(255,255,255,.85),0 6px 22px rgba(0,0,0,.45);}',
    '#zoom{display:block;flex:0 0 auto;image-rendering:pixelated;background:#000;}',
    '#hex{flex:0 0 auto;height:18px;font:600 12px/18px ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.04em;text-align:center;color:#fff;background:rgba(16,16,20,.94);text-shadow:0 1px 2px rgba(0,0,0,.6);}',
    '</style></head><body>',
    '<div id="loupe"><canvas id="zoom"></canvas><span id="hex">#000000</span></div>',
    `<script>${script}</script></body></html>`
  ].join('')
}

/**
 * 为指定显示器创建并预加载可复用的透明取色覆盖窗口。
 */
async function createScreenPickOverlay(display: Display): Promise<BrowserWindow> {
  const overlay = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    skipTaskbar: true,
    // Linux 上 skipTaskbar 是空操作，覆盖层能拿焦点所以也不会自动带上 SKIP_TASKBAR，
    // 得靠 type 让 mutter 排除它（见 resolveTaskbarHiddenWindowType）。
    type: resolveTaskbarHiddenWindowType(process.platform),
    resizable: false,
    movable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    roundedCorners: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  // 当前显示器对应的常驻透明取色覆盖窗口。
  overlay.setAlwaysOnTop(true, 'screen-saver')
  screenPickOverlayPool.set(display.id, overlay)
  overlay.on('closed', () => {
    if (screenPickOverlayPool.get(display.id) === overlay) screenPickOverlayPool.delete(display.id)
    if (screenPickOverlays.includes(overlay)) finishScreenPick(null)
  })
  try {
    await overlay.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildScreenPickOverlayHtml()))
    return overlay
  } catch (error) {
    screenPickOverlayPool.delete(display.id)
    if (!overlay.isDestroyed()) overlay.destroy()
    throw error
  }
}

/**
 * 建立或同步所有显示器对应的取色覆盖窗口池。
 */
async function buildScreenPickOverlayPool(): Promise<BrowserWindow[]> {
  const displays = screen.getAllDisplays()
  // 当前系统显示器列表。
  const displayIds = new Set(displays.map((display) => display.id))
  // 当前仍然有效的显示器 ID 集合。
  for (const [displayId, overlay] of screenPickOverlayPool) {
    if (displayIds.has(displayId) && !overlay.isDestroyed()) continue
    screenPickOverlayPool.delete(displayId)
    if (!overlay.isDestroyed()) overlay.destroy()
  }
  return Promise.all(displays.map(async (display) => {
    const existing = screenPickOverlayPool.get(display.id)
    // 已经预热的显示器覆盖窗口。
    if (existing && !existing.isDestroyed()) {
      existing.setBounds(display.bounds, false)
      return existing
    }
    return createScreenPickOverlay(display)
  }))
}

/**
 * 获取已经预热的取色覆盖窗口，并合并并发预热请求。
 */
async function ensureScreenPickOverlayPool(): Promise<BrowserWindow[]> {
  if (!screenPickOverlayWarmup) screenPickOverlayWarmup = buildScreenPickOverlayPool()
  const warmup = screenPickOverlayWarmup
  // 当前调用复用的覆盖窗口预热任务。
  try {
    return await warmup
  } finally {
    if (screenPickOverlayWarmup === warmup) screenPickOverlayWarmup = null
  }
}

/**
 * 在后台预热取色覆盖窗口，不阻塞应用启动和显示器变更流程。
 */
function warmScreenPickOverlays(): void {
  void ensureScreenPickOverlayPool().catch((error) => {
    console.warn('[ToolZen] Failed to warm screen picker overlays:', error)
  })
}

/**
 * 决定要不要「预暖」屏幕捕获后端。纯函数，便于烟测直接验。
 *
 * **这是「Ubuntu 上每次启动都弹共享屏幕授权框」的根因修复。**
 *
 * 在 Wayland 会话里，`desktopCapturer.getSources()` 没有直接抓屏能力，只能走
 * xdg-desktop-portal 的 ScreenCast 接口，而 portal **每次调用都会新建一个会话并弹一次
 * 「共享屏幕」授权框**——实测连调 3 次 getSources 就产生 3 次 `CreateSession`。
 *
 * **关键：触发条件是「会话是 Wayland」，不是「图形后端是 Wayland」。** 实测对照：
 *   - `XDG_SESSION_TYPE=wayland` + `--ozone-platform=x11` → 走 portal（CreateSession=1，等授权 14s）
 *   - `XDG_SESSION_TYPE=x11`、无 `WAYLAND_DISPLAY`        → 不走 portal（直接抓屏，19ms）
 * 所以「切到 X11 就不弹框」是不成立的，必须单独判掉。
 *
 * 于是启动时那次预热在 Wayland 上是**净亏**：用户可能整场都不用取色，却每次开应用都被弹一次框。
 * 更糟的是首次真正取色还会弹**第二个**——`captureScreenPickSources()` 先
 * `ensureScreenPickCaptureWarm()` 再 `getSources()`，两次调用就是两个框。
 *
 * 这里对**所有 Linux** 都不预热（而不是只判 Wayland 会话）：X11 会话下预热只省下
 * 实测约 19ms 的冷启动，收益可以忽略；而万一会话类型判错（环境变量缺失等），
 * 代价是用户每次启动都被弹框。用「省 19ms」换「可能每次弹框」不划算，索性一刀切。
 * 真正取色时那次初始化保留——那时弹框正是用户预期的，因为他刚点了取色。
 *
 * Windows 上 `getSources` 走 DXGI/GDI，没有授权框，预热照旧（省掉首次取色的冷启动）。
 * macOS 由 `scheduleStartupWarmups()` 单独延迟处理，不在这里判。
 */
function shouldPreWarmScreenCapture(options: { platform: string }): boolean {
  return options.platform !== 'linux'
}

/**
 * 使用最小缩略图初始化系统屏幕捕获后端，避免首次正式抓屏承担冷启动开销。
 */
async function ensureScreenPickCaptureWarm(): Promise<void> {
  if (screenPickCapturePrimed) return
  /*
   * Linux 上这个「预热」只会白弹一个授权框，而且首次取色时还会再弹一个
   * （见 shouldPreWarmScreenCapture）。直接跳过，把这次初始化让给真正的抓取。
   */
  if (!shouldPreWarmScreenCapture({ platform: process.platform })) return
  if (!screenPickCaptureWarmup) {
    screenPickCaptureWarmup = desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).then(() => {
      screenPickCapturePrimed = true
    })
  }
  const warmup = screenPickCaptureWarmup
  // 当前调用复用的屏幕捕获后端预热任务。
  try {
    await warmup
  } finally {
    if (screenPickCaptureWarmup === warmup) screenPickCaptureWarmup = null
  }
}

/**
 * 在应用空闲启动阶段预热系统屏幕捕获后端。
 */
function warmScreenPickCapture(): void {
  void ensureScreenPickCaptureWarm().catch((error) => {
    console.warn('[ToolZen] Failed to warm screen capture backend:', error)
  })
}

/**
 * 调度非关键启动预热；macOS 延迟覆盖窗口，Linux 完全不预热屏幕捕获
 * （每次 getSources 都会弹一次共享屏幕授权框，见 shouldPreWarmScreenCapture），
 * 把屏幕捕获留到首次真正取色时初始化。
 */
function scheduleStartupWarmups(): void {
  if (process.platform !== 'darwin') {
    warmScreenPickOverlays()
    // Linux 上这次预热只会白弹一个授权框，跳过（Windows 走 DXGI，没有框，照旧预热）。
    if (shouldPreWarmScreenCapture({ platform: process.platform })) warmScreenPickCapture()
    return
  }
  if (startupWarmupTimer) clearTimeout(startupWarmupTimer)
  startupWarmupTimer = setTimeout(() => {
    startupWarmupTimer = null
    warmScreenPickOverlays()
  }, macStartupWarmupDelayMs)
}

/**
 * 取消尚未执行的启动预热任务。
 */
function stopStartupWarmups(): void {
  if (!startupWarmupTimer) return
  clearTimeout(startupWarmupTimer)
  startupWarmupTimer = null
}

/**
 * 等待主窗口退出桌面合成画面后，按显示器物理尺寸抓取最新屏幕内容。
 */
async function captureScreenPickSources(displays: Display[], hideSettled: Promise<void>): Promise<DesktopCapturerSource[]> {
  await Promise.all([hideSettled, ensureScreenPickCaptureWarm().catch(() => undefined)])
  const captureWidth = Math.max(...displays.map((display) => Math.round(display.size.width * display.scaleFactor)))
  // 截图请求宽度（按最大显示器物理像素）。
  const captureHeight = Math.max(...displays.map((display) => Math.round(display.size.height * display.scaleFactor)))
  // 截图请求高度。
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: captureWidth, height: captureHeight } })
  // 各显示器最新的屏幕截图来源。
  screenPickCapturePrimed = true
  return sources
}

/**
 * 读取覆盖窗光标附近的像素块，返回放大镜图像与中心颜色。
 */
function sampleScreenPick(contentsId: number, payload: { x?: unknown; y?: unknown }): { width: number; height: number; rgba: Buffer; hex: string; centerX: number; centerY: number } | null {
  const target = screenPickSources.get(contentsId)
  // 当前覆盖窗口对应的屏幕截图来源。
  if (!target) return null
  const imageSize = target.source.thumbnail.getSize()
  // 当前屏幕截图的物理像素尺寸。
  if (imageSize.width <= 0 || imageSize.height <= 0) return null
  const clientX = Number(payload?.x)
  // 覆盖窗口内的逻辑横坐标。
  const clientY = Number(payload?.y)
  // 覆盖窗口内的逻辑纵坐标。
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null
  const centerX = Math.min(imageSize.width - 1, Math.max(0, Math.round(clientX * imageSize.width / target.viewportWidth)))
  // 映射到截图物理像素的中心横坐标。
  const centerY = Math.min(imageSize.height - 1, Math.max(0, Math.round(clientY * imageSize.height / target.viewportHeight)))
  // 映射到截图物理像素的中心纵坐标。
  const cropX = Math.min(Math.max(0, centerX - 5), Math.max(0, imageSize.width - 11))
  // 采样块左上角横坐标。
  const cropY = Math.min(Math.max(0, centerY - 5), Math.max(0, imageSize.height - 11))
  // 采样块左上角纵坐标。
  const cropWidth = Math.min(11, imageSize.width)
  // 采样块宽度。
  const cropHeight = Math.min(11, imageSize.height)
  // 采样块高度。
  const crop = target.source.thumbnail.crop({ x: cropX, y: cropY, width: cropWidth, height: cropHeight })
  // 当前光标周围的原生像素块。
  const bitmap = crop.toBitmap()
  // 平台原生 BGRA 位图，仅包含最多 11 × 11 个像素。
  const rgba = Buffer.allocUnsafe(bitmap.length)
  // 传给覆盖窗口 Canvas 的 RGBA 像素块。
  for (let offset = 0; offset < bitmap.length; offset += 4) {
    rgba[offset] = bitmap[offset + 2]
    rgba[offset + 1] = bitmap[offset + 1]
    rgba[offset + 2] = bitmap[offset]
    rgba[offset + 3] = bitmap[offset + 3]
  }
  const sampleX = Math.min(cropWidth - 1, Math.max(0, centerX - cropX))
  // 中心像素在采样块中的横坐标。
  const sampleY = Math.min(cropHeight - 1, Math.max(0, centerY - cropY))
  // 中心像素在采样块中的纵坐标。
  const centerOffset = (sampleY * cropWidth + sampleX) * 4
  // 中心像素在 RGBA 数组中的偏移量。
  const hex = `#${rgba[centerOffset].toString(16).padStart(2, '0')}${rgba[centerOffset + 1].toString(16).padStart(2, '0')}${rgba[centerOffset + 2].toString(16).padStart(2, '0')}`.toUpperCase()
  // 中心像素对应的六位 HEX 色值。
  // 贴边采样时裁剪块会往回收，中心像素不一定落在正中间那一格，所以把下标一并交给放大镜。
  return { width: cropWidth, height: cropHeight, rgba, hex, centerX: sampleX, centerY: sampleY }
}

/**
 * 销毁所有预热的取色覆盖窗口并释放截图相关资源。
 */
function disposeScreenPickOverlays(): void {
  finishScreenPick(null)
  screenPickSources.clear()
  const overlays = Array.from(screenPickOverlayPool.values())
  // 当前需要销毁的全部预热覆盖窗口。
  screenPickOverlayPool.clear()
  for (const overlay of overlays) {
    if (!overlay.isDestroyed()) overlay.destroy()
  }
}

/**
 * 清理当前取色会话并隐藏全部正在使用的覆盖窗口。
 */
function clearScreenPickSession(): void {
  screenPickStarting = false
  screenPickResolver = null
  screenPickSources.clear()
  const overlays = screenPickOverlays
  // 本次需要隐藏和清理截图的覆盖窗口。
  screenPickOverlays = []
  for (const overlay of overlays) {
    if (overlay.isDestroyed()) continue
    overlay.hide()
    overlay.webContents.send('screen-pick:state', { ready: false } satisfies ScreenPickState)
  }
}

/**
 * 结束屏幕取色：隐藏并清理覆盖窗后回传结果（主窗口保持隐藏，不打断用户粘贴）。
 */
function finishScreenPick(hex: string | null): void {
  const resolver = screenPickResolver
  // 本次取色的完成回调。
  clearScreenPickSession()
  resolver?.(hex ? { sRGBHex: hex } : null)
}

/**
 * 全屏取色：desktopCapturer 抓取每个显示器截图，覆盖窗中点选像素。
 * Electron 未实现 Chromium 系统级 EyeDropper（原生只能取本窗口内容），故由主进程代理。
 */
async function pickScreenColorFromScreen(): Promise<{ sRGBHex: string } | null> {
  if (screenPickResolver || screenPickStarting) return null
  screenPickStarting = true
  const overlayWarmup = ensureScreenPickOverlayPool()
  // 当前取色复用或创建覆盖窗口的异步任务。
  const displays = screen.getAllDisplays()
  // 全部显示器。
  const cursorPoint = screen.getCursorScreenPoint()
  // 取色开始时的鼠标位置（用于聚焦对应覆盖窗）。
  const wasMainWindowPresented = isMainWindowPresented()
  // 启动取色前主窗口是否仍在屏幕上呈现。
  if (wasMainWindowPresented) {
    hideMainWindow()
  }
  const hideSettled = wasMainWindowPresented
    ? new Promise<void>((resolve) => setTimeout(resolve, screenPickCaptureSettleDelayMs))
    : Promise.resolve()
  // 主窗体原生隐藏后留出约一帧给 Windows 桌面合成器。
  const captureTask = captureScreenPickSources(displays, hideSettled)
  // 与覆盖窗口准备并行执行的最新屏幕抓取任务。
  void captureTask.catch(() => undefined)
  try {
    const overlays = await overlayWarmup
    // 已经加载完成、可直接显示的取色覆盖窗口。
    const activeOverlays = displays.flatMap((display, index): Array<{ display: Display; overlay: BrowserWindow }> => {
      const overlay = screenPickOverlayPool.get(display.id) || overlays[index]
      // 当前显示器已经预热的覆盖窗口。
      return overlay && !overlay.isDestroyed() ? [{ display, overlay }] : []
    })
    // 本次立即启用的显示器与覆盖窗口组合。
    if (!activeOverlays.length) throw new Error('无法创建屏幕取色窗口')
    return await new Promise((resolve, reject) => {
      screenPickResolver = resolve
      screenPickStarting = false
      screenPickOverlays = activeOverlays.map((target) => target.overlay)
      const cursorDisplayId = screen.getDisplayNearestPoint(cursorPoint).id
      // 启动取色时鼠标所在的显示器 ID。
      for (const target of activeOverlays) {
        target.overlay.setBounds(target.display.bounds, false)
        if (target.display.id === cursorDisplayId) {
          target.overlay.show()
          target.overlay.focus()
        } else {
          target.overlay.showInactive()
        }
      }
      void captureTask.then((sources) => {
        // 各显示器屏幕截图来源。
        if (!sources.length) throw new Error('无法捕获屏幕内容，请检查系统屏幕录制权限')
        if (screenPickResolver !== resolve) return
        const targets = activeOverlays.map((target, index): ScreenPickTarget => {
          const source = sources.find((item) => item.display_id === String(target.display.id)) || sources[index] || sources[0]
          // 当前显示器对应的屏幕截图来源。
          return { ...target, source }
        }).sort((left, right) => Number(right.display.id === cursorDisplayId) - Number(left.display.id === cursorDisplayId))
        // 本次实际参与采样的显示器、覆盖窗口与截图组合，鼠标所在屏优先解码。
        for (const target of targets) {
          screenPickSources.set(target.overlay.webContents.id, {
            source: target.source,
            viewportWidth: target.display.bounds.width,
            viewportHeight: target.display.bounds.height
          })
          const initialPoint = target.display.id === cursorDisplayId
            ? { x: cursorPoint.x - target.display.bounds.x, y: cursorPoint.y - target.display.bounds.y }
            : {}
          // 鼠标所在覆盖窗用于立即绘制首帧放大镜的初始坐标。
          target.overlay.webContents.send('screen-pick:state', { ready: true, ...initialPoint } satisfies ScreenPickState)
        }
      }).catch((error) => {
        if (screenPickResolver !== resolve) return
        clearScreenPickSession()
        reject(error instanceof Error ? error : new Error('无法捕获屏幕内容'))
      })
    })
  } catch (error) {
    screenPickStarting = false
    clearScreenPickSession()
    throw error
  }
}

/**
 * 发送系统通知（系统不支持时静默忽略）。
 */
function showSystemNotification(title: string, body: string): boolean {
  if (!Notification.isSupported()) return false
  new Notification({ title: title.slice(0, 60), body: body.slice(0, 200), silent: true }).show()
  return true
}
/**
 * 某个窗口此刻是不是「正对着用户」。
 *
 * 只看窗口自己的三件事:已聚焦、可见、未最小化。主窗体额外要求「正在呈现」——收起动画期间
 * isVisible 还是真,但用户已经看不到它了,这时候不该算激活。
 *
 * 插件的 isWindowActive 问的就是这件事,答什么完全由窗口状态决定,与插件内部状态无关;
 * 至于「主窗体里用户是不是已经切回启动器页面了」,那是插件自己的挂载状态,窗口这边看不出来。
 */
function isWindowActive(window: BrowserWindow | null): boolean {
  if (!window || window.isDestroyed()) return false
  if (window === mainWindow) return isMainWindowPresented() && window.isFocused() && !window.isMinimized()
  return window.isVisible() && window.isFocused() && !window.isMinimized()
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
    'window.toolzen.getFloatImageData().then((dataUrl)=>{',
    'if(!dataUrl){window.toolzen.closeFloatImage();return;}',
    'pic.src=dataUrl;',
    '});',
    'function zoomBy(factor){',
    'window.toolzen.resizeFloatImage({width:Math.round(window.innerWidth*factor),height:Math.round(window.innerHeight*factor)});',
    '}',
    'let dragPointer=null;',
    'function startDrag(mode,event){',
    'if(event.button!==0)return;',
    'event.preventDefault();',
    'dragPointer=event.pointerId;',
    'document.body.setPointerCapture(event.pointerId);',
    'window.toolzen.beginFloatImageDrag(mode,{x:Math.round(event.screenX),y:Math.round(event.screenY)});',
    '}',
    'function endDrag(event){',
    'if(dragPointer!==event.pointerId)return;',
    'dragPointer=null;',
    'if(document.body.hasPointerCapture(event.pointerId))document.body.releasePointerCapture(event.pointerId);',
    'window.toolzen.endFloatImageDrag();',
    '}',
    "document.body.addEventListener('pointerdown',(event)=>startDrag('move',event));",
    "document.body.addEventListener('pointermove',(event)=>{if(dragPointer===event.pointerId)window.toolzen.updateFloatImageDrag({x:Math.round(event.screenX),y:Math.round(event.screenY)});});",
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
    "if(event.key==='Escape'){window.toolzen.closeFloatImage();return;}",
    "if(event.key==='+'||event.key==='=')zoomBy(1.1);",
    "if(event.key==='-')zoomBy(0.9);",
    '});',
    "document.addEventListener('contextmenu',(event)=>{event.preventDefault();window.toolzen.showFloatImageMenu();});"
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
    // Linux 上 skipTaskbar 是空操作，而这个窗口要能聚焦（用户得拖它、改大小），
    // 靠 type 才能既留住焦点又不进任务栏（见 resolveTaskbarHiddenWindowType）。
    type: resolveTaskbarHiddenWindowType(process.platform),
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
function beginFloatImageDrag(contentsId: number, mode: unknown, point?: unknown): void {
  const floatWindow = findFloatImageWindow(contentsId)
  // 请求拖拽的悬浮图片窗口。
  if (!floatWindow) return
  if (mode !== 'move' && !FLOAT_IMAGE_EDGES.includes(mode as FloatImageEdge)) return
  floatImageResizeSessions.set(contentsId, {
    mode: mode as FloatImageDragMode,
    startBounds: floatWindow.getBounds(),
    // 优先用渲染层给的屏幕坐标：主进程的 getCursorScreenPoint 在 XWayland 下会变陈旧（见 resolveDragCursor）。
    startCursor: resolveDragCursor(point)
  })
}

/**
 * 跟随光标移动或等比缩放悬浮图片窗口：缩放始终锁定图片原始宽高比，绝不拉伸变形。
 * 拖角以变化更大的一边为准并固定对角；拖边由该方向推导另一方向，
 * 未拖拽方向保持中心不动。
 */
function updateFloatImageDrag(contentsId: number, point?: unknown): void {
  const session = floatImageResizeSessions.get(contentsId)
  // 当前拖拽会话。
  const floatWindow = findFloatImageWindow(contentsId)
  // 请求拖拽的悬浮图片窗口。
  if (!session || !floatWindow) return
  const cursor = resolveDragCursor(point)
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

let floatBallWindow: BrowserWindow | null = null
// 桌面悬浮球窗口（圆形、置顶、不进任务栏）。
let floatBallDragSession: FloatBallDragSession | null = null
// 悬浮球从按下到抬起之间的拖动会话。
let floatBallIconDataUrl = ''
// 黑白悬浮球图标的 PNG data URL 缓存（每次开窗都重新编码一遍没必要）。

const FLOAT_BALL_DIAMETER = 44
// 可见圆的直径。
const FLOAT_BALL_PADDING = 8
// 窗口比可见圆多留的一圈透明边。悬停放大与投影都得画在这一圈里：
// 窗口边缘就是硬裁剪线，窗口贴着圆做的话，一放大四条边先被切平，圆看起来就成了八边形。
// 这一圈是 pointer-events:none 的，鼠标穿透过去，不会挡住下面的东西。
const FLOAT_BALL_SIZE = FLOAT_BALL_DIAMETER + FLOAT_BALL_PADDING * 2
// 悬浮球窗口边长（正方形，圆角由页面画）。
const FLOAT_BALL_HOVER_SCALE = 1.06
// 悬停时的放大倍数，放大出来的部分必须落在 FLOAT_BALL_PADDING 之内。
const FLOAT_BALL_LOGO_RATIO = 0.79
// logo 直径占可见圆直径的比例，也就是白圈留多厚：44 ×（1 - 0.79）÷ 2 ≈ 4.6px，
// 加上图标自带那 2% 的抗锯齿边，实际约 5px——正好是改之前那圈 10px 的一半。
// 前提是 build/float-ball-icon.png 满幅无透明边，冒烟里拿这个常量跟实测覆盖率对着量。
const FLOAT_BALL_SHADOW_OFFSET_Y = 1
// 投影向下偏移。
const FLOAT_BALL_SHADOW_BLUR = 4
// 投影模糊半径。放大量加上「偏移 + 模糊」要塞得进 FLOAT_BALL_PADDING，冒烟里有一条量的就是这个。
const FLOAT_BALL_SNAP_DISTANCE = 32
// 松手时离左右边缘多近就吸附过去。
const FLOAT_BALL_DRAG_THRESHOLD = 4
// 光标位移超过这个像素数才算拖动，没超过就算一次单击。

interface FloatBallDragSession {
  /** 按下时的窗口边界。 */
  startBounds: Electron.Rectangle
  /** 按下时的屏幕光标位置。 */
  startCursor: Electron.Point
  /** 光标是否已越过拖动阈值（越过之后这一下就不再算单击）。 */
  moved: boolean
}

/** 悬浮球位置的本机记录文件：只在这台机器上有意义，不进 settings、不参与云同步。 */
function getFloatBallStatePath(): string {
  return join(app.getPath('userData'), 'float-ball-state.json')
}

/** 读取上次记住的悬浮球左上角坐标；没有或读坏了都返回 null。 */
function readFloatBallPosition(): Electron.Point | null {
  try {
    const parsed = JSON.parse(readFileSync(getFloatBallStatePath(), 'utf-8')) as { x?: unknown; y?: unknown }
    // 上次落点。
    if (typeof parsed.x !== 'number' || typeof parsed.y !== 'number') return null
    if (!Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) return null
    return { x: Math.round(parsed.x), y: Math.round(parsed.y) }
  } catch {
    return null
  }
}

/** 记下悬浮球当前位置，下次启动回到原处。写失败只是记不住位置，不该影响使用。 */
function writeFloatBallPosition(ballWindow: BrowserWindow): void {
  if (ballWindow.isDestroyed()) return
  const bounds = ballWindow.getBounds()
  // 当前窗口边界。
  try {
    writeFileSync(getFloatBallStatePath(), JSON.stringify({ x: bounds.x, y: bounds.y }), 'utf-8')
  } catch {
    // 位置记不住不影响悬浮球本身可用。
  }
}

/**
 * 把悬浮球摆回可见范围：先夹进它所在显示器的工作区，再决定要不要吸边。
 * 夹这一步是硬性的——拖到屏幕外面的球点不着也拖不回来，只能去删配置文件；
 * 换了显示器、拔掉副屏之后，上次记住的坐标同样可能落在不存在的地方。
 * 吸边是顺手的：离左右边缘足够近就贴过去，省得球歪歪扭扭停在屏幕中间挡东西。
 */
function clampFloatBallPosition(point: Electron.Point): Electron.Point {
  const center = { x: point.x + FLOAT_BALL_SIZE / 2, y: point.y + FLOAT_BALL_SIZE / 2 }
  // 球心，用来判定它落在哪块屏幕上。
  const workArea = screen.getDisplayNearestPoint(center).workArea
  // 球心所在显示器的工作区。
  const minX = workArea.x
  // 左边界。
  const maxX = Math.max(minX, workArea.x + workArea.width - FLOAT_BALL_SIZE)
  // 右边界（工作区比球还窄时退回左边界）。
  const minY = workArea.y
  // 上边界。
  const maxY = Math.max(minY, workArea.y + workArea.height - FLOAT_BALL_SIZE)
  // 下边界。
  let x = Math.min(Math.max(point.x, minX), maxX)
  // 夹进横向范围后的坐标。
  const y = Math.min(Math.max(point.y, minY), maxY)
  // 夹进纵向范围后的坐标。
  if (x - minX <= FLOAT_BALL_SNAP_DISTANCE) x = minX
  else if (maxX - x <= FLOAT_BALL_SNAP_DISTANCE) x = maxX
  // 吸到工作区边缘就行，可见圆自己还隔着 FLOAT_BALL_PADDING 那一圈透明边，不会真贴到屏幕上。
  return { x: Math.round(x), y: Math.round(y) }
}

/** 首次显示时的落点：主显示器右侧、垂直略偏下，避开常驻在中间的窗口。 */
function getDefaultFloatBallPosition(): Electron.Point {
  const workArea = screen.getPrimaryDisplay().workArea
  // 主显示器工作区。
  return clampFloatBallPosition({
    x: workArea.x + workArea.width - FLOAT_BALL_SIZE,
    y: Math.round(workArea.y + workArea.height * 0.62)
  })
}

/** 悬浮球上显示黑白 Logo（PNG data URL）：缩到 128 见方，够清晰又不至于把内联页面撑大。 */
function getFloatBallIconDataUrl(): string {
  if (floatBallIconDataUrl) return floatBallIconDataUrl
  try {
    const icon = nativeImage.createFromPath(join(__dirname, '../../build/float-ball-icon.png'))
    // 由独立的黑白悬浮球图标读出的原图。
    if (icon.isEmpty()) return ''
    floatBallIconDataUrl = icon.resize({ width: 128, height: 128, quality: 'best' }).toDataURL()
  } catch {
    floatBallIconDataUrl = ''
  }
  return floatBallIconDataUrl
}

/**
 * 量一遍悬浮球上 logo 实际占可见圆的比例：#logo 那个百分比，乘上图标自身不透明区域占整张图的比例。
 * 两者要一起量。图标一旦又带上一圈透明边（重新导出时很容易带回来），
 * CSS 里的百分比就管不住实际留白了——白圈会悄悄变厚一圈，而 CSS 那一侧一个字都没改，
 * 只盯着样式表永远看不出来。这就是「白色部分离 logo 太远」那次的成因。
 */
function measureFloatBallLogoCoverage(): number {
  try {
    const icon = nativeImage.createFromPath(join(__dirname, '../../build/float-ball-icon.png'))
    if (icon.isEmpty()) return 0
    const size = icon.getSize()
    // 图标的逻辑尺寸（DIP）。
    const bitmap = icon.toBitmap()
    // 逐像素的 BGRA 缓冲，第四个字节是 alpha。
    if (size.width <= 0 || size.height <= 0 || bitmap.length < 4) return 0
    const scale = Math.sqrt(bitmap.length / 4 / (size.width * size.height))
    // 位图是按图片的缩放因子给的，未必等于逻辑尺寸，按面积反推一遍。
    const pixelWidth = Math.round(size.width * scale)
    const pixelHeight = Math.round(size.height * scale)
    if (pixelWidth <= 0 || pixelHeight <= 0 || bitmap.length < pixelWidth * pixelHeight * 4) return 0
    let minX = pixelWidth
    let minY = pixelHeight
    let maxX = -1
    let maxY = -1
    // 不透明区域的包围盒。阈值取 8，把圆边那圈抗锯齿的羽化也算进来。
    for (let y = 0; y < pixelHeight; y += 1) {
      for (let x = 0; x < pixelWidth; x += 1) {
        if (bitmap[(y * pixelWidth + x) * 4 + 3] <= 8) continue
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    if (maxX < 0) return 0
    const opaqueRatio = Math.max(maxX - minX + 1, maxY - minY + 1) / Math.max(pixelWidth, pixelHeight)
    // 不透明区域占整张图的比例。满幅图是 1，带一圈透明边就小于 1。
    return FLOAT_BALL_LOGO_RATIO * opaqueRatio
  } catch {
    return 0
  }
}

/** 判断消息是否来自悬浮球窗口：preload 对所有窗口都开着，别让别的页面借道搬悬浮球。 */
function isFloatBallContents(contentsId: number): boolean {
  return Boolean(floatBallWindow && !floatBallWindow.isDestroyed() && floatBallWindow.webContents.id === contentsId)
}

/**
 * 生成悬浮球页面：一个贴着应用图标的圆、整球可拖动、右键弹原生菜单、有新版本时右上角点一颗红点。
 * 与悬浮图片窗口同一套路数——移动交给主进程按屏幕光标算，不使用 -webkit-app-region：
 * 拖动区在 Windows 上会被系统当作标题栏，右键会被系统菜单截走。
 * 单击与拖动的区分也在主进程做：抬手时光标没走出阈值就算一次单击。
 * 事件只挂在圆上，不挂 body：窗口是方的、球是圆的，四个角落点下去什么都不该发生。
 */
function buildFloatBallHtml(): string {
  const script = [
    "const ball=document.getElementById('ball');",
    "const logo=document.getElementById('logo');",
    "const dot=document.getElementById('dot');",
    'function paintDot(available){',
    "dot.style.display=available?'block':'none';",
    '}',
    // 先拉一次当前状态再挂监听：只挂监听的话，主进程在页面脚本跑起来之前推的那一次就丢了。
    'window.toolzen.getFloatBallState().then((state)=>{',
    "if(state&&state.icon)logo.src=state.icon;else ball.classList.add('fallback');",
    'paintDot(Boolean(state&&state.updateAvailable));',
    '});',
    'window.toolzen.onFloatBallUpdateState(paintDot);',
    'let dragPointer=null;',
    'function endDrag(event){',
    'if(dragPointer!==event.pointerId)return;',
    'dragPointer=null;',
    'if(ball.hasPointerCapture(event.pointerId))ball.releasePointerCapture(event.pointerId);',
    'window.toolzen.endFloatBallDrag();',
    '}',
    "ball.addEventListener('pointerdown',(event)=>{",
    'if(event.button!==0)return;',
    'event.preventDefault();',
    'dragPointer=event.pointerId;',
    'ball.setPointerCapture(event.pointerId);',
    'window.toolzen.beginFloatBallDrag();',
    '});',
    "ball.addEventListener('pointermove',(event)=>{if(dragPointer===event.pointerId)window.toolzen.updateFloatBallDrag();});",
    "ball.addEventListener('pointerup',endDrag);",
    "ball.addEventListener('pointercancel',endDrag);",
    "ball.addEventListener('lostpointercapture',endDrag);",
    "ball.addEventListener('contextmenu',(event)=>{event.preventDefault();window.toolzen.showFloatBallMenu();});",
    "document.addEventListener('contextmenu',(event)=>event.preventDefault());",
    "document.addEventListener('dragstart',(event)=>event.preventDefault());"
  ].join('')
  // 悬浮球窗口内联脚本。
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}',
    // 圆外的窗口区域不接事件，点角落既不呼窗口也不开始拖动。
    'body{pointer-events:none;-webkit-user-select:none;user-select:none;}',
    // 圆缩在窗口里面、四周留出 FLOAT_BALL_PADDING 的空当：窗口边缘会硬裁剪，
    // 圆贴着窗口的话，悬停放大和投影都会被切平，圆就变成了八边形。
    `#ball{position:fixed;inset:${FLOAT_BALL_PADDING}px;pointer-events:auto;border-radius:50%;cursor:pointer;`,
    'display:flex;align-items:center;justify-content:center;',
    `background:rgba(255,255,255,0.92);box-shadow:0 ${FLOAT_BALL_SHADOW_OFFSET_Y}px ${FLOAT_BALL_SHADOW_BLUR}px rgba(0,0,0,0.28);`,
    'opacity:0.82;transition:opacity 120ms ease,transform 120ms ease;}',
    // 不悬停时压一点透明度，别一直抢眼；悬停放大一点，给个能点的反馈。
    `#ball:hover{opacity:1;transform:scale(${FLOAT_BALL_HOVER_SCALE});}`,
    '#ball:active{transform:scale(0.96);}',
    '#ball.fallback{background:#111;}',
    // 玻璃扫光覆盖层：悬停时一道斜光从圆上掠过，并浮出镜面高光。
    // 单独起一层而不是给 #ball 加 overflow:hidden——球不能裁自己，右上那颗更新角标
    // 的方框四角本来就伸在圆外，一裁就被削掉一块。这一层 pointer-events:none，
    // 球的拖动、单击、右键照旧落在 #ball 上。
    '#sheen{position:absolute;inset:0;border-radius:50%;overflow:hidden;pointer-events:none;',
    'opacity:0;transition:opacity 160ms ease;}',
    '#ball:hover #sheen{opacity:1;}',
    // 常驻高光：左上一点镜面反射，外缘一圈内收的亮边。两者都画在圆内、不外扩——
    // 窗口边缘是硬裁剪线，往外发光会被切出一道直边（同悬停放大那条约束）。
    // 左上那点压得很淡（.18）：它只是让黑 logo 读起来像玻璃而不是一块死黑，
    // 真正要看见的「光」是下面那条会动的亮带，不能让它抢成一颗静止的亮点。
    "#sheen::before{content:'';position:absolute;inset:0;border-radius:50%;",
    'background:radial-gradient(circle at 34% 28%,rgba(255,255,255,.18),rgba(255,255,255,0) 42%),',
    'radial-gradient(circle at 50% 50%,rgba(255,255,255,0) 76%,rgba(255,255,255,.42) 94%,rgba(255,255,255,0));}',
    // 扫光本体：一条斜向亮带，静止时停在圆的左下角外。
    // 中段最亮、两侧渐隐，加上 blur 就是一道掠过的光，而不是一条硬边白杠。
    "#sheen::after{content:'';position:absolute;top:-60%;left:-70%;width:46%;height:220%;",
    'transform:rotate(18deg);filter:blur(2px);opacity:0;',
    'background:linear-gradient(90deg,rgba(255,255,255,0),rgba(255,255,255,.5) 34%,rgba(255,255,255,.95) 50%,rgba(255,255,255,.5) 66%,rgba(255,255,255,0));}',
    // 悬停期间**反复**扫过：一趟走完停一拍再来。用 infinite 而不是单次——
    // 单次动画跑完光带就归位（opacity:0），屏幕上只剩那点静态高光，
    // 看起来就是「一个不动的亮点」，正是这一版要修掉的观感。
    '#ball:hover #sheen::after{animation:float-ball-sheen 1.6s ease-in-out infinite;}',
    '@keyframes float-ball-sheen{0%{transform:translateX(0) rotate(18deg);opacity:0;}',
    '6%{opacity:1;}34%{opacity:1;}',
    '46%{transform:translateX(360%) rotate(18deg);opacity:0;}',
    '100%{transform:translateX(360%) rotate(18deg);opacity:0;}}',
    // 这里**故意不**接 prefers-reduced-motion。
    // 本机实测（Windows「动画效果」关掉 → SPI_GETCLIENTAREAANIMATION=0）Chromium 会把
    // prefers-reduced-motion 报成 reduce，一旦按它把 animation 关掉，用户看到的就是
    // 「不动的亮点」——效果等于没有。这一条是 44px 球上的悬停微动效，不承担可访问性
    // 意义上的动效职责，所以让它无条件跑；项目里其它大段过渡照旧尊重该系统设置。
    // logo 占圆的比例。build/float-ball-icon.png 已裁成满幅（黑圆顶到图片四边），
    // 所以这个百分比就是实际的：白圈厚度 = 44 ×（1 - 0.79）÷ 2 ≈ 4.6px。
    // 图标以前自带一圈 22% 的透明边，两层留白叠起来，白圈实际有 10px 宽——
    // 也就是「白色部分离 logo 太远」的来处，光调这里的百分比治不了。
    `#logo{width:${FLOAT_BALL_LOGO_RATIO * 100}%;height:${FLOAT_BALL_LOGO_RATIO * 100}%;border-radius:50%;object-fit:contain;-webkit-user-drag:none;pointer-events:none;}`,
    // 角标压在圆的右上，尺寸跟着 44px 的圆收过。
    '#dot{position:absolute;top:4px;right:4px;width:9px;height:9px;border-radius:50%;',
    'background:#ff4d4f;border:2px solid rgba(255,255,255,0.95);display:none;pointer-events:none;}',
    '</style></head><body>',
    '<div id="ball" title="ToolZen：单击呼出主窗体，右键更多操作"><img id="logo" alt="" /><span id="sheen"></span><span id="dot"></span></div>',
    `<script>${script}</script></body></html>`
  ].join('')
}

/**
 * 创建悬浮球窗口。圆形靠 transparent + border-radius 实现（Windows 没有真正的异形窗口）。
 * focusable 关掉是要紧的一条：悬浮球一旦能拿焦点，点它、拖它都会让主窗体失焦，
 * 而主窗体失焦即隐藏——「点球呼出窗口」会变成先收掉再弹出来闪一下，拖球更会顺手把窗口关了。
 */
function createFloatBallWindow(): void {
  if (floatBallWindow && !floatBallWindow.isDestroyed()) return
  const position = clampFloatBallPosition(readFloatBallPosition() || getDefaultFloatBallPosition())
  // 上次记住的落点，没有就用默认位置；两种都要夹一遍，显示器可能已经换了。
  const windowType = resolveFloatBallWindowType(process.platform)
  // 工具窗口类型：Windows 打 WS_EX_TOOLWINDOW（type: 'toolbar'），Linux 打
  // _NET_WM_WINDOW_TYPE_UTILITY。为什么悬浮球必须两种平台都要它，见
  // resolveFloatBallWindowType 的注释。
  floatBallWindow = new BrowserWindow({
    x: position.x,
    y: position.y,
    width: FLOAT_BALL_SIZE,
    height: FLOAT_BALL_SIZE,
    frame: false,
    show: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    // skipTaskbar 单用按不住。它在 Windows 上是 ITaskbarList::DeleteTab——一次性地把按钮摘掉，
    // 不是窗口样式；而右键菜单那条兼容路径要 setFocusable(true) + focus()（见 showFloatBallMenu），
    // 改完扩展样式再激活窗口，shell 会重新评估这个 HWND：顶层、无 owner、可激活，于是当场补一个
    // 任务栏按钮出来（开发态下取的是宿主 electron.exe 的图标，冒出来一个原子标）。
    // 所以必须靠 type 打上持久样式位 WS_EX_TOOLWINDOW（Windows 传 'toolbar' 才有，
    // 实测见 resolveFloatBallWindowType），让 shell 从此不再考虑这个窗口；
    // 顺带也从 Alt+Tab 里消失——对悬浮球正合适。
    // Linux 上这条同样是必需的：X11 下 skipTaskbar 什么也不做（见
    // resolveTaskbarHiddenWindowType），球之所以本来就不在任务栏上，靠的是它
    // focusable: false 让 Chromium 顺手打了 _NET_WM_STATE_SKIP_TASKBAR；
    // 这里补 type 是为了和主窗体统一走同一条明确的路，不再依赖那个副作用。
    type: windowType,
    hasShadow: false,
    roundedCorners: false,
    title: 'ToolZen 悬浮球',
    icon: applicationIconPath,
    backgroundColor: '#00000000',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false }
  })
  // 悬浮球窗口。
  const ballWindow = floatBallWindow
  // 供回调闭包使用的引用（floatBallWindow 随时可能被置空）。
  // 构造函数给的宽高在高 DPI 下不作数：缩放 175% 时 60 会被算成 63（60 DIP × 1.75 = 105 物理像素，
  // 一来一回取整就成了 110 物理 = 63 DIP），窗口横着宽出 3px。而页面里的圆是 inset 撑满窗口画的，
  // 窗口一宽，border-radius:50% 出来的就是个横向拉长的椭圆。显式摆一次尺寸能纠正，
  // 之后 hide/show 也不会再被顶回去。原先只有 endFloatBallDrag 里那次 setBounds 会顺手摆正，
  // 所以现象是「球一开始有点扁，拖一下就圆了」。
  ballWindow.setBounds({ x: position.x, y: position.y, width: FLOAT_BALL_SIZE, height: FLOAT_BALL_SIZE }, false)
  ballWindow.setAlwaysOnTop(true, 'screen-saver')
  ballWindow.on('closed', () => {
    if (floatBallWindow === ballWindow) floatBallWindow = null
    floatBallDragSession = null
  })
  ballWindow.once('ready-to-show', () => {
    if (ballWindow.isDestroyed()) return
    // showInactive 而不是 show：显示但不抢焦点，别把用户正在用的窗口顶到后面去。
    ballWindow.showInactive()
  })
  void ballWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildFloatBallHtml()))
}

/** 关掉悬浮球窗口（先把位置记下来，下次打开还在原处）。 */
function destroyFloatBallWindow(): void {
  const ballWindow = floatBallWindow
  // 待关闭的悬浮球窗口。
  floatBallWindow = null
  floatBallDragSession = null
  if (!ballWindow || ballWindow.isDestroyed()) return
  writeFloatBallPosition(ballWindow)
  ballWindow.close()
}

/** 悬浮球窗口此刻是不是真的开着。托盘菜单的文案跟着它翻面，所以以窗口为准、不看设置项。 */
function isFloatBallVisible(): boolean {
  return Boolean(floatBallWindow && !floatBallWindow.isDestroyed())
}

/** 让悬浮球窗口与设置保持一致。 */
function syncFloatBallWindow(enabled: boolean): void {
  if (enabled) createFloatBallWindow()
  else destroyFloatBallWindow()
}

/** 显示器变动后把悬浮球夹回可见范围：副屏拔掉之后它可能正停在一块不存在的屏幕上。 */
function reclampFloatBallWindow(): void {
  if (!floatBallWindow || floatBallWindow.isDestroyed()) return
  const bounds = floatBallWindow.getBounds()
  // 当前窗口边界。
  const settled = clampFloatBallPosition({ x: bounds.x, y: bounds.y })
  // 夹回工作区后的落点。
  if (settled.x === bounds.x && settled.y === bounds.y && bounds.width === FLOAT_BALL_SIZE && bounds.height === FLOAT_BALL_SIZE) return
  floatBallWindow.setBounds({ x: settled.x, y: settled.y, width: FLOAT_BALL_SIZE, height: FLOAT_BALL_SIZE }, false)
  writeFloatBallPosition(floatBallWindow)
}

/**
 * 改「显示悬浮球」这个设置：落盘、开关窗口、刷新托盘勾选、通知渲染层。
 * 悬浮球右键的「隐藏悬浮球」与托盘菜单里的勾选都走这里，三处状态才不会各说各话——
 * 尤其是「隐藏悬浮球」必须留一条回头路，否则那一下就是个单向门，只能重装或者改配置文件。
 */
function setFloatBallEnabled(enabled: boolean): void {
  const data = readData()
  // 当前应用数据。
  if (data.settings.floatBallEnabled !== enabled) {
    data.settings = { ...data.settings, floatBallEnabled: enabled }
    writeData(data)
    broadcastAppDataChanged('settings')
  }
  syncFloatBallWindow(enabled)
  refreshTrayMenu()
}

/**
 * 启动时按「启动时打开悬浮球」决定开不开，并把「显示悬浮球」对齐到真实状态。
 * 两个开关分工不同：floatBallAutoStart 是启动策略，floatBallEnabled 是此刻显不显示。
 * 所以上次退出前手动收掉的球，只要启动策略是开，下次启动还是会回来——「启动时打开」就是这个意思。
 */
function initializeFloatBall(): void {
  setFloatBallEnabled(readData().settings.floatBallAutoStart)
}

/**
 * 悬浮球单击：呼出并聚焦主窗体，跟着悬浮球所在那块屏幕走。
 * 只呼出、不切换——悬浮球是「叫出来」的入口，收起交给快捷键、托盘或失焦自动隐藏。
 */
function activateMainWindowFromFloatBall(): void {
  showMainWindow({ followCursorDisplay: true })
}

/** 把「有没有新版本」推给悬浮球，用来点亮右上角那颗红点。 */
function sendFloatBallUpdateState(): void {
  if (!floatBallWindow || floatBallWindow.isDestroyed()) return
  floatBallWindow.webContents.send('float-ball:update-state', hasPendingApplicationUpdate())
}

/** 记录一次悬浮球拖动的起点（窗口边界 + 光标位置）。 */
function beginFloatBallDrag(contentsId: number): void {
  if (!isFloatBallContents(contentsId) || !floatBallWindow) return
  const currentBounds = floatBallWindow.getBounds()
  // 拖动开始前先纠正历史版本或高 DPI 换算留下的非正方形边界。
  if (currentBounds.width !== FLOAT_BALL_SIZE || currentBounds.height !== FLOAT_BALL_SIZE) {
    floatBallWindow.setBounds({ x: currentBounds.x, y: currentBounds.y, width: FLOAT_BALL_SIZE, height: FLOAT_BALL_SIZE }, false)
  }
  const startBounds = { ...currentBounds, width: FLOAT_BALL_SIZE, height: FLOAT_BALL_SIZE }
  // 固定尺寸后的拖动起点边界。
  const startCursor = screen.getCursorScreenPoint()
  // 按下瞬间的屏幕光标位置。
  floatBallDragSession = { startBounds, startCursor, moved: false }
}

/**
 * 跟着光标搬悬浮球。位移越过阈值之前一动不动：
 * 单击时手抖那一两个像素既不该让球挪窝，也不该把这一下变成拖动。
 */
function updateFloatBallDrag(contentsId: number): void {
  const session = floatBallDragSession
  // 当前拖动会话。
  if (!session || !isFloatBallContents(contentsId) || !floatBallWindow) return
  const cursor = screen.getCursorScreenPoint()
  // 当前光标屏幕坐标。
  const start = session.startBounds
  // 按下瞬间的窗口边界。
  const deltaX = cursor.x - session.startCursor.x
  // 光标横向位移。
  const deltaY = cursor.y - session.startCursor.y
  // 光标纵向位移。
  if (!session.moved && Math.abs(deltaX) < FLOAT_BALL_DRAG_THRESHOLD && Math.abs(deltaY) < FLOAT_BALL_DRAG_THRESHOLD) return
  session.moved = true
  floatBallWindow.setBounds({ x: start.x + deltaX, y: start.y + deltaY, width: FLOAT_BALL_SIZE, height: FLOAT_BALL_SIZE }, false)
}

/**
 * 松手：走出阈值的算拖动——落点夹回屏幕内、顺手吸边并记住位置；
 * 没走出阈值的算一次单击，呼出主窗体。
 */
function endFloatBallDrag(contentsId: number): void {
  const session = floatBallDragSession
  // 本次拖动会话。
  floatBallDragSession = null
  if (!session || !isFloatBallContents(contentsId) || !floatBallWindow) return
  if (!session.moved) {
    activateMainWindowFromFloatBall()
    return
  }
  const bounds = floatBallWindow.getBounds()
  // 松手瞬间的窗口边界。
  const settled = clampFloatBallPosition({ x: bounds.x, y: bounds.y })
  // 夹回工作区并吸边之后的落点。
  floatBallWindow.setBounds({ x: settled.x, y: settled.y, width: FLOAT_BALL_SIZE, height: FLOAT_BALL_SIZE }, false)
  writeFloatBallPosition(floatBallWindow)
}

/**
 * 悬浮球右键菜单模板：显示主窗体 / 设置（独立窗口）/ 隐藏悬浮球 / 重新启动 / 退出，
 * 有新版本时最上面多一条直达更新的入口。
 * 点击回调触发时窗口可能已经关了，所以回调里不捕获窗口引用。
 */
function buildFloatBallMenuTemplate(): Electron.MenuItemConstructorOptions[] {
  const menuTemplate: Electron.MenuItemConstructorOptions[] = []
  // 悬浮球右键菜单项。
  if (hasPendingApplicationUpdate()) {
    menuTemplate.push(
      {
        label: applicationUpdateState.updateAvailable
          ? '发现新版本 ' + (applicationUpdateState.latestVersion || '')
          // 没有更高版本但低于最低支持线：这里说清是「必须升级」而不是「有新版本」。
          : '需要升级客户端',
        click: () => void openAccountWindow(null, 'settings')
      },
      { type: 'separator' }
    )
  }
  menuTemplate.push(
    { label: '显示主窗体', click: () => activateMainWindowFromFloatBall() },
    { label: '设置', click: () => void openAccountWindow(null, 'settings') },
    { type: 'separator' },
    { label: '隐藏悬浮球', click: () => setFloatBallEnabled(false) },
    { type: 'separator' },
    // 跟托盘那条是同一个动作：真的退出进程再拉起来。
    { label: '重新启动', click: () => restartApplication() },
    { label: '退出', click: () => app.quit() }
  )
  return menuTemplate
}

/**
 * 弹出悬浮球右键菜单。返回菜单对象，供冒烟把它关掉。
 *
 * Windows 弹出前把球临时改成可聚焦并 focus()：原生菜单是靠「拥有它的窗口失焦」来取消的，
 * 而悬浮球常态是 focusable: false（否则单击球就会让主窗体失焦自动隐藏，球也就没法呼出窗口了）。
 * 不给它焦点的话，菜单弹出来之后点应用外面的任何地方都不算数，菜单一直挂在屏幕上。
 * macOS 与 Linux 不需要这层处理，强制聚焦反而会让透明窗口被系统重新绘制成白底。
 *
 * 借焦点这一下会顺手把球送进任务栏：setFocusable 动了扩展样式、focus() 又把窗口激活，
 * shell 就按可激活的顶层窗口给它补了个按钮。根治靠建窗时的 type（仅 Linux），
 * 这里菜单收场时再删一次按钮兜底，免得哪天那个样式位没拦住就一路漏到界面上。
 */
function showFloatBallMenu(contentsId: number): Menu | null {
  if (!isFloatBallContents(contentsId) || !floatBallWindow) return null
  const ballWindow = floatBallWindow
  // 本次弹菜单的悬浮球窗口。callback 触发时球可能已经被收掉了，所以下面还要再验一次没销毁。
  const menu = Menu.buildFromTemplate(buildFloatBallMenuTemplate())
  // 右键菜单。
  const needsFocusWorkaround = process.platform === 'win32'
  // Windows 原生菜单取消行为所需的焦点兼容开关。
  if (needsFocusWorkaround) {
    holdMainWindowBlurHide()
    ballWindow.setFocusable(true)
    ballWindow.focus()
  }
  menu.popup({
    window: ballWindow,
    callback: () => {
      if (!needsFocusWorkaround) return
      if (!ballWindow.isDestroyed()) {
        ballWindow.setFocusable(false)
        // 顺序不能反：setFocusable 还要再动一次扩展样式，先删按钮的话会被它当场带回来。
        ballWindow.setSkipTaskbar(true)
      }
      releaseMainWindowBlurHide()
    }
  })
  return menu
}

/**
 * 按住主窗体上某片区域拖动窗口时的起点（窗口边界 + 光标位置）。
 *
 * 官方插件的工具栏不能用 -webkit-app-region: drag：拖动区在 Windows 上会被系统当作原生标题栏，
 * 按下之后鼠标消息全进系统的非客户区处理，DOM 连 dblclick 都收不到——那条带子上「双击分离独立窗口」
 * 和「按住拖动窗口」就只能二选一。改成渲染层自己接 pointer 事件、位移交给这里算，两个手势才能落在同一片区域上。
 */
let mainWindowDragSession: { startPosition: Electron.Point; startCursor: Electron.Point } | null = null

let independentWindowDragSession: { window: BrowserWindow; startBounds: Rectangle; startCursor: Electron.Point; senderId: number } | null = null
// 独立插件窗口、开发者专区与个人中心标题栏的拖动会话。

/**
 * 取本次拖动事件对应的屏幕光标位置。
 *
 * 优先用渲染层随事件带上来的坐标：那是指针事件自己的 `screenX/screenY`，每帧都是新的。
 * 主进程的 `screen.getCursorScreenPoint()` 在 XWayland 下会**变陈旧**——实测连续把指针移到
 * 900,400 → 1100,600 → 700,300 → 1300,800，它读回来始终是第一个 (900,400)，窗口于是一动不动，
 * 这就是「悬浮球能拖、主窗体和独立窗口拖不动」的直接原因（悬浮球的位移由渲染层自己算，
 * 不经过这个缓存）。渲染层给不出坐标时才回落到它。
 */
function resolveDragCursor(point: unknown): Electron.Point {
  if (point && typeof point === 'object') {
    const rawX = (point as { x?: unknown }).x
    const rawY = (point as { y?: unknown }).y
    // 只认真正的数字：IPC 来的可能是字符串（'30' 会被 Number 悄悄转成 30），
    // 而 NaN / Infinity 会让窗口跳到屏幕外，这些一律回落到系统读数。
    if (typeof rawX === 'number' && typeof rawY === 'number' && Number.isFinite(rawX) && Number.isFinite(rawY)) {
      return { x: rawX, y: rawY }
    }
  }
  return readSystemCursorPoint()
}

/**
 * 读系统光标位置；`getCursorScreenPoint` 在部分平台上会抛，读不到就退回上一次的位置。
 */
function readSystemCursorPoint(): Electron.Point {
  try {
    lastKnownCursorPoint = screen.getCursorScreenPoint()
  } catch {
    // 读不到就沿用上一次的值，总比把窗口甩到屏幕外好。
  }
  return lastKnownCursorPoint
}

/** 最近一次成功读到的系统光标位置，作为极端情况下的兜底。 */
let lastKnownCursorPoint: Electron.Point = { x: 0, y: 0 }

/**
 * 查找允许使用自绘标题栏拖动的独立窗口。
 * 按渲染进程标识校验，避免一个窗口借 IPC 移动另一个窗口。
 */
function findIndependentWindowForDrag(senderId: number): BrowserWindow | null {
  if (pluginWindowContexts.has(senderId)) {
    const pluginWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === senderId)
    // 与插件渲染进程对应的独立插件窗口。
    if (pluginWindow && !pluginWindow.isDestroyed()) return pluginWindow
  }
  if (developerWindow && !developerWindow.isDestroyed() && developerWindow.webContents.id === senderId) return developerWindow
  if (accountWindow && !accountWindow.isDestroyed() && accountWindow.webContents.id === senderId) return accountWindow
  return null
}

/**
 * 记录主窗体或独立窗口一次拖动的起点。
 * 位移在主进程按屏幕光标算，不用渲染层的事件坐标：那份坐标会被页面缩放倍率带偏。
 */
function beginMainWindowDrag(contentsId: number, point?: unknown): void {
  const startCursor = resolveDragCursor(point)
  // 按下瞬间的光标屏幕坐标，优先取渲染层那份（理由见 resolveDragCursor）。
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === contentsId) {
    const bounds = mainWindow.getBounds()
    // 按下瞬间的窗口边界，只取位置；尺寸走 readMainWindowSize 的记账值。
    mainWindowDragSession = { startPosition: { x: bounds.x, y: bounds.y }, startCursor }
    independentWindowDragSession = null
    return
  }
  const target = findIndependentWindowForDrag(contentsId)
  // 当前发送者对应的独立窗口。
  if (!target || getIndependentWindowState(target).maximized) return
  independentWindowDragSession = {
    window: target,
    startBounds: { ...getIndependentWindowState(target).bounds },
    // 按下瞬间独立窗口的边界，取应用侧记账而不是向系统读，理由见 applyIndependentWindowBounds。
    startCursor,
    senderId: contentsId
  }
  mainWindowDragSession = null
}

/**
 * 拖动中让主窗体或独立窗口跟上光标。
 * 两边的尺寸都不向系统读：主窗体取应用侧记账值（拖动期间插件页可能刚好在跑高度动画，记账值会跟着
 * 动画走，不会把窗口拽回旧高度），独立窗口取按下瞬间记下的那一份。
 *
 * 理由是尺寸每帧从系统读回来再写回去会一路变大：DIP 与物理像素来回换算两头都是向外取整，非整数
 * 缩放下实测每帧宽高各涨约 1px，一边拖一边变宽。setPosition 正是这个毛病——它内部就是把当前尺寸
 * 读出来再写回去，所以这里一律走 applyIndependentWindowBounds。
 */
function updateMainWindowDrag(contentsId: number, point?: unknown): void {
  if (mainWindowDragSession && mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === contentsId) {
    const cursor = resolveDragCursor(point)
    // 当前光标屏幕坐标。
    const size = readMainWindowSize()
    // 应用侧认定的窗口尺寸。
    const start = mainWindowDragSession.startPosition
    // 按下瞬间的窗口位置。
    applyMainWindowBounds({
      x: start.x + (cursor.x - mainWindowDragSession.startCursor.x),
      y: start.y + (cursor.y - mainWindowDragSession.startCursor.y),
      width: size.width,
      height: size.height
    })
    return
  }
  if (!independentWindowDragSession || independentWindowDragSession.senderId !== contentsId) return
  const target = independentWindowDragSession.window
  // 当前拖动的独立窗口。
  if (target.isDestroyed() || getIndependentWindowState(target).maximized) return
  const cursor = resolveDragCursor(point)
  // 当前光标屏幕坐标。
  const start = independentWindowDragSession.startBounds
  // 按下瞬间的窗口边界，整条拖动都用它当基准：位置在它上面加光标位移，尺寸原样写回去。
  applyIndependentWindowBounds(target, {
    x: start.x + cursor.x - independentWindowDragSession.startCursor.x,
    y: start.y + cursor.y - independentWindowDragSession.startCursor.y,
    width: start.width,
    height: start.height
  })
}

/**
 * 结束主窗体拖动。
 */
function endMainWindowDrag(senderId?: number): void {
  if (senderId != null) {
    if (mainWindowDragSession && mainWindow?.webContents.id === senderId) {
      mainWindowDragSession = null
      return
    }
    if (independentWindowDragSession?.senderId === senderId) independentWindowDragSession = null
    return
  }
  mainWindowDragSession = null
  independentWindowDragSession = null
}

/**
 * 只清掉高度动画的定时器，不碰等落地的队列。
 *
 * 给「这一轮被下一次高度调整顶掉」用：等待者要的是「窗口停下来」，而窗口马上要朝新目标继续动，
 * 这时候叫醒它们，渲染层就会在窗口还在动的半路上把遮罩揭开。
 */
function clearWindowHeightAnimationTimer(): void {
  windowHeightAnimationTarget = null
  if (!windowHeightAnimationTimer) return
  clearInterval(windowHeightAnimationTimer)
  windowHeightAnimationTimer = null
}

/**
 * 唤醒所有在等高度过渡落地的调用方。
 *
 * 渲染层进插件页时要等这一下：插件内容盖着「插件加载中」，高度停下来才揭开。所以每一条
 * 「不会再动了」的出口都要走到这里——正常收尾、直接落地、窗口被拖动 / 隐藏 / 退出打断都算，
 * 少一条渲染层那层遮罩就得等兜底超时才摘。
 */
function resolveWindowHeightSettles(): void {
  if (!windowHeightSettleResolvers.length) return
  const resolvers = windowHeightSettleResolvers
  // 本轮等待者快照：resolve 里可能又发起一次高度调整，先摘下来再逐个唤醒。
  windowHeightSettleResolvers = []
  for (const resolve of resolvers) resolve()
}

/**
 * 停止正在执行的主窗口高度动画。
 */
function stopWindowHeightAnimation(): void {
  clearWindowHeightAnimationTimer()
  resolveWindowHeightSettles()
}

/**
 * 保持主窗口原生表面透明，由渲染层统一绘制并裁切窗口圆角。
 */
function syncMainWindowBackgroundColor(): void {
  if (!mainWindow) return
  mainWindow.setBackgroundColor('#00000000')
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
 * 返回值表示这次是否真的排了动画：变化量太小时直接落地，调用方不必再等落地信号。
 */
function animateMainWindowBounds(targetBounds: { x: number; y: number; width: number; height: number }, finalMinimumHeight: number, durationMs = mainWindowHeightAnimationDuration): boolean {
  if (!mainWindow) return false
  // 顶掉上一轮动画，但不叫醒它的等待者：窗口马上朝新目标继续动，它们要等的是新的终点。
  clearWindowHeightAnimationTimer()
  const startBounds = mainWindow.getBounds()
  // 动画开始时的窗口边界，只取位置。
  const startSize = readMainWindowSize()
  // 动画开始时应用侧认定的窗口尺寸；宽度全程沿用它，不向系统读回再写回。
  const heightDelta = Math.abs(startSize.height - targetBounds.height)
  // 高度变化量。
  const yDelta = Math.abs(startBounds.y - targetBounds.y)
  // 纵向位置变化量。
  if (heightDelta < mainWindowHeightAnimationMinDelta && yDelta < mainWindowHeightAnimationMinDelta) {
    mainWindow.setMinimumSize(mainWindowMinimumWidth, finalMinimumHeight)
    if (startSize.height !== targetBounds.height || startBounds.y !== targetBounds.y) {
      applyMainWindowBounds({ x: startBounds.x, y: targetBounds.y, width: startSize.width, height: targetBounds.height })
      invalidateMainWindow()
    }
    // 差得太小，直接落地，没有后续动画了：把上一轮继承下来的等待者一并叫醒。
    resolveWindowHeightSettles()
    return false
  }
  const effectiveDuration = Math.max(1, Math.min(mainWindowHeightAnimationMaxDuration, Math.round(durationMs) || mainWindowHeightAnimationDuration))
  // 本次动画实际时长。
  // 展开时先把窗口最小高度放开，否则中间帧会被旧的 minimumSize 夹住，动画看起来是瞬跳。
  if (targetBounds.height > startSize.height) mainWindow.setMinimumSize(mainWindowMinimumWidth, Math.min(finalMinimumHeight, startSize.height))
  const startedAt = Date.now()
  // 高度动画开始时间。
  const animateY = yDelta >= mainWindowHeightAnimationMinDelta
  // 是否需要同时动画 y（仅在必须夹入工作区时）。
  windowHeightAnimationTarget = { y: targetBounds.y, height: targetBounds.height }
  // 记下终点，供下一次同终点的请求判「已经在往那儿动了」。
  windowHeightAnimationTimer = setInterval(() => {
    if (!mainWindow) {
      stopWindowHeightAnimation()
      return
    }
    const progress = Math.min(1, (Date.now() - startedAt) / effectiveDuration)
    // 高度动画线性进度。
    const easedProgress = 1 - Math.pow(1 - progress, 3)
    // 三次缓出，与渲染层网格的 cubic-bezier(0.22, 1, 0.36, 1) 观感一致。
    const nextHeight = Math.round(startSize.height + (targetBounds.height - startSize.height) * easedProgress)
    // 当前帧高度。
    const nextY = animateY
      ? Math.round(startBounds.y + (targetBounds.y - startBounds.y) * easedProgress)
      : startBounds.y
    // 当前帧 y；水平位置保持不动。
    applyMainWindowBounds({ x: startBounds.x, y: nextY, width: startSize.width, height: nextHeight })
    // 分层窗口每帧都要重绘，否则 Windows DWM 会把陈旧内容合成进新暴露的区域（鬼影条带）。
    if (process.platform === 'win32') invalidateMainWindow()
    if (progress < 1) return
    // 先收尾：清定时器、唤醒等落地的渲染层。唤醒走的是 Promise 的微任务，本轮同步代码
    // 跑完才会真的送出 IPC 回复，所以下面这两句「落到终点」的操作一定排在渲染层看到之前。
    stopWindowHeightAnimation()
    applyMainWindowBounds({ x: startBounds.x, y: targetBounds.y, width: startSize.width, height: targetBounds.height })
    mainWindow.setMinimumSize(mainWindowMinimumWidth, finalMinimumHeight)
    invalidateMainWindow()
  }, mainWindowHeightAnimationFrameMs)
  return true
}

/**
 * 按渲染内容调整主窗口高度。
 * 高度变化只伸长或收缩底部，始终保留用户当前拖动后的窗口坐标。
 *
 * 返回的 Promise 等到高度真正落地才 resolve（排了过渡就等过渡收尾，没排就立刻）。渲染层进插件页
 * 靠它决定什么时候把「插件加载中」揭掉——插件内容先按旧高度画出来、窗口再长高的观感就是从这里治的。
 */
async function resizeMainWindowHeight(payload: WindowHeightPayload): Promise<number> {
  if (!mainWindow) return 0
  const currentBounds = mainWindow.getBounds()
  // 主窗口当前边界，只取位置。
  const currentSize = readMainWindowSize()
  // 主窗口应用侧尺寸。
  const workArea = screen.getDisplayMatching(currentBounds).workArea
  // 主窗口所在屏幕的可用工作区。
  const availableMaximumHeight = getMainWindowAvailableMaximumHeight(workArea)
  // 当前屏幕允许的最大窗口高度。
  const requestedMinimumHeight = Math.max(mainWindowMinimumHeight, Math.round(payload.minimumHeight || mainWindowMinimumHeight))
  // 当前内容场景请求的最小窗口高度。
  const effectiveMinimumHeight = Math.min(requestedMinimumHeight, availableMaximumHeight)
  // 受屏幕工作区限制后的最小窗口高度。
  const targetHeight = Math.min(availableMaximumHeight, Math.max(effectiveMinimumHeight, Math.round(payload.height)))
  // 最终应用的窗口高度。
  const targetBounds = { x: currentBounds.x, y: currentBounds.y, width: currentSize.width, height: targetHeight }
  // 主窗口目标边界，仅允许内容渲染改变高度，不覆盖用户拖动后的横纵坐标与宽度。
  if (Math.abs(currentSize.height - targetHeight) < 1) {
    return targetHeight
  }
  const currentMinimumHeight = mainWindow.getMinimumSize()[1]
  // 当前主窗口最小高度限制。
  if (effectiveMinimumHeight < currentMinimumHeight) mainWindow.setMinimumSize(mainWindowMinimumWidth, effectiveMinimumHeight)
  // 分层窗口（setOpacity）逐帧改边界需要每帧整帧重绘，否则 Windows DWM 会留下鬼影条带，
  // 该重绘已放进动画循环内，因此 win32 同样播放过渡，不再单次跳变落地。
  if (payload.animate) {
    // 已经在朝同一个终点动了（渲染层的 MutationObserver 在插件挂载期间会重复请求同一个高度）：
    // 再排一次只会把动画从半路按新的时长重新起算，观感就是一段变两段，落地也跟着往后拖。
    if (windowHeightAnimationTimer && windowHeightAnimationTarget && windowHeightAnimationTarget.height === targetBounds.height && windowHeightAnimationTarget.y === targetBounds.y) {
      await new Promise<void>((resolve) => { windowHeightSettleResolvers.push(resolve) })
      return targetHeight
    }
    if (animateMainWindowBounds(targetBounds, effectiveMinimumHeight, payload.durationMs)) {
      // 排上过渡了才挂等待：下一次高度调整、拖窗口、隐藏、退出都会把这个队列清掉，不会悬着。
      await new Promise<void>((resolve) => { windowHeightSettleResolvers.push(resolve) })
    }
  } else {
    stopWindowHeightAnimation()
    mainWindow.setMinimumSize(mainWindowMinimumWidth, effectiveMinimumHeight)
    applyMainWindowBounds(targetBounds)
    invalidateMainWindow()
  }
  return targetHeight
}

/**
 * 主窗口失焦后自动隐藏。
 */
function handleMainWindowBlur(): void {
  if (windowVisibilityLockCount > 0 || Date.now() < windowVisibilityGuardUntil) return
  hideMainWindow('blur')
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
 * 取消尚未开始的快捷键剪贴板图片检查。
 */
function clearShortcutClipboardImageInspection(): void {
  if (!shortcutClipboardImageTimer) return
  clearTimeout(shortcutClipboardImageTimer)
  shortcutClipboardImageTimer = null
}

/**
 * 将快捷键唤出时的剪贴板图片读取状态推给渲染层。
 *
 * 图片要等窗口稳定后才读（读图加 PNG 编码会占住主线程），这段空档里界面什么都没发生，
 * 用户只能干等，所以先推 pending 把加载态亮起来，再用 empty 收尾。
 */
function emitShortcutClipboardImageState(phase: 'pending' | 'empty'): void {
  mainWindow?.webContents.send('shortcut:clipboard-image-state', phase)
}

/**
 * 剪贴板里是否像是图片。只看格式名，不解码像素——这一步要快，它唯一的用途是决定要不要
 * 先把「正在读取」亮起来。
 *
 * 它偏乐观：探针实测 clipboard.clear() 之后 availableFormats() 仍报 image/png。所以这里
 * 只负责「先说在读了」，到底读没读到由候选与 empty 两条事件收尾。
 */
function clipboardHasImageFormat(): boolean {
  return clipboard.availableFormats().some((format) => format.toLowerCase().startsWith('image/'))
}

/** 剪贴板文件读取的缓存：Windows 那条路要起一次 PowerShell（实测 500ms 上下），同一瞬间重复问就复用。 */
let clipboardFilePathsCache: { paths: string[]; readAt: number } | null = null
// 剪贴板文件读取缓存的有效期：只挡「打开插件的瞬间又问一次」，不能让旧结果活太久。
const clipboardFilePathsCacheMs = 1000
/**
 * 正在飞行中的剪贴板文件读取。
 *
 * 与上面的缓存是两件事，别混：缓存挡的是「**读完之后**又来一次」，
 * 这个挡的是「**上一次还在读、这一次已经进来了**」。后者在缓存里查不到任何东西，
 * 于是每次都新起一个 PowerShell——快捷键连按、或插件与剪贴板候选同时来问时就会叠起来。
 */
let inFlightClipboardFileRead: Promise<string[]> | null = null
/** 上一次快捷键唤出时送出去的剪贴板文件指纹，避免同一批文件反复挂候选。 */
let lastShortcutClipboardFileKey = ''

/**
 * 把剪贴板里的 file:// 地址还原成本地路径。
 *
 * uri-list 里的中文名是百分号编码的，Windows 的盘符还是 file:///C:/x 这种写法，不能直接切前缀。
 */
function clipboardFileUrlToPath(value: string): string {
  const trimmed = String(value || '').trim().replace(/\r$/, '')
  // 剪贴板里的原始地址；只有 file: 开头才可能指向本地文件。
  if (!/^file:/i.test(trimmed)) return ''
  const raw = trimmed.slice(5)
  // file://host/share/... 是网络共享（UNC），主机名丢掉路径就废了。
  const hostMatch = /^\/\/([^/]+)/.exec(raw)
  const host = hostMatch && hostMatch[1] && hostMatch[1].toLowerCase() !== 'localhost' ? hostMatch[1] : ''
  let rest = raw.replace(/^\/\//, '')
  if (host) rest = rest.slice(host.length)
  try {
    rest = decodeURIComponent(rest)
  } catch {
    // 编码坏了就按原文用：至少路径里的普通字符还在，比整条丢掉强。
  }
  // 网络共享要把主机名和共享名之间的分隔符补回来：rest 的前导斜杠在这里被吃掉，
  // 少了它 file://server/share/x.txt 会变成 \\servershare\x.txt。
  if (process.platform === 'win32') return (host ? '\\\\' + host + '\\' : '') + rest.replace(/^\/+/, '').replace(/\//g, '\\')
  return (host ? '//' + host : '') + '/' + rest.replace(/^\/+/, '')
}

/** 解析 text/uri-list 形状的剪贴板文本（Linux 的 uri-list 与 GNOME 的 copied-files 都是这个形状）。 */
function parseClipboardFileUriList(value: string): string[] {
  return String(value || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    // GNOME 的第一行是 copy / cut 动作，不是路径。
    .filter((line) => !/^(copy|cut)$/i.test(line))
    .map(clipboardFileUrlToPath)
    .filter(Boolean)
}

/** macOS：NSFilenamesPboardType 是一段 plist，路径都在 <string> 节点里；单选时只有 public.file-url。 */
function parseMacClipboardFilePaths(): string[] {
  const paths: string[] = []
  const plist = String(clipboard.read('NSFilenamesPboardType') || '')
  // plist 里的路径节点；XML 转义要还原，否则名字里的 & 会变成 &amp;。
  for (const match of plist.matchAll(/<string>([^<]*)<\/string>/g)) {
    paths.push(match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'))
  }
  const single = clipboardFileUrlToPath(String(clipboard.read('public.file-url') || ''))
  if (single) paths.push(single)
  return paths
}

/**
 * Windows：向 PowerShell 要一次 CF_HDROP 里的完整文件列表。
 *
 * 为什么要绕这一道：Windows 上「复制多个文件」的完整列表只存在于 CF_HDROP，而 Electron 读不到它——
 * readBuffer('FileNameW') 只回第一个文件（实测两个文件时只有 60 字节），availableFormats() 虽然列出
 * text/uri-list，读出来却是空串。PowerShell 的 FileDropList 走系统 DragQueryFile，能拿到全部路径
 * （含中文名），代价是一次进程启动（实测 500ms 上下），所以外面套了缓存。
 *
 * 这一层还要挡住**并发重复启动**（见下面的 inFlightClipboardFileRead）：
 * 缓存只挡得住「读完之后又来一次」，挡不住「上一次还在读、这一次已经进来了」。
 */
function readWindowsClipboardFilePaths(): Promise<string[]> {
  // 已经有一次在飞就直接复用它的结果：快捷键连按、或剪贴板候选与插件同时来问时，
  // 没有这一层就会有多个 PowerShell 同时启动——每次约 500ms 且各占一个核，
  // 叠起来就是「CPU 高、进程列表里一排 powershell」。
  if (inFlightClipboardFileRead) return inFlightClipboardFileRead
  const pending = new Promise<string[]>((resolvePaths) => {
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$list = [System.Windows.Forms.Clipboard]::GetFileDropList()',
      // 用 NUL 连接：路径里理论上可以带换行，只有 NUL 分隔才无歧义。
      '[Console]::Out.Write([string]::Join([char]0, [string[]]$list))'
    ].join('; ')
    // PowerShell 子进程；命令行是固定脚本，没有任何用户输入拼进去。
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
    // 本次读取的标准输出与错误输出。
    let stdout = ''
    let stderr = ''
    let settled = false
    /** 只允许出一次结果：超时、出错、正常结束都会走到这里。 */
    const finish = (paths: string[]): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePaths(paths)
    }
    // 超时兜底：PowerShell 起不来或卡住时不能让候选永远悬着。
    const timer = setTimeout(() => {
      // 必须杀进程树：PowerShell 会再拉起宿主进程，只 kill 外壳会留下孤儿
      //（实测能在任务管理器里看到父进程已死的 powershell.exe 一直挂着）。
      killProcessTree(child)
      finish([])
    }, 3000)
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', (error) => {
      console.warn('[clipboard] 读取剪贴板文件失败：' + error.message)
      finish([])
    })
    child.on('close', () => {
      if (stderr.trim()) console.warn('[clipboard] 读取剪贴板文件的 PowerShell 输出：' + stderr.trim().slice(0, 500))
      finish(stdout.split('\u0000').map((item) => item.trim()).filter(Boolean))
    })
  })
  inFlightClipboardFileRead = pending
  // 无论成功失败都要把「在飞」标记放掉，否则一次失败会把这扇门永久焊死。
  void pending.finally(() => {
    if (inFlightClipboardFileRead === pending) inFlightClipboardFileRead = null
  })
  return pending
}

/** 剪贴板里是否可能放着一组文件（不启进程的粗判，用来决定值不值得走昂贵的读取）。 */
function clipboardHasFileDrop(): boolean {
  try {
    const formats = clipboard.availableFormats().map((format) => format.toLowerCase())
    if (process.platform === 'win32') {
      // Windows 上 Electron 把 CF_HDROP 报成 text/uri-list，但内容读不出来，只能当存在性判据；
      // 复制文本或图片时不会同时给出这个格式，所以再排掉「本来就有文本 / 图片」的情况。
      return formats.includes('text/uri-list') && !formats.some((format) => format.startsWith('image/')) && !clipboard.readText().trim()
    }
    if (process.platform === 'darwin') return formats.some((format) => format === 'nsfilenamespboardtype' || format === 'public.file-url')
    return formats.includes('text/uri-list') || formats.includes('x-special/gnome-copied-files')
  } catch {
    return false
  }
}

/**
 * 把一组路径放进系统剪贴板，让用户能粘到别的应用里。
 *
 * **为什么 Windows 上要起一次 PowerShell。** Windows 的「剪贴板里放文件」是一个独立的剪贴板格式
 * （CF_HDROP），Electron 的 `clipboard.write()` 只接受文本 / HTML / 图片 / RTF / 书签这几种，
 * **没有写 CF_HDROP 的通道**——这与读取那侧的困境是同一个（见 readWindowsClipboardFilePaths：
 * 读的时候也得靠 PowerShell 的 FileDropList）。所以这里用 .NET 的 SetFileDropList 写进去。
 *
 * 反过来的代价是：写 CF_HDROP 用 .NET 只要一次 SetFileDropList，比读那一侧（要 DragQueryFile
 * 逐条取）便宜，但仍然是一次进程启动（实测 300ms 上下）。
 *
 * **不做并发去重**：读那一侧要防的是「同一个剪贴板被反复读」，写这一侧每次调用的入参都可能不同，
 * 合并两个不同的写入请求是错的。
 *
 * macOS / Linux 走 Electron 自带的 `clipboard.writeBuffer`：
 * - macOS 写 `NSFilenamesPboardType`（就是读取那侧解析的那个格式），plist 由我们自己拼；
 * - Linux 写 `x-special/gnome-copied-files`（GNOME 的文件管理器约定），内容是 `copy\n<uri>`。
 */
async function copyFilePathsToClipboard(payload: unknown): Promise<boolean> {
  const requested = Array.isArray(payload) ? payload : []
  // 收窄成「存在且不重复的绝对路径」：插件可能传来拼错、相对或已删掉的路径，
  // 放进剪贴板的必须是真的能粘出来的东西——粘一个不存在的路径，用户只会得到一句系统报错。
  const paths: string[] = []
  for (const item of requested) {
    const candidate = String(item || '').trim()
    if (!candidate || !isAbsolute(candidate) || !existsSync(candidate)) continue
    if (paths.some((existing) => isSamePluginPath(existing, candidate))) continue
    paths.push(candidate)
  }
  // 一条有效路径都没有：直接回 false，不要用空列表覆盖用户当前的剪贴板。
  if (!paths.length) return false

  if (process.platform === 'win32') return copyFilePathsOnWindows(paths)
  if (process.platform === 'darwin') return copyFilePathsOnMac(paths)
  return copyFilePathsOnLinux(paths)
}

/**
 * Windows：用 .NET 的 SetFileDropList 写 CF_HDROP。
 *
 * 路径通过**环境变量**传给 PowerShell，而不是拼进命令行：命令行是固定脚本，任何用户可控的值
 * 都不进 shell（文件名里带引号、分号、反引号都会破坏拼接）。这一点与既有的
 * `openLocalApplicationAsAdmin` 同一路数。
 *
 * **用 JSON 编码，不用 NUL 分隔。** NUL 分隔在读取那侧是对的（那是 PowerShell 往 stdout 写，
 * 字节流里可以有 NUL），但这里方向相反——值要经 `spawn` 的 env 传过去，而 **Node 的环境变量
 * 不允许含 NUL 字节**，`spawn` 会直接抛 `ERR_INVALID_ARG_VALUE`。换行分隔也不行：Windows
 * 文件名里 `\n` 是合法字符，会切错。JSON 无歧义，PowerShell 的 `ConvertFrom-Json` 直接解成数组。
 */
function copyFilePathsOnWindows(paths: string[]): Promise<boolean> {
  return new Promise<boolean>((resolveDone) => {
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$items = ConvertFrom-Json $env:TOOLZEN_CLIP_PATHS',
      '$list = New-Object System.Collections.Specialized.StringCollection',
      'foreach ($item in $items) { if ($item) { [void]$list.Add([string]$item) } }',
      '[System.Windows.Forms.Clipboard]::SetFileDropList($list)'
    ].join('; ')
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      // 路径只走环境变量，不进命令行；JSON 编码的理由见上面的说明。
      env: { ...process.env, TOOLZEN_CLIP_PATHS: JSON.stringify(paths) }
    })
    let stderr = ''
    let settled = false
    /** 只允许出一次结果：超时、出错、正常结束都会走到这里。 */
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveDone(ok)
    }
    // 超时兜底：PowerShell 起不来或卡在剪贴板争用上时，不能让这次调用永远悬着。
    const timer = setTimeout(() => {
      killProcessTree(child)
      finish(false)
    }, 3000)
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', (error) => {
      console.warn('[clipboard] 写入剪贴板文件失败：' + error.message)
      finish(false)
    })
    child.on('close', (code) => {
      if (stderr.trim()) console.warn('[clipboard] 写入剪贴板文件的 PowerShell 输出：' + stderr.trim().slice(0, 500))
      finish(code === 0)
    })
  })
}

/**
 * macOS：自己拼 NSFilenamesPboardType 的 plist，写进剪贴板。
 *
 * 这个格式就是一个 XML plist，`<array><string>路径</string>...</array>`。**路径里的 XML 特殊字符
 * 必须转义**——不转义的话，名字里带 `&` 的文件会让 Finder 粘不出来（甚至把整个 plist 判成非法）。
 */
function copyFilePathsOnMac(paths: string[]): boolean {
  const escapeXml = (value: string): string => value
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  // 与读取那侧（parseMacClipboardFilePaths）解析的格式逐字对应。
  const plist = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + '<plist version="1.0"><array>'
    + paths.map((item) => `<string>${escapeXml(item)}</string>`).join('')
    + '</array></plist>'
  try {
    clipboard.writeBuffer('NSFilenamesPboardType', Buffer.from(plist, 'utf8'))
    // 单文件时补一个 public.file-url：部分应用只认这个（与读取那侧的两条路一致）。
    if (paths.length === 1) clipboard.writeBuffer('public.file-url', Buffer.from(pathToFileUrl(paths[0]), 'utf8'))
    return true
  } catch (error) {
    console.warn('[clipboard] 写入剪贴板文件失败：' + (error instanceof Error ? error.message : String(error)))
    return false
  }
}

/**
 * Linux：写 GNOME 约定的 `x-special/gnome-copied-files`，内容是 `copy` 行加若干 file:// URI。
 *
 * 与读取那侧解析的格式一致（见 parseClipboardFileUriList）。KDE 的文件管理器认 `text/uri-list`，
 * 所以两个格式都写一份——写两份不会互相干扰，各自的应用读自己认的那个。
 */
function copyFilePathsOnLinux(paths: string[]): boolean {
  try {
    const uris = paths.map(pathToFileUrl)
    // GNOME 约定：首行是动作（copy），其后每行一个 URI。
    const gnomePayload = ['copy', ...uris].join('\n')
    clipboard.writeBuffer('x-special/gnome-copied-files', Buffer.from(gnomePayload, 'utf8'))
    clipboard.writeBuffer('text/uri-list', Buffer.from(uris.join('\r\n'), 'utf8'))
    return true
  } catch (error) {
    console.warn('[clipboard] 写入剪贴板文件失败：' + (error instanceof Error ? error.message : String(error)))
    return false
  }
}

/**
 * 把本地绝对路径转成 file:// URI。
 *
 * Windows 的 `C:\a\b.txt` 要变成 `file:///C:/a/b.txt`（盘符前那条斜杠不能少，反斜杠要换成正斜杠，
 * 特殊字符要百分号编码）；POSIX 的 `/a/b.txt` 变成 `file:///a/b.txt`。
 */
function pathToFileUrl(target: string): string {
  // 统一成正斜杠后的路径。
  const normalized = target.replace(/\\/g, '/')
  // 每一段单独编码：连分隔符一起编码会把 / 变成 %2F，那样 URI 就断了。
  const encoded = normalized.split('/').map((segment) => encodeURIComponent(segment)).join('/')
  if (/^[a-zA-Z]:\//.test(encoded)) return 'file:///' + encoded
  return 'file://' + (encoded.startsWith('/') ? '' : '/') + encoded
}

/**
 * 用系统默认方式打开一个文件或文件夹。
 *
 * **为什么返回布尔值而不是抛错**：`shell.openPath` 在打开失败时**不抛异常**，它把错误描述当作
 * 返回值的字符串回给你（打不开就回一句「没有关联的应用」）。插件要的是「成没成」，
 * 所以这里把非空返回值翻译成 false。
 *
 * 与 `shellOpenExternal` 的分工：那个只放行 http/https（防协议滥用），这个是本地路径，
 * 必须存在且是绝对路径——否则等于给插件一个「用系统默认程序打开任意字符串」的口子。
 */
async function openPluginPath(payload: unknown): Promise<boolean> {
  const target = String(payload || '').trim()
  if (!target || !isAbsolute(target) || !existsSync(target)) return false
  try {
    // 打不开时这里是错误描述，成功时是空串。
    const openError = await shell.openPath(target)
    return !openError
  } catch (error) {
    console.warn('[plugin] 打开路径失败：' + (error instanceof Error ? error.message : String(error)))
    return false
  }
}

/**
 * 取文件 / 文件夹 / 扩展名对应的系统图标，回 Base64 Data URL。
 *
 * **macOS 上刻意不走 `app.getFileIcon`。** 本文件的 `extractApplicationIcons` 那一路已经踩过：
 * 在 macOS 上它可能触发原生崩溃（注释见 `readApplicationIcon` 附近的说明）。所以这里：
 * - macOS：只对**应用包**（.app）直接读包内的 ICNS；其余一律回空串，让插件走自己的降级；
 * - Windows / Linux：走 `app.getFileIcon`，并且**串行调用**——它并发调用时不稳定，
 *   插件那边通常会一次问一批，宿主这层挡一下比让它崩掉好。
 *
 * 拿不到图标回空串而不是抛错：图标只是锦上添花，插件应当能照常显示文件名。
 */
const fileIconReadQueue: Array<() => void> = []
// 串行执行 app.getFileIcon 的等待队列。
let fileIconReading = false
// 当前是否已有一个取图标的调用在跑。

async function readFileIconDataUrl(payload: unknown): Promise<string> {
  const source = (payload && typeof payload === 'object' ? payload : {}) as { path?: unknown; size?: unknown }
  const target = String(source.path || '').trim()
  if (!target) return ''
  const requestedSize = Number(source.size)
  // 请求的图标边长；非法值交给系统默认。
  const size = Number.isFinite(requestedSize) && requestedSize > 0 ? Math.floor(requestedSize) : undefined
  try {
    // .app 包在 macOS 上走 ICNS 直读，避开可能崩原生进程的那条路。
    if (process.platform === 'darwin') {
      const iconPath = resolveMacApplicationIconPath(target)
      // 包内定位到的 ICNS 路径；不是 .app 或包里没有图标时为空串。
      if (!iconPath) return ''
      // sips 转换后的 PNG 数据。
      const png = await convertMacIcnsToPng(iconPath, getApplicationIconCacheKey({ path: iconPath, index: 0 }))
      return png ? `data:image/png;base64,${png.toString('base64')}` : ''
    }
    // 扩展名（如 `.txt`）也能问图标，此时路径本身不必存在——与 uTools 的行为一致。
    const isExtensionQuery = target.startsWith('.') && !target.includes('/') && !target.includes('\\')
    if (!isExtensionQuery && !existsSync(target)) return ''
    const image = await runSerializedFileIconRead(target, size)
    return image && !image.isEmpty() ? image.toDataURL() : ''
  } catch (error) {
    console.warn('[plugin] 读取文件图标失败：' + (error instanceof Error ? error.message : String(error)))
    return ''
  }
}

/**
 * 串行跑一次 `app.getFileIcon`。
 *
 * 并发调用它在部分平台上不稳定（同一批图标里偶发返回空图或直接失败），而插件问图标通常是
 * 「一次列一批文件」——正好是最容易撞上并发的形状。排队比并发慢一点，但结果稳定。
 */
function runSerializedFileIconRead(target: string, size: number | undefined): Promise<NativeImage> {
  return new Promise<NativeImage>((resolveImage) => {
    // 排到队尾：前一个跑完再来叫我。
    const start = (): void => {
      fileIconReading = true
      // 用 Promise.resolve 包一层：getFileIcon 也可能同步抛。
      Promise.resolve()
        .then(() => app.getFileIcon(target, size ? { size: 'normal' } : undefined))
        .then((image) => resolveImage(image))
        .catch(() => resolveImage(nativeImage.createEmpty()))
        .finally(() => {
          fileIconReading = false
          const next = fileIconReadQueue.shift()
          if (next) next()
        })
    }
    if (fileIconReading) fileIconReadQueue.push(start)
    else start()
  })
}

/** 设备标识缓存；同一进程内不必反复算。 */
let nativeDeviceIdCache: string | null = null

/**
 * 设备标识：机器名 + 平台做 SHA-256，取前 32 个十六进制字符。
 *
 * 为什么不用现成的机器码（MachineGuid / IOPlatformUUID）：那些要读注册表或起子进程，
 * 而这个值只需要「同一台机器稳定、跨插件一致、不泄露明文机器名」。机器名 + 平台已经满足，
 * 且是一次纯计算。
 *
 * **不做持久化**：改成机器名就会变，这是刻意的——插件不该拿它当账号 ID 用（JSDoc 里也这么写了）。
 */
function getNativeDeviceId(): string {
  if (nativeDeviceIdCache) return nativeDeviceIdCache
  const raw = `${hostname()}|${process.platform}|${process.arch}`
  // 取 32 位十六进制：够唯一，又不至于长到要塞进 URL 或数据库字段时难看。
  nativeDeviceIdCache = createHash('sha256').update(raw).digest('hex').slice(0, 32)
  return nativeDeviceIdCache
}

/**
 * 解析插件自己的数据目录 / 临时目录，缺失时创建。
 *
 * **按插件 code 隔离**是这里的全部要点：不隔离的话，两个插件会往同一个目录里写同名文件，
 * 而且一个插件能读到另一个插件的数据——那等于绕过了「插件之间互不可见」这条底线。
 *
 * 身份从哪来：`pluginCode` 优先取 payload（主窗体渲染层注入，值来自宿主的 createPluginApiContext，
 * 插件伪造不了）；独立窗口 / 悬浮窗里 sender 能查到上下文，用 sender 上的更可信。
 */
function resolvePluginStoragePath(senderId: number, payload: unknown, kind: 'data' | 'temp'): string {
  const context = pluginWindowContexts.get(senderId)
  // 发送者窗口登记着的插件上下文（独立窗口 / 悬浮窗才有）。
  const fromPayload = String((payload && typeof payload === 'object' ? (payload as { pluginCode?: unknown }).pluginCode : '') || '').trim()
  const pluginCode = context?.pluginCode || fromPayload
  if (!pluginCode) return ''
  // code 会被拼进路径，必须收窄成安全字符集，否则 `../` 能跳出插件目录。
  const safeCode = pluginCode.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)
  if (!safeCode) return ''
  const base = kind === 'data'
    ? join(toolZenUserDataPath, 'plugin-data', safeCode)
    : join(app.getPath('temp'), 'ToolZen', 'plugin-temp', safeCode)
  try {
    mkdirSync(base, { recursive: true })
    return base
  } catch (error) {
    console.warn('[plugin] 创建插件目录失败：' + (error instanceof Error ? error.message : String(error)))
    return ''
  }
}

/** 把 unknown 收窄成普通对象；不是对象就给空对象（省得每处都写一遍三目）。 */
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

/**
 * 解析发起 db 调用的插件编码。
 *
 * 与 `resolvePluginStoragePath` 同一套判定：独立窗口 / 悬浮窗在 `pluginWindowContexts` 里
 * 登记着身份；主窗口里的插件认不出来，只能靠入参自报（`pluginCode` 由渲染层注入）。
 * 两条路都走不通就回空串，调用方据此拒绝——**绝不能用「猜一个」的方式兜底**，
 * 那会让一个插件的写入落进另一个插件的库里。
 */
function resolvePluginDbCode(senderId: number, payload: Record<string, unknown>): string {
  const context = pluginWindowContexts.get(senderId)
  const fromPayload = String(payload.pluginCode ?? '').trim()
  return context?.pluginCode || fromPayload
}

/**
 * 某个插件的数据库根目录。
 *
 * 放在 `plugin-data/<code>/db` 下，与插件自己的数据目录（`system:plugin-data-path`）并列——
 * 插件可能已经在那个目录里放了自己的文件，把 db 直接铺在它下面会让两者混在一起。
 */
function resolvePluginDbRoot(senderId: number, payload: Record<string, unknown>): string {
  const pluginCode = resolvePluginDbCode(senderId, payload)
  if (!pluginCode) return ''
  const safeCode = pluginCode.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)
  if (!safeCode) return ''
  const root = join(toolZenUserDataPath, 'plugin-data', safeCode, 'db')
  try {
    mkdirSync(root, { recursive: true })
    return root
  } catch (error) {
    console.warn('[plugin-db] 创建数据库目录失败：' + (error instanceof Error ? error.message : String(error)))
    return ''
  }
}

/**
 * 每个插件一条串行队列。
 *
 * `putDocument` 的流程是「读现有 rev → 比较 → 写」。同一个插件的两次写入并发时，
 * 两边可能都读到同一个旧 rev，于是都认为自己是合法更新——`_rev` 保护就形同虚设。
 * 串行化之后，同一个插件的写永远先来后到，不同插件之间仍然并行。
 *
 * 队列用完即删（`finally` 里清），不会随插件数量无限增长。
 */
const pluginDbQueues = new Map<string, Promise<unknown>>()

/** 把一个操作排到该插件的队尾，返回它自己的结果。 */
async function runSerializedForPlugin<T>(root: string, action: () => T): Promise<T> {
  const previous = pluginDbQueues.get(root) ?? Promise.resolve()
  // 前一个失败时不能把整条链带断，所以两个分支都接着跑 action。
  const current = previous.then(() => action(), () => action())
  /*
   * 队列里存的是**吞掉异常的那一份**：否则一个失败的操作会让后面 allSettled 不掉，
   * 更糟的是未处理的 rejection 会触发 Node 的告警。
   * 只创建**一次**——每次 `catch()` 都返回新的 Promise 对象，用两次比较永远不相等（踩过）。
   */
  const tail = current.then(() => undefined, () => undefined)
  pluginDbQueues.set(root, tail)
  try {
    return await current
  } finally {
    // 只有当队列尾部还是自己时才删，避免把后来者的链丢掉。
    if (pluginDbQueues.get(root) === tail) pluginDbQueues.delete(root)
  }
}

/**
 * 本次会话被用户交出来的路径集合（剪贴板文件、对话框选择、拖放/粘贴登记）。
 *
 * 这不是防恶意插件的墙——插件的权限门在渲染层，口径与 file:dialog 一致，有 file:write 的插件
 * 本来就能自己 grant。它防的是误操作：插件手里那串路径可能是拼错、过期或跨目录的，rename 只肯
 * 动用户确实交给它的那些文件和目录，别的一律回 not-granted。
 */
const pluginGrantedPaths = new Set<string>()

/** 授权比较用的规范化路径：Windows 不区分大小写，末尾分隔符不算差异。 */
function normalizePluginPath(value: string): string {
  const resolved = resolve(String(value || '').trim())
  // 根目录（C:\ 或 /）保留末尾分隔符，其余去掉，否则 C:\dir\ 与 C:\dir 会被当成两个授权。
  const trimmed = resolved.length > 1 ? resolved.replace(/[\\/]+$/, '') : resolved
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/** 两个路径是否指向同一处。 */
function isSamePluginPath(left: string, right: string): boolean {
  return normalizePluginPath(left) === normalizePluginPath(right)
}

/** 登记一批授权路径，返回真正收下的那些；只收绝对路径。 */
function grantPluginFilePaths(paths: unknown): string[] {
  const granted: string[] = []
  for (const item of Array.isArray(paths) ? paths : []) {
    const target = String(item || '').trim()
    // 相对路径的含义随进程工作目录变化，不能当作授权依据。
    if (!target || !isAbsolute(target)) continue
    const normalized = normalizePluginPath(target)
    if (pluginGrantedPaths.has(normalized)) continue
    pluginGrantedPaths.add(normalized)
    granted.push(target)
  }
  return granted
}

/** 该路径是否已在本会话的授权范围内（自身被授权，或它处在某个被授权的目录下面）。 */
function isPluginPathGranted(target: string): boolean {
  const normalized = normalizePluginPath(target)
  if (pluginGrantedPaths.has(normalized)) return true
  // 往上找被授权的目录：用户把整个文件夹交给插件后，插件要能改里面的文件和子目录。
  let current = normalized
  while (true) {
    const separatorIndex = Math.max(current.lastIndexOf('\\'), current.lastIndexOf('/'))
    if (separatorIndex <= 0) return false
    current = current.slice(0, separatorIndex)
    if (pluginGrantedPaths.has(current)) return true
  }
}

/** 插件单次写入的字节上限：IPC 会把整块内容复制一份，再大就得不偿失。 */
const PLUGIN_FILE_WRITE_MAX_BYTES = 512 * 1024 * 1024

/**
 * 插件单次读取的字节上限。
 *
 * 比写入的 512MB 小得多是有意的：读回来的这块内容要在**渲染进程里再驻留一份**，
 * 而写入只是把插件手里已有的那块交出去。64MB 一次已经能让「边读边发」的大文件传输
 * 把内存峰值压在一个分片量级（见 file.read 的 offset / eof 契约），再大就只是白白占内存。
 */
const PLUGIN_FILE_READ_MAX_BYTES = 64 * 1024 * 1024

/** 按偏移读取文件内容的结果信封，与插件侧契约一致。 */
type PluginFileReadResult = { ok: boolean; data?: ArrayBuffer; size?: number; eof?: boolean; code?: string; message?: string }

/** 写入结果信封，与插件侧契约一致。 */
type PluginFileWriteResult = { ok: boolean; path?: string; code?: string; message?: string }

/**
 * 按偏移读一段文件内容（插件侧由 file:read-content 权限拦截）。
 *
 * 护栏与 write / rename 同一层：只肯读**本会话里用户确实交出来过的路径**。
 * 这条比写入更要紧——写错了顶多毁一个文件，读错了是把用户磁盘上的任意内容交给插件，
 * 而插件是第三方代码。所以哪怕插件声明了权限，没有 grant 过的路径一律 not-granted。
 *
 * 返回值刻意带上 size 与 eof：调用方据此循环 `offset += data.byteLength`，
 * 不必先 scan 一次、也不会因为「读到的比要的少」而误判成文件结束。
 *
 * 单独成函数（而不是写在 ipcMain.handle 里）是为了让主进程烟测能直接调它——
 * 走 IPC 需要真窗口，而这里的判定逻辑（偏移语义、eof、护栏）与窗口无关。
 */
async function readPluginFileContent(payload: unknown): Promise<PluginFileReadResult> {
  const request = (payload && typeof payload === 'object' ? payload : {}) as { path?: unknown; offset?: unknown; length?: unknown }
  const target = String(request.path || '').trim()
  // 目标绝对路径。
  if (!target || !isAbsolute(target)) return { ok: false, code: 'invalid', message: '需要一个绝对路径' }
  if (!isPluginPathGranted(target)) {
    return { ok: false, code: 'not-granted', message: '该路径不在本次会话的授权范围内，请先用 file.grant 登记' }
  }
  // 起始偏移：不传按 0 处理。
  const offsetValue = Number(request.offset)
  if (request.offset != null && (!Number.isFinite(offsetValue) || offsetValue < 0)) {
    return { ok: false, code: 'invalid', message: 'offset 须为不小于 0 的数字' }
  }
  const start = request.offset == null ? 0 : Math.floor(offsetValue)
  // 读取长度：不传就按上限读一段，由 eof 告诉调用方还有没有。
  const lengthValue = Number(request.length)
  if (request.length != null && (!Number.isFinite(lengthValue) || lengthValue < 0)) {
    return { ok: false, code: 'invalid', message: 'length 须为不小于 0 的数字' }
  }
  const length = request.length == null ? PLUGIN_FILE_READ_MAX_BYTES : Math.min(Math.floor(lengthValue), PLUGIN_FILE_READ_MAX_BYTES)
  // 已打开的文件句柄；无论成功失败都要关掉。
  let handle: FileHandle | null = null
  try {
    handle = await open(target, 'r')
    const stats = await handle.stat()
    if (stats.isDirectory()) return { ok: false, code: 'EISDIR', message: '这是一个目录，不能按文件读取' }
    const size = stats.size
    // 偏移已经到末尾（或刚好等于文件大小）：回一个空块并标 eof，别让调用方以为读失败。
    if (start >= size) return { ok: true, data: new ArrayBuffer(0), size, eof: true }
    const toRead = Math.min(length, size - start)
    // 读进一块临时缓冲；后面按真实读到的长度裁出来。
    const buffer = Buffer.allocUnsafe(toRead)
    const { bytesRead } = await handle.read(buffer, 0, toRead, start)
    /*
     * 必须 slice 出一份新的 ArrayBuffer 再交出去。
     *
     * allocUnsafe 对小块走的是共享内存池，buffer.subarray 仍指向池里那一段；
     * 直接把它交给 IPC 等于把池里相邻的内存也一起暴露出去，而且下一次分配会把它覆盖掉。
     */
    const data = buffer.subarray(0, bytesRead)
    return {
      ok: true,
      data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      size,
      eof: start + bytesRead >= size
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    // 错误码翻译成人能看懂的话：插件直接拿去 toast 就够用。
    if (code === 'ENOENT') return { ok: false, code: 'ENOENT', message: '文件不存在' }
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, code: 'EACCES', message: '没有读取该文件的权限' }
    if (code === 'EBUSY') return { ok: false, code: 'EBUSY', message: '文件被其他程序占用' }
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : '读取失败' }
  } finally {
    if (handle) await handle.close().catch(() => undefined)
  }
}

/**
 * 写入二进制内容到磁盘（插件侧由 file:write 权限拦截）。
 *
 * 与 rename 同一层护栏：只肯写「本次会话里用户确实交出来过的路径」——
 * showSaveDialog 选中的、剪贴板里的文件、拖放登记过的、或插件事先 grant 过的。
 *
 * 支持 `offset` 指定写入起点：不传时保持「从 0 开始整份覆盖」的老语义（**会截断**），
 * 传了就从该偏移落笔、不截断，用于边收边写的大文件传输。父目录一律自动补建。
 *
 * 同样单独成函数，供主进程烟测直接调用。
 */
async function writePluginFileContent(payload: unknown): Promise<PluginFileWriteResult> {
  const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const target = String(body.path || '').trim()
  // 目标绝对路径。
  if (!target || !isAbsolute(target)) return { ok: false, code: 'invalid', message: '需要一个绝对路径' }
  if (!isPluginPathGranted(target)) {
    return { ok: false, code: 'not-granted', message: '该路径不在本次会话的授权范围内，请先用 showSaveDialog 选择或 file.grant 登记' }
  }
  const raw = body.data
  // 插件交来的二进制内容。
  let buffer: Buffer
  if (Buffer.isBuffer(raw)) buffer = raw
  else if (raw instanceof ArrayBuffer) buffer = Buffer.from(raw)
  else if (ArrayBuffer.isView(raw)) buffer = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  else return { ok: false, code: 'invalid', message: 'data 必须是二进制内容（ArrayBuffer / TypedArray）' }
  if (buffer.byteLength > PLUGIN_FILE_WRITE_MAX_BYTES) {
    return { ok: false, code: 'EFBIG', message: `内容 ${Math.round(buffer.byteLength / 1048576)}MB 超过上限 ${PLUGIN_FILE_WRITE_MAX_BYTES / 1048576}MB` }
  }
  // 写入起点：不传时按 0 处理，也就是老语义（整份覆盖并截断）。
  const offsetValue = Number(body.offset)
  if (body.offset != null && (!Number.isFinite(offsetValue) || offsetValue < 0)) {
    return { ok: false, code: 'invalid', message: 'offset 须为不小于 0 的数字' }
  }
  const offset = body.offset == null ? 0 : Math.floor(offsetValue)
  try {
    // 父目录不存在时补上：授权可能给的是一个目录，插件自己拼了子路径。
    mkdirSync(dirname(target), { recursive: true })
    if (offset === 0) {
      // 从 0 写：沿用 writeFile 的整份覆盖语义，长度变短时自动截断，不留上一次的尾巴。
      // 续传时「从 0 重来」本来也该丢掉旧内容，所以这里不必再区分 truncate。
      await writeFile(target, buffer)
      return { ok: true, path: target }
    }
    /*
     * 从中间写：必须定位落笔，绝不能走 writeFile（那会把前面已收的字节抹掉）。
     *
     * 用 'r+' 而不是 'a'：追加模式在并发下位置由内核决定，而续传的偏移是插件算出来的，
     * 两者一旦不一致，落盘的字节会静默错位——文件能打开、内容却是坏的。
     * 目标还不存在时（第一片就带 offset 属于插件用法错误）退回 'w' 建一个，别直接失败。
     */
    let handle: FileHandle
    try {
      handle = await open(target, 'r+')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
      handle = await open(target, 'w')
    }
    try {
      await handle.write(buffer, 0, buffer.byteLength, offset)
      // 插件显式要求按本次写入的长度截断（续传收尾时清掉上一次遗留的多余尾巴）。
      if (body.truncate === true) await handle.truncate(offset + buffer.byteLength)
    } finally {
      await handle.close().catch(() => undefined)
    }
    return { ok: true, path: target }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : '写入失败' }
  }
}

/**
 * 局域网自动发现的组播地址与端口。
 *
 * 选在管理范围组播段（239.255.0.0/16）里自取一个，避开 mDNS 的 5353：
 * 很多企业网络对 5353 有专门的策略，而换一个冷门端口能少踩这些坑。
 */
const LAN_MULTICAST_GROUP = '239.255.77.90'
const LAN_MULTICAST_PORT = 47823
/** 报文协议标识。认不出的一律忽略，避免和同网段别的组播程序串味。 */
const LAN_PROTOCOL = 'toolzen-lan/1'
/** 心跳间隔与过期时间：3 秒播报一次，10 秒收不到就当对方下线。 */
const LAN_ANNOUNCE_INTERVAL_MS = 3000
const LAN_PEER_TTL_MS = 10000
/** 一次发现的默认等待时长与上限。 */
const LAN_DISCOVER_DEFAULT_TIMEOUT_MS = 3000
const LAN_DISCOVER_MAX_TIMEOUT_MS = 15000
/** service / name / payload 的长度上限：组播包越小越不容易被网络设备丢掉。 */
const LAN_SERVICE_MAX_LENGTH = 40
const LAN_NAME_MAX_LENGTH = 60
const LAN_PAYLOAD_MAX_LENGTH = 2048

/** 组播报文（字段名刻意压到一个字母，省带宽）。 */
type LanWireMessage = { p?: unknown; t?: unknown; s?: unknown; i?: unknown; n?: unknown; y?: unknown }
/** 发现到的一个对端。 */
type LanPeer = { id: string; service: string; name: string; address: string; payload: string; lastSeenAt: number }

/** 本进程的组播套接字；懒建，失败时把原因留在 lanSocketError 里。 */
let lanSocket: DgramSocket | null = null
/** 套接字是否已经绑定并加入组播组。 */
let lanSocketReady = false
/** 组播不可用时的原因；插件据此给出「当前网络不支持自动发现」的可读提示。 */
let lanSocketError = ''
/** 心跳定时器。 */
let lanAnnounceTimer: NodeJS.Timeout | null = null
/**
 * 本机正在播报的广告，按 id 索引。
 *
 * 记 ownerId 是为了让插件卸载时能自动收摊：广告挂在窗口上，窗口一销毁就撤掉，
 * 否则同网段的对端会一直看到一个已经关掉的 ToolZen。
 */
const lanLocalAdvertisements = new Map<string, { ownerId: number; service: string; name: string; payload: string }>()
/** 已经挂过 destroyed 清理的窗口，避免重复监听。 */
const lanAdvertisementCleanupHooked = new Set<number>()
/** 已经挂过网段扫描清理的窗口，避免重复监听。两张表分开：广告与扫描的收摊逻辑互不相干。 */
const lanScanOwnerCleanupHooked = new Set<number>()
/** 发现到的对端，按 `service + id` 索引。 */
const lanPeers = new Map<string, LanPeer>()

/** 收窄组播报文里的一个字符串字段。 */
function readLanField(value: unknown, maxLength: number): string {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > maxLength ? text.slice(0, maxLength) : text
}

/** 对端的索引键。 */
function lanPeerKey(service: string, id: string): string {
  return service + '\n' + id
}

/** 清掉已经过期的对端。 */
function pruneLanPeers(now: number): void {
  for (const [key, peer] of lanPeers) {
    if (now - peer.lastSeenAt > LAN_PEER_TTL_MS) lanPeers.delete(key)
  }
}

/**
 * 起一个组播套接字（全进程共用一个）。
 *
 * 共用而不是每次调用建一个：同一个端口重复绑定要靠 SO_REUSEADDR，多开几个套接字只会让
 * 同一份报文被处理多次、心跳也发多份。这里一次建好，播报与发现都走它。
 *
 * 返回是否可用；不可用时 lanSocketError 里是原因（无网卡、组播被禁、端口被占等）。
 */
async function ensureLanSocket(): Promise<boolean> {
  if (lanSocketReady) return true
  if (lanSocketError) return false
  return await new Promise<boolean>((done) => {
    // reuseAddr 让同一台机器上开两个 ToolZen（或调试时反复重启）不会互相抢端口。
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    lanSocket = socket
    /** 只让第一次的结果决定成败，后面的错误不再改判。 */
    let settled = false
    const finish = (ok: boolean, reason?: string): void => {
      if (settled) return
      settled = true
      if (!ok) {
        lanSocketError = reason || '局域网发现不可用'
        lanSocket = null
        try { socket.close() } catch { /* 已经关了 */ }
      } else {
        lanSocketReady = true
      }
      done(ok)
    }
    socket.on('error', (error: Error) => {
      if (settled) {
        // 运行期出错（例如网卡被拔掉）：如实记下，后续调用会拿到不可用。
        lanSocketError = error.message || '局域网发现不可用'
        lanSocketReady = false
        return
      }
      finish(false, error.message)
    })
    socket.on('message', (data: Buffer, remote: { address?: string }) => {
      handleLanMessage(data, String(remote?.address || ''))
    })
    socket.bind(LAN_MULTICAST_PORT, () => {
      try {
        // 只在本网段传播：跨路由的组播既没必要，也常被网关直接丢掉。
        socket.setMulticastTTL(1)
        // 回环打开：同一台电脑上开两个 ToolZen 时能互相发现，调试两机流程时很有用。
        socket.setMulticastLoopback(true)
        socket.addMembership(LAN_MULTICAST_GROUP)
        finish(true)
      } catch (error) {
        finish(false, error instanceof Error ? error.message : '加入组播组失败')
      }
    })
    // 兜底：某些网络环境下 bind 迟迟不回调，别让插件的调用永远挂着。
    setTimeout(() => finish(false, '组播套接字初始化超时'), 3000).unref()
  })
}

/** 往组播组发一条报文。 */
function sendLanMessage(message: Record<string, unknown>): void {
  if (!lanSocket || !lanSocketReady) return
  try {
    const buffer = Buffer.from(JSON.stringify(message), 'utf8')
    lanSocket.send(buffer, 0, buffer.byteLength, LAN_MULTICAST_PORT, LAN_MULTICAST_GROUP, () => undefined)
  } catch {
    // 发不出去就是发不出去（网卡消失等）：心跳下一轮会再试，不必打扰用户。
  }
}

/** 处理一条收到的组播报文。 */
function handleLanMessage(data: Buffer, address: string): void {
  // 报文可能来自同网段任何程序，解析失败一律安静丢掉。
  let message: LanWireMessage
  try {
    message = JSON.parse(data.toString('utf8')) as LanWireMessage
  } catch {
    return
  }
  if (readLanField(message.p, 32) !== LAN_PROTOCOL) return
  const service = readLanField(message.s, LAN_SERVICE_MAX_LENGTH)
  if (!service) return
  const id = readLanField(message.i, 64)
  if (!id) return
  const type = readLanField(message.t, 16)
  if (type === 'probe') {
    // 有人来找：把自己在这一项服务下的广告回给对方（单播回，省得全网再收一遍）。
    for (const [advertisementId, advertisement] of lanLocalAdvertisements) {
      if (advertisement.service !== service) continue
      if (!lanSocket || !lanSocketReady || !address) continue
      try {
        const reply = Buffer.from(JSON.stringify({
          p: LAN_PROTOCOL,
          t: 'announce',
          s: advertisement.service,
          i: advertisementId,
          n: advertisement.name,
          y: advertisement.payload
        }), 'utf8')
        lanSocket.send(reply, 0, reply.byteLength, LAN_MULTICAST_PORT, address, () => undefined)
      } catch {
        // 回不出去就算了：对方下一次探测还会再问。
      }
    }
    return
  }
  if (type !== 'announce') return
  // 自己发出去的广告会因回环回来，记下也没有意义。
  if (lanLocalAdvertisements.has(id)) return
  lanPeers.set(lanPeerKey(service, id), {
    id,
    service,
    name: readLanField(message.n, LAN_NAME_MAX_LENGTH),
    address,
    payload: readLanField(message.y, LAN_PAYLOAD_MAX_LENGTH),
    lastSeenAt: Date.now()
  })
}

/** 启动 / 停掉心跳：有广告在播报时才需要定时器。 */
function syncLanAnnounceTimer(): void {
  if (lanLocalAdvertisements.size > 0) {
    if (lanAnnounceTimer) return
    lanAnnounceTimer = setInterval(() => {
      for (const [id, advertisement] of lanLocalAdvertisements) {
        sendLanMessage({ p: LAN_PROTOCOL, t: 'announce', s: advertisement.service, i: id, n: advertisement.name, y: advertisement.payload })
      }
    }, LAN_ANNOUNCE_INTERVAL_MS)
    // 定时器不该拖着进程不退出。
    lanAnnounceTimer.unref?.()
    return
  }
  if (lanAnnounceTimer) {
    clearInterval(lanAnnounceTimer)
    lanAnnounceTimer = null
  }
}

/**
 * 读出一轮网段扫描的归属：发起调用的窗口 + 插件实例。
 *
 * 插件实例的 code 是**宿主渲染层注进载荷里的**（见 pluginApi 的 api.lan.scan），
 * 不是插件自己能说了算的字段；转发时让注入的那个值优先，插件改不动自己的身份。
 *
 * 归属决定了两件事：取消只认自己那一条，插件之间不能互相打断；
 * 窗口销毁时按 senderId 一网打尽，插件被卸载后不会有连接还挂在那儿打网络。
 */
function readLanScanOwner(sender: WebContents, payload: unknown): { senderId: number; pluginCode: string } {
  const body = (payload && typeof payload === 'object' ? payload : {}) as { pluginCode?: unknown }
  const senderId = sender.id
  // 发起调用的窗口标识。
  if (!lanScanOwnerCleanupHooked.has(senderId)) {
    lanScanOwnerCleanupHooked.add(senderId)
    sender.once('destroyed', () => {
      lanScanOwnerCleanupHooked.delete(senderId)
      cancelLanScansForSender(senderId)
    })
  }
  return { senderId, pluginCode: typeof body.pluginCode === 'string' ? body.pluginCode.slice(0, 80) : '' }
}

/**
 * 开始播报自己的存在（插件侧由 lan:discover 权限拦截）。
 *
 * 返回的 id 用于 stop；插件卸载时宿主会自动收摊，插件不必额外收尾。
 */
async function advertiseLanService(event: { sender: WebContents }, payload: unknown): Promise<Record<string, unknown>> {
  const body = (payload && typeof payload === 'object' ? payload : {}) as { service?: unknown; name?: unknown; payload?: unknown }
  const service = readLanField(body.service, LAN_SERVICE_MAX_LENGTH)
  if (!service) return { ok: false, code: 'invalid', message: 'service 不能为空' }
  if (!(await ensureLanSocket())) return { ok: false, code: 'unavailable', message: lanSocketError || '局域网发现不可用' }
  const id = randomUUID()
  const ownerId = event.sender.id
  // 展示名：没给就用服务名。
  const name = readLanField(body.name, LAN_NAME_MAX_LENGTH) || service
  // 交给对端的载荷（通常是 SDP 连接码）。
  const advertisementPayload = readLanField(body.payload, LAN_PAYLOAD_MAX_LENGTH)
  lanLocalAdvertisements.set(id, { ownerId, service, name, payload: advertisementPayload })
  // 立刻播一次：让已经在探测的对端不用等下一个心跳。
  sendLanMessage({ p: LAN_PROTOCOL, t: 'announce', s: service, i: id, n: name, y: advertisementPayload })
  syncLanAnnounceTimer()
  if (!lanAdvertisementCleanupHooked.has(ownerId)) {
    lanAdvertisementCleanupHooked.add(ownerId)
    event.sender.once('destroyed', () => {
      for (const [advertisementId, advertisement] of lanLocalAdvertisements) {
        if (advertisement.ownerId === ownerId) lanLocalAdvertisements.delete(advertisementId)
      }
      lanAdvertisementCleanupHooked.delete(ownerId)
      syncLanAnnounceTimer()
    })
  }
  return { ok: true, id, name }
}

/** 停止播报。只肯停自己（同一个窗口）登记的广告。 */
function stopLanService(event: { sender: WebContents }, payload: unknown): Record<string, unknown> {
  const body = (payload && typeof payload === 'object' ? payload : {}) as { id?: unknown }
  const id = readLanField(body.id, 64)
  const ownerId = event.sender.id
  if (id) {
    const advertisement = lanLocalAdvertisements.get(id)
    // 不是自己的广告就不动：插件之间不该能互相打断播报。
    if (advertisement && advertisement.ownerId === ownerId) lanLocalAdvertisements.delete(id)
    syncLanAnnounceTimer()
    return { ok: true }
  }
  // 不传 id：停掉本窗口登记的全部广告。
  for (const [advertisementId, advertisement] of lanLocalAdvertisements) {
    if (advertisement.ownerId === ownerId) lanLocalAdvertisements.delete(advertisementId)
  }
  syncLanAnnounceTimer()
  return { ok: true }
}

/**
 * 搜一轮同网段的对端（插件侧由 lan:discover 权限拦截）。
 *
 * 语义是「探一次、等一会儿、把听到的给你」，不是持续订阅：插件要长期盯着就自己隔几秒调一次
 * （一次调用只占一个短窗口，不会像长订阅那样在插件被卸载后还留着一条监听）。
 */
async function discoverLanService(payload: unknown): Promise<Record<string, unknown>> {
  const body = (payload && typeof payload === 'object' ? payload : {}) as { service?: unknown; timeoutMs?: unknown }
  const service = readLanField(body.service, LAN_SERVICE_MAX_LENGTH)
  if (!service) return { ok: false, code: 'invalid', message: 'service 不能为空', peers: [] }
  if (!(await ensureLanSocket())) return { ok: false, code: 'unavailable', message: lanSocketError || '局域网发现不可用', peers: [] }
  const requested = Number(body.timeoutMs)
  const timeoutMs = Number.isFinite(requested) && requested > 0
    ? Math.min(Math.floor(requested), LAN_DISCOVER_MAX_TIMEOUT_MS)
    : LAN_DISCOVER_DEFAULT_TIMEOUT_MS
  pruneLanPeers(Date.now())
  // 先清掉这一项服务上一轮的记录：调用方拿到的永远是「刚刚这一轮听到的」。
  for (const [key, peer] of lanPeers) {
    if (peer.service === service) lanPeers.delete(key)
  }
  sendLanMessage({ p: LAN_PROTOCOL, t: 'probe', s: service, i: 'probe-' + randomUUID() })
  // 探测要发两遍：UDP 组播不保证送达，隔一段时间补一次能显著提高命中率。
  const retry = setTimeout(() => sendLanMessage({ p: LAN_PROTOCOL, t: 'probe', s: service, i: 'probe-' + randomUUID() }), Math.min(600, Math.floor(timeoutMs / 3)))
  retry.unref?.()
  await new Promise((done) => setTimeout(done, timeoutMs))
  clearTimeout(retry)
  pruneLanPeers(Date.now())
  const peers = [...lanPeers.values()]
    .filter((peer) => peer.service === service)
    .sort((left, right) => right.lastSeenAt - left.lastSeenAt)
  return { ok: true, peers }
}

/** 本机网卡地址条目。 */
type LocalAddressEntry = {
  interface: string
  address: string
  family: 'IPv4' | 'IPv6'
  internal: boolean
  /** 是否承担默认路由，即「路由器所在的那块网卡」。探不到时一律 false。 */
  primary: boolean
}

/**
 * 列出本机网卡地址。
 *
 * 用途是排查「两台电脑不在同一网段」这类失败：插件界面上把本机地址显示出来，
 * 用户对一眼就知道该连哪个。**不需要权限**——这些地址在同网段本来就是公开的，
 * 而且它只读不写。仍登记为能力（lan:discover），让老宿主能被 requires 拦下。
 */
async function listLocalAddresses(): Promise<LocalAddressEntry[]> {
  const result: LocalAddressEntry[] = []
  try {
    const interfaces = networkInterfaces()
    for (const [name, entries] of Object.entries(interfaces)) {
      for (const entry of entries || []) {
        // family 在旧版本 Node 上是字符串，新版本可能给数字，两种都收下。
        const family = String(entry.family) === 'IPv6' || (entry.family as unknown as number) === 6 ? 'IPv6' : 'IPv4'
        result.push({ interface: name, address: entry.address, family, internal: Boolean(entry.internal), primary: false })
      }
    }
  } catch {
    // 拿不到网卡信息时回空数组，插件据此显示「读取失败」，不必抛。
  }
  /*
   * 标出承担默认路由的那一条。
   *
   * 顺序不可靠：`networkInterfaces()` 的枚举顺序既不是路由优先级，也不是接口优先级，
   * 插件若直接取第一条，多网卡机器上就会显示成 VPN / 虚拟交换机的地址，用户以为
   * 插件读错了网卡。这里把「内核实际会用哪块」直接算好交给插件。
   */
  const routeAddress = await findDefaultRouteAddress()
  if (routeAddress) {
    for (const item of result) {
      if (item.family === 'IPv4' && item.address === routeAddress) item.primary = true
    }
  }
  return result
}

/**
 * 把一段文本渲染成二维码 PNG Data URL（插件侧不需要权限）。
 *
 * 用宿主依赖里的 qrcode 生成，插件不必自己打包一份二维码库。只走**核心编码 + PNG 渲染**两条
 * 深路径，绕开 qrcode 主入口：那个入口会 require 浏览器 canvas 渲染器，在主进程里用不上。
 *
 * 返回的地址可以直接喂给 `api.copyClipboardImage`，也可以塞进 <img src>。
 */
async function renderQrCodeDataUrl(payload: unknown): Promise<Record<string, unknown>> {
  const body = (payload && typeof payload === 'object' ? payload : {}) as { text?: unknown; size?: unknown; margin?: unknown; level?: unknown }
  const text = typeof body.text === 'string' ? body.text : ''
  if (!text) return { ok: false, code: 'invalid', message: 'text 不能为空' }
  // 尺寸收窄在 64–1024：再小扫不出来，再大纯属浪费内存。
  const requestedSize = Number(body.size)
  const size = Number.isFinite(requestedSize) && requestedSize > 0 ? Math.max(64, Math.min(1024, Math.floor(requestedSize))) : 320
  // 留白：二维码四周必须有静默区，否则贴到深色背景上扫不出来。
  const requestedMargin = Number(body.margin)
  const margin = Number.isFinite(requestedMargin) && requestedMargin >= 0 ? Math.max(0, Math.min(8, Math.floor(requestedMargin))) : 2
  // 纠错级别：默认 M（约 15% 冗余），长连接码用得上。
  const level = body.level === 'L' || body.level === 'Q' || body.level === 'H' ? body.level : 'M'
  try {
    const data = qrCodeCore.create(text, { errorCorrectionLevel: level })
    const png = qrCodePng.render(data, { margin, width: size, errorCorrectionLevel: level })
    const chunks: Buffer[] = []
    const buffer = await new Promise<Buffer>((resolve, reject) => {
      png.on('error', reject)
      png.on('data', (chunk: Buffer) => chunks.push(chunk))
      png.on('end', () => resolve(Buffer.concat(chunks)))
      png.pack()
    })
    return { ok: true, dataUrl: 'data:image/png;base64,' + buffer.toString('base64'), size }
  } catch (error) {
    // 文本过长（超出二维码容量）时 qrcode 会抛，如实回报而不是给一个扫不出来的图。
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : '生成二维码失败' }
  }
}

/**
 * 插件请求屏幕采集时记下的「这次要录哪个源」。
 *
 * getDisplayMedia 按规范不接受 deviceId（W3C 明确禁止枚举采集源），插件没法在调用时直接指定
 * 「我要第三个窗口」，只能先通过 IPC 把选择告诉主进程，request handler 再据此授权。
 */
const pluginCaptureSelections = new Map<number, { sourceId: string; speaker: boolean }>()
/** 已经挂过 destroyed 清理的窗口，避免重复监听。 */
const pluginCaptureCleanupHooked = new Set<number>()

/**
 * 明确要求「别做会话重置」的窗口。
 *
 * 录制中的插件页一旦被会话重置卸载，录制就断了；插件在开始录制时 hold、结束时 release。
 */
const sessionResetHolds = new Set<number>()
/** 已经挂过 destroyed 清理的会话重置持有者。 */
const sessionResetHoldCleanupHooked = new Set<number>()

/** 屏幕采集 handler 只装在装过的 session 上，避免重复安装。 */
const displayMediaHandlerSessions = new WeakSet<PluginSession>()

/**
 * 安装屏幕采集请求处理器（getDisplayMedia 的唯一通路，也是系统声音的唯一通路）。
 *
 * 不装的话 getDisplayMedia 必抛 NotSupportedError。装了之后由这里决定给哪条流：
 * 只有「刚通过 IPC 声明过要录哪个源」的窗口才放行——否则宿主自己的页面也能静默拿到整屏。
 */
function installDisplayMediaRequestHandler(target?: PluginSession): void {
  const targetSession = target || session.defaultSession
  // 目标会话；同一个会话只装一次。
  if (!targetSession || displayMediaHandlerSessions.has(targetSession)) return
  displayMediaHandlerSessions.add(targetSession)
  targetSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const frameContents = request.frame ? webContents.fromFrame(request.frame) : undefined
    // 发起这次采集的渲染层；拿不到就一律拒绝。
    const selection = frameContents ? pluginCaptureSelections.get(frameContents.id) : undefined
    if (!selection) {
      callback({})
      return
    }
    try {
      // 缩略图尺寸给 0：这里只要源对象本身，不要缩略图，能明显省时间。
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
      const picked = sources.find((item) => item.id === selection.sourceId) || sources[0]
      // 选中的源没找到就退回第一个；一个都没有时只能拒绝。
      if (!picked) {
        callback({})
        return
      }
      callback({
        video: picked,
        // 系统回环音频：Windows 可靠；macOS 需要 14.2+ 且 Info.plist 带 NSAudioCaptureUsageDescription；
        // Linux（PulseAudio / PipeWire）不支持，传了会失败，所以干脆不给。
        ...(selection.speaker && process.platform !== 'linux' ? { audio: 'loopback' as const } : {})
      })
    } catch {
      callback({})
    }
  })
}

/** 区域选区覆盖层当前这一轮的会话。 */
let regionSelectSession: {
  /**
   * webContents.id → 这块屏上的覆盖层窗与它的屏幕原点。
   *
   * 用 Map 而不是单个 window：覆盖层是**一块屏一个窗**（见 selectScreenRegion），
   * 而用户在哪块屏上画的框，就得加那块屏的原点。
   */
  overlays: Map<number, { window: BrowserWindow; origin: { x: number; y: number } }>
  finish: (rect: PluginScreenRect | null) => void
} | null = null

/** 区域选区覆盖层的页面：半透明遮罩 + 拖拽选框。 */
function buildRegionSelectOverlayHtml(): string {
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:rgba(12,14,18,.34);cursor:crosshair;user-select:none;}',
    '#hint{position:fixed;left:50%;top:18px;transform:translateX(-50%);padding:7px 14px;border-radius:999px;background:rgba(16,16,20,.82);color:#fff;font:500 13px/1.4 system-ui,sans-serif;pointer-events:none;white-space:nowrap;}',
    '#sel{position:fixed;display:none;border:2px solid #0a84ff;background:rgba(10,132,255,.16);pointer-events:none;}',
    '#size{position:fixed;display:none;padding:3px 8px;border-radius:6px;background:rgba(16,16,20,.86);color:#fff;font:600 12px/1.4 ui-monospace,Consolas,monospace;pointer-events:none;}',
    '</style></head><body>',
    '<div id="hint">拖拽框选录制区域 · Esc 取消</div>',
    '<div id="sel"></div><div id="size"></div>',
    '<script>',
    'var sel=document.getElementById("sel"),size=document.getElementById("size");',
    'var startX=0,startY=0,dragging=false,current=null;',
    /*
     * 覆盖层正好盖住**一块屏**，所以选框必须夹在这块屏内：
     * 用户拖出窗口后 clientX/Y 会越界或变负，不夹就会算出负宽高。
     */
    'function clamp(v,min,max){return v<min?min:(v>max?max:v);}',
    'function paint(x,y){',
    'x=clamp(x,0,document.documentElement.clientWidth);',
    'y=clamp(y,0,document.documentElement.clientHeight);',
    'var left=Math.min(startX,x),top=Math.min(startY,y),w=Math.abs(x-startX),h=Math.abs(y-startY);',
    'sel.style.display="block";sel.style.left=left+"px";sel.style.top=top+"px";sel.style.width=w+"px";sel.style.height=h+"px";',
    'size.style.display="block";size.textContent=w+" x "+h;',
    'size.style.left=left+"px";size.style.top=(top>26?top-24:top+4)+"px";',
    'current={x:left,y:top,width:w,height:h};}',
    /*
     * 用 pointer 事件 + setPointerCapture：鼠标按住后拖出窗口边界时，
     * 事件仍然回到这个元素上，抬手一定能收到 —— 否则会卡在「画着画着没反应」。
     */
    'document.addEventListener("pointerdown",function(e){dragging=true;',
    'startX=clamp(e.clientX,0,document.documentElement.clientWidth);',
    'startY=clamp(e.clientY,0,document.documentElement.clientHeight);',
    'try{e.target.setPointerCapture(e.pointerId);}catch(err){}',
    'paint(e.clientX,e.clientY);});',
    'document.addEventListener("pointermove",function(e){if(dragging)paint(e.clientX,e.clientY);});',
    'document.addEventListener("pointerup",function(){if(!dragging)return;dragging=false;',
    'if(!current||current.width<8||current.height<8){window.toolzen.regionSelectCancel();return;}',
    'window.toolzen.regionSelectDone(current);});',
    'document.addEventListener("keydown",function(e){if(e.key==="Escape")window.toolzen.regionSelectCancel();});',
    '</script></body></html>'
  ].join('')
}

/** 结束这一轮区域选区；只生效一次。 */
function finishRegionSelect(rect: PluginScreenRect | null): void {
  const active = regionSelectSession
  // 已经结束过就直接返回，避免重复 resolve。
  if (!active) return
  // 先置空再销毁：销毁会触发各窗的 closed → 又回到这里，靠这行拦住重入。
  regionSelectSession = null
  for (const entry of active.overlays.values()) {
    if (!entry.window.isDestroyed()) entry.window.destroy()
  }
  active.finish(rect)
}

/**
 * 在真实桌面上开一层透明置顶覆盖层，让用户框选区域，返回屏幕坐标（DIP）。
 *
 * **一块屏一个窗**，每个窗正好落在该屏的 bounds 上。返回的是 Electron 一贯的
 * DIP 屏幕坐标，可直接喂给 screen.getDisplayMatching 换算到采集流内的位置。
 *
 * 为什么不是一个横跨所有屏的大窗：Windows 会把超出单块屏的窗口夹回**主屏工作区**。
 * 实测（双屏 1646x1029 + 1281x801，并集 2927x1029）：请求并集只能拿到 1649x974，
 * 副屏完全没被覆盖 —— 用户在那里框选不到，表现就是「只能框选主屏」。
 * 逐屏建窗每个都落在自己屏内，不受这条夹取规则影响。
 */
async function selectScreenRegion(): Promise<PluginScreenRect | null> {
  // 同一时刻只允许一轮选区。
  if (regionSelectSession) return null
  const displays = screen.getAllDisplays()
  if (!displays.length) return null
  return await new Promise<PluginScreenRect | null>((resolve) => {
    // webContents.id → 这块屏上的覆盖层与其屏幕原点。
    const overlays = new Map<number, { window: BrowserWindow; origin: { x: number; y: number } }>()
    regionSelectSession = { overlays, finish: resolve }
    // 鼠标当前在哪块屏：只有那块屏上的覆盖层拿焦点，Esc 才落在用户正看着的地方。
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    for (const display of displays) {
      const overlay = new BrowserWindow({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        frame: false,
        show: false,
        transparent: true,
        backgroundColor: '#00000000',
        skipTaskbar: true,
        // 同取色覆盖层：Linux 靠 type 进不了任务栏（见 resolveTaskbarHiddenWindowType）。
        type: resolveTaskbarHiddenWindowType(process.platform),
        resizable: false,
        movable: false,
        minimizable: false,
        fullscreenable: false,
        hasShadow: false,
        roundedCorners: false,
        enableLargerThanScreen: true,
        webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
      })
      // 覆盖层要压在所有窗口之上，包括全屏应用。
      overlay.setAlwaysOnTop(true, 'screen-saver')
      overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      overlays.set(overlay.webContents.id, {
        window: overlay,
        origin: { x: display.bounds.x, y: display.bounds.y }
      })
      overlay.on('closed', () => finishRegionSelect(null))
      overlay.once('ready-to-show', () => {
        if (overlay.isDestroyed()) return
        overlay.show()
        if (display.id === cursorDisplay.id) overlay.focus()
      })
      overlay.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildRegionSelectOverlayHtml())).catch(() => finishRegionSelect(null))
    }
  })
}

/**
 * 读取剪贴板里的文件绝对路径。
 *
 * force 跳过缓存：快捷键唤出时必须看当前这一刻的剪贴板，不能拿上一秒的结果。
 */
async function readClipboardFilePaths(force = false): Promise<string[]> {
  if (!force && clipboardFilePathsCache && Date.now() - clipboardFilePathsCache.readAt < clipboardFilePathsCacheMs) {
    return clipboardFilePathsCache.paths
  }
  // 本次读到的原始路径。
  let paths: string[] = []
  if (process.platform === 'win32') paths = await readWindowsClipboardFilePaths()
  else if (process.platform === 'darwin') paths = parseMacClipboardFilePaths()
  else paths = parseClipboardFileUriList(clipboard.read('text/uri-list') || clipboard.read('x-special/gnome-copied-files'))
  // 收窄成「存在且不重复的绝对路径」：剪贴板里可能混进网址文本，交给插件的必须是真路径。
  const normalized: string[] = []
  for (const item of paths) {
    const candidate = item.trim()
    if (!candidate || !isAbsolute(candidate) || !existsSync(candidate)) continue
    if (normalized.some((existing) => isSamePluginPath(existing, candidate))) continue
    normalized.push(candidate)
  }
  clipboardFilePathsCache = { paths: normalized, readAt: Date.now() }
  // 剪贴板里的文件是用户主动交出去的，顺手登记进本次会话的授权范围：插件要改它们不必再问一遍。
  grantPluginFilePaths(normalized)
  return normalized
}

/**
 * 快捷键唤出时的剪贴板文件候选。
 *
 * 与图片候选同一路数：宿主判定剪贴板里是不是文件，是就把路径推给渲染层，由渲染层列出声明了
 * file 能力（clipboardRules.matchType=file，或 features cmds 里的 { type: 'file' }）的插件。
 * 读文件要等 PowerShell，所以这段是异步的；读完窗口可能已经被收起，那时只发一个空候选把状态收掉。
 */
async function inspectShortcutClipboardFiles(): Promise<void> {
  if (!mainWindowClipboardInspectEnabled) return
  if (!clipboardHasFileDrop()) {
    mainWindow?.webContents.send('shortcut:clipboard-file-candidate', [])
    return
  }
  const paths = await readClipboardFilePaths(true)
  if (!paths.length || !isMainWindowPresented()) {
    mainWindow?.webContents.send('shortcut:clipboard-file-candidate', [])
    return
  }
  const key = paths.join('\u0000')
  // 同一批文件只送一次：反复呼出不该重复挂候选。
  if (key === lastShortcutClipboardFileKey) return
  lastShortcutClipboardFileKey = key
  mainWindow?.webContents.send('shortcut:clipboard-file-candidate', paths)
}

/**
 * 插件 scan 返回的一条元数据。
 *
 * 字段名与插件侧契约（批量重命名插件 HOST-FILE-API.md §5.1）逐一对齐：插件拿到的列表直接读
 * stem / extension / size / modifiedAt / createdAt，名字对不上它只会显示一排空列，而不会报错——
 * 这正是「宿主明明返回了文件，插件却当没有」的那类静默失败。
 */
type PluginFileEntry = {
  path: string
  /** 父目录绝对路径。 */
  directory: string
  /** 含扩展名的文件名。 */
  name: string
  /** 不带扩展名的主名；无扩展名时等于 name。 */
  stem: string
  /** 扩展名（含点）；目录与无扩展名文件为空串。 */
  extension: string
  isDirectory: boolean
  /** 字节；目录为 0。 */
  size: number
  /** 修改时间毫秒戳。 */
  modifiedAt: number
  /** 创建时间毫秒戳；取不到时退回 modifiedAt。 */
  createdAt: number
  /** 以点开头的隐藏项。 */
  hidden: boolean
  /** 这条路径当时是否真的存在（缺失的路径不会进 entries，这里保留给单条读取用）。 */
  exists: boolean
}

/** 拆出主名与扩展名；目录回空扩展名，`.gitignore` 这类只有开头一个点的算无扩展名。 */
function splitPluginFileName(name: string, isDirectory: boolean): { stem: string; extension: string } {
  if (isDirectory) return { stem: name, extension: '' }
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { stem: name, extension: '' }
  return { stem: name.slice(0, dot), extension: name.slice(dot) }
}

/** 读一条文件元数据；不存在时 exists 为 false，其余字段给零值而不是抛错。 */
function readPluginFileEntry(target: string): PluginFileEntry {
  const name = basename(target)
  const directory = dirname(target)
  // 缺失路径也要有能拆出主名与扩展名的形状。
  const missingParts = splitPluginFileName(name, false)
  try {
    const stats = statSync(target)
    const isDirectory = stats.isDirectory()
    // 主名与扩展名。
    const parts = splitPluginFileName(name, isDirectory)
    return {
      path: target,
      directory,
      name,
      stem: parts.stem,
      extension: parts.extension,
      isDirectory,
      size: isDirectory ? 0 : stats.size,
      modifiedAt: Math.round(stats.mtimeMs),
      // birthtimeMs 在部分文件系统上是 0，那就退回修改时间。
      createdAt: Math.round(stats.birthtimeMs) || Math.round(stats.mtimeMs),
      hidden: name.startsWith('.'),
      exists: true
    }
  } catch {
    return { path: target, directory, name, stem: missingParts.stem, extension: missingParts.extension, isDirectory: false, size: 0, modifiedAt: 0, createdAt: 0, hidden: name.startsWith('.'), exists: false }
  }
}

// 递归展开的上限：深度、默认条数、绝对上限。防止一次 scan 把整个盘符拉进内存。
const pluginFileScanMaxDepth = 8
const pluginFileScanDefaultLimit = 20000
const pluginFileScanMaxLimit = 50000
// glob 里的正则元字符：转成正则前要逐个转义。
const pluginGlobRegexMeta = '.*+?^\u0024{}()|[]\\'

/** 把简易 glob 转成正则：* 不跨分隔符、** 跨分隔符、? 单字符。 */
function globToRegExp(pattern: string): RegExp {
  let source = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*'
        index += 1
      } else {
        source += '[^\\\\/]*'
      }
      continue
    }
    if (char === '?') {
      source += '[^\\\\/]'
      continue
    }
    // 元字符前面补反斜杠，普通字符原样保留。
    source += pluginGlobRegexMeta.includes(char) ? '\\' + char : char
  }
  return new RegExp('^' + source + '$', process.platform === 'win32' ? 'i' : '')
}

/** scan 里读不动的路径：进 errors 而不是把整批调用抛掉。 */
type PluginFileScanError = { path: string; code: string; message?: string }
/** scan 的结果信封，与插件侧契约一致。 */
type PluginFileScanResult = { ok: boolean; entries: PluginFileEntry[]; errors: PluginFileScanError[]; truncated: boolean; code?: string }

/**
 * 扫描一批路径。
 *
 * 语义按契约：目录展开成它的下一级子项（不管有没有 recursive），recursive 再往下钻；
 * includeDirectories 决定目录要不要作为条目出现（默认 false，只回文件）；includeHidden 默认 true；
 * 读不动的路径与缺失的路径都进 errors（EACCES / ENOENT），一次扫一批不会因为个别路径没了就整批失败。
 */
function scanPluginFiles(payload: unknown): PluginFileScanResult {
  const request = (payload && typeof payload === 'object' ? payload : {}) as { paths?: unknown; options?: unknown }
  const paths = Array.isArray(request.paths) ? request.paths.map((item) => String(item || '').trim()).filter(Boolean) : []
  const rawOptions = (request.options && typeof request.options === 'object' ? request.options : {}) as { recursive?: unknown; includeDirectories?: unknown; includeHidden?: unknown; match?: unknown; limit?: unknown }
  // 是否继续往下钻子目录。
  const recursive = rawOptions.recursive === true
  // 目录自身要不要作为条目返回。
  const includeDirectories = rawOptions.includeDirectories === true
  // 隐藏项默认包含（契约默认 true）。
  const includeHidden = rawOptions.includeHidden !== false
  // 可选的简易 glob；这是宿主自己的扩展，插件契约里没有。
  const match = typeof rawOptions.match === 'string' ? rawOptions.match.trim() : ''
  const matcher = match ? globToRegExp(match) : null
  const requestedLimit = Number(rawOptions.limit)
  const limit = Math.min(pluginFileScanMaxLimit, Math.max(1, Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.floor(requestedLimit) : pluginFileScanDefaultLimit))
  // 收下来的条目。
  const entries: PluginFileEntry[] = []
  // 读不动的路径。
  const errors: PluginFileScanError[] = []
  // 是否撞到条数上限。
  let truncated = false
  /** 按隐藏项与 match 过滤后收一条；满了就只标 truncated。 */
  const push = (entry: PluginFileEntry): void => {
    if (entries.length >= limit) {
      truncated = true
      return
    }
    if (!includeHidden && entry.hidden) return
    if (matcher && !matcher.test(entry.name)) return
    entries.push(entry)
  }
  /** 递归展开一个目录；深度与条数都设了上限。 */
  const walk = (directory: string, depth: number): void => {
    if (entries.length >= limit) {
      truncated = true
      return
    }
    if (depth > pluginFileScanMaxDepth) return
    // 当前目录下的子项名。
    let children: string[] = []
    try {
      children = readdirSync(directory)
    } catch (error) {
      // 没权限或中途被删掉：这一支到此为止，记一条错误，不影响其它路径。
      errors.push({ path: directory, code: 'EACCES', message: error instanceof Error ? error.message : String(error) })
      return
    }
    for (const child of children) {
      if (entries.length >= limit) {
        truncated = true
        return
      }
      const entry = readPluginFileEntry(join(directory, child))
      if (!entry.exists) continue
      if (includeDirectories || !entry.isDirectory) push(entry)
      // 只在这里决定要不要往下钻：扫一层目录也要列出它的子项，recursive 才继续深入。
      if (entry.isDirectory && recursive) walk(entry.path, depth + 1)
    }
  }
  for (const target of paths) {
    const entry = readPluginFileEntry(target)
    if (!entry.exists) {
      // 缺失路径进 errors：一批里少了一个不该让整批扫不出来。
      errors.push({ path: target, code: 'ENOENT' })
      continue
    }
    if (!entry.isDirectory) {
      push(entry)
      continue
    }
    // 根目录自己不算结果（它是这次请求），includeDirectories 只影响展开出来的子目录。
    // 目录一律展开一层，recursive 时 walk 自己继续往下。
    walk(entry.path, 1)
  }
  return { ok: true, entries, errors, truncated }
}

/** 重命名单项的结果状态。 */
type PluginFileRenameStatus = 'planned' | 'applied' | 'skipped' | 'failed'
/** 重命名单项结果；reason 说明为什么没落地，error 是系统给出的原文。 */
type PluginFileRenameItem = { from: string; to: string; status: PluginFileRenameStatus; reason?: string; error?: string }
/** 契约定义的逐项结果。 */
type PluginFileRenameResultItem = { from: string; to: string; ok: boolean; code?: string; message?: string }
/**
 * 批量重命名结果。
 *
 * items / reason 是宿主自己的诊断口径（status + reason），契约里的 results / ok / code 由它派生；
 * applied 是真正落地的映射，插件把它反过来再调一次就是回滚。
 */
type PluginFileRenameResult = { ok: boolean; dryRun: boolean; results: PluginFileRenameResultItem[]; succeeded: number; failed: number; items: PluginFileRenameItem[]; applied: { from: string; to: string }[]; code?: string }

// 一次 rename 允许的最大条目数。
const pluginFileRenameMaxItems = 5000

/**
 * 批量重命名。
 *
 * 冲突策略：onConflict='error'（默认）遇到已存在的目标判失败，'skip' 跳过，'overwrite' 覆盖；
 * allowOverwrite 是 'overwrite' 的别名，保留给更直白的写法。单项失败不影响其它项，结果里逐条说明。
 */
function renamePluginFiles(payload: unknown): PluginFileRenameResult {
  const request = (payload && typeof payload === 'object' ? payload : {}) as { items?: unknown; dryRun?: unknown; allowOverwrite?: unknown; onConflict?: unknown; continueOnError?: unknown }
  const rawItems = Array.isArray(request.items) ? request.items : []
  if (rawItems.length > pluginFileRenameMaxItems) throw new Error('一次最多重命名 ' + pluginFileRenameMaxItems + ' 项')
  // 只预检不落地。
  const dryRun = request.dryRun === true
  // 目标已存在时的处理策略。
  const onConflict = request.allowOverwrite === true ? 'overwrite' : (request.onConflict === 'skip' || request.onConflict === 'overwrite' ? request.onConflict : 'error')
  // 单项失败后是否继续后面的项（契约默认 true）。
  const continueOnError = request.continueOnError !== false
  // continueOnError: false 且已经出过错时置位，后面的项直接不再处理。
  let stopped = false
  const items: PluginFileRenameItem[] = []
  const applied: { from: string; to: string }[] = []
  for (const raw of rawItems) {
    // 上一项失败且不允许继续：剩下的项连结果都不再产生。
    if (stopped) break
    const item = (raw && typeof raw === 'object' ? raw : {}) as { from?: unknown; to?: unknown }
    const from = String(item.from || '').trim()
    const to = String(item.to || '').trim()
    /** 记一条失败：默认只影响它自己；请求里 continueOnError: false 时后面的项不再处理。 */
    const fail = (reason: string, error?: string): void => {
      items.push(error ? { from, to, status: 'failed', reason, error } : { from, to, status: 'failed', reason })
      if (!continueOnError) stopped = true
    }
    if (!from || !to || !isAbsolute(from) || !isAbsolute(to) || from.includes('\u0000') || to.includes('\u0000')) {
      fail('invalid')
      continue
    }
    if (isSamePluginPath(from, to)) {
      items.push({ from, to, status: 'skipped', reason: 'same-path' })
      continue
    }
    if (!existsSync(from)) {
      fail('missing')
      continue
    }
    if (!isPluginPathGranted(from)) {
      fail('not-granted')
      continue
    }
    // 目标所在目录：同目录改名只要源被授权就够，换目录则必须落在同样被授权的目录里。
    const targetDirectory = dirname(to)
    if (!isSamePluginPath(dirname(from), targetDirectory) && !isPluginPathGranted(targetDirectory)) {
      fail('cross-directory')
      continue
    }
    // 目录不能被搬进它自己里面。
    const normalizedFrom = normalizePluginPath(from)
    if (normalizePluginPath(to).startsWith(normalizedFrom + (process.platform === 'win32' ? '\\' : '/'))) {
      fail('invalid')
      continue
    }
    if (existsSync(to)) {
      if (onConflict === 'skip') {
        items.push({ from, to, status: 'skipped', reason: 'target-exists' })
        continue
      }
      if (onConflict !== 'overwrite') {
        fail('target-exists')
        continue
      }
      // 覆盖一个目录风险太大，直接拒绝，让插件自己决定先删什么。
      try {
        if (statSync(to).isDirectory()) {
          fail('target-directory')
          continue
        }
      } catch {
        // 目标在判定与统计之间消失：按不存在继续处理。
      }
    }
    if (dryRun) {
      items.push({ from, to, status: 'planned' })
      continue
    }
    try {
      // Windows 上目标已存在时 rename 直接失败，覆盖策略下先删掉目标。
      if (existsSync(to)) rmSync(to, { force: true })
      renameSync(from, to)
      items.push({ from, to, status: 'applied' })
      applied.push({ from, to })
    } catch (error) {
      fail('failed', error instanceof Error ? error.message : String(error))
    }
  }
  // 逐项结果：把内部 reason 翻成契约里的错误码。
  const results: PluginFileRenameResultItem[] = items.map((item) => {
    // 真落盘与预检通过都算 ok；same-path 是个无害的空操作，也算 ok。
    if (item.status === 'applied' || item.status === 'planned' || item.reason === 'same-path') return { from: item.from, to: item.to, ok: true }
    return { from: item.from, to: item.to, ok: false, code: pluginFileRenameErrorCode(item.reason), message: item.error }
  })
  // 成功项数。
  const succeeded = results.filter((item) => item.ok).length
  // 第一条失败项：它的错误码就是整批的 code。
  const firstFailure = results.find((item) => !item.ok)
  return { ok: !firstFailure, dryRun, results, succeeded, failed: results.length - succeeded, items, applied, code: firstFailure?.code }
}

/** 内部 reason → 插件契约里的错误码（HOST-FILE-API.md §6）。 */
function pluginFileRenameErrorCode(reason?: string): string {
  switch (reason) {
    case 'not-granted':
    case 'permission-denied':
    case 'cross-directory':
      return 'ENOT_ALLOWED'
    case 'missing':
      return 'ENOENT'
    case 'target-exists':
    case 'target-directory':
      return 'EEXIST'
    case 'invalid':
    case 'same-path':
      return 'EINVAL'
    default:
      return 'INTERNAL'
  }
}

/**
 * 文本候选立即读取，图片候选等待窗口稳定后再处理。
 */
function scheduleShortcutClipboardInspection(): void {
  // 只在主窗体停在主页面（搜索页）时读：用户在插件页、个人中心或商店里，唤出是回来看手上那摊事的，
  // 拿剪贴板内容盖上去等于把他正在编辑的东西顶掉。状态由渲染层随视图切换推过来。
  if (!mainWindowClipboardInspectEnabled) return
  emitShortcutClipboardCandidate()
  clearShortcutClipboardImageInspection()
  // 文件候选要起 PowerShell，异步读，读完自己推结果。
  void inspectShortcutClipboardFiles()
  // 有图就先亮加载态：从唤出到真正把图填进搜索框之间还有读图、编码与传输，全程没有提示
  // 会让人以为快捷键没生效。
  if (clipboardHasImageFormat()) emitShortcutClipboardImageState('pending')
  shortcutClipboardImageTimer = setTimeout(() => {
    shortcutClipboardImageTimer = null
    if (!isMainWindowPresented()) {
      emitShortcutClipboardImageState('empty')
      return
    }
    // 没送出候选（剪贴板里没图、图太大、或与上一张是同一张）也要把加载态收掉，
    // 否则搜索框里会一直转圈。
    if (!emitShortcutClipboardImageCandidate()) emitShortcutClipboardImageState('empty')
  }, shortcutClipboardImageDelayMs)
}

/**
 * 将快捷键唤出时的剪贴板图片发送给渲染层识别（悬浮图片等插件）。
 * 相同图片先通过低分辨率指纹拦截，避免重复编码整张 PNG。
 *
 * 返回是否真的送出了候选：调用方据此决定要不要补一条 empty 把加载态收掉。
 */
function emitShortcutClipboardImageCandidate(): boolean {
  const image = clipboard.readImage()
  // 快捷键唤出时读取的剪贴板图片。
  if (image.isEmpty()) return false
  const imageSize = image.getSize()
  // 原始图片尺寸，参与指纹以区分相同缩略图的不同比例图片。
  const fingerprintBuffer = image.resize({ width: 16, height: 16, quality: 'good' }).toBitmap()
  // 用于快速比对的低分辨率像素数据。
  const imageHash = createHash('sha1').update(`${imageSize.width}x${imageSize.height}:`).update(fingerprintBuffer).digest('hex')
  // 图片内容指纹。
  if (imageHash === lastShortcutClipboardImageHash) return false
  lastShortcutClipboardImageHash = imageHash
  const pngBuffer = image.toPNG()
  // 首次出现的新图片才执行完整 PNG 编码。
  if (!pngBuffer.length || pngBuffer.length > 16 * 1024 * 1024) return false
  mainWindow?.webContents.send('shortcut:clipboard-image-candidate', 'data:image/png;base64,' + pngBuffer.toString('base64'))
  return true
}

/**
 * 显示或隐藏主窗口，并可在显示后检查剪贴板候选内容。
 */
function toggleWindow(inspectClipboard = false): void {
  if (!mainWindow) return
  const shouldHide = isMainWindowPresented() || pendingShowOptions !== null
  // 当前快捷键动作是否应隐藏窗口。
  if (shouldHide) {
    hideMainWindow()
    return
  }
  showMainWindow({ followCursorDisplay: true, inspectClipboard })
}

/**
 * 托盘图标单击：与快捷键、托盘菜单的「显示 / 隐藏」同一套开关语义。
 *
 * 中间垫一层而不是直接挂 toggleWindow，是因为主窗体失焦即隐藏，而点托盘的第一件事就是让它失焦：
 * 点击到达之前 blur 已经把窗口收掉了，此时 toggleWindow 只会看到「当前是隐藏的」于是又弹回来，
 * 结果是闪一下、并且永远没法用托盘收起窗口。所以刚被收掉的那一下按「收起」处理。
 *
 * 宽限只判在这儿，不能塞进 toggleWindow：失焦隐藏之后一次快捷键就得能呼出来，那条是另一条约束
 * （runWindowRecallAfterBlurSmoke 盯着）。窗口从没显示过时 mainWindowHiddenAt 是 0，
 * 相减必然远大于宽限，不必特判；显示成功时它会被重置回 0（applyMainWindowShow）。
 *
 * 只对 Windows 真正有效：macOS 设了上下文菜单后左键直接弹菜单、不发 click，Linux 则看桌面环境。
 * 那两处退化成原来的行为，不额外做适配。
 */
function handleTrayClick(): void {
  if (!isMainWindowPresented() && Date.now() - mainWindowHiddenAt < trayClickBlurGraceMs) return
  toggleWindow()
}

/**
 * 吞掉 Windows 原生窗口系统菜单快捷键，录制期间将其回传给设置页。
 */
function handleWindowSystemMenuShortcut(): void {
  if (!shortcutSuspendedForRecording) return
  mainWindow?.webContents.send('shortcut:recording-captured', windowSystemMenuShortcut)
}

/**
 * 根据 ToolZen 窗口焦点同步 Alt+Space 占用状态，失焦后立即归还给系统。
 */
function syncWindowSystemMenuShortcut(): void {
  if (process.platform !== 'win32') return
  const focusedWindow = BrowserWindow.getFocusedWindow()
  // 当前获得焦点的 ToolZen 窗口。
  if (focusedWindow) {
    if (activeRegisteredShortcut === windowSystemMenuShortcut || windowSystemMenuShortcutRegistered) return
    windowSystemMenuShortcutRegistered = globalShortcut.register(windowSystemMenuShortcut, handleWindowSystemMenuShortcut)
    return
  }
  if (!windowSystemMenuShortcutRegistered) return
  globalShortcut.unregister(windowSystemMenuShortcut)
  windowSystemMenuShortcutRegistered = false
}

/**
 * 阻止 Windows 无边框窗口通过 Alt+Space 或拖动区域右键显示原生系统菜单。
 */
function disableWindowSystemMenu(window: BrowserWindow): void {
  if (process.platform !== 'win32') return
  window.on('system-context-menu', (event) => event.preventDefault())
  window.on('focus', syncWindowSystemMenuShortcut)
  window.on('blur', syncWindowSystemMenuShortcut)
  window.webContents.on('before-input-event', (event, input) => {
    if (input.alt && (input.code === 'Space' || input.key === ' ')) event.preventDefault()
  })
  syncWindowSystemMenuShortcut()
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
 * 生产环境禁用窗口刷新快捷键；开发环境保留 Ctrl+R / F5 调试能力。
 */
function disableWindowReloadShortcuts(window: BrowserWindow): void {
  if (!app.isPackaged) return
  window.webContents.on('before-input-event', (event, input) => {
    if (isPageReloadShortcut(input)) event.preventDefault()
  })
}

/**
 * 创建主窗口。
 */
function createWindow(): void {
  const windowType = process.platform === 'darwin' ? 'panel' : resolveTaskbarHiddenWindowType(process.platform)
  // macOS 面板可接收键盘焦点且不激活 ToolZen，避免前台调度在唤出时收起正在使用的应用。
  // backgroundThrottling 必须关闭：主窗口原生隐藏时，重置计时仍需准时执行。
  mainWindow = new BrowserWindow({ width: mainWindowWidth, height: mainWindowInitialHeight, minWidth: mainWindowMinimumWidth, minHeight: mainWindowMinimumHeight, resizable: false, maximizable: false, show: false, skipTaskbar: mainWindowSkipsTaskbar, type: windowType, frame: false, transparent: true, roundedCorners: false, title: 'ToolZen', icon: applicationIconPath, backgroundColor: '#00000000', webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  // Linux 的窗口类型由 resolveTaskbarHiddenWindowType 决定：X11 下 skipTaskbar 是空操作，
  // 主窗体又必须可聚焦，只能靠 _NET_WM_WINDOW_TYPE_UTILITY 让 mutter 把它排除出任务栏
  // （为什么不是 toolbar：那个类型会被 mutter 收走 _NET_WM_ACTION_MOVE，标题栏就拖不动了）。
  // Windows 上主窗体有 skipTaskbar 就够，不传 type 以保持 Alt+Tab 行为不变。
  const initialBounds = mainWindow.getBounds()
  // 构造函数给的宽高在非整数缩放下不作数：缩放 175% 时 860 会被算成 862（包住取整，见
  // mainWindowAppliedSize 那段），窗口横着宽出 2px。而 readMainWindowSize 首次开账取的正是
  // getBounds()，脏值一旦进账就被后面的记账机制忠实地守一辈子——那套机制防的是「越写越大」，
  // 不防「起点就是歪的」。所以这里先显式摆一次尺寸把账开正，之后 hide/show 也不会再被顶回去。
  applyMainWindowBounds({ x: initialBounds.x, y: initialBounds.y, width: mainWindowWidth, height: mainWindowInitialHeight })
  const data = readData()
  // 当前窗口设置数据。
  mainWindowTargetOpacity = data.settings.opacity / 100
  mainWindowPresented = false
  mainWindow.setOpacity(mainWindowTargetOpacity)
  syncMainWindowBackgroundColor()
  mainWindow.on('blur', handleMainWindowBlur)
  mainWindow.on('will-move', stopWindowHeightAnimation)
  // 窗口销毁即收摊。挂在这里而不是 will-quit：走到 will-quit 时窗口早就销毁了，中间那段
  // 正是定时器烧到废对象的窗口期；而窗口也不是只有退出才会销毁。
  mainWindow.on('closed', handleMainWindowClosed)
  disableWindowReloadShortcuts(mainWindow)
  if (process.env.ELECTRON_RENDERER_URL) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}

/**
 * 在显式指定路径时导出当前工作台画面，用于官网产品预览素材。
 *
 * Electron 的透明窗口无法被系统级录屏正确合成，因此从渲染层 capturePage
 * 可以保留真实的主题、字体和图标；未设置环境变量时不会执行任何捕获。
 */
async function captureMainWindowForSite(): Promise<void> {
  const capturePath = process.env.TOOLZEN_SITE_CAPTURE_PATH
  // 官网截图输出路径；未设置时保持正常启动行为。
  if (!capturePath || !mainWindow || mainWindow.isDestroyed()) return
  await mainWindow.webContents.executeJavaScript('document.fonts?.ready')
  const image = await mainWindow.webContents.capturePage()
  // 从渲染层导出的 PNG 二进制数据。
  writeFileSync(capturePath, image.toPNG())
}

/**
 * 将插件请求的初始尺寸限制在可用窗口范围内。
 */
function normalizePluginWindowDimension(value: unknown, minimum: number, maximum: number, fallback: number): number {
  const numericValue = Number(value)
  // 插件请求的原始尺寸数值。
  if (!Number.isFinite(numericValue)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.round(numericValue)))
}

/**
 * 规范化独立窗口标题，移除换行并限制长度。
 */
function normalizePluginWindowTitle(value: unknown, fallback: string): string {
  const title = String(value || fallback).replace(/[\r\n\t]+/g, ' ').trim()
  // 去除控制空白后的窗口标题。
  return (title || fallback).slice(0, 96)
}

/**
 * 收窄渲染层带来的流交接描述。
 *
 * 只放行「挂哪条流」这件事本身：id 必须真的存在于主进程的流表里，否则一律丢掉——
 * 插件不能借这条路去挂别人的流，也免得把一份永远挂不上的描述塞进窗口上下文。
 * 队列只做浅层形状收窄（元素是对象就留下），内容由插件自己认。
 */
function sanitizePluginStreamHandoff(value: unknown): PluginStreamHandoff | null {
  if (!value || typeof value !== 'object') return null
  const input = value as { kind?: unknown; id?: unknown; sessionId?: unknown; queue?: unknown }
  const kind = input.kind === 'ai' || input.kind === 'fetch' ? input.kind : null
  // 收窄后的流的种类。
  const id = String(input.id || '').trim()
  // 要挂回的流 id。
  if (!kind || !id || id.length > 128 || !pluginStreams.has(id)) return null
  const sessionId = String(input.sessionId || '').trim().slice(0, 128)
  // 生成所在的会话编码。
  const handoff: PluginStreamHandoff = { kind, id }
  if (sessionId) handoff.sessionId = sessionId
  if (Array.isArray(input.queue)) handoff.queue = input.queue.filter((item) => item && typeof item === 'object').slice(0, 64)
  return handoff
}

/**
 * 从已安装插件记录构建独立窗口可信上下文。
 */
function resolvePluginWindowRequest(senderId: number, payload: PluginWindowOpenPayload | null | undefined): ResolvedPluginWindowRequest {
  const senderContext = pluginWindowContexts.get(senderId)
  // 发起请求的独立插件窗口上下文；存在时只允许再次分离自身。
  const requestedPluginCode = String(payload?.pluginCode || '').trim()
  // 主窗体插件宿主传入的插件编码。
  const pluginCode = senderContext?.pluginCode || requestedPluginCode
  // 最终允许打开的插件编码。
  if (!pluginCode || pluginCode.length > 128) throw new Error('无效的插件编码')
  const data = readData()
  // 当前应用数据与插件安装状态。
  const plugin = data.plugins.find((item) => item.code === pluginCode)
  // 已安装插件记录。
  if (!plugin) throw new Error('插件不存在或已卸载')
  if (!plugin.enabled) throw new Error('插件已停用，无法打开独立窗口')
  const isBuiltinSupported = plugin.pluginType === 'builtin' && detachableBuiltinPluginCodes.has(plugin.code)
  // 当前插件是否具有客户端内置独立视图。
  // local 一并放行：调试插件由本机静态服务托管，入口同样是 http，加载链路与远程插件一致。
  // 判据仍是入口协议本身，旧版直接存磁盘路径的 local 记录照样进不来。
  const isRemoteSupported = (plugin.pluginType === 'remote' || plugin.pluginType === 'local')
    && Boolean(plugin.entry && (/^https?:\/\//i.test(plugin.entry) || hasInstalledPluginAssets(plugin.code, plugin.entry)))
  // 当前插件是否为可加载的第三方远程插件或本地调试插件。
  if (!isBuiltinSupported && !isRemoteSupported) throw new Error('该插件暂不支持独立窗口')
  const defaultFeatureCode = pluginCode === 'encoding_assistant' ? 'base64_decode' : 'main'
  // 未指定功能时使用的默认功能编码。
  const featureCode = String(payload?.featureCode || defaultFeatureCode).trim().slice(0, 128) || defaultFeatureCode
  // 用于插件进入动作的功能编码。
  if (pluginCode === 'encoding_assistant' && !encodingAssistantFeatureCodes.has(featureCode)) throw new Error('无效的编码助手功能')
  const initialText = String(payload?.initialText ?? '').slice(0, pluginWindowMaximumInitialTextLength)
  // 独立窗口首次打开时携带的文本。
  const initialOutput = String(payload?.initialOutput ?? '').slice(0, pluginWindowMaximumInitialTextLength)
  // 内置编码助手分离时携带的现有输出。
  const title = normalizePluginWindowTitle(payload?.title, plugin.name)
  // 独立窗口原生标题栏文本。
  const context: PluginWindowContext = {
    pluginCode,
    pluginName: plugin.name,
    icon: plugin.icon,
    pluginType: plugin.pluginType || 'local',
    entry: plugin.entry,
    version: plugin.version,
    config: { ...(plugin.config || {}) },
    permissions: [...(plugin.permissions || [])],
    featureCode,
    initialText,
    initialOutput,
    title,
    theme: data.settings.theme
  }
  // 由主进程从安装记录生成、供目标窗口读取的上下文。
  // 分离时正在跑的那条流：新窗口起来后会拿它挂回同一条流，回答不会停在分离那一刻。
  context.handoff = sanitizePluginStreamHandoff(payload?.handoff)
  const width = normalizePluginWindowDimension(payload?.width, pluginWindowMinimumWidth, pluginWindowMaximumWidth, 920)
  // 规范化后的初始宽度。
  const height = normalizePluginWindowDimension(payload?.height, pluginWindowMinimumHeight, pluginWindowMaximumHeight, 720)
  // 规范化后的初始高度。
  return { context, width, height }
}

/**
 * 返回独立插件窗口的透明原生底色，由渲染层统一裁切窗口圆角。
 */
function getPluginWindowBackgroundColor(): string {
  return '#00000000'
}

/**
 * 将新的应用主题设置同步到所有已打开的独立插件窗口。
 */
function syncPluginWindowThemeSetting(theme: Settings['theme']): void {
  for (const [contentsId, context] of pluginWindowContexts) {
    // 当前独立插件窗口标识与上下文。
    context.theme = theme
    const pluginWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === contentsId)
    // 与上下文对应的独立插件窗口。
    if (!pluginWindow || pluginWindow.isDestroyed()) continue
    pluginWindow.setBackgroundColor(getPluginWindowBackgroundColor())
    pluginWindow.webContents.send('theme:setting-changed', theme)
  }
}

/**
 * 把新的标题栏风格同步给所有自绘标题栏的独立窗口（插件窗口 + 开发者专区窗口 + 个人中心窗口）。
 *
 * 初值走的是加载 URL 上的 titlebar 参数（见 loadPluginWindow / loadDeveloperWindow / loadAccountWindow），
 * 这里只管开着的窗口在设置保存后立刻换装，不用重开。
 */
function syncTitleBarStyleSetting(titleBarStyle: Settings['titleBarStyle']): void {
  const targets = BrowserWindow.getAllWindows().filter((candidate) => pluginWindowContexts.has(candidate.webContents.id))
  // 所有独立插件窗口。
  if (developerWindow && !developerWindow.isDestroyed()) targets.push(developerWindow)
  if (accountWindow && !accountWindow.isDestroyed()) targets.push(accountWindow)
  for (const target of targets) {
    // 当前要换装的独立窗口。
    if (target.isDestroyed()) continue
    target.webContents.send('titlebar:style-changed', titleBarStyle)
  }
}

/**
 * 加载独立插件窗口专用的渲染入口。
 */
async function loadPluginWindow(pluginWindow: BrowserWindow): Promise<void> {
  const titleBarStyle = readData().settings.titleBarStyle
  // 当前的标题栏风格。跟着加载 URL 一起交给渲染层，第一帧就能画对，
  // 免得先按默认风格画一帧交通灯再跳到 win 风格。
  if (process.env.ELECTRON_RENDERER_URL) {
    const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL)
    // 开发环境渲染服务地址。
    rendererUrl.searchParams.set('window', 'plugin')
    rendererUrl.searchParams.set('titlebar', titleBarStyle)
    await pluginWindow.loadURL(rendererUrl.toString())
    return
  }
  await pluginWindow.loadFile(join(__dirname, '../renderer/index.html'), { query: { window: 'plugin', titlebar: titleBarStyle } })
}

/**
 * 根据发起窗口所在显示器计算独立窗口初始位置。
 */
function resolveIndependentWindowInitialBounds(senderId: number | null, width: number, height: number): Rectangle {
  const senderWindow = senderId == null ? null : BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === senderId)
  // 发起分离请求的主窗口或插件窗口。
  const sourceWindow = senderWindow && !senderWindow.isDestroyed() ? senderWindow : mainWindow
  // 用于确定目标显示器的有效来源窗口。
  const sourceBounds = sourceWindow && !sourceWindow.isDestroyed() ? sourceWindow.getBounds() : null
  // 来源窗口当前所在的屏幕矩形。
  const targetDisplay = sourceBounds
    ? screen.getDisplayMatching(sourceBounds)
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  // 独立窗口应出现的目标显示器。
  const workArea = targetDisplay.workArea
  // 目标显示器排除任务栏后的可用区域。
  const resolvedWidth = Math.min(width, workArea.width)
  // 限制在目标显示器工作区内的窗口宽度。
  const resolvedHeight = Math.min(height, workArea.height)
  // 限制在目标显示器工作区内的窗口高度。
  const x = Math.round(workArea.x + (workArea.width - resolvedWidth) / 2)
  // 独立窗口在目标显示器中的水平居中坐标。
  const y = Math.round(workArea.y + (workArea.height - resolvedHeight) / 2)
  // 独立窗口在目标显示器中的垂直居中坐标。
  return { x, y, width: resolvedWidth, height: resolvedHeight }
}

/**
 * 为每次分离请求创建新的独立插件窗口；窗口不设置 parent，也不绑定主窗体失焦处理。
 */
async function openPluginWindow(senderId: number, payload: PluginWindowOpenPayload | null | undefined): Promise<boolean> {
  const request = resolvePluginWindowRequest(senderId, payload)
  // 校验并规范化后的独立窗口请求。
  // 这个插件已经开着独立窗口了就把它调到前面，不再叠一个：同一插件只该有一个窗口。
  if (focusPluginWindow(request.context.pluginCode, request.context.initialText, request.context.handoff || null)) return true
  const initialBounds = resolveIndependentWindowInitialBounds(senderId, request.width, request.height)
  // 跟随发起窗口所在显示器的独立窗口初始位置与尺寸。
  const pluginWindow = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: pluginWindowMinimumWidth,
    minHeight: pluginWindowMinimumHeight,
    resizable: true,
    // 系统那一侧不放大：这类窗口一旦被系统放大（标题栏双击、Win+Up、任务栏菜单），
    // unmaximize / restore / setBounds 实测一个都推不动它，只能永远卡在放大态。
    // 放大交给下面的手工铺满（见 maximizeIndependentWindow）。
    maximizable: false,
    minimizable: true,
    show: false,
    skipTaskbar: false,
    frame: false,
    transparent: true,
    roundedCorners: false,
    title: request.context.title,
    icon: applicationIconPath,
    backgroundColor: getPluginWindowBackgroundColor(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // 与主窗体没有父子关系的独立插件窗口。
  const contentsId = pluginWindow.webContents.id
  // 独立窗口渲染进程标识，用于关闭后的上下文清理。
  pluginWindows.set(contentsId, pluginWindow)
  pluginWindowContexts.set(contentsId, request.context)
  trackIndependentWindowState(pluginWindow, () => emitPluginWindowState(pluginWindow))
  // 初始化独立插件窗口状态，并跟上系统那一侧的原生放大 / 还原。
  disableWindowReloadShortcuts(pluginWindow)
  pluginWindow.webContents.on('page-title-updated', (event) => {
    event.preventDefault()
    pluginWindow.setTitle(request.context.title)
  })
  // 显示闸门：首帧就绪 + 图标定稿两件事都齐了才显示。
  //
  // 为什么要等图标：窗口的任务栏按钮是它第一次显示时由 Explorer 建出来的，图标得在那之前
  // 落到窗口上（Windows 只认 WM_SETICON 那一刻的 HICON），先显示再换有概率换不回来。
  // 渲染层挂载后马上就会上报（图标就在它的打包产物里），正常情况下这个等待只有几毫秒；
  // 等不到就按 pluginWindowIconWaitMs 超时放行，插件没 logo、渲染层出错都不会把窗口扣住。
  let readyToShow = false
  // 首帧已经可以显示。
  let iconSettled = false
  // 图标已经定稿（上报过了，或等到超时）。
  const revealPluginWindow = (): void => {
    if (!readyToShow || !iconSettled || pluginWindow.isDestroyed() || pluginWindow.isVisible()) return
    pluginWindow.show()
  }
  const settlePluginWindowIcon = (): void => {
    if (iconSettled) return
    iconSettled = true
    revealPluginWindow()
  }
  pluginWindowIconSettledCallbacks.set(contentsId, settlePluginWindowIcon)
  const iconWaitTimer = setTimeout(settlePluginWindowIcon, pluginWindowIconWaitMs)
  // 图标等待时限，避免渲染层异常时窗口一直不出现。
  pluginWindow.once('ready-to-show', () => {
    readyToShow = true
    revealPluginWindow()
  })
  pluginWindow.on('closed', () => {
    clearTimeout(iconWaitTimer)
    pluginWindowIconSettledCallbacks.delete(contentsId)
    pluginWindows.delete(contentsId)
    pluginWindowContexts.delete(contentsId)
    forgetPluginScheduleReady(contentsId)
  })
  try {
    await loadPluginWindow(pluginWindow)
    // 加载完还没显示（有些形态等不到 ready-to-show）：把首帧这一半条件补上。
    readyToShow = true
    revealPluginWindow()
    return true
  } catch (error) {
    if (!pluginWindow.isDestroyed()) pluginWindow.destroy()
    throw error
  }
}

/**
 * 把独立窗口自己上报的插件 logo 应用到窗口（任务栏）图标上。
 *
 * 身份只认发送者自己那个窗口：图标是这个窗口的门面，别的窗口没有理由替它改。
 * 来源由渲染层解析（内置插件的图是渲染层打包产物，主进程手里没有），主进程只负责取字节：
 * data URL 直接解、file:// 与 http(s) 各取各的。取不到就返回 false，窗口继续用 ToolZen 图标。
 */
async function applyPluginWindowIcon(senderId: number, source: unknown): Promise<boolean> {
  const pluginWindow = pluginWindows.get(senderId)
  // 上报图标的独立插件窗口。
  if (!pluginWindow || pluginWindow.isDestroyed()) return false
  const value = typeof source === 'string' ? source.trim() : ''
  // 规范化后的图标来源。
  if (!value || value.length > pluginWindowIconMaximumSourceLength) return false
  if (/^data:image\/(?:png|jpe?g|webp|bmp|gif);base64,/i.test(value)) {
    if (value.length > pluginWindowIconMaximumDataUrlLength) return false
    return setPluginWindowIconImage(pluginWindow, nativeImage.createFromDataURL(value))
  }
  if (/^file:\/\//i.test(value)) {
    try {
      const filePath = fileURLToPath(value)
      // 图标文件路径。
      if (!existsSync(filePath)) return false
      return setPluginWindowIconImage(pluginWindow, nativeImage.createFromPath(filePath))
    } catch {
      return false
    }
  }
  if (/^toolzen-plugin:\/\//i.test(value)) {
    const filePath = resolveInstalledPluginFile(value)
    // 本地插件图标的受限磁盘路径。
    return filePath ? setPluginWindowIconImage(pluginWindow, nativeImage.createFromPath(filePath)) : false
  }
  if (/^https?:\/\//i.test(value)) {
    // 远程图标（商店插件的 logo 就是这一种）：主进程取没有 CORS 这回事，渲染层 canvas 取会被拦。
    const image = await fetchPluginWindowIcon(value)
    // 下载并解码出来的图标。
    if (!image) return false
    return setPluginWindowIconImage(pluginWindow, image)
  }
  return false
}

/**
 * 窗口还在、图标也解得出来时才落到窗口上。
 */
function setPluginWindowIconImage(pluginWindow: BrowserWindow, image: NativeImage): boolean {
  if (pluginWindow.isDestroyed() || image.isEmpty()) return false
  pluginWindow.setIcon(image)
  return true
}

/**
 * 取回远程图标：只收图片、只收有限字节，超时或非 200 都当没取到。
 */
async function fetchPluginWindowIcon(url: string): Promise<NativeImage | null> {
  return await new Promise<NativeImage | null>((resolve) => {
    let settled = false
    // 结果只结算一次（超时、错误、成功三条路都可能抢）。
    const finish = (image: NativeImage | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(image)
    }
    const timer = setTimeout(() => {
      try {
        request.abort()
      } catch {
        /* 请求已经结束 */
      }
      finish(null)
    }, pluginWindowIconFetchTimeoutMs)
    const request = net.request({ method: 'GET', url, redirect: 'follow', credentials: 'omit', useSessionCookies: false })
    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        response.on('data', () => undefined)
        response.on('end', () => finish(null))
        return
      }
      const chunks: Buffer[] = []
      // 已经收下的字节。
      let received = 0
      response.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > pluginWindowIconMaximumBytes) {
          try {
            request.abort()
          } catch {
            /* 请求已经结束 */
          }
          finish(null)
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        if (received > pluginWindowIconMaximumBytes) return finish(null)
        const image = nativeImage.createFromBuffer(Buffer.concat(chunks))
        finish(image.isEmpty() ? null : image)
      })
      response.on('error', () => finish(null))
    })
    request.on('error', () => finish(null))
    request.end()
  })
}

/**
 * 查找与 IPC 发送者绑定的独立插件窗口，拒绝主窗体或其他窗口越权操作。
 */
function findPluginWindow(senderId: number): BrowserWindow | null {
  if (!pluginWindowContexts.has(senderId)) return null
  const pluginWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === senderId)
  // 与 IPC 发送者及可信插件上下文同时匹配的独立窗口。
  return pluginWindow && !pluginWindow.isDestroyed() ? pluginWindow : null
}

/**
 * 按插件编码找出它当前开着的独立窗口。
 *
 * 一个插件同时只留一个独立窗口：重复点「进入」不该叠出第二个，两边各改各的反而乱。
 * 同 code 可能命中多个（比如调试插件重载后留下的旧窗），取第一个活着的。
 */
function findPluginWindowByCode(pluginCode: string): BrowserWindow | null {
  const code = String(pluginCode || '')
  if (!code) return null
  for (const [contentsId, context] of pluginWindowContexts) {
    if (context.pluginCode !== code) continue
    const pluginWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === contentsId)
    if (pluginWindow && !pluginWindow.isDestroyed()) return pluginWindow
  }
  return null
}

/**
 * 把某个插件已开着的独立窗口调到前面，并把这次要带的文本推给它。
 *
 * 返回是否命中。没命中说明这个插件眼下没有独立窗口，调用方该走「在主窗体里打开」那条路。
 * 文本为空就不推：免得把窗口里正在写的内容无谓地覆盖掉。
 *
 * 带交接描述时额外推一条事件：那个窗口已经在跑了，它的插件要自己决定接不接（正在生成就接不了）。
 * 这里**不**替它挂流——挂了却没人消费，两边就都收不到增量了。
 */
function focusPluginWindow(pluginCode: string, initialText = '', handoff: PluginStreamHandoff | null = null): boolean {
  const pluginWindow = findPluginWindowByCode(pluginCode)
  if (!pluginWindow) return false
  if (pluginWindow.isMinimized()) pluginWindow.restore()
  pluginWindow.show()
  pluginWindow.focus()
  const text = String(initialText || '')
  if (text) pluginWindow.webContents.send('plugin-window:enter-text', text)
  if (handoff) pluginWindow.webContents.send('plugin-window:handoff', handoff)
  return true
}

/**
 * 向独立插件窗口同步当前最大化状态。
 */
function emitPluginWindowState(pluginWindow: BrowserWindow): void {
  if (pluginWindow.isDestroyed()) return
  pluginWindow.webContents.send('plugin-window:maximized-changed', getIndependentWindowState(pluginWindow).maximized)
}

/**
 * 获取独立窗口最大化状态。
 * 优先读取事件维护的状态，兼容无边框窗口原生 isMaximized() 更新滞后的情况。
 */
/**
 * 获取发起请求的独立插件窗口状态。
 */
function getPluginWindowState(senderId: number): PluginWindowState | null {
  const pluginWindow = findPluginWindow(senderId)
  // 与 IPC 发送者绑定的独立插件窗口。
  return pluginWindow ? { maximized: getIndependentWindowState(pluginWindow).maximized } : null
}

/**
 * 最小化发起请求的独立插件窗口。
 */
function minimizePluginWindow(senderId: number): boolean {
  const pluginWindow = findPluginWindow(senderId)
  // 与 IPC 发送者绑定的独立插件窗口。
  if (!pluginWindow) return false
  pluginWindow.minimize()
  return true
}

/**
 * 在最大化与还原之间切换发起请求的独立插件窗口。
 */
function togglePluginWindowMaximize(senderId: number): PluginWindowState | null {
  const pluginWindow = findPluginWindow(senderId)
  // 与 IPC 发送者绑定的独立插件窗口。
  if (!pluginWindow) return null
  const shouldMaximize = shouldMaximizeIndependentWindow(pluginWindow)
  // 根据主进程维护的状态决定手动铺满或还原。
  if (shouldMaximize) maximizeIndependentWindow(pluginWindow)
  else restoreIndependentWindow(pluginWindow)
  return { maximized: shouldMaximize }
}

/**
 * 关闭发起请求的独立插件窗口，主窗体调用时保持不变。
 */
function closePluginWindow(senderId: number): boolean {
  const pluginWindow = findPluginWindow(senderId)
  // 与 IPC 发送者绑定的独立插件窗口。
  if (!pluginWindow) return false
  pluginWindow.close()
  return true
}

/**
 * 关闭指定插件已经打开的全部独立窗口。
 */
function closePluginWindowsByCode(pluginCode: string): void {
  for (const [contentsId, context] of pluginWindowContexts) {
    // 当前独立插件窗口标识与上下文。
    if (context.pluginCode !== pluginCode) continue
    const pluginWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === contentsId)
    // 指定插件对应的独立窗口。
    if (pluginWindow && !pluginWindow.isDestroyed()) pluginWindow.close()
  }
  // 悬浮窗也一并收掉。
  // 它不在任务栏、也没有别的关闭入口，漏关的话用户屏幕上会永久留一条浮着的窗口，
  // 只能重启客户端——所以插件卸载 / 停用 / 删除时都要兜底关一次。
  closePluginFloatWindow(pluginCode)
}
/** 插件置顶悬浮窗：pluginCode → 窗口。同一插件同时只留一个。 */
const pluginFloatWindows = new Map<string, BrowserWindow>()

/** 悬浮窗当前这一轮拖动。位移按屏幕坐标算，渲染层只给三个信令。 */
let pluginFloatDragSession: { contentsId: number; startBounds: { x: number; y: number }; startSize: { width: number; height: number }; startCursor: { x: number; y: number } } | null = null

/** 悬浮窗允许的尺寸范围（DIP）。控制条是个小窗，别让插件开出一整块遮罩。 */
const pluginFloatWindowMinimumWidth = 200
/** 最大宽度。 */
const pluginFloatWindowMaximumWidth = 900
/** 最小高度。 */
const pluginFloatWindowMinimumHeight = 40
/** 最大高度。 */
const pluginFloatWindowMaximumHeight = 320

/**
 * 悬浮窗的位置记忆：pluginCode → 上次落点。
 *
 * 只活在运行期、不落盘：插件的落点属于「这个会话里的手感」，重启后回到默认角落更可预期，
 * 也免得一个卸载了的插件在设置文件里留一条永远用不上的坐标。
 */
const pluginFloatWindowPositions = new Map<string, { x: number; y: number }>()

/**
 * 按插件编码找它当前开着的悬浮窗。
 */
function findPluginFloatWindowByCode(pluginCode: string): BrowserWindow | null {
  const code = String(pluginCode || '')
  // 目标插件编码。
  if (!code) return null
  const win = pluginFloatWindows.get(code)
  return win && !win.isDestroyed() ? win : null
}

/**
 * 按 IPC 发送者找悬浮窗；只有悬浮窗自己能操作它。
 */
function findPluginFloatWindow(senderId: number): BrowserWindow | null {
  const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === senderId)
  // 与发送者标识匹配的窗口。
  if (!win || win.isDestroyed()) return null
  // 必须确实是某个插件开着的悬浮窗，别的主窗体调不动它。
  for (const candidate of pluginFloatWindows.values()) {
    if (!candidate.isDestroyed() && candidate.webContents.id === senderId) return win
  }
  return null
}

/**
 * 判断某个渲染层是不是插件悬浮窗，是的话返回它的插件编码。
 */
function resolvePluginFloatWindowCode(senderId: number): string {
  for (const [code, win] of pluginFloatWindows) {
    if (!win.isDestroyed() && win.webContents.id === senderId) return code
  }
  return ''
}

/**
 * 关闭某个插件的悬浮窗。
 *
 * 关不掉比开不出来严重得多：这个窗口不在任务栏、也没有别的关闭入口，一旦漏关，
 * 用户屏幕上会永久留一条浮着的控制条，只能重启客户端。所以除了插件主动 close，
 * 插件页卸载、插件停用/卸载时也都要兜底关一次。
 */
function closePluginFloatWindow(pluginCode: string): boolean {
  const code = String(pluginCode || '')
  // 目标插件编码。
  if (!code) return false
  const win = pluginFloatWindows.get(code)
  pluginFloatWindows.delete(code)
  if (pluginFloatDragSession && win && !win.isDestroyed() && pluginFloatDragSession.contentsId === win.webContents.id) {
    pluginFloatDragSession = null
  }
  if (win && !win.isDestroyed()) {
    win.close()
    return true
  }
  return false
}

/** 关掉所有悬浮窗（插件页整体卸载、退出等场景兜底）。 */
function closeAllPluginFloatWindows(): void {
  for (const code of [...pluginFloatWindows.keys()]) closePluginFloatWindow(code)
}
/**
 * 把一条消息送给某个插件所在的主窗口或独立窗口。
 *
 * 插件可能跑在主窗体里，也可能在独立窗口里；悬浮窗要发消息时得找到「它那一边」。
 */
function sendToPluginHostWindow(pluginCode: string, payload: unknown): void {
  const code = String(pluginCode || '')
  // 目标插件编码。
  if (!code) return
  // 先找独立窗口。
  for (const [contentsId, context] of pluginWindowContexts) {
    if (context.pluginCode !== code || context.windowType === 'float') continue
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === contentsId)
    // 该插件所在的独立窗口。
    if (win && !win.isDestroyed()) {
      win.webContents.send('plugin-float:message', payload)
      return
    }
  }
  // 没有独立窗口就送到主窗体：插件页就在里面。
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('plugin-float:message', payload)
}

/**
 * 打开插件的置顶悬浮窗。
 *
 * 关键在四件事，缺任何一件这个能力都不成立：
 *  ① `setAlwaysOnTop(true, 'screen-saver')` —— 「浮在顶层」是需求本身；
 *  ② `setContentProtection(true)` —— **排除自身采集**。漏了它，用户录完会发现录像里
 *     有一条控制条在飘，而且永久留在成品里；
 *  ③ Linux 的 type（见 resolveTaskbarHiddenWindowType）与 Windows 的 WS_EX_TOOLWINDOW —— 光靠 skipTaskbar 按不住，右键菜单那条路径会补一个
 *     按钮回来，悬浮球窗口踩过这个坑；
 *  ④ `showInactive()` —— 弹出控制器不该抢走用户手上正在操作的窗口焦点。
 */
function openPluginFloatWindow(senderId: number, payload: unknown): boolean {
  const options = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  // 插件请求的窗口参数。
  /*
   * 必须把 payload 传进去 —— 这里原先硬写的是 `null`，于是 `payload.pluginCode` 永远读不到。
   *
   * 为什么主窗体必须靠 payload 报身份：主窗体**没有**登记在 pluginWindowContexts 里
   * （那张表只装独立窗口和悬浮窗），所以 senderContext 查不到，
   * resolvePluginWindowRequest 只能退到 requestedPluginCode 这条路上来。
   * 丢掉 payload 的后果是「插件在主窗口里点开始录制，什么都没有发生」——
   * 主进程抛「无效的插件编码」，而插件侧只看到 open() 回 false 或异常，无从判断。
   *
   * 安全性不变：pluginCode 仍由 resolvePluginWindowRequest 校验
   * （插件必须存在、已启用、且是可加载的远程/本地插件），
   * 且这个值来自宿主自己的 createPluginApiContext，不是插件输入。
   */
  const request = resolvePluginWindowRequest(senderId, payload as PluginWindowOpenPayload | null | undefined)
  // 发起方的可信插件上下文（复用独立窗口那一套身份校验）。
  const pluginCode = request.context.pluginCode
  // 目标插件编码。

  const existing = findPluginFloatWindowByCode(pluginCode)
  if (existing) {
    // 已经开着就把它拎出来，不叠第二个：两边各画一条控制条只会互相打架。
    if (options.showInactive === false) existing.show()
    else existing.showInactive()
    return true
  }

  const width = normalizePluginWindowDimension(options.width, pluginFloatWindowMinimumWidth, pluginFloatWindowMaximumWidth, 392)
  // 规范化后的宽度。
  const height = normalizePluginWindowDimension(options.height, pluginFloatWindowMinimumHeight, pluginFloatWindowMaximumHeight, 60)
  // 规范化后的高度。
  // 默认落在主屏右下角、让出任务栏；上次拖过就回到上次的位置。
  const workArea = screen.getPrimaryDisplay().workArea
  // 主屏可用区域。
  const remembered = options.persistPosition === false ? undefined : pluginFloatWindowPositions.get(pluginCode)
  // 上次的落点。
  const x = remembered ? remembered.x : workArea.x + workArea.width - width - 24
  // 初始横坐标。
  const y = remembered ? remembered.y : workArea.y + workArea.height - height - 24
  // 初始纵坐标。

  const floatWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // Windows 上打 WS_EX_TOOLWINDOW、Linux 上打 _NET_WM_WINDOW_TYPE_UTILITY：
    // 既不进任务栏也不进 Alt+Tab（见 resolveTaskbarHiddenWindowType）。
    type: resolveTaskbarHiddenWindowType(process.platform),
    // 不抢焦点：弹出控制器不该打断用户手上正在做的事。
    focusable: false,
    show: false,
    title: request.context.title,
    icon: applicationIconPath,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 失焦后不节流：控制条的计时每 250ms 推一次，节流了会肉眼可见地卡住。
      backgroundThrottling: false
    }
  })
  // 插件自己的置顶悬浮控制窗。
  const contentsId = floatWindow.webContents.id
  // 悬浮窗渲染进程标识。
  pluginFloatWindows.set(pluginCode, floatWindow)
  // 身份登记：渲染层靠它认出「我是那条控制条」。
  pluginWindowContexts.set(contentsId, { ...request.context, windowType: 'float' })
  disableWindowReloadShortcuts(floatWindow)
  // ① 浮在所有窗口之上，与取色覆盖层、区域选区覆盖层同一档。
  floatWindow.setAlwaysOnTop(true, 'screen-saver')
  // ② 跨虚拟桌面 / 全屏应用之上也可见。
  floatWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // ③ 排除自身采集：否则控制器会被录进成品画面。
  if (options.excludeFromCapture !== false) floatWindow.setContentProtection(true)
  // 记住落点，下次录制的控制条回到用户拖过去的地方。
  floatWindow.on('moved', () => {
    if (floatWindow.isDestroyed()) return
    const bounds = floatWindow.getBounds()
    pluginFloatWindowPositions.set(pluginCode, { x: bounds.x, y: bounds.y })
  })
  floatWindow.on('closed', () => {
    if (pluginFloatWindows.get(pluginCode) === floatWindow) pluginFloatWindows.delete(pluginCode)
    pluginWindowContexts.delete(contentsId)
    forgetPluginScheduleReady(contentsId)
    if (pluginFloatDragSession?.contentsId === contentsId) pluginFloatDragSession = null
  })
  floatWindow.once('ready-to-show', () => {
    if (floatWindow.isDestroyed()) return
    // ④ 无焦点显示。
    if (options.showInactive === false) floatWindow.show()
    else floatWindow.showInactive()
  })
  void loadFloatWindow(floatWindow).catch(() => {
    if (!floatWindow.isDestroyed()) floatWindow.destroy()
  })
  return true
}

/**
 * 加载悬浮窗专用的渲染入口（`?window=float`）。
 *
 * 与独立插件窗口同一套做法，只是 window 取值不同：渲染层据此只挂载插件自己那一侧，
 * 插件靠 `getWindowType() === 'float'` 认出自己该渲染控制条而不是完整界面。
 */
async function loadFloatWindow(floatWindow: BrowserWindow): Promise<void> {
  const titleBarStyle = readData().settings.titleBarStyle
  // 当前标题栏风格（与独立窗口保持一致，虽然悬浮窗不画标题栏）。
  if (process.env.ELECTRON_RENDERER_URL) {
    const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL)
    rendererUrl.searchParams.set('window', 'float')
    rendererUrl.searchParams.set('titlebar', titleBarStyle)
    await floatWindow.loadURL(rendererUrl.toString())
    return
  }
  await floatWindow.loadFile(join(__dirname, '../renderer/index.html'), { query: { window: 'float', titlebar: titleBarStyle } })
}

/**
 * 让指定插件已打开的独立窗口换上最新入口并重新加载。
 *
 * 调试插件重新登记后入口 URL 的 revision 会加一，旧窗口手上那份上下文却还指向上一版——
 * 不换掉它，「改完源码点重新加载」在独立窗口里就永远拿不到新代码。整窗 reload 而不是
 * 只推新上下文：窗口挂载时本来就会重新问一次上下文，reload 一步到位且不引入新协议。
 */
function refreshPluginWindowsByCode(pluginCode: string, plugins: PluginRecord[]): void {
  const plugin = plugins.find((item) => item.code === pluginCode)
  // 重新登记后的插件记录。
  if (!plugin) return
  for (const [contentsId, context] of pluginWindowContexts) {
    // 当前独立插件窗口标识与上下文。
    if (context.pluginCode !== pluginCode) continue
    pluginWindowContexts.set(contentsId, { ...context, entry: plugin.entry, version: plugin.version, config: plugin.config || context.config, permissions: [...(plugin.permissions || context.permissions)] })
    const pluginWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === contentsId)
    // 需要换代码的独立插件窗口。
    if (!pluginWindow || pluginWindow.isDestroyed()) continue
    pluginWindow.webContents.reload()
  }
}

/**
 * 通知主窗体与开发者专区窗口：调试插件登记已变化，各自重新拉一次列表。
 *
 * 必须广播：调试插件同时出现在启动器（主窗体）和开发者专区（独立窗口）两处，
 * 在一边登记完不推给另一边，另一边就会一直显示登记之前的样子。
 */
function broadcastDevPluginsChanged(originId?: number): void {
  for (const target of [mainWindow, developerWindow]) {
    // 需要同步调试插件列表的窗口。
    if (!target || target.isDestroyed()) continue
    if (target.webContents.id === originId) continue
    target.webContents.send('dev-plugin:changed')
  }
}

/**
 * 判断 IPC 发送者是否为开发者专区窗口，拒绝其他窗口越权调用。
 */
function isDeveloperWindowSender(senderId: number): boolean {
  return Boolean(developerWindow && !developerWindow.isDestroyed() && developerWindow.webContents.id === senderId)
}

/**
 * 让主窗体打开一个调试插件。
 *
 * 调试要看的是插件在主窗体里的样子——自适应高度、返回搜索、进入动作都在那条链上，
 * 独立窗口是另一套外壳，验不了这些。
 *
 * 两处顺序不能反：showMainWindow 在隐藏够久时会先要求渲染层做一次会话重置，重置把界面
 * 推回初始态，所以打开请求必须排在它之后发（IPC 是有序的，渲染层先处理重置再处理这条，
 * 否则刚设好的插件页会被重置抹掉）。
 */
function openDevPluginInMainWindow(senderId: number, code: unknown): boolean {
  if (!isDeveloperWindowSender(senderId)) throw new Error('只有开发者专区窗口可以在主窗体里打开调试插件')
  assertAuthenticatedSession(readData())
  // 打开调试插件前确认当前登录态有效。
  const target = String(code || '').trim()
  // 目标插件编码。
  if (!target) throw new Error('无效的插件编码')
  const data = readData()
  // 当前应用数据；readData 已经把目录还在的调试插件对齐进 plugins，与主窗体打开插件的口径一致。
  if (!(data.devPlugins || []).some((item) => item.code === target)) throw new Error('该插件不在调试插件列表里')
  const plugin = data.plugins.find((item) => item.code === target)
  // 插件表里的记录；登记还在但这里没有，只能是入口文件不在了。
  if (!plugin) throw new Error('插件目录或入口文件已丢失，请重新选择目录')
  if (!plugin.enabled) throw new Error('插件已停用，请先在插件列表里启用')
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('主窗体不可用')
  showMainWindow()
  mainWindow.webContents.send('plugin:open-request', { pluginCode: target })
  return true
}

/**
 * 将新的应用主题设置同步到开发者专区窗口。
 */
function syncDeveloperWindowThemeSetting(theme: Settings['theme']): void {
  if (!developerWindow || developerWindow.isDestroyed()) return
  developerWindow.setBackgroundColor(getPluginWindowBackgroundColor())
  developerWindow.webContents.send('theme:setting-changed', theme)
}

/**
 * 加载开发者专区窗口专用的渲染入口。
 */
async function loadDeveloperWindow(target: BrowserWindow): Promise<void> {
  const titleBarStyle = readData().settings.titleBarStyle
  // 当前的标题栏风格，理由同 loadPluginWindow：让渲染层第一帧就画对。
  if (process.env.ELECTRON_RENDERER_URL) {
    const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL)
    // 开发环境渲染服务地址。
    rendererUrl.searchParams.set('window', 'developer')
    rendererUrl.searchParams.set('titlebar', titleBarStyle)
    await target.loadURL(rendererUrl.toString())
    return
  }
  await target.loadFile(join(__dirname, '../renderer/index.html'), { query: { window: 'developer', titlebar: titleBarStyle } })
}

/**
 * 打开（或聚焦）开发者专区独立窗口。
 *
 * 只允许开发者账号打开：入口在个人中心里已经按角色分流，但 IPC 是公开面，
 * 主进程这一道校验才是真正管用的那道。
 */
async function openDeveloperWindow(senderId: number): Promise<boolean> {
  const data = readData()
  // 当前应用数据。
  const profile = toUserProfile(data.users.find((user) => user.id === data.currentUserId))
  // 当前登录账号资料。
  if (!profile?.isDeveloper) throw new Error('当前账号还没有插件开发者权限')
  if (developerWindow && !developerWindow.isDestroyed()) {
    if (developerWindow.isMinimized()) developerWindow.restore()
    developerWindow.show()
    developerWindow.focus()
    return true
  }
  const initialBounds = resolveIndependentWindowInitialBounds(senderId, 1000, 720)
  // 跟随发起窗口所在显示器的开发者专区初始位置与尺寸。
  const target = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: developerWindowMinimumWidth,
    minHeight: developerWindowMinimumHeight,
    resizable: true,
    // 系统那一侧不放大：这类窗口一旦被系统放大（标题栏双击、Win+Up、任务栏菜单），
    // unmaximize / restore / setBounds 实测一个都推不动它，只能永远卡在放大态。
    // 放大交给下面的手工铺满（见 maximizeIndependentWindow）。
    maximizable: false,
    minimizable: true,
    show: false,
    skipTaskbar: false,
    frame: false,
    transparent: true,
    roundedCorners: false,
    title: '开发者专区',
    icon: applicationIconPath,
    backgroundColor: getPluginWindowBackgroundColor(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // 与主窗体没有父子关系的开发者专区窗口。
  developerWindow = target
  trackIndependentWindowState(target, emitDeveloperWindowState)
  // 初始化开发者专区窗口状态，并跟上系统那一侧的原生放大 / 还原。
  disableWindowReloadShortcuts(target)
  target.once('ready-to-show', () => {
    if (!target.isDestroyed()) target.show()
  })
  target.on('closed', () => {
    if (developerWindow === target) developerWindow = null
  })
  try {
    await loadDeveloperWindow(target)
    if (!target.isDestroyed() && !target.isVisible()) target.show()
    return true
  } catch (error) {
    if (developerWindow === target) developerWindow = null
    if (!target.isDestroyed()) target.destroy()
    throw error
  }
}

/**
 * 向开发者专区窗口同步当前最大化状态。
 */
function emitDeveloperWindowState(): void {
  if (!developerWindow || developerWindow.isDestroyed()) return
  developerWindow.webContents.send('developer-window:maximized-changed', getIndependentWindowState(developerWindow).maximized)
}

/**
 * 获取开发者专区窗口的原生状态。
 */
function getDeveloperWindowState(senderId: number): PluginWindowState | null {
  if (!isDeveloperWindowSender(senderId) || !developerWindow) return null
  return { maximized: getIndependentWindowState(developerWindow).maximized }
}

/**
 * 最小化开发者专区窗口。
 */
function minimizeDeveloperWindow(senderId: number): boolean {
  if (!isDeveloperWindowSender(senderId) || !developerWindow) return false
  developerWindow.minimize()
  return true
}

/**
 * 在最大化与还原之间切换开发者专区窗口。
 */
function toggleDeveloperWindowMaximize(senderId: number): PluginWindowState | null {
  if (!isDeveloperWindowSender(senderId) || !developerWindow) return null
  const shouldMaximize = shouldMaximizeIndependentWindow(developerWindow)
  // 根据主进程维护的状态决定手动铺满或还原。
  if (shouldMaximize) maximizeIndependentWindow(developerWindow)
  else restoreIndependentWindow(developerWindow)
  return { maximized: shouldMaximize }
}

/**
 * 关闭开发者专区窗口；非该窗口调用时不执行关闭。
 */
function closeDeveloperWindow(senderId: number): boolean {
  if (!isDeveloperWindowSender(senderId) || !developerWindow) return false
  developerWindow.close()
  return true
}

/**
 * 登出或登录态失效时关掉开发者专区窗口。
 *
 * 那个窗口是按开发者身份放出来的，账号一走就不该继续留在屏幕上——
 * 更不该让下一个登录进来的普通账号接着用它登记调试插件。
 */
function closeDeveloperWindowForSessionEnd(): void {
  if (developerWindow && !developerWindow.isDestroyed()) developerWindow.close()
}

/**
 * 判断 IPC 发送者是否为个人中心独立窗口，拒绝其他窗口越权调用。
 */
function isAccountWindowSender(senderId: number): boolean {
  return Boolean(accountWindow && !accountWindow.isDestroyed() && accountWindow.webContents.id === senderId)
}

/**
 * 把一条通知发给所有承载 App.vue 的窗口（主窗体 + 个人中心独立窗口）。
 *
 * 个人中心分离出去以后，账号与设置这两块数据同时存在于两个窗口里，谁改了都得让另一边知道。
 * 发起方自己已经拿到了返回值，再收一遍只会把它正在编辑的表单冲掉，所以要跳过。
 */
function broadcastToAppWindows(channel: string, payload?: unknown, excludeSenderId?: number): void {
  for (const target of [mainWindow, accountWindow]) {
    // 需要同步的 App 窗口。
    if (!target || target.isDestroyed()) continue
    if (excludeSenderId != null && target.webContents.id === excludeSenderId) continue
    if (payload === undefined) target.webContents.send(channel)
    else target.webContents.send(channel, payload)
  }
}

/**
 * 广播「本地数据变了，请重新拉一次」。
 *
 * reason 只用于渲染层判断要不要避让：正停在设置页编辑时，settings 那部分不能被覆盖。
 */
function broadcastAppDataChanged(reason: AppDataChangeReason, excludeSenderId?: number): void {
  broadcastToAppWindows('app:data-changed', reason, excludeSenderId)
}

/**
 * 将新的应用主题设置同步到个人中心窗口。
 *
 * 它和插件窗口一样是 transparent + 自绘外壳，背景色得跟着换，否则深浅切换时
 * 圆角外那一圈会留着上一套主题的底色。
 */
function syncAccountWindowThemeSetting(theme: Settings['theme']): void {
  if (!accountWindow || accountWindow.isDestroyed()) return
  accountWindow.setBackgroundColor(getPluginWindowBackgroundColor())
  accountWindow.webContents.send('theme:setting-changed', theme)
}

/**
 * 加载个人中心窗口专用的渲染入口。
 *
 * 渲染层按 ?window= 选根组件，account 这个值会落到 App.vue —— 个人中心那上千行
 * 模板与逻辑就在里面，复用它比再抽一份组件安全得多。view 决定进来停在哪个子页。
 */
async function loadAccountWindow(target: BrowserWindow, view: AccountWindowView): Promise<void> {
  const titleBarStyle = readData().settings.titleBarStyle
  // 当前的标题栏风格，理由同 loadDeveloperWindow：让渲染层第一帧就画对。
  if (process.env.ELECTRON_RENDERER_URL) {
    const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL)
    // 开发环境渲染服务地址。
    rendererUrl.searchParams.set('window', 'account')
    rendererUrl.searchParams.set('titlebar', titleBarStyle)
    rendererUrl.searchParams.set('view', view)
    await target.loadURL(rendererUrl.toString())
    return
  }
  await target.loadFile(join(__dirname, '../renderer/index.html'), { query: { window: 'account', titlebar: titleBarStyle, view } })
}

/**
 * 规范化个人中心子页标识。
 */
function normalizeAccountWindowView(view: unknown): AccountWindowView {
  return view === 'developer' || view === 'feedback' || view === 'donation' || view === 'settings' ? view : 'account'
}

/**
 * 打开（或聚焦）个人中心独立窗口。
 *
 * 这里不做登录校验：个人中心本身就是登录的地方，未登录时它显示的是登录/注册页。
 * 已经开着时只聚焦并切到请求的子页——「点头像聚焦独立窗口」走的就是这条。
 */
async function openAccountWindow(senderId: number | null, view: unknown): Promise<boolean> {
  const target = normalizeAccountWindowView(view)
  // 要停留的子页。
  if (accountWindow && !accountWindow.isDestroyed()) {
    if (accountWindow.isMinimized()) accountWindow.restore()
    accountWindow.show()
    accountWindow.focus()
    accountWindow.webContents.send('account-window:view-request', target)
    return true
  }
  const initialBounds = resolveIndependentWindowInitialBounds(senderId, 1040, 760)
  // 跟随发起窗口所在显示器的个人中心初始位置与尺寸。
  const created = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: accountWindowMinimumWidth,
    minHeight: accountWindowMinimumHeight,
    resizable: true,
    // 系统那一侧不放大：这类窗口一旦被系统放大（标题栏双击、Win+Up、任务栏菜单），
    // unmaximize / restore / setBounds 实测一个都推不动它，只能永远卡在放大态。
    // 放大交给下面的手工铺满（见 maximizeIndependentWindow）。
    maximizable: false,
    minimizable: true,
    show: false,
    skipTaskbar: false,
    frame: false,
    transparent: true,
    roundedCorners: false,
    title: '个人中心',
    icon: applicationIconPath,
    backgroundColor: getPluginWindowBackgroundColor(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // 与主窗体没有父子关系的个人中心窗口：主窗体失焦收起时它必须留在屏幕上，这正是分离的意义。
  accountWindow = created
  trackIndependentWindowState(created, emitAccountWindowState)
  // 初始化个人中心窗口状态，并跟上系统那一侧的原生放大 / 还原。
  disableWindowReloadShortcuts(created)
  created.once('ready-to-show', () => {
    if (!created.isDestroyed()) created.show()
  })
  created.on('closed', () => {
    if (accountWindow !== created) return
    accountWindow = null
    // 主窗体要靠这条把头像的行为切回「在启动器里打开个人中心」。
    mainWindow?.webContents.send('account-window:changed', false)
  })
  try {
    await loadAccountWindow(created, target)
    if (!created.isDestroyed() && !created.isVisible()) created.show()
    mainWindow?.webContents.send('account-window:changed', true)
    return true
  } catch (error) {
    if (accountWindow === created) accountWindow = null
    if (!created.isDestroyed()) created.destroy()
    throw error
  }
}

/**
 * 向个人中心窗口同步当前最大化状态。
 */
function emitAccountWindowState(): void {
  if (!accountWindow || accountWindow.isDestroyed()) return
  accountWindow.webContents.send('account-window:maximized-changed', getIndependentWindowState(accountWindow).maximized)
}

/**
 * 获取个人中心窗口状态。
 *
 * 一个接口同时服务两种问法：主窗体问「开着吗」（用来决定点头像是聚焦还是内嵌打开），
 * 独立窗口自己问「最大化了吗」（软重载后要把标题栏图形对回去）。
 */
function getAccountWindowState(): AccountWindowState {
  const alive = Boolean(accountWindow && !accountWindow.isDestroyed())
  // 窗口是否还活着。
  return { open: alive, maximized: alive ? getIndependentWindowState(accountWindow!).maximized : false }
}

/**
 * 最小化个人中心窗口。
 */
function minimizeAccountWindow(senderId: number): boolean {
  if (!isAccountWindowSender(senderId) || !accountWindow) return false
  accountWindow.minimize()
  return true
}

/**
 * 在最大化与还原之间切换个人中心窗口。
 */
function toggleAccountWindowMaximize(senderId: number): PluginWindowState | null {
  if (!isAccountWindowSender(senderId) || !accountWindow) return null
  const shouldMaximize = shouldMaximizeIndependentWindow(accountWindow)
  // 根据主进程维护的状态决定手动铺满或还原。
  if (shouldMaximize) maximizeIndependentWindow(accountWindow)
  else restoreIndependentWindow(accountWindow)
  return { maximized: shouldMaximize }
}

/**
 * 关闭个人中心窗口；非该窗口调用时不执行关闭。
 */
function closeAccountWindow(senderId: number): boolean {
  if (!isAccountWindowSender(senderId) || !accountWindow) return false
  accountWindow.close()
  return true
}

/**
 * 把个人中心收回启动器：显示主窗体、在里面按同一子页打开个人中心，再关掉独立窗口。
 *
 * 两处顺序不能反，理由和 openDevPluginInMainWindow 那段一样：showMainWindow 在隐藏够久时
 * 会先要求渲染层做一次会话重置，重置会把界面推回初始态，所以打开请求必须排在它之后发。
 */
function reattachAccountWindow(senderId: number, view: unknown): boolean {
  if (!isAccountWindowSender(senderId) || !accountWindow) return false
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('主窗体不可用')
  showMainWindow()
  mainWindow.webContents.send('personal-center:open', normalizeAccountWindowView(view))
  accountWindow.close()
  return true
}

/**
 * 把拖入的路径归一成插件根目录。
 *
 * 容许直接拖 manifest.json：从资源管理器里拖文件比拖目录更顺手，而清单所在目录
 * 就是插件根目录，没有歧义。
 */
function resolveDevPluginDirectory(target: string): string {
  let stat: Stats
  // 拖入路径的文件信息。
  try {
    stat = statSync(target)
  } catch {
    // 原始的 ENOENT 文案会连着整条路径一起摆到面板上，读起来像报错日志而不是提示。
    throw new Error('这个路径已经不存在了')
  }
  if (stat.isDirectory()) return target
  if (basename(target).toLowerCase() === 'manifest.json') return dirname(target)
  throw new Error('请拖入插件根目录，或目录下的 manifest.json')
}

/**
 * 注册全局快捷键。
 *
 * X11 后端下 `globalShortcut` 只在「有 X11 窗口持焦」时才收得到按键，而本应用主窗体隐藏、
 * 悬浮球不可聚焦，等于没有任何窗口持焦——快捷键会整体失灵。所以这条路径上改用 portal
 * （与焦点无关），失败再回落到 `globalShortcut`。判定与原理见 portalShortcut.ts。
 */
function registerShortcut(): void {
  const data = readData()
  // 当前应用设置数据。
  const shortcut = process.env.TOOLZEN_SMOKE_SHORTCUT || data.settings.shortcut
  // 待注册的全局快捷键。
  globalShortcut.unregisterAll()
  windowSystemMenuShortcutRegistered = false
  shortcutRecordingCaptureRegistered = false
  shortcutRegistered = false
  activeRegisteredShortcut = ''
  /*
   * 先用 globalShortcut 占一次键位。
   *
   * 两个作用：一是 portal 那条路走不通时它就是要用的回落；二是它能在 X11 上抢到 grab，
   * 避免系统里别的程序把同一个组合键吃掉（portal 是合成器层注册，不依赖这个 grab）。
   * 注意 portal 绑成功后**不能**把它留着——否则 X11 焦点在时两个来源会各触发一次。
   */
  try {
    shortcutRegistered = globalShortcut.register(shortcut, handleRegisteredGlobalShortcut)
    activeRegisteredShortcut = shortcutRegistered ? shortcut : ''
  } catch {
    shortcutRegistered = false
    activeRegisteredShortcut = ''
  }
  // 存下这次 portal 注册的结果：`settings:save` 要等它才能判断「真的绑上了没有」。
  portalShortcutApply = applyPortalShortcut(shortcut).catch(() => false)
  syncWindowSystemMenuShortcut()
  // 取色快捷键是用户在面板里自己配的，先让它占住键位，插件临时登记的同名组合键由下面的回收负责摘掉。
  registerColorPickerShortcut()
  // 上面那次 unregisterAll 把插件快捷键一起抹掉了，这里补回来。
  reclaimPluginShortcuts()
}

/**
 * portal 快捷键单例。
 *
 * 只在 Linux + x11 后端下真正用起来；其它平台留着对象也不会有副作用（注册时不连接总线）。
 */
const portalShortcut = new PortalShortcutBinding()

/**
 * 让 portal 接管主快捷键，接管成功就摘掉 X11 那份 grab 以免按键触发两次。
 *
 * 刻意做成异步：`registerShortcut()` 在启动路径上被同步调用，而 D-Bus 往返要几十毫秒，
 * 所以启动时不等它（结果存进 `portalShortcutApply`）；但 `settings:save` 会 await 这个结果——
 * 不然在 x11 后端下 `globalShortcut.isRegistered` 恒为 true，portal 明明没绑上也会被当成保存成功
 * （实测就是这么骗过面板的：显示「快捷键已生效」，按键却毫无反应）。
 *
 * 返回值语义：`false` 只在「portal 本该接管、但没能绑上」时出现；
 * portal 不适用（非 Linux / 原生 Wayland / 真 X11 会话 / 烟测）时返回 `true`，
 * 免得把不归它管的情况当成失败去回滚用户的设置。
 */
async function applyPortalShortcut(shortcut: string): Promise<boolean> {
  if (process.env.TOOLZEN_SMOKE === '1') return true
  const enabled = shouldUsePortalShortcut({
    platform: process.platform,
    // 用 app.commandLine 而不是 argv：Electron 会把用户传的开关归一到这里，
    // 两种写法（`--ozone-platform=x11` 与 `--ozone-platform x11`）都能取到。
    ozonePlatform: app.commandLine.getSwitchValue('ozone-platform'),
    waylandSession: isWaylandSession({ sessionType: process.env.XDG_SESSION_TYPE || '', waylandDisplay: process.env.WAYLAND_DISPLAY || '' })
  })
  if (!enabled) return true
  /*
   * 用户把快捷键清空时，必须把 portal 那份也摘掉。
   *
   * 只靠 `globalShortcut.unregisterAll()` 是摘不掉 portal 的——它注册在合成器上，
   * 不摘的话「清空快捷键」之后按键照样会呼出主窗体，用户会觉得清了个寂寞。
   */
  if (!shortcut.trim()) {
    await portalShortcut.unregister()
    return true
  }
  const claimed = await portalShortcut.register(shortcut, handleRegisteredGlobalShortcut)
  if (!claimed) return false
  // portal 已经绑上了，把 X11 的 grab 摘掉，否则焦点在 X11 窗口上时会触发两次。
  try {
    globalShortcut.unregister(shortcut)
  } catch {
    // 摘不掉也不致命：最坏情况是焦点在 X11 窗口上时切两次（净效果仍是切换一次）。
  }
  // 状态按「已注册」呈现给面板：portal 这条路是有效的，不该显示成注册失败。
  shortcutRegistered = true
  activeRegisteredShortcut = shortcut
  return true
}

/**
 * 最近一次 `applyPortalShortcut` 的结果，供 `settings:save` 等待与判定。
 *
 * 默认 resolved `true`：没触发过 portal 的调用方（启动早期、非 Linux）不该被它挡住。
 */
let portalShortcutApply: Promise<boolean> = Promise.resolve(true)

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
 * 将录制期间捕获的平台默认快捷键转发给渲染层。
 */
function emitCapturedDefaultShortcut(): void {
  mainWindow?.webContents.send('shortcut:recording-captured', getPlatformDefaultShortcut())
}

/**
 * 暂停全局快捷键以允许渲染层录制当前组合键。
 */
function suspendShortcutForRecording(): boolean {
  shortcutSuspendedForRecording = true
  // 录制时用户要按的组合键可能正好是某个插件或取色面板占着的，先摘掉它们。
  suspendPluginShortcuts()
  suspendColorPickerShortcut()
  const captureShortcut = getPlatformDefaultShortcut()
  // 录制期间额外兜底捕获的平台默认快捷键。
  if (activeRegisteredShortcut === captureShortcut && shortcutRegistered) {
    shortcutRecordingCaptureRegistered = true
    return true
  }
  try {
    shortcutRecordingCaptureRegistered = globalShortcut.register(captureShortcut, emitCapturedDefaultShortcut)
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


/** 修饰键的等价写法 → 归一化名字。 */
const pluginShortcutModifierNames: Record<string, string> = {
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  command: 'Command',
  cmd: 'Command',
  control: 'Control',
  ctrl: 'Control',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super'
}
/** 除单个字母数字与 F1–F24 之外，还认这几个命名主键。 */
const pluginShortcutNamedKeys = new Set(['space', 'tab', 'enter', 'return', 'escape', 'esc', 'backspace', 'delete', 'del', 'insert', 'home', 'end', 'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'plus', 'minus', 'printscreen'])

/**
 * 归一化插件交来的组合键，顺手挡掉写不成 Accelerator 的写法。
 *
 * 只收「至少一个修饰键 + 一个主键」：全局快捷键是全系统生效的，单键注册会把那个键从所有应用
 * 手里抢走，插件里不给这个口子。返回的 key 用来判重（修饰键顺序、大小写都不影响它），
 * accelerator 保留插件原本的写法交给 Electron。
 */
function normalizePluginShortcut(accelerator: unknown): { accelerator: string; key: string } | null {
  const value = String(accelerator ?? '').trim()
  // 插件交来的组合键原文。
  if (!value || value.length > 60) return null
  const parts = value.split('+').map((part) => part.trim()).filter(Boolean)
  // 拆出来的每一段：前面是修饰键，最后一段是主键。
  // 单键：只放行 F1–F24。功能键不是文本输入键，插件也只在录制会话期临时注册；
  // 单字母 / 数字仍然拒绝——那会把整个系统的那个键从所有应用手里抢走。
  if (parts.length === 1) {
    const onlyKey = parts[0]
    // 唯一的这一段。
    if (!/^f([1-9]|1\d|2[0-4])$/i.test(onlyKey)) return null
    const canonicalOnly = onlyKey.toUpperCase()
    // 判重用的主键写法。
    return { accelerator: canonicalOnly, key: canonicalOnly }
  }
  if (parts.length > 5) return null
  const keyName = parts[parts.length - 1]
  // 组合键里的主键。
  if (pluginShortcutModifierNames[keyName.toLowerCase()]) return null
  const modifiers: string[] = []
  // 归一化之后的修饰键。
  for (const part of parts.slice(0, -1)) {
    const modifier = pluginShortcutModifierNames[part.toLowerCase()]
    // 当前这一段对应的修饰键。
    if (!modifier || modifiers.includes(modifier)) return null
    modifiers.push(modifier)
  }
  const isSingleCharacter = /^[a-z0-9]$/i.test(keyName)
  // 主键是单个字母或数字。
  const isFunctionKey = /^f([1-9]|1\d|2[0-4])$/i.test(keyName)
  // 主键是 F1–F24。
  const isNamedKey = pluginShortcutNamedKeys.has(keyName.toLowerCase())
  // 主键是允许的命名键。
  if (!isSingleCharacter && !isFunctionKey && !isNamedKey) return null
  const canonicalKeyName = isSingleCharacter || isFunctionKey ? keyName.toUpperCase() : keyName.toLowerCase()
  // 判重用的主键写法。
  return { accelerator: parts.join('+'), key: modifiers.slice().sort().join('+') + '+' + canonicalKeyName }
}

/** 这个组合键是不是宿主自己占着（应用呼出键 / 窗口系统菜单）。 */
function isReservedPluginShortcut(key: string): boolean {
  const reservedShortcuts = [activeRegisteredShortcut, windowSystemMenuShortcut, readData().settings.shortcut]
  // 宿主自己会去抢的组合键。
  return reservedShortcuts.some((shortcut) => Boolean(shortcut) && normalizePluginShortcut(shortcut)?.key === key)
}

/** 把一条插件快捷键登记进系统；拿不到（别的应用占着）时返回 false。 */
function claimPluginShortcut(registration: PluginShortcutRegistration): boolean {
  try {
    registration.claimed = globalShortcut.register(registration.accelerator, () => dispatchPluginShortcut(registration.key))
  } catch {
    registration.claimed = false
  }
  return registration.claimed
}

/**
 * 把活着的插件快捷键重新登记回系统。
 *
 * registerShortcut 重注册应用自己的快捷键时走的是 globalShortcut.unregisterAll()，那一下会把
 * 插件快捷键一起抹掉，所以那边每收一次尾都要在这里补回来。补不回来的（组合键被应用新录的
 * 呼出键、或者别的应用抢走了）就撤掉登记并通知注册方，别留一条永远不响的登记。
 */
function reclaimPluginShortcuts(): void {
  if (shortcutSuspendedForRecording) return
  for (const registration of [...pluginShortcuts.values()]) {
    if (registration.claimed) continue
    if (claimPluginShortcut(registration)) continue
    pluginShortcuts.delete(registration.key)
    notifyPluginShortcutReleased(registration, 'unavailable')
  }
}

/** 录制应用快捷键期间摘掉全部插件快捷键，把组合键让给渲染层去录。 */
function suspendPluginShortcuts(): void {
  for (const registration of pluginShortcuts.values()) {
    if (!registration.claimed) continue
    try {
      globalShortcut.unregister(registration.accelerator)
    } catch {
      // 系统侧已经不认这条了，接着摘下一条。
    }
    registration.claimed = false
  }
}

/** 告诉注册方某条快捷键已经不再生效。 */
function notifyPluginShortcutReleased(registration: PluginShortcutRegistration, reason: string): void {
  const owner = webContents.fromId(registration.ownerId)
  // 注册方窗口；窗口已经关掉就没人可通知。
  if (!owner || owner.isDestroyed()) return
  owner.send('plugin-shortcut:released', { accelerator: registration.accelerator, reason })
}

/** 热键真的被按下之后走这里：把这一次触发转给注册它的那个窗口。 */
function dispatchPluginShortcut(key: string): void {
  if (shortcutSuspendedForRecording) return
  const registration = pluginShortcuts.get(key)
  // 命中的那条登记。
  if (!registration) return
  const owner = webContents.fromId(registration.ownerId)
  // 注册方窗口。
  if (!owner || owner.isDestroyed()) {
    releasePluginShortcut(key, registration.ownerId)
    return
  }
  owner.send('plugin-shortcut:triggered', { accelerator: registration.accelerator })
}

/** 注销一条插件快捷键；调用方必须是当初登记它的那个窗口。 */
function releasePluginShortcut(key: string, ownerId: number): boolean {
  const registration = pluginShortcuts.get(key)
  // 准备注销的那条登记。
  if (!registration || registration.ownerId !== ownerId) return false
  if (registration.claimed) {
    try {
      globalShortcut.unregister(registration.accelerator)
    } catch {
      // 系统侧已经掉了，登记表照样要清。
    }
  }
  pluginShortcuts.delete(key)
  return true
}

/** 注销某个窗口名下的全部插件快捷键。 */
function releasePluginShortcutsForOwner(ownerId: number): boolean {
  let released = false
  // 这个窗口名下有没有真的注销掉东西。
  for (const registration of [...pluginShortcuts.values()]) {
    if (registration.ownerId !== ownerId) continue
    released = releasePluginShortcut(registration.key, ownerId) || released
  }
  return released
}

/** 处理插件注册全局快捷键的请求；reason 说明没注册上的原因。 */
function registerPluginShortcutForSender(sender: WebContents, payload: unknown): { ok: boolean; reason?: string; accelerator?: string } {
  const request = (payload || {}) as { accelerator?: unknown; pluginCode?: unknown }
  // 插件交来的注册参数。
  const normalized = normalizePluginShortcut(request.accelerator)
  if (!normalized) return { ok: false, reason: 'invalid' }
  const existing = pluginShortcuts.get(normalized.key)
  // 已经占着这个组合键的登记。
  if (existing) {
    if (existing.ownerId !== sender.id) return { ok: false, reason: 'taken' }
    // 同一个窗口换一种等价写法注册同一个组合键：这里不替它改口径，直接告诉它已经有这条了。
    if (existing.accelerator !== normalized.accelerator) return { ok: false, reason: 'duplicate' }
    return { ok: true, accelerator: existing.accelerator }
  }
  if (isReservedPluginShortcut(normalized.key)) return { ok: false, reason: 'reserved' }
  const registration: PluginShortcutRegistration = {
    accelerator: normalized.accelerator,
    key: normalized.key,
    ownerId: sender.id,
    pluginCode: String(request.pluginCode || ''),
    claimed: false
  }
  // 新登记的那一条。
  pluginShortcuts.set(normalized.key, registration)
  if (!pluginShortcutOwnerIds.has(sender.id)) {
    pluginShortcutOwnerIds.add(sender.id)
    sender.once('destroyed', () => {
      pluginShortcutOwnerIds.delete(sender.id)
      releasePluginShortcutsForOwner(sender.id)
    })
  }
  // 录制期间先记下来，等录制结束由 reclaimPluginShortcuts 统一补注册。
  if (shortcutSuspendedForRecording) return { ok: true, accelerator: registration.accelerator }
  if (!claimPluginShortcut(registration)) {
    pluginShortcuts.delete(normalized.key)
    return { ok: false, reason: 'unavailable' }
  }
  return { ok: true, accelerator: registration.accelerator }
}

/** 处理插件注销全局快捷键的请求；不带组合键就是注销该窗口的全部。 */
function unregisterPluginShortcutForSender(ownerId: number, payload: unknown): boolean {
  const request = (payload || {}) as { accelerator?: unknown }
  // 插件交来的注销参数。
  const value = String(request.accelerator ?? '').trim()
  if (!value) return releasePluginShortcutsForOwner(ownerId)
  const normalized = normalizePluginShortcut(value)
  if (!normalized) return false
  return releasePluginShortcut(normalized.key, ownerId)
}

/**
 * 规范化取色快捷键：只认「至少一个修饰键 + 一个主键」，写不成 Accelerator 的一律当没设。
 *
 * 空串是合法状态（用户没配），所以这里只负责挡掉写坏的写法，被占用与否要等真去登记才知道。
 */
function normalizeColorPickerShortcut(shortcut?: unknown): string {
  const value = String(shortcut ?? '').trim()
  // 设置里存的取色快捷键原文。
  if (!value) return ''
  return normalizePluginShortcut(value)?.accelerator || ''
}

/**
 * 取色快捷键登记不上时给出可读原因；没配或者能登记上就返回空串。
 *
 * 只在「刚按设置登记完」的时刻调用有意义：taken 看的是登记结果，所以调用前得先跑一遍
 * registerColorPickerShortcut。
 */
function getColorPickerShortcutProblem(shortcut: string): 'invalid' | 'reserved' | 'taken' | '' {
  if (!shortcut) return ''
  const normalized = normalizePluginShortcut(shortcut)
  // 设置里那条组合键的规范化形式。
  if (!normalized) return 'invalid'
  if (isReservedPluginShortcut(normalized.key)) return 'reserved'
  return colorPickerShortcutRegistered ? '' : 'taken'
}

/** 录制应用快捷键期间把取色快捷键也让出来，别把用户按下的组合键抢走。 */
function suspendColorPickerShortcut(): void {
  if (!activeColorPickerShortcut || !colorPickerShortcutRegistered) return
  try {
    globalShortcut.unregister(activeColorPickerShortcut)
  } catch {
    // 系统侧已经不认这条了，登记状态照样要改。
  }
  colorPickerShortcutRegistered = false
}

/** 按设置重新登记取色快捷键；登记不上时把结果和原因交给调用方。 */
function registerColorPickerShortcut(): { ok: boolean; reason?: 'invalid' | 'reserved' | 'taken' } {
  if (activeColorPickerShortcut) {
    try {
      globalShortcut.unregister(activeColorPickerShortcut)
    } catch {
      // 系统侧已经不认这条了，接着按设置重新登记。
    }
  }
  activeColorPickerShortcut = ''
  colorPickerShortcutRegistered = false
  const shortcut = readData().settings.colorPickerShortcut
  // 设置里的取色快捷键。
  if (!shortcut) return { ok: true }
  const normalized = normalizePluginShortcut(shortcut)
  // 设置里那条组合键的规范化形式。
  if (!normalized) return { ok: false, reason: 'invalid' }
  if (isReservedPluginShortcut(normalized.key)) return { ok: false, reason: 'reserved' }
  // 录制应用快捷键期间不抢键位，等录制结束 registerShortcut 再补登记。
  if (shortcutSuspendedForRecording) return { ok: true }
  try {
    colorPickerShortcutRegistered = globalShortcut.register(normalized.accelerator, () => { void runColorPickerShortcut() })
  } catch {
    colorPickerShortcutRegistered = false
  }
  if (!colorPickerShortcutRegistered) return { ok: false, reason: 'taken' }
  activeColorPickerShortcut = normalized.accelerator
  return { ok: true }
}

/**
 * 取到颜色之后收尾：复制 HEX 并弹一条系统通知。
 *
 * 单独拎出来是为了让烟测能验这一段——取色浮层要人点，跑不了无人值守。
 */
function finishColorPickerShortcutPick(hex: string): boolean {
  if (!hex) return false
  clipboard.writeText(hex)
  showSystemNotification('取色面板', '已复制 ' + hex + ' 到剪贴板')
  return true
}

/**
 * 取色快捷键被按下：直接拉起全屏取色浮层，取到就复制，不再惊动主窗体。
 *
 * 主窗体收起由取色流程自己负责（pickScreenColorFromScreen 会把它藏起来），这样用户按完热键
 * 就能直接去别处粘贴；失败（没有屏幕录制权限等）时什么都不弹，面板里能看到状态。
 */
async function runColorPickerShortcut(): Promise<void> {
  if (shortcutSuspendedForRecording) return
  try {
    const result = await pickScreenColorFromScreen()
    // 本次取色结果（null 表示用户取消）。
    finishColorPickerShortcutPick(result?.sRGBHex ? result.sRGBHex.toUpperCase() : '')
  } catch {
    // 抓屏失败或覆盖窗建不起来：静默收场，别在用户正在干别的活时弹报错。
  }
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
  const hidden = !isMainWindowPresented()
  // 首次切换后是否隐藏。
  toggleWindow()
  flushPendingShow()
  return hidden && isMainWindowPresented()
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
 * 验证快捷键唤出时的「先亮加载态、图到了再换缩略图」这条链。
 *
 * 没有这条提示时，从唤出到图片真正填进搜索框之间有一两秒什么都没发生（读图、PNG 编码、
 * 传输加渲染层解码），用户会以为快捷键没生效。
 */
async function runShortcutClipboardImageHintSmoke(): Promise<Record<string, unknown>> {
  if (!mainWindow) return { passed: false, reason: 'no-window' }
  // 上一段烟测可能已经推过同一张图，指纹去重会让候选发不出来，先把指纹清掉。
  lastShortcutClipboardImageHash = ''
  // 这段烟测要往剪贴板里塞自己的图，跑完得还原用户原来的内容：这个应用的用户平时就靠
  // 剪贴板吃饭，烟测把人家的剪贴板清掉是不能接受的。
  const previousClipboardText = clipboard.readText()
  // 写入前剪贴板里的文本。
  const previousClipboardImage = clipboard.readImage()
  // 写入前剪贴板里的图片。
  const restoreClipboard = (): void => {
    if (!previousClipboardImage.isEmpty()) clipboard.writeImage(previousClipboardImage)
    else if (previousClipboardText) clipboard.writeText(previousClipboardText)
    else clipboard.clear()
  }
  // 2×2 纯色图：尺寸小到 PNG 编码可以忽略，但走的是完整的读图与编码路径。
  clipboard.writeImage(nativeImage.createFromBitmap(Buffer.alloc(2 * 2 * 4, 0xff), { width: 2, height: 2 }))
  if (!clipboardHasImageFormat()) {
    restoreClipboard()
    return { passed: false, reason: 'clipboard-format-miss' }
  }
  scheduleShortcutClipboardInspection()
  // pending 是同步推出去的，等一帧渲染即可。
  await mainWindow.webContents.executeJavaScript('new Promise((resolve) => setTimeout(resolve, 120))')
  const loading = await mainWindow.webContents.executeJavaScript(`({
    loading: Boolean(document.querySelector('.search-image-chip.is-loading')),
    spinner: Boolean(document.querySelector('.search-image-loading-indicator')),
    busy: (document.querySelector('.search-field') || {}).getAttribute ? document.querySelector('.search-field').getAttribute('aria-busy') : null,
    placeholder: (document.querySelector('.search-box input') || {}).placeholder || ''
  })`) as { loading: boolean; spinner: boolean; busy: string | null; placeholder: string }
  // 候选要等窗口稳定延时加编码，轮询到它落地为止。
  const deadline = Date.now() + 3000
  // 本次等待候选的截止时间。
  let ready = { thumb: false, loading: true }
  while (Date.now() < deadline) {
    ready = await mainWindow.webContents.executeJavaScript(`({
      thumb: Boolean(document.querySelector('.search-image-chip-thumb')),
      loading: Boolean(document.querySelector('.search-image-chip.is-loading'))
    })`) as { thumb: boolean; loading: boolean }
    if (ready.thumb && !ready.loading) break
    await mainWindow.webContents.executeJavaScript('new Promise((resolve) => setTimeout(resolve, 100))')
  }
  // 收尾：Esc 关掉候选，并把剪贴板还原成烟测之前的样子。
  await mainWindow.webContents.executeJavaScript(`(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    return true
  })()`)
  restoreClipboard()

  return {
    passed: loading.loading && loading.spinner && loading.busy === 'true' && loading.placeholder === '正在读取图片...' && ready.thumb && !ready.loading,
    sawLoading: loading.loading,
    sawSpinner: loading.spinner,
    ariaBusy: loading.busy,
    placeholder: loading.placeholder,
    sawThumb: ready.thumb,
    loadingCleared: !ready.loading
  }
}
/**
 * 验证插件 API 的 isWindowActive：它必须如实反映「调用方那个窗口」的激活状态。
 *
 * 主窗体这条写不成固定期望值——烟测跑起来时它到底有没有焦点，取决于跑的人此刻手上在干什么。
 * 所以两边各算一次（渲染层问宿主、主进程当场算），跨在往返前后的任一结果上就算一致；
 * 另外再造一个隐藏窗口，它的答案必须是 false——这一条不依赖任何外部状态，是硬证据。
 */
async function runPluginActiveWindowSmoke(): Promise<Record<string, unknown>> {
  if (!mainWindow) return { passed: false, reason: 'no-window' }
  mainWindow.focus()
  // 往返之前主进程算出来的窗口激活状态。
  const expectedBefore = isMainWindowPresented() && mainWindow.isFocused() && !mainWindow.isMinimized()
  // 渲染层问宿主拿到的答案。
  const mainReported = await mainWindow.webContents.executeJavaScript('window.toolzen.isWindowActive()')
  // 往返之后主进程算出来的（焦点可能正好在这中间变了）。
  const expectedAfter = isMainWindowPresented() && mainWindow.isFocused() && !mainWindow.isMinimized()

  const hiddenWindow = new BrowserWindow({
    show: false,
    width: 360,
    height: 240,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // 取证用的隐藏窗口：用户看不见它，isWindowActive 必须是 false。
  let hiddenReported: unknown = null
  try {
    await hiddenWindow.loadURL('data:text/html,<html><body>window-active-smoke</body></html>')
    hiddenReported = await hiddenWindow.webContents.executeJavaScript('window.toolzen.isWindowActive()')
  } finally {
    if (!hiddenWindow.isDestroyed()) hiddenWindow.destroy()
  }
  return {
    passed: typeof mainReported === 'boolean'
      && (mainReported === expectedBefore || mainReported === expectedAfter)
      && hiddenReported === false,
    mainReported,
    expectedBefore,
    expectedAfter,
    hiddenReported
  }
}

/**
 * 验证插件全局快捷键这条链：注册、触发、非法与冲突写法的拒绝、窗口销毁回收，
 * 以及与应用快捷键录制流程的联动。
 *
 * 系统级热键没法在烟测里真按一下（按下去的是人），所以这里不惊动 Electron 的按键回调，
 * 直接调主进程的分发函数 dispatchPluginShortcut——热键真被按下之后要走的就是它。
 */
async function runPluginShortcutSmoke(): Promise<Record<string, unknown>> {
  if (!mainWindow) return { passed: false, reason: 'no-window' }
  const rendererWindow = mainWindow.webContents
  // 主窗体渲染层。
  const accelerator = 'CommandOrControl+Alt+Shift+F12'
  // 烟测用的组合键：三修饰键加 F12，跟应用自己的呼出键撞不上。
  const acceleratorKey = normalizePluginShortcut(accelerator)?.key || ''
  // 烟测组合键的归一化形式，用来在主进程侧直接定位登记项。
  const secondAccelerator = 'CommandOrControl+Alt+Shift+F11'
  // 第二个窗口自己那条组合键。
  const secondKey = normalizePluginShortcut(secondAccelerator)?.key || ''
  const contestedAccelerator = 'CommandOrControl+Alt+Shift+F10'
  // 用来验「被别的东西抢走」那条路径的组合键。
  const contestedKey = normalizePluginShortcut(contestedAccelerator)?.key || ''
  if (!acceleratorKey || !secondKey || !contestedKey) return { passed: false, reason: 'normalize-failed' }
  const settle = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
  // 让渲染层把这一轮 IPC 收完。
  const readHits = (): Promise<string[]> => rendererWindow.executeJavaScript('window.__pluginShortcutHits.slice()') as Promise<string[]>
  // 渲染层收到过的触发记录。
  const reported = await rendererWindow.executeJavaScript(`
    (async () => {
      window.__pluginShortcutHits = [];
      window.__pluginShortcutReleased = [];
      window.toolzen.onPluginShortcutTriggered((payload) => window.__pluginShortcutHits.push(payload.accelerator));
      window.toolzen.onPluginShortcutReleased((payload) => window.__pluginShortcutReleased.push(payload.accelerator));
      const first = await window.toolzen.registerPluginShortcut('${accelerator}');
      const again = await window.toolzen.registerPluginShortcut('${accelerator}');
      const alias = await window.toolzen.registerPluginShortcut('CmdOrCtrl+Alt+Shift+F12');
      const singleKey = await window.toolzen.registerPluginShortcut('F9');
      const malformed = await window.toolzen.registerPluginShortcut('Control+');
      const reserved = await window.toolzen.registerPluginShortcut('Alt+Space');
      return { first, again, alias, singleKey, malformed, reserved };
    })()
  `) as Record<string, { ok?: boolean; reason?: string } | undefined>
  const claimedOnSystem = globalShortcut.isRegistered(accelerator)
  // 组合键是不是真的进了系统。
  dispatchPluginShortcut(acceleratorKey)
  await settle()
  const hitsAfterTrigger = await readHits()
  // 触发一次之后渲染层收到的记录。
  suspendShortcutForRecording()
  const releasedToRecorder = !globalShortcut.isRegistered(accelerator)
  // 录制期间系统里还有没有这条组合键。
  dispatchPluginShortcut(acceleratorKey)
  await settle()
  const hitsWhileRecording = (await readHits()).length
  // 录制期间的分发不该再送到插件手里。
  resumeShortcutAfterRecording()
  const reclaimedAfterRecording = globalShortcut.isRegistered(accelerator)
  // 录制结束之后有没有补注册回来。
  const unregisteredFromApi = await rendererWindow.executeJavaScript(`window.toolzen.unregisterPluginShortcut('${accelerator}')`)
  // 插件自己注销这一条。
  dispatchPluginShortcut(acceleratorKey)
  await settle()
  const hitsAfterUnregister = (await readHits()).length
  const releasedFromSystem = !globalShortcut.isRegistered(accelerator)
  // 注销之后系统里是不是也没了。
  await rendererWindow.executeJavaScript(`window.toolzen.registerPluginShortcut('${accelerator}')`)
  const hiddenWindow = new BrowserWindow({
    show: false,
    width: 360,
    height: 240,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // 第二个注册方：用来验「同一组合键只有一个窗口占得住」和「窗口销毁即回收」。
  let secondWindow: Record<string, { ok?: boolean; reason?: string } | undefined> = {}
  // 第二个窗口两次注册的结果。
  try {
    await hiddenWindow.loadURL('data:text/html,<html><body>plugin-shortcut-smoke</body></html>')
    secondWindow = await hiddenWindow.webContents.executeJavaScript(`
      (async () => {
        const taken = await window.toolzen.registerPluginShortcut('${accelerator}');
        const own = await window.toolzen.registerPluginShortcut('${secondAccelerator}');
        return { taken, own };
      })()
    `) as typeof secondWindow
  } finally {
    if (!hiddenWindow.isDestroyed()) hiddenWindow.destroy()
  }
  const secondWindowClaimed = secondWindow.own?.ok === true
  // 第二个窗口自己那条有没有登记上。
  let ownerReleased = false
  // 窗口销毁之后它名下那条登记有没有跟着回收。
  for (let attempt = 0; attempt < 20 && !ownerReleased; attempt += 1) {
    ownerReleased = !pluginShortcuts.has(secondKey)
    if (!ownerReleased) await settle(50)
  }
  const siblingKept = pluginShortcuts.has(acceleratorKey)
  // 先注册的主窗体那条不该被第二个窗口的销毁波及。
  await rendererWindow.executeJavaScript(`window.toolzen.unregisterPluginShortcut('${accelerator}')`)

  // 组合键被别的东西抢走：重注册必然失败，宿主该撤掉登记并通知注册方。
  await rendererWindow.executeJavaScript(`window.toolzen.registerPluginShortcut('${contestedAccelerator}')`)
  const contested = pluginShortcuts.get(contestedKey)
  // 准备被抢走的那条登记。
  globalShortcut.unregister(contestedAccelerator)
  if (contested) contested.claimed = false
  const foreignClaim = globalShortcut.register(contestedAccelerator, () => undefined)
  // 外部回调有没有抢住这个组合键。
  reclaimPluginShortcuts()
  await settle()
  const releasedNotices = await rendererWindow.executeJavaScript('window.__pluginShortcutReleased.slice()') as string[]
  // 注册方收到的「快捷键已失效」通知。
  const contestedReleased = !pluginShortcuts.has(contestedKey)
  if (foreignClaim) globalShortcut.unregister(contestedAccelerator)

  const problems: string[] = []
  // 没通过的那几条。
  if (reported.first?.ok !== true) problems.push('first-register')
  if (reported.again?.ok !== true) problems.push('repeat-register')
  if (reported.alias?.reason !== 'duplicate') problems.push('alias-duplicate')
  if (reported.singleKey?.reason !== 'invalid') problems.push('single-key-invalid')
  if (reported.malformed?.reason !== 'invalid') problems.push('malformed-invalid')
  if (reported.reserved?.reason !== 'reserved') problems.push('reserved-accelerator')
  if (claimedOnSystem !== true) problems.push('system-claim')
  if (hitsAfterTrigger.length !== 1 || hitsAfterTrigger[0] !== accelerator) problems.push('dispatch-to-owner')
  if (releasedToRecorder !== true) problems.push('suspend-for-recording')
  if (hitsWhileRecording !== 1) problems.push('dispatch-while-recording')
  if (reclaimedAfterRecording !== true) problems.push('reclaim-after-recording')
  if (unregisteredFromApi !== true) problems.push('unregister-from-api')
  if (hitsAfterUnregister !== 1) problems.push('dispatch-after-unregister')
  if (releasedFromSystem !== true) problems.push('system-release')
  if (secondWindow.taken?.reason !== 'taken') problems.push('cross-window-taken')
  if (!secondWindowClaimed) problems.push('second-window-own')
  if (!ownerReleased) problems.push('owner-destroy-release')
  if (!siblingKept) problems.push('sibling-registration-lost')
  if (foreignClaim !== true) problems.push('contest-not-claimed')
  if (!contestedReleased) problems.push('contest-not-released')
  if (!releasedNotices.includes(contestedAccelerator)) problems.push('release-notice')
  return {
    passed: problems.length === 0,
    problems,
    accelerator,
    registered: reported.first,
    alias: reported.alias,
    singleKey: reported.singleKey,
    malformed: reported.malformed,
    reserved: reported.reserved,
    claimedOnSystem,
    hitsAfterTrigger,
    releasedToRecorder,
    hitsWhileRecording,
    reclaimedAfterRecording,
    unregisteredFromApi,
    hitsAfterUnregister,
    releasedFromSystem,
    secondWindow,
    ownerReleased,
    siblingKept,
    contestedReleased,
    releasedNotices
  }
}

/**
 * 验证插件工作区在内容变化前后保持固定窗口高度。
 */
async function runPluginFixedHeightSmoke(): Promise<{ passed: boolean; opened: boolean; initialHeight: number; changedHeight: number }> {
  if (!mainWindow) return { passed: false, opened: false, initialHeight: 0, changedHeight: 0 }
  const workArea = screen.getDisplayMatching(mainWindow.getBounds()).workArea
  // 主窗口所在屏幕的可用工作区。
  const availableMaximumHeight = getMainWindowAvailableMaximumHeight(workArea)
  // 与窗口缩放逻辑一致的实际可用高度上限。
  const expectedHeight = Math.min(640, availableMaximumHeight)
  // 插件工作区经过屏幕上限裁剪后的预期固定高度。
  const pluginState = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      // 渲染等待方法。
      /**
       * 等待插件工作区完成渲染并达到目标窗口高度。
       */
      const waitForPluginHeight = async (remainingAttempts = 30) => {
        if (document.querySelector('.encoding-workspace') && window.innerHeight === ${expectedHeight}) return;
        if (remainingAttempts <= 1) return;
        await wait(100);
        return waitForPluginHeight(remainingAttempts - 1);
      };
      // 插件工作区高度条件等待方法。
      const launcher = Array.from(document.querySelectorAll('.launcher-tile')).find((item) => item.textContent?.includes('Smoke Recent 1'));
      // 不新增最近记录的插件测试启动项。
      if (!launcher) return { opened: false, initialHeight: 0, changedHeight: 0 };
      launcher.click();
      await waitForPluginHeight();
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
      await waitForPluginHeight(10);
      const changedHeight = window.innerHeight;
      // 插件内容变化后的窗口高度。
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(260);
      return { opened, initialHeight, changedHeight };
    })()
  `) as { opened: boolean; initialHeight: number; changedHeight: number }
  // 插件固定高度烟测状态。
  return { ...pluginState, passed: pluginState.opened && pluginState.initialHeight === expectedHeight && pluginState.changedHeight === expectedHeight }
}

/**
 * 实测插件页的像素尺寸（供 scripts/measure-plugin-frame.mjs 取用）。
 *
 * 尺寸不该靠读 CSS 推断：宽度受 app-shell 的 184px 首列、媒体查询与插件页自身 padding 影响，
 * 高度由主进程按内容自适应、又被屏幕工作区上限裁剪。这几层任意一层改了纸面推算就失准。
 * 这里真进一次插件页，把窗口尺寸与插件容器的盒子一起量回来。
 */
async function measurePluginFrame(): Promise<Record<string, unknown>> {
  if (!mainWindow) return { ok: false, reason: '主窗口不存在' }
  const workArea = screen.getDisplayMatching(mainWindow.getBounds()).workArea
  // 主窗口所在屏幕的可用工作区。
  const availableMaximumHeight = getMainWindowAvailableMaximumHeight(workArea)
  // 高度上限（与窗口缩放逻辑一致）。
  const expectedHeight = Math.min(640, availableMaximumHeight)
  try {
    const measured = await mainWindow.webContents.executeJavaScript(`
      (async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        // 等插件页真正挂上并且窗口高度落地。
        const waitForPlugin = async (remaining = 40) => {
          if (document.querySelector('.plugin-page') && window.innerHeight === ${expectedHeight}) return;
          if (remaining <= 1) return;
          await wait(100);
          return waitForPlugin(remaining - 1);
        };
        /*
         * 走搜索框进插件——这是最稳的入口。
         *
         * 不去点启动器磁贴：那个列表的内容取决于别的烟测先跑了什么（"Smoke Recent 1" 是
         * 本地数据烟测塞进去的），依赖它会让这条测量在单独跑时直接失败。
         */
        const input = document.querySelector('.search-box input');
        if (!input) return { ok: false, reason: '找不到搜索框' };
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, '编码');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(900);
        const tiles = Array.from(document.querySelectorAll('.launcher-tile, .icon-result-tile'));
        const target = tiles.find((item) => (item.textContent || '').includes('编码助手')) || tiles[0];
        if (!target) return { ok: false, reason: '搜索结果里没有可打开的插件', tileCount: tiles.length };
        target.click();
        await waitForPlugin();
        // 量一个元素的外框尺寸。
        const box = (selector) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            width: Math.round(r.width * 100) / 100,
            height: Math.round(r.height * 100) / 100,
            left: Math.round(r.left * 100) / 100,
            top: Math.round(r.top * 100) / 100,
            paddingTop: cs.paddingTop,
            paddingRight: cs.paddingRight,
            paddingBottom: cs.paddingBottom,
            paddingLeft: cs.paddingLeft
          };
        };
        const result = {
          ok: true,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          devicePixelRatio: window.devicePixelRatio,
          shell: box('.app-shell'),
          workspace: box('.workspace.plugin-active') || box('.workspace'),
          frameBar: box('.plugin-frame-bar'),
          pluginPage: box('.plugin-page'),
          pluginHost: box('.remote-plugin-page-host') || box('.builtin-plugin-page-host') || box('.encoding-workspace')
        };
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(260);
        return result;
      })()
    `) as Record<string, unknown>
    const bounds = mainWindow.getBounds()
    // 窗口在主进程侧报的尺寸（DIP）。
    return {
      ...measured,
      windowBounds: bounds,
      workArea,
      expectedPluginHeight: expectedHeight,
      // 缩放比：125% 缩放下 innerWidth 会比 DIP 宽，判读时要用到。
      scaleFactor: screen.getDisplayMatching(bounds).scaleFactor
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 开机自启可执行路径判定的烟测（纯逻辑，不依赖真的跑在 Linux 上）。
 *
 * 这条判定只在 Linux 上才暴露错误，而 CI 的 Linux job 只负责打包、不跑这套桌面烟测，
 * 所以必须在纯函数这一层钉住：把 process.platform 当成入参，就能在 Windows / macOS 上
 * 验「Linux + AppImage」这条最要紧的分支。
 *
 * 要防的正是那个静默失效：AppImage 自挂载后 execPath 是 /tmp/.mount_xxx 下的临时路径，
 * 拿它写进 ~/.config/autostart/toolzen.desktop，下次开机那条路径早没了——
 * 用户看到「勾了开机启动却没生效」，而设置页读回来还是「已启用」。
 */
function runAutoLaunchPathSmoke(): Record<string, unknown> {
  const execPath = '/tmp/.mount_ToolZenAb12/usr/bin/toolzen'
  // AppImage 自挂载后的 execPath（临时挂载点）。
  const realAppImage = '/home/me/Applications/ToolZen-1.2.3-x86_64.AppImage'
  // 用户磁盘上那份真实文件。
  const cases: Array<{ label: string; input: { platform: string; appImagePath: string; execPath: string }; expected: string }> = [
    // 核心用例：Linux + AppImage，必须取 APPIMAGE。
    { label: 'linux-appimage', input: { platform: 'linux', appImagePath: realAppImage, execPath }, expected: realAppImage },
    // deb 安装（无 APPIMAGE）：execPath 就是真实路径，保持原样。
    { label: 'linux-deb', input: { platform: 'linux', appImagePath: '', execPath: '/opt/ToolZen/toolzen' }, expected: '/opt/ToolZen/toolzen' },
    // Linux 但 APPIMAGE 是相对路径：不可信，退回 execPath（相对路径写进 Exec= 会让启动项失效）。
    { label: 'linux-relative-appimage', input: { platform: 'linux', appImagePath: 'ToolZen.AppImage', execPath }, expected: execPath },
    // Linux 但 APPIMAGE 只有空白：同上。
    { label: 'linux-blank-appimage', input: { platform: 'linux', appImagePath: '   ', execPath }, expected: execPath },
    // Windows / macOS 上不该被 APPIMAGE 影响（那些平台上它本来也不会被设置）。
    { label: 'win32-ignores-appimage', input: { platform: 'win32', appImagePath: realAppImage, execPath: 'C:\\Program Files\\ToolZen\\ToolZen.exe' }, expected: 'C:\\Program Files\\ToolZen\\ToolZen.exe' },
    { label: 'darwin-ignores-appimage', input: { platform: 'darwin', appImagePath: realAppImage, execPath: '/Applications/ToolZen.app/Contents/MacOS/ToolZen' }, expected: '/Applications/ToolZen.app/Contents/MacOS/ToolZen' }
  ]
  const checks: Record<string, boolean> = {}
  // 逐项结果。
  const failed: string[] = []
  // 没通过的用例名。
  for (const item of cases) {
    const actual = resolveAutoLaunchExecutablePath(item.input)
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${item.expected}，实际 ${actual}）`)
  }
  return { passed: failed.length === 0, failed, checks }
}

/**
 * 验证「任务栏隐藏用的窗口类型」只在 Linux 上给值。
 *
 * 要防的是「Ubuntu 上主窗体与悬浮球又回到任务栏」那类回归。这条判定错一次的后果是
 * 界面症状而不是崩溃：X11 下 skipTaskbar 是空操作（Electron 的 SetSkipTaskbar 整段
 * 包在 IS_WIN 里），能聚焦的窗口就必然留在任务栏上。反过来，在 Windows 上多给一个
 * type 会顺手把主窗体从 Alt+Tab 里摘掉——那是另一处行为变更，也不该发生。
 *
 * 取值本身也是被钉住的一环：只有 utility 同时满足「带 SKIP_TASKBAR」和
 * 「_NET_WM_ALLOWED_ACTIONS 里留得住 _NET_WM_ACTION_MOVE」。直觉上的 toolbar 两条只占前一条，
 * 换过去主窗体标题栏就再也拖不动了（详见 resolveTaskbarHiddenWindowType 的注释）。
 */
function runTaskbarWindowTypeSmoke(): Record<string, unknown> {
  const cases: Array<{ label: string; platform: string; expected: string | undefined }> = [
    // 核心用例：Linux 必须给 utility —— 进不了任务栏，且窗口还拖得动。
    { label: 'linux->utility', platform: 'linux', expected: 'utility' },
    // 其它平台一律不给：Windows 靠 skipTaskbar 就够，给了反而会改掉 Alt+Tab 行为。
    { label: 'win32->undefined', platform: 'win32', expected: undefined },
    { label: 'darwin->undefined', platform: 'darwin', expected: undefined },
    // 未知平台也不插手。
    { label: 'freebsd->undefined', platform: 'freebsd', expected: undefined }
  ]
  const checks: Record<string, boolean> = {}
  // 逐项结果。
  const failed: string[] = []
  // 没通过的用例名。
  for (const item of cases) {
    const actual = resolveTaskbarHiddenWindowType(item.platform)
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${JSON.stringify(item.expected)}，实际 ${JSON.stringify(actual)}）`)
  }
  return { passed: failed.length === 0, failed, checks }
}

/**
 * 验证拖动坐标的取用规则。
 *
 * 要防的是「窗口拖不动」那类回归：主进程的 `screen.getCursorScreenPoint()` 在 XWayland 下会
 * 变陈旧，一旦拖动位移又只认它，主窗体与独立窗口就会一动不动——而悬浮球能拖（它自己算位移），
 * 症状因此看着像「只有悬浮球能拖」。规则是渲染层给了合法坐标就一律用它。
 */
function runDragCursorSmoke(): Record<string, unknown> {
  const fallback = readSystemCursorPoint()
  // 当前系统光标位置，用作回落基准。
  const cases: Array<{ label: string; input: unknown; expected: Electron.Point }> = [
    // 渲染层正常给坐标：必须原样采用，绝不能被陈旧的系统读数盖掉。
    { label: 'point-used', input: { x: 123, y: 456 }, expected: { x: 123, y: 456 } },
    { label: 'zero-point-used', input: { x: 0, y: 0 }, expected: { x: 0, y: 0 } },
    // 负数在双屏左侧布局下是合法的，也要照用。
    { label: 'negative-used', input: { x: -500, y: -20 }, expected: { x: -500, y: -20 } },
    // 给不出坐标 / 给了非法值就回落到系统读数，不能把窗口甩到屏幕外。
    { label: 'undefined-fallback', input: undefined, expected: fallback },
    { label: 'null-fallback', input: null, expected: fallback },
    { label: 'nan-fallback', input: { x: Number.NaN, y: 10 }, expected: fallback },
    { label: 'infinity-fallback', input: { x: Number.POSITIVE_INFINITY, y: 10 }, expected: fallback },
    { label: 'string-fallback', input: { x: '30', y: '40' }, expected: fallback }
  ]
  const checks: Record<string, boolean> = {}
  const failed: string[] = []
  for (const item of cases) {
    const actual = resolveDragCursor(item.input)
    const ok = actual.x === item.expected.x && actual.y === item.expected.y
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${JSON.stringify(item.expected)}，实际 ${JSON.stringify(actual)}）`)
  }
  return { passed: failed.length === 0, failed, checks }
}

/**
 * 验证 portal 全局快捷键的判定（纯逻辑，不连 D-Bus）。
 *
 * 要防的是「Ubuntu 上快捷键呼不出主窗体」那类回归：X11 后端下 `globalShortcut` 依赖 X11 焦点，
 * 而主窗体隐藏、悬浮球不可聚焦，等于没有窗口持焦，按键永远进不来
 * （`isRegistered()` 还照样返回 true，所以从状态上完全看不出来）。修法是把这条路径交给 portal。
 *
 * 这里钉住两件事：
 *   - **接管范围必须足够窄**：只在「Linux + Wayland 会话 + x11 后端」接管。
 *     多接管会撞掉 Electron 自己那份（原生 Wayland 后端本来就走 portal）；少接管则快捷键继续失灵。
 *   - **加速键必须能转成 portal 的写法**：转不出来的键要老实返回 null 去回落，
 *     绝不能送一个 portal 解析不了的串（那会把快捷键绑到别的东西上，或直接失败）。
 */
function runPortalShortcutSmoke(): Record<string, unknown> {
  // 该接管的基准：Wayland 会话里被重启到 x11 后端（正是悬浮球修复生效的那种运行环境）。
  const base = { platform: 'linux', ozonePlatform: 'x11', waylandSession: true }
  const scopeCases: Array<{ label: string; input: typeof base; expected: boolean }> = [
    { label: 'linux+wayland+x11->portal', input: base, expected: true },
    // 显式写成大写、带空格也要认（用户可能自己传 --ozone-platform=X11）。
    { label: 'ozone-uppercase', input: { ...base, ozonePlatform: 'X11 ' }, expected: true },
    // 真正的 X11 会话：XGrabKey 本来就正常，不该绕 portal。
    { label: 'native-x11-session->no', input: { ...base, waylandSession: false }, expected: false },
    // 原生 Wayland 后端：Electron 自己已走 portal，再接一份会撞键位。
    { label: 'wayland-backend->no', input: { ...base, ozonePlatform: 'wayland' }, expected: false },
    { label: 'ozone-empty->no', input: { ...base, ozonePlatform: '' }, expected: false },
    // 非 Linux 一律不接管。
    { label: 'win32->no', input: { ...base, platform: 'win32' }, expected: false },
    { label: 'darwin->no', input: { ...base, platform: 'darwin' }, expected: false }
  ]
  const checks: Record<string, boolean> = {}
  const failed: string[] = []
  for (const item of scopeCases) {
    const actual = shouldUsePortalShortcut(item.input)
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${item.expected}，实际 ${actual}）`)
  }
  // 加速键转换：左侧是 Electron 写法，右侧是期望的 portal 写法（null = 转不出来要回落）。
  const triggerCases: Array<{ label: string; input: string; expected: string | null }> = [
    // 默认快捷键，也是用户当前配的那个。
    { label: 'control+alt+space', input: 'Control+Alt+Space', expected: 'CTRL+ALT+space' },
    { label: 'commandorcontrol+space', input: 'CommandOrControl+Space', expected: 'CTRL+space' },
    { label: 'alt+space', input: 'Alt+Space', expected: 'ALT+space' },
    { label: 'super+shift+k', input: 'Super+Shift+K', expected: 'LOGO+SHIFT+k' },
    { label: 'control+alt+comma', input: 'Control+Alt+,', expected: 'CTRL+ALT+comma' },
    { label: 'function-key', input: 'Control+Alt+F5', expected: 'CTRL+ALT+F5' },
    // 键名大小写不敏感，输出统一成小写 keysym。
    { label: 'lowercase-input', input: 'control+alt+k', expected: 'CTRL+ALT+k' },
    // 重复修饰键只留一个，否则 portal 语法会重复。
    { label: 'duplicate-modifier', input: 'Control+Control+Alt+K', expected: 'CTRL+ALT+k' },
    // 以下都必须返回 null（回落），不能瞎猜。
    { label: 'no-modifier->null', input: 'Space', expected: null },
    { label: 'only-modifier->null', input: 'Control+Alt', expected: null },
    { label: 'two-keys->null', input: 'Control+A+B', expected: null },
    { label: 'empty->null', input: '', expected: null },
    // MediaPlayPause 之类没有对应 keysym，老实回落。
    { label: 'unknown-key->null', input: 'Control+Alt+MediaPlayPause', expected: null }
  ]
  for (const item of triggerCases) {
    const actual = toPortalTrigger(item.input)
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${JSON.stringify(item.expected)}，实际 ${JSON.stringify(actual)}）`)
  }
  /*
   * 与 GNOME 的两种写法互转。
   *
   * 这两个方向都要对，否则「改键自愈」会静默失效：
   *   - `portalTriggerFromGtk` 用来判断 GNOME **实际**给的键是不是我们要的（判错就永远发现不了改键没生效）；
   *   - `portalTriggerToGtk` 用来把我们想要的键写进 dconf（写错就把用户的键写坏）。
   * 右侧是 GNOME 在中文环境下真实回的 `trigger_description` 文本。
   */
  const gtkCases: Array<{ label: string; description: string; expected: string }> = [
    { label: 'gtk-control-alt-space', description: '按 <Control><Alt>space', expected: 'CTRL+ALT+space' },
    { label: 'gtk-control-space', description: '按 <Control>space', expected: 'CTRL+space' },
    { label: 'gtk-control-alt-k', description: '按 <Control><Alt>k', expected: 'CTRL+ALT+k' },
    // 英文环境（描述文本不同，但加速键部分一样）。
    { label: 'gtk-english-text', description: 'Press <Control><Alt>j', expected: 'CTRL+ALT+j' },
    { label: 'gtk-super-shift', description: 'Press <Super><Shift>k', expected: 'LOGO+SHIFT+k' },
    // 认不出来的一律返回空串（调用方据此跳过自愈，不要瞎写）。
    { label: 'gtk-no-accelerator', description: '按一下就行', expected: '' },
    { label: 'gtk-no-modifier', description: '按 space', expected: '' }
  ]
  for (const item of gtkCases) {
    const actual = portalTriggerFromGtk(item.description)
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${JSON.stringify(item.expected)}，实际 ${JSON.stringify(actual)}）`)
  }
  // 反方向：portal → GTK（写 dconf 用）。
  const toGtkCases: Array<{ label: string; trigger: string; expected: string }> = [
    { label: 'to-gtk-space', trigger: 'CTRL+ALT+space', expected: '<Control><Alt>space' },
    { label: 'to-gtk-single-mod', trigger: 'CTRL+space', expected: '<Control>space' },
    { label: 'to-gtk-super', trigger: 'LOGO+SHIFT+k', expected: '<Super><Shift>k' },
    { label: 'to-gtk-bad', trigger: 'space', expected: '' }
  ]
  for (const item of toGtkCases) {
    const actual = portalTriggerToGtk(item.trigger)
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${JSON.stringify(item.expected)}，实际 ${JSON.stringify(actual)}）`)
  }
  // 往返一致：我们写进 dconf 的写法，必须能被自己解析回原样（否则自愈会反复触发）。
  for (const trigger of ['CTRL+ALT+space', 'CTRL+space', 'LOGO+SHIFT+k', 'CTRL+ALT+F5']) {
    const roundTrip = portalTriggerFromGtk(portalTriggerToGtk(trigger))
    const ok = roundTrip === trigger
    checks[`roundtrip-${trigger}`] = ok
    if (!ok) failed.push(`往返 ${trigger}（写出去再解析回来得到 ${JSON.stringify(roundTrip)}）`)
  }
  /*
   * 「同一个组合键」的判定必须**与修饰键顺序无关**。
   *
   * 要防的是「改带多个修饰键的快捷键一律失败」那类回归：GNOME 会按自己的顺序回
   * `trigger_description`（实测请求 `ALT+SHIFT+space` 回 `SHIFT+ALT+space`），
   * 字面比较会把已经绑好的键判成不一致，重绑一次仍「不一致」，最后回滚用户的设置并报
   * 「重绑后 GNOME 仍给 SHIFT+ALT+space」——明明键是对的。
   */
  const sameTriggerCases: Array<{ label: string; left: string; right: string; expected: boolean }> = [
    { label: 'same-exact', left: 'CTRL+ALT+space', right: 'CTRL+ALT+space', expected: true },
    { label: 'same-reordered', left: 'SHIFT+ALT+space', right: 'ALT+SHIFT+space', expected: true },
    { label: 'same-reordered-3', left: 'SHIFT+CTRL+ALT+k', right: 'CTRL+ALT+SHIFT+k', expected: true },
    { label: 'different-key', left: 'CTRL+ALT+space', right: 'CTRL+ALT+k', expected: false },
    { label: 'different-modifier', left: 'CTRL+ALT+space', right: 'CTRL+SHIFT+space', expected: false },
    { label: 'subset-modifier', left: 'CTRL+space', right: 'CTRL+ALT+space', expected: false },
    { label: 'empty-vs-real', left: '', right: 'CTRL+ALT+space', expected: false }
  ]
  for (const item of sameTriggerCases) {
    const actual = isSamePortalTrigger(item.left, item.right)
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（isSamePortalTrigger(${JSON.stringify(item.left)}, ${JSON.stringify(item.right)}) 期望 ${item.expected}，实际 ${actual}）`)
  }
  return { passed: failed.length === 0, failed, checks }
}

/**
 * 验证「要不要重启到 X11」的判定（纯逻辑，不依赖真的跑在 Linux 上）。
 *
 * 要防的是「Ubuntu 上悬浮球不置顶 + 拖不动」那类回归。这条判定错一次的后果是
 * 整条交互链路静默失效（球看得见、点得动，就是不置顶、拖不走），
 * 而它只在 Linux 上才暴露——CI 的 Linux job 只打包、不跑这套桌面烟测。
 *
 * 同时也钉住几条**必须不重启**的边界，重启错了同样致命：
 *   - 用户在命令行显式指定过 → 尊重用户，不能抢；
 *   - 不是 Wayland 会话 → 白重启一次；
 *   - 没有 DISPLAY（纯 Wayland）→ 切过去连窗口都建不出来，比不置顶更糟；
 *   - 烟测模式 → relauncher 会把 stdout 接到 /dev/null，状态行再也读不到；
 *   - 开发态 → 重启后脱离 electron-vite，热重载失效。
 */
function runOzoneRelaunchSmoke(): Record<string, unknown> {
  // 一份「该重启」的基准输入，各用例只改其中一两项。
  const base = {
    platform: 'linux',
    display: ':0',
    sessionType: 'wayland',
    waylandDisplay: 'wayland-0',
    argv: ['/opt/ToolZen/toolzen'],
    appImagePath: '',
    execPath: '/opt/ToolZen/toolzen',
    packaged: true,
    smoke: false
  }
  const cases: Array<{ label: string; input: typeof base; expectArgs: string[] | null }> = [
    // 核心用例：Linux + Wayland 会话 + 有 X 服务 + 打包版 → 必须重启到 X11。
    { label: 'wayland+display->relaunch-x11', input: base, expectArgs: ['--ozone-platform=x11'] },
    // XDG_SESSION_TYPE 缺失时靠 WAYLAND_DISPLAY 兜底判成 Wayland。
    { label: 'sessionType-empty+waylandDisplay', input: { ...base, sessionType: '' }, expectArgs: ['--ozone-platform=x11'] },
    // 显式 x11 会话不折腾。
    { label: 'sessionType-x11->no', input: { ...base, sessionType: 'x11', waylandDisplay: '' }, expectArgs: null },
    // 没有 X 服务（纯 Wayland）：不能切，切了连窗口都建不出来。
    { label: 'no-display->no', input: { ...base, display: '' }, expectArgs: null },
    { label: 'blank-display->no', input: { ...base, display: '   ' }, expectArgs: null },
    // 用户显式指定过：一律不插手（包括显式要 wayland 的情况）。
    { label: 'argv-equals->no', input: { ...base, argv: ['/opt/ToolZen/toolzen', '--ozone-platform=x11'] }, expectArgs: null },
    { label: 'argv-space->no', input: { ...base, argv: ['/opt/ToolZen/toolzen', '--ozone-platform', 'x11'] }, expectArgs: null },
    { label: 'argv-wayland->no', input: { ...base, argv: ['/opt/ToolZen/toolzen', '--ozone-platform=wayland'] }, expectArgs: null },
    // 其它平台不插手。
    { label: 'win32->no', input: { ...base, platform: 'win32', display: '' }, expectArgs: null },
    { label: 'darwin->no', input: { ...base, platform: 'darwin' }, expectArgs: null },
    // 烟测与开发态都不重启（relauncher 会吞掉 stdout / 破坏热重载）。
    { label: 'smoke->no', input: { ...base, smoke: true }, expectArgs: null },
    { label: 'dev-unpackaged->no', input: { ...base, packaged: false }, expectArgs: null }
  ]
  const checks: Record<string, boolean> = {}
  // 逐项结果。
  const failed: string[] = []
  // 没通过的用例名。
  for (const item of cases) {
    const actual = resolveOzoneRelaunch(item.input)
    const actualArgs = actual ? actual.args : null
    const ok = JSON.stringify(actualArgs) === JSON.stringify(item.expectArgs)
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${JSON.stringify(item.expectArgs)}，实际 ${JSON.stringify(actualArgs)}）`)
  }
  /*
   * 原有参数必须原样保留：`--user-data-dir`、`--no-sandbox` 这类开关丢一个都可能让
   * 新实例行为不同（用户数据目录一变，等于换了个应用）。
   */
  const keepArgs = resolveOzoneRelaunch({
    ...base,
    argv: ['/opt/ToolZen/toolzen', '--no-sandbox', '--user-data-dir=/tmp/x']
  })
  const keepsOriginalArgs = JSON.stringify(keepArgs?.args) ===
    JSON.stringify(['--no-sandbox', '--user-data-dir=/tmp/x', '--ozone-platform=x11'])
  checks['keeps-original-args'] = keepsOriginalArgs
  if (!keepsOriginalArgs) failed.push(`原有参数没保留（实际 ${JSON.stringify(keepArgs?.args)}）`)
  /*
   * 重启后 argv 里就带上了 `--ozone-platform=x11`，判定必须就此收手——
   * 否则新实例又要重启，无限套娃。
   */
  const secondPass = resolveOzoneRelaunch({ ...base, argv: keepArgs?.args ? ['/opt/ToolZen/toolzen', ...keepArgs.args] : [] })
  const stopsAfterRelaunch = secondPass === null
  checks['no-infinite-relaunch'] = stopsAfterRelaunch
  if (!stopsAfterRelaunch) failed.push('重启后没有收手，会无限重启')
  /*
   * AppImage 必须用 APPIMAGE（真实文件路径），不能用 execPath——后者指向临时挂载点，
   * 而 relauncher 是等父进程退出后才拉起的，那时挂载点已经没了，重启必然失败。
   */
  const appImage = resolveOzoneRelaunch({
    ...base,
    appImagePath: '/home/alone/下载/ToolZen-0.0.34-x86_64.AppImage',
    execPath: '/tmp/.mount_ToolZenAbCd/toolzen'
  })
  const usesAppImagePath = appImage?.execPath === '/home/alone/下载/ToolZen-0.0.34-x86_64.AppImage'
  checks['appimage-uses-APPIMAGE'] = usesAppImagePath
  if (!usesAppImagePath) failed.push(`AppImage 没取 APPIMAGE（实际 ${JSON.stringify(appImage?.execPath)}）`)
  // APPIMAGE 是相对路径时不可信，退回 execPath。
  const appImageRelative = resolveOzoneRelaunch({ ...base, appImagePath: 'ToolZen.AppImage', execPath: '/opt/ToolZen/toolzen' })
  const fallsBackToExecPath = appImageRelative?.execPath === '/opt/ToolZen/toolzen'
  checks['appimage-relative-fallback'] = fallsBackToExecPath
  if (!fallsBackToExecPath) failed.push(`APPIMAGE 相对路径没退回 execPath（实际 ${JSON.stringify(appImageRelative?.execPath)}）`)
  return { passed: failed.length === 0, failed, checks }
}

/**
 * 验证「要不要在启动时预热屏幕捕获」的平台判定。
 *
 * 要防的是「Ubuntu 上每次启动都弹共享屏幕授权框」那类回归：Wayland 会话里
 * `desktopCapturer.getSources()` 每次调用都会经 xdg-desktop-portal 弹一次授权框，
 * 而启动预热对用户是净亏（他可能整场都不取色）。
 */
function runScreenCaptureWarmupSmoke(): Record<string, unknown> {
  const cases: Array<{ label: string; platform: string; expected: boolean }> = [
    // 核心用例：Linux 上不预热（Wayland 会弹框；X11 预热只省约 19ms，不值得冒判错的风险）。
    { label: 'linux->no-prewarm', platform: 'linux', expected: false },
    // Windows 走 DXGI/GDI，没有授权框，预热照旧。
    { label: 'win32->prewarm', platform: 'win32', expected: true },
    // macOS 由 scheduleStartupWarmups 单独延迟，这里不拦。
    { label: 'darwin->prewarm', platform: 'darwin', expected: true },
    // 未知平台按预热处理（与 Windows/macOS 同档，不影响 Linux 那条核心用例）。
    { label: 'freebsd->prewarm', platform: 'freebsd', expected: true }
  ]
  const checks: Record<string, boolean> = {}
  // 逐项结果。
  const failed: string[] = []
  // 没通过的用例名。
  for (const item of cases) {
    const actual = shouldPreWarmScreenCapture({ platform: item.platform })
    const ok = actual === item.expected
    checks[item.label] = ok
    if (!ok) failed.push(`${item.label}（期望 ${item.expected}，实际 ${actual}）`)
  }
  return { passed: failed.length === 0, failed, checks }
}

/**
 * 验证应用启动成功后主窗口自动隐藏。
 */
async function runApplicationLaunchHideSmoke(): Promise<boolean> {
  if (!mainWindow) return false
  showMainWindow()
  flushPendingShow()
  await launchApplicationAndHideWindow(async () => true)
  const hidden = !isMainWindowPresented()
  // 模拟应用启动后主窗口是否隐藏。
  showMainWindow()
  flushPendingShow()
  return hidden
}

/**
 * 等到主窗口的焦点保护彻底过期再去驱动失焦：显示窗口时会先武装一次保护，
 * 紧接着 mainWindowRevealDelayMs 那个补显定时器里又武装一次，
 * 所以真正的到期时间是「补显延迟 + 保护时长」，只等一个保护时长只剩 4ms 余量。
 * 机器一忙、多开一个窗口，那点余量就没了，handleMainWindowBlur 被保护挡掉，
 * 探针于是随机报「失焦压根没收窗」——余量必须留够。
 */
const smokeFocusGuardSettleMs = mainWindowRevealDelayMs + mainWindowFocusGuardMs + 40

/**
 * 验证窗口失焦隐藏后一次快捷键即可重新呼出。
 */
async function runWindowRecallAfterBlurSmoke(): Promise<boolean> {
  if (!mainWindow) return false
  showMainWindow()
  flushPendingShow()
  await new Promise((resolve) => setTimeout(resolve, smokeFocusGuardSettleMs))
  handleMainWindowBlur()
  const hiddenAfterBlur = !isMainWindowPresented()
  // 主窗口失焦后是否隐藏。
  toggleWindow()
  flushPendingShow()
  return hiddenAfterBlur && isMainWindowPresented()
}

/**
 * 验证托盘图标单击的呼出、收起，以及失焦刚收窗那一下不会原地弹回来。
 *
 * 驱动的是 handleTrayClick 本身，不是真去点系统托盘（自动化点不到那一块）。所以这里兜住的是
 * 处理器的判断逻辑，不含操作系统把 blur 与 click 派发到一起的那个先后——那一段只能手点。
 * 好在两种先后都落到同一个结果：click 先到就由 toggleWindow 收起，blur 先到就由宽限吞掉这一下。
 *
 * blurClickIgnored 前面串了一个 hiddenByBlur 自检：失焦那一步要是压根没收窗，
 * 「窗口仍然是隐藏的」就成了废话，这一位必须跟着假掉。
 */
async function runTrayClickToggleSmoke(): Promise<{ shown: boolean; hidden: boolean; hiddenByBlur: boolean; blurClickIgnored: boolean; passed: boolean }> {
  const failed = { shown: false, hidden: false, hiddenByBlur: false, blurClickIgnored: false, passed: false }
  // 主窗口缺失时的失败态。
  if (!mainWindow) return failed
  // 先收干净并等过宽限期，摆出「窗口早就藏着」的常态。
  hideMainWindow()
  await new Promise((resolve) => setTimeout(resolve, trayClickBlurGraceMs + 20))
  handleTrayClick()
  flushPendingShow()
  const shown = isMainWindowPresented()
  // 单击是否把窗口呼了出来。
  await new Promise((resolve) => setTimeout(resolve, smokeFocusGuardSettleMs))
  handleTrayClick()
  const hidden = !isMainWindowPresented()
  // 再单击一次是否收起。
  showMainWindow()
  flushPendingShow()
  await new Promise((resolve) => setTimeout(resolve, smokeFocusGuardSettleMs))
  handleMainWindowBlur()
  const hiddenByBlur = !isMainWindowPresented()
  // 自检：失焦这一步是否真收了窗。
  handleTrayClick()
  flushPendingShow()
  const blurClickIgnored = hiddenByBlur && !isMainWindowPresented()
  // 失焦刚收窗之后的那一下单击是否被当成「收起」而吞掉。
  showMainWindow()
  flushPendingShow()
  return { shown, hidden, hiddenByBlur, blurClickIgnored, passed: shown && hidden && blurClickIgnored }
}

/**
 * 验证悬浮球：圆的、图标真画上去了、单击呼出主窗体、拖不到屏幕外面去、隐藏之后还能再打开。
 *
 * 驱动的是 begin/endFloatBallDrag 这对处理器，不是真去点那颗球（自动化点不到）。
 * 自动化跑的时候光标压根不动，所以 endFloatBallDrag 里的位移必然为零、这一下必然被判成单击——
 * 正好把「单击」这条路测了；真拖动那条只能手拖，落位逻辑另由 clampFloatBallPosition 单独钉住。
 *
 * iconLoaded / dotVisible 读的是页面里的实际渲染结果（图片解出了宽度、红点真的 display:block），
 * 不是主进程手里那个 data URL：图标路径打包后错位、内联页面被 CSP 拦掉这类问题，
 * 只看主进程那一侧是永远发现不了的，页面上就是一个空白圆。
 * 红点算进 passed 是因为冒烟环境在模块加载时就固定播了一个可用版本
 * （seedSmokeApplicationUpdate，早于建窗），页面拉状态时那面必然已经是 true。
 *
 * logoCoverage 量的是 logo 实际占可见圆的比例，图标自带的透明边也算进去：
 * 重新导出图标时很容易带回一圈透明边，那时 CSS 里的百分比就管不住实际留白，白圈会悄悄变厚。
 *
 * hoverFits 量的是「悬停放大之后连投影一起还留在窗口里」。窗口边缘就是硬裁剪线，
 * 圆一旦贴着窗口画，放大时四条边先被切平，用户看到的就是个八边形——这一位专门钉住这件事。
 *
 * clickShownWindow 前面串了 hiddenBeforeClick 自检：单击之前窗口要是本来就开着，
 * 「单击之后窗口是开着的」就成了废话，这一位必须跟着假掉。
 *
 * trayLabelFollowsState 查的是托盘那条文案两面都会翻：球开着显示「隐藏悬浮球」、收起来显示「显示悬浮球」。
 * 两面一起查是必须的——只查一面，把文案写死成那一个字符串也能过。
 *
 * autoStartPersisted 走的是数据文件的写读往返，钉住 normalizeSettings 那张白名单：
 * 新设置漏登记的话读回来就没了，界面上勾了、当场还生效，重启之后静悄悄弹回默认值。
 */
async function runFloatBallSmoke(): Promise<{
  visible: boolean
  round: boolean
  iconLoaded: boolean
  logoCoverage: number
  dotVisible: boolean
  hoverFits: boolean
  hiddenBeforeClick: boolean
  clickShownWindow: boolean
  offscreenClamped: boolean
  snappedToEdge: boolean
  menuFocusHandoff: boolean
  menuKeepsTaskbarClean: boolean
  floatBallTypeIsSticky: boolean
  menuOffersRestart: boolean
  menuRestartRelaunches: boolean
  hiddenByMenu: boolean
  restoredByTray: boolean
  trayLabelFollowsState: boolean
  autoStartPersisted: boolean
  passed: boolean
}> {
  const failed = { visible: false, round: false, iconLoaded: false, logoCoverage: 0, dotVisible: false, hoverFits: false, hiddenBeforeClick: false, clickShownWindow: false, offscreenClamped: false, snappedToEdge: false, menuFocusHandoff: false, menuKeepsTaskbarClean: false, floatBallTypeIsSticky: false, menuOffersRestart: false, menuRestartRelaunches: false, hiddenByMenu: false, restoredByTray: false, trayLabelFollowsState: false, autoStartPersisted: false, passed: false }
  // 悬浮球或主窗口缺失时的失败态。
  if (!floatBallWindow || floatBallWindow.isDestroyed() || !mainWindow) return failed
  const ballWindow = floatBallWindow
  // 本轮受测的悬浮球窗口。
  const bounds = ballWindow.getBounds()
  // 悬浮球窗口边界。
  const visible = ballWindow.isVisible()
  // 悬浮球是否真的显示出来了。
  const round = bounds.width === bounds.height && Math.abs(bounds.width - FLOAT_BALL_SIZE) <= 2
  // 宽高相等才可能是个圆（圆角是页面画的，窗口本身必须是正方形）——这一条是真正的判据。
  // 边长不能要求严格等于 FLOAT_BALL_SIZE：Chromium 的 DIP↔物理换算是「包住取整」，而且作用在整个
  // 矩形上而不只是尺寸。缩放 175%、球停在 x=1515 时，1515×1.75=2651.25，左边界向下取整、右边界
  // 向上取整，物理宽度成了 106，回到 DIP 就是 61。落点的小数部分决定这 1px，非整数缩放下任何
  // 坐标都不保证凑出 60，所以按主窗口边界那条断言的成例给 ±2 的容差。
  const shadowReach = FLOAT_BALL_SHADOW_OFFSET_Y + FLOAT_BALL_SHADOW_BLUR
  // 投影向下画出去的最远距离（向上少偏移那一点，两侧就是模糊半径）。
  const measureScript = `(() => {
    const ball = document.getElementById('ball');
    ball.style.transform = 'scale(${FLOAT_BALL_HOVER_SCALE})';
    const box = ball.getBoundingClientRect();
    const fits = box.left >= ${FLOAT_BALL_SHADOW_BLUR}
      && box.top >= ${FLOAT_BALL_SHADOW_BLUR - FLOAT_BALL_SHADOW_OFFSET_Y}
      && window.innerWidth - box.right >= ${FLOAT_BALL_SHADOW_BLUR}
      && window.innerHeight - box.bottom >= ${shadowReach};
    ball.style.transform = '';
    return {
      icon: document.getElementById('logo').naturalWidth > 0,
      dot: getComputedStyle(document.getElementById('dot')).display === 'block',
      fits
    };
  })()`
  // 页面里量一遍：悬停放大之后的圆连投影一起，必须还留在窗口里面。
  const painted = await ballWindow.webContents.executeJavaScript(measureScript)
    .catch(() => ({ icon: false, dot: false, fits: false })) as { icon: boolean; dot: boolean; fits: boolean }
  // 页面里的实际渲染结果。
  const contentsId = ballWindow.webContents.id
  // 悬浮球 webContents 标识（IPC 处理器按它认人）。

  hideMainWindow()
  await new Promise((resolve) => setTimeout(resolve, smokeFocusGuardSettleMs))
  const hiddenBeforeClick = !isMainWindowPresented()
  // 自检：单击之前主窗体确实是藏着的。
  beginFloatBallDrag(contentsId)
  endFloatBallDrag(contentsId)
  flushPendingShow()
  const clickShownWindow = hiddenBeforeClick && isMainWindowPresented()
  // 单击悬浮球是否把主窗体呼了出来。

  const workArea = screen.getDisplayNearestPoint({ x: bounds.x + FLOAT_BALL_SIZE / 2, y: bounds.y + FLOAT_BALL_SIZE / 2 }).workArea
  // 悬浮球所在显示器的工作区。
  const rescued = clampFloatBallPosition({ x: workArea.x - 5000, y: workArea.y - 5000 })
  // 把一个远在屏幕外的坐标夹回来之后的落点。
  const rescuedArea = screen.getDisplayNearestPoint({ x: rescued.x + FLOAT_BALL_SIZE / 2, y: rescued.y + FLOAT_BALL_SIZE / 2 }).workArea
  // 落点最后归属的那块屏幕的工作区。得按落点重新问一次，不能拿球原来那块屏幕来比：
  // clampFloatBallPosition 是按「离哪块屏最近」收人的，球停在副屏时，往左上偏 5000 像素的那个点
  // 离主屏更近，于是被夹进主屏——用副屏的工作区去量主屏里的坐标，量出来必然不合格。
  const movedIntoView = rescued.x > workArea.x - 5000 && rescued.y > workArea.y - 5000
  // 自检：这一夹确实把点挪动了，而不是原样放行。
  const offscreenClamped = movedIntoView
    && rescued.x >= rescuedArea.x && rescued.y >= rescuedArea.y
    && rescued.x + FLOAT_BALL_SIZE <= rescuedArea.x + rescuedArea.width
    && rescued.y + FLOAT_BALL_SIZE <= rescuedArea.y + rescuedArea.height
  // 拖到屏幕外面的球必须被拉回某块屏幕的工作区，否则就点不着也拖不回来了。
  const snappedToEdge = clampFloatBallPosition({ x: workArea.x + 5, y: workArea.y + 200 }).x === workArea.x
  // 松手时离左边缘足够近是否吸了过去（可见圆自己还隔着那圈透明边，不会真贴上屏幕）。

  // 右键菜单弹着的时候，球必须临时变成可聚焦的：原生菜单是靠「拥有它的窗口失焦」来取消的，
  // 而球平时是 focusable: false，于是菜单弹出来之后点应用外面任何地方都不算数，一直挂在屏幕上
  // （用户报的就是这个）。这里量的是那一让一还——让出去时球可聚焦、同时按住了「失焦不隐藏」；
  // 菜单关掉之后两样都归位。
  showMainWindow()
  await new Promise((resolve) => setTimeout(resolve, smokeFocusGuardSettleMs))
  // 等过焦点保护窗口再往下走：保护期内 handleMainWindowBlur 直接返回，
  // 不等的话下面那条「失焦了也没藏」是保护挡的，跟锁没关系，等于什么都没量。
  const lockBaseline = windowVisibilityLockCount
  // 弹菜单之前的活动锁数量。
  const focusableBeforeMenu = ballWindow.isFocusable()
  const skipTaskbarCalls: boolean[] = []
  // 这一轮里 setSkipTaskbar 收到的实参。Electron 没有「现在在不在任务栏上」的 getter，
  // 按钮到底删没删只能从有没有补这一刀上反推，所以照 relaunch/quit 那套换成记账的桩。
  const originalSetSkipTaskbar = ballWindow.setSkipTaskbar
  ballWindow.setSkipTaskbar = (skip: boolean) => {
    skipTaskbarCalls.push(skip)
    originalSetSkipTaskbar.call(ballWindow, skip)
  }
  const menu = showFloatBallMenu(contentsId)
  // 本轮弹出的右键菜单（拿回来是为了能在这儿把它关掉，不留一个挂在屏幕上的菜单）。
  const focusableDuringMenu = Boolean(menu) && !focusableBeforeMenu && ballWindow.isFocusable()
  // 菜单弹着时球是可聚焦的——这一条成立，点应用外面才取消得掉菜单。
  const heldDuringMenu = windowVisibilityLockCount === lockBaseline + 1
  // 借焦点的同时按住了「失焦不隐藏」那把挡板。
  handleMainWindowBlur()
  const mainStayedDuringMenu = isMainWindowPresented()
  // 借焦点这一下会让开着的主窗体失焦，但不该因此把主窗体自动藏起来：
  // 用户是在球上点了右键，不是要收起窗口。
  menu?.closePopup(ballWindow)
  await new Promise((resolve) => setTimeout(resolve, smokeFocusGuardSettleMs))
  ballWindow.setSkipTaskbar = originalSetSkipTaskbar
  const menuFocusHandoff = focusableDuringMenu && heldDuringMenu && mainStayedDuringMenu
    && !ballWindow.isFocusable() && windowVisibilityLockCount === lockBaseline
  // 关掉之后两样都得还回去：球重新变成不可聚焦（否则单击球就会让主窗体失焦自动隐藏，
  // 球从此呼不出窗口），锁也得回到弹之前的数量（漏一把等于失焦隐藏彻底失效）。
  const menuKeepsTaskbarClean = skipTaskbarCalls.length > 0 && skipTaskbarCalls.every((skip) => skip)
  // 菜单收场时还得把任务栏按钮再删一次。借焦点那一下动了窗口扩展样式又激活了窗口，
  // shell 会当场给球补一个任务栏按钮；建窗时的 type 是拦它的正主，这一刀是兜底。
  // 两道都没有的话，右键一次任务栏上就多一个图标，菜单关了它也不走。
  const floatBallTypeIsSticky = resolveFloatBallWindowType('win32') === 'toolbar'
    && Boolean(resolveFloatBallWindowType('linux'))
  // 悬浮球建窗时那个 type 必须是「打持久样式位」的那一档。
  // 这一条是上面两句的前提：光有兜底那一刀不够——它是 ITaskbarList::DeleteTab，只摘一次；
  // 真正让 shell 从此不考虑这个窗口的是 WS_EX_TOOLWINDOW（Windows 传 'toolbar' 才有，
  // 实测 type: undefined 拿不到这个位）。曾经这里传的是 undefined，
  // 症状就是「右键一次，任务栏上冒出应用图标，菜单关了也不走」。

  const floatBallMenuLabels = buildFloatBallMenuTemplate()
    .map((item) => item.label || '')
    .filter((label): label is string => Boolean(label))
  // 悬浮球右键菜单文案。
  const menuOffersRestart = floatBallMenuLabels.includes('重新启动') && trayMenuLabels.includes('重新启动')
  // 球和托盘两处都得有「重新启动」这一条。

  // 「重新启动」得是真的重启进程，不是把渲染层刷一遍——两者在界面上几乎看不出区别，
  // 曾经就是后者。真按下去这个进程当场就没了，所以把 relaunch/quit 换成记账的桩，
  // 只看它到底喊了什么、顺序对不对：relaunch 只是登记「等我退了再启动」，
  // 后面必须紧跟 quit，反过来或者少一半都不是重启。刷渲染层则一声都不会喊。
  const restartCalls: string[] = []
  // 菜单里那条「重新启动」实际喊出来的调用顺序。
  const originalRelaunch = app.relaunch
  const originalQuit = app.quit
  app.relaunch = () => {
    restartCalls.push('relaunch')
  }
  app.quit = () => {
    restartCalls.push('quit')
  }
  try {
    for (const template of [buildFloatBallMenuTemplate(), buildTrayMenuTemplate()]) {
      const restartItem = template.find((item) => item.label === '重新启动')
      // 这一条的 click。回调本身不看参数（菜单项与窗口引用都不用），所以直接当无参函数调。
      ;(restartItem?.click as unknown as (() => void) | undefined)?.()
    }
  } finally {
    app.relaunch = originalRelaunch
    app.quit = originalQuit
  }
  const menuRestartRelaunches = restartCalls.join(',') === 'relaunch,quit,relaunch,quit'
  // 两处各喊一遍 relaunch + quit。

  setFloatBallEnabled(false)
  const hiddenByMenu = floatBallWindow === null
  // 右键「隐藏悬浮球」是否真把球收掉了。
  const trayLabelWhenHidden = trayMenuLabels.includes('显示悬浮球') && !trayMenuLabels.includes('隐藏悬浮球')
  // 球收起来之后，托盘那条得变成「显示悬浮球」。
  setFloatBallEnabled(true)
  const restoredByTray = Boolean(floatBallWindow && !floatBallWindow.isDestroyed())
  // 托盘菜单那条是否还能把球找回来（否则「隐藏悬浮球」就是个单向门）。
  const trayLabelWhenShown = trayMenuLabels.includes('隐藏悬浮球') && !trayMenuLabels.includes('显示悬浮球')
  // 球开着的时候反过来，得是「隐藏悬浮球」。
  const trayLabelFollowsState = trayLabelWhenHidden && trayLabelWhenShown
  // 两面都对上才算翻面：只查一面的话，文案写死成任意一个都能骗过去。

  const stored = readData()
  // 当前应用数据（冒烟跑在隔离的数据文件上，改了不影响真实配置）。
  const flippedAutoStart = !stored.settings.floatBallAutoStart
  writeData({ ...stored, settings: { ...stored.settings, floatBallAutoStart: flippedAutoStart } })
  const autoStartPersisted = readData().settings.floatBallAutoStart === flippedAutoStart
  // 「启动时打开悬浮球」能不能存下来。normalizeSettings 是一张白名单，
  // 漏登记的字段读回来就被悄悄丢掉：界面上勾了、当场也生效，重启之后却弹回默认值。
  writeData(stored)

  return {
    visible,
    round,
    iconLoaded: Boolean(painted?.icon),
    logoCoverage: measureFloatBallLogoCoverage(),
    dotVisible: Boolean(painted?.dot),
    hoverFits: Boolean(painted?.fits),
    hiddenBeforeClick,
    clickShownWindow,
    offscreenClamped,
    snappedToEdge,
    menuFocusHandoff,
    menuKeepsTaskbarClean,
    floatBallTypeIsSticky,
    menuOffersRestart,
    menuRestartRelaunches,
    hiddenByMenu,
    restoredByTray,
    trayLabelFollowsState,
    autoStartPersisted,
    passed: visible && round && Boolean(painted?.icon) && Boolean(painted?.dot) && Boolean(painted?.fits) && clickShownWindow && offscreenClamped && snappedToEdge && menuFocusHandoff && menuKeepsTaskbarClean && floatBallTypeIsSticky && menuOffersRestart && menuRestartRelaunches && hiddenByMenu && restoredByTray && trayLabelFollowsState && autoStartPersisted
  }
}

/**
 * 验证原生文件对话框打开期间失焦不会隐藏主窗口。
 */
async function runNativeDialogVisibilitySmoke(): Promise<boolean> {
  if (!mainWindow) return false
  showMainWindow()
  const remainedVisible = await runWithVisibleNativeDialog(async () => {
    handleMainWindowBlur()
    return isMainWindowPresented()
  })
  // 模拟文件对话框触发失焦后主窗口是否仍然显示。
  return remainedVisible && isMainWindowPresented()
}

/**
 * 验证数据还原期间失焦不会隐藏主窗口。
 */
function runRestoreVisibilitySmoke(): boolean {
  if (!mainWindow) return false
  showMainWindow()
  acquireMainWindowVisibilityLock()
  handleMainWindowBlur()
  const remainedVisible = isMainWindowPresented()
  // 模拟还原期间失焦后的主窗口可见状态。
  releaseMainWindowVisibilityLock()
  return remainedVisible && isMainWindowPresented()
}

/**
 * 验证检查更新与确认框开着期间失焦不会隐藏主窗口。
 */
function runUpdateDialogVisibilitySmoke(): boolean {
  if (!mainWindow) return false
  showMainWindow()
  const baseline = windowVisibilityLockCount
  // 声明之前的活动锁数量。
  setApplicationUpdateVisibilityHold(true)
  setApplicationUpdateVisibilityHold(true)
  const singleSlot = windowVisibilityLockCount === baseline + 1
  // 重复声明是否仍只占一个槽位；渲染层每次状态变化都会推一遍，累加就等于漏锁。
  handleMainWindowBlur()
  const remainedVisible = isMainWindowPresented()
  // 模拟确认框开着时失焦后的主窗口可见状态。
  setApplicationUpdateVisibilityHold(false)
  return singleSlot && remainedVisible && windowVisibilityLockCount === baseline && isMainWindowPresented()
}

/**
 * 验证本地账号、剪贴板和日志数据持久化。
 */
async function runLocalDataSmoke(): Promise<boolean> {
  const originalData = readData()
  // 桌面烟测启动时的完整本地数据快照。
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
  const malformedBackupPath = join(dirname(getDataPath()), 'malformed-backup-smoke.json')
  // 集合字段类型损坏的备份烟测文件路径。
  const manifestPayload: PluginManifest = { name: 'Local Smoke Plugin', code: 'local_smoke_plugin', description: 'Local smoke plugin', keywords: ['local', 'smoke'], entry: 'index.html', version: '1.0.0', author: 'smoke', permissions: ['clipboard:read', 'file:open'], config: { autoCopy: true } }
  // 本地插件烟测清单。
  const existingRecentLaunchers = originalData.recentLaunchers
  // 运行态界面烟测预置的最近启动记录。
  const nextData: AppData = {
    ...structuredClone(defaultData),
    users: [smokeUser],
    currentUserId: smokeUser.id,
    logs: [],
    recentLaunchers: existingRecentLaunchers,
    // serverToken 必须给。readData 见到「有 currentUserId 却没有令牌」就判定未认证，
    // normalizeUnauthenticatedPluginState 会把非内置插件连带清掉——下面那条本地插件断言
    // 于是永远红，而且红的原因跟它想测的持久化毫无关系。
    settings: { ...defaultSettings, maxSearchHistory: 2, serverToken: 'local-smoke-token' }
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
  addSearchHistoryRecord(nextData, { keyword: 'first', resultType: '应用', title: 'First', description: 'First history' })
  addSearchHistoryRecord(nextData, { keyword: 'second', resultType: '应用', title: 'Second', description: 'Second history' })
  addSearchHistoryRecord(nextData, { keyword: 'third', resultType: '应用', title: 'Third', description: 'Third history' })
  writeData(nextData)
  const serializedData = readFileSync(getDataPath(), 'utf-8')
  // 已持久化数据文本。
  const restoredData = readData()
  // 恢复后的本地数据。
  if (/"passwordHash"|"salt"/.test(serializedData)) throw new Error('local account credentials leaked into local data')
  if (restoredData.users[0]?.nickname !== 'Local Smoke Updated') throw new Error('local profile update was not persisted')
  if (restoredData.searchHistory.length !== 2) throw new Error('search history max setting was not respected')
  if (restoredData.searchHistory.some((item) => item.keyword === 'first')) throw new Error('old search history was not trimmed')
  const restoredPlugin = restoredData.plugins.find((plugin) => plugin.code === localPlugin.code)
  // 恢复后的本地插件。
  if (!restoredPlugin || restoredPlugin.pluginType !== 'local') throw new Error('local plugin manifest was not persisted')
  if (!restoredPlugin.permissions?.includes('clipboard:read') || !restoredPlugin.permissions.includes('file:open')) throw new Error('local plugin permissions were not persisted')
  if (restoredPlugin.config?.theme !== 'compact') throw new Error('local plugin config was not persisted')
  if (!restoredData.logs.some((item) => item.type === 'plugin' && item.target === localPlugin.code)) throw new Error('local plugin trust operation log was not persisted')
  if (!restoredData.logs.some((item) => item.type === 'auth')) throw new Error('local operation log was not persisted')
  exportDataToPath(backupPath)
  const backupData = JSON.parse(readFileSync(backupPath, 'utf-8')) as AppData
  // 导出的备份数据。
  if (!backupData.plugins.some((item) => item.code === localPlugin.code)) throw new Error('exported backup is missing local plugin')
  // 本地插件不在默认插件里，清空后不会被 readData 的默认合并补回来，正好当备份还原的探针。
  writeData({ ...restoredData, plugins: [] })
  const importedData = await importDataFromPath(backupPath)
  // 导入后的本地数据。
  if (!importedData.plugins.some((item) => item.code === localPlugin.code)) throw new Error('imported backup did not restore local plugin')
  const zipBackupArchive = await createWebDavBackupArchive(backupData, 'local-smoke')
  // 本地导入烟测使用的 ZIP 备份。
  writeFileSync(zipBackupPath, zipBackupArchive)
  writeData({ ...importedData, plugins: [] })
  const importedZipData = await importDataFromPath(zipBackupPath)
  // 从 ZIP 文件导入后的本地数据。
  if (!importedZipData.plugins.some((item) => item.code === localPlugin.code)) throw new Error('imported ZIP backup did not restore local plugin')
  writeFileSync(invalidBackupPath, JSON.stringify({ invalid: true }), 'utf-8')
  let invalidBackupRejected = false
  // 非法备份是否被拒绝。
  try {
    await importDataFromPath(invalidBackupPath)
  } catch {
    invalidBackupRejected = true
  }
  if (!invalidBackupRejected) throw new Error('invalid backup was not rejected')
  const dataBeforeMalformedImport = readFileSync(getDataPath(), 'utf-8')
  // 尝试导入结构损坏备份前的完整本地数据文本。
  writeFileSync(malformedBackupPath, JSON.stringify({ plugins: [], settings: {}, searchHistory: {} }), 'utf-8')
  let malformedBackupRejected = false
  // 集合字段类型损坏的备份是否在写盘前被拒绝。
  try {
    await importDataFromPath(malformedBackupPath)
  } catch {
    malformedBackupRejected = true
  }
  if (!malformedBackupRejected) throw new Error('malformed backup was not rejected')
  if (readFileSync(getDataPath(), 'utf-8') !== dataBeforeMalformedImport) throw new Error('malformed backup overwrote local data before validation failed')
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
  writeData(originalData)
  // 恢复后续渲染烟测依赖的账号、设置、插件和最近记录。
  return true
}

/**
 * 本地数据烟测恢复快照后重载渲染层，避免界面保留烟测过程中的瞬时数据。
 */
async function reloadRendererAfterLocalDataSmoke(): Promise<void> {
  if (!mainWindow) return
  const webContents = mainWindow.webContents
  // 当前主窗口渲染进程。
  await new Promise<void>((resolvePromise) => {
    webContents.once('did-finish-load', resolvePromise)
    webContents.reload()
  })
  await webContents.executeJavaScript('new Promise((resolve) => setTimeout(resolve, 300))')
}

/**
 * 验证取色面板那条全局快捷键：登记、录制期让位与录完回收、被占用/保留/非法写法，
 * 以及取到颜色之后的复制收尾。
 *
 * 系统级热键没法在烟测里真按一下（按下去的是人），所以这里验的是「登记这条链」和热键按下之后
 * 要走的那半截（finishColorPickerShortcutPick）——中间那半截会拉起全屏取色浮层，要人点，跑不了。
 */
async function runColorPickerShortcutSmoke(): Promise<Record<string, unknown>> {
  const problems: string[] = []
  // 这一轮验出来的问题。
  const accelerator = 'Control+Alt+Shift+F7'
  // 主用例的组合键，跟应用自己的呼出键撞不上。
  const contestedAccelerator = 'Control+Alt+Shift+F6'
  // 用来验「被别的应用占着」的组合键。
  const originalShortcut = readData().settings.colorPickerShortcut
  // 烟测前的取色快捷键，结束时原样还回去。
  const writeShortcut = (value: string): void => {
    const data = readData()
    data.settings.colorPickerShortcut = value
    writeData(data)
  }
  try {
    // ---- 正常登记 ----
    writeShortcut(accelerator)
    registerShortcut()
    const registeredOnSystem = globalShortcut.isRegistered(accelerator)
    // 组合键是不是真的进了系统。
    const acceptedProblem = getColorPickerShortcutProblem(accelerator)
    // 能登记上时不该报问题。
    if (!registeredOnSystem || acceptedProblem) problems.push('取色快捷键没有登记成功：' + JSON.stringify({ registeredOnSystem, acceptedProblem }))

    // ---- 录制应用快捷键期间让位，录完回收 ----
    suspendShortcutForRecording()
    const releasedForRecording = !globalShortcut.isRegistered(accelerator)
    // 录制期间系统里还有没有这条组合键。
    resumeShortcutAfterRecording()
    const reclaimedAfterRecording = globalShortcut.isRegistered(accelerator)
    // 录制结束之后有没有补登记回来。
    if (!releasedForRecording || !reclaimedAfterRecording) problems.push('录制期间没有让位或录完没有回收：' + JSON.stringify({ releasedForRecording, reclaimedAfterRecording }))

    // ---- 取到颜色之后的收尾 ----
    const copiedHex = '#3B82F6'
    const copied = finishColorPickerShortcutPick(copiedHex)
    // 收尾有没有真的复制。
    const clipboardText = clipboard.readText()
    if (!copied || clipboardText !== copiedHex) problems.push('取到颜色之后没有复制到剪贴板：' + JSON.stringify({ copied, clipboardText }))

    // ---- 保留写法：应用呼出键与窗口系统菜单 ----
    const reservedKeys = [readData().settings.shortcut, windowSystemMenuShortcut]
    // 宿主自己占着的组合键。
    const reservedProblems = reservedKeys.map((shortcut) => getColorPickerShortcutProblem(shortcut))
    // 这几条被当成保留键了吗。
    if (reservedProblems.some((problem) => problem !== 'reserved')) problems.push('宿主自己的快捷键没有被当成保留键：' + JSON.stringify({ reservedKeys, reservedProblems }))

    // ---- 非法写法 ----
    const invalidProblems = ['F8', 'Control+', 'Foo+K', ''].map((value) => (value ? getColorPickerShortcutProblem(value) : 'empty'))
    // 写不成 Accelerator 的写法。
    if (invalidProblems.slice(0, 3).some((problem) => problem !== 'invalid')) problems.push('非法写法没有被挡掉：' + JSON.stringify(invalidProblems))

    // ---- 被别的应用占着 ----
    try {
      globalShortcut.register(contestedAccelerator, () => undefined)
    } catch {
      // 这一步占不上就说明这条组合键本来就被别的应用拿着，下面照样能验。
    }
    writeShortcut(contestedAccelerator)
    const contestedState = registerColorPickerShortcut()
    // 让位给别的东西之后再登记的结果。
    const contestedRejected = contestedState.ok === false && contestedState.reason === 'taken' && !colorPickerShortcutRegistered
    if (!contestedRejected) problems.push('组合键被占用时没有如实报 taken：' + JSON.stringify(contestedState))
    try {
      globalShortcut.unregister(contestedAccelerator)
    } catch {
      // 已经掉了就算了。
    }

    // ---- 清空之后真的注销 ----
    writeShortcut('')
    registerShortcut()
    const releasedAfterClear = !globalShortcut.isRegistered(accelerator)
    // 清空设置之后系统里还有没有这条组合键。
    if (!releasedAfterClear) problems.push('清空取色快捷键之后系统里还留着登记')

    return {
      passed: problems.length === 0,
      problems,
      accelerator,
      registeredOnSystem,
      releasedForRecording,
      reclaimedAfterRecording,
      copiedHex,
      clipboardText,
      reservedProblems,
      invalidProblems,
      contestedState,
      releasedAfterClear
    }
  } finally {
    writeShortcut(originalShortcut)
    registerShortcut()
  }
}

/**
 * 插件文件能力的主进程烟测：解析、授权集合、扫描与批量重命名的判定全部走一遍真文件系统。
 *
 * 剪贴板那一段会真起一次 PowerShell 并改写系统剪贴板（跑完把用户原来的内容还原），所以默认不跑；
 * 需要时用 TOOLZEN_SMOKE_CLIPBOARD_FILES=1 打开。
 */
async function runPluginFileApiSmoke(): Promise<Record<string, unknown>> {
  // 烟测自己的临时目录（下面那一层带中文，顺带验证非 ASCII 路径）。
  const root = mkdtempSync(join(tmpdir(), 'toolzen-file-smoke-'))
  // 主用例目录。
  const docsDir = join(root, '报告')
  // 主用例目录下的子目录。
  const nestedDir = join(docsDir, '子目录')
  // 另一个目录：用来验证跨目录与未授权。
  const otherDir = join(root, '别处')
  // 主用例文件。
  const aTxt = join(docsDir, 'a.txt')
  // 第二个用例文件。
  const bJpg = join(docsDir, 'b.jpg')
  // 子目录里的文件。
  const cTxt = join(nestedDir, 'c.txt')
  // 别处目录里的文件。
  const dTxt = join(otherDir, 'd.txt')
  // 不存在的路径。
  const missing = join(root, '不存在.txt')
  try {
    for (const dir of [docsDir, nestedDir, otherDir]) mkdirSync(dir, { recursive: true })
    writeFileSync(aTxt, 'alpha')
    writeFileSync(bJpg, 'beta')
    writeFileSync(cTxt, 'gamma')
    writeFileSync(dTxt, 'delta')

    // ---- 1. uri-list 解析：中文与空格的百分号编码、盘符、注释行、GNOME 的 copy 行 ----
    // 剪贴板里那一段 uri-list 文本。
    const uriList = parseClipboardFileUriList('# 注释\r\ncopy\r\nfile:///C:/%E6%8A%A5%E5%91%8A/a%20b.txt\r\nhttps://toolzen.top\r\n')
    // 期望的本地路径：Windows 去掉前导斜杠并把 / 换成反斜杠，其它平台保留 /C:/ 前缀。
    const expectedUriPath = process.platform === 'win32' ? 'C:\\报告\\a b.txt' : '/C:/报告/a b.txt'
    const urlChecks = {
      parsed: uriList.length === 1 && uriList[0] === expectedUriPath,
      ignoresNonFile: clipboardFileUrlToPath('https://toolzen.top') === '',
      unc: clipboardFileUrlToPath('file://server/share/x.txt') === (process.platform === 'win32' ? '\\\\server\\share\\x.txt' : '//server/share/x.txt')
    }

    // ---- 2. glob：* 不跨分隔符、? 单字符、** 跨分隔符、正则元字符要当成字面量 ----
    const globChecks = {
      star: globToRegExp('*.txt').test('a.txt') && !globToRegExp('*.txt').test('a.txt.bak'),
      question: globToRegExp('a?c.txt').test('abc.txt') && !globToRegExp('a?c.txt').test('a/c.txt'),
      doubleStar: globToRegExp('**/*.txt').test('子目录/c.txt'),
      meta: globToRegExp('a+b.txt').test('a+b.txt') && !globToRegExp('a+b.txt').test('aab.txt')
    }

    // ---- 3. scan：目录展开、includeDirectories、递归、match、元数据、limit、缺失进 errors ----
    // 扫一层目录：只回文件。
    const scanDir = scanPluginFiles({ paths: [docsDir] })
    // 递归扫描目录。
    const scanRecursive = scanPluginFiles({ paths: [docsDir], options: { recursive: true } })
    // 递归扫描出来的条目名（排序后比较）。
    const scanNames = scanRecursive.entries.map((entry) => entry.name).sort()
    // 显式要目录时的扫描结果。
    const scanWithDirs = scanPluginFiles({ paths: [docsDir], options: { includeDirectories: true } })
    // 带目录的条目名（排序后比较）。
    const scanWithDirNames = scanWithDirs.entries.map((entry) => entry.name).sort()
    // 只留 .txt 的递归扫描结果。
    const scanMatched = scanPluginFiles({ paths: [docsDir], options: { recursive: true, match: '*.txt' } }).entries.map((entry) => entry.name).sort()
    // 不存在路径的扫描结果。
    const scanMissing = scanPluginFiles({ paths: [missing] })
    // limit=1 的扫描结果。
    const scanLimited = scanPluginFiles({ paths: [docsDir], options: { recursive: true, limit: 1 } })
    // 一个存在的加一个不存在的：验证逐条独立。
    const scanPartial = scanPluginFiles({ paths: [aTxt, missing] })
    // a.txt 那一条元数据。
    const scanSize = scanRecursive.entries.find((entry) => entry.name === 'a.txt')
    // 子目录那一条元数据（要显式带上目录）。
    const scanNestedDir = scanWithDirs.entries.find((entry) => entry.name === '子目录')
    const scanChecks = {
      // 扫一个目录默认只回它的下一级文件，目录自身与子目录都不进来。
      dirSelf: scanDir.ok === true && scanDir.entries.length === 2 && scanDir.entries.every((entry) => entry.isDirectory === false),
      // 递归展开成三项（子目录里的 c.txt 也进来，目录自身仍不单列）。
      recursiveNames: scanNames.join(',') === 'a.txt,b.jpg,c.txt',
      // includeDirectories 时才出现目录条目。
      includeDirectories: scanWithDirNames.join(',') === 'a.txt,b.jpg,子目录',
      // match 只留 .txt。
      matched: scanMatched.join(',') === 'a.txt,c.txt',
      // 文件给真实大小、修改时间与创建时间，并带上父目录。
      size: scanSize?.exists === true && scanSize.size === 5 && scanSize.isDirectory === false && scanSize.modifiedAt > 0 && scanSize.createdAt > 0 && scanSize.directory === docsDir,
      // 主名与扩展名拆开。
      parts: scanSize?.stem === 'a' && scanSize.extension === '.txt' && scanSize.hidden === false,
      // 目录条目给零大小与空扩展名。
      dirZero: scanNestedDir?.isDirectory === true && scanNestedDir.size === 0 && scanNestedDir.extension === '',
      // 缺失路径进 errors（ENOENT），不抛错、也不产生条目。
      missing: scanMissing.ok === true && scanMissing.entries.length === 0 && scanMissing.errors.some((item) => item.code === 'ENOENT'),
      // limit 生效并标 truncated。
      limit: scanLimited.entries.length === 1 && scanLimited.truncated === true,
      // 一批里一好一坏：好的照常进条目，坏的进 errors（file:exists 用的是同一套存在性判断）。
      parallel: scanPartial.entries.length === 1 && scanPartial.entries[0].name === 'a.txt' && scanPartial.errors.length === 1 && scanPartial.errors[0].code === 'ENOENT'
    }

    // ---- 4. 授权集合：只收绝对路径、重复不收、目录覆盖其下的文件与子目录 ----
    // 授权之前的状态。
    const grantedBefore = isPluginPathGranted(aTxt)
    // 相对路径应当被拒。
    const grantedRelative = grantPluginFilePaths(['relative/a.txt'])
    // 第一次授权目录。
    const grantedFirst = grantPluginFilePaths([docsDir])
    // 重复授权同一个目录。
    const grantedAgain = grantPluginFilePaths([docsDir])
    const grantChecks = {
      initial: grantedBefore === false,
      rejectsRelative: grantedRelative.length === 0,
      granted: grantedFirst.length === 1,
      // 重复登记不再收。
      duplicate: grantedAgain.length === 0,
      // 目录下的文件与子目录都算在授权范围内。
      descendant: isPluginPathGranted(aTxt) && isPluginPathGranted(cTxt),
      // 别处目录还没授权。
      outside: isPluginPathGranted(dTxt) === false
    }

    // ---- 5. rename：dryRun、逐项原因、冲突策略、真跑与撤销、批量隔离、上限 ----
    // 本次要改成的目标路径。
    const dryRunTarget = join(docsDir, 'a2.txt')
    // 只预检的结果。
    const dryRunResult = renamePluginFiles({ items: [{ from: aTxt, to: dryRunTarget }], dryRun: true })
    // 预检之后源文件必须还在原地（后面还会被改名，证据得这会儿取）。
    const dryRunKeptSource = existsSync(aTxt) && !existsSync(dryRunTarget)
    // 源未授权的结果。
    const notGrantedResult = renamePluginFiles({ items: [{ from: dTxt, to: join(otherDir, 'd2.txt') }] })
    // 目标跨目录且未授权的结果。
    const crossDirResult = renamePluginFiles({ items: [{ from: aTxt, to: join(otherDir, 'a3.txt') }] })
    // 源与目标同一个路径的结果。
    const samePathResult = renamePluginFiles({ items: [{ from: aTxt, to: aTxt }] })
    // 目标给相对路径的结果。
    const invalidResult = renamePluginFiles({ items: [{ from: aTxt, to: 'relative.txt' }] })
    // 源不存在的结果。
    const missingResult = renamePluginFiles({ items: [{ from: missing, to: join(docsDir, 'x.txt') }] })
    // 把目录搬进它自己里面的结果。
    const intoSelfResult = renamePluginFiles({ items: [{ from: docsDir, to: join(nestedDir, 'x') }] })
    writeFileSync(dryRunTarget, 'occupied')
    // 目标已存在、默认策略的结果。
    const conflictError = renamePluginFiles({ items: [{ from: aTxt, to: dryRunTarget }] })
    // 判失败这一刻目标内容与源文件都不能被动过。
    const conflictEvidence = { target: readFileSync(dryRunTarget, 'utf8'), sourceAlive: existsSync(aTxt) }
    // 目标已存在、skip 策略的结果。
    const conflictSkip = renamePluginFiles({ items: [{ from: aTxt, to: dryRunTarget }], onConflict: 'skip' })
    // 目标是个目录、覆盖策略的结果。
    const directoryTarget = renamePluginFiles({ items: [{ from: aTxt, to: nestedDir }], onConflict: 'overwrite' })
    // 覆盖用的目标文件。
    const overwriteTarget = join(docsDir, 'b2.jpg')
    writeFileSync(overwriteTarget, 'occupied')
    // 真覆盖一个已存在的文件。
    const overwriteResult = renamePluginFiles({ items: [{ from: bJpg, to: overwriteTarget }], allowOverwrite: true })
    // 覆盖之后目标文件里的内容。
    const overwriteContent = readFileSync(overwriteTarget, 'utf8')
    rmSync(dryRunTarget, { force: true })
    // 真跑一次的改名结果。
    const appliedResult = renamePluginFiles({ items: [{ from: aTxt, to: dryRunTarget }] })
    // 真跑完这一刻的落地状态（撤销之后就看不到了）。
    const appliedState = { target: existsSync(dryRunTarget), source: existsSync(aTxt) }
    // 用 applied 反过来撤销的结果。
    const undoResult = renamePluginFiles({ items: appliedResult.applied.map((item) => ({ from: item.to, to: item.from })) })
    // 撤销之后的落地状态。
    const undoState = { source: existsSync(aTxt), target: existsSync(dryRunTarget) }
    // 一批里一项失败一项成功：失败不影响别人。
    const batchResult = renamePluginFiles({ items: [{ from: missing, to: join(docsDir, 'nope.txt') }, { from: cTxt, to: join(nestedDir, 'c2.txt') }] })
    // 超过 5000 项是否直接抛错。
    let overLimitThrew = false
    try {
      renamePluginFiles({ items: new Array(pluginFileRenameMaxItems + 1).fill({ from: aTxt, to: aTxt }) })
    } catch {
      overLimitThrew = true
    }
    // continueOnError: false：第一项就失败时，后面的项连结果都不再产生。
    const stopResult = renamePluginFiles({ items: [{ from: missing, to: join(docsDir, 'never.txt') }, { from: cTxt, to: join(nestedDir, 'never.txt') }], continueOnError: false })
    const renameChecks = {
      dryRun: dryRunResult.dryRun === true && dryRunResult.items[0]?.status === 'planned' && dryRunResult.applied.length === 0 && dryRunKeptSource,
      notGranted: notGrantedResult.items[0]?.status === 'failed' && notGrantedResult.items[0]?.reason === 'not-granted',
      crossDirectory: crossDirResult.items[0]?.reason === 'cross-directory',
      samePath: samePathResult.items[0]?.status === 'skipped' && samePathResult.items[0]?.reason === 'same-path',
      invalid: invalidResult.items[0]?.reason === 'invalid',
      missing: missingResult.items[0]?.reason === 'missing',
      intoSelf: intoSelfResult.items[0]?.reason === 'invalid',
      // 默认策略下目标已存在就判失败，而且原文件与目标都不能被动过。
      conflictError: conflictError.items[0]?.reason === 'target-exists' && conflictEvidence.target === 'occupied' && conflictEvidence.sourceAlive,
      conflictSkip: conflictSkip.items[0]?.status === 'skipped' && conflictSkip.items[0]?.reason === 'target-exists',
      // 覆盖一个目录要拒绝。
      directoryTarget: directoryTarget.items[0]?.reason === 'target-directory',
      overwrite: overwriteResult.items[0]?.status === 'applied' && overwriteContent === 'beta',
      applied: appliedResult.items[0]?.status === 'applied' && appliedResult.applied.length === 1 && appliedState.target && !appliedState.source,
      undo: undoResult.items[0]?.status === 'applied' && undoState.source && !undoState.target,
      batch: batchResult.items[0]?.status === 'failed' && batchResult.items[1]?.status === 'applied' && existsSync(join(nestedDir, 'c2.txt')),
      overLimit: overLimitThrew,
      // 契约字段：预检与落盘都逐项 ok，撤销用的 applied 与成功数一致。
      contractShape: dryRunResult.ok === true && dryRunResult.results.length === 1 && dryRunResult.results[0].ok === true && dryRunResult.succeeded === 1 && dryRunResult.failed === 0,
      // 被拒的重命名要给出契约错误码（未授权 → ENOT_ALLOWED）。
      contractCode: notGrantedResult.results[0]?.ok === false && notGrantedResult.results[0]?.code === 'ENOT_ALLOWED',
      // 目标已存在 → EEXIST；同目录同名 → 直接算 ok（空操作）。
      contractConflict: conflictError.results[0]?.code === 'EEXIST',
      appliedMatches: appliedResult.ok === true && appliedResult.succeeded === 1 && appliedResult.applied.length === 1,
      // continueOnError: false 时第二项不再处理（只回一条失败结果）。
      stopOnError: stopResult.ok === false && stopResult.failed === 1 && stopResult.items.length === 1 && stopResult.results.length === 1
    }

    // ---- 6. 调试插件的清单声明：识别规则与功能点指令必须挂进插件记录 ----
    // 一个假的插件目录，只为一轮登记用。
    const devDir = join(root, '调试插件')
    mkdirSync(devDir, { recursive: true })
    // 能过入口校验的假入口。
    writeFileSync(join(devDir, 'index.js'), 'export default {}\n')
    writeFileSync(join(devDir, 'manifest.json'), JSON.stringify({
      code: 'smoke_file_plugin',
      name: '烟测文件插件',
      version: '1.0.0',
      entry: 'index.js',
      permissions: ['clipboard:read', 'file:read', 'file:write'],
      clipboardRules: [
        { name: '剪贴板文件', pattern: '剪贴板里复制的文件', example: '复制几个文件后唤出', action: '批量重命名', matchType: 'file' },
        { name: '类型写错', pattern: 'p', example: 'e', action: 'a', matchType: 'folder' },
        { name: '少正则', pattern: 'p', example: 'e', action: 'a', matchType: 'regex' }
      ],
      features: [{ name: '批量重命名', description: '演示', code: 'main', cmds: ['重命名', { type: 'file' }, { type: 'nope' }] }]
    }, null, 2))
    // 跑之前真实的调试插件根目录；跑完还回去，别把运行期那套映射留在临时目录上。
    let realDevRoots: [string, string][] | null = null
    try {
      realDevRoots = (readData().devPlugins || []).map((record) => [record.code, record.directory] as [string, string])
    } catch {
      realDevRoots = null
    }
    // 这条登记的解析结果。
    const devRecord = buildDevPluginRecord(devDir)
    // 只喂给 applyDevPlugins 需要的那两个字段。
    const devData = { plugins: [], devPlugins: [devRecord] } as unknown as AppData
    applyDevPlugins(devData)
    if (realDevRoots) setDevPluginRoots(realDevRoots)
    // 同步进插件列表之后的记录。
    const devPlugin = devData.plugins.find((plugin) => plugin.code === 'smoke_file_plugin')
    const devChecks = {
      ruleKept: (devPlugin?.clipboardRules || []).some((rule) => rule.matchType === 'file'),
      badMatchTypeDropped: (devPlugin?.clipboardRules || []).every((rule) => String(rule.matchType) !== 'folder'),
      regexWithoutPatternDropped: (devPlugin?.clipboardRules || []).every((rule) => !(rule.matchType === 'regex' && !rule.regex)),
      featureKept: (devPlugin?.features || []).some((feature) => (feature.cmds || []).some((cmd) => typeof cmd === 'object' && cmd !== null && cmd.type === 'file')),
      unknownCmdDropped: (devPlugin?.features || []).every((feature) => (feature.cmds || []).every((cmd) => typeof cmd === 'string' || String((cmd as { type?: unknown }).type) !== 'nope')),
      permissionsKept: (devPlugin?.permissions || []).includes('file:write')
    }

    // ---- 7. 剪贴板真读（默认跳过，见函数注释）----
    // 'skipped' / true / 失败原因。
    let clipboardRead: unknown = 'skipped'
    // 自己写的 holder 有没有报错（环境碰不到剪贴板时它会报「剪贴板文件操作失败」）。
    let clipboardHolderFailed = false
    if (process.env.TOOLZEN_SMOKE_CLIPBOARD_FILES === '1' && process.platform === 'win32') {
      // 跑之前用户剪贴板里的内容，跑完还原。
      const previousText = clipboard.readText()
      // 写入前剪贴板里的图片。
      const previousImage = clipboard.readImage()
      // 先看剪贴板里是不是本来就有文件：有就直接用用户这一份，别去动它。
      const existing = await readClipboardFilePaths(true)
      if (existing.length) {
        clipboardRead = clipboardHasFileDrop() ? true : 'hasDrop=false（剪贴板里有 ' + existing.length + ' 个文件）'
      } else {
        // 剪贴板测试专用的两个文件：前面的用例已经把 bJpg 改名挪走了，不能借用。
        const clipA = join(docsDir, '剪贴板 a.txt')
        // 剪贴板测试里的第二个文件（中文名 + 空格）。
        const clipB = join(docsDir, '剪贴板 b.jpg')
        writeFileSync(clipA, 'clip-a')
        writeFileSync(clipB, 'clip-b')
        // 占着剪贴板不放的 PowerShell：Set-Clipboard 之后继续抽消息，Windows 才答得上延迟渲染请求。
        const holderScript = 'Add-Type -AssemblyName System.Windows.Forms; Set-Clipboard -Path @("' + clipA + '","' + clipB + '"); for ($i = 0; $i -lt 400; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 25 }'
        const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', holderScript], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
        // holder 的报错原文：环境碰不到剪贴板时靠它区分「读不了」和「真读错了」。
        let holderError = ''
        holder.stderr?.on('data', (chunk) => { holderError += chunk.toString() })
        try {
          await new Promise((done) => setTimeout(done, 3000))
          // 宿主这一侧读出来的剪贴板文件。
          const readBack = await readClipboardFilePaths(true)
          const hasDrop = clipboardHasFileDrop()
          const matched = readBack.length === 2 && readBack.some((path) => isSamePluginPath(path, clipA)) && readBack.some((path) => isSamePluginPath(path, clipB))
          // 两边都读不到就是这台机器/这个进程碰不到剪贴板（无交互窗口站），只记证据不算失败。
          if (!hasDrop && !readBack.length) {
            clipboardHolderFailed = Boolean(holderError.trim())
            clipboardRead = clipboardHolderFailed
              ? 'unavailable（这个进程碰不到剪贴板：holder 写入时就失败了）'
              : 'unavailable（holder 写进去了，但读回来是空的）'
          }
          else clipboardRead = matched && hasDrop ? true : 'read=' + JSON.stringify(readBack) + ' hasDrop=' + hasDrop
        } finally {
          // holder 是 PowerShell，同样要走进程树收尾：烟测里它就是被超时打断的那一类。
          killProcessTree(holder)
          if (!previousImage.isEmpty()) clipboard.writeImage(previousImage)
          else if (previousText) clipboard.writeText(previousText)
          else clipboard.clear()
        }
      }
    }

    // ---- 8. 按偏移读内容 / 续写落盘 / 二维码 / 网卡地址 / 组播报文 ----
    /*
     * 这一段覆盖 3 级新增能力里**判定逻辑**那部分。它们都是纯函数或只碰临时目录，
     * 不需要真实网卡或用户交互，所以能在这里稳定复现。
     */
    // 读写用例文件：8 个已知字节，便于验证「从中间写不会抹掉前面」。
    const ioPath = join(docsDir, 'io.bin')
    writeFileSync(ioPath, 'ABCDEFGH')
    // 读整份。
    const readAll = await readPluginFileContent({ path: ioPath })
    // 从偏移 3 读 2 个字节。
    const readMiddle = await readPluginFileContent({ path: ioPath, offset: 3, length: 2 })
    // 偏移刚好等于文件长度：应当是空块 + eof。
    const readAtEnd = await readPluginFileContent({ path: ioPath, offset: 8 })
    // 偏移超出文件长度：同样空块 + eof，不能报错。
    const readBeyondEnd = await readPluginFileContent({ path: ioPath, offset: 999 })
    // 未授权路径（别处目录还没被授权）。
    const readNotGranted = await readPluginFileContent({ path: dTxt })
    // 相对路径。
    const readRelative = await readPluginFileContent({ path: 'relative.bin' })
    // 目录。
    const readDirectory = await readPluginFileContent({ path: docsDir })
    // 不存在的文件。
    const readMissingFile = await readPluginFileContent({ path: join(docsDir, '没有这个.bin') })
    // 非法偏移。
    const readBadOffset = await readPluginFileContent({ path: ioPath, offset: -1 })
    /** 把 ArrayBuffer 解成字符串，便于比对内容。 */
    const decodeRead = (result: PluginFileReadResult): string => (result.data ? Buffer.from(result.data).toString('utf8') : '')
    const readChecks = {
      // 整份读：内容一致、size 正确、eof 为真。
      whole: readAll.ok === true && decodeRead(readAll) === 'ABCDEFGH' && readAll.size === 8 && readAll.eof === true,
      // 中间读：offset 3 + length 2 精确切到第 4-5 个字节（DE），且还没到末尾。
      middle: readMiddle.ok === true && decodeRead(readMiddle) === 'DE' && readMiddle.size === 8 && readMiddle.eof === false,
      // 偏移等于长度：空块 + eof，不是错误。
      atEnd: readAtEnd.ok === true && (readAtEnd.data?.byteLength || 0) === 0 && readAtEnd.eof === true,
      // 偏移超过长度：同样空块 + eof。
      beyondEnd: readBeyondEnd.ok === true && (readBeyondEnd.data?.byteLength || 0) === 0 && readBeyondEnd.eof === true,
      // 未授权：必须拒绝，而不是把内容交出去。
      notGranted: readNotGranted.ok === false && readNotGranted.code === 'not-granted',
      invalid: readRelative.ok === false && readRelative.code === 'invalid',
      directory: readDirectory.ok === false && readDirectory.code === 'EISDIR',
      missing: readMissingFile.ok === false && readMissingFile.code === 'ENOENT',
      badOffset: readBadOffset.ok === false && readBadOffset.code === 'invalid'
    }

    // 续写：先写 4 个字节，再从偏移 4 续 4 个；前面的内容必须还在。
    const offsetPath = join(docsDir, 'offset.bin')
    const writeHead = await writePluginFileContent({ path: offsetPath, data: Buffer.from('1234') })
    const writeTail = await writePluginFileContent({ path: offsetPath, data: Buffer.from('5678'), offset: 4 })
    // 续写之后的完整内容。
    const offsetContent = readFileSync(offsetPath, 'utf8')
    // 再从偏移 0 整份覆盖：老语义要截断，不能留下上一次的尾巴。
    const writeOverwrite = await writePluginFileContent({ path: offsetPath, data: Buffer.from('XY') })
    // 覆盖之后的长度与内容。
    const overwrittenContent = readFileSync(offsetPath, 'utf8')
    // 续写时显式要求截断：写 2 个字节 + truncate，文件应当被截到 4。
    writeFileSync(offsetPath, 'LONGCONTENT')
    const writeTruncate = await writePluginFileContent({ path: offsetPath, data: Buffer.from('ZZ'), offset: 2, truncate: true })
    // 截断之后的长度与内容。
    const truncatedLength = readFileSync(offsetPath).length
    const truncatedContent = readFileSync(offsetPath, 'utf8')
    // 目标不存在 + 带 offset：应当新建而不是失败。
    const freshPath = join(docsDir, 'fresh.bin')
    const writeFresh = await writePluginFileContent({ path: freshPath, data: Buffer.from('QQ'), offset: 2 })
    // 新建出来的文件内容（前面 2 个字节是空洞，按 0 填充）。
    const freshContent = readFileSync(freshPath)
    const writeChecks = {
      head: writeHead.ok === true,
      // 从偏移 4 续写不抹掉前 4 个字节。
      appendKeepsPrefix: writeTail.ok === true && offsetContent === '12345678',
      // 从 0 写回老语义：整份覆盖并截断到新长度。
      overwriteTruncates: writeOverwrite.ok === true && overwrittenContent === 'XY',
      // 显式 truncate 把文件截到「偏移 + 本次写入长度」。
      truncate: writeTruncate.ok === true && truncatedLength === 4 && truncatedContent === 'LOZZ',
      // 目标不存在时带 offset 也能建出来（否则续传第一片就会失败）：空洞补零 + 写入内容。
      freshFile: writeFresh.ok === true && freshContent.length === 4 && freshContent[0] === 0 && freshContent[1] === 0 && freshContent.subarray(2).toString('utf8') === 'QQ'
    }

    // 网卡地址：至少要有回环，且字段形状齐全。
    const addresses = await listLocalAddresses()
    const addressChecks = {
      shape: addresses.every((item) => typeof item.interface === 'string' && typeof item.address === 'string' && (item.family === 'IPv4' || item.family === 'IPv6') && typeof item.internal === 'boolean'),
      // 回环地址任何机器上都有；一条都没有说明 networkInterfaces 挂了。
      hasLoopback: addresses.some((item) => item.internal === true),
      // primary 字段每条都在，且最多只有一条为真（回环不该被标成主用）。
      primaryFlag: addresses.every((item) => typeof item.primary === 'boolean') && addresses.filter((item) => item.primary).length <= 1,
      primaryNotInternal: addresses.every((item) => !item.primary || item.internal === false)
    }

    // 二维码：前缀、尺寸收窄、空文本拒绝、超长文本如实报错。
    const qrOk = await renderQrCodeDataUrl({ text: 'TZLAN1:' + 'x'.repeat(200), size: 256 })
    const qrClampedSmall = await renderQrCodeDataUrl({ text: 'hi', size: 1 })
    const qrClampedLarge = await renderQrCodeDataUrl({ text: 'hi', size: 99999 })
    const qrEmpty = await renderQrCodeDataUrl({ text: '' })
    const qrTooLong = await renderQrCodeDataUrl({ text: 'x'.repeat(5000) })
    const qrChecks = {
      dataUrl: qrOk.ok === true && String(qrOk.dataUrl).startsWith('data:image/png;base64,iVBOR') && qrOk.size === 256,
      // 尺寸被夹到下限 64 / 上限 1024，而不是原样透传。
      clampSmall: qrClampedSmall.ok === true && qrClampedSmall.size === 64,
      clampLarge: qrClampedLarge.ok === true && qrClampedLarge.size === 1024,
      empty: qrEmpty.ok === false && qrEmpty.code === 'invalid',
      // 超出二维码容量时如实报错，而不是给一张扫不出来的图。
      tooLong: qrTooLong.ok === false
    }

    // 组播报文解析：直接喂报文，验证协议过滤与对端表行为（不依赖真实网卡）。
    const wireChecks = (() => {
      // 清干净，免得受真实网络上别的实例影响。
      lanPeers.clear()
      /** 造一条报文。 */
      const frame = (body: Record<string, unknown>): Buffer => Buffer.from(JSON.stringify(body), 'utf8')
      // 正常播报。
      handleLanMessage(frame({ p: LAN_PROTOCOL, t: 'announce', s: 'svc', i: 'peer-a', n: 'DESKTOP-B', y: 'TZLAN1:aaa' }), '192.168.1.9')
      // 协议不认识的报文（同网段别的组播程序）。
      handleLanMessage(frame({ p: 'other-app/1', t: 'announce', s: 'svc', i: 'peer-x', n: 'X', y: '' }), '192.168.1.10')
      // 服务为空的报文。
      handleLanMessage(frame({ p: LAN_PROTOCOL, t: 'announce', s: '  ', i: 'peer-y', n: 'Y', y: '' }), '192.168.1.11')
      // id 为空的报文。
      handleLanMessage(frame({ p: LAN_PROTOCOL, t: 'announce', s: 'svc', i: '', n: 'Z', y: '' }), '192.168.1.12')
      // 完全不是 JSON 的垃圾。
      handleLanMessage(Buffer.from('not json at all', 'utf8'), '192.168.1.13')
      // probe 不该被当成对端记下来。
      handleLanMessage(frame({ p: LAN_PROTOCOL, t: 'probe', s: 'svc', i: 'probe-1' }), '192.168.1.14')
      const afterParsing = lanPeers.size
      // 自己发出去的广告因回环回来时不能被记成对端。
      lanLocalAdvertisements.set('self-1', { ownerId: 1, service: 'svc', name: 'ME', payload: '' })
      handleLanMessage(frame({ p: LAN_PROTOCOL, t: 'announce', s: 'svc', i: 'self-1', n: 'ME', y: '' }), '127.0.0.1')
      const afterSelfEcho = lanPeers.size
      // 超长字段被截断到上限，而不是原样进内存。
      handleLanMessage(frame({ p: LAN_PROTOCOL, t: 'announce', s: 'svc', i: 'peer-long', n: 'N'.repeat(500), y: 'Y'.repeat(9000) }), '192.168.1.15')
      const longPeer = lanPeers.get(lanPeerKey('svc', 'peer-long'))
      // 过期对端会被清掉。
      lanPeers.set(lanPeerKey('svc', 'peer-stale'), { id: 'peer-stale', service: 'svc', name: 'OLD', address: '192.168.1.16', payload: '', lastSeenAt: Date.now() - LAN_PEER_TTL_MS - 1000 })
      pruneLanPeers(Date.now())
      const staleStillThere = lanPeers.has(lanPeerKey('svc', 'peer-stale'))
      lanPeers.clear()
      lanLocalAdvertisements.clear()
      return {
        // 只有那条合法播报进了对端表。
        onlyValid: afterParsing === 1,
        // 自己回环回来的广告不记。
        selfEchoIgnored: afterSelfEcho === 1,
        // 超长字段被截到上限。
        truncated: longPeer?.name.length === LAN_NAME_MAX_LENGTH && longPeer?.payload.length === LAN_PAYLOAD_MAX_LENGTH,
        stalePruned: staleStillThere === false
      }
    })()

    // 所有布尔断言分组：哪一条挂了直接看名字。
    const groups: Record<string, Record<string, boolean>> = { url: urlChecks, glob: globChecks, scan: scanChecks, grant: grantChecks, rename: renameChecks, dev: devChecks, read: readChecks, writeOffset: writeChecks, addresses: addressChecks, qrcode: qrChecks, lanWire: wireChecks }
    // 挂掉的断言名。
    const failed: string[] = []
    for (const [groupName, group] of Object.entries(groups)) {
      for (const [name, value] of Object.entries(group)) {
        if (value !== true) failed.push(groupName + '.' + name)
      }
    }
    // 环境碰不到剪贴板（无窗口站）时只记证据；真读错才算失败。
    if (clipboardRead !== 'skipped' && clipboardRead !== true && String(clipboardRead).indexOf('unavailable') !== 0) failed.push('clipboard.read')
    return { passed: failed.length === 0, failed, clipboardRead: clipboardRead === true ? 'passed' : clipboardRead, clipboardHolderFailed, scanned: scanRecursive.entries.length, devPluginDeclarations: devChecks }
  } catch (error) {
    return { passed: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * 输出桌面运行态烟测状态。
 */
/**
 * 3 级新增能力的**真实 Electron 端到端**验证。
 *
 * 前面的 runPluginFileApiSmoke 验的是判定逻辑（权限门、偏移语义、报文过滤），它不建窗口，
 * 因此回答不了最要紧的那个问题：**插件从渲染层经 preload bridge 走 IPC 打到主进程，这条链路真的通吗？**
 *
 * 这一份起一个真的 BrowserWindow、装上真的 preload，用 executeJavaScript 在渲染层里调
 * `window.toolzen` 的每一个新通道，把结果带回来比对。走的是与插件**完全同一条路**
 * （渲染层 → contextBridge → ipcRenderer.invoke → ipcMain.handle），不是复刻一份逻辑。
 *
 * 只读地跑：写盘全部落在临时目录里，跑完删掉。
 */
async function runLanFileApiVerify(): Promise<Record<string, unknown>> {
  const root = mkdtempSync(join(tmpdir(), 'toolzen-lan-verify-'))
  // 临时目录（下面那一层带中文，顺带验证非 ASCII 路径）。
  const workDir = join(root, '传输验证')
  mkdirSync(workDir, { recursive: true })
  // 读内容的用例文件。
  const sourcePath = join(workDir, 'source.bin')
  // 续写落盘的用例文件。
  const targetPath = join(workDir, 'target.bin')
  writeFileSync(sourcePath, 'ABCDEFGH')
  let verifyWindow: BrowserWindow | null = null
  let previewWindow: BrowserWindow | null = null
  try {
    verifyWindow = new BrowserWindow({
      show: false,
      width: 900,
      height: 700,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    await verifyWindow.loadFile(join(__dirname, '../renderer/index.html'))
    /*
     * 授权集合是主进程的进程级状态，这里直接登记，等价于用户在对话框里选了这两个路径。
     * 必须在渲染层发起 IPC 之前登记：file:read-content 的护栏查的就是它。
     */
    grantPluginFilePaths([sourcePath, targetPath])
    /*
     * 在渲染层里把每个新通道都调一遍。
     *
     * 传进来的都是普通可序列化值；二进制结果（ArrayBuffer）不能直接 JSON 化，
     * 所以在这里就地转成 base64 与长度再带回来。
     */
    const raw = await verifyWindow.webContents.executeJavaScript(`(async () => {
      const bridge = window.toolzen || {}
      const sourcePath = ${JSON.stringify(sourcePath)}
      const targetPath = ${JSON.stringify(targetPath)}
      const result = {}

      // ---- 1. file.read：整份 / 中间段 / 越界 / 未授权 ----
      const whole = await bridge.readFileContent({ path: sourcePath })
      const middle = await bridge.readFileContent({ path: sourcePath, offset: 3, length: 2 })
      const beyond = await bridge.readFileContent({ path: sourcePath, offset: 999 })
      const notGranted = await bridge.readFileContent({ path: 'C:\\\\Windows\\\\notepad.exe' })
      const toText = (chunk) => chunk && chunk.data ? new TextDecoder().decode(new Uint8Array(chunk.data)) : ''
      result.read = {
        whole: whole.ok === true && toText(whole) === 'ABCDEFGH' && whole.size === 8 && whole.eof === true,
        middle: middle.ok === true && toText(middle) === 'DE' && middle.eof === false,
        beyond: beyond.ok === true && (beyond.data ? beyond.data.byteLength : 0) === 0 && beyond.eof === true,
        notGranted: notGranted.ok === false && notGranted.code === 'not-granted'
      }

      // ---- 2. file.write：从 0 写、续写、truncate ----
      const head = await bridge.writeFileContent({ path: targetPath, data: new TextEncoder().encode('1234') })
      const tail = await bridge.writeFileContent({ path: targetPath, data: new TextEncoder().encode('5678'), offset: 4 })
      const appended = await bridge.readFileContent({ path: targetPath })
      result.write = {
        head: head.ok === true,
        appendKeepsPrefix: tail.ok === true && toText(appended) === '12345678'
      }

      // ---- 3. 网卡地址：数组、字段齐全、含回环、主用网卡标记正确 ----
      const addresses = await bridge.getLocalAddresses()
      result.addresses = {
        isArray: Array.isArray(addresses),
        hasLoopback: Array.isArray(addresses) && addresses.some((item) => item.internal === true),
        shape: Array.isArray(addresses) && addresses.every((item) => typeof item.interface === 'string' && typeof item.address === 'string'),
        /*
         * primary 标记：字段必须在，且最多一条为真。
         *
         * 插件顶栏显示的就是这一条——networkInterfaces 的顺序既不是路由优先级也不是接口
         * 优先级，多网卡机器上第一条常是 VPN / 虚拟交换机。这里同时卡住「标记多于一真」
         * （说明匹配逻辑写宽了）与「标在了回环上」（回环永远不是默认路由，标错会显示 127.0.0.1）。
         */
        primaryShape: Array.isArray(addresses) && addresses.every((item) => typeof item.primary === 'boolean'),
        primarySingle: Array.isArray(addresses) && addresses.filter((item) => item.primary === true).length <= 1,
        primaryNotLoopback: Array.isArray(addresses) && addresses.every((item) => !item.primary || item.internal === false)
      }

      // ---- 4. 二维码：真实 PNG Data URL、尺寸收窄、空文本拒绝 ----
      const qr = await bridge.renderQrCode({ text: 'TZLAN1:' + 'x'.repeat(120), size: 256 })
      const qrSmall = await bridge.renderQrCode({ text: 'hi', size: 1 })
      const qrEmpty = await bridge.renderQrCode({ text: '' })
      result.qrcode = {
        dataUrl: qr.ok === true && typeof qr.dataUrl === 'string' && qr.dataUrl.indexOf('data:image/png;base64,iVBOR') === 0,
        size: qr.ok === true && qr.size === 256,
        clamped: qrSmall.ok === true && qrSmall.size === 64,
        empty: qrEmpty.ok === false && qrEmpty.code === 'invalid'
      }

      // ---- 5. 局域网：播报 → 搜到**另一个进程** → 停止 ----
      /*
       * 这里刻意**不用回环自发现**来验 discover。
       *
       * 宿主不会把自己播的广告记成对端（否则插件界面上会出现「自己连自己」这种荒唐条目），
       * 所以单进程里 discover 永远搜不到自己——那是设计正确，不是缺陷。
       * 要真验这条链路，就得有另一个进程在同一组播组里说话：验证脚本会先起一个
       * scripts/lan-announcer.mjs 当对端，这里搜的就是它。
       */
      const advertised = await bridge.advertiseLanService({ service: 'lan-verify', name: 'VERIFY-HOST', payload: 'TZLAN1:payload' })
      const found = advertised.ok ? await bridge.discoverLanService({ service: 'lan-verify', timeoutMs: 3000 }) : { ok: false, peers: [] }
      // 注意 stopLanService 回的是 { ok } 对象，不是布尔——别拿它直接和 true 比。
      const stopped = advertised.ok ? await bridge.stopLanService({ id: advertised.id }) : { ok: false }
      // 对端进程在别的机器/别的进程里，按 id 找它。
      const external = (found.peers || []).find((peer) => peer.id === 'announcer-peer-1')
      result.lan = {
        advertised: advertised.ok === true && typeof advertised.id === 'string',
        // 组播不可用时如实回 unavailable，而不是假装成功——这条不算失败，但要能区分。
        available: advertised.ok === true || advertised.code === 'unavailable',
        // 搜到了外部对端进程，且它带的载荷原样送达。
        externalPeerFound: Boolean(external) && external.name === 'ANNOUNCER' && external.payload === 'TZLAN1:from-announcer',
        // 对端地址必须是真实 IPv4，不是空串。
        externalPeerAddress: Boolean(external) && /^\\d{1,3}(\\.\\d{1,3}){3}$/.test(external.address),
        stopped: stopped.ok === true
      }
      /*
       * 诊断值放在 lan 组**外面**。
       *
       * 组里每一项都会被当成布尔断言（value !== true 就记进 failed），塞一个字符串进去
       * 会凭空多出一条永远失败的检查项。这类「给人看的证据」和「判定」必须分开摆。
       */
      result.lanAddressSeen = Boolean(external) ? external.address : '(没搜到对端)'

      /*
       * ---- 5.1 网段扫描：老接口之后的第 4 级能力 ----
       *
       * 与上面那组 lan 的差别就在这里：组播那组要**另一个进程**配合才验得了「搜到人」，
       * 而扫描不需要任何配合——本机地址一定在网段里，扫它必然拿到一个明确信号
       * （端口握手成功，或者由本机 TCP 栈回的 RST）。所以这一组能自证。
       *
       * 更关键的是它验的是**判定依据**：结果里的每一台设备都必须带 evidence，
       * 而 evidence 只有「收到了对方的报文」才可能产生。ARP 缓存那种「上次见过」的
       * 旧条目在这里是绝不会出现的——那正是这套接口最容易被写错的地方。
       */
      const lanInterfaces = await bridge.getLanInterfaces()
      const targetInterface = Array.isArray(lanInterfaces)
        ? (lanInterfaces.find((item) => item.isDefault === true) || lanInterfaces[0] || null)
        : null
      const scanRequestId = 'verify-' + String(Date.now())
      const scanResult = targetInterface
        ? await bridge.scanLan({
            requestId: scanRequestId,
            interfaceId: targetInterface.id,
            networkId: targetInterface.networkId,
            timeoutMs: 8000
          })
        : null
      // 结果里的设备清单（拿不到时给空数组，下面的谓词各自判断，不在这里抛）。
      const scanDevices = scanResult && Array.isArray(scanResult.devices) ? scanResult.devices : []
      // 本机那一条。
      const selfDevice = scanDevices.find((device) => device.address === targetInterface?.address)
      result.lanScan = {
        // 网卡清单：非空时字段必须齐全，且绝不能含回环（扫自己那条没有意义）。
        interfacesShape: Array.isArray(lanInterfaces) && lanInterfaces.every((item) =>
          typeof item.id === 'string' && typeof item.networkId === 'string' && typeof item.isDefault === 'boolean' && item.kind !== 'loopback'),
        // 没有可扫网卡时（纯离线）不算失败，与上面组播那条同样的口径。
        interfacesPresent: Array.isArray(lanInterfaces) && lanInterfaces.length > 0,
        // 完整跑完一轮：ok 且不是被拒的状态码。
        scanned: Boolean(scanResult) && scanResult.ok === true && (scanResult.code === 'ok' || scanResult.code === 'timeout'),
        // 覆盖范围如实回报，且真的探测过地址。
        coverage: Boolean(scanResult) && scanResult.coverage.interfaceId === targetInterface?.id
          && scanResult.coverage.networkId === targetInterface?.networkId
          && scanResult.coverage.probed > 0,
        // 每台设备都带证据，且证据与开放端口的组合自洽（port-open 必有端口、host-rejected 必无）。
        devicesEvidenced: scanDevices.every((device) =>
          (device.evidence === 'port-open' ? Array.isArray(device.openPorts) && device.openPorts.length > 0 : device.openPorts.length === 0)),
        // 本机一定被扫到：这是「证据判定确实在工作」最硬的一条。
        selfFound: Boolean(selfDevice) && selfDevice.self === true,
        // 取消：这一轮已经跑完，取消它必须回 false（不是「成功取消了一个早已结束的东西」）。
        cancelAfterDone: (await bridge.cancelLanScan({ requestId: scanRequestId })) === false
      }
      // 诊断值：给人看的，不参与布尔断言（否则会凭空多一条永远失败的检查项）。
      result.lanScanInterfacesSeen = Array.isArray(lanInterfaces)
        ? lanInterfaces.map((item) => item.networkId + (item.isDefault ? '（默认）' : '')).join('、') || '(无)'
        : '(读不到)'
      // 注意用字符串拼接而不是模板串：这段代码整体是外层模板串的内容，模板里的插值会被外层先吃掉。
      result.lanScanDevicesSeen = scanResult
        ? '命中 ' + scanDevices.length + ' 台 / 探测 ' + scanResult.coverage.probed + ' 个地址'
        : '(没扫成)'

      // ---- 6. 旧通道没被改坏：fileScan / fileExists 照常 ----
      const scanned = await bridge.fileScan({ paths: [sourcePath] })
      const exists = await bridge.fileExists([sourcePath, 'C:\\\\Windows\\\\notepad.exe'])
      result.regression = {
        scan: scanned.ok === true && scanned.entries.length === 1 && scanned.entries[0].size === 8,
        exists: exists.ok === true && exists.exists[0] === true
      }

      return result
    })()`, true)
    // 渲染层带回来的各组结果。
    const groups = raw as Record<string, Record<string, boolean>> & { lanAddressSeen?: string; lanScanInterfacesSeen?: string; lanScanDevicesSeen?: string }
    // 拍平成「检查项 → 是否通过」。
    const checks: Record<string, boolean> = {}
    // 挂掉的检查项。
    const failed: string[] = []
    for (const [groupName, group] of Object.entries(groups || {})) {
      // 只认对象形态的分组；lanAddressSeen 这类给人看的诊断值是字符串，跳过。
      if (!group || typeof group !== 'object') continue
      for (const [name, value] of Object.entries(group)) {
        checks[groupName + '.' + name] = value === true
        if (value !== true) failed.push(groupName + '.' + name)
      }
    }
    // 局域网那几项在组播被屏蔽的网络里本来就是 false，不能算失败——如实标注而不是假装通过。
    const lanAvailable = checks['lan.advertised'] === true
    if (!lanAvailable) {
      // 组播不可用：把依赖它的检查从失败清单里摘掉，并单独记下原因。
      for (const name of ['lan.advertised', 'lan.externalPeerFound', 'lan.externalPeerAddress', 'lan.stopped']) {
        const index = failed.indexOf(name)
        if (index >= 0) failed.splice(index, 1)
      }
    }
    /*
     * 网段扫描同理：**没有可扫的网卡时（纯离线、只有回环）整组跳过**，而不是判失败。
     * 一台没联网的机器上，这一组本来就无从验证；把它记成失败，等于让这条验证在离线环境下
     * 永远红着——久而久之就没人看它了。
     */
    if (checks['lanScan.interfacesPresent'] !== true) {
      for (const name of Object.keys(checks)) {
        if (!name.startsWith('lanScan.')) continue
        const index = failed.indexOf(name)
        if (index >= 0) failed.splice(index, 1)
      }
    }

    /*
     * ---- 7. 浏览器预览的降级 mock ----
     *
     * 浏览器预览没有 preload，渲染层会走 browserMock（ensureBrowserMock 在 window.toolzen 缺席时接管）。
     * 这里开一个**不带 preload** 的窗口来复现那个环境，验证 mock 的两条口径：
     *   - 拿不到的能力（读内容 / 局域网 / 网卡）如实回「不支持」，不返回假数据；
     *   - 纯计算的二维码**真渲染**，产出可用的 PNG Data URL（不是占位网格图）。
     *
     * 这两条正是插件在预览里判断「我该走哪条降级分支」的依据，写错了会让预览与真机表现不一致。
     */
    const previewChecks: Record<string, boolean> = {}
    try {
      previewWindow = new BrowserWindow({
        show: false,
        width: 900,
        height: 700,
        webPreferences: { contextIsolation: true, nodeIntegration: false }
      })
      await previewWindow.loadFile(join(__dirname, '../renderer/index.html'))
      // 等 ensureBrowserMock 把 window.toolzen 装好。
      const previewRaw = await previewWindow.webContents.executeJavaScript(`(async () => {
        const bridge = window.toolzen || {}
        const read = await bridge.readFileContent({ path: 'C:\\\\tmp\\\\x.bin' })
        const advertised = await bridge.advertiseLanService({ service: 'lan-verify' })
        const discovered = await bridge.discoverLanService({ service: 'lan-verify' })
        const stopped = await bridge.stopLanService({ id: 'x' })
        const addresses = await bridge.getLocalAddresses()
        const lanInterfaces = await bridge.getLanInterfaces()
        const lanScan = await bridge.scanLan({ requestId: 'preview-1', interfaceId: 'WLAN', networkId: '192.168.1.0/24' })
        const lanCancelled = await bridge.cancelLanScan({ requestId: 'preview-1' })
        const qr = await bridge.renderQrCode({ text: 'TZLAN1:browser-preview', size: 256 })
        const qrEmpty = await bridge.renderQrCode({ text: '' })
        return {
          // 读内容：如实回不支持，而不是给一个空 ArrayBuffer 让人以为读到了空文件。
          readDenied: read.ok === false,
          // 局域网：如实回 unavailable，插件据此退回手工交换连接码。
          lanUnavailable: advertised.ok === false && advertised.code === 'unavailable'
            && discovered.ok === false && discovered.code === 'unavailable'
            && Array.isArray(discovered.peers) && discovered.peers.length === 0,
          // 注意 stop 回的是 { ok } 对象，与真实 bridge 同一形状（api.lan.stop 内部才取 Boolean）。
          lanStopped: stopped && stopped.ok === false,
          /*
           * 网段扫描：浏览器里读不到网卡也发不出原始连接，三条一起如实回「不支持」。
           * 空接口清单 + 形状齐全的失败结果 + 取消回 false——插件据此走「这台机器扫不了」，
           * 而不是拿到一个假的 127.0.0.1 网段去展示。
           */
          lanScanUnavailable: Array.isArray(lanInterfaces) && lanInterfaces.length === 0
            && lanScan.ok === false && lanScan.code === 'unavailable'
            && Array.isArray(lanScan.devices) && lanScan.devices.length === 0
            && lanScan.coverage && typeof lanScan.coverage.probed === 'number',
          lanScanCancelDenied: lanCancelled === false,
          // 网卡地址：空数组，不是 undefined。
          addressesEmpty: Array.isArray(addresses) && addresses.length === 0,
          // 二维码：真 PNG Data URL（含 PNG magic 的 base64 前缀），不是占位图。
          qrReal: qr.ok === true && typeof qr.dataUrl === 'string' && qr.dataUrl.indexOf('data:image/png;base64,iVBOR') === 0,
          qrSize: qr.ok === true && qr.size === 256,
          qrEmptyRejected: qrEmpty.ok === false && qrEmpty.code === 'invalid'
        }
      })()`, true)
      for (const [name, value] of Object.entries(previewRaw as Record<string, boolean>)) {
        previewChecks['preview.' + name] = value === true
        if (value !== true) failed.push('preview.' + name)
      }
    } catch (error) {
      previewChecks['preview.threw'] = false
      failed.push('preview.threw（' + (error instanceof Error ? error.message : String(error)) + '）')
    }

    return {
      passed: failed.length === 0,
      failed,
      checks: { ...checks, ...previewChecks },
      // 对端地址的诊断值：externalPeerAddress 挂掉时靠它一眼看出拿到的是什么。
      externalPeerAddressSeen: groups?.lanAddressSeen || '',
      // 网段扫描的两个诊断值：lanScan 挂掉时靠它们一眼看出拿到的是什么。
      lanScanInterfacesSeen: groups?.lanScanInterfacesSeen || '',
      lanScanDevicesSeen: groups?.lanScanDevicesSeen || '',
      lanAvailable,
      // 组播可用但没搜到对端进程，才是真问题（验证脚本会另起一个进程当对端）。
      lanNote: lanAvailable ? '组播可用，已搜到外部对端进程' : '组播不可用（网络屏蔽或端口占用），局域网四项按跳过处理'
    }
  } catch (error) {
    return { passed: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (verifyWindow && !verifyWindow.isDestroyed()) verifyWindow.destroy()
    if (previewWindow && !previewWindow.isDestroyed()) previewWindow.destroy()
    rmSync(root, { recursive: true, force: true })
  }
}

async function emitSmokeStatus(): Promise<void> {
  const localDataSmoke = process.env.TOOLZEN_SMOKE_LOCAL_DATA === '1' ? await runLocalDataSmoke() : undefined
  // 本地数据烟测结果。
  if (localDataSmoke) await reloadRendererAfterLocalDataSmoke()
  // 3 级能力的真实端到端验证（只在显式要求时跑：它会真建窗口，比别的烟测重）。
  const lanFileApiVerify = process.env.TOOLZEN_SMOKE_LAN_VERIFY === '1' ? await runLanFileApiVerify() : undefined
  // 插件页尺寸实测（只在显式要求时跑）。
  const pluginFrameMeasure = process.env.TOOLZEN_SMOKE_MEASURE_FRAME === '1' ? await measurePluginFrame() : undefined
  // 开机自启路径判定（纯逻辑，每次都跑：它便宜，而且错一次就是静默失效）。
  const autoLaunchPathSmoke = runAutoLaunchPathSmoke()
  // 任务栏隐藏用的窗口类型判定（纯逻辑，同上：Linux 上判错一次，窗口就回到任务栏）。
  const taskbarWindowTypeSmoke = runTaskbarWindowTypeSmoke()
  const dragCursorSmoke = runDragCursorSmoke()
  const portalShortcutSmoke = runPortalShortcutSmoke()
  // 拖动坐标取用规则（XWayland 下系统光标会变陈旧，必须优先用渲染层给的那份）。
  // 重启到 X11 的判定（纯逻辑，同上：Wayland 上判错一次，悬浮球就不置顶、拖不动）。
  const ozoneRelaunchSmoke = runOzoneRelaunchSmoke()
  // 屏幕捕获启动预热的判定（纯逻辑，同上：Linux 上判错一次，每次启动都弹授权框）。
  const screenCaptureWarmupSmoke = runScreenCaptureWarmupSmoke()
  const shortcutClipboardSearchSmoke = await runShortcutClipboardSearchSmoke()
  const shortcutClipboardImageHintSmoke = await runShortcutClipboardImageHintSmoke()
  const pluginActiveWindowSmoke = await runPluginActiveWindowSmoke()
  const pluginShortcutSmoke = await runPluginShortcutSmoke()
  // 插件全局快捷键烟测结果。
  const pluginFileApiSmoke = await runPluginFileApiSmoke()
  // 插件文件能力烟测结果。
  /*
   * 输入模拟的原生模块是否真的加载上了。
   *
   * 单独报一位，是因为它最容易「在主进程里看着好好的、到用户机器上就是不可用」：
   * 原生二进制没随包带上、平台不匹配、Node ABI 不对，都只在这一刻暴露。
   * 探一下就够了——`isInputSimulationAvailable` 只加载模块、不产生任何输入动作。
   */
  const inputSimulateAvailable = await isInputSimulationAvailable()
  const pluginNetworkFetchSmoke = await runPluginNetworkFetchSmoke()
  // 插件网络代发烟测结果。
  const hostScreenCaptureSmoke = await runHostScreenCaptureSmoke()
  // 宿主屏幕采集能力烟测结果。
  const pluginFloatWindowSmoke = await runPluginFloatWindowSmoke()
  // 插件置顶悬浮窗能力烟测结果。
  const regionOverlaySmoke = await runRegionOverlaySmoke()
  // 区域选区覆盖层烟测结果（每块屏都要被盖住）。
  const colorPickerShortcutSmoke = await runColorPickerShortcutSmoke()
  // 取色面板全局快捷键烟测结果。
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
  const trayClickToggleSmoke = await runTrayClickToggleSmoke()
  // 托盘图标单击呼出与收起烟测结果。
  const floatBallSmoke = await runFloatBallSmoke()
  // 悬浮球烟测结果。
  const nativeDialogVisibilitySmoke = await runNativeDialogVisibilitySmoke()
  // 原生文件对话框打开期间主窗口可见性烟测结果。
  const restoreVisibilitySmoke = runRestoreVisibilitySmoke()
  // 数据还原期间主窗口可见性烟测结果。
  const updateVisibilityHandoffSmoke = applicationUpdateVisibilityClaimed && !applicationUpdateVisibilityHeld
  // 更新可见性槽位「占过而且已经还回来」。占用是渲染层发起的，取样点在渲染层探针之后、
  // 下面那个主进程探针之前——取样晚了那个探针自己也会声明占锁，这一位就永远是真。
  // 渲染层探针的最后一步是「带着更新确认框直接离开个人中心」，正是曾经漏锁的那条路，
  // 所以这一位现在同时钉住两条：按「稍后」关掉确认框要还锁，直接离开页面也要还锁。
  // 另一半保证在 App.vue 的 applicationUpdateHoldsWindow——它把 personalCenterOpen 一起算进去，
  // 检查更新按钮和确认框都在那层 v-if 里，个人中心一关就不可能再占着。
  const updateDialogVisibilitySmoke = runUpdateDialogVisibilitySmoke()
  // 检查更新与确认框开着期间主窗口可见性烟测结果。
  const windowBounds = mainWindow?.getBounds()
  // 主窗口实际尺寸。
  const windowWorkArea = windowBounds ? screen.getDisplayMatching(windowBounds).workArea : null
  // 主窗口所在显示器的工作区。
  const windowVerticalCenterOffset = windowBounds && windowWorkArea
    ? Math.round(windowBounds.y + windowBounds.height / 2 - (windowWorkArea.y + windowWorkArea.height / 2))
    : null
  // 主窗口中心相对显示器工作区中心的垂直偏移。
  const windowTopOffset = windowBounds && windowWorkArea ? Math.round(windowBounds.y - windowWorkArea.y) : null
  // 主窗口顶部相对显示器工作区顶部的实际距离。
  const expectedWindowTopOffset = windowWorkArea ? Math.round(getMainWindowFixedTop(windowWorkArea) - windowWorkArea.y) : null
  // 当前显示器尺寸下预期使用的固定顶部距离。
  const configuredShortcut = readData().settings.shortcut
  // 当前配置的全局快捷键。
  const applicationIconSize = nativeImage.createFromPath(applicationIconPath).getSize()
  // 打包运行时实际解出的应用图标尺寸。图标资源没进 files 白名单、或者导出成了 Electron 解不了的
  // 格式时，这里会是 0×0——那时任务栏和托盘都会退回宿主 exe 的图标，界面上看不出报错。
  const status = { appUserModelId: process.platform === 'win32' ? applicationUserModelId : '', applicationIconSize, windowVisible: isMainWindowPresented(), windowBounds, windowVerticalCenterOffset, windowTopOffset, expectedWindowTopOffset, taskbarHidden: mainWindowSkipsTaskbar, configuredShortcut, windowToggleSmoke, shortcutClipboardSearchSmoke, shortcutClipboardImageHintSmoke, pluginActiveWindowSmoke, pluginShortcutSmoke, pluginFileApiSmoke, inputSimulateAvailable, pluginNetworkFetchSmoke, hostScreenCaptureSmoke, pluginFloatWindowSmoke, regionOverlaySmoke, colorPickerShortcutSmoke, pluginFixedHeightSmoke, applicationLaunchHideSmoke, windowRecallAfterBlurSmoke, trayClickToggleSmoke, floatBallSmoke, nativeDialogVisibilitySmoke, restoreVisibilitySmoke, updateDialogVisibilitySmoke, updateVisibilityHandoffSmoke, trayReady: Boolean(tray), trayMenuLabels, shortcutRegistered, applicationCount: applications.length, applicationIconCount, qqApplicationCount, qqApplicationIconCount, qqApplicationPngIconCount, uninstallApplicationCount, rendererSmoke, localDataSmoke, lanFileApiVerify, pluginFrameMeasure, autoLaunchPathSmoke, taskbarWindowTypeSmoke, ozoneRelaunchSmoke, screenCaptureWarmupSmoke, dragCursorSmoke, portalShortcutSmoke }
  // 桌面烟测状态。
  const serializedStatus = JSON.stringify(status)
  // 序列化后的烟测状态。
  console.log('TOOLZEN_SMOKE_STATUS ' + serializedStatus)
  if (process.env.TOOLZEN_SMOKE_FILE) writeFileSync(process.env.TOOLZEN_SMOKE_FILE, serializedStatus, 'utf-8')
}

/**
 * 获取渲染层搜索、头像入口和最近列表烟测状态。
 */
async function getRendererSmokeStatus(applicationSearchTerm: string): Promise<RendererSmokeStatus | null> {
  if (!mainWindow) return null
  await mainWindow.webContents.executeJavaScript('new Promise((resolve) => setTimeout(resolve, 300))')
  const accountScreenshotPath = process.env.TOOLZEN_SMOKE_ACCOUNT_SCREENSHOT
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
       * 设置下拉框值并触发 Vue change 事件。
       * v-model 在 <select> 上听的是 change 而不是 input，所以不能套用 setInputValue。
       */
      const setSelectValue = (select, value) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        // 原生下拉框值设置器。
        setter.call(select, value);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      };
      // 下拉框值更新方法。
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
      /**
       * 等待个人中心卸载且窗口恢复到低于设置页的高度。
       */
      const waitForPersonalCenterClosed = async (settingsHeight, remainingAttempts = 20) => {
        if (!document.querySelector('.personal-center-page') && window.innerHeight < settingsHeight) return;
        if (remainingAttempts <= 1) return;
        await wait(100);
        return waitForPersonalCenterClosed(settingsHeight, remainingAttempts - 1);
      };
      // 个人中心关闭条件等待方法。
      /**
       * 等待设置页窗口完成高度动画并达到目标值。
       */
      async function waitForWindowHeightAtLeast(minimumHeight, remainingAttempts = 20) {
        if (window.innerHeight >= minimumHeight || remainingAttempts <= 1) return;
        await wait(100);
        return waitForWindowHeightAtLeast(minimumHeight, remainingAttempts - 1);
      }
      const navigationControlCount = document.querySelectorAll('.top-nav, .window-actions, .nav-button').length;
      // 已移除顶部工具栏的残留控件数量。
      const profileButtons = Array.from(document.querySelectorAll('.search-actions > .search-profile-button'));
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
      const personalCenterScrollArea = personalCenterPage?.querySelector('.settings-account-view > .account-panel, .settings-account-view > .settings-auth, .settings-content-scroll');
      // 当前个人中心页面真正承载滚动的内容区域。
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
      const personalCenterScrollable = Boolean(personalCenterScrollArea && getComputedStyle(personalCenterScrollArea).overflowY === 'auto');
      // 个人中心内容是否可独立滚动。
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      // 系统是否要求减少动画。App.vue 会据此整段跳过高度过渡（直接落到终点），
      // 所以下面两条「过渡是否平滑」的观测在这台机器上必然为假——不是缺陷，是照做了。
      // 冒烟脚本因此要按这个开关决定还要不要断言过渡，否则关掉动画的机器永远跑不完整套。
      const personalCenterHeightTransitionSmooth = Math.abs(window.innerHeight - launcherWindowHeight) <= 1 || new Set(personalCenterHeightSamples).size >= 2;
      // 打开个人中心时若高度需要变化则必须经过中间帧；目标同高时无需动画。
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
      const settingsUpdateEntryDotVisible = Boolean(document.querySelector('.settings-sidebar-settings .application-update-dot'));
      // 个人中心设置入口是否显示新版本红点。
      document.querySelector('.settings-sidebar-settings')?.click();
      await wait(120);
      const settingsSidebarNavigationWorks = Boolean(document.querySelector('.settings-preferences-view') && document.querySelector('.settings-shortcut-chip'));
      // 左下角设置入口是否切换到相关设置页面。
      const webDavUrlInput = document.querySelector('[data-testid="webdav-url"]');
      // WebDAV 地址输入框。
      const webDavRemotePathInput = document.querySelector('[data-testid="webdav-remote-path"]');
      // WebDAV 远程目录输入框。
      const webDavUrlInputPresent = Boolean(webDavUrlInput);
      // WebDAV 地址输入框是否存在。
      const webDavRemotePathDefault = webDavRemotePathInput?.value === '/ToolZen/backups';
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
      const settingsPreferenceCard = document.querySelector('.settings-preferences-view .settings-card');
      // 设置页面偏好设置卡片。
      const settingsToggleRows = Array.from(document.querySelectorAll('.settings-preferences-view .settings-toggle-row'));
      // 设置页面里的开关行。查的类名从 .toggle-setting 换成 .settings-toggle-row：偏好设置早先是「输入控件
      // 一组、复选框另起一个 .settings-toggle-group」的两段式，后来改成一张卡片内用 .settings-row-divider
      // 隔开的平铺列表，旧类名只剩 style.css 里的孤儿规则，模板一个也不发了——两条断言因此长期恒假。
      const settingsToggleHeights = settingsToggleRows.map((node) => node.getBoundingClientRect().height);
      // 设置页面所有开关项高度。
      const settingsToggleHeightsUniform = settingsToggleHeights.length > 0 && Math.max(...settingsToggleHeights) - Math.min(...settingsToggleHeights) <= 1;
      // 设置页面所有开关项高度是否一致。
      const settingsInputControls = settingsPreferenceCard ? Array.from(settingsPreferenceCard.querySelectorAll('input:not([type="checkbox"]), select')) : [];
      // 偏好设置卡片中的非复选框控件。
      const settingsControlTypesGrouped = Boolean(settingsPreferenceCard && settingsInputControls.length > 0 && settingsToggleRows.length > 0 && settingsToggleRows.every((node) => Boolean(node.querySelector('input[type="checkbox"]')) && !node.querySelector('input:not([type="checkbox"]), select')));
      // 开关行与输入行是否各司其职。平铺之后没有「分组」容器可查了，能查的是每一行类型纯不纯：开关行里只有
      // 复选框，滑块/下拉/数字框一个也不混进开关行。
      const settingsUpdateCheckButton = document.querySelector('.settings-update-check');
      // 设置页检查更新按钮。
      const settingsUpdateCheckDotVisible = Boolean(settingsUpdateCheckButton?.querySelector('.application-update-dot'));
      // 检查更新按钮是否显示新版本红点。
      settingsUpdateCheckButton?.click();
      await wait(180);
      const updateConfirm = document.querySelector('.application-update-confirm .confirm-dialog');
      // 手动检查后出现的更新确认框。
      const updateConfirmText = updateConfirm?.textContent || '';
      // 更新确认框完整文本。
      const manualUpdateConfirmVisible = Boolean(updateConfirm);
      // 手动检查发现新版后是否弹出确认框。
      const manualUpdateConfirmHasDetails = updateConfirmText.includes('9.9.9') && updateConfirmText.includes('桌面冒烟更新内容') && !updateConfirmText.includes('<!--');
      // 更新确认框是否同时给出目标版本与更新说明，且说明已拍平成纯文本（不残留 Markdown 注释）。
      document.querySelector('.application-update-confirm .confirm-dialog-cancel')?.click();
      await wait(80);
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
      const availableWindowHeight = ${getMainWindowAvailableMaximumHeight(screen.getDisplayMatching(mainWindow.getBounds()).workArea)};
      // 当前显示器固定顶部位置下允许的窗口高度。
      await waitForWindowHeightAtLeast(Math.min(580, availableWindowHeight));
      const settingsWindowHeight = window.innerHeight;
      // 设置模态打开后的窗口高度。
      const input = document.querySelector('.search-box input');
      // 全局搜索输入框。
      const initialShortcutControl = document.querySelector('.settings-shortcut-chip');
      // 首次快捷键录制按钮。
      initialShortcutControl?.click();
      await wait(120);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, altKey: true, bubbles: true }));
      await wait(400);
      const alternativeShortcutControl = document.querySelector('.settings-shortcut-chip');
      // 录制其他组合键后的按钮。
      const alternativeShortcutRecorded = alternativeShortcutControl?.textContent?.trim() === 'Ctrl+Alt+K';
      // 是否成功录制其他组合键。
      alternativeShortcutControl?.click();
      await wait(120);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true }));
      await wait(400);
      const ctrlSpaceShortcutControl = document.querySelector('.settings-shortcut-chip');
      // 重新录制 Ctrl+Space 后的按钮。
      const shortcutRerecordCtrlSpace = Boolean(alternativeShortcutRecorded && ctrlSpaceShortcutControl?.textContent?.trim() === 'Ctrl+Space');
      // 是否可从其他组合键重新录制为 Ctrl+Space。
      ctrlSpaceShortcutControl?.click();
      await wait(120);
      const shortcutRecordingStarted = document.querySelector('.settings-shortcut-chip')?.textContent?.trim() === '请按下组合键...';
      // 第三次录制是否已开始。
      document.querySelector('.settings-modal-close')?.click();
      await waitForPersonalCenterClosed(settingsWindowHeight);
      profileButton?.click();
      await wait(220);
      document.querySelector('.settings-sidebar-settings')?.click();
      await wait(120);
      const resetShortcutControl = document.querySelector('.settings-shortcut-chip');
      // 关闭后重新打开设置模态窗口的快捷键按钮。
      const shortcutRecordingResetAfterViewChange = Boolean(shortcutRecordingStarted && resetShortcutControl?.textContent?.trim() !== '请按下组合键...');
      // 关闭设置模态窗口后录制状态是否已重置。
      // 回归探针：带着更新确认框直接离开个人中心，而不是按「稍后」把它关掉。
      // 这条路曾经漏过一次——确认框整段挂在个人中心那层 v-if 里，个人中心一关它连卸载都不通知，
      // applicationUpdateConfirmOpen 留在 true，于是两个症状同时出现：主窗体不再失焦隐藏、
      // 快捷键按下去只是把它收起来（占锁没还），下次打开个人中心确认框还会莫名弹出来（ref 是脏的）。
      // 这里只负责把渲染层这一侧的两个观测取出来；占锁有没有还回去由主进程在
      // updateVisibilityHandoffSmoke 那里取样——它就排在渲染层探针之后，占锁若漏了那一位必然为假。
      document.querySelector('.settings-update-check')?.click();
      await wait(180);
      const updateConfirmOpenBeforeLeaving = Boolean(document.querySelector('.application-update-confirm .confirm-dialog'));
      // 离开个人中心之前确认框是否真的开着。它要是假的，这条回归探针就是空跑，必须当失败处理。
      document.querySelector('.settings-modal-close')?.click();
      await waitForPersonalCenterClosed(settingsWindowHeight);
      const updateConfirmClosedAfterLeaving = !document.querySelector('.application-update-confirm .confirm-dialog');
      // 离开之后确认框是否已经不在屏幕上。
      profileButton?.click();
      await wait(220);
      const updateConfirmAbsentOnReopen = !document.querySelector('.application-update-confirm .confirm-dialog');
      // 重新打开个人中心时确认框是否没有自己冒出来。脏 ref 的直接症状就是它又弹了一次。
      document.querySelector('.settings-modal-close')?.click();
      await waitForPersonalCenterClosed(settingsWindowHeight);
      // 关掉个人中心回到启动器主页后，焦点是否自动回到了搜索框。
      // 窗口唤出那条路径只认「窗口被重新显示」，在同一扇窗里点返回时它不会跑；这几层页面要么把输入框
      // display: none 盖住、要么把整条标题栏卸载，浏览器在元素不可见时会把焦点一并丢掉。
      const launcherSearchFocusRestored = document.activeElement === input;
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
      const recentToggle = document.querySelector('.launcher-toolbar .launcher-expand-button');
      // 最近使用展开按钮。
      const recentToggleVisible = Boolean(recentToggle);
      // 最近使用展开按钮是否显示。
      const recentToggleText = recentToggle?.getAttribute('aria-label')?.trim() || '';
      // 最近使用展开按钮初始无障碍名称。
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
      recentToggle?.click();
      await wait(40);
      const recentGridStyle = recentGrid ? getComputedStyle(recentGrid) : null;
      // 最近使用网格展开过程中的计算样式。
      const recentHeightTransitionSmooth = Boolean(recentGridStyle && recentGridStyle.transitionProperty.split(',').some((property) => ['all', 'max-height'].includes(property.trim())) && recentGridStyle.transitionDuration.split(',').some((duration) => Number.parseFloat(duration) > 0));
      // 最近使用高度是否在交互时配置了有效过渡。
      await wait(320);
      const recentExpanded = Boolean(recentGrid?.classList.contains('expanded'));
      // 最近使用列表点击后的展开状态。
      const recentExpandedHeight = recentGrid?.clientHeight || 0;
      // 最近使用列表展开高度。
      const recentExpandedScrollHeight = recentGrid?.scrollHeight || 0;
      // 最近使用列表展开后的完整内容高度。
      const recentCollapseText = recentToggle?.getAttribute('aria-label')?.trim() || '';
      // 最近使用列表展开后的按钮无障碍名称。
      recentToggle?.click();
      await wait(360);
      const recentCollapsedAfterToggle = Boolean(recentGrid && !recentGrid.classList.contains('expanded'));
      // 最近使用列表是否可再次收起。
      const launcherTitle = recentTiles[0]?.querySelector('strong');
      // 最近使用启动项标题。
      const launcherTitleWhiteSpace = launcherTitle ? getComputedStyle(launcherTitle).whiteSpace : '';
      // 最近使用标题换行方式。
      const gridLayoutRowHeight = recentTiles[0]?.getBoundingClientRect().height || 0;
      // 切换之前（图标网格）的单行高度，作为列表排布的对照。
      const gridLayoutColumnCount = recentGrid ? getComputedStyle(recentGrid).gridTemplateColumns.split(' ').filter((column) => column.trim().length > 0).length : 0;
      // 图标网格的列数。
      profileButton?.click();
      await wait(220);
      document.querySelector('.settings-sidebar-settings')?.click();
      await wait(220);
      const launcherLayoutSelect = document.querySelector('[data-testid="launcher-layout-select"]');
      // 应用列表样式下拉框。
      const launcherLayoutSelectPresent = Boolean(launcherLayoutSelect);
      // 设置页是否有应用列表样式这一项。
      const launcherLayoutDefaultsToGrid = launcherLayoutSelect?.value === 'grid';
      // 默认值是否为图标网格，也就是这个设置项加进来之前的唯一形态。
      if (launcherLayoutSelect) setSelectValue(launcherLayoutSelect, 'list');
      await wait(240);
      document.querySelector('.settings-modal-close')?.click();
      await waitForPersonalCenterClosed(settingsWindowHeight);
      await wait(360);
      // 等网格重测：切换样式后 App.vue 的 watch 会重跑 updateAllLauncherOverflow 与窗口高度同步。
      const listGrid = document.querySelector('.recent-grid');
      // 列表排布下的最近使用网格。
      const listTiles = Array.from(document.querySelectorAll('.recent-grid .launcher-tile'));
      // 列表排布下的启动项。
      const listLayoutApplied = Boolean(listGrid?.classList.contains('tile-grid-list')) && listTiles.length > 0 && listTiles.every((node) => node.classList.contains('tile-list-item'));
      // 列表修饰类是否落到网格与每一项上。
      const listLayoutColumnCount = listGrid ? getComputedStyle(listGrid).gridTemplateColumns.split(' ').filter((column) => column.trim().length > 0).length : 0;
      // 列表排布的列数，应为单列。
      const listLayoutRowHeight = listTiles[0]?.getBoundingClientRect().height || 0;
      // 列表排布的单行高度，应明显低于图标网格。
      const listLayoutRowWidth = listTiles[0]?.getBoundingClientRect().width || 0;
      // 列表排布的单行宽度，单列时应铺满网格。
      const listLayoutGridWidth = listGrid?.getBoundingClientRect().width || 0;
      // 列表排布下网格自身宽度。
      const listLayoutIconLeftOfLabel = (() => {
        const icon = listTiles[0]?.querySelector('.tile-image, .tile-icon');
        // 首项图标。
        const label = listTiles[0]?.querySelector('strong');
        // 首项标题。
        if (!icon || !label) return false;
        return icon.getBoundingClientRect().right <= label.getBoundingClientRect().left + 1;
      })();
      // 图标是否横排在标题左侧（网格里是竖排，图标在上）。
      const listDetailElement = listTiles[0]?.querySelector('.tile-list-detail');
      // 首项右侧的路径/描述。
      const listLayoutDetailText = listDetailElement?.textContent?.trim() || '';
      // 右侧文本内容。
      const listLayoutDetailRightOfLabel = (() => {
        const label = listTiles[0]?.querySelector('strong');
        // 首项标题。
        if (!listDetailElement || !label) return false;
        return listDetailElement.getBoundingClientRect().left >= label.getBoundingClientRect().right - 1;
      })();
      // 右侧文本是否排在标题右边（而不是挤在标题下面或压在标题上）。
      const listLayoutDetailRightInset = (() => {
        const rowBounds = listTiles[0]?.getBoundingClientRect();
        // 首行边界。
        if (!listDetailElement || !rowBounds) return -1;
        return rowBounds.right - listDetailElement.getBoundingClientRect().right;
      })();
      // 右侧文本离行右边缘还差多少。加这段就是为了填掉右半边那片空白，
      // 只判「在标题右边」不够——它待在标题右边一点点、右侧照旧空着，也算通过。
      const listLayoutCollapsedHeight = listGrid?.clientHeight || 0;
      // 列表排布收起高度。
      const listLayoutRowGap = listGrid ? Number.parseFloat(getComputedStyle(listGrid).rowGap) || 0 : 0;
      // 列表排布的行间距。
      const listLayoutRowsFromHeight = (height) => (listLayoutRowHeight > 0 ? Math.round((height + listLayoutRowGap) / (Math.ceil(listLayoutRowHeight) + listLayoutRowGap)) : 0);
      // 由可见高度反推露出的整行数。行高取 Math.ceil，跟 App.vue 写 max-height 时的取整方式对齐，
      // 否则 46.4 这种小数行高攒到第十行就差出小半行，10 行会被算成 9 行。
      const listLayoutCollapsedClientWidth = listGrid?.clientWidth || 0;
      // 收起态（overflow: hidden，没有滚动条）的可视宽度，作为下面量滚动条占宽的基准。
      const listLayoutCollapsedRows = listLayoutRowsFromHeight(listLayoutCollapsedHeight);
      // 列表排布收起时露出的行数。塌行的老毛病也在这里露出来：瓦片带 overflow:hidden，
      // 作为网格项的自动最小尺寸是 0，行轨道量不到内容高度，收起高度会掉到十几像素、行数算成 0。
      const listToggle = document.querySelector('.launcher-toolbar .launcher-expand-button');
      // 列表排布下最近使用的展开按钮（切换排布后重新查，节点可能已被替换）。
      const listLayoutToggleVisible = Boolean(listToggle);
      // 展开按钮是否还在。收起 5 行、种子 12 项，仍必须判定为溢出，否则下面的展开根本没入口，
      // 高度与滚动两条断言会一起变成废话。
      listToggle?.click();
      await wait(460);
      const listLayoutExpandedHeight = listGrid?.clientHeight || 0;
      // 列表排布展开高度。
      const listLayoutExpandedRows = listLayoutRowsFromHeight(listLayoutExpandedHeight);
      // 列表排布展开后露出的行数。
      const listLayoutExpandedScrollHeight = listGrid?.scrollHeight || 0;
      // 展开后的内容总高度。种子 12 项 > 上限 10 行，它必须仍高于可见高度，
      // 也就是确实还有内容被裁在外面——不然「可滚动」无从谈起。
      const listLayoutScrollableWhenExpanded = Boolean(listGrid?.classList.contains('scrollable'));
      // 展开到上限后是否把余下的行交给网格自身滚动。
      const listLayoutScrollbarGutter = listLayoutCollapsedClientWidth - (listGrid?.clientWidth || 0);
      // 滚动条实际吃掉的宽度。样式表里有一条给图标网格用的「隐藏滚动条」规则
      //（8 列 1fr 会因为那 6px 整体重排），它会顺手把列表排布的滚动条也藏掉：
      // 那时 overflow-y: auto 照样能滚，但界面上一点提示都没有，看着就是「到 10 行就没了」。
      // 所以这里不看类名，直接量宽度差——藏起来的滚动条量出来是 0。
      listToggle?.click();
      await wait(400);
      // 收回去。后面还要切回图标网格，展开态带过去会让窗口高度同步按列表的行数跑一遍。
      profileButton?.click();
      await wait(220);
      document.querySelector('.settings-sidebar-settings')?.click();
      await wait(220);
      const restoreLayoutSelect = document.querySelector('[data-testid="launcher-layout-select"]');
      // 复位用的下拉框（重新进设置页后是新的节点）。
      if (restoreLayoutSelect) setSelectValue(restoreLayoutSelect, 'grid');
      await wait(240);
      document.querySelector('.settings-modal-close')?.click();
      await waitForPersonalCenterClosed(settingsWindowHeight);
      await wait(360);
      const layoutRestoredToGrid = !document.querySelector('.recent-grid')?.classList.contains('tile-grid-list');
      // 是否能切回图标网格。切换必须是双向的，不然改完就回不去了。
      const gridLayoutDetailAbsent = !document.querySelector('.recent-grid .tile-list-detail');
      // 图标网格下不该渲染那段路径。网格瓦片只有 95×95，图标下面就一行标题，
      // 多塞一段路径要么把行顶高、要么盖住标题——所以它是列表排布独有的。
      return { launcherLayoutSelectPresent, launcherLayoutDefaultsToGrid, listLayoutApplied, listLayoutColumnCount, listLayoutRowHeight, listLayoutRowWidth, listLayoutGridWidth, listLayoutIconLeftOfLabel, listLayoutDetailText, listLayoutDetailRightOfLabel, listLayoutDetailRightInset, gridLayoutDetailAbsent, listLayoutCollapsedHeight, listLayoutRowGap, listLayoutCollapsedRows, listLayoutToggleVisible, listLayoutExpandedHeight, listLayoutExpandedRows, listLayoutExpandedScrollHeight, listLayoutScrollableWhenExpanded, listLayoutScrollbarGutter, layoutRestoredToGrid, gridLayoutRowHeight, gridLayoutColumnCount, applicationImageCount, applicationLetterIconCount, qqImageCount, qqLetterIconCount, iconTitleWhiteSpace, launcherTitleWhiteSpace, navigationControlCount, profileButtonCount, profileButtonIsCircular, profileOpensSettings, prefersReducedMotion, personalCenterFillsWorkspace, personalCenterHasNoModalOverlay, personalCenterScrollable, personalCenterHeightTransitionSmooth, personalCenterOffsetLeft, personalCenterOffsetTop, personalCenterWidthDelta, personalCenterHeightDelta, settingsAccountDefaultVisible, accountPanelSingleColumn, accountSectionCount, accountSectionsDoNotOverlap, settingsSidebarNavigationWorks, settingsControlTypesGrouped, settingsToggleHeightsUniform, settingsSystemThemeFollowsOs, settingsUpdateEntryDotVisible, settingsUpdateCheckDotVisible, manualUpdateConfirmVisible, manualUpdateConfirmHasDetails, updateConfirmOpenBeforeLeaving, updateConfirmClosedAfterLeaving, updateConfirmAbsentOnReopen, availableWindowHeight, settingsWindowHeight, adaptiveWindowHeight, launcherSearchFocusRestored, shortcutRerecordCtrlSpace, shortcutRecordingResetAfterViewChange, webDavUrlInputPresent, webDavRemotePathDefault, webDavTestButtonPresent, webDavBackupButtonPresent, webDavBackupSelectPresent, webDavRefreshButtonPresent, webDavRestoreButtonPresent, legacySyncButtonsAbsent, bodyFontSize, searchInputFontSize, searchBoxHeight, recentTileCount, recentTitles, recentToggleVisible, recentToggleText, recentInitiallyExpanded, recentCollapsedHeight, recentScrollHeight, recentFirstRowHeight, recentTileWidth, recentIconWidth, recentColumnGap, recentHeightTransitionSmooth, recentExpanded, recentExpandedHeight, recentExpandedScrollHeight, recentCollapseText, recentCollapsedAfterToggle };
    })()
  `) as Promise<RendererSmokeStatus>
}
/**
 * 决定开机自启该写哪个可执行文件路径（纯函数，便于烟测直接验）。
 *
 * **AppImage 下必须用 APPIMAGE 而不是 execPath。**
 *
 * AppImage 运行时是「自挂载」的：它把自身解到一个临时目录（`/tmp/.mount_ToolZenXXXX`），
 * 再从那里启动。于是 `process.execPath` 指向那个挂载点里的可执行文件，而**真实文件路径
 * 只在 APPIMAGE 环境变量里**（这与本文件 cleanupApplicationUpdateDirectory 的注释是同一件事）。
 *
 * 拿 execPath 去写开机自启的后果是静默失效：`~/.config/autostart/toolzen.desktop` 里
 * 记下 `/tmp/.mount_ToolZenXXXX/...`，下次开机那个挂载点早没了，桌面环境静默跳过这条——
 * 用户只会觉得「勾了开机启动但没生效」，而设置页读回来还是「已启用」。
 *
 * 非 AppImage 的 Linux 形态（deb 装到 /opt、解压目录）没有这层挂载，execPath 就是真实路径；
 * Windows / macOS 同理，所以只有「Linux + 有 APPIMAGE」时才覆盖。
 *
 * 拆成纯函数是因为它没法在非 Linux 上端到端跑（process.platform 改不了），
 * 而这条判定的错误恰恰只在 Linux 上才暴露——把决策摊出来才验得了。
 */
function resolveAutoLaunchExecutablePath(options: { platform: string; appImagePath: string; execPath: string }): string {
  const appImagePath = options.appImagePath.trim()
  // 必须是绝对路径才认：APPIMAGE 在某些启动方式下可能是相对路径或空串，
  // 那种值写进 .desktop 的 Exec= 反而会让整条启动项失效。
  if (options.platform === 'linux' && appImagePath && isAbsolute(appImagePath)) return appImagePath
  return options.execPath
}

/**
 * 获取当前平台开机启动可执行路径。
 */
function getAutoLaunchExecutablePath(): string {
  return resolveAutoLaunchExecutablePath({
    platform: process.platform,
    appImagePath: process.env.APPIMAGE || '',
    execPath: process.execPath
  })
}

/**
 * 获取当前平台开机启动参数。
 * 打包版直接启动应用；开发态需要把应用入口传给 Electron。
 */
function getAutoLaunchArgs(): string[] {
  if (app.isPackaged) return []
  const appEntry = process.env.TOOLZEN_AUTOLAUNCH_ENTRY || app.getAppPath()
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
  const desktopEntryPath = join(autostartDirectory, 'toolzen.desktop')
  // ToolZen 开机启动桌面项路径。
  if (!enabled) {
    if (!existsSync(desktopEntryPath)) return
    try {
      unlinkSync(desktopEntryPath)
    } catch {
      // 删除失败时不应阻断设置保存。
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
    'Name=ToolZen',
    'Comment=ToolZen auto launch',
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
    loginItemSettings.name = 'ToolZen'
  }

  app.setLoginItemSettings(loginItemSettings)
  const status = getAutoLaunchStatus()
  // 写入后回读的登录项状态。
  const applied = enabled ? (status.openAtLogin || status.executableWillLaunchAtLogin) : !status.openAtLogin
  // 是否与请求状态一致。
  if (!applied) {
    throw new Error(enabled
      ? '开机自启写入失败，请检查系统启动项权限后重试'
      : '关闭开机自启失败，请到系统启动项中手动取消 ToolZen')
  }
  return {
    requested: enabled,
    openAtLogin: status.openAtLogin,
    applied: true,
    message: enabled ? '开机自启已启用' : '开机自启已关闭'
  }
}
/**
 * 真正重启应用：先登记重启、再退出，由 Electron 的 relauncher 等本进程退干净之后拉起新实例。
 *
 * relaunch 只是登记「等我退了再启动」，它自己不结束进程，所以后面必须紧跟一个 quit。
 * 不传 args：默认照抄 process.argv.slice(1)，命令行开关（例如冒烟用的 --user-data-dir）不会丢。
 * 设置与本地数据都是同步写文件的，走到这里已经在盘上，不用在这儿再刷一遍。
 *
 * 开发模式下 execPath 是 electron.exe，新实例不再是 electron-vite 的子进程，
 * 它那套热重启因此管不到这一个；自测时把新窗口关掉重新 pnpm dev 即可。
 */
function restartApplication(): void {
  app.relaunch()
  app.quit()
}

/**
 * 托盘右键菜单模板。悬浮球那条的文案跟着当前状态翻面：开着就是「隐藏悬浮球」，收起来就是「显示悬浮球」。
 * 菜单是 setContextMenu 时的快照，所以每次状态变化都要 refreshTrayMenu() 重建，否则文案会停在上一轮。
 * click 里再读一次真实状态，不用重建那一刻捕获的值：万一快照真的过期了，也是文案旧、动作对，而不是反着来。
 */
function buildTrayMenuTemplate(): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: '显示 / 隐藏',
      click: () => toggleWindow()
    },
    {
      label: isFloatBallVisible() ? '隐藏悬浮球' : '显示悬浮球',
      click: () => setFloatBallEnabled(!isFloatBallVisible())
    },
    {
      label: '重新启动',
      click: () => restartApplication()
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => app.quit()
    }
  ]
}

/** 重建托盘菜单，让悬浮球那条的文案跟着当前状态翻面（setContextMenu 存的是快照，不重建就不会变）。 */
function refreshTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return
  const menuTemplate = buildTrayMenuTemplate()
  // 托盘右键菜单项。
  trayMenuLabels = menuTemplate
    .map((item) => item.label || '')
    .filter((label): label is string => Boolean(label))
  // 供 smoke 状态上报的菜单文案。
  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate))
}

/**
 * 为 macOS 菜单栏提供透明底的 Z 字模板，其他平台使用应用图标。
 *
 * macOS 菜单栏图标必须主动收敛到 18pt；直接传入应用的 1024px PNG 时，
 * 部分外接屏缩放组合会把位图按原始逻辑尺寸绘制，形成遮挡菜单栏的巨大图标。
 * 显式提供 18px 的 1x 与 36px 的 2x 表示，由 Electron 始终按 18pt 显示。
 */
function createTrayIcon(): Electron.NativeImage {
  if (process.platform !== 'darwin') return nativeImage.createFromPath(applicationIconPath)
  const templateIcon = nativeImage.createFromPath(join(__dirname, '../../build/tray-icon.png'))
  // 只含 Z 字笔画的菜单栏图标原图。
  const useTemplate = !templateIcon.isEmpty()
  // 模板资源缺失时，回退到保留颜色的应用图标。
  const sourceIcon = useTemplate ? templateIcon : nativeImage.createFromPath(applicationIconPath)
  // 用于生成不同缩放倍率的原图。
  if (sourceIcon.isEmpty()) return sourceIcon
  const trayIcon = nativeImage.createEmpty()
  // 使用显式缩放表示的 macOS 菜单栏图标。
  const standardIcon = sourceIcon.resize({ width: 18, height: 18, quality: 'best' })
  // 1x 菜单栏图标。
  const retinaIcon = sourceIcon.resize({ width: 36, height: 36, quality: 'best' })
  // 2x Retina 菜单栏图标。
  trayIcon.addRepresentation({ scaleFactor: 1, dataURL: standardIcon.toDataURL() })
  trayIcon.addRepresentation({ scaleFactor: 2, dataURL: retinaIcon.toDataURL() })
  trayIcon.setTemplateImage(useTemplate)
  return trayIcon
}

/**
 * 创建系统托盘（中文右键菜单）。
 */
function createTray(): void {
  const trayIcon = createTrayIcon()
  // 符合当前平台状态栏尺寸的托盘图标。
  tray = new Tray(trayIcon)
  tray.setToolTip('ToolZen')
  refreshTrayMenu()
  // 右键菜单归 setContextMenu，左键单击走这里：呼出/收起主窗体。
  tray.on('click', handleTrayClick)
}
/** 将应用版本拆成用于比较的核心数字与预发布标识。 */
function parseApplicationVersion(version: string): { core: number[]; prerelease: string[] } {
  const normalized = String(version || '').trim().replace(/^v/i, '').split('+', 1)[0]
  // 去掉常见 v 前缀与构建元数据后的版本号。
  const [coreText, prereleaseText = ''] = normalized.split('-', 2)
  // 核心版本与预发布标识原文。
  const core = coreText.split('.').slice(0, 3).map((item) => Number(item) || 0)
  // 核心版本数字段。
  while (core.length < 3) core.push(0)
  return { core, prerelease: prereleaseText ? prereleaseText.split('.') : [] }
}

/** 按语义化版本规则比较两个应用版本，左侧较新时返回正数。 */
function compareApplicationVersions(left: string, right: string): number {
  const leftVersion = parseApplicationVersion(left)
  // 左侧结构化版本。
  const rightVersion = parseApplicationVersion(right)
  // 右侧结构化版本。
  for (let index = 0; index < 3; index += 1) {
    const difference = leftVersion.core[index] - rightVersion.core[index]
    // 当前核心版本段差值。
    if (difference) return difference
  }
  if (!leftVersion.prerelease.length && !rightVersion.prerelease.length) return 0
  if (!leftVersion.prerelease.length) return 1
  if (!rightVersion.prerelease.length) return -1
  const length = Math.max(leftVersion.prerelease.length, rightVersion.prerelease.length)
  // 需要比较的预发布标识段数。
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftVersion.prerelease[index]
    // 左侧当前预发布标识。
    const rightPart = rightVersion.prerelease[index]
    // 右侧当前预发布标识。
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue
    const leftNumeric = /^\d+$/.test(leftPart)
    // 左侧标识是否为纯数字。
    const rightNumeric = /^\d+$/.test(rightPart)
    // 右侧标识是否为纯数字。
    if (leftNumeric && rightNumeric) return Number(leftPart) - Number(rightPart)
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    return leftPart.localeCompare(rightPart)
  }
  return 0
}

/** 向渲染层广播当前应用更新状态。 */
function emitApplicationUpdateState(): void {
  // 悬浮球那颗红点不跟主窗体共命运，先推它：主窗体没建好或已销毁不该连红点一起吞掉。
  sendFloatBallUpdateState()
  // 主窗体与个人中心窗口都要推。
  //
  // 「立即更新」这个入口就在个人中心里，而个人中心是独立窗口——只推主窗体的话，
  // 用户在那儿点完更新，进度与结果一个都看不到，只能自己发现要去盯悬浮球那颗红点。
  broadcastToAppWindows('settings:update-state-changed', applicationUpdateState)
}

/** 从完整状态中提取手动检查接口的稳定返回字段。 */
function toUpdateCheckResult(state: AppUpdateState): UpdateCheckResult {
  return {
    currentVersion: state.currentVersion,
    latestVersion: state.latestVersion,
    updateAvailable: state.updateAvailable,
    notes: state.notes,
    sizeBytes: state.sizeBytes,
    sha256: state.sha256,
    downloadUrl: state.downloadUrl,
    publishedAt: state.publishedAt,
    message: state.message,
    checkedAt: state.checkedAt,
    // 最低支持门槛：渲染层据此把「必须升级」做成常驻提示，而不是一次性的红点。
    upgradeRequired: state.upgradeRequired,
    upgradeReason: state.upgradeReason
  }
}

/** 查询当前平台与架构的最高发布版本，并更新全局状态。 */
async function checkApplicationUpdate(settings: Settings): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion()
  // 当前安装版本。
  const checkedAt = new Date().toISOString()
  // 本次检查时间。
  if (process.env.TOOLZEN_SMOKE_UPDATE_AVAILABLE === '1' && availableApplicationRelease) {
    applicationUpdateState = {
      ...applicationUpdateState,
      currentVersion,
      checkedAt,
      phase: 'available',
      message: `发现新版本 ${availableApplicationRelease.version}`
    }
    emitApplicationUpdateState()
    return toUpdateCheckResult(applicationUpdateState)
  }
  applicationUpdateState = {
    ...applicationUpdateState,
    currentVersion,
    phase: 'checking',
    progress: 0,
    downloadedBytes: 0,
    message: '正在检查更新'
  }
  emitApplicationUpdateState()
  try {
    const query = new URLSearchParams({ platform: process.platform, arch: process.arch })
    // 当前运行目标查询参数。
    const release = await requestServer<AppReleaseWithThresholds | null>(settings, `/api/app/releases/latest?${query.toString()}`)
    // 服务端返回的最高已发布版本（含可选的升级门槛字段）。
    const updateAvailable = Boolean(release && compareApplicationVersions(release.version, currentVersion) > 0)
    // 最高发布版本是否高于当前版本。
    // 服务端说必须升级吗？老服务端不回这几个字段，此时一律当 false——把"没说"当"没事"。
    const upgradeRequired = Boolean(release?.upgradeRequired)
    // 需要升级的原因。
    const upgradeReason = upgradeRequired ? String(release?.upgradeReason || '') : ''
    availableApplicationRelease = updateAvailable ? release : null
    applicationUpdateState = {
      currentVersion,
      latestVersion: release?.version || null,
      updateAvailable,
      notes: updateAvailable ? release?.notes || '' : '',
      sizeBytes: updateAvailable ? Number(release?.sizeBytes || 0) : 0,
      sha256: updateAvailable ? release?.sha256 || '' : '',
      downloadUrl: updateAvailable ? release?.downloadUrl || null : null,
      publishedAt: updateAvailable ? release?.publishedAt || null : null,
      message: updateAvailable ? `发现新版本 ${release?.version}` : '当前已是最新版本',
      checkedAt,
      upgradeRequired,
      upgradeReason,
      // 必须升级时把 phase 推到 available，让悬浮球红点与账户页提示能亮起来；
      // 光靠 updateAvailable 是不够的——门槛可能由版本号以外的原因触发（apiLevel 偏低）。
      phase: updateAvailable || upgradeRequired ? 'available' : 'idle',
      progress: 0,
      downloadedBytes: 0
    }
    emitApplicationUpdateState()
    return toUpdateCheckResult(applicationUpdateState)
  } catch (error) {
    const reason = error instanceof Error ? error.message : '未知错误'
    // 更新检查失败原因。
    applicationUpdateState = {
      ...applicationUpdateState,
      currentVersion,
      checkedAt,
      // 检查失败时**保留**上一次的门槛结论：网络抖一下不该把「必须升级」的提示抹掉，
      // 也不该反过来把提示凭空立起来。这里只改 message/phase。
      phase: applicationUpdateState.updateAvailable || applicationUpdateState.upgradeRequired ? 'available' : 'error',
      message: `检查更新失败：${reason}`
    }
    emitApplicationUpdateState()
    return toUpdateCheckResult(applicationUpdateState)
  }
}

/** 停止启动延迟与每日更新检查定时器。 */
function stopApplicationUpdateScheduler(): void {
  if (applicationUpdateStartupTimer) clearTimeout(applicationUpdateStartupTimer)
  if (applicationUpdateTimer) clearInterval(applicationUpdateTimer)
  applicationUpdateStartupTimer = null
  applicationUpdateTimer = null
}

/** 按当前设置启动每日静默更新检查。 */
function startApplicationUpdateScheduler(): void {
  stopApplicationUpdateScheduler()
  if (!readData().settings.autoUpdate) return
  const runSilentCheck = (): void => {
    // 下载中不碰更新状态：静默检查会整体重写 applicationUpdateState，
    // 会把 phase 从 downloading 拨走，进度弹窗跟着消失，而下载还在后台跑。
    if (applicationUpdateDownloadTask) return
    void checkApplicationUpdate(readData().settings)
  }
  // 静默检查入口；只更新状态，不触发任何渲染层弹窗。
  applicationUpdateStartupTimer = setTimeout(runSilentCheck, applicationUpdateStartupDelayMs)
  applicationUpdateTimer = setInterval(runSilentCheck, applicationUpdateIntervalMs)
}

/**
 * 记下最新的反馈未读数，并同步给两个 App 窗口。
 *
 * notify 只在轮询那条路上传 true：用户正在反馈页里翻列表、点开工单时未读数也会变，
 * 那时候再弹一条系统通知是在提醒他看眼前的东西。
 * 数字只在「变大」时通知——从 3 降到 1 是他自己读掉的，不该再响一次。
 */
function applyFeedbackUnread(unread: unknown, options: { notify?: boolean } = {}): number {
  const next = typeof unread === 'number' && Number.isFinite(unread) && unread > 0 ? Math.floor(unread) : 0
  // 规范化后的未读数。
  if (next === feedbackUnreadCount) return next
  const grew = next > feedbackUnreadCount
  // 是否有新回复进来。
  feedbackUnreadCount = next
  broadcastToAppWindows('feedback:unread-changed', next)
  if (options.notify && grew) {
    showSystemNotification('ToolZen 反馈有新回复', `你有 ${next} 条反馈收到了官方回复，可在「个人中心 - 反馈与意见」查看。`)
  }
  return next
}

/**
 * 静默查一次反馈未读数。
 *
 * 未登录直接跳过：这个接口要登录态，匿名调只会换回一个 401，还会顺带把本地会话判成过期。
 * 失败也不抛：红点宁可停在上一次的数字，也不该因为一次网络抖动闪一下。
 */
async function pollFeedbackUnread(): Promise<void> {
  const data = readData()
  // 当前应用数据。
  if (data.currentUserId == null || !data.settings.serverToken) return
  try {
    const result = await requestServer<{ unread: number }>(data.settings, '/api/user/feedback/unread')
    // 服务端返回的未读数。
    applyFeedbackUnread(result.unread, { notify: true })
  } catch {
    // 静默失败：这只是一颗红点，不值得打断用户。
  }
}

/** 停止启动延迟与反馈未读轮询定时器。 */
function stopFeedbackUnreadScheduler(): void {
  if (feedbackUnreadStartupTimer) clearTimeout(feedbackUnreadStartupTimer)
  if (feedbackUnreadTimer) clearInterval(feedbackUnreadTimer)
  feedbackUnreadStartupTimer = null
  feedbackUnreadTimer = null
}

/** 启动反馈未读轮询。未登录时也照常跑：中途登录了不用等下一次启动才亮红点。 */
function startFeedbackUnreadScheduler(): void {
  stopFeedbackUnreadScheduler()
  const runSilentCheck = (): void => {
    void pollFeedbackUnread()
  }
  // 静默拉取入口。
  feedbackUnreadStartupTimer = setTimeout(runSilentCheck, feedbackUnreadStartupDelayMs)
  feedbackUnreadTimer = setInterval(runSilentCheck, feedbackUnreadIntervalMs)
}

/** 退出登录 / 登录态失效时清掉未读数，红点不能跟着上一个账号留在界面上。 */
function resetFeedbackUnread(): void {
  if (!feedbackUnreadCount) return
  feedbackUnreadCount = 0
  broadcastToAppWindows('feedback:unread-changed', 0)
}

/*
 * ============================ 插件定时任务 ============================
 *
 * 与上面两个调度器（更新检查、反馈轮询）不同，这里的任务来自**插件**，宿主不预设任何周期：
 * 任务表存在 AppData.pluginSchedules 里，由插件通过 api.requestSchedule 增删。
 *
 * 两个不显然的设计点：
 *
 * 1. **单一定时器，不每个任务一个 timer。** 任务少的时候两者都行，但插件可以申请多个任务，
 *    而 setTimeout 的延迟上限是 2^31-1 毫秒（约 24.8 天）——超过这个数的延迟会被静默截断成
 *    立即触发，一个「每月 1 号」的任务会变成每秒疯狂触发。所以统一用一个「最早的那个任务」
 *    定时器，到点后重新扫一遍取下一个最早的。这条上限也因此不必特殊处理。
 *
 * 2. **触发是单向推送，成功与否靠插件回报。** 主进程不知道插件回调里干了什么，所以
 *    successCount / failCount 只能由插件通过 `schedule:report` 如实回报；没回报的记为成功
 *    （回调没抛错是最常见的情况），但**超时未回报**才判定为失败。这与 uTools 的口径一致。
 */

/** 下一个待触发的定时任务定时器。 */
let pluginScheduleTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 已挂载、可接收触发的插件（pluginCode → 该插件的窗口 id 集合）。
 *
 * 插件页挂载时通过 `schedule:ready` 报到，卸载时由渲染层或窗口销毁时移除。触发时如果这里
 * 没有这个插件，说明它没在运行——那就先把它拉起来，等它报到后补发这次触发。
 */
const pluginScheduleReadySenders = new Map<string, Set<number>>()

/** 等待插件报到后补发的触发（pluginCode → 待补发的 code 列表）。 */
const pendingScheduleTriggers = new Map<string, string[]>()

/** 补发等待的时限：超过这个时间插件还没报到，就认为这次拉起失败了。 */
const pendingScheduleTriggerTtlMs = 15000

/**
 * 重排下一个定时任务。
 *
 * 每次任务表变化（增、删、触发完）都要调一次。实现是「全部重算 + 取最早」，
 * 在任务数量（几十个量级）下这点计算量可以忽略，换来的是不需要维护任何增量状态——
 * 那种状态才是这类代码出错的地方。
 */
function reschedulePluginSchedules(): void {
  if (pluginScheduleTimer) clearTimeout(pluginScheduleTimer)
  pluginScheduleTimer = null
  const schedules = readData().pluginSchedules
  if (!schedules.length) return
  const now = Date.now()
  let earliest: number | null = null
  // 最近一次触发时间。
  let earliestCode = ''
  // 最早那个任务的 code。
  for (const record of schedules) {
    const next = computeNextRun(record.trigger, now)
    if (next == null) continue
    if (earliest == null || next < earliest) {
      earliest = next
      earliestCode = record.code
    }
  }
  if (earliest == null) return
  // 延迟可能很长（月级任务），但 setTimeout 上限问题由「到点重算」这条路兜住：
  // 这里按实际差值设，超上限时 Node 会截断成 1ms 立即触发，触发后重算又会发现还没到点，
  // 于是再排一次——不会误触发，只是空转一次。任务量大时才需要更精细的做法，现在不值得。
  pluginScheduleTimer = setTimeout(() => {
    pluginScheduleTimer = null
    void runDuePluginSchedules()
  }, Math.max(0, earliest - now))
  // earliestCode 只为可读性保留：真正触发谁由 runDuePluginSchedules 现算，避免定时器
  // 与任务表之间出现「排的时候是 A、跑的时候应该跑 B」的错位。
  void earliestCode
}

/**
 * 跑一轮到点的任务。
 *
 * **只跑真正到点的**：定时器可能因为上面的上限截断而提前醒来，那时这个任务还不该跑。
 */
async function runDuePluginSchedules(): Promise<void> {
  const now = Date.now()
  const data = readData()
  // 本次真正要触发的任务。
  const due = data.pluginSchedules.filter((record) => {
    const next = computeNextRun(record.trigger, now - 1000)
    return next != null && next <= now
  })
  for (const record of due) {
    await triggerPluginSchedule(record)
  }
  // 触发完可能改了 lastRunAt（一次性任务还会被删掉），重排一次。
  reschedulePluginSchedules()
}

/**
 * 触发一个任务：插件在运行就推事件，不在运行就先把它拉起来。
 *
 * 「拉起」走的是既有的 `plugin:open-request` 通道（开发者专区点「打开调试」用的就是它）——
 * 它会把主窗体唤出并让渲染层打开那个插件。插件页挂载时会发 `schedule:ready` 报到，
 * 那时把这次触发补发给它。
 */
async function triggerPluginSchedule(record: PluginScheduleRecord): Promise<void> {
  const data = readData()
  const plugin = data.plugins.find((item) => item.code === record.pluginCode)
  // 任务所属的插件记录。
  if (!plugin || !plugin.enabled) {
    // 插件被卸载或停用了：任务留着没有意义，直接清掉并记一条日志，
    // 否则它会一直挂在调度器里每轮空跑，用户也看不到任何东西。
    data.pluginSchedules = data.pluginSchedules.filter((item) => item.code !== record.code)
    appendLog(data, 'schedule', record.pluginCode, `Drop schedule ${record.code}: plugin missing or disabled`)
    writeData(data)
    return
  }

  const listeners = pluginScheduleReadySenders.get(record.pluginCode)
  // 该插件已报到的窗口集合。
  if (listeners && listeners.size) {
    // 有人在听：直接推给它。事件里带 pluginCode 是因为宿主分不清窗口里挂的是哪个插件，
    // 由渲染层按 pluginCode 过滤（见 pluginApi.ts 的 onScheduleTrigger）。
    for (const senderId of listeners) {
      const target = webContents.fromId(senderId)
      if (target && !target.isDestroyed()) target.send('schedule:trigger', { pluginCode: record.pluginCode, code: record.code })
    }
  } else {
    // 没人在听：先拉起插件，等它报到后补发。
    const pending = pendingScheduleTriggers.get(record.pluginCode) || []
    pending.push(record.code)
    pendingScheduleTriggers.set(record.pluginCode, pending)
    // 补发有期限：插件起不来（被卸载、加载失败）时不能把这个待发项永远留着。
    setTimeout(() => {
      const current = pendingScheduleTriggers.get(record.pluginCode)
      if (!current) return
      const remaining = current.filter((code) => code !== record.code)
      if (remaining.length) pendingScheduleTriggers.set(record.pluginCode, remaining)
      else pendingScheduleTriggers.delete(record.pluginCode)
    }, pendingScheduleTriggerTtlMs)
    if (mainWindow && !mainWindow.isDestroyed()) {
      showMainWindow()
      mainWindow.webContents.send('plugin:open-request', { pluginCode: record.pluginCode })
    }
  }

  // 一次性任务（时间戳形态）跑完即删；cron 任务记一次执行时间。
  if (typeof record.trigger === 'number') {
    data.pluginSchedules = data.pluginSchedules.filter((item) => item.code !== record.code)
  } else {
    data.pluginSchedules = data.pluginSchedules.map((item) =>
      item.code === record.code ? { ...item, lastRunAt: Date.now() } : item
    )
  }
  writeData(data)
}

/** 停止插件定时任务调度。 */
function stopPluginScheduleScheduler(): void {
  if (pluginScheduleTimer) clearTimeout(pluginScheduleTimer)
  pluginScheduleTimer = null
}

/** 启动插件定时任务调度：按已存的任务表排下一次触发。 */
function startPluginScheduleScheduler(): void {
  stopPluginScheduleScheduler()
  reschedulePluginSchedules()
}

/**
 * 记录一个插件窗口已经可以接收定时任务触发，并补发等待中的那些。
 *
 * 身份从 payload 取（主窗体渲染层注入的 pluginCode），独立窗口 / 悬浮窗则优先用 sender
 * 上登记的上下文——那条路更可信。
 *
 * **主窗体的特殊情况**：主窗体那一个 webContents 会被所有插件复用（切插件不换窗口），
 * 所以同一个 senderId 会先后为不同插件报到。若不清理旧的登记，切走之后宿主仍以为
 * 「那个插件还在听」，触发时把事件推给一个已经不显示它的窗口——事件到了插件侧会被
 * pluginCode 过滤掉，但补发逻辑就此失效（本该拉起插件的那次变成推给空气）。
 */
function markPluginScheduleReady(senderId: number, payload: unknown): boolean {
  const context = pluginWindowContexts.get(senderId)
  // 发送者窗口登记的插件上下文（独立窗口 / 悬浮窗才有）。
  const fromPayload = String((payload && typeof payload === 'object' ? (payload as { pluginCode?: unknown }).pluginCode : '') || '').trim()
  const pluginCode = context?.pluginCode || fromPayload
  if (!pluginCode) return false
  // 同一个 sender 之前为别的插件报过到：先把那些登记摘掉。
  for (const [code, senders] of pluginScheduleReadySenders) {
    if (code === pluginCode) continue
    if (senders.delete(senderId) && !senders.size) pluginScheduleReadySenders.delete(code)
  }
  const senders = pluginScheduleReadySenders.get(pluginCode) || new Set<number>()
  senders.add(senderId)
  pluginScheduleReadySenders.set(pluginCode, senders)

  // 有等待补发的触发：现在补出去。这就是「插件没运行也能被拉起」的落地点。
  const pending = pendingScheduleTriggers.get(pluginCode)
  if (pending && pending.length) {
    pendingScheduleTriggers.delete(pluginCode)
    const target = webContents.fromId(senderId)
    if (target && !target.isDestroyed()) {
      for (const code of pending) target.send('schedule:trigger', { pluginCode, code })
    }
  }
  return true
}

/** 窗口销毁时摘掉它的报到登记，避免往一个不存在的 webContents 推事件。 */
function forgetPluginScheduleReady(senderId: number): void {
  for (const [code, senders] of pluginScheduleReadySenders) {
    if (senders.delete(senderId) && !senders.size) pluginScheduleReadySenders.delete(code)
  }
}

/**
 * 申请一个定时任务。
 *
 * **不弹确认框。** uTools 的 requestSchedule 会向用户弹一个授权申请，我们这里不弹：权限已经由
 * manifest 的 `schedule:request` 声明、商店页向用户展示过，再弹一次是重复确认；而且弹框要等
 * 用户操作，会让这个 Promise 挂很久。代价是用户看不到「这个插件刚加了个任务」——
 * 这一条记进操作日志，并在插件详情页可以看到任务数（后续可做）。
 */
function requestPluginSchedule(payload: unknown): { ok: boolean; code?: string; message?: string } {
  const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const pluginCode = String(input.pluginCode || '').trim()
  // 申请方插件编码（渲染层注入）。
  if (!pluginCode) return { ok: false, message: '缺少插件身份' }
  const validation = validateScheduleRequest(input)
  if (!validation.ok) return { ok: false, message: validation.message }
  const data = readData()
  if (!data.plugins.some((item) => item.code === pluginCode)) return { ok: false, message: '插件不存在或已卸载' }
  const request = validation.value
  // 每个插件的任务数上限：一个插件申请上千个任务会让调度器每轮扫很久，也会把数据文件撑大。
  const owned = data.pluginSchedules.filter((item) => item.pluginCode === pluginCode)
  if (owned.length >= 20 && !owned.some((item) => item.code === request.code)) {
    return { ok: false, message: '单个插件最多申请 20 个定时任务' }
  }
  const existing = owned.find((item) => item.code === request.code)
  // 同 code 已存在时的原记录。
  if (existing) {
    // 同 code 视为更新（与 uTools 一致）：改了 trigger 就地生效，计数保留。
    data.pluginSchedules = data.pluginSchedules.map((item) =>
      item.pluginCode === pluginCode && item.code === request.code
        ? { ...item, title: request.title || item.title, trigger: request.trigger }
        : item
    )
  } else {
    data.pluginSchedules = [...data.pluginSchedules, {
      pluginCode,
      code: request.code,
      title: request.title || request.code,
      trigger: request.trigger,
      successCount: 0,
      failCount: 0,
      lastRunAt: null,
      lastStatus: null
    }]
  }
  appendLog(data, 'schedule', pluginCode, `${existing ? 'Update' : 'Create'} schedule ${request.code}`)
  writeData(data)
  reschedulePluginSchedules()
  return { ok: true, code: request.code }
}

/** 列出某个插件申请过的定时任务。 */
function listPluginSchedules(payload: unknown): unknown[] {
  const pluginCode = String((payload && typeof payload === 'object' ? (payload as { pluginCode?: unknown }).pluginCode : '') || '').trim()
  if (!pluginCode) return []
  return readData().pluginSchedules
    .filter((item) => item.pluginCode === pluginCode)
    .map((item) => ({
      code: item.code,
      title: item.title,
      trigger: item.trigger,
      successCount: item.successCount,
      failCount: item.failCount,
      lastRunAt: item.lastRunAt,
      lastStatus: item.lastStatus
    }))
}

/**
 * 移除一个定时任务。
 *
 * 与 uTools 的差异：它按 code 找不到会抛错，我们回 `false`——插件拿一个布尔值比接一个异常好用，
 * 而且「任务已经不在了」本来就是个正常结果（可能刚被别的路径清掉）。
 */
function removePluginSchedule(payload: unknown): boolean {
  const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const pluginCode = String(input.pluginCode || '').trim()
  const code = String(input.code || '').trim()
  if (!pluginCode || !code) return false
  const data = readData()
  const before = data.pluginSchedules.length
  // 只删自己的：别的插件拿了 code 也删不掉。
  data.pluginSchedules = data.pluginSchedules.filter((item) => !(item.pluginCode === pluginCode && item.code === code))
  if (data.pluginSchedules.length === before) return false
  appendLog(data, 'schedule', pluginCode, `Remove schedule ${code}`)
  writeData(data)
  reschedulePluginSchedules()
  return true
}

/** 插件回报一次执行的成败，用于维护计数。 */
function reportPluginScheduleRun(payload: unknown): boolean {
  const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const pluginCode = String(input.pluginCode || '').trim()
  const code = String(input.code || '').trim()
  if (!pluginCode || !code) return false
  const status = input.status === 'failed' ? 'failed' : 'success'
  const data = readData()
  const record = data.pluginSchedules.find((item) => item.pluginCode === pluginCode && item.code === code)
  if (!record) return false
  data.pluginSchedules = data.pluginSchedules.map((item) =>
    item.pluginCode === pluginCode && item.code === code ? applyRunResult(item, status, Date.now()) : item
  )
  writeData(data)
  return true
}

/** 根据服务端相对地址生成同源安装包下载 URL。 */
function resolveApplicationUpdateUrl(settings: Settings, downloadPath: string): string {
  const baseUrl = new URL((settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '') + '/')
  // 当前应用服务端基址。
  const downloadUrl = new URL(downloadPath, baseUrl)
  // 解析后的安装包 URL。
  if (downloadUrl.origin !== baseUrl.origin || !downloadUrl.pathname.startsWith('/api/app/releases/')) {
    throw new Error('服务端返回了无效的安装包地址')
  }
  return downloadUrl.toString()
}

/**
 * Linux 上直接安装已下载的 .deb，绕开系统的「应用中心」。
 *
 * **为什么不走 `shell.openPath`。** 那条路在 Ubuntu 上会落到 App Center（snap `snap-store`），
 * 而它的本地 deb 页面有两个改不掉的问题（都在它自己那边，deb 里怎么写都影响不到）：
 *
 * 1. 描述里的非 ASCII 字符全变 `?`。App Center 用 PackageKit 的 `GetDetailsLocal` 取包信息，
 *    而 canonical 的 packagekit.dart 没给事务带 `locale` 提示，packagekitd 就按 `C` locale
 *    处理控制文件（canonical/packagekit.dart#30）。本机复现过：同一个包，事务带
 *    `locale=zh_CN.UTF-8` 取回正常中文，不带就是 `?`。上游 ubuntu/app-center#1923。
 * 2. 只要**包名**装过任何版本，按钮就永远是灰的「已安装」，哪怕本地文件版本更高
 *    （`local_deb_model.dart` 的 `isInstalled` 只比 `info == installed`，不比版本号）。
 *    上游 ubuntu/app-center#2190，修复 PR #2217 尚未合入。
 *
 * 交给 apt 就没这两个问题：apt 自己按 Debian 版本序比较，描述也由 dpkg 原样保留 UTF-8。
 *
 * **提权用 pkexec。** 它经由 polkit 认证，GNOME 会话里由 gnome-shell 提供认证代理，
 * 用户会看到系统原生的密码框——和 App Center 自己弹的是同一个。用 `apt-get install`
 * 而不是 `dpkg -i`：前者会把依赖一起补齐，后者缺依赖就留个烂摊子。
 *
 * **必须等 apt 跑完再退出。** pkexec 会给子进程设 `PR_SET_PDEATHSIG=SIGTERM`，这个属性
 * 跨 execve 保留，所以父进程一退，正在跑的 apt 会被内核直接杀掉、装到一半。原先那条
 * 「拉起安装器 300ms 后就 app.quit()」在 Windows 上没问题（NSIS 是独立进程），在这里
 * 却会把安装打断，所以这条分支要等子进程收尾。
 */
async function installDebPackage(filePath: string): Promise<void> {
  applicationUpdateInstallerRunning = true
  // 先立旗再 spawn：before-quit 的拦截窗口必须从进程存在的那一刻起就生效。
  try {
    const child = spawn(
      'pkexec',
      [
        'apt-get',
        // 装 100MB 的包要十几秒，界面上那条「正在启动安装程序」会一直挂着，说清楚它在干什么。
        // 顺带把 dpkg 锁的等待限成 60 秒：apt 默认会无限期排队等锁（比如撞上 unattended-upgrades），
        // 而这段时间 before-quit 正挡着退出——不设上限就成了「点了退出没反应」。
        // 超时让 apt 自己报错退出，比挂在那里强。
        '-o', 'DPKG::Lock::Timeout=60',
        'install', '-y', filePath
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: false,
        // 任何 debconf 交互都走默认值，别在无终端的情况下把安装卡住。
        env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' }
      }
    )
    // 提权安装子进程；stderr 留着，授权失败之类的原因只能从这里拿到。
    const stderrChunks: Buffer[] = []
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 20) stderrChunks.push(chunk)
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      child.once('spawn', resolvePromise)
      child.once('error', rejectPromise)
    })
    const exitCode = await new Promise<number | null>((resolvePromise) => {
      child.once('close', (code) => resolvePromise(code))
    })
    // 安装结果退出码；被信号杀掉时为 null。
    if (exitCode !== 0) {
      const detail = Buffer.concat(stderrChunks).toString('utf8').trim().split('\n').slice(-3).join('；')
      // pkexec / apt 自己报的原因，取末尾几行够定位即可。
      const reason = exitCode === null ? '安装被中断' : exitCode === 126 ? '授权被取消' : `安装程序退出码 ${exitCode}`
      throw new Error(detail ? `${reason}：${detail}` : reason)
    }
  } finally {
    applicationUpdateInstallerRunning = false
  }
}

/**
 * 在 PATH 里找一个可执行文件，返回绝对路径；找不到返回 null。
 *
 * 用来判断能不能走 pkexec 提权那条路。不能只信 `which` 命令：那要先 spawn 一个进程，
 * 而这里只需要一个「有没有」的答案。
 */
function resolveExecutableOnPath(name: string): string | null {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!directory) continue
    const candidate = join(directory, name)
    // PATH 里的候选路径。
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    } catch {
      // 权限或竞态读不到就跳过，继续看下一段。
    }
  }
  return null
}

/** 启动已下载的安装包，并在安装器成功拉起后退出当前应用。 */
async function launchApplicationInstaller(filePath: string): Promise<void> {
  const extension = extname(filePath).toLowerCase()
  // 安装包扩展名。
  if (process.platform === 'linux' && extension === '.deb' && resolveExecutableOnPath('pkexec')) {
    /*
     * 正在以 AppImage 运行、服务端却推来 .deb 时必须停下。
     *
     * 服务端对「一个平台 + 一个架构」只留一条最新发布记录，deb 与 AppImage 没法并列（见
     * README）。装 AppImage 的用户因此可能收到 deb。以前那条路会落到应用中心、多半装不上，
     * 现在这条路是真能装成功的——于是 /opt 下多出一份，用户同时有两个 ToolZen，
     * 而托盘、开机自启、数据目录全都会打架。宁可明确报错，也不要悄悄装出第二份。
     */
    if (process.env.APPIMAGE) {
      throw new Error(`当前是 AppImage 运行形态，而服务端提供的是 .deb 安装包；直接安装会得到两份 ToolZen。请手动执行：sudo apt install "${filePath}"`)
    }
    await installDebPackage(filePath)
    setTimeout(() => app.quit(), 300)
    return
  }
  // 没有 pkexec（非 polkit 的精简桌面）时退回「交给系统安装器」，虽然可能又落回应用中心，
  // 但总比什么都不做好。
  if (process.platform === 'win32' || (process.platform === 'linux' && extension === '.appimage')) {
    if (process.platform === 'linux') chmodSync(filePath, 0o755)
    const child = spawn(filePath, [], { detached: true, stdio: 'ignore', windowsHide: false })
    // 独立安装器进程。
    await new Promise<void>((resolvePromise, rejectPromise) => {
      child.once('spawn', resolvePromise)
      child.once('error', rejectPromise)
    })
    child.unref()
  } else {
    const openError = await shell.openPath(filePath)
    // 系统默认安装器返回的错误文本。
    if (openError) throw new Error(openError)
  }
  setTimeout(() => app.quit(), 300)
}

/** 安装包的下载目录。下载和清理必须共用这一个来源，否则改了一处、另一处就在删别的地方。 */
function getApplicationUpdateDirectory(): string {
  return join(app.getPath('temp'), 'ToolZen', 'updates')
}

/**
 * 清掉更新目录里的历史安装包。
 *
 * 一个安装包两百兆上下，而下载目录在系统临时区——只有系统自己的磁盘清理会去动它，不主动删
 * 就是每升一级版本在盘上多留一份。顺带也清掉崩溃留下的 `.download` 半成品：那种残件只有
 * 下载流程自己的 catch 会删，进程被杀就永远留着了。
 *
 * keepNames 里的三样都不能删：
 * - keepPath 是本次正要拉起的安装包，删了就没得装；
 * - process.execPath / APPIMAGE 是正在运行的自己。Linux 的 AppImage 更新是下载完直接 spawn，
 *   新版本就跑在这个目录里；而 AppImage 会自挂载，execPath 指向挂载点而不是原文件，真实路径
 *   只在 APPIMAGE 环境变量里。POSIX 下删掉正在运行的文件既不报错、进程也照跑，所以这里不拦
 *   一下就会把用户刚更新好的客户端从盘上抹掉，下次直接没得启动。
 *
 * 按文件名比而不是按全路径：只处理这一个目录里的东西，宁可多留一个同名文件也不能少留一个。
 */
function cleanupApplicationUpdateDirectory(keepPath?: string): void {
  const updateDirectory = getApplicationUpdateDirectory()
  // 应用更新临时目录。
  const keepNames = new Set(
    [keepPath, process.execPath, process.env.APPIMAGE]
      .filter((value): value is string => Boolean(value))
      .map((value) => basename(value))
  )
  // 这一轮必须留下的文件名。
  let removed = 0
  // 真正删掉的个数。
  let busy = 0
  // 被占用、删不掉的个数。
  try {
    if (!existsSync(updateDirectory)) return
    for (const entry of readdirSync(updateDirectory, { withFileTypes: true })) {
      // 只动这一层的普通文件：目录和符号链接一概不碰，别让一个清缓存的函数变成递归删除。
      if (!entry.isFile() || keepNames.has(entry.name)) continue
      try {
        rmSync(join(updateDirectory, entry.name), { force: true })
        removed += 1
      } catch {
        // Windows 上安装器可能还锁着 exe，macOS 上 dmg 可能还挂载着，Linux 上 AppImage 可能还在跑。
        // 删不掉一个不该连累其余的，也不值得报错——下次启动再删就是了。
        busy += 1
      }
    }
  } catch (error) {
    // 清理是纯家务事：无论失败在哪一步，都不能让更新流程或启动流程跟着出错。
    console.warn('[ToolZen] Failed to clean update cache:', error)
  }
  if (removed || busy) console.log(`[ToolZen] Update cache cleaned: removed ${removed}, in use ${busy}`)
}

/** 流式下载安装包、校验 SHA-256 并启动系统安装流程。 */
async function performApplicationUpdate(): Promise<boolean> {
  const settings = readData().settings
  // 当前服务端连接设置。

  /*
   * 下载前先重新拉一次发布信息，把候选版本刷新到最新的那一条。
   *
   * 「立即更新」用的候选版本来自上一次「检查更新」，那可能是几分钟甚至几小时前的。
   * 这中间管理员重新打包并上传了安装包的话，sizeBytes 与 sha256 都跟着变了——
   * 继续拿旧元数据去校验刚下下来的新文件，必然以「安装包下载不完整」告终，
   * 而用户完全不知道为什么，只能反复重试。
   *
   * 拉取失败不阻断：网络抖一下不该连重试的机会都没有，退回用现有的候选版本继续。
   * 拉取成功但确实没有新版本了（管理员下架了那个发布）时，下面的 release 会是 null，
   * 照常报「没有可安装的新版本」。
   */
  await checkApplicationUpdate(settings).catch(() => null)

  const release = availableApplicationRelease
  // 用户确认安装的当前候选版本；上面刚刷新过。
  if (!release || !release.downloadUrl) throw new Error('没有可安装的新版本，请重新检查更新')
  if (!/^[a-f0-9]{64}$/i.test(release.sha256)) throw new Error('服务端未提供有效的安装包校验值')
  const downloadUrl = resolveApplicationUpdateUrl(settings, release.downloadUrl)
  // 受控的安装包下载地址。
  const updateDirectory = getApplicationUpdateDirectory()
  // 应用更新临时目录。
  mkdirSync(updateDirectory, { recursive: true })
  const installerName = basename(release.fileName) || `ToolZen-${release.version}${process.platform === 'win32' ? '.exe' : ''}`
  // 去除路径成分后的安装包文件名。
  const installerPath = join(updateDirectory, installerName)
  // 校验通过后的安装包路径。
  const temporaryPath = `${installerPath}.${randomUUID()}.download`
  // 下载中的临时文件路径。

  applicationUpdateState = {
    ...applicationUpdateState,
    phase: 'downloading',
    progress: 0,
    downloadedBytes: 0,
    message: `正在下载 ${release.version}`
  }
  emitApplicationUpdateState()
  const abortController = new AbortController()
  // 本次下载的中止句柄，「取消下载」按钮通过它掐断 fetch 与落盘管道。
  applicationUpdateAbortController = abortController
  // 下载期间锁住主窗口可见性：安装包动辄几百 MB，用户切去干别的不该让进度弹窗跟着窗口一起消失。
  // 传 false 是关键——这里只「保持」不「显示」：更新是从个人中心独立窗口点的，
  // 把主窗体顶出来会把用户从那个窗口里拽走。
  acquireMainWindowVisibilityLock(false)
  try {
    const response = await fetch(downloadUrl, { signal: abortController.signal })
    // 安装包下载响应。
    if (!response.ok || !response.body) throw new Error(`安装包下载失败（HTTP ${response.status}）`)
    const declaredSize = Number(response.headers.get('content-length') || release.sizeBytes || 0)
    // 用于计算下载进度的总字节数。
    const digest = createHash('sha256')
    // 安装包 SHA-256 计算器。
    let downloadedBytes = 0
    // 已下载字节数。
    let emittedProgress = -1
    // 最近一次广播的整数进度，避免每个数据块都刷新界面。
    const verifier = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        // 当前下载数据块。
        downloadedBytes += buffer.length
        digest.update(buffer)
        const progress = declaredSize > 0 ? Math.min(99, Math.floor((downloadedBytes / declaredSize) * 100)) : 0
        // 当前整数下载进度；完成校验前最多显示 99%。
        if (progress !== emittedProgress) {
          emittedProgress = progress
          applicationUpdateState = { ...applicationUpdateState, progress, downloadedBytes }
          emitApplicationUpdateState()
        }
        callback(null, buffer)
      }
    })
    // 同步计算哈希与下载进度的透传流。
    await pipeline(response.body as never, verifier, createWriteStream(temporaryPath, { flags: 'wx' }), { signal: abortController.signal })
    if (release.sizeBytes > 0 && downloadedBytes !== release.sizeBytes) throw new Error('安装包下载不完整')
    const actualSha256 = digest.digest('hex')
    // 下载文件的实际 SHA-256。
    if (actualSha256.toLowerCase() !== release.sha256.toLowerCase()) throw new Error('安装包校验失败，文件可能损坏')
    if (existsSync(installerPath)) rmSync(installerPath, { force: true })
    renameSync(temporaryPath, installerPath)
    // 校验过了，从这一刻起旧版本的安装包再没用处；本次要拉起的这个当然要留着。
    cleanupApplicationUpdateDirectory(installerPath)
    applicationUpdateState = {
      ...applicationUpdateState,
      phase: 'ready',
      progress: 100,
      downloadedBytes,
      // 这一步在 Linux 上要弹密码框、跑 apt，可能持续十几秒，别写成「正在启动安装程序」
      // 让用户以为卡住了。Windows / macOS 仍然是拉起安装器就撒手。
      message: process.platform === 'linux'
        ? `新版本 ${release.version} 已下载，请在授权窗口确认以完成安装`
        : `新版本 ${release.version} 已下载，正在启动安装程序`
    }
    emitApplicationUpdateState()
    await launchApplicationInstaller(installerPath)
    return true
  } catch (error) {
    removeApplicationUpdateTemporaryFile(temporaryPath)
    // 用户主动取消不算故障：退回「有新版本可装」，红点留着，随时能重来。
    if (abortController.signal.aborted) {
      applicationUpdateState = {
        ...applicationUpdateState,
        phase: hasPendingApplicationUpdate() ? 'available' : 'idle',
        progress: 0,
        downloadedBytes: 0,
        message: `已取消下载 ${release.version}`
      }
      emitApplicationUpdateState()
      return false
    }
    const reason = error instanceof Error ? error.message : '更新安装失败'
    // 下载或安装失败原因。
    applicationUpdateState = {
      ...applicationUpdateState,
      phase: 'error',
      progress: 0,
      downloadedBytes: 0,
      message: reason
    }
    emitApplicationUpdateState()
    throw new Error(reason)
  } finally {
    // 只在自己还是当前下载时清句柄，别把后一轮下载的句柄误清了。
    if (applicationUpdateAbortController === abortController) applicationUpdateAbortController = null
    releaseMainWindowVisibilityLock()
  }
}

/**
 * 取消正在进行的安装包下载。
 *
 * 只负责掐断下载：临时文件交给 performApplicationUpdate 的 catch 统一删，
 * 免得两处都去动同一个路径。进到 'ready'（已校验完、正在拉起安装器）就不再受理，那一步撤不回来。
 */
function cancelApplicationUpdateDownload(): boolean {
  if (!applicationUpdateAbortController || applicationUpdateState.phase !== 'downloading') return false
  applicationUpdateAbortController.abort()
  return true
}

/**
 * 删除下载中断后残留的 .download 临时文件。
 *
 * Windows 上取消下载时写入流的句柄可能还没关，rmSync 会抛 EBUSY/EPERM。
 * 删不掉不该把「已取消」变成「更新失败」——留着，交给下次启动的 cleanupApplicationUpdateDirectory 扫掉。
 */
function removeApplicationUpdateTemporaryFile(temporaryPath: string): void {
  if (!existsSync(temporaryPath)) return
  try {
    rmSync(temporaryPath, { force: true })
  } catch (error) {
    console.warn('[ToolZen] 清理更新临时文件失败，留待下次启动清理：', error)
  }
}

/** 复用正在进行的下载任务，防止确认按钮被连续点击后启动多个安装器。 */
function downloadAndInstallApplicationUpdate(): Promise<boolean> {
  if (applicationUpdateDownloadTask) return applicationUpdateDownloadTask
  applicationUpdateDownloadTask = performApplicationUpdate().finally(() => {
    applicationUpdateDownloadTask = null
  })
  return applicationUpdateDownloadTask
}
/**
 * 校验导入备份数据。
 */
function assertBackupData(value: unknown): asserts value is AppData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid backup file')
  const candidate = value as Partial<AppData>
  // 待校验的备份对象。
  const arrayFields = ['users', 'plugins', 'devPlugins', 'logs', 'searchHistory', 'recentLaunchers', 'pinnedLaunchers'] as const
  // 允许缺失、但一旦出现就必须为数组的备份集合字段。
  for (const field of arrayFields) {
    if (candidate[field] !== undefined && !Array.isArray(candidate[field])) throw new Error(`Invalid backup field: ${field}`)
  }
  if (!Array.isArray(candidate.plugins)) throw new Error('Invalid backup field: plugins')
  if (!candidate.settings || typeof candidate.settings !== 'object' || Array.isArray(candidate.settings)) {
    throw new Error('Invalid backup field: settings')
  }
  if (candidate.currentUserId !== undefined && candidate.currentUserId !== null && !Number.isFinite(candidate.currentUserId)) {
    throw new Error('Invalid backup field: currentUserId')
  }
}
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
    console.warn('[ToolZen] Failed to apply auto launch after import:', error)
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
    console.warn('[ToolZen] Failed to apply auto launch after WebDAV restore:', error)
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
 * 通过业务后端代理上传图片（头像与反馈截图共用）。
 * 图床 Token 只保存在服务端环境变量，桌面端永不接触密钥。
 *
 * scene 只影响服务端那条操作日志和错误提示里的称呼，通道、格式与体积上限两边一致。
 */
async function uploadImageToImageBed(payload: { dataBase64: string; mimeType?: string; fileName?: string; scene?: 'avatar' | 'feedback' }): Promise<{ url: string; src: string }> {
  const settings = readData().settings
  // 当前本地设置。
  const scene = payload.scene === 'feedback' ? 'feedback' : 'avatar'
  // 上传场景。
  const subject = scene === 'feedback' ? '截图' : '头像'
  // 提示语里的主体称呼。
  const mimeType = (payload.mimeType || 'image/jpeg').split(';')[0].trim() || 'image/jpeg'
  // 上传 MIME 类型。
  if (!/^image\/(jpeg|jpg|png|webp|gif)$/i.test(mimeType)) throw new Error(`仅支持 JPG / PNG / WebP / GIF ${subject}`)
  const base64Body = payload.dataBase64.includes(',') ? payload.dataBase64.split(',').pop() || '' : payload.dataBase64
  // 去掉 data URL 前缀后的 base64 内容。
  if (!base64Body) throw new Error(`${subject}数据为空`)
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
        fileName: payload.fileName || `toolzen-${scene}-${Date.now()}.jpg`,
        scene
      })
    })
    // 后端代理上传响应。
    const payloadJson = await response.json() as ServerResponse<{ url: string; src: string }>
    // 后端统一响应体。
    if (!response.ok || payloadJson.code >= 400) {
      throw new Error(payloadJson.message || `${subject}上传失败（HTTP ${response.status}）`)
    }
    if (!payloadJson.data?.url) throw new Error(`后端未返回${subject}地址`)
    return payloadJson.data
  } catch (error) {
    const message = error instanceof Error ? error.message : `${subject}上传失败`
    // 后端代理错误信息。
    if (/ECONNREFUSED|fetch failed|Failed to fetch|network|ENOTFOUND/i.test(message)) {
      throw new Error('无法连接业务后端，请先执行 pnpm dev:server，并在 server/.env 配置 IMAGE_BED_TOKEN')
    }
    if (/Unauthorized|未授权|401/i.test(message)) {
      throw new Error(`后端拒绝${subject}上传，请确认已重启最新 server，且未强制要求登录同步`)
    }
    if (/IMAGE_BED_TOKEN/i.test(message)) {
      throw new Error('服务端未配置 IMAGE_BED_TOKEN，请写入 server/.env 后重启后端')
    }
    throw new Error(message)
  }
}

/**
 * 弹出插件根目录选择框，取消时返回空串。
 *
 * 无宿主窗口时必须走 runWithVisibleNativeDialog：主窗口是失焦即隐藏的启动器，系统对话框一弹出
 * 就会把焦点抢走，不占着可见锁的话，用户选目录时身后的窗口已经没了。
 *
 * 开发者专区窗口自己就是常驻窗口，直接把对话框挂在它身上——反过来走可见锁只会把
 * 隐藏着的主窗口硬拽出来，用户身后凭空多一个启动器。
 */
async function pickPluginDirectory(ownerWindow?: BrowserWindow | null): Promise<string> {
  const options = { title: '选择插件构建产物 dist 目录', properties: ['openDirectory' as const] }
  // 目录选择参数。
  if (ownerWindow && !ownerWindow.isDestroyed()) {
    const result = await dialog.showOpenDialog(ownerWindow, options)
    // 目录选择结果。
    return result.canceled ? '' : (result.filePaths[0] || '')
  }
  return runWithVisibleNativeDialog(async (mainOwnerWindow) => {
    // 传 mainOwnerWindow 让对话框挂在主窗口上（模态），而不是变成一个独立的顶层窗口。
    const result = mainOwnerWindow
      ? await dialog.showOpenDialog(mainOwnerWindow, options)
      : await dialog.showOpenDialog(options)
    // 目录选择结果。
    return result.canceled ? '' : (result.filePaths[0] || '')
  })
}

/**
 * 平台服务商的一个模型：发给上游用 id，界面上显示 label。
 *
 * 额度是按模型算的，所以每条自带今天的用量——后台既能给单个模型设次数，也能给
 * 整个账号设总数，服务端取更严的那个填进来，客户端照着显示就行。
 */
type AiChatModelOption = {
  id: string
  label: string
  kind?: 'chat' | 'image'
  dailyFreeLimit: number
  usedToday: number
  remaining: number
  /** 这个模型对当前账号不限量；为真时上面三个数字只作参考。 */
  unlimited: boolean
}

/** 服务端下发的平台 AI 配置，含票据与签名密钥。 */
type AiChatPlatformConfig = {
  enabled: boolean
  reason: string
  models: AiChatModelOption[]
  defaultModel: string
  ticket: string
  signKey: string
  expiresAt: number
  /**
   * 插件 AI 调用的今日额度。
   *
   * **与 `models[].remaining` 是两回事**：那个是内置对话的额度（按模型算），
   * 这个是插件共用的那一档（服务端单开一张表）。插件界面要显示的是这个。
   *
   * 老服务端没有这个字段，所以是可选的——读的时候要兜住 undefined，
   * 否则插件那边会拿到 `undefined.remaining` 直接炸。
   */
  pluginQuota?: { dailyLimit: number; usedToday: number; remaining: number; unlimited: boolean }
}

/** 可以交给渲染层的平台 AI 配置：票据与签名密钥留在主进程，不下发。 */
type AiChatPublicConfig = Omit<AiChatPlatformConfig, 'ticket' | 'signKey' | 'expiresAt'> & { loggedIn: boolean }

/** 平台 AI 服务的票据与签名密钥，只活在主进程内存里。 */
let aiChatTicket: { value: string; signKey: string; expiresAt: number } | null = null
// 当前票据；为空时向服务端换一张。

/** 进行中的平台 AI 流式请求，键是本次请求的业务 id。 */
const aiChatStreams = new Map<string, AbortController>()

/**
 * 拉取平台 AI 配置并换一张票据。
 *
 * 票据与签名密钥到此为止：返回给渲染层的那份会被剥掉这两项。签名是要在下面 postSignedAiChat
 * 里现算的，把密钥交给渲染层等于把「请求必须由本进程发起」这条约束自己拆掉。
 */
async function fetchAiChatPlatformConfig(): Promise<AiChatPlatformConfig> {
  const data = readData()
  // 当前应用数据。
  if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
  const config = await requestServer<AiChatPlatformConfig>(data.settings, '/api/user/ai-chat/config')
  // 服务端下发的配置。
  if (config.ticket && config.signKey) {
    aiChatTicket = { value: config.ticket, signKey: config.signKey, expiresAt: config.expiresAt }
  }
  return config
}

/**
 * 用票据签名发起一次 POST。
 *
 * 签名覆盖「时间戳 + nonce + 请求体摘要」三样，缺一样都会被服务端拒掉：抓包拿到的那一份请求
 * 既出不了 60 秒的时间窗，也因为 nonce 已被记录而重放不了第二次。请求体必须是紧凑 JSON，
 * 服务端拿解析后的对象重新 stringify 再算摘要，两边才对得上。
 */
async function postSignedAiChat(path: string, payload: unknown, signal: AbortSignal): Promise<Response> {
  if (!aiChatTicket) await fetchAiChatPlatformConfig()
  const ticket = aiChatTicket
  // 本次使用的票据。
  if (!ticket) throw new Error('AI 服务票据获取失败，请重试')
  const data = readData()
  // 当前应用数据。
  const body = JSON.stringify(payload)
  // 请求体。
  const timestamp = String(Date.now())
  // 请求时间戳。
  const nonce = randomUUID()
  // 一次性请求标识。
  const bodyHash = createHash('sha256').update(body).digest('hex')
  // 请求体摘要。
  const signature = createHmac('sha256', ticket.signKey).update(`${timestamp}.${nonce}.${bodyHash}`).digest('hex')
  // 请求签名。
  const baseUrl = (data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
  // 规范化后的服务端地址。
  return fetch(baseUrl + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AI-Ticket': ticket.value,
      'X-AI-Timestamp': timestamp,
      'X-AI-Nonce': nonce,
      'X-AI-Body-Hash': bodyHash,
      'X-AI-Signature': signature
    },
    body,
    signal
  })
}

/** 把服务端的错误响应转成一句用户能看懂的话。 */
function describeAiChatError(status: number, raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { message?: string }
    // 服务端统一响应体。
    if (parsed?.message) return parsed.message
  } catch {
    /* 正文不是 JSON，走下面的兜底 */
  }
  return `AI 服务返回异常（HTTP ${status}）`
}

/** 服务端下发的翻译服务状态。**不含上游地址、密钥与模型名**——它们只在服务端。 */
type AiTranslateConfig = {
  enabled: boolean
  reason: string
  /** 翻译这一档的今日额度。与 AI 对话、插件 AI 是三笔分开的账。 */
  quota?: { dailyLimit: number; usedToday: number; remaining: number; unlimited: boolean }
  ticket: string
  signKey: string
  expiresAt: number
}

/** 翻译服务的票据与签名密钥，只活在主进程内存里。 */
let aiTranslateTicket: { value: string; signKey: string; expiresAt: number } | null = null
// 当前翻译票据；为空时向服务端换一张。

/** 进行中的翻译流式请求，键是本次请求的业务 id。 */
const translateStreams = new Map<string, AbortController>()

/**
 * 拉取翻译服务配置并换一张票据。
 *
 * 与对话那份分开存：翻译有自己的开关与上游配置，两者互不影响——
 * 对话关了不该连带翻译不可用，翻译没配也不该拖累对话。
 */
async function fetchAiTranslateConfig(): Promise<AiTranslateConfig> {
  const data = readData()
  // 当前应用数据。
  if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
  const config = await requestServer<AiTranslateConfig>(data.settings, '/api/user/ai-translate/config')
  // 服务端下发的配置。
  if (config.ticket && config.signKey) {
    aiTranslateTicket = { value: config.ticket, signKey: config.signKey, expiresAt: config.expiresAt }
  }
  return config
}

/**
 * 用翻译票据签名发起一次 POST。
 *
 * 签名算法与 postSignedAiChat 完全一致（时间戳 + nonce + 请求体摘要一起进 HMAC），
 * 只是票据取自己那一份。两边的票据都记在服务端同一张表里，票据本身只认账号、不认接口。
 */
async function postSignedTranslate(path: string, payload: unknown, signal: AbortSignal): Promise<Response> {
  if (!aiTranslateTicket) await fetchAiTranslateConfig()
  const ticket = aiTranslateTicket
  // 本次使用的票据。
  if (!ticket) throw new Error('翻译服务票据获取失败，请重试')
  const data = readData()
  // 当前应用数据。
  const body = JSON.stringify(payload)
  // 请求体。
  const timestamp = String(Date.now())
  // 请求时间戳。
  const nonce = randomUUID()
  // 一次性请求标识。
  const bodyHash = createHash('sha256').update(body).digest('hex')
  // 请求体摘要。
  const signature = createHmac('sha256', ticket.signKey).update(`${timestamp}.${nonce}.${bodyHash}`).digest('hex')
  // 请求签名。
  const baseUrl = (data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
  // 规范化后的服务端地址。
  return fetch(baseUrl + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AI-Ticket': ticket.value,
      'X-AI-Timestamp': timestamp,
      'X-AI-Nonce': nonce,
      'X-AI-Body-Hash': bodyHash,
      'X-AI-Signature': signature
    },
    body,
    signal
  })
}

/**
 * 可交接的流：主进程是所有者，窗口只是订阅方。
 *
 * 独立插件窗口是一个全新的渲染进程（openPluginWindow 每次都 new BrowserWindow 再加载渲染入口），
 * 插件里那份模块级单例、AbortController、解析到一半的 SSE 缓冲全都带不过去。所以「分离」不能
 * 只是把窗口换一个：正在跑的那条流也得跟着走，否则新窗口只能读到上一次落盘的快照，表现就是
 * 「回答停在分离那一刻，再也不往下出」。
 *
 * 做法是每条流在主进程留一份分块缓冲，并允许新窗口「挂回」同一条流：挂回时把已推过的分块
 * **从头重放**一遍，之后的增量改推给新窗口。新窗口因此把整条流自己重新解析一次，不必交接
 * 解析器状态（SSE 的半帧残留、TextDecoder 的半字符状态都不用管），顺序也天然正确。
 * 内容不会重复：接续侧会先清掉这轮已经落盘的占位再重放（见 ai-chat/core/store.js 的
 * resumeGeneration）。
 */
type PluginStreamKind = 'ai' | 'fetch'

/** 分离请求里带过来的流交接描述；由发起窗口填，主进程收窄后放进目标窗口的上下文。 */
type PluginStreamHandoff = {
  kind: PluginStreamKind
  /** 要挂回去的那条流的 id。 */
  id: string
  /** 生成所在的会话：AI 对话的接续侧靠它认领这条回答。 */
  sessionId?: string
  /** 还没发出去的排队消息；不带走等于把用户已经提交的内容丢掉。 */
  queue?: unknown[]
}

/** 一条流在主进程这边的归属记录。 */
type PluginStreamRecord = {
  id: string
  kind: PluginStreamKind
  /** 当前归属窗口：分块只推给它，挂回时换成新窗口。 */
  sender: WebContents
  controller: AbortController
  /** 响应头那一步的结果（fetch 侧靠它重建 Response 的状态与响应头）。 */
  meta: { status: number; statusText: string; headers: [string, string][] } | null
  /** 已推给渲染层的分块，按序保留，供挂回时从头重放。 */
  chunks: Array<{ channel: string; data: unknown }>
  bytes: number
  /** 缓冲超限：这条流不再支持交接。 */
  overflow: boolean
  /** 终止事件；终止后仍短暂保留，供掐着结束时刻分离的场景挂回来。 */
  terminal: { channel: string; data: unknown } | null
  /** 解绑当前归属窗口的销毁监听（换绑前先调它）。 */
  unbindOwner: () => void
  /** 终止后回收缓冲的定时器。 */
  purgeTimer: ReturnType<typeof setTimeout> | null
}

/** 进行中（以及刚结束、还在保留期内）的流，键是流 id。 */
const pluginStreams = new Map<string, PluginStreamRecord>()

/** 重放缓冲上限：模型回答远小于此，超了说明这条流不适合交接。 */
const pluginStreamReplayMaxBytes = 8 * 1024 * 1024

/** 终止后保留多久：够新窗口挂回来即可，之后连缓冲一起回收。 */
const pluginStreamPurgeDelayMs = 60 * 1000

/** 把「归属窗口被销毁就中止上游」这条约束换绑到新窗口上。 */
function bindPluginStreamOwner(record: PluginStreamRecord, sender: WebContents): void {
  record.unbindOwner()
  record.sender = sender
  const onDestroyed = (): void => record.controller.abort()
  // 当前归属窗口关掉时顺手掐掉上游请求，别让它在后台白跑。
  sender.once('destroyed', onDestroyed)
  record.unbindOwner = () => { sender.removeListener('destroyed', onDestroyed) }
}

/** 登记一条新流。 */
function registerPluginStream(id: string, kind: PluginStreamKind, sender: WebContents, controller: AbortController): PluginStreamRecord {
  const record: PluginStreamRecord = {
    id,
    kind,
    sender,
    controller,
    meta: null,
    chunks: [],
    bytes: 0,
    overflow: false,
    terminal: null,
    unbindOwner: () => {},
    purgeTimer: null
  }
  bindPluginStreamOwner(record, sender)
  pluginStreams.set(id, record)
  return record
}

/** 推一块增量给当前归属窗口，同时留进重放缓冲。 */
function pushPluginStreamChunk(record: PluginStreamRecord, channel: string, data: unknown, bytes: number): void {
  if (!record.overflow) {
    record.bytes += Math.max(0, Number(bytes) || 0)
    if (record.bytes > pluginStreamReplayMaxBytes) {
      // 超限就把缓冲整段丢掉：留半截只会在挂回时重放出一段残缺内容，比不交接更糟。
      record.overflow = true
      record.chunks = []
    } else {
      record.chunks.push({ channel, data })
    }
  }
  if (!record.sender.isDestroyed()) record.sender.send(channel, data)
}

/** 结束一条流：推终止事件，并安排缓冲的回收。 */
function finishPluginStream(record: PluginStreamRecord, channel: string, data: unknown): void {
  record.terminal = { channel, data }
  record.unbindOwner()
  if (!record.sender.isDestroyed()) record.sender.send(channel, data)
  record.purgeTimer = setTimeout(() => { pluginStreams.delete(record.id) }, pluginStreamPurgeDelayMs)
}

/**
 * 把一条流挂到新窗口上：换绑归属，再把已推过的分块从头重放，最后补上终止事件。
 *
 * 换绑之后老窗口不再收到这条流的任何分块——分离是「搬走」语义，不能两处各收一份。
 * 重放与换绑写在同一段同步代码里，中间插不进新的分块，所以两边拼出来的顺序一致。
 * 挂成功后要通知老窗口收手：它那一轮已经交出去了，继续跑下去两个窗口会抢着写同一份存储。
 */
function attachPluginStream(id: string, sender: WebContents): { ok: true; meta: PluginStreamRecord['meta'] } | { ok: false; reason: string } {
  const record = pluginStreams.get(id)
  if (!record) return { ok: false, reason: 'missing' }
  if (record.overflow) return { ok: false, reason: 'overflow' }
  const previous = record.sender
  bindPluginStreamOwner(record, sender)
  for (const item of record.chunks) sender.send(item.channel, item.data)
  if (record.terminal) sender.send(record.terminal.channel, record.terminal.data)
  if (previous.id !== sender.id && !previous.isDestroyed()) previous.send('plugin-stream:handoff-committed', { id: record.id })
  // 目标窗口上下文里那份交接描述已经用掉了，重载这个窗口时不该再挂一次。
  const context = pluginWindowContexts.get(sender.id)
  if (context) context.handoff = null
  return { ok: true, meta: record.meta }
}

/** 把一次平台对话跑到结束，边收边推给当前归属窗口。 */
async function runAiChatStream(sender: WebContents, requestId: string, payload: unknown, controller: AbortController): Promise<void> {
  const record = registerPluginStream(requestId, 'ai', sender, controller)
  // 这条流的归属记录：分块留一份缓冲，独立窗口挂回来时靠它重放。
  const send = (channel: string, data: unknown): void => {
    const bytes = channel === 'ai:chat-chunk' ? String((data as { chunk?: unknown } | null)?.chunk || '').length : 0
    // 推给渲染层的分块长度，用来卡住重放缓冲的上限。
    pushPluginStreamChunk(record, channel, data, bytes)
  }
  try {
    let response = await postSignedAiChat('/api/user/ai-chat/stream', payload, controller.signal)
    // 票据可能在服务端已经过期或被清理（服务端重启过），换一张重试一次就够了。
    if (response.status === 401) {
      await fetchAiChatPlatformConfig()
      response = await postSignedAiChat('/api/user/ai-chat/stream', payload, controller.signal)
    }
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      // 服务端返回的错误正文。
      finishPluginStream(record, 'ai:chat-error', { requestId, message: describeAiChatError(response.status, detail) })
      return
    }
    const decoder = new TextDecoder('utf-8')
    // UTF-8 流式解码器：不按流解码的话，一个汉字正好跨在两个 chunk 的边界上就会变成乱码。
    const reader = response.body.getReader()
    // 上游响应体的读取器。
    for (;;) {
      const { done, value } = await reader.read()
      // 本次读到的分块。
      if (done) break
      send('ai:chat-chunk', { requestId, chunk: decoder.decode(value, { stream: true }) })
    }
    finishPluginStream(record, 'ai:chat-done', { requestId, aborted: false })
  } catch (error) {
    if (controller.signal.aborted) {
      finishPluginStream(record, 'ai:chat-done', { requestId, aborted: true })
      return
    }
    finishPluginStream(record, 'ai:chat-error', { requestId, message: error instanceof Error ? error.message : 'AI 请求失败' })
  } finally {
    aiChatStreams.delete(requestId)
  }
}

/**
 * 插件侧的平台 AI 流式对话：与 runAiChatStream 同一套流程，只换端点。
 *
 * 刻意与内置那条**写成两个函数而不是加一个参数**：两者的差别不只是一个字符串——
 * 内置那条的额度、错误文案、失败提示都挂在「你的对话额度」上，而这条挂的是「插件额度」。
 * 合成一个函数就得在里面到处 if，而这类 if 正是以后改错的地方（比如给插件请求
 * 套上了一句「今日免费次数已用完，可以换个模型」——那句对插件用户是没有意义的，
 * 他能做的只有等明天）。
 *
 * 分块转发、票据过期重试、中断处理全部照抄既有实现——它们是同一个上游、同一种 SSE。
 */
async function runPluginAiChatStream(sender: WebContents, requestId: string, payload: unknown, controller: AbortController): Promise<void> {
  const record = registerPluginStream(requestId, 'ai', sender, controller)
  // 这条流的归属记录：分块留一份缓冲，独立窗口挂回来时靠它重放。
  const send = (channel: string, data: unknown): void => {
    const bytes = channel === 'ai:plugin-chunk' ? String((data as { chunk?: unknown } | null)?.chunk || '').length : 0
    // 推给渲染层的分块长度，用来卡住重放缓冲的上限。
    pushPluginStreamChunk(record, channel, data, bytes)
  }
  try {
    let response = await postSignedAiChat('/api/user/ai-chat/plugin-stream', payload, controller.signal)
    // 票据可能在服务端已经过期或被清理（服务端重启过），换一张重试一次就够了。
    if (response.status === 401) {
      await fetchAiChatPlatformConfig()
      response = await postSignedAiChat('/api/user/ai-chat/plugin-stream', payload, controller.signal)
    }
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      // 服务端返回的错误正文。
      finishPluginStream(record, 'ai:plugin-error', { requestId, message: describeAiChatError(response.status, detail) })
      return
    }
    const decoder = new TextDecoder('utf-8')
    // UTF-8 流式解码器：不按流解码的话，一个汉字正好跨在两个 chunk 的边界上就会变成乱码。
    const reader = response.body.getReader()
    // 上游响应体的读取器。
    for (;;) {
      const { done, value } = await reader.read()
      // 本次读到的分块。
      if (done) break
      send('ai:plugin-chunk', { requestId, chunk: decoder.decode(value, { stream: true }) })
    }
    finishPluginStream(record, 'ai:plugin-done', { requestId, aborted: false })
  } catch (error) {
    if (controller.signal.aborted) {
      finishPluginStream(record, 'ai:plugin-done', { requestId, aborted: true })
      return
    }
    finishPluginStream(record, 'ai:plugin-error', { requestId, message: error instanceof Error ? error.message : 'AI 请求失败' })
  } finally {
    aiChatStreams.delete(requestId)
  }
}

/**
 * 翻译流：把服务端转发的上游 SSE 原样推给渲染层。
 *
 * 与 runPluginAiChatStream 同一套骨架（分块转发、票据过期换一张重试、中断处理），
 * 差别只在端点与票据：那条走 /api/user/ai-chat/plugin-stream，这条走 /api/user/ai-translate/stream。
 * 不走 registerPluginStream 那套流交接缓冲——翻译插件不支持分离窗口，没有「把流挂回新窗口」这回事。
 */
async function runTranslateStream(sender: WebContents, requestId: string, payload: unknown, controller: AbortController): Promise<void> {
  const send = (channel: string, data: unknown): void => {
    // 窗口可能已经关了，往已销毁的 WebContents 上发会抛。
    if (!sender.isDestroyed()) sender.send(channel, data)
  }
  try {
    let response = await postSignedTranslate('/api/user/ai-translate/stream', payload, controller.signal)
    // 票据可能在服务端已经过期或被清理（服务端重启过），换一张重试一次就够了。
    if (response.status === 401) {
      await fetchAiTranslateConfig()
      response = await postSignedTranslate('/api/user/ai-translate/stream', payload, controller.signal)
    }
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      // 服务端返回的错误正文。
      send('translate:error', { requestId, message: describeAiChatError(response.status, detail) })
      return
    }
    const decoder = new TextDecoder('utf-8')
    // UTF-8 流式解码器：不按流解码的话，一个汉字正好跨在两个 chunk 的边界上就会变成乱码。
    const reader = response.body.getReader()
    // 上游响应体的读取器。
    for (;;) {
      const { done, value } = await reader.read()
      // 本次读到的分块。
      if (done) break
      send('translate:chunk', { requestId, chunk: decoder.decode(value, { stream: true }) })
    }
    send('translate:done', { requestId, aborted: false })
  } catch (error) {
    if (controller.signal.aborted) {
      send('translate:done', { requestId, aborted: true })
      return
    }
    send('translate:error', { requestId, message: error instanceof Error ? error.message : '翻译请求失败' })
  } finally {
    translateStreams.delete(requestId)
  }
}

/**
 * 插件网络代理：把插件的 fetch 搬到主进程来发。
 *
 * 渲染进程里的 fetch 受同源策略约束。插件的请求带了 Authorization，浏览器必须先发一次 OPTIONS
 * 预检；而多数模型网关（自建中转、OpenAI 官方）根本不处理预检，回一个 405 且不带任何
 * Access-Control-Allow-* 头，浏览器于是把响应整个丢掉，插件只看到一句 Failed to fetch——
 * 「接口和 key 都没问题，却报网络失败」多半就是这一层。
 *
 * 主进程没有这层限制，所以声明了 network:fetch 的插件走这里发请求：响应头一到就 resolve
 * （与 fetch 的语义一致），body 随后逐块推给渲染层，渲染层把它拼成一个真正的 ReadableStream，
 * 流式对话（SSE）的逐字输出因此完全不受影响。
 */

/** 允许的协议：插件不能借这条通道读本地文件或走自定义协议。 */
const pluginFetchAllowedProtocols = new Set(['http:', 'https:'])

/** 单次响应体的总字节上限，防止插件被上游灌爆内存（正常模型回包远小于此）。 */
const pluginFetchMaxBytes = 256 * 1024 * 1024

/** 等待响应头的默认上限；流本身不设时限，由插件 abort 或窗口关闭来收尾。 */
const pluginFetchDefaultTimeoutMs = 2 * 60 * 1000

/** 允许透传给上游的方法。 */
const pluginFetchMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])

/** 进行中的插件网络请求：id → 中断控制器。 */
const pluginFetchStreams = new Map<string, AbortController>()

/**
 * 网络代理这条通路的步骤轨迹。
 *
 * 只在烟测里记：正常跑时一行都不留（否则这个数组会随每次插件请求一直长下去）。
 * 烟测失败时它随状态一起打出来，能直接看出卡在哪一步、各步相隔多少毫秒。
 */
const pluginFetchTrace: string[] = []

/** 是否记录步骤轨迹。 */
const pluginFetchTraceEnabled = process.env.TOOLZEN_SMOKE === '1'

/** 记一步轨迹（只在烟测里生效）。 */
function tracePluginFetch(step: string): void {
  if (!pluginFetchTraceEnabled) return
  pluginFetchTrace.push(step)
}

/** 本次请求的计时起点。 */
let pluginFetchT0 = 0

/** 距本次请求起点的毫秒数。 */
function pluginFetchMs(): number {
  return pluginFetchT0 ? Date.now() - pluginFetchT0 : -1
}

/** 收窄后的插件网络请求。 */
type PluginFetchRequest = { url: string; method: string; headers: [string, string][]; body: string; timeoutMs: number }

/** 发起结果：头部先回，body 之后按事件推。 */
type PluginFetchStartResult =
  | { ok: true; id: string; status: number; statusText: string; headers: [string, string][] }
  | { ok: false; code: string; message: string }

/** 把网络层错误翻成插件能判断的错误码。 */
function pluginFetchErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || '')
  if (/abort/i.test(message)) return 'ABORT_ERR'
  if (/ENOTFOUND|ERR_NAME_NOT_RESOLVED|getaddrinfo/i.test(message)) return 'ENOTFOUND'
  if (/ECONNREFUSED/i.test(message)) return 'ECONNREFUSED'
  if (/ECONNRESET|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED/i.test(message)) return 'ECONNRESET'
  if (/timeout|ETIMEDOUT|ERR_TIMED_OUT/i.test(message)) return 'ETIMEDOUT'
  if (/ERR_CERT|CERT_/i.test(message)) return 'CERT'
  if (/ERR_SSL|SSL_|ERR_PROTOCOL/i.test(message)) return 'EPROTO'
  if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE/i.test(message)) return 'ENETUNREACH'
  return 'EIO'
}

/** 收窄渲染层传来的请求；地址与方法不合格时返回一句人话，不占用一条流。 */
function normalizePluginFetchRequest(payload: unknown): PluginFetchRequest | { error: string } {
  const input = (payload && typeof payload === 'object' ? payload : {}) as { url?: unknown; method?: unknown; headers?: unknown; body?: unknown; timeoutMs?: unknown }
  const url = String(input.url || '').trim()
  // 目标地址。
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { error: '请求地址不是合法的 URL' }
  }
  if (!pluginFetchAllowedProtocols.has(parsed.protocol)) return { error: `只允许 http 与 https 请求（收到 ${parsed.protocol}）` }
  const requestedMethod = String(input.method || 'GET').trim().toUpperCase()
  // 收窄后的方法名，白名单之外一律按 GET。
  const method = pluginFetchMethods.has(requestedMethod) ? requestedMethod : 'GET'
  const headers: [string, string][] = []
  if (Array.isArray(input.headers)) {
    for (const entry of input.headers) {
      if (!Array.isArray(entry) || entry.length < 2) continue
      const name = String(entry[0] || '').trim()
      // 本条的请求头名。
      // 值里的换行一律去掉：HTTP 头逐行解析，带换行的值不合法，setHeader 会直接抛错。
      // 粘贴密钥时很容易在末尾带一个换行，去掉它比让整条请求失去鉴权头划算得多。
      if (name) headers.push([name, String(entry[1] ?? '').replace(/[\r\n]+/g, '')])
    }
  }
  // 请求体只认字符串：插件发的是 JSON 文本，二进制由插件自己编码后再发。
  const body = typeof input.body === 'string' ? input.body : ''
  const requestedTimeout = Number(input.timeoutMs)
  // 收窄后的等待响应头时限。
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.min(requestedTimeout, 10 * 60 * 1000) : pluginFetchDefaultTimeoutMs
  return { url, method, headers, body, timeoutMs }
}

/**
 * 发起一次插件网络请求：响应头一到就返回，body 之后按事件逐块推。
 *
 * 这里必须用 net.request 而不是 net.fetch：net.fetch 要等整个 body 收完才 resolve（烟测实测），
 * 流式对话会因此变成「模型说完才显示」，遇到不结束的流还会一直挂到超时。
 * net.request 的 response 事件就是响应头到齐，其后的 data 事件是真正的增量分块。
 */
async function startPluginFetch(sender: WebContents, id: string, request: PluginFetchRequest, controller: AbortController): Promise<PluginFetchStartResult> {
  const record = registerPluginStream(id, 'fetch', sender, controller)
  // 这条流的归属记录：响应头留在 meta 里，分块留一份缓冲，独立窗口挂回来时靠它们重建 Response。
  return await new Promise<PluginFetchStartResult>((resolve) => {
    let settled = false
    // 头部结果只给一次。
    const settleStart = (result: PluginFetchStartResult): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    /** 往当前归属窗口推事件（窗口没了就不推）。 */
    const send = (channel: string, data: unknown): void => {
      const bytes = channel === 'network:fetch-chunk' ? ((data as { chunk?: Uint8Array } | null)?.chunk?.byteLength || 0) : 0
      // 本块字节数，用来卡住重放缓冲的上限。
      pushPluginStreamChunk(record, channel, data, bytes)
    }
    pluginFetchT0 = Date.now()
    tracePluginFetch('pre-create:' + request.method + ' ' + request.url)
    const clientRequest = net.request({
      method: request.method,
      url: request.url,
      redirect: 'follow',
      // 不带宿主的 cookie：插件不该借登录态去打我们自己的接口。
      credentials: 'omit',
      useSessionCookies: false
    })
    tracePluginFetch('created')
    // 等响应头的上限；头一到就撤掉，流本身不设时限。
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs)
    let closed = false
    // 终态事件（end / error）只推一次。
    const close = (channel: string, data: unknown): void => {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      pluginFetchStreams.delete(id)
      finishPluginStream(record, channel, data)
    }
    controller.signal.addEventListener('abort', () => {
      try {
        clientRequest.abort()
      } catch {
        /* 请求已经结束 */
      }
      // 头部还没到就中断（调用方取消、或等头超时）：start 的 Promise 也必须结算，
      // 否则渲染层那次 fetch 永远挂着——插件点了「停止」会一直转圈。
      if (!settled) {
        tracePluginFetch('abort-before-headers@' + pluginFetchMs())
        clearTimeout(timeout)
        pluginFetchStreams.delete(id)
        settleStart({ ok: false, code: 'ABORT_ERR', message: '请求已中断' })
        return
      }
      // 不等上游回话，立刻给渲染层一个明确的收尾。
      tracePluginFetch('abort@' + pluginFetchMs())
      close('network:fetch-error', { id, code: 'ABORT_ERR', message: '请求已中断' })
    }, { once: true })

    clientRequest.on('response', (response) => {
      tracePluginFetch('response:' + response.statusCode + '@' + pluginFetchMs())
      clearTimeout(timeout)
      const headers: [string, string][] = []
      for (const [name, value] of Object.entries(response.headers)) {
        // set-cookie 不往下传：既然不带 cookie，也不该让上游往宿主罐里写。
        if (name.toLowerCase() === 'set-cookie') continue
        headers.push([name, Array.isArray(value) ? value.join(', ') : String(value)])
      }
      settleStart({ ok: true, id, status: response.statusCode, statusText: response.statusMessage || '', headers })
      // 挂回时新窗口要用同一份状态与响应头重建 Response，这里记下来。
      record.meta = { status: response.statusCode, statusText: response.statusMessage || '', headers }
      let total = 0
      // 已经推下去的字节数。
      response.on('data', (chunk: Buffer) => {
        if (total === 0) tracePluginFetch('chunk1@' + pluginFetchMs())
        total += chunk.byteLength
        if (total > pluginFetchMaxBytes) {
          try {
            clientRequest.abort()
          } catch {
            /* 请求已经结束 */
          }
          close('network:fetch-error', { id, code: 'EFBIG', message: '响应体超过 256MB，已中断' })
          return
        }
        // 原样推字节，不在这里解码：二进制响应与跨 chunk 的多字节字符都交给渲染层处理。
        send('network:fetch-chunk', { id, chunk: new Uint8Array(chunk) })
      })
      response.on('end', () => { tracePluginFetch('body-end@' + pluginFetchMs()); close('network:fetch-end', { id }) })
      response.on('aborted', () => close('network:fetch-error', { id, code: 'ABORT_ERR', message: '请求已中断' }))
      response.on('error', (error: Error) => close('network:fetch-error', { id, code: pluginFetchErrorCode(error), message: error.message || '读取响应失败' }))
    })
    clientRequest.on('error', (error: Error) => {
      tracePluginFetch('error:' + (error && error.message ? error.message : String(error)))
      pluginFetchStreams.delete(id)
      // 头部都还没到：把失败当作这次调用的返回值；已经在流里了就推事件。
      const failure = { ok: false as const, code: pluginFetchErrorCode(error), message: error.message || '网络请求失败' }
      if (!settled) {
        clearTimeout(timeout)
        settleStart(failure)
        return
      }
      close('network:fetch-error', { id, ...failure })
    })
    const rejectedHeaders: string[] = []
    for (const [name, value] of request.headers) {
      try {
        clientRequest.setHeader(name, value)
      } catch {
        // 记下名字，等循环走完再统一处理：一个头不合法不能把后面的头一起带走
        //（真发生过：Authorization 因此被丢掉，请求裸奔出去，上游只回「缺密钥」，排查了很久）。
        rejectedHeaders.push(name)
      }
    }
    if (rejectedHeaders.length) {
      // 不静默丢头：请求头是插件明确要求的，发不出去就该如实报错，而不是发一个少了鉴权头的请求
      // 让上游回一句含义模糊的「缺密钥」。
      try {
        clientRequest.abort()
      } catch {
        /* 请求还没真正开始 */
      }
      clearTimeout(timeout)
      pluginFetchStreams.delete(id)
      settleStart({
        ok: false,
        code: 'EINVALID_HEADER',
        message: `请求头 ${rejectedHeaders.join('、')} 的值不合法，已拒绝发送`
      })
      return
    }
    tracePluginFetch('headers-set')
    if (request.body && request.method !== 'GET' && request.method !== 'HEAD') clientRequest.write(request.body)
    clientRequest.end()
    tracePluginFetch('ended')
  })
}

/**
 * 插件网络代理的烟测：本地起一个 HTTP 服务，把「头部先回 → body 逐块推 → 中断」整条通道跑一遍。
 *
 * 不依赖外网：这里要验的是主进程这条通道的形状（是否符合 fetch 语义），不是上游是否可达。
 */
/**
 * 宿主屏幕采集能力的应用内烟测：建一个隐藏窗口，通过 **preload 暴露的 window.toolzen**
 * 调真实的 IPC 通道（与插件实际走的是同一条路），而不是复刻一份逻辑。
 *
 * 覆盖主进程那半边真正容易写错的地方：
 *  - desktopCapturer 枚举的形状（id / kind / display_id / 缩略图与图标按尺寸与判空规则给）
 *  - file:write-content 的授权护栏（未授权拒绝、授权后落盘、真实路径、父目录补建、非二进制）
 *  - plugin:media-access-status 的取值收窄
 *  - window:hold-session-reset 的持有语义
 *  - normalizePluginShortcut 对裸功能键的放行与对裸字母数字的拒绝
 *
 * getDisplayMedia 与 loopback 音轨依赖真实用户手势与屏幕内容，放在 data/ui-shots 的
 * Electron 端到端脚本里验（那里有显示窗口与一次真实采集）。
 */
/**
 * 宿主置顶悬浮窗能力的应用内烟测：走**真实的 IPC 通道**（与插件实际走的是同一条路），
 * 而不是复刻一份开窗逻辑。
 *
 * 覆盖主进程那半边真正容易写错的地方：
 *  - 开窗：置顶 / 透明无边框 / 不进任务栏 / 不抢焦点 / **排除自身采集**
 *  - 身份：悬浮窗里 getWindowType() 是 'float'，主窗口仍是 'main'
 *  - 尺寸：resize 只改尺寸不动位置，越界值被收窄
 *  - 拖动：位移按屏幕坐标算（多屏 + 混合 DPI 下渲染层算不准全局坐标）
 *  - 消息：方向按发送者身份判定（两个窗口调的是同一个方法）
 *  - 关闭：close 真的关掉；插件卸载时兜底关
 *
 * 与插件侧 .tools/check-recording-control.mjs（44 项）互补：那份验插件的行为，
 * 这份验宿主真的按规格开了窗。
 */
/**
 * 区域选区覆盖层烟测：**每块显示器都必须被覆盖层盖住**。
 *
 * 背景：原实现按「所有显示器并集」建一个窗，而 Windows 会把超出单块屏的窗口
 * 夹回主屏工作区（实测双屏：请求并集 2927x1029 只拿到 1649x974），副屏上因此
 * 没有覆盖层、框选不了。这条缺陷在单屏机器上完全不可见，所以必须真去量。
 *
 * 调的是**真的 selectScreenRegion()**：它会开窗并等用户框选，所以这里开完
 * 立刻取消（regionSelectSession 的取消路径就是用户按 Esc 走的那条）。
 */
async function runRegionOverlaySmoke(): Promise<Record<string, unknown>> {
  const displays = screen.getAllDisplays()
  // 单屏机器验不出这个缺陷，如实标注而不是假装通过。
  if (displays.length < 2) {
    return { skipped: true, reason: '单显示器环境，跨屏覆盖无法验证', displayCount: displays.length }
  }
  // 选区会话在开窗后立即被取消，所以这里只关心「窗口开了、盖住了哪块屏」。
  const pending = selectScreenRegion()
  // 等覆盖层真的建出来。
  await new Promise((resolve) => setTimeout(resolve, 900))
  const session = regionSelectSession
  // 这一轮选区会话（含每块屏的覆盖层）。
  const overlayChecks = displays.map((display) => {
    const entry = session ? [...session.overlays.values()].find((item) => item.origin.x === display.bounds.x && item.origin.y === display.bounds.y) : undefined
    const bounds = entry && !entry.window.isDestroyed() ? entry.window.getBounds() : null
    const area = display.workArea
    return {
      displayId: display.id,
      displayBounds: display.bounds,
      workArea: area,
      hasOverlay: Boolean(entry),
      actualBounds: bounds,
      // 判据用工作区：任务栏那条永远盖不到（它压在覆盖层之上），盖不到它是对的。
      coversWorkArea: Boolean(bounds)
        && bounds!.x <= area.x && bounds!.y <= area.y
        && bounds!.x + bounds!.width >= area.x + area.width
        && bounds!.y + bounds!.height >= area.y + area.height,
      // 原点登记：副屏必须是副屏自己的坐标，不能是 0,0。
      originMatchesDisplay: Boolean(entry) && entry!.origin.x === display.bounds.x && entry!.origin.y === display.bounds.y
    }
  })
  const overlayCount = session ? session.overlays.size : 0
  // 收尾：走用户取消那条路径。
  finishRegionSelect(null)
  await pending
  return {
    displayCount: displays.length,
    overlayCount,
    oneOverlayPerDisplay: overlayCount === displays.length,
    allCoverWorkArea: overlayChecks.every((item) => item.coversWorkArea),
    allOriginsMatch: overlayChecks.every((item) => item.originMatchesDisplay),
    overlays: overlayChecks,
    // 全部通过才算通过。
    passed: overlayCount === displays.length
      && overlayChecks.every((item) => item.coversWorkArea && item.originMatchesDisplay)
  }
}

async function runPluginFloatWindowSmoke(): Promise<Record<string, unknown>> {
  const smokePluginCode = 'float_window_smoke_plugin'
  // 烟测专用的插件编码。
  const smokeEntryUrl = 'https://example.invalid/float-smoke/index.js'
  // 占位入口：只要协议是 http(s)，身份校验就放行；这条烟测不会真的加载它。
  let smokeWindow: BrowserWindow | null = null
  let restorePlugins: (() => void) | null = null
  try {
    // 自己登记一个临时插件当身份来源：开窗要过 resolvePluginWindowRequest 的校验，
    // 而它查的是「已安装且启用、入口是 http(s)」的插件记录。
    // 不依赖别的烟测先跑（它们的执行顺序不该成为这条烟测的前提）。
    const data = readData()
    // 当前应用数据。
    const previousPlugins = data.plugins
    // 原始插件列表，跑完要还原。
    data.plugins = [
      ...data.plugins.filter((item) => item.code !== smokePluginCode),
      {
        id: 900001,
        name: 'Float Window Smoke Plugin',
        code: smokePluginCode,
        description: '烟测用插件',
        keywords: ['smoke'],
        enabled: true,
        pluginType: 'remote',
        entry: smokeEntryUrl,
        version: '1.0.0',
        author: 'smoke',
        permissions: ['screen:capture'],
        config: {}
      }
    ]
    writeData(data)
    restorePlugins = () => {
      const current = readData()
      current.plugins = previousPlugins
      writeData(current)
    }

    smokeWindow = new BrowserWindow({
      show: false,
      webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false }
    })
    await smokeWindow.loadURL('data:text/html,<html><body>plugin-float-window-smoke</body></html>')
    // 走 preload 桥接，与插件调用完全同一条路。
    const bridge = <T>(expression: string): Promise<T> => smokeWindow!.webContents.executeJavaScript(expression) as Promise<T>
    const smokeContentsId = smokeWindow.webContents.id
    // 探针窗口标识。

    // ---- 1. 桥接方法齐备 ----
    const surface = await bridge<Record<string, string>>(`(() => ({
      open: typeof window.toolzen.openPluginFloatWindow,
      close: typeof window.toolzen.closePluginFloatWindow,
      resize: typeof window.toolzen.resizePluginFloatWindow,
      beginDrag: typeof window.toolzen.beginPluginFloatDrag,
      updateDrag: typeof window.toolzen.updatePluginFloatDrag,
      endDrag: typeof window.toolzen.endPluginFloatDrag,
      post: typeof window.toolzen.postPluginFloatMessage,
      onMessage: typeof window.toolzen.onPluginFloatMessage
    }))()`)
    const bridgeChecks = { allMethodsPresent: Object.values(surface).every((value) => value === 'function') }

    // ---- 2. 身份校验 ----
    let rejectedWithoutIdentity = false
    try {
      await bridge('window.toolzen.openPluginFloatWindow({ width: 320, height: 64 })')
    } catch {
      // 探针窗口此刻还没登记插件上下文，应当被 resolvePluginWindowRequest 拒掉。
      rejectedWithoutIdentity = true
    }
    /*
     * **主窗体那条路必须单独验**：主窗体从来没有登记进 pluginWindowContexts
     * （那张表只装独立窗口与悬浮窗），所以它开悬浮窗时主进程解析身份的唯一来源
     * 就是 payload.pluginCode。
     *
     * 少了这条断言，本烟测会漏掉一个真缺陷：早先 openPluginFloatWindow 调的是
     * `resolvePluginWindowRequest(senderId, null)` —— 把 payload 丢了，于是真实客户端里
     * 插件点「开始录制」必然抛「无效的插件编码」，而这里因为手动塞了上下文而全绿。
     */
    let opensFromUnregisteredSender = false
    try {
      const probe = await bridge<boolean>(`window.toolzen.openPluginFloatWindow({ width: 320, height: 64, pluginCode: ${JSON.stringify(smokePluginCode)} })`)
      opensFromUnregisteredSender = probe === true
    } catch {
      opensFromUnregisteredSender = false
    }
    // 探针这一下会真开出一个窗，先收掉，别影响后面「开窗」那一段的断言。
    closePluginFloatWindow(smokePluginCode)
    const identityChecks = { rejectedWithoutIdentity, opensFromUnregisteredSender }

    // ---- 3. 开窗：给探针登记可信插件上下文，再走真实 IPC ----
    // 这一步等价于「插件在主窗体里点开始录制」——主进程按 sender 反查插件身份。
    pluginWindowContexts.set(smokeContentsId, {
      pluginCode: smokePluginCode,
      pluginName: 'Float Window Smoke Plugin',
      pluginType: 'remote',
      entry: smokeEntryUrl,
      version: '1.0.0',
      config: {},
      permissions: ['screen:capture'],
      featureCode: 'main',
      initialText: '',
      initialOutput: '',
      title: 'Float Window Smoke Plugin',
      theme: 'light'
    })
    const opened = await bridge<boolean>('window.toolzen.openPluginFloatWindow({ width: 392, height: 60 })')
    // 等悬浮窗真的建出来。
    const floatWindow = await (async () => {
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        const found = findPluginFloatWindowByCode(smokePluginCode)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 120))
      }
      return null
    })()
    const openChecks: Record<string, unknown> = {
      openReturnedTrue: opened === true,
      windowCreated: Boolean(floatWindow),
      // ① 浮在顶层
      alwaysOnTop: Boolean(floatWindow && !floatWindow.isDestroyed() && floatWindow.isAlwaysOnTop()),
      // ② 不抢焦点：窗口不可聚焦
      notFocusable: Boolean(floatWindow && !floatWindow.isDestroyed() && !floatWindow.isFocusable()),
      // ③ 尺寸按请求。
      // 容差 6px：Windows 上无边框 + 透明窗会带一圈非客户区（实测 392x60 拿到 396x65），
      // 这是平台行为不是实现问题；这里要守住的是「没离谱地偏」。
      sizedAsRequested: Boolean(floatWindow && !floatWindow.isDestroyed()
        && Math.abs(floatWindow.getBounds().width - 392) <= 6
        && Math.abs(floatWindow.getBounds().height - 60) <= 6),
      // 诊断用：实际拿到的尺寸。
      actualSize: floatWindow && !floatWindow.isDestroyed() ? `${floatWindow.getBounds().width}x${floatWindow.getBounds().height}` : 'n/a'
    }
    if (floatWindow && !floatWindow.isDestroyed()) {
      // 悬浮窗里跑的是 float 入口，靠它认出自己那一侧。
      const floatKind = await floatWindow.webContents.executeJavaScript('document.documentElement.classList.contains("plugin-float-document")')
      openChecks.floatEntryLoaded = floatKind === true
      // 身份：悬浮窗的上下文必须是 windowType 'float'。
      const context = pluginWindowContexts.get(floatWindow.webContents.id)
      openChecks.contextIsFloat = context?.windowType === 'float'
    }

    // ---- 4. 重复 open 不叠第二个 ----
    await bridge('window.toolzen.openPluginFloatWindow({ width: 392, height: 60 })')
    const sameWindow = findPluginFloatWindowByCode(smokePluginCode)
    const singleChecks = { doesNotStack: Boolean(sameWindow && floatWindow && sameWindow.webContents.id === floatWindow.webContents.id) }

    // ---- 5. resize：只改尺寸不动位置 ----
    // 注意：Windows 上无边框透明窗有 1px 非客户区，getBounds 比请求值大 1~2px，
    // 所以断言统一给 2px 容差，而不是精确相等。
    let resizeChecks: Record<string, unknown> = { skipped: true }
    if (floatWindow && !floatWindow.isDestroyed()) {
      const before = floatWindow.getBounds()
      // 悬浮窗自己调 resize（只允许悬浮窗改自己的尺寸）。
      await floatWindow.webContents.executeJavaScript('window.toolzen.resizePluginFloatWindow({ width: 480, height: 72 })')
      const after = floatWindow.getBounds()
      // 越界值收窄：5000 → 上限，1 → 下限。
      await floatWindow.webContents.executeJavaScript('window.toolzen.resizePluginFloatWindow({ width: 5000, height: 5000 })')
      const clamped = floatWindow.getBounds()
      await floatWindow.webContents.executeJavaScript('window.toolzen.resizePluginFloatWindow({ width: 1, height: 1 })')
      const floored = floatWindow.getBounds()
      const near = (value: number, target: number): boolean => Math.abs(value - target) <= 2
      // 允许 2px 误差的相等判断。
      resizeChecks = {
        widthApplied: near(after.width, 480),
        heightApplied: near(after.height, 72),
        positionKept: after.x === before.x && after.y === before.y,
        clampedToMaximum: near(clamped.width, pluginFloatWindowMaximumWidth) && near(clamped.height, pluginFloatWindowMaximumHeight),
        clampedToMinimum: near(floored.width, pluginFloatWindowMinimumWidth) && near(floored.height, pluginFloatWindowMinimumHeight)
      }
    }

    // ---- 6. 拖动：位移按屏幕坐标算，且**尺寸不能漂** ----
    let dragChecks: Record<string, unknown> = { skipped: true }
    if (floatWindow && !floatWindow.isDestroyed()) {
      const startBounds = floatWindow.getBounds()
      const startCursor = screen.getCursorScreenPoint()
      // 光标位置。
      // 直接驱动主进程那段会话（与 plugin-float:drag-* 三个信令走同一份状态），
      // 连拖多帧，验证尺寸不会因为「读 getBounds 再写回去」而逐帧累加。
      const movedCursor = { x: startCursor.x + 100, y: startCursor.y + 50 }
      // 移动后的光标位置。
      pluginFloatDragSession = {
        contentsId: floatWindow.webContents.id,
        startBounds: { x: startBounds.x, y: startBounds.y },
        startSize: { width: startBounds.width, height: startBounds.height },
        startCursor: { x: startCursor.x, y: startCursor.y }
      }
      // 连拖 30 帧，每帧都按同一套公式推位置。
      const sizes = []
      for (let frame = 0; frame < 30; frame += 1) {
        const session = pluginFloatDragSession
        // 当前拖动会话。
        if (!session) break
        const stepCursor = { x: startCursor.x + 4 * (frame + 1), y: startCursor.y + 2 * (frame + 1) }
        // 这一帧的光标位置。
        floatWindow.setBounds({
          x: session.startBounds.x + (stepCursor.x - session.startCursor.x),
          y: session.startBounds.y + (stepCursor.y - session.startCursor.y),
          width: session.startSize.width,
          height: session.startSize.height
        }, false)
        await new Promise((resolve) => setTimeout(resolve, 25))
        const current = floatWindow.getBounds()
        sizes.push(`${current.width}x${current.height}`)
      }
      const finalBounds = floatWindow.getBounds()
      // 尺寸稳定性判据：**不许有趋势性增长**。
      // Windows 上无边框透明窗的 setBounds 有 ±1px 的 DPI 取整抖动（实测在 395x63 / 395x64
      // 之间来回，120 帧净漂 1px），那是平台行为；真正要防的是「读 getBounds 再写回去」
      // 导致的逐帧累加 —— 修之前 6 帧就从 394x62 涨到 399x68（线性增长），
      // 拖一秒控制条会胖一圈。所以这里量的是**漂移上界**而不是逐帧相等。
      const widthDrift = finalBounds.width - startBounds.width
      // 全程宽度漂移。
      const heightDrift = finalBounds.height - startBounds.height
      // 全程高度漂移。
      dragChecks = {
        movedByCursorDelta: finalBounds.x === startBounds.x + 120 && finalBounds.y === startBounds.y + 60,
        // 30 帧允许 ±2px；修之前同样帧数会漂 20px 以上。
        sizeBounded: Math.abs(widthDrift) <= 2 && Math.abs(heightDrift) <= 2,
        // 诊断用：尺寸取值集合与净漂移量，失败时能直接看出漂了多少。
        sizeTrace: [...new Set(sizes)].join(' / '),
        drift: `${widthDrift}x${heightDrift}`
      }
      pluginFloatDragSession = null
    }

    // ---- 7. 消息：方向按发送者身份判定 ----
    let messageChecks: Record<string, unknown> = { skipped: true }
    if (floatWindow && !floatWindow.isDestroyed()) {
      // 在探针窗口（冒充主窗口那一侧）订阅，然后由悬浮窗发一条。
      await smokeWindow.webContents.executeJavaScript(`
        window.__floatReceived = [];
        window.toolzen.onPluginFloatMessage((payload) => { window.__floatReceived.push(payload) });
        true
      `)
      await floatWindow.webContents.executeJavaScript('window.toolzen.postPluginFloatMessage({ from: "float", tick: 42 })')
      // 等消息落到主窗口那一侧。
      const received = await (async () => {
        const deadline = Date.now() + 3000
        while (Date.now() < deadline) {
          const list = await smokeWindow!.webContents.executeJavaScript('window.__floatReceived')
          if (Array.isArray(list) && list.length > 0) return list
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        return []
      })()
      // 反方向：主窗口那一侧发，悬浮窗应当收到。
      await floatWindow.webContents.executeJavaScript(`
        window.__floatInbox = [];
        window.toolzen.onPluginFloatMessage((payload) => { window.__floatInbox.push(payload) });
        true
      `)
      await smokeWindow.webContents.executeJavaScript('window.toolzen.postPluginFloatMessage({ from: "host", tick: 7 })')
      const inbox = await (async () => {
        const deadline = Date.now() + 3000
        while (Date.now() < deadline) {
          const list = await floatWindow!.webContents.executeJavaScript('window.__floatInbox')
          if (Array.isArray(list) && list.length > 0) return list
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        return []
      })()
      messageChecks = {
        floatToHost: received.length === 1 && received[0]?.from === 'float' && received[0]?.tick === 42,
        hostToFloat: inbox.length === 1 && inbox[0]?.from === 'host' && inbox[0]?.tick === 7
      }
    }

    // ---- 8. 关闭：真的关掉 ----
    let closeChecks: Record<string, unknown> = { skipped: true }
    if (floatWindow && !floatWindow.isDestroyed()) {
      const closed = await bridge<boolean>('window.toolzen.closePluginFloatWindow()')
      await new Promise((resolve) => setTimeout(resolve, 400))
      closeChecks = {
        closeReturnedTrue: closed === true,
        windowDestroyed: floatWindow.isDestroyed(),
        registryCleared: findPluginFloatWindowByCode(smokePluginCode) === null
      }
    }

    // ---- 9. 兜底关闭：插件卸载时不留浮窗 ----
    const reopened = await bridge<boolean>('window.toolzen.openPluginFloatWindow({ width: 392, height: 60 })')
    const second = findPluginFloatWindowByCode(smokePluginCode)
    closePluginWindowsByCode(smokePluginCode)
    await new Promise((resolve) => setTimeout(resolve, 400))
    const fallbackChecks = {
      reopened: reopened === true && Boolean(second),
      closedOnPluginTeardown: !second || second.isDestroyed()
    }

    const groups = { bridgeChecks, identityChecks, openChecks, singleChecks, resizeChecks, dragChecks, messageChecks, closeChecks, fallbackChecks }
    // 判定只看**布尔**字段：这些组里还带着诊断用的字符串（actualSize / sizeTrace / drift），
    // 它们不参与通过与否，别让它们把整组拖成 false。
    const passed = Object.values(groups).every((group) => Object.values(group).every((value) => typeof value !== 'boolean' || value === true))
    return { passed, ...groups }
  } catch (error) {
    return { passed: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    // 收尾：清掉探针登记的上下文、残留的悬浮窗，并还原插件列表。
    if (smokeWindow && !smokeWindow.isDestroyed()) {
      pluginWindowContexts.delete(smokeWindow.webContents.id)
      smokeWindow.destroy()
    }
    closePluginFloatWindow(smokePluginCode)
    restorePlugins?.()
  }
}

async function runHostScreenCaptureSmoke(): Promise<Record<string, unknown>> {
  const root = mkdtempSync(join(tmpdir(), 'toolzen-capture-smoke-'))
  // 烟测自己的临时目录。
  const allowedDir = join(root, '允许')
  // 已授权目录。
  const blockedDir = join(root, '未授权')
  // 没被授权的目录，用来验护栏。
  const targetFile = join(allowedDir, 'out.bin')
  // 授权目录里的目标文件。
  const blockedFile = join(blockedDir, 'nope.bin')
  // 未授权目录里的目标文件。
  let smokeWindow: BrowserWindow | null = null
  try {
    mkdirSync(allowedDir, { recursive: true })
    mkdirSync(blockedDir, { recursive: true })

    smokeWindow = new BrowserWindow({
      show: false,
      webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false }
    })
    await smokeWindow.loadURL('data:text/html,<html><body>host-screen-capture-smoke</body></html>')
    // 走 preload 桥接，与插件调用完全同一条路。
    const bridge = <T>(expression: string): Promise<T> => smokeWindow!.webContents.executeJavaScript(expression) as Promise<T>

    // ---- 1. 采集源枚举 ----
    const sources = await bridge<Array<Record<string, unknown>>>(
      `window.toolzen.getDesktopSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true })`
    )
    // 屏幕源。
    const screens = sources.filter((item) => item.kind === 'screen')
    // 窗口源。
    const windows = sources.filter((item) => item.kind === 'window')
    // 只枚举不取缩略图。
    const bare = await bridge<Array<Record<string, unknown>>>(
      `window.toolzen.getDesktopSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })`
    )
    // 混入非法类型：只保留合法的两种。
    const narrowed = await bridge<Array<Record<string, unknown>>>(
      `window.toolzen.getDesktopSources({ types: ['screen', 'bogus', 'window'], thumbnailSize: { width: 0, height: 0 } })`
    )
    const sourceChecks = {
      isArray: Array.isArray(sources),
      hasScreen: screens.length > 0,
      hasWindow: windows.length > 0,
      screenIdShape: screens.every((item) => String(item.id).startsWith('screen:')),
      windowIdShape: windows.every((item) => String(item.id).startsWith('window:')),
      // 缩略图是 Data URL；屏幕源的 appIcon 必须为空串（不判空会抛）。
      screenThumbnail: screens.every((item) => String(item.thumbnail).startsWith('data:image/')),
      screenAppIconEmpty: screens.every((item) => item.appIcon === ''),
      // 尺寸给 0 时不取缩略图：省时间的关键。
      bareSkipsThumbnail: bare.length > 0 && bare.every((item) => item.thumbnail === ''),
      // 收窄：只认 screen / window，别的类型被丢掉。
      narrowsTypes: narrowed.length > 0 && narrowed.every((item) => item.kind === 'screen' || item.kind === 'window')
    }

    // ---- 2. file:write-content 的授权护栏 ----
    const writeViaBridge = (path: string, text: string): Promise<Record<string, unknown>> => bridge<Record<string, unknown>>(
      `(() => {
        const bytes = new TextEncoder().encode(${JSON.stringify(text)});
        return window.toolzen.writeFileContent({ path: ${JSON.stringify(path)}, data: bytes.buffer });
      })()`
    )
    const blocked = await writeViaBridge(blockedFile, 'nope')
    // 相对路径直接判非法。
    const relative = await bridge<Record<string, unknown>>(
      `window.toolzen.writeFileContent({ path: 'relative.bin', data: new Uint8Array([1]).buffer })`
    )
    const fileChecks: Record<string, unknown> = {
      // 未授权目录里的路径必须被拒，且真的没落盘。
      blocksUnauthorized: blocked?.ok === false && blocked?.code === 'not-granted',
      unauthorizedNotWritten: !existsSync(blockedFile),
      rejectsRelative: relative?.ok === false && relative?.code === 'invalid'
    }
    // 授权这个目录之后，同一个路径应当能写。
    grantPluginFilePaths([allowedDir])
    const written = await writeViaBridge(targetFile, 'payload')
    // 落盘内容。
    const bytes = existsSync(targetFile) ? readFileSync(targetFile) : Buffer.alloc(0)
    fileChecks.writesAfterGrant = written?.ok === true && written?.path === targetFile
    fileChecks.contentLanded = bytes.toString('utf-8') === 'payload'
    // 非二进制内容判非法。要放在授权之后测：handler 先判授权再判 data，
    // 拿未授权路径去测只会拿到 not-granted，测不到 invalid 这条。
    const nonBinary = await bridge<Record<string, unknown>>(
      `window.toolzen.writeFileContent({ path: ${JSON.stringify(targetFile)}, data: 'not-bytes' })`
    )
    fileChecks.rejectsNonBinary = nonBinary?.ok === false && nonBinary?.code === 'invalid'
    // 父目录不存在时自动补建：写进一个还没建过的子目录。
    const nestedTarget = join(allowedDir, '深层', '子目录', 'nested.bin')
    const nestedWritten = await writeViaBridge(nestedTarget, 'deep')
    fileChecks.createsParent = nestedWritten?.ok === true && existsSync(nestedTarget)

    // ---- 3. 媒体权限状态：取值必须落在契约里 ----
    const statuses = await bridge<string[]>(
      `Promise.all(['screen', 'microphone', 'camera', 'bogus'].map((type) => window.toolzen.getMediaAccessStatus(type)))`
    )
    const allowedStatuses = ['not-determined', 'granted', 'denied', 'restricted', 'unknown']
    const mediaChecks = {
      allInContract: statuses.every((value) => allowedStatuses.includes(String(value))),
      // 非法类型统一回 unknown。
      bogusIsUnknown: statuses[3] === 'unknown'
    }

    // ---- 4. 会话重置持有语义 ----
    const heldBefore = await bridge<boolean>('window.toolzen.holdSessionReset(true)')
    const heldAfter = await bridge<boolean>('window.toolzen.holdSessionReset(false)')
    const holdChecks = {
      holdReportsHeld: heldBefore === true,
      releaseReportsFree: heldAfter === false
    }

    // ---- 5. 快捷键策略：裸功能键放行、裸字母数字仍然拒绝 ----
    const shortcutChecks = {
      bareF10: normalizePluginShortcut('F10') !== null,
      bareF1: normalizePluginShortcut('F1') !== null,
      bareF24: normalizePluginShortcut('F24') !== null,
      // F25 不在 F1–F24 范围里。
      bareF25: normalizePluginShortcut('F25') === null,
      // 裸字母 / 数字仍然拒绝：那会把整个系统的那个键抢走。
      bareLetter: normalizePluginShortcut('A') === null,
      bareDigit: normalizePluginShortcut('5') === null,
      // 裸命名键（空格 / 回车等）也仍然拒绝。
      bareSpace: normalizePluginShortcut('Space') === null,
      // 带修饰键的组合照旧。
      comboStillWorks: normalizePluginShortcut('CommandOrControl+Shift+K') !== null
    }

    // ---- 6. 区域选区覆盖层：真开一层、验坐标换算、验用完自关 ----
    //
    // 坐标换算与「覆盖层原点」是这段最容易写错的地方，所以这里驱动真实的覆盖层窗口。
    // 全程带超时护栏：覆盖层是置顶窗，万一没按预期关闭，不能让整条烟测挂住。
    const regionChecks: Record<string, unknown> = {}
    const displays = screen.getAllDisplays()
    // 覆盖层原点：所有显示器边界的左上角（与 selectScreenRegion 的算法一致）。
    const originX = Math.min(...displays.map((item) => item.bounds.x))
    // 覆盖层原点纵坐标。
    const originY = Math.min(...displays.map((item) => item.bounds.y))

    /** 等一个「新出现的窗口」（就是覆盖层）。 */
    const waitForOverlay = async (knownIds: Set<number>, timeoutMs: number): Promise<BrowserWindow | null> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const found = BrowserWindow.getAllWindows().find((item) => !knownIds.has(item.id) && !item.isDestroyed())
        // 新出现的那个窗口就是覆盖层。
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return null
    }
    /** 给一个 promise 加超时，超时回 fallback。 */
    const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> => {
      return await Promise.race([
        promise,
        new Promise<T>((resolve) => setTimeout(() => resolve(fallback), timeoutMs))
      ])
    }

    const idsBefore = new Set(BrowserWindow.getAllWindows().map((item) => item.id))
    const regionPromise = bridge<Record<string, number> | null>('window.toolzen.selectScreenRegion()')
    const overlay = await waitForOverlay(idsBefore, 8000)
    regionChecks.overlayOpened = Boolean(overlay)
    if (overlay) {
      // 覆盖层页面要真的渲染出来（半透明遮罩 + 拖拽提示）。
      regionChecks.overlayRendered = await withTimeout(
        overlay.webContents.executeJavaScript('document.body.innerText.includes("拖拽框选录制区域")'),
        5000,
        false
      )
      // 从烟测窗口回传矩形：handler 不校验 sender，落到的是当前这一轮选区。
      await bridge<boolean>('window.toolzen.regionSelectDone({ x: 10, y: 20, width: 300, height: 200 })')
      const rect = await withTimeout(regionPromise, 5000, null)
      // 回传的坐标要带上覆盖层原点，否则多屏/负坐标布局下选区会整体偏移。
      regionChecks.originOffsetApplied = rect?.x === originX + 10
        && rect?.y === originY + 20
        && rect?.width === 300
        && rect?.height === 200
      await new Promise((resolve) => setTimeout(resolve, 400))
      // 覆盖层用完必须自己关掉，不能留一层透明窗盖在桌面上。
      regionChecks.overlayClosed = !BrowserWindow.getAllWindows().some((item) => item.id === overlay.id)

      // 取消：应当回 null，且同样把覆盖层关掉。
      const idsBeforeCancel = new Set(BrowserWindow.getAllWindows().map((item) => item.id))
      const cancelPromise = bridge<Record<string, number> | null>('window.toolzen.selectScreenRegion()')
      const cancelOverlay = await waitForOverlay(idsBeforeCancel, 8000)
      if (cancelOverlay) {
        await bridge<boolean>('window.toolzen.regionSelectCancel()')
        regionChecks.cancelsToNull = (await withTimeout(cancelPromise, 5000, undefined as unknown as null)) === null
        await new Promise((resolve) => setTimeout(resolve, 400))
        regionChecks.cancelClosedOverlay = !BrowserWindow.getAllWindows().some((item) => item.id === cancelOverlay.id)
      } else {
        regionChecks.cancelsToNull = false
        regionChecks.cancelClosedOverlay = false
      }
    } else {
      regionChecks.overlayRendered = false
      regionChecks.originOffsetApplied = false
      regionChecks.overlayClosed = false
      regionChecks.cancelsToNull = false
      regionChecks.cancelClosedOverlay = false
    }

    const passed = Object.values(sourceChecks).every(Boolean)
      && Object.values(fileChecks).every(Boolean)
      && Object.values(mediaChecks).every(Boolean)
      && Object.values(holdChecks).every(Boolean)
      && Object.values(shortcutChecks).every(Boolean)
      && Object.values(regionChecks).every(Boolean)

    return { passed, sourceChecks, fileChecks, mediaChecks, holdChecks, shortcutChecks, regionChecks, sourceCount: sources.length }
  } catch (error) {
    return { passed: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (smokeWindow && !smokeWindow.isDestroyed()) smokeWindow.destroy()
    rmSync(root, { recursive: true, force: true })
  }
}

async function runPluginNetworkFetchSmoke(): Promise<Record<string, unknown>> {
  // 兜底：网络烟测自己挂住时也要出结果，不能把整趟客户端烟测拖到超时。
  return await Promise.race([
    runPluginNetworkFetchSmokeBody(),
    new Promise<Record<string, unknown>>((resolve) => setTimeout(() => resolve({ passed: false, timedOut: true, trace: pluginFetchTrace.join(' | ') }), 20000))
  ])
}

async function runPluginNetworkFetchSmokeBody(): Promise<Record<string, unknown>> {
  pluginFetchTrace.length = 0
  const server = createHttpServer((request, response) => {
    tracePluginFetch('server:' + String(request.url))
    if (request.url === '/sse') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Smoke': 'yes' })
      response.write('data: 你\n\n')
      setTimeout(() => response.write('data: 好\n\n'), 20)
      setTimeout(() => response.end('data: [DONE]\n\n'), 40)
      return
    }
    if (request.url === '/echo') {
      let body = ''
      request.on('data', (chunk) => { body += String(chunk) })
      request.on('end', () => {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ method: request.method, authorization: String(request.headers.authorization || ''), contentType: String(request.headers['content-type'] || ''), weird: String(request.headers['x-weird'] || ''), body }))
      })
      return
    }
    if (request.url === '/slow-body') {
      // 立刻推第一块、1.2 秒后才收尾：用来验「不等整个 body 收完就回来」。
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.write('早')
      setTimeout(() => response.end('晚'), 1200)
      return
    }
    if (request.url === '/hang') {
      // 先推一块、3 秒后才收尾：既保证响应头一定到，又给「流中途中断」留出窗口。
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write('data: 开始\n\n')
      setTimeout(() => response.end('data: [DONE]\n\n'), 3000)
      return
    }
    response.writeHead(404, { 'Content-Type': 'text/plain' })
    response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  // 本地服务的端口。
  const port = typeof address === 'object' && address ? address.port : 0
  const base = `http://127.0.0.1:${port}`
  tracePluginFetch('listen:' + port)

  /** 收事件用的假窗口。 */
  function makeSender(events: { chunks: Uint8Array[]; ended: boolean; error: string }) {
    return {
      isDestroyed: () => false,
      once: () => undefined,
      /*
       * removeListener 必须给，哪怕它什么也不做。
       *
       * 流结束走的是 finishPluginStream → record.unbindOwner() → sender.removeListener(...)。
       * 这里原先只有 once 没有 removeListener，于是每次流正常收尾都会抛
       * 「TypeError: sender.removeListener is not a function」，而且是在 response 的
       * 'end' 事件里抛的——变成主进程未捕获异常，弹一个错误框把整趟烟测打断。
       * 真实的 WebContents 两个方法都有，所以这个坑只在这个桩上存在。
       */
      removeListener: () => undefined,
      send: (channel: string, data: { chunk?: Uint8Array; code?: string; message?: string }) => {
        if (channel === 'network:fetch-chunk' && data.chunk) events.chunks.push(data.chunk)
        else if (channel === 'network:fetch-end') events.ended = true
        else if (channel === 'network:fetch-error') events.error = data.message || data.code || 'error'
      }
    } as unknown as WebContents
  }

  /** 等到流结束或出错，最多等 2 秒。 */
  async function settle(events: { ended: boolean; error: string }): Promise<void> {
    const deadline = Date.now() + 2000
    while (!events.ended && !events.error && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  }

  /** 把收到的分块拼成一段文本。 */
  function joinChunks(chunks: Uint8Array[]): string {
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8').decode(merged)
  }

  const checks: Record<string, boolean> = {}
  try {
    // 1. 流式：头部先回、分块按到达顺序推、end 收尾。
    const streamEvents = { chunks: [] as Uint8Array[], ended: false, error: '' }
    tracePluginFetch('sse-await')
    const stream = await startPluginFetch(makeSender(streamEvents), 'smoke-stream', { url: `${base}/sse`, method: 'GET', headers: [], body: '', timeoutMs: 5000 }, new AbortController())
    tracePluginFetch('sse-await-returned+' + (Date.now() - (pluginFetchT0 || 0)) + ' ok=' + stream.ok)
    checks.streamHeaders = stream.ok === true && stream.status === 200 && stream.headers.some(([name]) => name.toLowerCase() === 'x-smoke')
    await settle(streamEvents)
    checks.streamBody = joinChunks(streamEvents.chunks) === 'data: 你\n\ndata: 好\n\ndata: [DONE]\n\n'
    checks.streamIncremental = streamEvents.chunks.length >= 2
    checks.streamEnded = streamEvents.ended === true && streamEvents.error === ''

    // 2. POST：方法、Authorization 与请求体原样送到上游。
    const postEvents = { chunks: [] as Uint8Array[], ended: false, error: '' }
    tracePluginFetch('post-await')
    const post = await startPluginFetch(makeSender(postEvents), 'smoke-post', { url: `${base}/echo`, method: 'POST', headers: [['Authorization', 'Bearer smoke'], ['Content-Type', 'application/json']], body: '{"a":1}', timeoutMs: 5000 }, new AbortController())
    tracePluginFetch('post-headers:' + post.ok)
    await settle(postEvents)
    // 上游看到的这份请求。
    const echoed = (() => { try { return JSON.parse(joinChunks(postEvents.chunks)) as { method?: string; authorization?: string; contentType?: string; body?: string } } catch { return {} } })()
    checks.postForwarded = post.ok === true && echoed.method === 'POST' && echoed.authorization === 'Bearer smoke' && echoed.contentType === 'application/json' && echoed.body === '{"a":1}'

    // 3.5 头值里带换行（粘贴密钥的典型脏数据）：收窄阶段要把它清掉，且绝不能连累 Authorization。
    const normalized = normalizePluginFetchRequest({ url: `${base}/echo`, method: 'POST', headers: [['X-Weird', 'a\nb'], ['Authorization', 'Bearer keep']], body: '{}', timeoutMs: 5000 })
    checks.badHeaderStripped =
      !('error' in normalized) && normalized.headers[0][1] === 'ab' && normalized.headers[1][1] === 'Bearer keep'
    const weirdEvents = { chunks: [] as Uint8Array[], ended: false, error: '' }
    const weird = await startPluginFetch(
      makeSender(weirdEvents),
      'smoke-weird',
      'error' in normalized ? { url: `${base}/echo`, method: 'POST', headers: [], body: '', timeoutMs: 5000 } : normalized,
      new AbortController()
    )
    await settle(weirdEvents)
    const weirdEchoed = (() => {
      try {
        return JSON.parse(joinChunks(weirdEvents.chunks)) as { authorization?: string; weird?: string }
      } catch {
        return {}
      }
    })()
    // 换行被清掉之后请求照常发出去，Authorization 完好。
    checks.badHeaderKeepsAuth = weird.ok === true && weirdEchoed.authorization === 'Bearer keep' && !String(weirdEchoed.weird || '').includes('\n')

    // 3.6 头值实在不合法（这里绕过收窄、直接给带换行的值）：必须明确失败。
    // 旧实现是静默丢掉这个头继续发——Authorization 因此可能整条消失，上游只回「缺密钥」。
    const rejectedEvents = { chunks: [] as Uint8Array[], ended: false, error: '' }
    const rejected = await startPluginFetch(
      makeSender(rejectedEvents),
      'smoke-reject',
      { url: `${base}/echo`, method: 'POST', headers: [['Authorization', 'Bearer keep'], ['X-Bad', 'a\nb']], body: '{}', timeoutMs: 5000 },
      new AbortController()
    )
    await settle(rejectedEvents)
    checks.badHeaderRejected = rejected.ok === false && rejected.code === 'EINVALID_HEADER' && rejectedEvents.chunks.length === 0

    // 3. 回来得早：上游要 1.2 秒才收尾，这里必须几百毫秒内就拿到 Response，否则流式对话会被攒批。
    const slowEvents = { chunks: [] as Uint8Array[], ended: false, error: '' }
    const slowStartedAt = Date.now()
    tracePluginFetch('slow-await')
    const slow = await startPluginFetch(makeSender(slowEvents), 'smoke-slow', { url: `${base}/slow-body`, method: 'GET', headers: [], body: '', timeoutMs: 5000 }, new AbortController())
    tracePluginFetch('slow-await-returned+' + (Date.now() - slowStartedAt) + ' ok=' + slow.ok)
    await settle(slowEvents)
    checks.slowBodyArrived = joinChunks(slowEvents.chunks) === '早晚'

    // 4. 中断：掐掉之后流以 ABORT_ERR 收尾，而不是静默结束。
    const hangEvents = { chunks: [] as Uint8Array[], ended: false, error: '' }
    const hangController = new AbortController()
    tracePluginFetch('hang-await')
    const hang = await startPluginFetch(makeSender(hangEvents), 'smoke-hang', { url: `${base}/hang`, method: 'GET', headers: [], body: '', timeoutMs: 5000 }, hangController)
    tracePluginFetch('hang-await-returned+' + (Date.now() - (pluginFetchT0 || 0)) + ' ok=' + hang.ok)
    await settle(hangEvents)
    // 这个接口的正文要 3 秒后才收尾，settle 最多等 2 秒：此刻已经拿到分块，
    // 就说明数据是真·增量推上来的，而不是等上游说完再一次性给。
    checks.chunkWhileBodyOpen = hangEvents.chunks.length >= 1 && hangEvents.ended === false
    hangController.abort()
    await settle(hangEvents)
    // 头部到了就掐流，没到就直接掐：两种都该以 ABORT_ERR 收尾。
    checks.abortStopsStream = (hang.ok === true ? hangEvents.error === '请求已中断' && hangEvents.ended === false : hang.code === 'ABORT_ERR')
    checks.abortStarted = hang.ok === true
    checks.abortGotFirstChunk = hangEvents.chunks.length >= 1
    checks.abortErrorMatched = hangEvents.error === '请求已中断'
    checks.abortNoEnd = hangEvents.ended === false

    // 5. 协议护栏：file:// 与自定义协议不许走这条通道。
    checks.rejectsFileUrl = 'error' in normalizePluginFetchRequest({ url: 'file:///C:/Windows/win.ini' })
    checks.rejectsUnknownProtocol = 'error' in normalizePluginFetchRequest({ url: 'ftp://example.com/x' })
    checks.rejectsBadUrl = 'error' in normalizePluginFetchRequest({ url: 'not a url' })
    checks.acceptsHttps = !('error' in normalizePluginFetchRequest({ url: 'https://example.com/v1/models', method: 'post' }))
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
  const passed = Object.values(checks).every(Boolean)
  // 轨迹只在失败时带出来，省得正常状态下把状态 JSON 撑长。
  return passed ? { ...checks, passed } : { ...checks, passed, trace: pluginFetchTrace.join(' | ') }
}

/**
 * 注册 IPC 接口。
 */
function registerIpc(): void {
  ipcMain.handle('app:data', () => { const data = readData(); return { ...data, users: [], currentUser: toUserProfile(data.users.find((user) => user.id === data.currentUserId)), pinnedLaunchers: getCurrentUserPinnedLaunchers(data) } })
  ipcMain.handle('ai:config', async (): Promise<AiChatPublicConfig> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) {
      // 未登录在这里就下结论，不往服务端跑一趟：插件要靠这个字段决定显示登录引导还是聊天界面。
      return {
        loggedIn: false,
        enabled: false,
        reason: '登录后即可使用平台 AI 服务',
        models: [],
        defaultModel: ''
      }
    }
    const config = await fetchAiChatPlatformConfig()
    // 服务端下发的完整配置。
    const { ticket: _ticket, signKey: _signKey, expiresAt: _expiresAt, ...publicConfig } = config
    // 剥掉票据与签名密钥后的下发内容。签名只在主进程现算，密钥不出这一层。
    return { loggedIn: true, ...publicConfig }
  })
  ipcMain.handle('ai:usage', async () => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    return requestServer(data.settings, '/api/user/ai-chat/usage')
  })
  ipcMain.handle('ai:chat-start', async (event, payload: unknown): Promise<string> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    const requestId = randomUUID()
    // 本次流的业务 id，渲染层靠它把 chunk 认回自己那条请求（同一个窗口可能并发多条）。
    const controller = new AbortController()
    // 本次流的中断控制器。
    aiChatStreams.set(requestId, controller)
    // 发起它的窗口关掉时顺手掐掉上游请求，别让它在后台白跑。
    event.sender.once('destroyed', () => controller.abort())
    // 流本身在后台跑，这里立刻把 id 还给渲染层，否则 invoke 要等到模型说完整段话才 resolve。
    void runAiChatStream(event.sender, requestId, payload, controller)
    return requestId
  })
  ipcMain.handle('ai:chat-abort', (_event, requestId: string): boolean => {
    const controller = aiChatStreams.get(requestId)
    // 目标流的中断控制器。
    if (!controller) return false
    controller.abort()
    return true
  })
  /**
   * 插件侧的平台 AI 流式对话。
   *
   * 与上面 `ai:chat-start` 是**两条独立的通道**，走的端点也不同：那条打
   * `/api/user/ai-chat/stream`、扣用户的内置对话额度；这条打
   * `/api/user/ai-chat/plugin-stream`、扣服务端单开的那一档插件额度。
   * 分开的理由是成本与体验：插件可以循环调用（工具调用会一轮轮发请求），
   * 共用一个额度池时一个坏插件就能把用户当天的对话次数吃光，而用户只会以为客户端坏了。
   */
  ipcMain.handle('ai:plugin-stream-start', async (event, payload: unknown): Promise<string> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    const requestId = randomUUID()
    // 本次流的业务 id，渲染层靠它把分块认回自己那条请求（工具循环会并发多条）。
    const controller = new AbortController()
    // 本次流的中断控制器。
    aiChatStreams.set(requestId, controller)
    // 发起它的窗口关掉时顺手掐掉上游请求。
    event.sender.once('destroyed', () => controller.abort())
    void runPluginAiChatStream(event.sender, requestId, payload, controller)
    return requestId
  })
  /** 中断一次插件侧 AI 对话。与内置对话共用 aiChatStreams 那张表：id 是 UUID，不会撞。 */
  ipcMain.handle('ai:plugin-stream-abort', (_event, requestId: string): boolean => {
    const controller = aiChatStreams.get(String(requestId || ''))
    // 目标流的中断控制器。
    if (!controller) return false
    controller.abort()
    return true
  })
  /**
   * 翻译服务状态：开没开、今天还剩几次。
   *
   * 只回这些——上游地址、密钥与模型名留在服务端，**连主进程都不缓存**，
   * 每次请求由服务端现取现用。所以这里回的 payload 不可能泄露它们。
   */
  ipcMain.handle('translate:config', async (): Promise<{ enabled: boolean; reason: string; quota?: unknown; loggedIn: boolean }> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) {
      return { enabled: false, reason: '请先登录账号', loggedIn: false }
    }
    try {
      const config = await fetchAiTranslateConfig()
      return { enabled: config.enabled, reason: config.reason, quota: config.quota, loggedIn: true }
    } catch (error) {
      // 拉不到配置不是致命错误：界面上显示一句原因即可，插件仍然能打开。
      return { enabled: false, reason: error instanceof Error ? error.message : '翻译服务配置获取失败', loggedIn: true }
    }
  })
  /** 发起一次翻译流，立刻返回本次请求 id；内容通过 translate:chunk 陆续推来。 */
  ipcMain.handle('translate:stream-start', async (event, payload: unknown): Promise<string> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    const requestId = randomUUID()
    // 本次流的业务 id。
    const controller = new AbortController()
    // 本次流的中断控制器。
    translateStreams.set(requestId, controller)
    // 发起它的窗口关掉时顺手掐掉上游请求。
    event.sender.once('destroyed', () => controller.abort())
    void runTranslateStream(event.sender, requestId, payload, controller)
    return requestId
  })
  /** 中断一次翻译流；已经结束时返回 false。 */
  ipcMain.handle('translate:stream-abort', (_event, requestId: string): boolean => {
    const controller = translateStreams.get(String(requestId || ''))
    // 目标流的中断控制器。
    if (!controller) return false
    controller.abort()
    return true
  })
  /**
   * 插件可用的模型清单。
   *
   * 复用内置对话那份配置（同一个模型清单），但**剩余次数换成插件额度**——服务端在
   * config 的 `pluginQuota` 字段里给。插件拿到的 `remaining` 与内置对话界面上显示的
   * 那个数字是两回事，这一点必须在这里就换对，否则插件会显示一个不属于它的余额。
   */
  ipcMain.handle('ai:plugin-models', async (): Promise<unknown[]> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) return []
    const config = await fetchAiChatPlatformConfig()
    const quota = config.pluginQuota
    // 插件额度（服务端新增的字段）；老服务端没有这一项时按「没有额度」处理。
    return config.models
      .filter((model) => (model.kind || 'chat') === 'chat')
      .map((model) => ({
        id: model.id,
        label: model.label,
        remaining: quota ? quota.remaining : 0,
        unlimited: quota ? quota.unlimited : false
      }))
    // 说明：`vision` 这一项暂时不给。服务端下发的模型配置里还没有这个标记，
    // 在这里凭空猜一个（比如「名字里带 vl 就算支持视觉」）会让插件拿到一个错的能力声明，
    // 而它据此构造的多模态请求会在上游被拒。等模型配置里真的带上 vision 再加。
  })
  ipcMain.handle('ai:image', async (_event, payload: unknown): Promise<{ images: { dataUrl: string; fileUrl: string }[] }> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    // 生图是一次性的：上游算完才回，没有流可转，所以这里直接等到结果。给足 3 分钟——
    // 出图比出字慢一个量级，排队加推理几分钟是常态。
    let response = await postSignedAiChat('/api/user/ai-chat/images', payload, AbortSignal.timeout(3 * 60 * 1000))
    // 票据可能已过期，换一张重试一次。
    if (response.status === 401) {
      await fetchAiChatPlatformConfig()
      response = await postSignedAiChat('/api/user/ai-chat/images', payload, AbortSignal.timeout(3 * 60 * 1000))
    }
    const text = await response.text()
    // 服务端响应正文。
    if (!response.ok) throw new Error(describeAiChatError(response.status, text))
    const parsed = JSON.parse(text) as { data?: { images?: { dataUrl: string }[] } }
    // 解析后的响应体。
    const rawImages = parsed?.data?.images
    // 服务端回来的图片列表。
    const images = Array.isArray(rawImages) ? rawImages : []
    // 顺手把图落成文件：历史记录要能留得住，而图片本身不能进插件的本地存储
    // （那是 localStorage 语义，只有几 MB，存两张 1024 的图就满了）。
    const directory = join(app.getPath('userData'), 'ai-images')
    // 生成图的存放目录。
    mkdirSync(directory, { recursive: true })
    return {
      images: images.map((image, index) => {
        const matched = /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(String(image.dataUrl || ''))
        // base64 内嵌的图才能落盘；上游给临时链接的照原样放行，只是留不下来。
        if (!matched) return { dataUrl: image.dataUrl, fileUrl: '' }
        const extension = matched[1].toLowerCase() === 'jpeg' ? 'jpg' : matched[1].toLowerCase()
        // 文件扩展名。
        const filePath = join(directory, `ai-${Date.now()}-${index}.${extension}`)
        // 落盘路径。
        writeFileSync(filePath, Buffer.from(matched[2], 'base64'))
        return { dataUrl: image.dataUrl, fileUrl: `file:///${filePath.replace(/\\/g, '/')}` }
      })
    }
  })
  ipcMain.handle('ai:image-read', async (_event, payload: { fileUrl?: string }): Promise<string> => {
    const matched = /^file:\/\/\/(.+)$/i.exec(String(payload?.fileUrl || ''))
    // file URL 里的路径部分。
    if (!matched) return ''
    const filePath = decodeURIComponent(matched[1])
    // 解码后的本地路径。
    try {
      // 渲染层不能直接加载 file://：dev 下页面是 http://，跨协议取本地文件会被 Chromium 拦掉
      // （打包后是 file:// 页面，能取，但两种模式要一致），所以统一由主进程读出来喂回去。
      const buffer = readFileSync(filePath)
      // 文件内容。
      const extension = (filePath.split('.').pop() || 'png').toLowerCase()
      // 扩展名，用来拼 MIME。
      const mime = extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : `image/${extension}`
      return `data:${mime};base64,${buffer.toString('base64')}`
    } catch {
      // 文件被删了或读不到：回空串，界面显示占位即可。
      return ''
    }
  })
  ipcMain.handle('ai:image-save', async (_event, payload: { dataUrl?: string; suggestedName?: string }): Promise<boolean> => {
    const matched = /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(String(payload?.dataUrl || ''))
    // data URL 的解析结果；只认 base64 内嵌的图，上游返回的临时链接不走这条路。
    if (!matched) return false
    const extension = matched[1].toLowerCase() === 'jpeg' ? 'jpg' : matched[1].toLowerCase()
    // 文件扩展名。
    const result = await dialog.showSaveDialog({
      defaultPath: payload.suggestedName || `ai-image.${extension}`,
      filters: [{ name: '图片', extensions: [extension] }]
    })
    if (result.canceled || !result.filePath) return false
    writeFileSync(result.filePath, Buffer.from(matched[2], 'base64'))
    return true
  })
  /**
   * 提交一个生视频任务，立刻返回任务标识。
   *
   * 与生图不同：视频是异步的，这一步只把任务放进上游队列就回来，
   * 真正的等待在 ai:video-status 的轮询里（见下面的 handler 与 ai-video.ts 的注释）。
   */
  ipcMain.handle('ai:video-create', async (_event, payload: unknown): Promise<{ videoId: string; status: string; seconds: string; size: string }> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    let response = await postSignedAiChat('/api/user/ai-chat/videos', payload, AbortSignal.timeout(2 * 60 * 1000))
    // 票据可能已过期，换一张重试一次。
    if (response.status === 401) {
      await fetchAiChatPlatformConfig()
      response = await postSignedAiChat('/api/user/ai-chat/videos', payload, AbortSignal.timeout(2 * 60 * 1000))
    }
    const text = await response.text()
    // 服务端响应正文。
    if (!response.ok) throw new Error(describeAiChatError(response.status, text))
    return JSON.parse(text).data
  })
  /**
   * 轮询一个生视频任务。
   *
   * 把服务端给的相对内容地址补成绝对地址再交给渲染层：`<video src>` 需要一个能直接播的 URL，
   * 而服务端不知道自己是挂在哪个域名后面的（反代、局域网地址都可能），只有客户端知道自己连的是谁。
   */
  ipcMain.handle('ai:video-status', async (_event, payload: { videoId?: string; model?: string }): Promise<unknown> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    const videoId = String(payload?.videoId || '')
    // 任务标识。
    if (!videoId) throw new Error('缺少任务标识')
    const body = { model: String(payload?.model || '') }
    // 轮询请求体：模型是拼上游查询地址用的，服务端要它。
    const path = `/api/user/ai-chat/videos/${encodeURIComponent(videoId)}`
    let response = await postSignedAiChat(path, body, AbortSignal.timeout(60 * 1000))
    if (response.status === 401) {
      await fetchAiChatPlatformConfig()
      response = await postSignedAiChat(path, body, AbortSignal.timeout(60 * 1000))
    }
    const text = await response.text()
    // 服务端响应正文。
    if (!response.ok) throw new Error(describeAiChatError(response.status, text))
    const view = JSON.parse(text).data as { contentUrl?: string }
    // 服务端给的任务视图。
    if (view?.contentUrl && view.contentUrl.startsWith('/')) {
      const baseUrl = (data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/+$/, '')
      // 规范化后的服务端地址。
      view.contentUrl = baseUrl + view.contentUrl
    }
    return view
  })
  /** 上传一张参考图，换回上游能公开取到的地址（URL 由服务端按自己的公开地址拼）。 */
  ipcMain.handle('ai:video-media-upload', async (_event, payload: { dataUrl?: string }): Promise<{ url: string }> => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    return await requestServer<{ url: string }>(data.settings, '/api/user/ai-chat/video-media', {
      method: 'POST',
      body: JSON.stringify({ dataUrl: String(payload?.dataUrl || '') })
    })
  })
  /**
   * 把成品视频另存到本地。
   *
   * 内容要从代理地址取回来再落盘：客户端手里只有本服务器的代理地址（上游直链不下发），
   * 所以这里不能像图片那样直接把 dataUrl 写文件了事。
   */
  ipcMain.handle('ai:video-save', async (_event, payload: { contentUrl?: string; suggestedName?: string }): Promise<boolean> => {
    const contentUrl = String(payload?.contentUrl || '')
    // 代理地址。
    if (!contentUrl) return false
    const result = await dialog.showSaveDialog({
      defaultPath: payload.suggestedName || `ai-video-${Date.now()}.mp4`,
      filters: [{ name: '视频', extensions: ['mp4'] }]
    })
    if (result.canceled || !result.filePath) return false
    // 下载与写盘都放在对话框之后：用户取消时不该白拉一遍几十兆的视频。
    const response = await fetch(contentUrl, { signal: AbortSignal.timeout(5 * 60 * 1000) })
    if (!response.ok) throw new Error(describeAiChatError(response.status, await response.text().catch(() => '')))
    writeFileSync(result.filePath, Buffer.from(await response.arrayBuffer()))
    return true
  })
  ipcMain.handle('avatar:upload', async (_event, payload: { dataBase64: string; mimeType?: string; fileName?: string }) => {
    const result = await uploadImageToImageBed({ ...payload, scene: 'avatar' })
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
  ipcMain.handle('auth:register', async (event, payload: { username: string; password: string; nickname?: string; email: string; emailCode: string }) => {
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
    broadcastAppDataChanged('auth', event.sender.id)
    return toUserProfile(user)
  })
  ipcMain.handle('auth:login', async (event, payload: { username: string; password: string }) => {
    const data = readData()
    // 当前应用数据。
    const user = await loginAgainstServer(data, payload)
    // 服务端校验通过的当前用户。
    appendLog(data, 'auth', user.username, 'Login')
    writeData(data)
    broadcastAppDataChanged('auth', event.sender.id)
    return toUserProfile(user)
  })
  /** 上报本地客户端日志；登录页可匿名上报，已登录时自动绑定当前账号。 */
  ipcMain.handle('client-logs:upload', async (_event, payload?: { username?: string }) => {
    const data = readData()
    // 当前应用数据。
    const serverSettings = data.currentUserId == null
      ? { ...data.settings, serverToken: '' }
      : data.settings
    // 未登录时强制匿名，避免残留令牌改变上报身份。
    const result = await requestServer<{ id: number; logCount: number }>(serverSettings, '/api/client-log-reports', {
      method: 'POST',
      body: JSON.stringify({
        username: String(payload?.username || '').trim(),
        appVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        logs: data.logs
      })
    })
    // 服务端返回的上报结果。
    appendLog(data, 'client_log_report', String(result.id), `Upload ${result.logCount} application logs`)
    writeData(data)
    return result
  })
  ipcMain.handle('auth:logout', (event) => {
    const data = readData()
    // 当前应用数据。
    const user = data.users.find((item) => item.id === data.currentUserId)
    // 退出前的当前用户。
    appendLog(data, 'auth', user?.username || 'unknown', 'Logout')
    normalizeUnauthenticatedPluginState(data)
    // 退出登录时清理所有非内置插件安装记录。
    writeData(data)
    closeDeveloperWindowForSessionEnd()
    resetFeedbackUnread()
    broadcastAppDataChanged('auth', event.sender.id)
    return true
  })
  ipcMain.handle('auth:update-profile', async (event, payload: { nickname?: string; email?: string; avatar?: string }) => {
    const data = readData()
    // 当前应用数据。
    const currentUser = getCurrentUser(data)
    // 当前登录用户。
    const requestedAvatar = payload.avatar === undefined ? undefined : (normalizeAvatarSourceUrl(payload.avatar || '') || payload.avatar)
    // 界面提交的头像地址，可能是仅用于展示的本地缓存 data URL。
    const stableAvatar = requestedAvatar && /^(data|file|blob):/i.test(requestedAvatar) ? currentUser.avatar : requestedAvatar
    // 写入资料时保留服务端远程头像地址，避免把本地 Base64 缓存同步到服务端。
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
    broadcastAppDataChanged('profile', event.sender.id)
    return toUserProfile(user)
  })
  /**
   * 读取当前账号的插件开发者申请与角色。
   *
   * 顺带把服务端的最新角色同步进本地缓存：管理员通过申请后，客户端这边没有任何
   * 事件能感知到，不在这里刷一次，个人中心会一直停在「申请插件开发者」。
   */
  ipcMain.handle('developer:application', async () => {
    const data = readData()
    // 当前应用数据。
    const currentUser = data.users.find((user) => user.id === data.currentUserId)
    // 当前登录用户。
    if (!currentUser) throw new Error('请先登录账号')
    const result = await probeServer(() =>
      requestServer<{ application: DeveloperApplicationRecord | null; role: string; isDeveloper: boolean }>(
        data.settings,
        '/api/user/developer-application'
      )
    )
    // 服务端返回的申请与角色；令牌过期时是 null。
    // 过期这一路必须回「未登录」的空结果：auth:session-expired 已经发出去了，
    // 这时候再把本地缓存里的 currentUser 回给渲染层，等于把刚退掉的登录态又顶回来。
    if (!result) return { application: null, role: 'user', isDeveloper: false, currentUser: null }
    const role = normalizeUserRole(result.role)
    // 服务端下发的最新角色。
    if (currentUser.role !== role) {
      data.users = data.users.map((user) => (user.id === currentUser.id ? { ...user, role } : user))
      writeData(data)
    }
    return { ...result, currentUser: toUserProfile({ ...currentUser, role }) }
  })
  /** 提交插件开发者申请。 */
  ipcMain.handle('developer:apply', async (_event, payload: { plan: string; contactType: string; contact: string }) => {
    const data = readData()
    // 当前应用数据。
    const currentUser = data.users.find((user) => user.id === data.currentUserId)
    // 当前登录用户。
    if (!currentUser) throw new Error('请先登录账号')
    const result = await requestServer<{ application: DeveloperApplicationRecord; role: string; isDeveloper: boolean }>(
      data.settings,
      '/api/user/developer-application',
      { method: 'POST', body: JSON.stringify({ plan: payload.plan, contactType: payload.contactType, contact: payload.contact }) }
    )
    // 服务端返回的申请结果。
    appendLog(data, 'developer', currentUser.username, 'Submit developer application')
    writeData(data)
    return { ...result, currentUser: toUserProfile(currentUser) }
  })
  /**
   * 读取当前账号提交过的全部反馈。
   *
   * 顺带把未读数对齐一次：用户主动点进反馈页时看到的红点必须是这一刻的真值，
   * 不能等轮询下一轮才对上。
   */
  ipcMain.handle('feedback:list', async () => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null) throw new Error('请先登录账号')
    const result = await requestServer<{ items: FeedbackTicketRecord[]; unread: number }>(data.settings, '/api/user/feedback')
    // 服务端返回的反馈列表与未读数。
    applyFeedbackUnread(result.unread)
    return result
  })
  /** 读取一条反馈的完整对话。服务端会在这次请求里把这条的未读位一并清掉。 */
  ipcMain.handle('feedback:detail', async (_event, id: unknown) => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null) throw new Error('请先登录账号')
    const feedbackId = Number(id)
    // 要查看的反馈标识。
    if (!Number.isInteger(feedbackId) || feedbackId <= 0) throw new Error('反馈不存在')
    const result = await requestServer<FeedbackDetailPayload>(data.settings, `/api/user/feedback/${feedbackId}`)
    // 服务端返回的工单详情与未读数。
    applyFeedbackUnread(result.unread)
    return result
  })
  /**
   * 提交一条新反馈。
   *
   * 版本、平台、架构一律在这里取，不接渲染层传上来的：这三个字段存在的意义就是排查问题时
   * 能对上真实运行环境，让渲染层自己申报等于让它想写什么写什么，一旦对不上就再无参考价值。
   *
   * 联系方式同理但更严：表单里压根没有这一栏，官方回复一律发到账号邮箱，而那个邮箱由服务端
   * 从 users 表联查。这里不要「顺手」把本地缓存的邮箱带上去——能指定收件人的接口就是开放中继。
   */
  ipcMain.handle('feedback:submit', async (_event, payload: { type?: string; title?: string; content?: string; attachments?: unknown }) => {
    const data = readData()
    // 当前应用数据。
    const currentUser = data.users.find((user) => user.id === data.currentUserId)
    // 当前登录用户。
    if (!currentUser) throw new Error('请先登录账号')
    const result = await requestServer<FeedbackDetailPayload>(data.settings, '/api/user/feedback', {
      method: 'POST',
      body: JSON.stringify({
        type: payload.type,
        title: payload.title,
        content: payload.content,
        attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
        appVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch
      })
    })
    // 服务端返回的新建工单与未读数。
    appendLog(data, 'feedback', `#${result.item.id}`, 'Submit feedback')
    writeData(data)
    applyFeedbackUnread(result.unread)
    return result
  })
  /** 在一条反馈里追问。服务端会把这条工单重新置回待处理。 */
  ipcMain.handle('feedback:reply', async (_event, payload: { id?: unknown; content?: string; attachments?: unknown }) => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null) throw new Error('请先登录账号')
    const feedbackId = Number(payload.id)
    // 要追问的反馈标识。
    if (!Number.isInteger(feedbackId) || feedbackId <= 0) throw new Error('反馈不存在')
    const result = await requestServer<FeedbackDetailPayload>(data.settings, `/api/user/feedback/${feedbackId}/replies`, {
      method: 'POST',
      body: JSON.stringify({
        content: payload.content,
        attachments: Array.isArray(payload.attachments) ? payload.attachments : []
      })
    })
    // 服务端返回的最新工单与未读数。
    appendLog(data, 'feedback', `#${feedbackId}`, 'Reply feedback')
    writeData(data)
    applyFeedbackUnread(result.unread)
    return result
  })
  /** 主动查一次反馈未读数（渲染层启动时对齐红点用）。 */
  ipcMain.handle('feedback:unread', async () => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) return 0
    const result = await probeServer(() => requestServer<{ unread: number }>(data.settings, '/api/user/feedback/unread'))
    // 服务端返回的未读数；令牌过期时是 null。
    // 过期不算故障：上面那句 return 0 本来就是「没登录就没红点」的口径，令牌刚被判过期
    // 只是同一件事晚一步被发现，红点清零由 clearExpiredServerSession 一并做了。
    if (!result) return 0
    return applyFeedbackUnread(result.unread)
  })
  /**
   * 上传一张反馈截图。
   *
   * 与头像共用服务端那条图床代理：attachments 只收 http(s) 地址，base64 存不进库，
   * 而图床令牌只在服务端，客户端没有第二条路能拿到 URL。
   */
  ipcMain.handle('feedback:upload-shot', async (_event, payload: { dataBase64: string; mimeType?: string; fileName?: string }) => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null) throw new Error('请先登录账号')
    return await uploadImageToImageBed({ ...payload, scene: 'feedback' })
  })
  /**
   * 拉取打赏配置：开关加两张收款码，由后台「系统设置 - 打赏」下发。
   *
   * 刻意不带令牌也不要求登录（requestServer 在 serverToken 为空时就是匿名请求）：
   * 打赏是纯付出的动作，拦在登录后面没有道理，服务端那条 /api/app/donation 也是公开的。
   *
   * 走本地缓存：收款码地址与图片字节都落盘（见 loadDonationConfigCached），
   * 图床只在换了新码时才被请求一次，服务端在「开着」时最多每 6 小时问一次、「没开」时 60 秒后就会重新确认。
   * force 由面板上的「刷新」按钮传进来，
   * 直连服务端并重新下载。连不上服务端时退回尚未过期的缓存，实在太旧才抛错由渲染层显示「暂不可用」。
   */
  ipcMain.handle('donation:config', async (_event, force: unknown = false) => {
    return await loadDonationConfigCached(Boolean(force))
  })
  /**
   * 重新拉取当前账号资料。
   *
   * 资料可能在别处改过（后台管理、另一台设备），客户端不主动问就一直显示旧的。
   * 未登录或没有令牌时返回本地缓存，不当作错误——调用方是「打开个人中心」这种
   * 顺带动作，不该因为离线就弹错误。
   */
  ipcMain.handle('auth:refresh-profile', async () => {
    const data = readData()
    // 当前应用数据。
    const currentUser = data.users.find((user) => user.id === data.currentUserId)
    // 当前登录用户。
    if (!currentUser) return null
    if (!data.settings.serverToken) return toUserProfile(currentUser)

    const profile = await requestServer<ServerUserProfile>(data.settings, '/api/user/profile')
    // 服务端上的最新资料。
    const previousSource = normalizeAvatarSourceUrl(currentUser.avatar || '')
    // 刷新前的头像来源。
    const user = cacheServerUser(data, profile)
    // 同步后的本地缓存用户。
    const nextSource = normalizeAvatarSourceUrl(user.avatar || '')
    // 刷新后的头像来源。
    // 只有确实换了头像才等这次下载：地址没变时缓存必然已经在，再下一遍纯属浪费，
    // 还会让这个「顺手刷新」多等一个网络往返。
    if (nextSource && nextSource !== previousSource && /^https?:\/\//i.test(nextSource)) {
      await cacheRemoteAvatar(nextSource)
    }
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
  ipcMain.handle('clipboard:copy', (_event, text: string) => { clipboard.writeText(text); return true })
  /** 读取系统剪贴板中的纯文本。 */
  ipcMain.handle('clipboard:read-text', () => clipboard.readText())
  /** 读取系统剪贴板中的图片 Data URL。 */
  ipcMain.handle('clipboard:read-image', () => {
    const image = clipboard.readImage()
    // 系统剪贴板中的图片对象。
    return image.isEmpty() ? '' : image.toDataURL()
  })
  /** 清空系统剪贴板。 */
  ipcMain.handle('clipboard:clear', () => { clipboard.clear(); return true })
  /** 将受控图片 Data URL 写入系统剪贴板。 */
  ipcMain.handle('clipboard:copy-image', (_event, dataUrl: unknown) => {
    const source = String(dataUrl || '').trim()
    // 插件提交的图片 Data URL。
    if (!/^data:image\/[\w.+-]+;base64,/i.test(source)) throw new Error('仅支持图片 Data URL')
    const image = nativeImage.createFromDataURL(source)
    // Electron 解码后的图片对象。
    if (image.isEmpty()) throw new Error('图片数据无效')
    clipboard.writeImage(image)
    return true
  })
  /** 读取剪贴板里的文件绝对路径（插件侧由 clipboard:read 权限拦截）。 */
  ipcMain.handle('clipboard:read-files', () => readClipboardFilePaths())
  /** 把一组文件路径放进剪贴板，供用户粘到别的应用（插件侧由 clipboard:write-files 权限拦截）。 */
  ipcMain.handle('clipboard:copy-files', (_event, payload: unknown) => copyFilePathsToClipboard(payload))
  /*
   * 输入模拟的「写文件到剪贴板」实现注入给 inputSimulate 模块。
   *
   * 那边粘贴文件时也要写剪贴板，但三种平台的格式处理（CF_HDROP / NSFilenamesPboardType /
   * gnome-copied-files）已经在这份代码里了，再写一份只会多出一处会不一致的地方。
   */
  setClipboardFileWriter((paths) => { void copyFilePathsToClipboard(paths) })
  /** 读取一批路径的元数据（插件侧由 file:read 权限拦截）。 */
  ipcMain.handle('file:scan', (_event, payload: unknown) => scanPluginFiles(payload))
  /** 读取快捷识别候选本身的文件类型与扩展名，不展开目录。 */
  ipcMain.handle('file:inspect-candidates', (_event, payload: unknown): PluginFileEntry[] => {
    const paths = Array.isArray(payload) ? payload.map((item) => String(item || '').trim()).filter((path) => isAbsolute(path)) : []
    // 剪贴板或粘贴提供的绝对路径。
    return paths.map((path) => readPluginFileEntry(path))
  })
  /** 批量判断路径是否存在；返回 { ok, exists }，exists 与入参一一对应。 */
  ipcMain.handle('file:exists', (_event, payload: unknown) => {
    const requested = Array.isArray(payload) ? payload : []
    // 与入参等长的存在性数组。
    const exists = requested.map((item) => {
      try {
        return existsSync(String(item || ''))
      } catch {
        return false
      }
    })
    return { ok: true, exists }
  })
  /** 批量重命名（插件侧由 file:write 权限拦截，宿主这层还要求路径在会话授权范围内）。 */
  ipcMain.handle('file:rename', (_event, payload: unknown) => renamePluginFiles(payload))
  /** 在资源管理器 / 访达里定位一个路径；路径已被删掉时退回打开它所在的目录。 */
  ipcMain.handle('file:reveal', async (_event, payload: unknown) => {
    const target = String(payload || '').trim()
    if (!target || !isAbsolute(target)) return false
    try {
      if (existsSync(target)) {
        shell.showItemInFolder(target)
        return true
      }
      const parent = dirname(target)
      if (!existsSync(parent)) return false
      // 目录打不开时 shell.openPath 会回一条错误描述。
      const openError = await shell.openPath(parent)
      return !openError
    } catch {
      return false
    }
  })
  /** 登记会话授权路径，返回收下的与拒掉的。 */
  ipcMain.handle('file:grant', (_event, payload: unknown) => {
    const requested = Array.isArray(payload) ? payload : []
    const granted = grantPluginFilePaths(requested)
    // 被拒的路径：只有「不是绝对路径」这一种；授权本身不做存在性检查，目标文件可能还没生成。
    const rejected: { path: string; reason: string }[] = []
    for (const item of requested) {
      const target = String(item || '').trim()
      if (!target || !isAbsolute(target)) rejected.push({ path: target, reason: 'invalid' })
    }
    return { ok: true, granted, rejected }
  })
  /**
   * 枚举可录制的屏幕与窗口（插件侧由 screen:capture 权限拦截）。
   *
   * desktopCapturer 自 Electron 17 起只在主进程可用，而渲染层永远枚举不到采集源
   * （W3C 规范明确禁止 enumerateDevices 暴露它们），所以「窗口录制」必须走这条 IPC。
   */
  ipcMain.handle('plugin:desktop-sources', async (_event, payload: unknown) => {
    const options = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    // 插件请求的采集类型。
    const requestedTypes = Array.isArray(options.types) ? options.types.map((item) => String(item)) : []
    // 收窄后的类型：只认 screen / window，空数组时按两者都要处理。
    const types = requestedTypes.filter((item): item is 'screen' | 'window' => item === 'screen' || item === 'window')
    const size = (options.thumbnailSize && typeof options.thumbnailSize === 'object' ? options.thumbnailSize : {}) as Record<string, unknown>
    // 缩略图尺寸要设上限：它是 base64 图片，窗口多的时候给太大会一次塞几十 MB 进 IPC。
    const width = Math.max(0, Math.min(1024, Math.round(Number(size.width) || 0)))
    // 缩略图宽。
    const height = Math.max(0, Math.min(1024, Math.round(Number(size.height) || 0)))
    // 缩略图高。
    const sources = await desktopCapturer.getSources({
      types: types.length ? types : ['screen', 'window'],
      thumbnailSize: { width, height },
      fetchWindowIcons: options.fetchWindowIcons !== false
    })
    return sources.map((source) => ({
      id: String(source.id),
      name: String(source.name || ''),
      kind: String(source.id).startsWith('screen:') ? 'screen' : 'window',
      display_id: String(source.display_id || ''),
      // 尺寸给 0 时不要取缩略图：那一次编码纯属浪费。
      thumbnail: width > 0 && height > 0 && !source.thumbnail.isEmpty() ? source.thumbnail.toDataURL() : '',
      // 屏幕源的 appIcon 恒为空，fetchWindowIcons:false 时也是——必须判空，否则取图会抛。
      appIcon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : ''
    }))
  })
  /** 插件声明这次要采集哪个源；随后的 getDisplayMedia 由 request handler 据此授权。 */
  ipcMain.handle('plugin:capture-select', (event, payload: unknown) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const senderId = event.sender.id
    // 发起采集的窗口标识。
    pluginCaptureSelections.set(senderId, { sourceId: String(body.sourceId || ''), speaker: Boolean(body.speaker) })
    // 窗口关掉就把选择一并清掉，别让这个 id 留在表里等着被复用。
    if (!pluginCaptureCleanupHooked.has(senderId)) {
      pluginCaptureCleanupHooked.add(senderId)
      event.sender.once('destroyed', () => {
        pluginCaptureSelections.delete(senderId)
        pluginCaptureCleanupHooked.delete(senderId)
      })
    }
    return true
  })
  /** 查询系统级媒体权限状态（macOS 的 TCC、Windows 的隐私总开关）。 */
  ipcMain.handle('plugin:media-access-status', (_event, payload: unknown) => {
    const type = String(payload || '')
    if (type !== 'screen' && type !== 'microphone' && type !== 'camera') return 'unknown'
    try {
      return systemPreferences.getMediaAccessStatus(type)
    } catch {
      // Linux 上这个接口可能直接抛，统一按「未知」回报，别让插件拿到异常。
      return 'unknown'
    }
  })
  /**
   * 写入二进制内容到磁盘（插件侧由 file:write 权限拦截）。
   *
   * 判定逻辑在 writePluginFileContent：支持 offset 续写与 truncate 收尾，
   * 不传 offset 时保持「从 0 整份覆盖」的老语义。
   */
  ipcMain.handle('file:write-content', (_event, payload: unknown) => writePluginFileContent(payload))
  /**
   * 按偏移读取文件内容（插件侧由 file:read-content 权限拦截）。
   *
   * 这是「插件按路径拿文件字节」的唯一通路，也是 file:read（只给元信息）之外单开的一项权限：
   * 读到的内容会进到插件手里，授权口径比 scan 严——没有 grant 过的路径一律拒绝。
   */
  ipcMain.handle('file:read-content', (_event, payload: unknown) => readPluginFileContent(payload))
  /**
   * 局域网自动发现：播报 / 搜索 / 停止（插件侧由 lan:discover 权限拦截）。
   *
   * 三条通道共用一个进程级组播套接字，广告按窗口归属，窗口销毁时自动收摊。
   */
  ipcMain.handle('lan:advertise', (event, payload: unknown) => advertiseLanService(event, payload))
  ipcMain.handle('lan:discover', (_event, payload: unknown) => discoverLanService(payload))
  ipcMain.handle('lan:stop', (event, payload: unknown) => stopLanService(event, payload))
  /** 列出本机网卡地址，供插件提示「两台电脑是否在同一网段」。不需要权限。 */
  ipcMain.handle('system:local-addresses', () => listLocalAddresses())
  /*
   * IPv4 网段扫描（插件侧由 lan:scan 权限拦截）。
   *
   * 三条通道与上面那组 lan:* 共用一套归属规则：owner 是「发起调用的窗口 + 插件实例」，
   * 取消只认自己的那一条。窗口销毁时把它名下所有扫描一起收掉——插件在跑扫描的过程中
   * 被卸载，它已经没有代码在等结果了，连接不该还挂在那儿打网络。
   */
  ipcMain.handle('lan:interfaces', () => listLanInterfaces())
  ipcMain.handle('lan:scan', (event, payload: unknown) => startLanScan(readLanScanOwner(event.sender, payload), payload))
  ipcMain.handle('lan:scan-cancel', (event, payload: unknown) => {
    const owner = readLanScanOwner(event.sender, payload)
    const requestId = typeof (payload as { requestId?: unknown })?.requestId === 'string'
      ? String((payload as { requestId?: unknown }).requestId).trim()
      : ''
    if (!requestId) return false
    return cancelLanScan(owner, requestId)
  })
  /** 把文本渲染成二维码 PNG Data URL；不需要权限（纯计算，不碰用户数据）。 */
  ipcMain.handle('qrcode:render', (_event, payload: unknown) => renderQrCodeDataUrl(payload))
  /** 插件在录制期间要求「别做会话重置」，避免插件页被卸载导致录制中断。 */
  ipcMain.handle('window:hold-session-reset', (event, held: unknown) => {
    const senderId = event.sender.id
    // 发起要求的窗口标识。
    if (held) sessionResetHolds.add(senderId)
    else sessionResetHolds.delete(senderId)
    if (!sessionResetHoldCleanupHooked.has(senderId)) {
      sessionResetHoldCleanupHooked.add(senderId)
      event.sender.once('destroyed', () => {
        sessionResetHolds.delete(senderId)
        sessionResetHoldCleanupHooked.delete(senderId)
      })
    }
    return sessionResetHolds.size > 0
  })
  /** 桌面级区域选区：开一层覆盖层让用户框选，回屏幕坐标（DIP）。 */
  ipcMain.handle('overlay:select-region', () => selectScreenRegion())
  ipcMain.handle('overlay:region-done', (event, payload: unknown) => {
    const active = regionSelectSession
    // 当前这一轮选区。
    if (!active) return false
    /*
     * 是哪块屏上的覆盖层报上来的 —— 坐标要加**那一块**的原点。
     * 覆盖层一块屏一个窗，不能再假设全局只有一个原点。
     */
    const entry = active.overlays.get(event.sender.id)
    if (!entry) return false
    try {
      const rect = normalizePluginScreenRect(payload)
      // 覆盖层内的坐标 + 该覆盖层所在屏的原点 = 屏幕坐标。
      finishRegionSelect({
        x: Math.round(entry.origin.x + rect.x),
        y: Math.round(entry.origin.y + rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      })
      return true
    } catch {
      finishRegionSelect(null)
      return false
    }
  })
  ipcMain.handle('overlay:region-cancel', () => {
    finishRegionSelect(null)
    return true
  })
  /** 打开受控文件选择对话框；插件侧由 file:dialog 权限拦截。 */
  ipcMain.handle('network:fetch-start', async (event, payload: unknown): Promise<PluginFetchStartResult> => {
    const request = normalizePluginFetchRequest(payload)
    // 参数不合格在这里就回绝，不占一条流。
    if ('error' in request) return { ok: false, code: 'EINVAL', message: request.error }
    const id = randomUUID()
    // 本次请求的业务 id，渲染层靠它把分块认回自己那条请求（同一个窗口可能并发多条）。
    const controller = new AbortController()
    pluginFetchStreams.set(id, controller)
    // 发起它的窗口关掉时顺手掐掉上游请求，别让它在后台白跑。
    event.sender.once('destroyed', () => controller.abort())
    return startPluginFetch(event.sender, id, request, controller)
  })
  ipcMain.handle('network:fetch-abort', (_event, id: unknown): boolean => {
    const controller = pluginFetchStreams.get(String(id || ''))
    // 目标请求的中断控制器；已经结束时返回 false。
    if (!controller) return false
    controller.abort()
    return true
  })
  /**
   * 把一条正在跑的流挂到调用窗口上（分离独立窗口时用）。
   *
   * 只有发起窗口知道该挂哪条流（它在交接描述里带来 id），所以这里不额外校验身份：
   * 拿得到 id 就意味着它本来就在那条流的上下文里。挂上之后老窗口会收到收手通知。
   */
  ipcMain.handle('plugin-stream:attach', (event, payload: unknown) => {
    const id = String((payload && typeof payload === 'object' ? (payload as { id?: unknown }).id : '') || '').trim()
    // 要挂回的流 id。
    if (!id) return { ok: false, reason: 'invalid' }
    return attachPluginStream(id, event.sender)
  })
  ipcMain.handle('plugin:show-open-dialog', async (event, payload: unknown) => runWithNativeDialogOwner(event.sender.id, async (ownerWindow) => {
    const options = normalizePluginOpenDialogOptions(payload)
    const result = ownerWindow ? await dialog.showOpenDialog(ownerWindow, options) : await dialog.showOpenDialog(options)
    const selected = result.canceled ? [] : result.filePaths
    // 用户在对话框里挑出来的路径就是交给插件的，登记进会话授权范围，省得插件再 grant 一次。
    grantPluginFilePaths(selected)
    return selected
  }))
  /** 打开受控文件保存对话框；插件侧由 file:dialog 权限拦截。 */
  ipcMain.handle('plugin:show-save-dialog', async (event, payload: unknown) => runWithNativeDialogOwner(event.sender.id, async (ownerWindow) => {
    const options = normalizePluginSaveDialogOptions(payload)
    const result = ownerWindow ? await dialog.showSaveDialog(ownerWindow, options) : await dialog.showSaveDialog(options)
    const selected = result.canceled ? '' : (result.filePath || '')
    // 保存对话框选定的路径同样算用户交出来的。
    if (selected) grantPluginFilePaths([selected])
    return selected
  }))
  /** 播放系统提示音，不携带插件输入。 */
  ipcMain.handle('system:beep', () => { shell.beep(); return true })
  /** 使用系统默认浏览器打开受控 HTTP(S) 链接。 */
  ipcMain.handle('system:open-external', (_event, url: string) => openExternalWebUrl(url))
  /** 用系统默认方式打开文件或文件夹（插件侧由 system:shell 权限拦截）。 */
  ipcMain.handle('system:open-path', (_event, payload: unknown) => openPluginPath(payload))
  /** 把文件或文件夹移进系统回收站（插件侧由 system:shell 权限拦截）。 */
  ipcMain.handle('system:trash-item', async (_event, payload: unknown) => {
    const target = String(payload || '').trim()
    // 只受理存在的绝对路径：trashItem 对相对路径与不存在的路径会抛，不如在这里先挡掉。
    if (!target || !isAbsolute(target) || !existsSync(target)) return false
    try {
      await shell.trashItem(target)
      return true
    } catch (error) {
      console.warn('[plugin] 移入回收站失败：' + (error instanceof Error ? error.message : String(error)))
      return false
    }
  })
  /** 取文件、文件夹或扩展名对应的系统图标，返回 Base64 Data URL（插件侧由 system:shell 权限拦截）。 */
  ipcMain.handle('system:file-icon', (_event, payload: unknown) => readFileIconDataUrl(payload))
  /**
   * 设备标识：同一台机器上所有插件拿到同一个值。
   *
   * 与 uTools 的 getNativeId 对齐（它也是设备级、做过哈希）。**不是账号标识**——没登录也有值，
   * 换账号也不变。取机器名 + 平台做一次 SHA-256 再截断，不落盘、不上报、不含用户名与网卡地址
   * 这类能反查到个人的信息；哈希只是为了让插件拿到的不是明文机器名。
   */
  ipcMain.handle('system:native-id', () => getNativeDeviceId())
  /** 插件本地数据目录：宿主按插件 code 隔离，目录缺失时自动创建。 */
  ipcMain.handle('system:plugin-data-path', (event, payload: unknown) => resolvePluginStoragePath(event.sender.id, payload, 'data'))
  /** 插件临时目录：宿主按插件 code 隔离，目录缺失时自动创建。 */
  ipcMain.handle('system:plugin-temp-path', (event, payload: unknown) => resolvePluginStoragePath(event.sender.id, payload, 'temp'))
  /** 枚举本机监听端口（插件侧由 ports:read 权限拦截）。 */
  ipcMain.handle('ports:list', () => listListeningPorts())
  /**
   * 结束占用端口的进程（插件侧由 ports:kill 权限拦截）。
   *
   * **宿主这一层也再挡一次 `confirmed`**，不依赖渲染层那一遍：这是整个插件 API 面里
   * 唯一会杀掉用户机器上正在运行的进程的能力，一道门不够。渲染层那一道是为了让插件
   * 作者尽早看到错误，这一道才是真正的兜底——即使渲染层的校验被绕过（老版本客户端、
   * 或者以后有人改错了那一层），这里仍然会拒。
   */
  ipcMain.handle('ports:kill', async (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const normalized = normalizeKillRequest(input)
    // 收窄失败的请求：直接回错误，不做任何实际操作。
    if ('ok' in normalized) return normalized
    // 记一条操作日志：杀掉用户的进程是需要在事后能查到「是谁干的」的动作。
    const data = readData()
    const pluginCode = String(input.pluginCode || '').trim() || 'unknown'
    // 发起调用的插件编码（渲染层注入）。
    appendLog(data, 'ports', pluginCode, `Kill process ${normalized.pid}${normalized.port != null ? ` (port ${normalized.port})` : ''}`)
    writeData(data)
    return killPortProcess(normalized)
  })
  /*
   * 输入模拟（插件侧由 input:simulate / input:paste 权限拦截）。
   *
   * 这一组是整个插件 API 面里**唯一能操作操作系统输入设备**的能力，所以每个 handler 都只做
   * 「收窄入参 → 交给模块」。收窄与安全护栏（复核焦点、绝不盲打）都在 inputSimulate 里，
   * 并且都写明了理由——那些注释比这里的转发更有价值。
   *
   * 所有 handler 都回 `{ ok, code?, message? }` 而不是抛：插件作者拿到的是可用的信息，
   * 不必去 catch 一个没有文档的异常。
   */
  /** 模拟按下并松开一个键（可带修饰键）。 */
  ipcMain.handle('input:simulate-key', (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    return tapKey({ key: input.key, modifiers: input.modifiers })
  })
  /** 把鼠标移到屏幕坐标。 */
  ipcMain.handle('input:simulate-mouse-move', (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    return moveMouse(input.x, input.y)
  })
  /** 在指定坐标（或当前位置）点击鼠标。 */
  ipcMain.handle('input:simulate-mouse-click', (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const action = String(input.action || 'click')
    // 只认这三种动作：多一个拼写错误就变成「点了但不知道点了什么」。
    const normalized: MouseAction = action === 'double-click' || action === 'right-click' ? action : 'click'
    return clickMouse({ action: normalized, x: input.x, y: input.y })
  })
  /**
   * 把文本粘进用户刚才在用的外部程序。
   *
   * `hideMainWindowForPaste` 走的是与快捷键收起同一条路（`hideMainWindow`），
   * 因为只有它会给渲染层发 `window:hidden`、启动会话重置计时；裸 `mainWindow.hide()` 会
   * 让插件页在后台一直活着，用户下次唤出时看到的是上次的状态。
   */
  ipcMain.handle('input:paste-text', async (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    return pasteText(String(input.text ?? ''), hideMainWindowForPaste)
  })
  /** 把文件粘进外部程序。 */
  ipcMain.handle('input:paste-files', async (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    return pasteFiles(input.paths, hideMainWindowForPaste)
  })
  /** 把图片粘进外部程序（路径 / data URL / 字节数组三选一）。 */
  ipcMain.handle('input:paste-image', async (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    return pasteImage(input.source, hideMainWindowForPaste)
  })
  /** 逐字模拟键盘输入（仅 ASCII）。 */
  ipcMain.handle('input:type-text', async (_event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    return typeText(String(input.text ?? ''), hideMainWindowForPaste)
  })
  /** 把文件拖出插件窗口（须由渲染层的 dragstart 驱动）。 */
  ipcMain.handle('input:start-drag', (event, payload: unknown) => {
    const input = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    return startFileDrag(input.paths, event.sender)
  })
  /** 当前环境是否支持输入模拟：插件可以据此在界面上先给出提示，而不是等调用失败。 */
  ipcMain.handle('input:available', () => isInputSimulationAvailable())
  /*
   * 文档型数据库与附件（插件侧由 db:documents / db:attachments 权限拦截）。
   *
   * 每个 handler 只做三件事：解析发起调用的插件 → 算出它的存储根目录 → 交给 pluginDb。
   * 冲突检测、原子写、配额、越界收窄全在 pluginDb 里（那边有单独的注释解释为什么那么做）。
   *
   * **所有 db 通道都串行化到「每个插件一条队列」**：插件的 bulkDocs 可能与另一条写入并发，
   * 而 `put` 的流程是「读现有 rev → 比较 → 写」。两个并发写都读到同一个旧 rev 时，后写的
   * 会以为是合法更新——`_rev` 保护就失效了。串行化之后，同一个插件的写永远是先来后到。
   */
  ipcMain.handle('db:get-document', (_event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(_event.sender.id, input)
    if (!root) return null
    // 收窄成字符串：readDocument 内部还会再校验一次 id 合法性，这里只是别把 any 递进去。
    return readPluginDocument(root, typeof input.id === 'string' ? input.id : '')
  })
  ipcMain.handle('db:put-document', (event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(event.sender.id, input)
    if (!root) return { ok: false, id: '', code: 'invalid', message: '认不出是哪个插件发起的调用' }
    return runSerializedForPlugin(root, () => putPluginDocument(root, input.doc))
  })
  ipcMain.handle('db:remove-document', (event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(event.sender.id, input)
    if (!root) return { ok: false, id: '', code: 'invalid', message: '认不出是哪个插件发起的调用' }
    return runSerializedForPlugin(root, () => removePluginDocument(root, input.target))
  })
  ipcMain.handle('db:bulk-documents', (event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(event.sender.id, input)
    if (!root) return [{ ok: false, id: '', code: 'invalid', message: '认不出是哪个插件发起的调用' }]
    return runSerializedForPlugin(root, () => bulkWritePluginDocuments(root, input.docs))
  })
  ipcMain.handle('db:all-documents', (_event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(_event.sender.id, input)
    if (!root) return []
    return listPluginDocuments(root, input.filter)
  })
  ipcMain.handle('db:post-attachment', (event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(event.sender.id, input)
    if (!root) return { ok: false, id: '', code: 'invalid', message: '认不出是哪个插件发起的调用' }
    return runSerializedForPlugin(root, () => postPluginAttachment(root, input.id, input.data, input.type))
  })
  ipcMain.handle('db:get-attachment', (_event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(_event.sender.id, input)
    if (!root) return null
    // 二进制经 IPC 回来是 Uint8Array；这里转成普通数组，避免渲染层拿到 Buffer 的内部形状。
    const bytes = readPluginAttachment(root, input.id)
    return bytes ? Array.from(bytes) : null
  })
  ipcMain.handle('db:get-attachment-type', (_event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(_event.sender.id, input)
    if (!root) return null
    return readPluginAttachmentType(root, input.id)
  })
  ipcMain.handle('db:remove-attachment', (event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(event.sender.id, input)
    if (!root) return false
    return runSerializedForPlugin(root, () => removePluginAttachment(root, input.id))
  })
  /** 当前插件的存储占用与配额：插件可以据此提示用户清理，而不是写到一半才发现满了。 */
  ipcMain.handle('db:storage-usage', (_event, payload: unknown) => {
    const input = asRecord(payload)
    const root = resolvePluginDbRoot(_event.sender.id, input)
    if (!root) return { usedBytes: 0, limitBytes: MAX_PLUGIN_STORAGE_BYTES }
    return { usedBytes: measurePluginStorage(root), limitBytes: MAX_PLUGIN_STORAGE_BYTES }
  })
  /**
   * 插件页挂载时报到：本插件可以接收定时任务触发了。
   *
   * 这是「插件未运行也能被定时任务拉起」的最后一环——主进程触发时若没人在听，
   * 会先把插件拉起来；插件页挂载后走到这里，主进程才知道可以把那次触发补发出去。
   */
  ipcMain.handle('schedule:ready', (event, payload: unknown) => markPluginScheduleReady(event.sender.id, payload))
  /** 申请一个定时任务（插件侧由 schedule:request 权限拦截）。 */
  ipcMain.handle('schedule:request', (_event, payload: unknown) => requestPluginSchedule(payload))
  /** 列出本插件申请过的定时任务。 */
  ipcMain.handle('schedule:list', (_event, payload: unknown) => listPluginSchedules(payload))
  /** 移除一个定时任务。 */
  ipcMain.handle('schedule:remove', (_event, payload: unknown) => removePluginSchedule(payload))
  /** 插件回报一次触发的执行结果，用来维护成功 / 失败计数。 */
  ipcMain.handle('schedule:report', (_event, payload: unknown) => reportPluginScheduleRun(payload))
  ipcMain.handle('plugin:toggle', (_event, code: string) => {
    const data = readData()
    // 当前应用数据。
    const target = data.plugins.find((item) => item.code === code)
    // 准备切换状态的插件。
    if (!target || target.pluginType === 'builtin' || isOfficialPluginCode(code)) return data.plugins
    const enabled = !target.enabled
    // 插件切换后的启用状态。
    data.plugins = data.plugins.map((item) => item.code === code ? { ...item, enabled } : item)
    appendLog(data, 'plugin', code, 'Toggle plugin')
    writeData(data)
    if (!enabled) closePluginWindowsByCode(code)
    return data.plugins
  })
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
    // 调试插件的登记是它进入列表的唯一来源，只删列表项会在下次 readData 时被原样加回来。
    data.devPlugins = (data.devPlugins || []).filter((item) => item.code !== code)
    removeDevPluginRoot(code)
    purgePluginRelatedRecords(data, code, pluginName)
    appendLog(data, 'plugin', code, 'Delete local plugin')
    writeData(data)
    closePluginWindowsByCode(code)
    removeInstalledPluginAssets(code)
    return data.plugins
  })
  ipcMain.handle('plugin:save-config', (_event, payload: { code: string; config: Record<string, string | number | boolean> }) => { const data = readData(); data.plugins = data.plugins.map((item) => item.code === payload.code ? { ...item, config: payload.config } : item); appendLog(data, 'plugin', payload.code, 'Save plugin config'); writeData(data); return data.plugins })
  /** 新增 / 覆盖一条动态搜索入口（插件侧由 feature:dynamic 权限拦截）。 */
  ipcMain.handle('plugin-feature:set', (_event, payload: unknown) => setPluginDynamicFeature(payload))
  /** 列出插件的动态搜索入口。 */
  ipcMain.handle('plugin-feature:list', (_event, payload: unknown) => listPluginDynamicFeatures(payload))
  /** 移除一条动态搜索入口。 */
  ipcMain.handle('plugin-feature:remove', (_event, payload: unknown) => removePluginDynamicFeature(payload))
  /**
   * 就地刷新某个插件记录的图标。
   *
   * 为什么需要单独一条：插件图标存的是「安装那一刻的版本静态路径」，服务端清理旧版本后
   * 那个地址就 404 了。渲染层发现图标加载失败时会去商店取回当前版本的真 logo，
   * 但那只活在内存里——不落盘的话每次启动都要重来一遍，用户会看见占位图闪一下再变回来。
   *
   * 不走 plugin:install-remote：那条要求已登录，而图标是纯本地展示数据；
   * 而且为了一张图把整条插件记录重写一遍，风险没必要。
   */
  ipcMain.handle('plugin:update-icon', async (_event, payload: { code: string; icon: string }) => {
    const code = String(payload?.code || '').trim()
    // 需要刷新图标的插件编码。
    const icon = String(payload?.icon || '').trim()
    // 新图标的来源地址。
    let data = readData()
    // 当前应用数据。
    // 只接受真能当图片用的地址。拒绝空值与字符图标：图标本身是好的就不该被改，
    // 更不能因为一次网络抖动把用户好好的 logo 抹成空。
    if (!code || !/^(https?:\/\/|data:image\/|file:\/\/|toolzen-plugin:\/\/)/i.test(icon)) return data.plugins
    const target = data.plugins.find((item) => item.code === code)
    // 当前安装的目标插件。
    if (!target || target.icon === icon) return data.plugins
    const localIcon = await cacheInstalledPluginIcon(code, icon)
    // 刷新后的图标先落盘，避免把外链重新写入安装记录。
    const userId = data.currentUserId
    // 该记录所属的账号。
    data = readData()
    if (data.currentUserId !== userId) return data.plugins
    data.plugins = data.plugins.map((item) => item.code === code ? { ...item, icon: localIcon } : item)
    appendLog(data, 'plugin', code, 'Refresh plugin icon')
    writeData(data)
    return data.plugins
  })
  ipcMain.handle('encoding:hash', (_event, payload: { algorithm: string; text: string }) => {
    const algorithm = payload.algorithm.toLowerCase()
    // 当前哈希算法。
    const supportedAlgorithms = new Set(['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512'])
    // 支持的哈希算法集合。
    if (!supportedAlgorithms.has(algorithm)) throw new Error('不支持的哈希算法')
    return createHash(algorithm).update(payload.text, 'utf8').digest('hex')
  })
  ipcMain.handle('plugin-window:open', (event, payload: PluginWindowOpenPayload) => openPluginWindow(event.sender.id, payload))
  ipcMain.handle('plugin-window:enter', (_event, payload: { pluginCode?: unknown; initialText?: unknown } | null | undefined) =>
    focusPluginWindow(String(payload?.pluginCode || ''), String(payload?.initialText || ''))
  )
  // 已在独立窗口里开着的插件，主窗体这边点「进入」时改走这条：把它调到前面，不在主窗体里再开一份。
  ipcMain.handle('plugin-window:context', (event) => pluginWindowContexts.get(event.sender.id) || null)
  ipcMain.handle('plugin-window:state', (event) => getPluginWindowState(event.sender.id))
  ipcMain.handle('plugin-window:minimize', (event) => minimizePluginWindow(event.sender.id))
  ipcMain.handle('plugin-window:toggle-maximize', (event) => togglePluginWindowMaximize(event.sender.id))
  ipcMain.handle('plugin-window:close', (event) => closePluginWindow(event.sender.id))
  /**
   * 独立窗口把自己的 logo 交给主进程当窗口（任务栏）图标。
   *
   * 只能由该窗口自己上报：内置插件的 logo 是渲染层的打包产物（PNG，或按 tone 烘焙的 SVG），
   * 主进程手里一份都没有，只有窗口里的渲染层能算出与界面完全一致的那张图。
   * 上报一到就放行显示闸门，不等图片真的落下来——远程图标要联网，不能让它拖着窗口不出现。
   */
  ipcMain.handle('plugin-window:set-icon', (event, source: unknown) => {
    const applied = applyPluginWindowIcon(event.sender.id, source)
    // 图标已定稿（成功、失败都算），窗口可以显示了。
    pluginWindowIconSettledCallbacks.get(event.sender.id)?.()
    return applied
  })
  /**
   * 打开插件的置顶悬浮窗（插件侧由 screen:capture 权限拦截）。
   *
   * 「浮在顶层」渲染层做不到：alwaysOnTop / transparent / frame / skipTaskbar /
   * setContentProtection 全是 BrowserWindow 的能力，window.open 的 feature 白名单里没有。
   * 所以分工是「窗口能力归宿主，样式归插件」——宿主开窗并加载插件自己的产物。
   */
  ipcMain.handle('plugin-float:open', (event, payload: unknown) => openPluginFloatWindow(event.sender.id, payload))
  /** 关闭当前插件的悬浮窗。 */
  ipcMain.handle('plugin-float:close', (event, payload: unknown) => {
    /*
     * 身份来源有两路，缺一不可：
     *  ① 悬浮窗自己调 close：按 sender 反查得到（它就在 pluginFloatWindows 里）；
     *  ② **主窗口替它关**（停止录制那条路）：主窗口既不在 pluginFloatWindows、
     *     也不在 pluginWindowContexts 里，两处都查不到 —— 只能靠 payload.pluginCode。
     *
     * 少了 ② 的后果特别严重：close 静默回 false，控制器关不掉，
     * 而它不在任务栏也没有别的入口，用户屏幕上会**永久留一条浮着的控制条**。
     */
    const fromPayload = String((payload && typeof payload === 'object' ? (payload as Record<string, unknown>).pluginCode : '') || '')
    const code = resolvePluginFloatWindowCode(event.sender.id)
      || pluginWindowContexts.get(event.sender.id)?.pluginCode
      || fromPayload
    // 悬浮窗自己关、或主窗口替它关，都走这里。
    return closePluginFloatWindow(code)
  })
  /** 按内容重新量一次尺寸（控制条文案变化时用）。 */
  ipcMain.handle('plugin-float:resize', (event, payload: unknown) => {
    const win = findPluginFloatWindow(event.sender.id)
    // 只允许悬浮窗改自己的尺寸。
    if (!win) return false
    const size = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    // 插件请求的尺寸。
    const width = normalizePluginWindowDimension(size.width, pluginFloatWindowMinimumWidth, pluginFloatWindowMaximumWidth, win.getBounds().width)
    // 规范化后的宽度。
    const height = normalizePluginWindowDimension(size.height, pluginFloatWindowMinimumHeight, pluginFloatWindowMaximumHeight, win.getBounds().height)
    // 规范化后的高度。
    const bounds = win.getBounds()
    // 当前窗口位置；只改尺寸，不动位置（控制条的左上角不该跳）。
    // 尺寸用规范化后的目标值而不是回读值：回读值含 1px 非客户区，写回去会累加。
    win.setBounds({ x: bounds.x, y: bounds.y, width, height }, false)
    return true
  })
  /**
   * 拖动悬浮窗：begin → update…（每次 pointermove）→ end。
   *
   * 位移必须由主进程按**屏幕坐标**算：多屏 + 混合 DPI 下渲染层拿不到准确的全局坐标，
   * 自己算会在跨屏时漂。这一段与内置悬浮图片窗的做法完全一致。
   */
  ipcMain.on('plugin-float:drag-begin', (event) => {
    const win = findPluginFloatWindow(event.sender.id)
    // 发起拖动的悬浮窗。
    if (!win) return
    const bounds = win.getBounds()
    // 按下时的窗口矩形。
    pluginFloatDragSession = {
      contentsId: event.sender.id,
      startBounds: { x: bounds.x, y: bounds.y },
      // 尺寸在这里记一次就够：拖动全程都不该变，而且**不能**每帧读 getBounds 再写回去
      // —— Windows 上无边框透明窗有 1px 非客户区，读回来写回去会逐帧累加，
      // 实测拖 6 帧就从 394x62 涨到 399x68，拖一秒控制条会胖一圈。
      startSize: { width: bounds.width, height: bounds.height },
      startCursor: screen.getCursorScreenPoint()
    }
  })
  ipcMain.on('plugin-float:drag-update', (event) => {
    const session = pluginFloatDragSession
    // 当前拖动会话。
    if (!session || session.contentsId !== event.sender.id) return
    const win = findPluginFloatWindow(event.sender.id)
    // 正在被拖的悬浮窗。
    if (!win) return
    const cursor = screen.getCursorScreenPoint()
    // 当前光标位置。
    // 只挪位置、不碰尺寸，并且位移用「按下时记住的尺寸」那一份：
    // setBounds 会把 width/height 一起写下去，在无边框透明窗上会逐帧累加。
    win.setBounds({
      x: session.startBounds.x + (cursor.x - session.startCursor.x),
      y: session.startBounds.y + (cursor.y - session.startCursor.y),
      width: session.startSize.width,
      height: session.startSize.height
    }, false)
  })
  ipcMain.on('plugin-float:drag-end', (event) => {
    if (pluginFloatDragSession?.contentsId !== event.sender.id) return
    pluginFloatDragSession = null
  })
  /**
   * 在两个插件窗口之间转发一条消息。
   *
   * **方向按发送者身份判定，不能按方法名判定**：两个窗口调的是同一个方法，
   * 一个是「发出去」一个是「收进来」。写死方向的话，主窗口发的状态会回到自己手里，
   * 悬浮窗永远停在 00:00（插件侧自检踩过这个坑）。
   */
  ipcMain.handle('plugin-float:post', (event, payload: unknown) => {
    const senderId = event.sender.id
    // 发送者标识。
    const floatCode = resolvePluginFloatWindowCode(senderId)
    // 发送者如果是悬浮窗，这里是它的插件编码。
    /*
     * 主窗口发状态时同样两处都查不到（它不在那两张表里），所以还要认 payload 里的编码。
     * 少了这条，计时推不过去，悬浮窗会永远停在 00:00。
     */
    const payloadCode = String((payload && typeof payload === 'object' ? (payload as Record<string, unknown>).pluginCode : '') || '')
    const senderCode = floatCode || pluginWindowContexts.get(senderId)?.pluginCode || payloadCode
    // 发送者的插件编码（悬浮窗或独立窗口）。
    if (!senderCode) return false
    if (floatCode) {
      // 悬浮窗 → 插件所在的主窗口。
      sendToPluginHostWindow(senderCode, payload)
      return true
    }
    // 主窗口 / 独立窗口 → 悬浮窗。
    const target = findPluginFloatWindowByCode(senderCode)
    if (target && !target.isDestroyed()) target.webContents.send('plugin-float:message', payload)
    return true
  })
  ipcMain.handle('developer-window:open', (event) => openDeveloperWindow(event.sender.id))
  ipcMain.handle('developer-window:state', (event) => getDeveloperWindowState(event.sender.id))
  ipcMain.handle('developer-window:minimize', (event) => minimizeDeveloperWindow(event.sender.id))
  ipcMain.handle('developer-window:toggle-maximize', (event) => toggleDeveloperWindowMaximize(event.sender.id))
  ipcMain.handle('developer-window:close', (event) => closeDeveloperWindow(event.sender.id))
  ipcMain.handle('account-window:open', (event, view: unknown) => openAccountWindow(event.sender.id, view))
  ipcMain.handle('account-window:state', () => getAccountWindowState())
  ipcMain.handle('account-window:minimize', (event) => minimizeAccountWindow(event.sender.id))
  ipcMain.handle('account-window:toggle-maximize', (event) => toggleAccountWindowMaximize(event.sender.id))
  ipcMain.handle('account-window:close', (event) => closeAccountWindow(event.sender.id))
  ipcMain.handle('account-window:reattach', (event, view: unknown) => reattachAccountWindow(event.sender.id, view))
  /**
   * 导入本地插件目录用于调试。
   *
   * 选目录而不是选 manifest.json：插件是整个目录（入口 + 资源），只拿到清单路径
   * 后面照样要回推目录，多一步还多一种「选错文件」的失败方式。
   */
  ipcMain.handle('plugin:import', async () => {
    assertAuthenticatedSession(readData())
    // 导入插件前确认当前登录态有效。
    const directory = await pickPluginDirectory()
    // 选中的插件根目录，空串表示取消。
    if (!directory) return readData().plugins
    const result = await registerDevPlugin(directory)
    // 登记结果。
    refreshPluginWindowsByCode(result.record.code, result.plugins)
    broadcastDevPluginsChanged()
    return result.plugins
  })
  ipcMain.handle('dev-plugin:list', async () => {
    assertAuthenticatedSession(readData())
    // 读取调试插件前确认当前登录态有效。
    // 列表本身就是开发者专区的首屏，顺手把服务拉起来，省掉一次「加载后才可用」的空窗。
    await ensureDevPluginServer()
    const data = readData()
    // 当前应用数据。
    applyDevPlugins(data)
    return { devPlugins: listDevPluginStatus(data), plugins: data.plugins, port: getDevPluginServerPort() }
  })
  ipcMain.handle('dev-plugin:add', async (event) => {
    assertAuthenticatedSession(readData())
    // 登记调试插件前确认当前登录态有效。
    const directory = await pickPluginDirectory(isDeveloperWindowSender(event.sender.id) ? developerWindow : null)
    // 选中的插件根目录，空串表示取消。
    if (!directory) {
      const data = readData()
      // 当前应用数据。
      return { canceled: true, devPlugins: listDevPluginStatus(data), plugins: data.plugins }
    }
    const result = await registerDevPlugin(directory)
    // 登记结果。
    refreshPluginWindowsByCode(result.record.code, result.plugins)
    broadcastDevPluginsChanged(event.sender.id)
    return { canceled: false, ...result }
  })
  /**
   * 把拖入开发者专区窗口的目录登记为调试插件。
   *
   * 只认开发者专区窗口的发送者：这个通道直接吃渲染层给的绝对路径，其他窗口（尤其是
   * 插件自己的独立窗口）没有理由能调它。逐个登记、逐个收集失败原因，一个目录不合格
   * 不该把同批拖入的其他目录一起废掉。
   */
  ipcMain.handle('dev-plugin:add-paths', async (event, paths: unknown) => {
    assertAuthenticatedSession(readData())
    // 批量登记调试插件前确认当前登录态有效。
    if (!isDeveloperWindowSender(event.sender.id)) throw new Error('只有开发者专区窗口可以拖拽登记调试插件')
    const targets = (Array.isArray(paths) ? paths : [])
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .slice(0, devPluginDropLimit)
    // 本次拖入的路径列表。
    if (!targets.length) throw new Error('没有识别到可用的本地路径，请从资源管理器拖入插件目录')
    const records: DevPluginRecord[] = []
    // 登记成功的调试插件。
    const failures: { path: string; message: string }[] = []
    // 登记失败的路径与原因。
    for (const target of targets) {
      try {
        const result = await registerDevPlugin(resolveDevPluginDirectory(target))
        // 单个目录的登记结果。
        records.push(result.record)
        refreshPluginWindowsByCode(result.record.code, result.plugins)
      } catch (error) {
        failures.push({ path: target, message: error instanceof Error ? error.message : '登记失败' })
      }
    }
    const data = readData()
    // 登记后的应用数据。
    if (records.length) broadcastDevPluginsChanged(event.sender.id)
    return { devPlugins: listDevPluginStatus(data), plugins: data.plugins, records, failures }
  })
  ipcMain.handle('dev-plugin:remove', (event, code: string) => {
    assertAuthenticatedSession(readData())
    // 移除调试插件前确认当前登录态有效。
    const data = readData()
    // 当前应用数据。
    const target = String(code || '').trim()
    // 目标插件编码。
    data.devPlugins = (data.devPlugins || []).filter((item) => item.code !== target)
    data.plugins = data.plugins.filter((item) => item.code !== target)
    removeDevPluginRoot(target)
    stopDevPluginWatcher(target)
    appendLog(data, 'plugin', target, 'Remove debug plugin')
    writeData(data)
    // 插件已经不在列表里了，它开着的调试窗口只会对着一个不再托管的地址报错。
    closePluginWindowsByCode(target)
    broadcastDevPluginsChanged(event.sender.id)
    return { devPlugins: listDevPluginStatus(data), plugins: data.plugins }
  })
  /**
   * 重新读取磁盘上的插件清单。
   *
   * 改了 manifest.json（换入口、改版本）后要靠它把登记刷新；只改插件源码则不必——
   * 静态服务响应带 no-store，渲染层清掉模块缓存重新 import 就能拿到新代码。
   */
  ipcMain.handle('dev-plugin:reload', async (event, code: string) => {
    assertAuthenticatedSession(readData())
    // 重载调试插件前确认当前登录态有效。
    const target = String(code || '').trim()
    // 目标插件编码。
    const data = readData()
    // 当前应用数据。
    const existing = (data.devPlugins || []).find((item) => item.code === target)
    // 已登记的调试插件。
    if (!existing) throw new Error('该调试插件已不在列表中')
    const result = await registerDevPlugin(existing.directory)
    // 重新登记的结果。
    refreshPluginWindowsByCode(result.record.code, result.plugins)
    broadcastDevPluginsChanged(event.sender.id)
    return result
  })
  ipcMain.handle('dev-plugin:open-directory', (_event, code: string) => {
    assertAuthenticatedSession(readData())
    // 打开调试插件目录前确认当前登录态有效。
    const target = String(code || '').trim()
    // 目标插件编码。
    const existing = (readData().devPlugins || []).find((item) => item.code === target)
    // 已登记的调试插件。
    if (!existing) throw new Error('该调试插件已不在列表中')
    shell.openPath(existing.directory)
    return true
  })
  /** 唤出主窗体并在其中打开这个调试插件；仅开发者专区窗口可用。 */
  ipcMain.handle('dev-plugin:open-in-main', (event, code: unknown) => openDevPluginInMainWindow(event.sender.id, code))
  /**
   * 从商店下载完整插件与图标，全部落盘后再切换安装记录。
   */
  ipcMain.handle('plugin:install-remote', (_event, payload: { code: string; name: string; description?: string; entryUrl: string; official?: boolean; version?: string; author?: string; icon?: string; keywords?: string[]; permissions?: string[]; minApiLevel?: number; requires?: string[]; optional?: string[]; config?: Record<string, string | number | boolean>; tone?: string; clipboardRules?: PluginClipboardRule[]; features?: PluginFeatureItem[] }) => runSerializedPluginInstall(String(payload?.code || '').trim(), async () => {
    try {
      let data = readData()
      // 当前应用数据。
      assertAuthenticatedSession(data)
      // 安装远程插件前确认当前登录态有效。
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
      const previous = data.plugins.find((item) => item.code === code)
      // 下载前的同编码安装，用于保留原版本和图标。
      const userId = data.currentUserId
      // 发起安装的账号，下载结束时重新核对。
      const assets = await downloadInstalledPluginAssets({ code, entryUrl, version: String(plain.version || previous?.version || '1.0.0'),
        icon: plain.icon != null ? String(plain.icon) : previous?.icon, fallbackIcon: previous?.icon })
      // 完整下载成功的本地插件与图标；失败时原安装记录保持有效。
      data = readData()
      assertAuthenticatedSession(data)
      if (data.currentUserId !== userId || (previous && !data.plugins.some((item) => item.code === code))) throw new Error('安装期间账号或插件状态已改变，请重试')
      const existing = data.plugins.find((item) => item.code === code)
      // 已存在的同编码插件。
      // 剪贴板自动识别规则；归一化口径与开发者专区那条路径共用（normalizePluginClipboardRules）。
      const clipboardRules = Array.isArray(plain.clipboardRules) ? normalizePluginClipboardRules(plain.clipboardRules) : (existing?.clipboardRules || [])
      // 功能点与触发指令（features[].cmds）。
      const features = Array.isArray(plain.features) ? normalizePluginFeatures(plain.features) : (existing?.features || [])
      const nextPlugin: PluginRecord = {
        id: existing?.id || nextId(data.plugins),
        name: String(plain.name || existing?.name || code).trim() || code,
        code,
        description: String(plain.description || existing?.description || 'Remote Vue plugin'),
        keywords: Array.isArray(plain.keywords) && plain.keywords.length ? plain.keywords.map(String) : (existing?.keywords || [code]),
        enabled: true,
        pluginType: 'remote',
        entry: assets.entry,
        remoteEntry: entryUrl,
        official: plain.official === undefined ? Boolean(existing?.official) : Boolean(plain.official),
        icon: assets.icon,
        tone: plain.tone != null ? String(plain.tone) : existing?.tone,
        version: String(plain.version || existing?.version || '1.0.0'),
        author: String(plain.author || existing?.author || 'ToolZen Official'),
        permissions: Array.isArray(plain.permissions) ? plain.permissions.map(String) : (existing?.permissions || []),
        // 兼容性声明跟着元数据走：老客户端装了个要求新能力的插件时，靠它把提示说清楚，
        // 而不是等插件加载到一半炸出 TypeError。
        minApiLevel: Number.isFinite(Number(plain.minApiLevel)) && Number(plain.minApiLevel) > 0
          ? Math.floor(Number(plain.minApiLevel))
          : existing?.minApiLevel,
        requires: Array.isArray(plain.requires) ? plain.requires.map(String) : existing?.requires,
        optional: Array.isArray(plain.optional) ? plain.optional.map(String) : existing?.optional,
        config: { ...(plain.config && typeof plain.config === 'object' ? plain.config : {}), ...(existing?.config || {}) },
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
      throw new Error(error instanceof Error ? error.message : '安装商店插件失败')
    }
  }))
  /** 将历史远程安装迁移为本地安装，已保存的插件直接返回。 */
  ipcMain.handle('plugin:ensure-local', (_event, code: string) => ensureLocalInstalledPlugin(String(code || '').trim()))
  /**
   * 拉取官方商店目录（服务端种子 / 后续开发者后台）。
   */
  ipcMain.handle('store:list-plugins', async (_event, query?: { keyword?: string; category?: string; sort?: string }) => {
    const data = readData()
    // 当前应用数据，用于记录商店请求失败。
    try {
      const baseUrl = String(data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/$/, '')
      // 后端地址。
      const params = new URLSearchParams()
      // 查询参数。
      if (query?.keyword) params.set('keyword', String(query.keyword))
      if (query?.category) params.set('category', String(query.category))
      if (query?.sort) params.set('sort', String(query.sort))
      const url = `${baseUrl}/api/store/plugins${params.toString() ? `?${params}` : ''}`
      // 商店列表 URL。
      // 带上客户端身份头：服务端据此标注哪些插件需要更高版本的客户端（公开接口，无需登录）。
      const headers = new Headers()
      // 请求头。
      applyClientCapabilityHeaders(headers)
      const response = await fetch(url, { headers })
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
        const networkError = new Error('无法连接商店，请检查网络后重试')
        // 商店网络错误。
        appendServerRequestError(data.settings, '/api/store/plugins', networkError)
        throw networkError
      }
      const storeError = new Error(message)
      // 商店接口或响应格式错误。
      appendServerRequestError(data.settings, '/api/store/plugins', storeError)
      throw storeError
    }
  })
  /**
   * 拉取待审核插件（仅管理员 / 创始人；客户端商店的「审核专区」用）。
   *
   * 与 store:list-plugins 的区别：那条走公开目录，只返回已发布版本；这条返回待审版本本身，
   * 管理员装上就能先跑一遍看内容。权限由服务端判（要 plugins.view），非管理员拿到 403。
   */
  ipcMain.handle('store:list-review-plugins', async () => {
    const data = readData()
    // 当前应用数据。
    if (data.currentUserId == null || !data.settings.serverToken) throw new Error('请先登录账号')
    // 走 requestServer：令牌、过期处理与错误上报都统一在这里。
    return await requestServer<StoreCatalogItem[]>(data.settings, '/api/admin/store/review-plugins')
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
    const baseUrl = String(data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/$/, '')
    // 后端地址。
    // 与列表接口同一口径：带上客户端身份头，详情页才能和卡片显示一致的兼容结论。
    const detailHeaders = new Headers()
    // 详情请求头。
    applyClientCapabilityHeaders(detailHeaders)
    const response = await fetch(`${baseUrl}/api/store/plugins/${encodeURIComponent(pluginCode)}`, { headers: detailHeaders, signal: AbortSignal.timeout(5000) })
    // HTTP 响应。
    if (response.status === 404) throw new Error('商店中未找到该插件')
    if (!response.ok) throw new Error(`商店详情请求失败（${response.status}）`)
    const body = await response.json() as { code?: number; message?: string; data?: unknown }
    // 统一响应体。
    if (body.code !== 200) throw new Error(body.message || '商店详情返回错误')
    return body.data
  })
  /**
   * 拉取商店分类（公开接口）。
   *
   * 分类在后台「系统设置 - 插件商店」里配，客户端那排筛选 pill 按它渲染，改完不用发版。
   * 拿不到就回空数组，由渲染层回落到内置四类：分类只影响筛选，不该因为它失败把商店页判成打不开，
   * 也不进客户端日志——后端没升级时每开一次商店就记一条，纯噪音。
   */
  ipcMain.handle('store:categories', async () => {
    const data = readData()
    // 当前应用数据。
    const baseUrl = String(data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/$/, '')
    // 后端地址。
    try {
      const response = await fetch(`${baseUrl}/api/store/categories`)
      // HTTP 响应。
      if (!response.ok) return []
      const body = await response.json() as { code?: number; data?: { categories?: unknown } }
      // 统一响应体。
      if (body.code !== 200) return []
      const categories = body.data?.categories
      // 服务端返回的分类清单。
      return Array.isArray(categories)
        ? categories.map((item) => String(item).trim()).filter(Boolean)
        : []
    } catch {
      return []
    }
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
      const baseUrl = String(data.settings.apiBaseUrl || defaultSettings.apiBaseUrl).replace(/\/$/, '')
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
    mainWindowTargetOpacity = normalized / 100
    if (isMainWindowPresented()) mainWindow.setOpacity(mainWindowTargetOpacity)
    return true
  })
  ipcMain.handle('settings:save', async (event, settings: Settings) => {
    const data = readData()
    // 当前应用数据。
    const previousSettings = data.settings
    // 保存前的设置，用于失败时恢复。
    data.settings = normalizeSettings(settings)
    appendLog(data, 'settings', 'preferences', 'Save settings')
    writeData(data)
    mainWindowTargetOpacity = data.settings.opacity / 100
    if (isMainWindowPresented()) mainWindow?.setOpacity(mainWindowTargetOpacity)
    syncMainWindowBackgroundColor()
    shortcutSuspendedForRecording = false
    registerShortcut()
    /*
     * 这里必须等 portal 那条路的结果，不能只看 `shortcutRegistered`。
     *
     * x11 后端下 `globalShortcut.isRegistered` 恒为 true（这正是当初要绕开它的原因），
     * 所以 portal 没绑上时 `shortcutRegistered` 仍是 true——照旧判定「保存成功」的话，
     * 面板会显示「快捷键已生效」而按键毫无反应。实测的根因就是同一个 portal 会话被重复绑定
     * 遭 GNOME 拒绝（`Session already has bound shortcuts`），整条链路却一声不吭。
     */
    const portalOk = await portalShortcutApply
    if (!shortcutRegistered || !portalOk) {
      data.settings = previousSettings
      writeData(data)
      mainWindowTargetOpacity = previousSettings.opacity / 100
      if (isMainWindowPresented()) mainWindow?.setOpacity(mainWindowTargetOpacity)
      registerShortcut()
      throw new Error(portalOk ? '快捷键已被系统或其他应用占用' : `快捷键没能注册到系统：${portalShortcut.readLastFailure() || 'portal 注册失败'}`)
    }
    // 只在「这一次真的动了取色快捷键」时才拦：别的设置项不该被一条早就失效的取色快捷键永久顶回去。
    if (data.settings.colorPickerShortcut !== previousSettings.colorPickerShortcut && data.settings.colorPickerShortcut && !colorPickerShortcutRegistered) {
      const problem = getColorPickerShortcutProblem(data.settings.colorPickerShortcut)
      // 取色快捷键没占上：整份设置一起回滚，免得用户以为存下来了。
      data.settings = previousSettings
      writeData(data)
      mainWindowTargetOpacity = previousSettings.opacity / 100
      if (isMainWindowPresented()) mainWindow?.setOpacity(mainWindowTargetOpacity)
      registerShortcut()
      throw new Error(problem === 'invalid' ? '取色快捷键写法不合法，至少要一个修饰键' : problem === 'reserved' ? '这个组合键已经是 ToolZen 自己的快捷键' : '取色快捷键已被系统或其他应用占用')
    }
    // 悬浮球放在开机自启之前生效：那一步失败会抛错，但它只回滚 autoLaunch，
    // 悬浮球开关已经落盘了，不该等到下次启动才看见。
    syncFloatBallWindow(data.settings.floatBallEnabled)
    refreshTrayMenu()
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
    syncPluginWindowThemeSetting(data.settings.theme)
    syncDeveloperWindowThemeSetting(data.settings.theme)
    syncAccountWindowThemeSetting(data.settings.theme)
    syncTitleBarStyleSetting(data.settings.titleBarStyle)
    broadcastAppDataChanged('settings', event.sender.id)
    startApplicationUpdateScheduler()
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
  ipcMain.handle('settings:update-state', () => applicationUpdateState)
  ipcMain.handle('settings:check-update', async () => checkApplicationUpdate(readData().settings))
  ipcMain.handle('settings:download-update', async () => downloadAndInstallApplicationUpdate())
  ipcMain.handle('settings:cancel-update', () => cancelApplicationUpdateDownload())
  ipcMain.handle('data:export', async (event) => runWithNativeDialogOwner(event.sender.id, async (ownerWindow) => {
    const result = ownerWindow
      ? await dialog.showSaveDialog(ownerWindow, { title: 'Export ToolZen data', defaultPath: 'toolzen-backup-' + new Date().toISOString().slice(0, 10) + '.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
      : await dialog.showSaveDialog({ title: 'Export ToolZen data', defaultPath: 'toolzen-backup-' + new Date().toISOString().slice(0, 10) + '.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
    // 数据导出文件选择结果。
    if (result.canceled || !result.filePath) return false
    return exportDataToPath(result.filePath)
  }))
  ipcMain.handle('data:import', async (event) => runWithNativeDialogOwner(event.sender.id, async (ownerWindow) => {
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, { title: 'Import ToolZen data', filters: [{ name: 'ToolZen Backup', extensions: ['json', 'zip'] }], properties: ['openFile'] })
      : await dialog.showOpenDialog({ title: 'Import ToolZen data', filters: [{ name: 'ToolZen Backup', extensions: ['json', 'zip'] }], properties: ['openFile'] })
    // 数据导入文件选择结果。
    if (result.canceled || !result.filePaths[0]) return readData()
    const imported = await importDataFromPath(result.filePaths[0])
    // 导入后的完整应用数据。
    broadcastAppDataChanged('import', event.sender.id)
    return imported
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
  ipcMain.handle('webdav:restore', async (event, payload: { settings: WebDavConnectionSettings; remoteFilePath: string }) => {
    const restored = await restoreWebDavBackup(payload.settings, payload.remoteFilePath)
    // 还原后的完整应用数据。
    broadcastAppDataChanged('restore', event.sender.id)
    return restored
  })
  ipcMain.handle('sync:test', async () => requestServer<{ connected: boolean; storageMode: string; database: string }>(readData().settings, '/api/health/db'))
  ipcMain.handle('sync:login', async (_event, payload: { username: string; password: string }) => { const data = readData(); const user = await loginAgainstServer(data, payload); appendLog(data, 'auth', user.username, 'Login from sync settings'); writeData(data); return data.settings })
  /** 同步服务端插件列表时保留本机完整安装与用户配置，避免恢复成远程加载。 */
  ipcMain.handle('sync:pull', async () => {
    const data = readData()
    // 发起同步时的账号与服务端设置。
    const plugins = await requestServer<PluginRecord[]>(data.settings, '/api/plugins')
    // 服务端返回的插件列表。
    const current = readData()
    // 同步期间可能已经发生过安装、卸载或配置修改。
    if (current.currentUserId !== data.currentUserId) throw new Error('同步期间账号已改变，请重试')
    const installed = current.plugins.filter((plugin) => plugin.pluginType === 'remote' || plugin.pluginType === 'local')
    // 本机安装记录优先，完整文件与用户设置继续留存。
    const nextData = { ...current, plugins: mergeDefaultPlugins([...plugins, ...installed]) }
    // 合并后的本地数据。
    applyDevPlugins(nextData)
    applyInstalledPluginAssets(nextData)
    writeData(nextData)
    return { ...nextData, users: [], currentUser: toUserProfile(nextData.users.find((user) => user.id === nextData.currentUserId)) }
  })
  // forceRescan 由渲染层在窗口唤出时传入：目录监听可能因权限或平台限制建不起来，
  // 这一路兜底保证「装完软件不重启客户端也能搜到」。
  ipcMain.handle('application:list', (_event, forceRescan?: boolean) => listLocalApplicationsDeduped(Boolean(forceRescan)))
  ipcMain.handle('application:open', async (_event, payload: unknown) => launchApplicationAndHideWindow(() => openLocalApplication(payload)))
  ipcMain.handle('application:show-item-in-folder', (_event, applicationPath: string) => showLocalApplicationInFolder(applicationPath))
  ipcMain.handle('application:open-as-admin', async (_event, payload: unknown) => launchApplicationAndHideWindow(() => openLocalApplicationAsAdmin(payload)))
  ipcMain.handle('web:open-external', async (_event, url: string) => launchApplicationAndHideWindow(() => openExternalWebUrl(url)))
  ipcMain.handle('window:show', () => { showMainWindow(); return true })
  ipcMain.handle('app:name', () => app.getName())
  ipcMain.handle('app:version', () => app.getVersion())
  /**
   * 系统标准目录（视频 / 下载 / 桌面…），供插件做「自动保存到视频目录」这类功能。
   *
   * 插件跑在渲染进程里拿不到 app.getPath，也算不出用户主目录，所以只能由宿主转出去。
   * 只回系统约定的公开目录，不含用户数据，因此不加权限门（与 app:name 同档）。
   *
   * 三平台的视频目录并不同名（Windows Videos / macOS Movies / Linux XDG_VIDEOS_DIR），
   * 这里统一交给 Electron 解析 —— 它已经处理好了各平台差异。
   * 个别目录在某些系统上可能取不到（Linux 未配 XDG、无桌面环境），
   * 取不到就回空串，让插件走自己的降级链，而不是抛错。
   */
  ipcMain.handle('system:standard-paths', () => {
    const pick = (name: Parameters<typeof app.getPath>[0]): string => {
      try {
        return app.getPath(name) || ''
      } catch {
        // 该目录在当前系统上不存在（Linux 未配 XDG 等）：回空串，由插件降级。
        return ''
      }
    }
    return {
      videos: pick('videos'),
      downloads: pick('downloads'),
      desktop: pick('desktop'),
      documents: pick('documents'),
      pictures: pick('pictures'),
      home: pick('home')
    }
  })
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
  ipcMain.handle('launcher-pin:reorder', (_event, itemKeys: unknown) => { const data = readData(); const pinnedLaunchers = reorderPinnedLauncherRecords(data, itemKeys); appendLog(data, 'launcher_pin', `${pinnedLaunchers.length}`, 'Reorder pinned launchers'); writeData(data); return pinnedLaunchers })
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
    positionMainWindowOnCursorDisplay()
    flushPendingShow()
  })
  ipcMain.handle('theme:system', () => nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  // 标题栏风格没有「跟随系统」这一档，渲染层要标注「当前系统」、以及恢复默认时都得知道本机默认是哪个。
  ipcMain.handle('settings:default-titlebar-style', () => getPlatformTitleBarStyle())
  ipcMain.handle('screen:pick-color', () => pickScreenColorFromScreen())
  ipcMain.handle('screen:primary-display', () => serializePluginDisplay(screen.getPrimaryDisplay()))
  ipcMain.handle('screen:all-displays', () => screen.getAllDisplays().map(serializePluginDisplay))
  ipcMain.handle('screen:cursor-point', () => screen.getCursorScreenPoint())
  ipcMain.handle('screen:display-nearest-point', (_event, point: unknown) => serializePluginDisplay(screen.getDisplayNearestPoint(normalizePluginScreenPoint(point))))
  ipcMain.handle('screen:display-matching', (_event, rect: unknown) => serializePluginDisplay(screen.getDisplayMatching(normalizePluginScreenRect(rect))))
  ipcMain.handle('screen:screen-to-dip-point', (_event, point: unknown) => convertPluginScreenPoint(point, 'toDip'))
  ipcMain.handle('screen:dip-to-screen-point', (_event, point: unknown) => convertPluginScreenPoint(point, 'toScreen'))
  ipcMain.handle('screen:screen-to-dip-rect', (_event, rect: unknown) => convertPluginScreenRect(rect, 'toDip'))
  ipcMain.handle('screen:dip-to-screen-rect', (_event, rect: unknown) => convertPluginScreenRect(rect, 'toScreen'))
  ipcMain.handle('screen-pick:sample', (event, payload: { x?: unknown; y?: unknown }) => sampleScreenPick(event.sender.id, payload))
  ipcMain.on('screen-pick:complete', (_event, hex: unknown) => finishScreenPick(typeof hex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex.toUpperCase() : null))
  ipcMain.handle('float-image:show', (_event, dataUrl: string) => showFloatImageWindow(dataUrl))
  ipcMain.handle('float-image:data', (event) => floatImageSources.get(event.sender.id) || '')
  ipcMain.on('float-image:resize', (event, payload: { width?: unknown; height?: unknown }) => resizeFloatImageWindow(event.sender.id, payload))
  ipcMain.on('float-image:drag-begin', (event, mode: unknown, point: unknown) => beginFloatImageDrag(event.sender.id, mode, point))
  ipcMain.on('float-image:drag-update', (event, point: unknown) => updateFloatImageDrag(event.sender.id, point))
  ipcMain.on('float-image:drag-end', (event) => endFloatImageDrag(event.sender.id))
  ipcMain.on('float-image:menu', (event) => showFloatImageMenu(event.sender.id))
  ipcMain.on('float-image:close', (event) => findFloatImageWindow(event.sender.id)?.close())
  ipcMain.handle('float-ball:state', (event) => (isFloatBallContents(event.sender.id)
    ? { icon: getFloatBallIconDataUrl(), updateAvailable: hasPendingApplicationUpdate() }
    : { icon: '', updateAvailable: false }))
  ipcMain.on('float-ball:drag-begin', (event) => beginFloatBallDrag(event.sender.id))
  ipcMain.on('float-ball:drag-update', (event) => updateFloatBallDrag(event.sender.id))
  ipcMain.on('float-ball:drag-end', (event) => endFloatBallDrag(event.sender.id))
  ipcMain.on('float-ball:menu', (event) => {
    showFloatBallMenu(event.sender.id)
  })
  ipcMain.handle('window:is-active', (event) => isWindowActive(BrowserWindow.fromWebContents(event.sender)))
  ipcMain.handle('plugin-shortcut:register', (event, payload: unknown) => registerPluginShortcutForSender(event.sender, payload))
  ipcMain.handle('plugin-shortcut:unregister', (event, payload: unknown) => unregisterPluginShortcutForSender(event.sender.id, payload))
  ipcMain.handle('notification:show', (_event, payload: { title?: unknown; body?: unknown }) => {
    return showSystemNotification(String(payload?.title || 'ToolZen'), String(payload?.body || ''))
  })
  ipcMain.handle('window:resize-height', (_event, payload: WindowHeightPayload) => resizeMainWindowHeight(payload))
  ipcMain.on('window:drag-begin', (event, point) => beginMainWindowDrag(event.sender.id, point))
  ipcMain.on('window:drag-update', (event, point) => updateMainWindowDrag(event.sender.id, point))
  ipcMain.on('window:drag-end', (event) => endMainWindowDrag(event.sender.id))
  ipcMain.handle('window:hold-visible', () => acquireMainWindowVisibilityLock())
  ipcMain.handle('window:release-visible', () => releaseMainWindowVisibilityLock())
  ipcMain.handle('window:hold-update-visible', (_event, held: unknown) => setApplicationUpdateVisibilityHold(Boolean(held)))
  ipcMain.handle('window:clipboard-inspect-enabled', (event, enabled: unknown) => setMainWindowClipboardInspectEnabled(event.sender.id, Boolean(enabled)))
  ipcMain.handle('window:hold-blur-visible', (event, held: unknown) => setMainWindowBlurHold(event.sender.id, Boolean(held)))
  ipcMain.handle('window:minimize', () => hideMainWindow())
  ipcMain.handle('window:close', () => app.quit())
}

/**
 * 退出竞态冒烟：让失焦守卫定时器的到点时刻落在主窗体销毁之后。
 *
 * 这是「更新下载完自动拉起安装包」那条崩溃路径的最小复现。真实时序是两个常量撞在一起：
 * releaseMainWindowVisibilityLock 把失焦保护延到 350ms 之后，而 launchApplicationInstaller
 * 在安装器起来后 300ms 就 app.quit()。窗口先销毁、守卫定时器随后到点，一旦它还敢碰 mainWindow
 * 就是 Object has been destroyed。
 *
 * 这里不去真装什么东西，只把同样的时序摆出来：占锁再释放（武装 350ms 的保护）、直接调
 * armMainWindowFocusGuard 冒充安装器抢焦点那一下（冒烟环境里未必真有别的窗口来抢），
 * 然后带着挂着的守卫定时器退出。
 *
 * 断言的是不变量而不是「有没有崩」。守卫到点的时刻能不能落在「窗口已销毁、进程还没走完」
 * 那段缝里，取决于 Electron 收摊要花多少毫秒——那是台机器一个数，拿它当判据只会得到一个
 * 时不时飘绿的测试。所以退出路上取样三位：定时器武装上了没有（防空过的自检，它为假则后两位
 * 什么都不说明）、窗口变量清了没有、守卫拆了没有。后两位是那次崩溃的全部前提，
 * 它们都成立，缝里就没有东西可烧。
 *
 * 取样点选 will-quit：Electron 到这一步已经把窗口销毁了，正是原先那段危险窗口期。
 * 注意不能用 window-all-closed——显式 app.quit() 根本不发那个事件，这也正是当初没人收摊的原因。
 */
function runQuitRaceSmoke(): void {
  showMainWindow()
  setTimeout(() => {
    acquireMainWindowVisibilityLock()
    releaseMainWindowVisibilityLock()
    armMainWindowFocusGuard()
    const armedBeforeQuit = mainWindowFocusGuardTimer !== null
    // 是否真把失焦守卫挂上了，必须在退出之前取样。
    app.once('will-quit', () => {
      console.log('TOOLZEN_QUIT_RACE ' + JSON.stringify({ armedBeforeQuit, windowCleared: mainWindow === null, guardCleared: mainWindowFocusGuardTimer === null }))
    })
    app.quit()
  }, 800)
}

// macOS 上以菜单栏应用身份运行：开发版也不占程序坞，仍可由快捷键或菜单栏唤出窗口。
if (process.platform === 'darwin') app.setActivationPolicy('accessory')

app.whenReady().then(async () => {
  initializeInstalledPluginAssets(getDataPath())
  // 在任何窗口读取插件列表前启用本地资源协议。
  // 任务栏分组身份只在安装版认领：开发态报同一个 ID 会被开始菜单里指向 electron.exe 的
  // 同 ID 快捷方式抢走图标，理由见 applicationUserModelId 的注释。
  if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId(applicationUserModelId)
  // 图标缓存要在任何一次应用扫描之前就位，否则首屏会白白错过所有已落盘的图标。
  initializeApplicationIconCache(app.getPath('userData'))
  // 冒烟的 userData 是隔离的空目录，先热一小批图标再建窗（为什么必须在建窗之前，见函数注释）。
  if (process.env.TOOLZEN_SMOKE === '1') await warmApplicationIconsForSmoke()
  // 移除默认应用菜单，避免 View > Reload / Ctrl+R 触发刷新。
  Menu.setApplicationMenu(null)
  app.on('browser-window-created', (_event, window) => disableWindowSystemMenu(window))
  // dist 变化自动重新登记。回调要在第一次 readData 之前装好：applyDevPlugins 会在读数据时
  // 顺手把监听建起来，晚一步的话启动那一瞬的监听有动静却没有接收方。
  setDevPluginChangeHandler((code) => { void autoReloadDevPlugin(code) })
  // 建窗之前先把调试插件的托管服务拉起来：它们的 entry 由端口现拼，窗口一旦先读到
  // 端口为 0 时的空 entry，主页磁贴点开就只会得到一次加载失败。
  try {
    if (readData().devPlugins?.length) await ensureDevPluginServer()
  } catch (error) {
    console.warn('[ToolZen] Failed to start debug plugin server on startup:', error)
  }
  createWindow()
  createTray()
  registerIpc()
  // 屏幕采集请求处理器：必须在 app ready 之后装，否则拿不到 defaultSession。
  installDisplayMediaRequestHandler()
  // 之后新建的会话（目前没有，将来给插件分区分 session 时）也要装上，否则那条分区里
  // getDisplayMedia 又会退回 NotSupportedError。
  app.on('session-created', (createdSession) => installDisplayMediaRequestHandler(createdSession))

  // 悬浮球放在 registerIpc 之后：它的页面一上来就要 float-ball:state 取图标，通道得先在。
  initializeFloatBall()
  scheduleStartupWarmups()
  screen.on('display-added', warmScreenPickOverlays)
  screen.on('display-removed', warmScreenPickOverlays)
  screen.on('display-metrics-changed', warmScreenPickOverlays)
  // 副屏被拔掉、分辨率改小之后，悬浮球可能正停在已经不存在的坐标上，重新夹一次。
  screen.on('display-added', reclampFloatBallWindow)
  screen.on('display-removed', reclampFloatBallWindow)
  screen.on('display-metrics-changed', reclampFloatBallWindow)
  registerShortcut()
  // 上一次更新用完的安装包、以及崩溃留下的 .download 半成品，这时候基本没人再用了，顺手清掉。
  // Windows 上安装器有可能还没退出、锁着 exe，那次删不掉也无所谓，下次启动再删。
  cleanupApplicationUpdateDirectory()
  startApplicationUpdateScheduler()
  startFeedbackUnreadScheduler()
  startPluginScheduleScheduler()
  watchApplicationDirectories()
  try {
    applyAutoLaunch(readData().settings.autoLaunch)
  } catch (error) {
    console.warn('[ToolZen] Failed to apply auto launch on startup:', error)
  }
  nativeTheme.on('updated', () => {
    syncMainWindowBackgroundColor()
    mainWindow?.webContents.send('theme:system-changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
    for (const contentsId of pluginWindowContexts.keys()) {
      // 当前独立插件窗口标识。
      const pluginWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === contentsId)
      // 当前主题变化需要同步的独立插件窗口。
      if (!pluginWindow || pluginWindow.isDestroyed()) continue
      pluginWindow.setBackgroundColor(getPluginWindowBackgroundColor())
      pluginWindow.webContents.send('theme:system-changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
    }
    if (developerWindow && !developerWindow.isDestroyed()) {
      developerWindow.setBackgroundColor(getPluginWindowBackgroundColor())
      developerWindow.webContents.send('theme:system-changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
    }
  })
  const shouldShowForSmoke = process.env.TOOLZEN_SMOKE === '1'
  // 烟测环境是否需要主动显示主窗口。
  if (shouldShowForSmoke) {
    showMainWindow()
    setTimeout(() => {
      void emitSmokeStatus().catch((error) => {
        console.error('TOOLZEN_SMOKE_ERROR', error)
        app.exit(1)
      })
    }, 1500)
  }
  if (process.env.TOOLZEN_SITE_CAPTURE_PATH) {
    showMainWindow()
    // 等待工作台完成图标与字体渲染后再导出截图。
    setTimeout(() => {
      void captureMainWindowForSite().catch((error) => {
        console.warn('[ToolZen] Failed to capture site preview:', error)
      })
    }, 2200)
  }
  if (process.env.TOOLZEN_SMOKE_QUIT_RACE === '1') runQuitRaceSmoke()
})
app.on('window-all-closed', () => { hideMainWindow() })
/*
 * 提权安装期间挡住退出。
 *
 * pkexec 对子进程设了 PR_SET_PDEATHSIG=SIGTERM，而它 execv 之后那个进程就是 apt-get 本身，
 * 所以本进程一退，apt 会立刻被内核杀掉。这时 dpkg 可能正停在解包/配置的中间状态，
 * 留下一个需要 `dpkg --configure -a` 才能收拾的烂摊子——用户只是点了个退出，不该付这个代价。
 *
 * 装完 installDebPackage 会先清掉标志，随后那次 app.quit() 自然放行，不会被这里拦住。
 * 进度弹窗在 'ready' 阶段一直开着（见 App.vue 的 applicationUpdateDownloadOpen），
 * 用户能看到「正在安装」而不是一个没反应的界面。
 */
app.on('before-quit', (event) => {
  if (!applicationUpdateInstallerRunning) return
  event.preventDefault()
})
app.on('will-quit', () => { globalShortcut.unregisterAll(); portalShortcut.dispose(); stopStartupWarmups(); disposeScreenPickOverlays(); stopWindowHeightAnimation(); stopApplicationUpdateScheduler(); stopFeedbackUnreadScheduler(); stopPluginScheduleScheduler(); stopWatchingApplicationDirectories() })
