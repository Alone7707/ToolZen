import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 「旧客户端兼容」这条线的三处界面取证。
 *
 * 这三处都是为「跑不动新插件的旧版本用户」加的，而它们的共同风险是**只有文案和配色、
 * 没有逻辑**——typecheck 一定过，构建一定过，但它们到底长什么样、会不会把旁边的元素挤变形，
 * 只有渲染出来才看得见。所以这里只截图不断言（布局好不好看没法写成 assert），产出交给人眼过一遍。
 *
 * 三张：
 *  1. 插件版本闸的提示页（用户被拦下时看到的那一屏）；
 *  2. 商店卡片上的「需更新客户端」徽标 + 详情页的说明条；
 *  3. 设置页的「必须升级」提示条。
 *
 * 不加载 preload，渲染层因此拿不到 window.toolzen，会自动退回 browserMock——
 * 于是整个页面能脱离主进程独立跑起来，正好够用来看排版。
 * 商店那条不兼容样本就写在 browserMock 里（见 browserMock.ts 的 screen_recorder）。
 *
 * 跑法：pnpm run shot:legacy-compat
 */

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

/** 让渲染层完成一次绘制。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * 写登录态与主题。
 *
 * 商店页要登录才拉目录，所以必须伪造一个已登录账号；browserMock 只在模块初始化时读一次
 * localStorage，所以写完得 reload 才生效。
 */
