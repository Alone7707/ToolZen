import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 官网要用的应用截图。
 *
 * 与 shot-developer-panel.mjs 同一套路：不挂 preload，渲染层拿不到 window.toolzen，
 * 自动退回 browserMock，整个页面脱离主进程独立跑起来。区别是这批图不是取证，是**产品图**——
 * 会被拷进 server/admin-frontend/site-public/ 直接发给访客，所以：
 *
 *   - 深浅两套都要，官网的截图都跟主题走（见 site/components/ThemedShot.vue）；
 *   - 每张图前面都跟一条 assert。构图错了的图不会报错，只会安安静静上线一张空白截图，
 *     所以宁可让脚本挂掉。
 *
 * **不拍取色面板插件**：utils/screenEyeDropper.ts 在 browserMock 环境下会把 window.EyeDropper
 * 换成 ScreenEyeDropper，而 browserMock.pickScreenColor 又反过来 new window.EyeDropper()，
 * 两者互相调用形成无限异步递归，渲染进程 100% CPU，capturePage 抓不到稳定帧。
 */

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

/**
 * 窗口尺寸必须与真实主窗口一致，否则截出来的是用户永远见不到的布局。
 *
 * `main/index.ts:4658` 建主窗口用的是 `860 × 580` 且 `resizable: false`——宽度是死的，
 * 用户拖不开。之前按 1280 拍过一轮，插件商店的卡片网格排得比真实产品宽一截、
 * 平台推荐轮播也被拉变形，等于拿用户永远见不到的布局去做宣传图。
 * 现有的首屏图 `product-light.png` 是 1289px 宽、DPR 1.5，换算回去正好 859 CSS px，
 * 也是按这个宽度拍的。
 */
const WINDOW_WIDTH = 860
/** `main/index.ts:260` 的 mainWindowMaximumHeight：自适应高度的硬上限。 */
const MAX_HEIGHT = 720
/** `App.vue:305` 的 adaptiveWindowMinimumHeight。 */
const MIN_HEIGHT = 140
/** `App.vue:307` 的 settingsWindowMinimumHeight：插件商店（与个人中心）是固定高度，不跟内容走。 */
const STORE_HEIGHT = 580
/** `App.vue:309` 的 pluginWindowHeight：插件页同样固定。 */
const PLUGIN_HEIGHT = 640

/** 让渲染层完成一次绘制。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 条件不成立就让整个脚本挂掉。产品图不能靠人眼兜底。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/**
 * 劫持 `window.toolzen.resizeWindowHeight`，把渲染层想要的窗口高度记下来。
 *
 * 真实运行时高度是渲染层量完内容后通过 IPC 请求、主进程改窗口边界的（`App.vue:2103`
 * 的 `syncAdaptiveWindowHeight`：启动器是 `标题栏 + 内容`，插件商店固定 580，插件页固定 640）。
 * 这里没有主进程参与，browserMock 那个实现（`browserMock.ts:950`）只是把 height 原样返回，
 * 窗口不会动，于是内容底下会留一大片空白。把请求值截下来自己 `setContentSize`，
 * 截出来的高度就与用户看到的一致。
 *
 * 每次 reload 之后都要重新装。记的是**一整串**而不是最后一个值：`scheduleAdaptiveWindowHeight`
 * 带 80ms 防抖，一次交互可能补发好几轮，只看末值分不清「渲染层没请求过我要的高度」和
 * 「请求过但又被后一轮盖掉了」——而这两种情况要改的地方完全不同。
 */
async function trackHeight(window) {
  await window.webContents.executeJavaScript(`(() => {
    const original = window.toolzen.resizeWindowHeight
    window.__shotHeights = []
    window.toolzen.resizeWindowHeight = async (payload) => {
      window.__shotHeights.push(Math.round(payload.height))
      return original(payload)
    }
    return true
  })()`)
}

/**
 * 把窗口调到渲染层请求的高度。
 *
 * `expected` 是调用方按 `App.vue` 里的常量算出来的定高（商店 580、插件页 640）。给了就用它，
 * 并断言渲染层真的请求过这个值——否则窗口会停在上一屏留下的高度上，截出来是一张被压扁的图，
 * 而这种图不会报错。不给则取末值，那是启动器按内容量出来的自适应高度。
 *
 * 跑两遍：改完高度渲染层可能因为可视区变化重新量一次，第二遍让它收敛。
 */
