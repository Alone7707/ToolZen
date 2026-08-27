import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 个人中心开发者面板、以及插件页宿主标题栏的布局取证。
 *
 * 不加载 preload，渲染层因此拿不到 window.atoolbox，会自动退回 browserMock，
 * 于是整个页面能脱离主进程独立跑起来——这正好够用来看排版。
 *
 * 「申请插件开发者」还在个人中心里（点侧栏进入），「开发者专区」已经搬进独立窗口，
 * 是渲染层的另一个入口（?window=developer），只能直接加载那个地址。个人中心本身也能
 * 双击顶栏分离出去（?window=account），中间几张截的就是那一形态。末尾几张回到不带查询参数的
 * 主窗体入口，从搜索框真实进插件，截的是宿主给所有插件的那条 48px 标题栏（.plugin-frame-bar）。
 *
 * 只截图不断言：布局好不好看没法写成 assert，产出交给人眼过一遍。
 */

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

/** 让渲染层完成一次绘制。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 在页面里点开个人中心的指定子页，并按需要伪造一个已登录的开发者账号。 */
function buildSetupScript(asDeveloper, theme = 'light') {
  return `(async () => {
    const store = JSON.parse(localStorage.getItem('atoolbox-browser-data') || '{}')
    store.currentUserId = 1
    store.currentUser = {
      id: 1,
      username: 'demo_user',
      nickname: '演示账号',
      email: 'demo@example.com',
      avatar: null,
      role: ${asDeveloper ? "'developer'" : "'user'"},
      isDeveloper: ${asDeveloper}
    }
    store.settings = Object.assign({}, store.settings, { theme: ${JSON.stringify(theme)} })
    localStorage.setItem('atoolbox-browser-data', JSON.stringify(store))
    return true
  })()`
}

/** 点开个人中心，再切到开发者那一栏；返回落地后的视图诊断。 */
async function openDeveloperView(window, navLabel) {
  await window.webContents.executeJavaScript(`(() => {
    const buttons = Array.from(document.querySelectorAll('button'))
    const entry = buttons.find((button) => button.classList.contains('avatar-circle-button'))
      || buttons.find((button) => (button.getAttribute('title') || '').includes('个人中心'))
    if (entry) entry.click()
    return Boolean(entry)
  })()`)
  await settle(900)

  await window.webContents.executeJavaScript(`(() => {
    const item = Array.from(document.querySelectorAll('.settings-sidebar-button'))
      .find((button) => (button.textContent || '').includes(${JSON.stringify(navLabel)}))
    if (item) item.click()
    return Boolean(item)
  })()`)
  await settle(1000)

  // 切换会先过一道未保存拦截：browserMock 里的资料与表单初值未必一致，
  // 会弹「放弃未保存的修改？」把切换挡下来。确认放弃即可继续。
  const discarded = await window.webContents.executeJavaScript(`(() => {
    const confirmButton = Array.from(document.querySelectorAll('button'))
      .find((button) => (button.textContent || '').trim() === '放弃修改')
    if (confirmButton) confirmButton.click()
    return Boolean(confirmButton)
  })()`)
  if (discarded) await settle(1000)

  const state = await window.webContents.executeJavaScript(`(() => {
    const active = document.querySelector('.settings-sidebar-button.active')
    return {
      activeNav: active ? (active.textContent || '').trim() : '(无)',
      title: (document.querySelector('.settings-view-header h2') || {}).textContent || '(无)',
      cards: document.querySelectorAll('.developer-panel .settings-card').length
    }
  })()`)
  console.log('当前视图：', JSON.stringify(state))
  return state
}

/**
 * 直接加载开发者专区那一页。
 *
 * 它已经不挂在个人中心的侧栏里了：渲染层按 ?window=developer 选根组件，独立窗口就是
 * 这么起来的，取证也照这条路走。注意这会把窗口导航走，个人中心那几张必须都截在它前面。
 *
 * titlebar 也得照主进程的写法挂上：标题栏风格的初值就是从这个查询参数来的（主进程按
 * 「设置 - 窗口标题栏」的值填），不给就回落成 mac。两种风格都要留一张，所以这里做成参数。
 */
async function loadDeveloperWindowPage(window, theme, titleBarStyle = 'mac') {
  await window.loadFile(rendererIndex, { query: { window: 'developer', titlebar: titleBarStyle } })
  await settle(1200)
  // 主题写进 localStorage 后得重载才生效：browserMock 只在模块初始化时读一次。
  await window.webContents.executeJavaScript(buildSetupScript(true, theme))
  window.reload()
  await settle(1500)
}

