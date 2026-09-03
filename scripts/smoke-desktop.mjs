import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const defaultExePath = resolve(process.cwd(), 'desktop-client', 'release', 'win-unpacked', 'ToolZen.exe')
// Default packaged desktop executable path.
const exePath = process.env.SMOKE_DESKTOP_EXE || defaultExePath
// Packaged desktop executable path.
const timeoutMs = Number(process.env.SMOKE_DESKTOP_TIMEOUT || 90000)
// Desktop smoke timeout.
// 90 秒而不是 60：userData 隔离之后图标缓存每趟都是空的，主进程会在建窗之前真提取一小批图标
// （一趟 PowerShell，几秒），这段时间原本不在预算里。
const smokeDataDir = mkdtempSync(join(tmpdir(), 'toolzen-smoke-'))
// Temporary desktop smoke data directory.
const smokeDataPath = join(smokeDataDir, 'toolzen-data.json')
// Temporary desktop smoke data file path.
const smokeUserDataDir = join(smokeDataDir, 'user-data')
// 隔离的 userData 目录（跟着 smokeDataDir 一起删）。
// 不隔离的话这一趟会跟本机上正在跑的开发实例共用一个 userData：GPU/HTTP 缓存被对方占着，
// 启动时刷一串「Unable to move the cache: 拒绝访问」，运气差就直接崩在启动阶段。
// 悬浮球的坐标也存在 userData 里，共用意味着探针量的是别人上次拖到的位置——
// 那颗球被拖到副屏时，几条几何断言会莫名其妙地红。
const smokeRecentCount = 12
// Number of recent launch records used to force a multi-row layout.
const smokeEncodingOperations = ['base64_decode', 'base64_encode', 'url_decode', 'url_encode', 'unicode_decode', 'unicode_encode', 'html_decode', 'html_encode', 'number_convert', 'date', 'uuid', 'md5']
// Valid encoding assistant operations used by recent launcher smoke records.
const smokeRecentLaunchers = smokeEncodingOperations.map((operation, index) => ({ id: index + 1, itemKey: 'encoding:' + operation, itemType: 'plugin', title: 'Smoke Recent ' + (index + 1), description: 'Desktop smoke recent launcher', pluginCode: 'encoding_assistant:' + operation, lastUsedAt: new Date(Date.now() - index * 1000).toISOString() }))
// Explicit launch records that must remain separate from scanned local applications.
const smokeInitialUser = { id: 1, username: 'desktop_smoke', nickname: 'Desktop Smoke', email: 'desktop@smoke.test', createdAt: new Date().toISOString() }
// Initial signed-in user used to verify the logged-in account interface.
// Accounts are server-authoritative now: this record is only the local profile cache,
// and must not carry passwordHash/salt or the app would treat it as a legacy account and discard it.
const smokeInitialSettings = { theme: 'dark', serverToken: 'desktop-smoke-token' }
// Initial dark theme used to verify the account interface palette.
// serverToken 必须给。账号现在以服务端为准：readData 见到「有 currentUserId 却没有令牌」就调
// normalizeUnauthenticatedPluginState，那个函数除了清插件还会把 currentUserId 一起清成 null
// （名字没说，但它确实动会话）。于是 app:data 返回的 currentUser 是 null，账号页渲染的是登录面板，
// 下面三条「登录态账号页」的断言测的是一个 fixture 从没建立起来的状态。

/**
 * 读取并校验渲染层与主进程的窗口高度范围常量一致。
 * 两边各维护一份范围，渲染层用它计算内容高度；一旦漂移，窗口或网格会被错误裁断。
 */