async function fitHeight(window, expected) {
  let applied = 0
  for (const _pass of [0, 1]) {
    const history = await readHeightRequests(window)
    assert(history.length > 0, '渲染层没有请求过窗口高度，trackHeight 是不是漏装了')
    const wanted = expected || history[history.length - 1]
    const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, wanted))
    if (height === applied) break
    window.setContentSize(WINDOW_WIDTH, height)
    applied = height
    await settle(500)
  }
  fittedHeight = applied
  return applied
}

let fittedHeight = 0
// fitHeight 最后落实的内容高度。capture 按它裁图。

/** 读一遍渲染层至今请求过的所有高度。 */
function readHeightRequests(window) {
  return window.webContents.executeJavaScript('window.__shotHeights || []')
}

/**
 * 等渲染层请求某个定高（商店 580、插件页 640）。
 *
 * 不能用固定 settle 顶过去：`scheduleAdaptiveWindowHeight`（`App.vue:2142`）是
 * `80ms 防抖 → nextTick → 连等两帧`，而这个窗口是 `show: false` + 软件合成，
 * 帧只在有动画/有人抓图时才产出，等帧那一步可能要拖很久。等到了才说明视图真的切过去了。
 */
async function waitHeightRequest(window, expected, label) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const history = await readHeightRequests(window)
    if (history.includes(expected)) return history
    // capturePage 会逼合成器出一帧，顺手把挂住的 requestAnimationFrame 唤醒。
    await window.capturePage()
    await settle(250)
  }
  const history = await readHeightRequests(window)
  assert(false, label + '始终没有请求 ' + expected + 'px，实际请求过：' + JSON.stringify(history))
}

/** 伪造一个已登录账号并指定主题。 */
function buildSetupScript(theme) {
  return `(async () => {
    const store = JSON.parse(localStorage.getItem('toolzen-browser-data') || '{}')
    store.currentUserId = 1
    store.currentUser = {
      id: 1,
      username: 'demo_user',
      nickname: '演示账号',
      email: 'demo@example.com',
      avatar: null,
      role: 'user',
      isDeveloper: false
    }
    store.settings = Object.assign({}, store.settings, { theme: ${JSON.stringify(theme)} })
    localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
    return true
  })()`
}

/**
 * 回到启动器形态（不带查询参数），顺便换主题。
 *
 * 主题写进 localStorage 之后必须重载：browserMock 只在模块初始化时读一次。
 */
async function loadLauncher(window, theme) {
  await window.loadFile(rendererIndex)
  await settle(1200)
  await window.webContents.executeJavaScript(buildSetupScript(theme))
  window.reload()
  await settle(1600)
  await trackHeight(window)
}

/** 往启动器搜索框里打字。用原生 value setter，否则 Vue 收不到变更。 */
async function typeSearch(window, keyword) {
  const typed = await window.webContents.executeJavaScript(`(async () => {
    const input = document.querySelector('.search-field input')
    if (!input) return false
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((done) => setTimeout(done, 900))
    return true
  })()`)
  assert(typed, '启动器里找不到搜索输入框 .search-field input')
  await settle(500)
}

/** 全局搜索结果的诊断：磁贴数不够多，截出来就是一张空荡荡的网格。 */
async function reportSearch(window, least) {
  const state = await window.webContents.executeJavaScript(`(() => ({
    tiles: Array.from(document.querySelectorAll('.icon-result-tile')).map((item) => item.getAttribute('title')),
    keyword: (document.querySelector('.search-field input') || {}).value || ''
  }))()`)
  console.log('全局搜索：', JSON.stringify(state))
  assert(state.tiles.length >= least, '搜「' + state.keyword + '」只出了 ' + state.tiles.length + ' 条，不够撑满一张图')
  return state
}