/**
 * 直接加载个人中心那一页。
 *
 * 个人中心已经能双击顶栏分离成独立窗口：渲染层按 ?window=account 复用 App.vue 当根组件，
 * view 决定进来停在哪个子页，titlebar 决定标题栏风格——三个参数都是主进程开窗时填的，
 * 取证也照这条路走。注意这同样会把窗口导航走，内嵌态那几张必须都截在它前面。
 */
async function loadAccountWindowPage(window, theme, titleBarStyle = 'mac', view = 'account') {
  await window.loadFile(rendererIndex, { query: { window: 'account', titlebar: titleBarStyle, view } })
  await settle(1200)
  // 主题写进 localStorage 后得重载才生效：browserMock 只在模块初始化时读一次。
  await window.webContents.executeJavaScript(buildSetupScript(false, theme))
  window.reload()
  await settle(1500)
}

/**
 * 回到主窗体那一页（不带查询参数），顺便换主题。
 *
 * 插件页只有主窗体形态有：宿主标题栏是 .workspace 的第一行，?window=plugin 那边是外壳自己的
 * 标题栏，两条不能同时出现。前面几张已经把窗口导航到独立窗口入口去了，所以这里必须重新加载回来。
 */
async function loadLauncherPage(window, theme) {
  await window.loadFile(rendererIndex)
  await settle(1200)
  // 主题写进 localStorage 后得重载才生效：browserMock 只在模块初始化时读一次。
  await window.webContents.executeJavaScript(buildSetupScript(false, theme))
  window.reload()
  await settle(1500)
}

/**
 * 从搜索框真实进一个官方插件，落地在宿主给的标题栏框架里。
 *
 * 走搜索页这条真实入口，而不是直接改状态：副标题是插件在挂载时通过 api.setSubtitle 报上来的
 * （内置三件套走宿主那张静态表、编码助手按命中的功能算），只有真进一次才拿得到真值。
 */
async function openPluginPage(window, keyword, tile) {
  const entered = await window.webContents.executeJavaScript(`(async () => {
    const input = document.querySelector('.search-field input')
    if (!input) return { input: false }
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((done) => setTimeout(done, 900))
    const target = Array.from(document.querySelectorAll('.icon-result-tile'))
      .find((item) => (item.getAttribute('title') || '').includes(${JSON.stringify(tile)}))
    if (!target) return { input: true, tile: false, tiles: Array.from(document.querySelectorAll('.icon-result-tile')).map((item) => item.getAttribute('title')) }
    target.click()
    return { input: true, tile: true }
  })()`)
  if (!entered.input) throw new Error('主窗体里找不到搜索输入框')
  if (!entered.tile) throw new Error(`搜索 ${keyword} 没有命中 ${tile}：` + JSON.stringify(entered))
  // 进插件页要跑一段窗口高度动画，等它停下再抓，不然截到的是中途那一帧。
  await settle(1400)
  return reportPluginFrame(window)
}

/**
 * 插件页顶栏的落地诊断。
 *
 * 「融不融合」只能人眼判，但几个客观量先报出来，看图的时候好对账：顶栏和工作区的底色要一致、
 * 不能有下边框（有就成了浮岛），高度是 48，右边只该有「返回启动器」一个按钮，
 * 搜索页那条 header.titlebar 必须已经撤掉。顶栏与插件内容盒之间的空隙也报出来：
 * 两者是同一个栅格里紧挨着的两行，gap 该是 0，内容第一行的呼吸感来自内容盒自己的上内边距。
 */
async function reportPluginFrame(window) {
  const state = await window.webContents.executeJavaScript(`(() => {
    const bar = document.querySelector('.plugin-frame-bar')
    if (!bar) return { bar: false, workspace: ((document.querySelector('.workspace') || {}).className || '(无)') }
    const style = getComputedStyle(bar)
    const page = document.querySelector('.plugin-page')
    const barBox = bar.getBoundingClientRect()
    const pageBox = page ? page.getBoundingClientRect() : null
    return {
      bar: true,
      title: ((bar.querySelector('.plugin-frame-title') || {}).textContent || '(无)').trim(),
      subtitle: ((bar.querySelector('.plugin-frame-subtitle') || {}).textContent || '(无)').trim(),
      height: Math.round(barBox.height),
      background: style.backgroundColor,
      borderBottom: style.borderBottomWidth,
      buttons: Array.from(bar.querySelectorAll('button')).map((button) => (button.textContent || '').trim()),
      barTop: Math.round(barBox.top),
      pageTop: pageBox ? Math.round(pageBox.top) : null,
      // 顶栏底边到插件内容盒顶边的空隙：栅格里两行是紧挨着的，这里该是 0。
      gap: pageBox ? Math.round(pageBox.top - barBox.bottom) : null,
      // 插件内容第一行离顶栏多远，靠的是内容盒自己的上内边距。
      pagePaddingTop: page ? getComputedStyle(page).paddingTop : '(无)',
      launcherTitlebar: document.querySelector('header.titlebar') !== null
    }
  })()`)
  console.log('插件页顶栏：', JSON.stringify(state))
  return state
}