function readWindowHeightRange() {
  const mainSource = readFileSync(resolve(process.cwd(), 'desktop-client', 'src', 'main', 'index.ts'), 'utf8')
  // 主进程窗口源码。
  const rendererSource = readFileSync(resolve(process.cwd(), 'desktop-client', 'src', 'renderer', 'src', 'App.vue'), 'utf8')
  // 渲染层窗口源码。
  const mainMinimumMatch = mainSource.match(/const mainWindowMinimumHeight\s*=\s*(\d+)/)
  // 主进程最小高度常量。
  const rendererMinimumMatch = rendererSource.match(/const adaptiveWindowMinimumHeight\s*=\s*(\d+)/)
  // 渲染层最小高度常量。
  const mainMatch = mainSource.match(/const mainWindowMaximumHeight\s*=\s*(\d+)/)
  // 主进程最大高度常量。
  const rendererMatch = rendererSource.match(/const mainWindowMaximumHeight\s*=\s*(\d+)/)
  // 渲染层最大高度常量。
  assert(mainMinimumMatch, 'main process mainWindowMinimumHeight not found')
  assert(rendererMinimumMatch, 'renderer adaptiveWindowMinimumHeight not found')
  assert(mainMatch, 'main process mainWindowMaximumHeight not found')
  assert(rendererMatch, 'renderer mainWindowMaximumHeight not found')
  assert(mainMinimumMatch[1] === rendererMinimumMatch[1], `mainWindowMinimumHeight drifted: main=${mainMinimumMatch[1]} renderer=${rendererMinimumMatch[1]}`)
  assert(mainMatch[1] === rendererMatch[1], `mainWindowMaximumHeight drifted: main=${mainMatch[1]} renderer=${rendererMatch[1]}`)
  return { minimum: Number(mainMinimumMatch[1]), maximum: Number(mainMatch[1]) }
}

/**
 * Assert smoke condition and stop execution with readable failure message.
 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/**
 * Launch packaged desktop app and verify the main desktop runtime services.
 */
