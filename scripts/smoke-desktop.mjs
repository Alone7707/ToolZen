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
 * 挑出瓦片上所有往外扩的 box-shadow。
 * 列表排布下瓦片是 1fr 占满整行、首行顶着容器上沿，而 .recent-grid / .pinned-grid 为了
 * 收起展开的 max-height 过渡带着 overflow: hidden，外扩的选中环会被裁掉上、左、右三边，
 * 只剩下沿那一道；网格排布下瓦片四周有 gap，同一条规则看不出问题。所以这里要的不是
 * 「某条规则写对了」，而是「瓦片上一条外扩阴影都不许有」。
 * 这件事只能在样式表文本上做：打包态渲染层是 file:// 加载的，读 cssRules 会抛 SecurityError，
 * 在渲染层里遍历 document.styleSheets 永远只能挑出一个空数组。
 */
function readTileOutsetShadowSelectors() {
  const styleSource = readFileSync(resolve(process.cwd(), 'desktop-client', 'src', 'renderer', 'src', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ')
  // 渲染层样式表，注释先剥掉：注释里出现花括号会把下面的块匹配整段带偏。
  const splitTopLevel = (value) => {
    const parts = ['']
    // 拆出的分段。
    let depth = 0
    // 当前括号深度。
    for (const character of value) {
      if (character === '(') depth += 1
      if (character === ')') depth -= 1
      if (character === ',' && depth === 0) { parts.push(''); continue }
      parts[parts.length - 1] += character
    }
    return parts.map((part) => part.trim()).filter((part) => part.length > 0)
  }
  // 按顶层逗号拆分。不能直接 split(',')：color-mix(in srgb, …, transparent) 里的逗号会把
  // 一层阴影拆成三段，后两段自然不以 inset 开头，inset 的规则会被当成外扩的误报。
  const outsetSelectors = []
  // 声明了外扩阴影的选择器。
  let shadowRuleCount = 0
  // 瓦片自身声明了 box-shadow 的规则数，用作探针自检。
  // 只匹配最内层的声明块：选择器与声明里都不许再出现花括号，@media 这类外层包装自然被跳过。
  for (const block of styleSource.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = block[1].trim().replace(/\s+/g, ' ')
    // 规则选择器。
    // 主语必须是瓦片本身。.launcher-tile .tile-icon 那种落在子元素上的外扩阴影画在瓦片内部，
    // 不受容器裁切影响，按主语取每个逗号分段的最后一节来判。
    const targetsTile = splitTopLevel(selector).some((single) => /\.launcher-tile|\.icon-result-tile/.test(single.split(/[\s>+~]+/).filter((part) => part.length > 0).pop() || ''))
    if (!targetsTile) continue
    const declaration = block[2].match(/(?:^|;)\s*box-shadow\s*:\s*([^;]+)/)
    // 该规则里的 box-shadow 声明。
    if (!declaration) continue
    const shadow = declaration[1].trim().replace(/\s*!important$/, '')
    // 阴影值。
    if (shadow === 'none') continue
    shadowRuleCount += 1
    if (splitTopLevel(shadow).every((layer) => layer.startsWith('inset'))) continue
    outsetSelectors.push(selector)
  }
  return { outsetSelectors, shadowRuleCount }
}

/**
 * 读取列表排布的收起行数与展开行数上限。
 * 这两个数字决定「默认露几行、展开到几行」，冒烟拿它们跟实测行数对着量，
 * 免得改了常量却没人发现渲染层其实没跟上（或者反过来，行数被窗口高度悄悄夹掉）。
 */
function readLauncherListRowCounts() {
  const rendererSource = readFileSync(resolve(process.cwd(), 'desktop-client', 'src', 'renderer', 'src', 'App.vue'), 'utf8')
  // 渲染层源码。
  const collapsedMatch = rendererSource.match(/const collapsedLauncherListRows\s*=\s*(\d+)/)
  // 收起行数常量。
  const expandedMatch = rendererSource.match(/const maxExpandedLauncherListRows\s*=\s*(\d+)/)
  // 展开行数上限常量。
  assert(collapsedMatch, 'renderer collapsedLauncherListRows not found')
  assert(expandedMatch, 'renderer maxExpandedLauncherListRows not found')
  const collapsedRows = Number(collapsedMatch[1])
  // 收起行数。
  const maxExpandedRows = Number(expandedMatch[1])
  // 展开行数上限。
  assert(maxExpandedRows > collapsedRows, `maxExpandedLauncherListRows must exceed collapsedLauncherListRows: ${maxExpandedRows} vs ${collapsedRows}`)
  return { collapsedRows, maxExpandedRows }
}

/**
 * 读取列表排布收起态的 CSS 回退高度。
 * 运行时 syncLauncherGridHeight 会按实测行高写内联 max-height，但首帧（JS 还没量）
 * 用的是样式表里这个值；它跟收起行数脱钩时，界面会在首帧与首次同步之间抖一下。
 */
function readLauncherListCollapsedFallback() {
  const styleSource = readFileSync(resolve(process.cwd(), 'desktop-client', 'src', 'renderer', 'src', 'style.css'), 'utf8')
  // 渲染层样式表。
  const match = styleSource.match(/\.recent-grid\.tile-grid-list,\s*\.pinned-grid\.tile-grid-list\s*\{\s*max-height:\s*(\d+)px/)
  // 列表排布收起高度回退值。
  assert(match, 'stylesheet .tile-grid-list collapsed max-height not found')
  return Number(match[1])
}

/**
 * 读取悬浮球 logo 占圆比例常量。
 * 这个百分比只有在图标满幅无透明边时才等于实际留白，冒烟拿它跟主进程实测的覆盖率对着量。
 */
function readFloatBallLogoRatio() {
  const mainSource = readFileSync(resolve(process.cwd(), 'desktop-client', 'src', 'main', 'index.ts'), 'utf8')
  // 主进程源码。
  const match = mainSource.match(/const FLOAT_BALL_LOGO_RATIO\s*=\s*([\d.]+)/)
  // 悬浮球 logo 比例常量。
  assert(match, 'main process FLOAT_BALL_LOGO_RATIO not found')
  return Number(match[1])
}

/**
 * 读取打包配置里的 appId。
 * NSIS 安装器把它当作 AppUserModelID 写进快捷方式，任务栏按钮就靠这个 ID 找那份快捷方式取图标。
 */
function readPackagedApplicationId() {
  const manifest = JSON.parse(readFileSync(resolve(process.cwd(), 'desktop-client', 'package.json'), 'utf8'))
  // 桌面端打包清单。
  assert(typeof manifest.build?.appId === 'string' && manifest.build.appId.length > 0, 'desktop package.json does not declare build.appId')
  return manifest.build.appId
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
  const packagedApplicationId = readPackagedApplicationId()
  // 安装器写进快捷方式的 AppUserModelID。
  const floatBallLogoRatio = readFloatBallLogoRatio()
  // 样式表里写的 logo 占圆比例。
  const launcherListRowCounts = readLauncherListRowCounts()
  // 列表排布的收起行数与展开行数上限。
  const launcherListCollapsedFallback = readLauncherListCollapsedFallback()
  // 列表排布收起态的 CSS 首帧回退高度。
  const tileShadows = readTileOutsetShadowSelectors()
  // 瓦片上的 box-shadow 声明统计。
  writeFileSync(smokeDataPath, JSON.stringify({ users: [smokeInitialUser], currentUserId: smokeInitialUser.id, recentLaunchers: smokeRecentLaunchers, settings: smokeInitialSettings }, null, 2), 'utf8')
  // 服务端地址指到一个连不上的端口。打包态 resolveDefaultApiBaseUrl 取的是 prodApiBaseUrl
  // （https://toolzen.top），上面那个假 serverToken 打过去会拿到 401，而 requestServer 对
  // 「带了令牌还被拒」的反应是 clearExpiredServerSession()——会话当场清空，登录态又没了。
  // 连不上则走另一条路径（fetch 抛错 → 「无法连接服务端」），不动会话。顺带也不再让每趟冒烟
  // 都往生产服务端发真实请求。
  const child = spawn(exePath, [], {
    cwd: process.cwd(),
    // 隔离目录走 TOOLZEN_USER_DATA_PATH：主进程会 app.setPath 盖掉 Chromium 的 --user-data-dir，
    // 传那个开关等于没传，读写的是用户真实那份 userData。
    env: { ...process.env, TOOLZEN_SMOKE: '1', TOOLZEN_SMOKE_LOCAL_DATA: '1', TOOLZEN_SMOKE_UPDATE_AVAILABLE: '1', TOOLZEN_SMOKE_SHORTCUT: process.env.SMOKE_DESKTOP_SHORTCUT || 'CommandOrControl+Alt+Shift+F12', TOOLZEN_DATA_PATH: smokeDataPath, TOOLZEN_USER_DATA_PATH: smokeUserDataDir, TOOLZEN_API_BASE_URL: 'http://127.0.0.1:1' },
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
          // 任务栏分组身份。主进程报的 ID 跟安装器写进快捷方式的 appId 不一致时，shell 找不到
          // 对应快捷方式，就把进程单独归一组、图标退回宿主 exe——开发态下就是 electron.exe 那个原子标。
          // 两处各写一份字符串，这条把它们钉在一起。
          if (process.platform === 'win32') assert(status.appUserModelId === packagedApplicationId, 'main process AppUserModelID drifted from the installer appId, so the taskbar falls back to the host exe icon: ' + JSON.stringify({ reported: status.appUserModelId, appId: packagedApplicationId }))
          // 应用图标在打包运行时真解出来了。托盘图标、独立窗口和任务栏按钮共用这一份资源，
          // 漏进 files 白名单或者导出成 Electron 解不了的格式时它是 0×0，界面上只是静悄悄地
          // 退回宿主 exe 的图标。
          assert(status.applicationIconSize?.width >= 16 && status.applicationIconSize?.height >= 16, 'packaged runtime could not decode the application icon, so the tray and taskbar fall back to the host exe icon: ' + JSON.stringify(status.applicationIconSize))
          // 两种拼法都算过：录制走的是键盘事件，buildShortcutFromEvent 按平台实键拼（ctrlKey → 'Control'，
          // meta 在非 mac 上拼 'Super'），所以渲染层烟测录完 Ctrl+Space 存下的是 'Control+Space'——
          // 在 Windows 上它就是 Ctrl+Space。'CommandOrControl+Space' 是没录制过时的平台默认值。
          assert(status.configuredShortcut === 'CommandOrControl+Space' || status.configuredShortcut === 'Control+Space', 'default shortcut is not Ctrl+Space: ' + JSON.stringify(status.configuredShortcut))
          assert(status.windowToggleSmoke === true, 'shortcut action did not toggle the window visibility')
          assert(status.shortcutClipboardSearchSmoke === true, 'shortcut recall did not auto-search only recognized clipboard content')
          assert(status.shortcutClipboardImageHintSmoke?.passed === true, 'shortcut recall with a clipboard image did not show the loading hint before the image landed: ' + JSON.stringify(status.shortcutClipboardImageHintSmoke))
          assert(status.pluginActiveWindowSmoke?.passed === true, 'plugin api isWindowActive did not report the calling window state: ' + JSON.stringify(status.pluginActiveWindowSmoke))
          assert(status.pluginShortcutSmoke?.passed === true, 'plugin api did not register, dispatch and release global shortcuts correctly: ' + JSON.stringify(status.pluginShortcutSmoke))
          assert(status.pluginFileApiSmoke?.passed === true, 'plugin file api (parse, grant, scan, rename) did not behave as specified: ' + JSON.stringify(status.pluginFileApiSmoke))
          assert(status.hostScreenCaptureSmoke?.passed === true, 'host screen capture api (sources, file write guard, media status, session hold, bare F-keys) did not behave as specified: ' + JSON.stringify(status.hostScreenCaptureSmoke))
          assert(status.pluginFloatWindowSmoke?.passed === true, 'plugin float window (topmost / transparent / no-taskbar / content-protection / drag / resize / message routing / close) did not behave as specified: ' + JSON.stringify(status.pluginFloatWindowSmoke))
          assert(status.colorPickerShortcutSmoke?.passed === true, 'color panel shortcut did not register, yield to the recorder or release correctly: ' + JSON.stringify(status.colorPickerShortcutSmoke))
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
          // logo 占可见圆的比例，图标自带的透明边也算进去了。样式表里的百分比只有在图标满幅时
          // 才等于实际留白：重新导出图标很容易带回一圈透明边，两层留白一乘，白圈会悄悄变厚一圈
          // 而样式表一个字都没改。所以这里量的是「实测覆盖率有没有掉出常量的 4%」。
          assert(status.floatBallSmoke?.logoCoverage >= floatBallLogoRatio * 0.96, 'float ball icon carries a transparent margin, so the white ring is thicker than the stylesheet says: ' + JSON.stringify({ logoCoverage: status.floatBallSmoke?.logoCoverage, styleRatio: floatBallLogoRatio }))
          assert(status.floatBallSmoke?.dotVisible === true, 'float ball did not light the update dot even though an update was seeded: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.hoverFits === true, 'float ball hover scale and shadow spill outside the window, so the circle gets clipped into an octagon: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.hiddenBeforeClick === true, 'main window was already visible, so the float ball click probe ran vacuously: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.clickShownWindow === true, 'float ball single click did not summon the main window: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.offscreenClamped === true, 'float ball can be dragged outside the work area, where it can never be clicked back: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.snappedToEdge === true, 'float ball did not snap to the screen edge: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.menuFocusHandoff === true, 'float ball did not borrow focus while its context menu was open, so clicking outside the app never dismisses the menu: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.menuKeepsTaskbarClean === true, 'float ball context menu did not re-drop its taskbar button, so borrowing focus leaves a stray taskbar icon behind: ' + JSON.stringify(status.floatBallSmoke))
          assert(status.floatBallSmoke?.floatBallTypeIsSticky === true, 'float ball window type is not the one that sets a persistent WS_EX_TOOLWINDOW style bit, so the shell re-adds a taskbar button whenever the ball borrows focus: ' + JSON.stringify(status.floatBallSmoke))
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
          assert(status.rendererSmoke.adaptiveWindowHeight >= windowHeightRange.minimum && status.rendererSmoke.adaptiveWindowHeight < status.rendererSmoke.settingsWindowHeight, 'main window height did not adapt after closing settings: ' + JSON.stringify({ adaptiveWindowHeight: status.rendererSmoke.adaptiveWindowHeight, settingsWindowHeight: status.rendererSmoke.settingsWindowHeight, minimum: windowHeightRange.minimum }))
          assert(status.rendererSmoke.launcherSearchFocusRestored, 'closing the personal center did not hand focus back to the search box, so the user has to click it before typing again')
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
          // 主界面瓦片图标由 48px 收一号到 44px（瓦片本身仍是 95px，行高不变）。
          assert(Math.abs(status.rendererSmoke.recentIconWidth - 44) <= 1, 'launcher icon width does not match the compact reference size')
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
          // 应用列表样式切换。默认仍是图标网格，切到列表后网格降为单列、瓦片变成一行一个的横向条目。
          assert(status.rendererSmoke.launcherLayoutSelectPresent, 'settings page does not offer the launcher layout selector')
          assert(status.rendererSmoke.launcherLayoutDefaultsToGrid, 'launcher layout does not default to the icon grid')
          assert(status.rendererSmoke.gridLayoutColumnCount > 1, 'default launcher layout is not a multi-column grid: ' + status.rendererSmoke.gridLayoutColumnCount)
          assert(status.rendererSmoke.gridLayoutRowHeight > 60, 'default launcher layout lost its tall icon tiles: ' + status.rendererSmoke.gridLayoutRowHeight)
          assert(status.rendererSmoke.listLayoutApplied, 'switching to the list layout did not tag the grid and its tiles')
          assert(status.rendererSmoke.listLayoutColumnCount === 1, 'list layout is not a single column: ' + status.rendererSmoke.listLayoutColumnCount)
          // 行高由 .tile-list-item 的 min-height: 46px 钉住（图标 30 + 内边距 8×2）。瓦片带
          // overflow: hidden，作为网格项的自动最小尺寸是 0，不钉的话行轨道会跟着容器 max-height
          // 一起塌到十几像素——这条就是那个塌陷的回归。
          assert(Math.abs(status.rendererSmoke.listLayoutRowHeight - 46) <= 1, 'list layout row height does not match the compact reference size: ' + status.rendererSmoke.listLayoutRowHeight)
          assert(status.rendererSmoke.listLayoutRowHeight < status.rendererSmoke.gridLayoutRowHeight, 'list layout rows are not shorter than the grid tiles')
          assert(status.rendererSmoke.listLayoutGridWidth > 0 && status.rendererSmoke.listLayoutRowWidth >= status.rendererSmoke.listLayoutGridWidth - 8, 'list layout rows do not span the full grid width: ' + JSON.stringify({ rowWidth: status.rendererSmoke.listLayoutRowWidth, gridWidth: status.rendererSmoke.listLayoutGridWidth }))
          assert(status.rendererSmoke.listLayoutIconLeftOfLabel, 'list layout does not place the icon to the left of the title')
          // 列表行右半边要有内容：本机应用是可执行文件路径，插件/历史没有路径就退回描述。
          // 冒烟种的最近使用全是插件记录（description = 'Desktop smoke recent launcher'），
          // 所以这里量到的是退回那一支；两支取的是同一个字段，应用记录存进去的 description
          // 本来就是 item.path。
          assert(status.rendererSmoke.listLayoutDetailText.length > 0, 'list layout rows show nothing on the right, so the row is still mostly empty')
          assert(status.rendererSmoke.listLayoutDetailRightOfLabel, 'the list layout detail text is not laid out to the right of the title: ' + JSON.stringify({ text: status.rendererSmoke.listLayoutDetailText }))
          // 还要真贴住右边缘（12px 内边距以内）。只判「在标题右边」的话，它紧跟标题、
          // 右侧照旧空着一大片也能通过——而那正是这次要改掉的样子。
          assert(status.rendererSmoke.listLayoutDetailRightInset >= 0 && status.rendererSmoke.listLayoutDetailRightInset <= 16, 'the list layout detail text does not reach the right edge of the row: ' + JSON.stringify({ inset: status.rendererSmoke.listLayoutDetailRightInset }))
          // 列表排布收起露 5 行、展开露 10 行，余下的交给网格自己滚动。行数是按实测高度反推的：
          // 图标网格一行 95px，列表一行只有 46px，收起同样只露一行就只剩一个条目，
          // 展开也按网格那 3 行算的话跟没展开差不多——所以列表有自己的一套行数。
          // 塌行的老毛病也在这里露出来：瓦片带 overflow: hidden，作为网格项的自动最小尺寸是 0，
          // 行轨道量不到内容高度时收起高度会掉到十几像素，行数直接算成 0。
          assert(status.rendererSmoke.listLayoutCollapsedRows === launcherListRowCounts.collapsedRows, 'list layout does not collapse to the configured row count: ' + JSON.stringify({ measuredRows: status.rendererSmoke.listLayoutCollapsedRows, expectedRows: launcherListRowCounts.collapsedRows, collapsedHeight: status.rendererSmoke.listLayoutCollapsedHeight, rowHeight: status.rendererSmoke.listLayoutRowHeight }))
          // 首帧回退值要跟收起行数算得出来的高度一致，否则 JS 量出来之前会先露出别的行数再跳一下。
          assert(Math.abs(launcherListCollapsedFallback - (Math.ceil(status.rendererSmoke.listLayoutRowHeight) * launcherListRowCounts.collapsedRows + status.rendererSmoke.listLayoutRowGap * (launcherListRowCounts.collapsedRows - 1))) <= 1, 'stylesheet collapsed fallback height drifted from the configured row count: ' + JSON.stringify({ fallback: launcherListCollapsedFallback, rows: launcherListRowCounts.collapsedRows, rowHeight: status.rendererSmoke.listLayoutRowHeight, rowGap: status.rendererSmoke.listLayoutRowGap }))
          // 下面三条的自检：种子 12 项、收起 5 行，展开按钮必须仍在，不然点不到，
          // 展开高度与可滚动两条都会在「什么都没发生」的前提下变成废话。
          assert(status.rendererSmoke.listLayoutToggleVisible, 'the list layout hid the expand button, so the expanded-height assertions ran vacuously')
          assert(status.rendererSmoke.listLayoutExpandedRows === launcherListRowCounts.maxExpandedRows, 'list layout does not expand to the configured row count: ' + JSON.stringify({ measuredRows: status.rendererSmoke.listLayoutExpandedRows, expectedRows: launcherListRowCounts.maxExpandedRows, expandedHeight: status.rendererSmoke.listLayoutExpandedHeight, rowHeight: status.rendererSmoke.listLayoutRowHeight }))
          assert(status.rendererSmoke.listLayoutExpandedScrollHeight > status.rendererSmoke.listLayoutExpandedHeight + 1, 'the list layout probe fed fewer launchers than the expanded row cap, so the scroll assertion ran vacuously: ' + JSON.stringify({ scrollHeight: status.rendererSmoke.listLayoutExpandedScrollHeight, expandedHeight: status.rendererSmoke.listLayoutExpandedHeight }))
          assert(status.rendererSmoke.listLayoutScrollableWhenExpanded, 'list layout stops at the expanded row cap without letting the grid scroll, so the remaining launchers are unreachable')
          // 滚动条必须看得见。能滚不等于看得出能滚：样式表里那条为图标网格准备的「隐藏滚动条」
          // 规则（8 列 1fr 会因为那 6px 整体重排）会顺手盖住列表排布，滚轮照样能滚，但界面上
          // 没有任何提示，看着就是「到第 10 行就没有了」。量的是滚动条实际吃掉的宽度。
          assert(status.rendererSmoke.listLayoutScrollbarGutter > 0, 'the expanded list grid scrolls without showing a scrollbar, so nothing hints that more launchers follow: ' + JSON.stringify({ gutter: status.rendererSmoke.listLayoutScrollbarGutter }))
          assert(status.rendererSmoke.layoutRestoredToGrid, 'switching back to the icon grid left the list layout in place')
          // 那段路径是列表排布独有的：网格瓦片只有 95×95，图标下面就一行标题，多塞一段
          // 要么把行顶高、要么盖住标题。这条守住「默认排布一个字都没多」。
          assert(status.rendererSmoke.gridLayoutDetailAbsent, 'the icon grid layout also renders the list-only path text, which does not fit a 95px tile')
          // 瓦片上不许有往外扩的 box-shadow：列表排布下它会被 overflow: hidden 的容器裁掉上、左、右
          // 三边，只剩下沿一道（就是「hover 边框被容器挡住」）。第一条是探针自检——样式表里瓦片
          // 本来就有几条 inset 阴影（选中环、focus 环），一条都数不到就是选择器或正则没对上，
          // 后一条会在空数组上白白通过。
          assert(tileShadows.shadowRuleCount > 0, 'the tile box-shadow scan matched no rule at all, so the outset-ring assertion ran vacuously')
          assert(tileShadows.outsetSelectors.length === 0, 'launcher tiles carry an outward box-shadow that the overflow-hidden grid clips on three sides: ' + JSON.stringify(tileShadows.outsetSelectors))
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