/** 打开插件商店。入口只有启动器标题栏那一颗按钮，且它在商店打开后就消失。 */
async function openStore(window) {
  const opened = await window.webContents.executeJavaScript(`(() => {
    const entry = document.querySelector('.titlebar-store-button')
    if (!entry) return false
    entry.click()
    return true
  })()`)
  assert(opened, '找不到插件商店入口 .titlebar-store-button（是否已不在启动器视图？）')
  await waitHeightRequest(window, STORE_HEIGHT, '打开插件商店后，')
  await settle(600)
}

/** 切到商店侧栏的某个视图（发现 / 全部插件 / 已安装）。 */
async function openStoreNav(window, label) {
  const opened = await window.webContents.executeJavaScript(`(() => {
    const item = Array.from(document.querySelectorAll('.plugin-store-nav-item'))
      .find((node) => (node.textContent || '').includes(${JSON.stringify(label)}))
    if (!item) return false
    item.click()
    return true
  })()`)
  assert(opened, '商店侧栏里没有「' + label + '」这一项')
  await settle(700)
}

/** 商店列表的诊断：browserMock 的目录恒为 4 条，其中 2 条带平台推荐。 */
async function reportStore(window) {
  const state = await window.webContents.executeJavaScript(`(() => ({
    page: document.querySelector('.plugin-store-page') !== null,
    cards: Array.from(document.querySelectorAll('.plugin-store-card.horizontal'))
      .map((card) => ((card.querySelector('.plugin-store-card-title') || {}).textContent || '').trim()),
    featured: document.querySelectorAll('.plugin-store-featured-card').length,
    chips: Array.from(document.querySelectorAll('.plugin-store-chip')).map((item) => (item.textContent || '').trim()),
    sorts: Array.from(document.querySelectorAll('.plugin-store-sort-tab')).map((item) => (item.textContent || '').trim()),
    empty: ((document.querySelector('.plugin-store-empty') || {}).textContent || '').trim()
  }))()`)
  console.log('插件商店：', JSON.stringify(state))
  assert(state.page, '插件商店根节点 .plugin-store-page 不存在')
  assert(state.cards.length === 4, '插件商店卡片数不是 4：' + JSON.stringify(state.cards))
  assert(!state.empty, '插件商店落在空态/错误态：' + state.empty)
  return state
}

/** 点开某张卡片的详情抽屉。抽屉是滑下来的，过渡 260~300ms。 */
async function openStoreDetail(window, title) {
  const opened = await window.webContents.executeJavaScript(`(() => {
    const card = Array.from(document.querySelectorAll('.plugin-store-card.horizontal'))
      .find((item) => ((item.querySelector('.plugin-store-card-title') || {}).textContent || '').includes(${JSON.stringify(title)}))
    if (!card) return false
    card.click()
    return true
  })()`)
  assert(opened, '商店里找不到标题含「' + title + '」的卡片')
  await settle(800)
}

/** 详情抽屉的诊断：功能 / 权限 / 剪贴板规则三块都得有内容，那是这张图要展示的东西。 */
async function reportStoreDetail(window) {
  const state = await window.webContents.executeJavaScript(`(() => {
    const shell = document.querySelector('.plugin-store-detail-shell')
    if (!shell) return { shell: false }
    return {
      shell: true,
      heading: ((shell.querySelector('h2') || {}).textContent || '').trim(),
      panels: Array.from(shell.querySelectorAll('.plugin-store-detail-panel-head strong'))
        .map((item) => (item.textContent || '').trim()),
      features: shell.querySelectorAll('.plugin-store-detail-list li').length,
      rules: shell.querySelectorAll('.plugin-store-rule-item').length,
      empties: Array.from(shell.querySelectorAll('.plugin-store-empty')).map((item) => (item.textContent || '').trim())
    }
  })()`)
  console.log('商店详情：', JSON.stringify(state))
  assert(state.shell, '详情抽屉 .plugin-store-detail-shell 没有出现')
  assert(state.panels.includes('包含功能'), '详情里没有「包含功能」面板：' + JSON.stringify(state.panels))
  // 功能点与剪贴板规则都得非空，否则这张图三块面板全是「暂无」，什么也说明不了。
  assert(state.features > 0, '详情抽屉的功能 / 权限列表是空的')
  assert(state.rules > 0, '详情抽屉里没有剪贴板识别规则')
  return state
}