/**
 * 往页面里塞两条调试插件。
 *
 * browserMock 的调试插件列表恒为空，可空列表看不出行内四个按钮怎么换行、长目录会不会
 * 把标题挤走、「目录已丢失」那一行是什么样——要看的恰恰是这些。
 */
async function seedDevPlugins(window) {
  const seeded = await window.webContents.executeJavaScript(`(() => {
    const records = [
      {
        code: 'plugin_example',
        name: '示例插件',
        version: '1.0.0',
        directory: 'D:\\\\work\\\\atoolbox-plugins\\\\plugin-api-example\\\\dist',
        entryFile: 'index.mjs',
        revision: 3,
        available: true,
        entryUrl: 'http://127.0.0.1:37610/plugin_example/index.mjs?r=3'
      },
      {
        code: 'batch_rename',
        name: '批量重命名',
        version: '0.3.1',
        directory: 'D:\\\\work\\\\atoolbox-plugins\\\\batch-rename-a-rather-long-folder-name',
        entryFile: 'dist/index.mjs',
        revision: 1,
        available: false,
        entryUrl: ''
      }
    ]
    window.atoolbox.listDevPlugins = async () => ({ devPlugins: records, plugins: [], port: 37610 })
    const refresh = Array.from(document.querySelectorAll('.developer-panel button'))
      .find((button) => (button.textContent || '').includes('刷新'))
    if (refresh) refresh.click()
    return Boolean(refresh)
  })()`)
  if (!seeded) console.warn('没找到「刷新」按钮，调试插件列表仍为空')
  await settle(700)
}

/**
 * 伪造一次「把目录拖到窗口上」，为的是截拖拽高亮那一态。
 *
 * DataTransfer 里塞个 File 只为让 types 里出现 'Files'——渲染层就是按这个判断这次拖拽
 * 带不带文件。真路径解析走 webUtils，取证窗口没挂 preload，到不了那一步，也不需要。
 */
async function simulateDirectoryDrag(window) {
  const dragging = await window.webContents.executeJavaScript(`(async () => {
    const shell = document.querySelector('.developer-window-shell')
    if (!shell) return false
    const transfer = new DataTransfer()
    transfer.items.add(new File([''], 'plugin-api-example'))
    shell.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }))
    shell.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: transfer }))
    // Vue 的 DOM 更新排在微任务里，同步查 class 一定是旧的。
    await new Promise((done) => requestAnimationFrame(() => done(true)))
    return document.querySelector('.developer-drop-row.is-drop-active') !== null
  })()`)
  console.log('拖拽高亮：' + (dragging ? '已进入' : '未进入'))
  await settle(500)
}

/** 开发者专区独立窗口的落地诊断。 */
async function reportDeveloperWindow(window) {
  const state = await window.webContents.executeJavaScript(`(() => ({
    title: ((document.querySelector('.plugin-window-title') || {}).textContent || '(无)').trim(),
    cards: document.querySelectorAll('.developer-panel .settings-card').length,
    rows: document.querySelectorAll('.developer-plugin-item').length,
    hasDropRow: document.querySelector('.developer-drop-row') !== null
  }))()`)
  console.log('开发者专区窗口：', JSON.stringify(state))
  return state
}

