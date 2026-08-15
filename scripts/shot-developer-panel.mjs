import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 个人中心开发者面板的布局取证。
 *
 * 不加载 preload，渲染层因此拿不到 window.atoolbox，会自动退回 browserMock，
 * 于是整个页面能脱离主进程独立跑起来——这正好够用来看排版。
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

  // 开发者专区：换一个带开发者身份的账号重进。
  await window.webContents.executeJavaScript(buildSetupScript(true))
  window.reload()
  await settle(1500)
  await openDeveloperView(window, '开发者专区')
  await capture(window, 'developer-zone')

  window.setSize(560, 760)
  await settle(900)
  await capture(window, 'developer-zone-narrow')
  window.setSize(1040, 760)
  await settle(600)

  // 深色主题：这两个面板里的底色全是 color-mix 出来的，浅色下够看不代表深色下够看。
  await window.webContents.executeJavaScript(buildSetupScript(false, 'dark'))
  window.reload()
  await settle(1500)
  await openDeveloperView(window, '申请插件开发者')
  await capture(window, 'developer-apply-dark')

  await window.webContents.executeJavaScript(buildSetupScript(true, 'dark'))
  window.reload()
  await settle(1500)
  await openDeveloperView(window, '开发者专区')
  await capture(window, 'developer-zone-dark')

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