/** 关掉详情抽屉与商店，回到启动器。Esc 在抽屉打开时只关抽屉，要按两次。 */
async function closeStore(window) {
  for (const _pass of [0, 1]) {
    await window.webContents.executeJavaScript(`(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return true
    })()`)
    await settle(600)
  }
  const back = await window.webContents.executeJavaScript(
    `document.querySelector('.plugin-store-page') === null && document.querySelector('.search-field input') !== null`
  )
  assert(back, 'Esc 没能退回启动器，后面的插件页截图会落在商店里')
}

/** 从搜索框真实进 JSON 插件，塞一段压缩 JSON 再点「格式化」。 */
async function openJsonPlugin(window) {
  await typeSearch(window, 'json')
  const entered = await window.webContents.executeJavaScript(`(() => {
    const tile = Array.from(document.querySelectorAll('.icon-result-tile'))
      .find((item) => (item.getAttribute('title') || '').includes('JSON'))
    if (!tile) return false
    tile.click()
    return true
  })()`)
  assert(entered, '搜索 json 没有命中 JSON 插件磁贴')
  // 进插件页要跑一段窗口高度动画，等它停下再操作。
  await waitHeightRequest(window, PLUGIN_HEIGHT, '进入插件页后，')
  await settle(600)

  const sample =
    '{"app":"ToolZen","version":"0.0.15","platforms":["win32","darwin","linux"],' +
    '"plugins":{"official":4,"community":0,"runtime":"vue"},' +
    '"shortcut":{"toggle":"Alt+Space","enabled":true}}'

  const filled = await window.webContents.executeJavaScript(`(async () => {
    const content = document.querySelector('.json-editor-host .cm-content')
    if (!content) return 'no-editor'
    content.focus()
    const selection = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(content)
    selection.removeAllRanges()
    selection.addRange(range)
    const data = new DataTransfer()
    data.setData('text/plain', ${JSON.stringify(sample)})
    content.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    await new Promise((done) => setTimeout(done, 400))
    const button = Array.from(document.querySelectorAll('button'))
      .find((item) => (item.textContent || '').trim() === '格式化')
    if (!button) return 'no-button'
    button.click()
    return 'ok'
  })()`)
  assert(filled === 'ok', 'JSON 插件里的操作失败：' + filled)
  await settle(700)
}

/** JSON 插件的诊断：格式化之后编辑器里该是缩进过的内容。 */
async function reportJsonPlugin(window) {
  const state = await window.webContents.executeJavaScript(`(() => {
    const host = document.querySelector('.json-editor-host')
    const lines = host ? Array.from(host.querySelectorAll('.cm-line')) : []
    const text = lines.map((line) => line.textContent).join('\\n')
    return {
      workspace: document.querySelector('.plugin-tool-workspace') !== null,
      lines: host ? host.querySelectorAll('.cm-lineNumbers .cm-gutterElement').length : 0,
      indented: text.indexOf('  "app"') >= 0
    }
  })()`)
  console.log('JSON 插件：', JSON.stringify(state))
  assert(state.workspace, '插件工作区 .plugin-tool-workspace 不存在')
  assert(state.indented, 'JSON 没有被缩进，格式化没生效')
  return state
}

/**
 * 把详情抽屉滚到某块面板的顶部。
 *
 * 不写死像素：面板高度取决于插件有几个功能点、几条规则，写死的偏移量换个插件就滚偏了。
 */
async function scrollDetailToPanel(window, label) {
  const top = await window.webContents.executeJavaScript(`(() => {
    const scroller = document.querySelector('.plugin-store-detail-body')
    if (!scroller) return -1
    const head = Array.from(scroller.querySelectorAll('.plugin-store-detail-panel-head strong'))
      .find((item) => (item.textContent || '').trim() === ${JSON.stringify(label)})
    if (!head) return -1
    const panel = head.closest('.plugin-store-detail-panel')
    // offsetTop 是相对定位父级的，滚动容器自己带 position: relative，直接用差值最稳。
    scroller.scrollTop = panel.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12
    return Math.round(scroller.scrollTop)
  })()`)
  assert(top >= 0, '详情抽屉里找不到叫「' + label + '」的面板')
  await settle(500)
  return top
}