/** 个人中心独立窗口的落地诊断。 */
async function reportAccountWindow(window) {
  const state = await window.webContents.executeJavaScript(`(() => {
    const shell = document.querySelector('.app-shell')
    const bar = document.querySelector('.plugin-window-titlebar')
    const workspace = document.querySelector('.workspace')
    const page = document.querySelector('.personal-center-page')
    return {
      title: ((document.querySelector('.plugin-window-title') || {}).textContent || '(无)').trim(),
      shell: shell ? Array.from(shell.classList).join(' ') : '(无)',
      activeNav: ((document.querySelector('.settings-sidebar-button.active') || {}).textContent || '(无)').trim(),
      // 独立窗口里这两颗按钮都该是 false：顶栏的 ✕ 和侧栏左下角那颗返回键只在启动器里出现，
      // 这里打印出来是为了截图取证时一眼看得出「不是渲染晚了」而是本来就没有。
      inPageClose: document.querySelector('.personal-center-close') !== null,
      sidebarBack: document.querySelector('.settings-sidebar-back') !== null,
      // 工作区要严丝合缝填满标题栏下面那一行：.workspace 本体写的是 100vh，多出一条标题栏就会被裁掉。
      workspaceFillsRow: Boolean(bar && workspace)
        && Math.abs(workspace.getBoundingClientRect().height - (window.innerHeight - bar.getBoundingClientRect().height)) <= 1,
      pageRadius: page ? getComputedStyle(page).borderTopLeftRadius : '(无)',
      launcherTitlebar: document.querySelector('header.titlebar') !== null
    }
  })()`)
  console.log('个人中心窗口：', JSON.stringify(state))
  return state
}

async function capture(window, name) {
  // 先逼渲染层走完一帧再抓：GPU 进程在这台机器上偶发退出，合成器恢复期间
  // capturePage 会抓到上一屏的旧帧，甚至返回空图。
  await window.webContents.executeJavaScript(
    'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))'
  )
  await settle(400)
  const image = await window.capturePage()
  // 当前窗口画面。
  if (image.isEmpty()) throw new Error('截图为空：' + name)
  writeFileSync(join(shotDir, name + '.png'), image.toPNG())
  console.log('已截图 ' + name)
}