async function run() {
  assert(existsSync(exePath), 'packaged executable does not exist: ' + exePath)
  const windowHeightRange = readWindowHeightRange()
  // 与当前主进程及渲染层一致的合法窗口高度范围。
  writeFileSync(smokeDataPath, JSON.stringify({ users: [smokeInitialUser], currentUserId: smokeInitialUser.id, recentLaunchers: smokeRecentLaunchers, settings: smokeInitialSettings }, null, 2), 'utf8')
  // 服务端地址指到一个连不上的端口。打包态 resolveDefaultApiBaseUrl 取的是 prodApiBaseUrl
  // （https://toolzen.top），上面那个假 serverToken 打过去会拿到 401，而 requestServer 对
  // 「带了令牌还被拒」的反应是 clearExpiredServerSession()——会话当场清空，登录态又没了。
  // 连不上则走另一条路径（fetch 抛错 → 「无法连接服务端」），不动会话。顺带也不再让每趟冒烟
  // 都往生产服务端发真实请求。
  const child = spawn(exePath, ['--user-data-dir=' + smokeUserDataDir], {
    cwd: process.cwd(),
    env: { ...process.env, TOOLZEN_SMOKE: '1', TOOLZEN_SMOKE_LOCAL_DATA: '1', TOOLZEN_SMOKE_UPDATE_AVAILABLE: '1', TOOLZEN_SMOKE_SHORTCUT: process.env.SMOKE_DESKTOP_SHORTCUT || 'CommandOrControl+Alt+Shift+F12', TOOLZEN_DATA_PATH: smokeDataPath, TOOLZEN_API_BASE_URL: 'http://127.0.0.1:1' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // Desktop child process.
  let output = ''
  // Captured process output.
  const timer = setTimeout(() => {
    cleanup(child)
    throw new Error('desktop smoke timed out')
  }, timeoutMs)
  // Smoke timeout handle.

  try {
    await new Promise((resolvePromise, rejectPromise) => {
      child.stdout.on('data', (chunk) => {
        output += chunk.toString()
        const match = output.match(/TOOLZEN_SMOKE_STATUS (\{[^\n]+\})/)
        // Smoke status output match.
        if (!match) return
        const status = JSON.parse(match[1])
        // Parsed desktop status.
        try {
          assert(status.windowVisible, 'window is not visible: ' + JSON.stringify(status))
          assert(Math.abs((status.windowBounds?.width || 0) - 860) <= 2 && status.windowBounds?.height >= windowHeightRange.minimum && status.windowBounds?.height <= windowHeightRange.maximum, 'desktop window bounds are outside the adaptive range: ' + JSON.stringify(status.windowBounds))
          assert(Number.isFinite(status.windowTopOffset) && Math.abs(status.windowTopOffset - status.expectedWindowTopOffset) <= 2, 'desktop window does not keep its fixed top offset: ' + JSON.stringify({ actual: status.windowTopOffset, expected: status.expectedWindowTopOffset }))
          assert(status.taskbarHidden === true, 'desktop window is still shown in the taskbar')
          // 两种拼法都算过：录制走的是键盘事件，buildShortcutFromEvent 按平台实键拼（ctrlKey → 'Control'，
          // meta 在非 mac 上拼 'Super'），所以渲染层烟测录完 Ctrl+Space 存下的是 'Control+Space'——
          // 在 Windows 上它就是 Ctrl+Space。'CommandOrControl+Space' 是没录制过时的平台默认值。
          assert(status.configuredShortcut === 'CommandOrControl+Space' || status.configuredShortcut === 'Control+Space', 'default shortcut is not Ctrl+Space: ' + JSON.stringify(status.configuredShortcut))
          assert(status.windowToggleSmoke === true, 'shortcut action did not toggle the window visibility')
          assert(status.shortcutClipboardSearchSmoke === true, 'shortcut recall did not auto-search only recognized clipboard content')
          assert(status.pluginFixedHeightSmoke?.passed === true, 'plugin workspace did not keep its fixed window height: ' + JSON.stringify(status.pluginFixedHeightSmoke))
          assert(status.applicationLaunchHideSmoke === true, 'desktop window did not hide after an application launch')
          assert(status.windowRecallAfterBlurSmoke === true, 'window required more than one shortcut press after blur hiding')
          // 托盘单击的三条：呼出、再点收起、以及失焦刚收窗那一下不原地弹回来。
          // 中间那个 hiddenByBlur 是自检位——失焦没收窗的话，第三条只是句废话。
          assert(status.trayClickToggleSmoke?.shown === true, 'tray icon single click did not summon the main window: ' + JSON.stringify(status.trayClickToggleSmoke))
          assert(status.trayClickToggleSmoke?.hidden === true, 'tray icon single click did not hide the main window again: ' + JSON.stringify(status.trayClickToggleSmoke))
          assert(status.trayClickToggleSmoke?.hiddenByBlur === true, 'blur did not hide the window, so the tray click debounce probe ran vacuously: ' + JSON.stringify(status.trayClickToggleSmoke))
          assert(status.trayClickToggleSmoke?.blurClickIgnored === true, 'tray click right after a blur hide bounced the window straight back, so the tray can never dismiss it: ' + JSON.stringify(status.trayClickToggleSmoke))
          // 悬浮球：圆的、图标真画上去了、单击呼出主窗体、拖不出屏幕、隐藏之后还能再开。
          // iconLoaded 读的是页面里图片解出的宽度，不是主进程手里那个 data URL——
          // 图标路径打包后错位的话主进程照样交得出 URL，页面上却是个空白圆。
          // clickShownWindow 前面串着 hiddenBeforeClick 自检：点之前窗口本来就开着的话，第二条只是句废话。
          // 末尾两条管另外两件事：托盘那条文案会不会跟着球的状态翻面、
          // 「启动时打开悬浮球」这个新设置在 normalizeSettings 那张白名单里有没有登记上。
          assert(status.floatBallSmoke?.visible === true, 'float ball window is not visible: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.round === true, 'float ball window is not a square, so it cannot render as a circle: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.iconLoaded === true, 'float ball did not paint the application logo: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.dotVisible === true, 'float ball did not light the update dot even though an update was seeded: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.hoverFits === true, 'float ball hover scale and shadow spill outside the window, so the circle gets clipped into an octagon: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.hiddenBeforeClick === true, 'main window was already visible, so the float ball click probe ran vacuously: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.clickShownWindow === true, 'float ball single click did not summon the main window: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.offscreenClamped === true, 'float ball can be dragged outside the work area, where it can never be clicked back: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.snappedToEdge === true, 'float ball did not snap to the screen edge: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.menuFocusHandoff === true, 'float ball did not borrow focus while its context menu was open, so clicking outside the app never dismisses the menu: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.menuKeepsTaskbarClean === true, 'float ball context menu did not re-drop its taskbar button, so borrowing focus leaves a stray taskbar icon behind: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.menuOffersRestart === true, 'float ball or tray menu is missing the restart item: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.menuRestartRelaunches === true, 'restart menu item does not relaunch the process (it only reloads the renderer, which looks almost the same on screen): ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.hiddenByMenu === true, 'float ball right-click hide did not close the ball: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.restoredByTray === true, 'float ball could not be brought back after hiding, so hiding it is a one-way door: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.trayLabelFollowsState === true, 'tray menu float ball label does not flip with the ball state, so it tells the user the opposite of what the click will do: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.autoStartPersisted === true, 'float ball auto start setting is dropped on read, so the checkbox silently resets on the next launch: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.nativeDialogVisibilitySmoke === true, 'native file dialog blur still hides the main window')
          assert(status.restoreVisibilitySmoke === true, 'data restore blur still hides the main window')
          assert(status.updateDialogVisibilitySmoke === true, 'update check and confirm dialog blur still hides the main window')
          // 渲染层探针最后一步是「带着确认框直接离开个人中心」，主进程紧接着取样这一位，
          // 所以占锁漏了这里一定为假：失焦不再隐藏、快捷键呼不出来，都是从这一位开始的。
          assert(status.updateVisibilityHandoffSmoke === true, 'update visibility hold was claimed but never returned')
          assert(status.trayReady, 'tray is not ready')
          assert(Array.isArray(status.trayMenuLabels), 'tray menu labels were not reported')
          assert(status.trayMenuLabels.includes('显示 / 隐藏'), 'tray menu is missing show/hide item')
          // 默认是开着球的，所以托盘那条应当是「隐藏悬浮球」；两个状态各自的文案由
          // floatBallSmoke.trayLabelFollowsState 钉住，这里只认默认状态这一面。
          assert(status.trayMenuLabels.includes('隐藏悬浮球'), 'tray menu is missing the float ball toggle')
          assert(status.trayMenuLabels.includes('重新启动'), 'tray menu is missing restart item')
          assert(status.trayMenuLabels.includes('退出'), 'tray menu is missing quit item')
          assert(status.shortcutRegistered, 'global shortcut is not registered')
          assert(Number.isFinite(status.applicationCount), 'local application scan did not run')
          assert(Number.isFinite(status.applicationIconCount), 'local application icon scan did not run')
          // 这三条现在量的是真提取：userData 是隔离的空目录，主进程在建窗之前只热了一小批图标
          // （QQ 优先，见主进程 warmApplicationIconsForSmoke）。以前共用开发机那份用久了的缓存，
          // 图标数天然大于 0，这几条其实一直是废话。
          assert(status.applicationCount === 0 || status.applicationIconCount > 0, 'local application icons were not extracted')
          assert(Number.isFinite(status.qqApplicationCount), 'QQ application duplicate check did not run')
          assert(status.qqApplicationCount <= 1, 'QQ appears more than once in local application results')
          assert(Number.isFinite(status.qqApplicationIconCount), 'QQ application icon check did not run')
          assert(status.qqApplicationCount === 0 || status.qqApplicationIconCount === status.qqApplicationCount, 'QQ application icon was not extracted')
          assert(Number.isFinite(status.qqApplicationPngIconCount), 'QQ application png icon check did not run')
          assert(status.qqApplicationCount === 0 || status.qqApplicationPngIconCount === status.qqApplicationCount, 'QQ application icon is not a png system icon')
          assert(Number.isFinite(status.uninstallApplicationCount), 'uninstall application filter check did not run')
          assert(status.uninstallApplicationCount === 0, 'uninstall entries are still included in local application results')
          assert(status.rendererSmoke && typeof status.rendererSmoke === 'object', 'renderer smoke did not run')
          const reducedMotion = status.rendererSmoke.prefersReducedMotion === true
          // 系统是否开着「减少动画」。App.vue 在这种系统设置下故意不播高度过渡，直接把高度落到终点，
          // 所以两条「过渡是否平滑」的断言在这种机器上必然失败——那是照做，不是缺陷。
          // 跳过时明确打一行，别让「少跑了两条」悄悄发生：真正的过渡回归只能在开着动画的机器上兜住。
          if (reducedMotion) console.log('smoke-desktop: 系统开启了「减少动画」，跳过两条高度过渡断言')
          assert(status.rendererSmoke.navigationControlCount === 0, 'removed top toolbar controls are still rendered')
          assert(status.rendererSmoke.profileButtonCount === 1, 'search box does not contain exactly one account/settings avatar')
          assert(status.rendererSmoke.profileButtonIsCircular, 'account/settings avatar is not circular')
          assert(status.rendererSmoke.profileOpensSettings, 'account/settings avatar did not open the personal center')
          assert(status.rendererSmoke.personalCenterFillsWorkspace, 'personal center does not fill the application workspace: ' + JSON.stringify(status.rendererSmoke))
          assert(status.rendererSmoke.personalCenterHasNoModalOverlay, 'personal center still uses a modal overlay')
          assert(status.rendererSmoke.personalCenterScrollable, 'personal center content does not have an independent scroll area')
          assert(reducedMotion || status.rendererSmoke.personalCenterHeightTransitionSmooth, 'personal center height changed without a smooth transition: ' + JSON.stringify(status.rendererSmoke))
          assert(status.rendererSmoke.settingsAccountDefaultVisible, 'avatar did not open the account page by default')
          assert(status.rendererSmoke.accountPanelSingleColumn, 'logged-in account panel still uses the broken multi-column container')
          assert(status.rendererSmoke.accountSectionCount === 2, 'logged-in account page does not separate profile and security sections')
          assert(status.rendererSmoke.accountSectionsDoNotOverlap, 'logged-in account page sections overlap each other')
          assert(status.rendererSmoke.settingsSidebarNavigationWorks, 'bottom-left settings navigation did not open the settings page')
          assert(status.rendererSmoke.settingsControlTypesGrouped, 'settings inputs and checkboxes are not separated into their own groups')
          assert(status.rendererSmoke.settingsToggleHeightsUniform, 'settings toggle rows do not use a uniform height')
          assert(status.rendererSmoke.settingsSystemThemeFollowsOs, 'settings modal does not follow the operating system theme')
          assert(status.rendererSmoke.settingsUpdateEntryDotVisible, 'personal-center settings entry does not show the available-update dot')
          assert(status.rendererSmoke.settingsUpdateCheckDotVisible, 'check-update button does not show the available-update dot')
          assert(status.rendererSmoke.manualUpdateConfirmVisible, 'manual update check did not open a confirmation dialog')
          assert(status.rendererSmoke.manualUpdateConfirmHasDetails, 'update confirmation dialog does not show version and release notes')
          // 带着确认框直接离开个人中心的回归。第一条是探针自检：确认框没真开起来，后两条就是空过。
          assert(status.rendererSmoke.updateConfirmOpenBeforeLeaving, 'update confirm dialog did not reopen, so the leave-page regression probe ran vacuously')
          assert(status.rendererSmoke.updateConfirmClosedAfterLeaving, 'update confirm dialog is still on screen after leaving the personal center')
          assert(status.rendererSmoke.updateConfirmAbsentOnReopen, 'stale update confirm dialog popped up again when the personal center was reopened')
          assert(status.rendererSmoke.settingsWindowHeight >= Math.min(580, status.rendererSmoke.availableWindowHeight), 'settings modal did not use the largest available height: ' + JSON.stringify({ settingsWindowHeight: status.rendererSmoke.settingsWindowHeight, availableWindowHeight: status.rendererSmoke.availableWindowHeight }))
          assert(status.rendererSmoke.adaptiveWindowHeight >= windowHeightRange.minimum && status.rendererSmoke.adaptiveWindowHeight < status.rendererSmoke.settingsWindowHeight, 'main window height did not adapt after closing settings')
          assert(status.rendererSmoke.shortcutRerecordCtrlSpace, 'shortcut could not be recorded back to Ctrl+Space')
          assert(status.rendererSmoke.shortcutRecordingResetAfterViewChange, 'shortcut recording state was not reset after leaving settings')
          assert(status.rendererSmoke.webDavUrlInputPresent, 'WebDAV URL input is missing from settings')
          assert(status.rendererSmoke.webDavRemotePathDefault, 'WebDAV remote path does not use the default backup directory')
          assert(status.rendererSmoke.webDavTestButtonPresent, 'WebDAV connection test button is missing')
          assert(status.rendererSmoke.webDavBackupButtonPresent, 'WebDAV backup button is missing')
          assert(status.rendererSmoke.webDavBackupSelectPresent, 'WebDAV ZIP backup selector is missing')
          assert(status.rendererSmoke.webDavRefreshButtonPresent, 'WebDAV backup refresh button is missing')
          assert(status.rendererSmoke.webDavRestoreButtonPresent, 'WebDAV ZIP restore button is missing')
          assert(status.rendererSmoke.legacySyncButtonsAbsent, 'legacy REST sync buttons are still rendered')
          assert(status.rendererSmoke.bodyFontSize <= 14, 'base interface font is still too large')
          assert(status.rendererSmoke.searchInputFontSize <= 26, 'search input font is still too large')
          assert(status.rendererSmoke.searchBoxHeight <= 56, 'search box is still too tall')
          assert(status.applicationCount === 0 || status.rendererSmoke.applicationImageCount > 0, 'renderer did not show real application images')
          assert(status.qqApplicationCount === 0 || status.rendererSmoke.qqImageCount === status.qqApplicationCount, 'renderer did not show QQ with a real image icon')
          assert(status.qqApplicationCount === 0 || status.rendererSmoke.qqLetterIconCount === 0, 'renderer still shows QQ as a letter icon')
          assert(status.rendererSmoke.iconTitleWhiteSpace === 'nowrap', 'application title does not use the compact single-line layout')
          assert(status.rendererSmoke.launcherTitleWhiteSpace === 'nowrap', 'recent launcher title does not use the compact single-line layout')
          assert(status.rendererSmoke.recentTileCount === smokeRecentCount, 'recent list count changed unexpectedly: count=' + status.rendererSmoke.recentTileCount + ', titles=' + JSON.stringify(status.rendererSmoke.recentTitles))
          assert(status.rendererSmoke.recentTitles.every((title) => title.startsWith('Smoke Recent ') || title === 'Base64 decode(解码)'), 'scanned local applications leaked into the recent list')
          assert(status.rendererSmoke.recentToggleVisible, 'recent overflow toggle was not shown: ' + JSON.stringify({ count: status.rendererSmoke.recentTileCount, collapsedHeight: status.rendererSmoke.recentCollapsedHeight, scrollHeight: status.rendererSmoke.recentScrollHeight, firstRowHeight: status.rendererSmoke.recentFirstRowHeight, tileWidth: status.rendererSmoke.recentTileWidth }))
          assert(status.rendererSmoke.recentToggleText === '展开最近使用', 'recent overflow toggle does not expose the correct accessible name')
          assert(!status.rendererSmoke.recentInitiallyExpanded, 'recent list is expanded by default')
          assert(status.rendererSmoke.recentFirstRowHeight > 0, 'recent first row height was not measured')
          assert(status.rendererSmoke.recentFirstRowHeight <= 104, 'launcher tiles exceed the compact reference size')
          // 网格改为 8 列按 1fr 均分（824px / 8 ≈ 103px），不再是固定 104px。
          assert(status.rendererSmoke.recentTileWidth > 0 && status.rendererSmoke.recentTileWidth <= 104, 'launcher tile width does not match the fluid 8-column reference size')
          assert(Math.abs(status.rendererSmoke.recentIconWidth - 48) <= 1, 'launcher icon width does not match the compact reference size')
          assert(Math.abs(status.rendererSmoke.recentColumnGap - 8) <= 1, 'launcher column spacing does not match the current grid reference')
          assert(status.rendererSmoke.recentCollapsedHeight <= status.rendererSmoke.recentFirstRowHeight + 1, 'recent list does not default to one row')
          assert(status.rendererSmoke.recentScrollHeight > status.rendererSmoke.recentCollapsedHeight, 'recent overflow content was not clipped')
          assert(reducedMotion || status.rendererSmoke.recentHeightTransitionSmooth, 'recent list does not use a smooth height transition')
          assert(status.rendererSmoke.recentExpanded, 'recent list did not expand after clicking the toggle')
          assert(status.rendererSmoke.recentExpandedHeight > status.rendererSmoke.recentCollapsedHeight, 'expanded recent list height did not increase')
          // 展开高度封顶三行：内容不超过三行时应完整显示，超过时按整行裁剪并在网格内滚动。
          // 12 条记录在 8 列下正好两行，故此处仍应完整显示。
          assert(Math.abs(status.rendererSmoke.recentExpandedHeight - status.rendererSmoke.recentExpandedScrollHeight) <= 1, 'expanded recent list does not show all items within the three-row cap')
          assert(status.rendererSmoke.recentExpandedHeight <= status.rendererSmoke.recentFirstRowHeight * 3 + 20 + 1, 'expanded recent list exceeds the three-row cap')
          assert(status.rendererSmoke.recentCollapseText === '收起最近使用', 'recent toggle did not change its accessible name after expanding')
          assert(status.rendererSmoke.recentCollapsedAfterToggle, 'recent list did not collapse after the second toggle')
          assert(status.localDataSmoke === true, 'local data smoke did not pass')
          resolvePromise()
        } catch (error) {
          rejectPromise(error)
        }
      })
      child.stderr.on('data', (chunk) => { output += chunk.toString() })
      child.on('error', rejectPromise)
      child.on('exit', (code) => {
        if (!output.includes('TOOLZEN_SMOKE_STATUS')) rejectPromise(new Error('desktop exited before smoke status, code=' + code + ', output=' + output))
      })
    })
    console.log('smoke-desktop: ok')
  } finally {
    clearTimeout(timer)
    cleanup(child)
    cleanupSmokeData()
  }
}

/**
 * Stop the spawned desktop smoke app and its child processes.
 */
function cleanup(child) {
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else if (child.pid) {
    child.kill('SIGKILL')
  }
  child.unref()
}

/**
 * Remove temporary desktop smoke data files.
 */
function cleanupSmokeData() {
  rmSync(smokeDataDir, { recursive: true, force: true })
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