/** 滚到规则那一段之后的诊断：剪贴板规则的「匹配 / 示例 / 行为」三行得真的进画面了。 */
async function reportDetailRules(window) {
  const state = await window.webContents.executeJavaScript(`(() => {
    const scroller = document.querySelector('.plugin-store-detail-body')
    const viewport = scroller.getBoundingClientRect()
    // 只算完整落在滚动视口里的：卡在边缘一半的行拍出来是被切断的。
    const inside = (element) => {
      const box = element.getBoundingClientRect()
      return box.top >= viewport.top - 1 && box.bottom <= viewport.bottom + 1
    }
    return {
      visiblePanels: Array.from(scroller.querySelectorAll('.plugin-store-detail-panel-head strong'))
        .filter(inside)
        .map((item) => (item.textContent || '').trim()),
      visibleRuleRows: Array.from(scroller.querySelectorAll('.plugin-store-rule-kv')).filter(inside).length,
      ruleRows: scroller.querySelectorAll('.plugin-store-rule-kv').length,
      scrollTop: Math.round(scroller.scrollTop)
    }
  })()`)
  console.log('详情规则段：', JSON.stringify(state))
  assert(
    state.visiblePanels.includes('剪贴板自动识别规则'),
    '滚过之后「剪贴板自动识别规则」还是不在画面里：' + JSON.stringify(state.visiblePanels)
  )
  assert(state.visibleRuleRows >= 3, '画面里完整可见的规则行只有 ' + state.visibleRuleRows + ' 行')
  return state
}

let previousShot = null
// 上一张写盘的图。用来挡住「抓到旧帧」：这个脚本里任意相邻两张都是不同画面。

/**
 * 抓一张稳定的新帧。
 *
 * `show: false` 的窗口里合成器不会自己出帧：没有动画在跑时 requestAnimationFrame 会一直挂着，
 * capturePage 拿回来的是上一次画的那一屏。抽屉刚打开就抓图，抓到的是抽屉后面的商店列表——
 * DOM 查得到抽屉、断言全过、图是错的。所以这里主动逼帧，并要求：
 *
 *   1. 连续两次抓到的字节完全一样（画面已经停下，不是过渡中间帧）；
 *   2. 与上一张写盘的图不同（确实是新画面，不是旧帧）。
 */
async function capture(window, name) {
  assert(fittedHeight > 0, '截图前没有跑过 fitHeight，裁剪高度是未知的：' + name)
  // 先让 CSS 过渡跑完（抽屉 260~300ms、窗口高度最长 600ms）。
  await settle(400)
  let previousFrame = null
  for (let attempt = 0; attempt < 16; attempt += 1) {
    // invalidate 让渲染层重画，capturePage 逼合成器提交一帧——
    // 顺带把挂住的 requestAnimationFrame 唤醒（见 waitHeightRequest）。
    window.webContents.invalidate()
    await settle(200)
    // 显式给裁剪范围而不是抓整窗：同一个视图在浅色/深色两轮里，
    // Windows 按 175% 缩放换算窗口边界会差出 1 个物理像素（实测浅色 1017、深色 1015），
    // 官网上这两张要共用同一组 width / height，尺寸必须一模一样。
    const image = await window.capturePage({ x: 0, y: 0, width: WINDOW_WIDTH, height: fittedHeight })
    if (image.isEmpty()) continue
    const frame = image.toPNG()
    if (previousFrame && frame.equals(previousFrame)) {
      assert(
        previousShot === null || !frame.equals(previousShot),
        '抓到的还是上一张图的帧：' + name
      )
      const file = join(shotDir, name + '.png')
      writeFileSync(file, frame)
      previousShot = frame
      // 官网要发给每个访客，体积得报出来。超过 500KB 就该把窗口调小重拍。
      console.log('已截图 ' + name + '（' + Math.round(frame.length / 1024) + ' KB）')
      return
    }
    previousFrame = frame
  }
  throw new Error('画面一直没停下来，抓不到稳定帧：' + name)
}