function buildSetupScript(theme = 'light', options = {}) {
  const { upgradeRequired = false } = options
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
    // 「必须升级」提示由服务端判定，预览里靠这个显式开关演示（见 browserMock 的 checkUpdate）。
    if (${upgradeRequired}) localStorage.setItem('toolzen-preview-upgrade-required', '1')
    else localStorage.removeItem('toolzen-preview-upgrade-required')
    return true
  })()`
}

/**
 * 种一个「要求未来能力」的插件。
 *
 * 当前客户端的 HOST_API_LEVEL 是 2，真实要求 screen:capture 的插件会正常放行，
 * 所以反过来要一项**当前能力表里没登记**的名字（window:overlay），
 * 效果与「旧客户端遇到它那个年代还不存在的能力」等价。
 */
const seedIncompatiblePluginScript = `(() => {
  const store = JSON.parse(localStorage.getItem('toolzen-browser-data') || '{}')
  store.plugins = [{
    id: 9001,
    name: '屏幕录制',
    code: 'screen_recorder_shot',
    description: '录制屏幕与窗口',
    keywords: ['recorder'],
    enabled: true,
    pluginType: 'remote',
    entry: 'https://example.com/screen-recorder/index.js',
    version: '1.2.0',
    author: 'ToolZen Community',
    permissions: ['screen:capture'],
    requires: ['window:overlay'],
    optional: []
  }]
  localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
  return true
})()`

/** 加载主窗体并套用主题（可选打开升级预览开关）。 */
async function loadLauncherPage(window, theme, options = {}) {
  await window.loadFile(rendererIndex)
  await settle(1200)
  await window.webContents.executeJavaScript(buildSetupScript(theme, options))
  window.reload()
  await settle(1600)
}

/** 抓一张图。 */
async function capture(window, name) {
  /*
   * 抓图前强制刷一帧。
   *
   * capturePage 抓的是合成器里**当前已绘制**的那一帧，而 DOM 改完到真正上屏之间隔着一次合成。
   * 只 await 一个 setTimeout 是不够的——这台机器上 GPU 被禁用、走软件合成，滞后更明显，
   * 表现成「诊断读到的是新状态，截出来的还是旧画面」。这里等一次
   * requestAnimationFrame 再等一拍，确保要截的那一帧已经画上去了。
   */
  await window.webContents.executeJavaScript(`new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done(true)))
  })`)
  await settle(400)
  const image = await window.webContents.capturePage()
  const target = join(shotDir, `${name}.png`)
  writeFileSync(target, image.toPNG())
  console.log(`  📸 ${name}.png`)
}

/**
 * 读当前落在哪个视图。
 *
 * 截图与诊断对不上时，先看这一条：它区分「页面根本没切过去」与「切过去了但截到旧帧」。
 */
function readViewReport() {
  return `(() => {
    const pluginPage = document.querySelector('.plugin-page')
    const searchResults = document.querySelector('.search-results-panel')
    return {
      activeView: pluginPage ? 'plugins' : (searchResults ? 'search' : 'other'),
      hasPluginPage: Boolean(pluginPage),
      hasSearchResults: Boolean(searchResults),
      hasFrameBar: Boolean(document.querySelector('.plugin-frame-bar')),
      hasIncompatible: Boolean(document.querySelector('.remote-plugin-host-incompatible'))
    }
  })()`
}

/** 把一段诊断数据打出来，看图时好对账。 */
async function report(window, label, expression) {
  const value = await window.webContents.executeJavaScript(expression)
  console.log(`  · ${label}: ${JSON.stringify(value)}`)
  return value
}

/**
 * 从搜索框真实进一个插件。
 *
 * 走搜索这条真实入口而不是直接改状态：插件页的顶栏、过场遮罩、宿主容器都要真进一次才会到位。
 */
async function openPluginBySearch(window, keyword, tileText) {
  const entered = await window.webContents.executeJavaScript(`(async () => {
    const input = document.querySelector('.search-box input')
    if (!input) return { input: false }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((done) => setTimeout(done, 900))
    const tiles = Array.from(document.querySelectorAll('.icon-result-tile'))
    const target = tiles.find((item) => (item.getAttribute('title') || '').includes(${JSON.stringify(tileText)}))
    if (!target) return { input: true, tile: false, titles: tiles.map((item) => item.getAttribute('title')) }
    target.click()
    return { input: true, tile: true }
  })()`)
  if (!entered.input) throw new Error('主窗体里找不到搜索输入框')
  if (!entered.tile) throw new Error(`搜索 ${keyword} 没有命中 ${tileText}：` + JSON.stringify(entered))
  // 进插件页要跑一段窗口高度动画，等它停下再抓，不然截到的是中途那一帧。
  await settle(1600)
  return entered
}

/**
 * 读提示页的排版诊断。
 *
 * 重点看两件事：提示页有没有真的把内容居中撑开、以及更新按钮是不是可点的尺寸
 * （一个高度为 0 的按钮在截图里看不出来，但用户点不到）。
 */
function readIncompatibleReport() {
  return `(() => {
    const box = document.querySelector('.remote-plugin-host-incompatible')
    if (!box) return { present: false }
    const rect = box.getBoundingClientRect()
    const button = box.querySelector('.remote-plugin-host-update')
    const buttonRect = button ? button.getBoundingClientRect() : null
    const title = box.querySelector('.remote-plugin-host-incompatible-title')
    return {
      present: true,
      boxWidth: Math.round(rect.width),
      boxHeight: Math.round(rect.height),
      titleText: title ? title.textContent.trim() : '',
      titleWraps: title ? title.getBoundingClientRect().height > 30 : null,
      buttonWidth: buttonRect ? Math.round(buttonRect.width) : 0,
      buttonHeight: buttonRect ? Math.round(buttonRect.height) : 0
    }
  })()`
}

async function run() {
  mkdirSync(shotDir, { recursive: true })

  const window = new BrowserWindow({
    width: 860,
    height: 640,
    show: false,
    backgroundColor: '#ffffff'
  })
  // 取证窗口：与主窗体同尺寸（860x640），不显示但参与绘制。

  // ---- 1. 插件版本闸提示页 ----
  await loadLauncherPage(window, 'light')
  await window.webContents.executeJavaScript(seedIncompatiblePluginScript)
  window.reload()
  await settle(1800)

  await openPluginBySearch(window, '屏幕录制', '屏幕录制')
  await report(window, '视图', readViewReport())
  await report(window, '提示页', readIncompatibleReport())
  await capture(window, 'legacy-compat-gate-light')

  // 深色：警示色的对比度只能在这种底色下才看得出来。
  await loadLauncherPage(window, 'dark')
  await window.webContents.executeJavaScript(seedIncompatiblePluginScript)
  window.reload()
  await settle(1800)
  await openPluginBySearch(window, '屏幕录制', '屏幕录制')
  await capture(window, 'legacy-compat-gate-dark')

  // ---- 2. 商店卡片徽标 + 详情说明条 ----
  await loadLauncherPage(window, 'light')
  const openedStore = await window.webContents.executeJavaScript(`(async () => {
    // 商店入口是标题栏里那颗图标按钮（只有 title / aria-label，没有可见文字）。
    const entry = document.querySelector('.titlebar-store-button')
    if (!entry) return { found: false }
    entry.click()
    return { found: true }
  })()`)
  if (!openedStore.found) {
    const view = await report(window, '当前视图', readViewReport())
    throw new Error('找不到「插件商店」入口（.titlebar-store-button），当前视图：' + JSON.stringify(view))
  }
  await settle(2200)

  await report(window, '商店卡片徽标', `(() => {
    const badges = Array.from(document.querySelectorAll('.plugin-store-badge.incompatible'))
    const first = badges[0]
    const card = first ? first.closest('.plugin-store-card') : null
    const title = card ? card.querySelector('.plugin-store-card-title') : null
    const button = card ? Array.from(card.querySelectorAll('button')).find((item) => (item.textContent || '').includes('需更新客户端')) : null
    return {
      badgeCount: badges.length,
      badgeText: first ? first.textContent.trim() : '',
      titleHeight: title ? Math.round(title.getBoundingClientRect().height) : 0,
      buttonText: button ? button.textContent.trim() : ''
    }
  })()`)

  /*
   * 把不兼容那张卡片滚进视野再截。
   *
   * 它在「全部插件」区里，默认不在首屏——不滚的话截出来是一屏正常的官方插件，
   * 而诊断仍然报 badgeCount:1，看图和读数会对不上（第一版就是这样）。
   */
  const scrolled = await window.webContents.executeJavaScript(`(() => {
    const badge = document.querySelector('.plugin-store-badge.incompatible')
    const card = badge ? badge.closest('.plugin-store-card') : null
    if (!card) return { scrolled: false }
    card.scrollIntoView({ block: 'center' })
    return { scrolled: true }
  })()`)
  if (!scrolled.scrolled) throw new Error('找不到不兼容的商店卡片，无法滚进视野')
  await settle(800)
  await capture(window, 'legacy-compat-store-card-light')

  // 打开该插件的详情页，截说明条与底部按钮。
  const openedDetail = await window.webContents.executeJavaScript(`(async () => {
    const badges = Array.from(document.querySelectorAll('.plugin-store-badge.incompatible'))
    const card = badges[0] ? badges[0].closest('.plugin-store-card') : null
    if (!card) return { found: false }
    card.click()
    return { found: true }
  })()`)
  if (!openedDetail.found) throw new Error('点不开不兼容插件的详情页')
  await settle(1200)
  await report(window, '详情说明条', `(() => {
    const hint = document.querySelector('.plugin-store-incompatible-hint')
    const footer = document.querySelector('.plugin-store-detail-footer')
    const footerRect = footer ? footer.getBoundingClientRect() : null
    const hintRect = hint ? hint.getBoundingClientRect() : null
    return {
      hintPresent: Boolean(hint),
      hintText: hint ? hint.textContent.trim() : '',
      hintWraps: hintRect ? hintRect.height > 26 : null,
      footerHeight: footerRect ? Math.round(footerRect.height) : 0,
      hintOverflowsFooter: hintRect && footerRect ? (hintRect.bottom > footerRect.bottom + 1) : null
    }
  })()`)
  await capture(window, 'legacy-compat-store-detail-light')

  /*
   * 点一下详情页那颗「需更新客户端」，确认它真的把用户送到升级入口。
   *
   * 这条是行为验证，不只是排版：这颗按钮原先只弹一句提示，用户点完还是不知道去哪升级，
   * 而插件提示页上的「前往更新」是真能打开入口的。按钮长什么样就该做什么事。
   */
  const upgradeLanded = await window.webContents.executeJavaScript(`(() => {
    const button = Array.from(document.querySelectorAll('.plugin-store-detail-footer button'))
      .find((item) => (item.textContent || '').includes('需更新客户端'))
    if (!button) return { clicked: false }
    button.click()
    return { clicked: true }
  })()`)
  if (!upgradeLanded.clicked) throw new Error('详情页底部找不到「需更新客户端」按钮')
  // 切到设置页要跑一段过渡，等它落定再读。
  await settle(1600)
  const landed = await report(window, '点「需更新客户端」后落点', `(() => ({
    onSettings: Boolean(document.querySelector('.settings-preferences-view')),
    hasUpdateRow: Boolean(document.querySelector('.settings-update-check')),
    hasStorePage: Boolean(document.querySelector('.plugin-store-page'))
  }))()`)
  if (!landed.onSettings) {
    throw new Error('点「需更新客户端」没有落到设置页（升级入口），实际：' + JSON.stringify(landed))
  }
  await capture(window, 'legacy-compat-store-upgrade-entry')

  // 深色下的商店卡片：徽标用的是警示色，深色底最容易糊。
  await loadLauncherPage(window, 'dark')
  await window.webContents.executeJavaScript(`(() => {
    const entry = document.querySelector('.titlebar-store-button')
    if (entry) entry.click()
    return Boolean(entry)
  })()`)
  await settle(2200)
  await window.webContents.executeJavaScript(`(() => {
    const badge = document.querySelector('.plugin-store-badge.incompatible')
    const card = badge ? badge.closest('.plugin-store-card') : null
    if (card) card.scrollIntoView({ block: 'center' })
    return Boolean(card)
  })()`)
  await settle(800)
  await capture(window, 'legacy-compat-store-card-dark')

  // ---- 3. 设置页的「必须升级」提示条 ----
  // 这条提示由 updateRequired 驱动，而它来自服务端；预览里没有服务端，
  // 所以靠 browserMock 里的显式预览开关把它打开（见 browserMock 的 checkUpdate）。
  await loadLauncherPage(window, 'light', { upgradeRequired: true })
  const openedSettings = await window.webContents.executeJavaScript(`(async () => {
    const buttons = Array.from(document.querySelectorAll('button'))
    const avatar = buttons.find((item) => item.classList.contains('avatar-circle-button'))
    if (avatar) { avatar.click(); return { via: 'avatar' } }
    const entry = buttons.find((item) => (item.textContent || '').trim() === '设置')
    if (entry) { entry.click(); return { via: 'settings' } }
    return { via: null, sample: buttons.slice(0, 12).map((item) => (item.textContent || '').trim().slice(0, 12)) }
  })()`)
  if (!openedSettings.via) throw new Error('打不开设置页：' + JSON.stringify(openedSettings))
  await settle(1600)

  // 先切到设置那一栏（个人中心默认停在账号页）。
  await window.webContents.executeJavaScript(`(() => {
    const buttons = Array.from(document.querySelectorAll('.settings-sidebar-button'))
    const hit = buttons.find((item) => (item.textContent || '').includes('设置'))
    if (hit) hit.click()
    return Boolean(hit)
  })()`)
  await settle(1200)

  await report(window, '升级提示条', `(() => {
    const box = document.querySelector('.settings-update-required')
    const dot = document.querySelector('.settings-sidebar-settings .application-update-dot')
    if (!box) return { present: false, dotVisible: Boolean(dot) }
    const rect = box.getBoundingClientRect()
    return {
      present: true,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      text: box.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80),
      dotVisible: Boolean(dot),
      // 提示条在设置页偏下方，不滚的话截不到——把「离视区还有多远」也报出来，
      // 顺便暴露「红点在设置上、内容却在很下面」这件事。
      offsetFromViewportTop: Math.round(rect.top)
    }
  })()`)

  // 把提示条滚进视野再截：它在「应用更新」那一行附近，默认不在首屏。
  const scrolledSettings = await window.webContents.executeJavaScript(`(() => {
    const box = document.querySelector('.settings-update-required')
    if (!box) return { scrolled: false }
    box.scrollIntoView({ block: 'center' })
    return { scrolled: true }
  })()`)
  if (!scrolledSettings.scrolled) throw new Error('设置页里找不到「必须升级」提示条')
  await settle(800)
  await capture(window, 'legacy-compat-settings-light')

  // 深色：警示色压深底，最容易糊。
  await loadLauncherPage(window, 'dark', { upgradeRequired: true })
  await window.webContents.executeJavaScript(`(async () => {
    const buttons = Array.from(document.querySelectorAll('button'))
    const avatar = buttons.find((item) => item.classList.contains('avatar-circle-button'))
    if (avatar) avatar.click()
    return true
  })()`)
  await settle(1600)
  await window.webContents.executeJavaScript(`(() => {
    const buttons = Array.from(document.querySelectorAll('.settings-sidebar-button'))
    const hit = buttons.find((item) => (item.textContent || '').includes('设置'))
    if (hit) hit.click()
    return Boolean(hit)
  })()`)
  await settle(1200)
  await window.webContents.executeJavaScript(`(() => {
    const box = document.querySelector('.settings-update-required')
    if (box) box.scrollIntoView({ block: 'center' })
    return Boolean(box)
  })()`)
  await settle(800)
  await capture(window, 'legacy-compat-settings-dark')

  window.destroy()
  app.quit()
}

// 这台机器上 GPU 进程会反复退出（exit_code=34），合成器每次恢复都可能让 capturePage
// 抓到旧帧。取证窗口不在乎渲染性能，直接走软件合成换取稳定输出。
app.disableHardwareAcceleration()

app.whenReady().then(() => {
  run().catch((error) => {
    console.error(error)
    process.exitCode = 1
    app.quit()
  })
})