async function run() {
  mkdirSync(shotDir, { recursive: true })

  const window = new BrowserWindow({
    width: 1040,
    height: 760,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    // 这是个一次性的本地取证窗口，直接关掉 web 安全策略最省事。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })
  // 取证窗口。不挂 preload，渲染层走 browserMock。

  window.webContents.on('console-message', (_event, _level, message) => console.log('[page] ' + message))
  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  console.log('加载 ' + rendererIndex)
  await window.loadFile(rendererIndex)
  console.log('已加载，等待首屏渲染')
  await settle(1200)

  // 先写入登录态再整体重载：browserMock 在模块初始化时读一次 localStorage。
  await window.webContents.executeJavaScript(buildSetupScript(false))
  window.reload()
  await settle(1500)

  await openDeveloperView(window, '申请插件开发者')

  await capture(window, 'developer-apply-empty')

  // 填上内容再截一张：空表单看不出计数器、字数提示与按钮激活态的排版。
  await window.webContents.executeJavaScript(`(() => {
    const textarea = document.querySelector('.developer-textarea')
    if (textarea) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(textarea, '做一个批量重命名插件，支持正则替换与序号编号，解决整理下载目录时手动改名的问题。')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const input = document.querySelector('.settings-field-block input')
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '123456789')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    return true
  })()`)
  await settle(600)
  await capture(window, 'developer-apply-filled')

  // 窄窗口：个人中心是自适应高度的全屏页，窄宽下最容易露出布局问题。
  window.setSize(560, 760)
  await settle(900)
  await capture(window, 'developer-apply-narrow')
  window.setSize(1040, 760)
  await settle(600)

  // 被驳回：理由卡在上、重填表单在下，两张卡叠在一起最容易挤。
  await window.webContents.executeJavaScript(`(() => {
    window.__shotRejected = {
      id: 7,
      userId: 1,
      plan: '做一个批量重命名插件。',
      contactType: 'qq',
      contact: '123456789',
      status: 'rejected',
      reviewNote: '插件说明过于笼统，请补充具体功能点、使用场景，以及与现有插件的差异。',
      reviewedBy: 2,
      reviewedByName: 'admin',
      reviewedAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    }
    window.atoolbox.getDeveloperApplication = async () => ({
      application: window.__shotRejected,
      role: 'user',
      isDeveloper: false,
      currentUser: JSON.parse(localStorage.getItem('atoolbox-browser-data') || '{}').currentUser
    })
    return true
  })()`)
  // 换个子页再切回来，逼这一栏重新拉一次状态。
  await window.webContents.executeJavaScript(`(() => {
    const account = Array.from(document.querySelectorAll('.settings-sidebar-button'))
      .find((button) => (button.textContent || '').includes('我的账号'))
    if (account) account.click()
    return true
  })()`)
  await settle(500)
  await openDeveloperView(window, '申请插件开发者')
  await capture(window, 'developer-apply-rejected')

  // 深色主题：这两个面板里的底色全是 color-mix 出来的，浅色下够看不代表深色下够看。
  await window.webContents.executeJavaScript(buildSetupScript(false, 'dark'))
  window.reload()
  await settle(1500)
  await openDeveloperView(window, '申请插件开发者')
  await capture(window, 'developer-apply-dark')

  // 开发者专区：按主进程给这个窗口的初始尺寸截（1000x720）。
  window.setSize(1000, 720)
  await settle(600)
  await loadDeveloperWindowPage(window, 'light', 'mac')
  await reportDeveloperWindow(window)
  await capture(window, 'developer-zone-empty')

  await seedDevPlugins(window)
  await reportDeveloperWindow(window)
  await capture(window, 'developer-zone')

  await simulateDirectoryDrag(window)
  await capture(window, 'developer-zone-dropping')

  // 把拖拽态收回去：后面几张要的是静息态，高亮会盖掉本来该看的边框与配色。
  await window.webContents.executeJavaScript(`(() => {
    const shell = document.querySelector('.developer-window-shell')
    if (shell) shell.dispatchEvent(new DragEvent('dragleave', { bubbles: true }))
    return true
  })()`)
  await settle(400)

  // 窄窗口：按主进程设的最小尺寸来，比这更窄用户拉不出来。
  window.setSize(720, 560)
  await settle(900)
  await capture(window, 'developer-zone-narrow')

  window.setSize(1000, 720)
  await settle(600)
  // win 风格：按钮在右上角、标题左对齐（窗口圆角不变）。和上面那几张 mac 的对着看。
  await loadDeveloperWindowPage(window, 'light', 'win')
  await seedDevPlugins(window)
  await reportDeveloperWindow(window)
  await capture(window, 'developer-zone-titlebar-win')

  await loadDeveloperWindowPage(window, 'dark', 'win')
  await seedDevPlugins(window)
  await capture(window, 'developer-zone-titlebar-win-dark')

  await loadDeveloperWindowPage(window, 'dark', 'mac')
  await seedDevPlugins(window)
  await capture(window, 'developer-zone-dark')

  // 个人中心独立窗口（双击顶栏分离出来的那一份）：按主进程给它的初始尺寸截（1040x760）。
  // 要看的是「内嵌态的圆角 / 描边 / 阴影全撤掉、工作区严丝合缝填满标题栏下面那一行」。
  window.setSize(1040, 760)
  await settle(600)
  await loadAccountWindowPage(window, 'light', 'mac', 'account')
  await reportAccountWindow(window)
  await capture(window, 'account-window-mac')

  await loadAccountWindowPage(window, 'light', 'win', 'account')
  await reportAccountWindow(window)
  await capture(window, 'account-window-titlebar-win')

  // 设置页是个人中心里最密的一页，也是分离出去最有用的一页，深色下再看一眼。
  await loadAccountWindowPage(window, 'dark', 'mac', 'settings')
  await reportAccountWindow(window)
  await capture(window, 'account-window-settings-dark')

  // 插件页：宿主给所有插件的那条标题栏。按主窗体进插件后的真实尺寸截（860x640），
  // 要看的就是「顶栏和主窗体连成一片」——底色一致、没有分隔线、没有浮岛感，
  // 以及长插件名 / 长副标题的截断和插件内容第一行与顶栏的间距。
  window.setSize(860, 640)
  await settle(600)
  await loadLauncherPage(window, 'light')
  // 编码助手：副标题最长的一个（功能名带中英文括号），先看它会不会把顶栏挤爆。
  await openPluginPage(window, 'md5', 'MD5')
  await capture(window, 'plugin-frame-encoding')

  // JSON：内容区自带卡片描边，和无边框顶栏叠在一起最能看出层次够不够。
  await loadLauncherPage(window, 'light')
  await openPluginPage(window, 'json', 'JSON')
  await capture(window, 'plugin-frame-json')

  // 深色主题：顶栏没有自己的底色，副标题是次要色，对比度只能在深色下看一眼才放心。
  await loadLauncherPage(window, 'dark')
  await openPluginPage(window, 'md5', 'MD5')
  await capture(window, 'plugin-frame-encoding-dark')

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