async function run() {
  mkdirSync(shotDir, { recursive: true })

  const window = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: MAX_HEIGHT,
    show: false,
    // 与真实主窗口一致：无边框 + 透明。圆角是 CSS 画的（main/index.ts 用的是
    // roundedCorners: false），透明背景能让 capturePage 把圆角外面留成 alpha，
    // 官网深浅两套底色都贴得上，不会露出一圈白角。
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })
  // 截图窗口。不挂 preload，渲染层走 browserMock。

  window.webContents.on('console-message', (_event, _level, message) => console.log('[page] ' + message))
  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  console.log('加载 ' + rendererIndex)

  for (const theme of ['light', 'dark']) {
    console.log('===== 主题 ' + theme + ' =====')
    await loadLauncher(window, theme)

    // 图名就是官网上的文件名，跑完直接拷进 server/admin-frontend/site-public/。
    // 下面每一处「试过但没要」都记着原因，省得下次重新试一遍。

    // ① 全局搜索。关键词取「编」：出 19 条，清一色是「编码助手」这一个插件暴露出来的命令
    // （Base64 / URL / Unicode / HTML 实体 / 各种摘要），最能说明「装一个插件等于多一串可直接搜的命令」。
    // 试过「code」：会混进本地应用 Visual Studio Code，故事更全，但 browserMock 给本地应用配的
    // 是一个通用占位图标（browserMock.ts:831 的 previewApplicationIcon），不是真的 VS Code 徽标——
    // 拿去当宣传图属于图文不符，弃。
    await typeSearch(window, '编')
    await reportSearch(window, 6)
    await fitHeight(window)
    await capture(window, 'launcher-search-' + theme)

    // ② 插件商店。先清空搜索框，否则商店的进入动画会带着搜索结果一起过渡。
    // 商店固定 580 高（App.vue:307 settingsWindowMinimumHeight），内部自己滚。
    await typeSearch(window, '')
    await openStore(window)
    await reportStore(window)
    await fitHeight(window, STORE_HEIGHT)

    // 拍侧栏的「全部插件」视图：没有平台推荐轮播，四张卡片从容器顶部排起，2×2 一屏正好。
    // 试过「发现」页：轮播的第二张卡是故意露出一角的，截图上看着像渲染坏了，而且是全批里最大的一张；
    // 也试过「发现」页滚到底——四张卡都在，但第一排被顶部的分类栏切掉半截。都弃。
    await openStoreNav(window, '全部插件')
    await reportStore(window)
    await capture(window, 'plugin-store-' + theme)

    // ③ 商店详情抽屉。挑 JSON 而不是编码助手：browserMock 里编码助手那条是占位数据
    // （features / clipboardRules 都是空数组），抽屉里三块面板全是「暂无」；JSON 那条
    // 功能、权限、剪贴板规则齐全，且与下面那张运行形态图是同一个插件，故事连得上。
    await openStoreNav(window, '发现')
    await openStoreDetail(window, 'JSON')
    await reportStoreDetail(window)
    await capture(window, 'plugin-detail-' + theme)

    // 抽屉再往下滚到「剪贴板自动识别规则」。这一段自带「匹配 / 示例 / 行为」三行，
    // 是全批里最能替官网解释「插件怎么被自动唤起」的一张，比首屏那一版露得多。
    await scrollDetailToPanel(window, '剪贴板自动识别规则')
    await reportDetailRules(window)
    await capture(window, 'plugin-clipboard-' + theme)

    // ④ JSON 插件运行中。插件自己那条标题栏 + 带行号的编辑器 + 底部操作条，
    // 是插件运行形态最好的一张。插件页固定 640 高（App.vue:309 pluginWindowHeight）。
    await closeStore(window)
    await openJsonPlugin(window)
    await reportJsonPlugin(window)
    await fitHeight(window, PLUGIN_HEIGHT)
    await capture(window, 'plugin-json-' + theme)
  }

  window.destroy()
  app.quit()
}

// 这台机器上 GPU 进程会反复退出（exit_code=34），合成器每次恢复都可能让 capturePage
// 抓到旧帧。截图窗口不在乎渲染性能，直接走软件合成换取稳定输出。
app.disableHardwareAcceleration()

app.whenReady().then(() => {
  run().catch((error) => {
    console.error(error)
    process.exitCode = 1
    app.quit()
  })
})
