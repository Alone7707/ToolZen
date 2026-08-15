import { app, BrowserWindow } from 'electron'
import { resolve } from 'node:path'

/**
 * 个人中心「打开即刷新资料」的行为冒烟。
 *
 * 验证三件事：打开个人中心确实会重拉一次资料；头像来源没变时不换显示地址（换了会让
 * AvatarCircleButton 重跑解析，头像白闪一下）；来源变了则必须换过去，否则在别处改了
 * 头像这边永远看不到。
 *
 * 不挂 preload，渲染层退回 browserMock，于是能把 refreshUserProfile 换成受控桩，
 * 精确构造「来源相同 / 来源不同」两种回包。
 */

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。

// 两张不同的 1x1 PNG：内容不重要，只要两个 data URL 字符串不同，就能看出有没有被换掉。
const AVATAR_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const AVATAR_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 写入登录态：头像用 data URL，避免这次冒烟依赖网络。 */
function buildSetupScript() {
  return `(() => {
    const store = JSON.parse(localStorage.getItem('atoolbox-browser-data') || '{}')
    store.currentUserId = 1
    store.currentUser = {
      id: 1,
      username: 'demo_user',
      nickname: '原昵称',
      email: 'demo@example.com',
      avatar: ${JSON.stringify(AVATAR_A)},
      avatarSource: 'https://example.com/a.png',
      role: 'user',
      isDeveloper: false
    }
    localStorage.setItem('atoolbox-browser-data', JSON.stringify(store))
    return true
  })()`
}

/** 把 refreshUserProfile 换成受控桩，并记录被调用次数。delayMs 用来构造「请求在途」。 */
function buildStubScript(nickname, avatar, avatarSource, delayMs = 0) {
  return `(() => {
    window.__refreshCalls = 0
    window.atoolbox.refreshUserProfile = async () => {
      window.__refreshCalls += 1
      if (${delayMs} > 0) await new Promise((done) => setTimeout(done, ${delayMs}))
      return {
        id: 1,
        username: 'demo_user',
        nickname: ${JSON.stringify(nickname)},
        email: 'demo@example.com',
        avatar: ${JSON.stringify(avatar)},
        avatarSource: ${JSON.stringify(avatarSource)},
        role: 'user',
        isDeveloper: false
      }
    }
    return true
  })()`
}

/** 点头像按钮打开个人中心。 */
const OPEN_SCRIPT = `(() => {
  const entry = Array.from(document.querySelectorAll('button'))
    .find((button) => button.classList.contains('avatar-circle-button'))
  if (entry) entry.click()
  return Boolean(entry)
})()`

/** 点「返回启动器」关闭个人中心。 */
const CLOSE_SCRIPT = `(() => {
  const back = document.querySelector('.settings-sidebar-back')
  if (back) back.click()
  return Boolean(back)
})()`

/** 读取个人中心里那张大头像的实际 src 与昵称。 */
const READ_SCRIPT = `(() => {
  const hero = document.querySelector('.account-hero')
  const image = hero ? hero.querySelector('img') : null
  const name = hero ? hero.querySelector('strong') : null
  const nicknameInput = document.querySelector('.account-profile-fields input')
  const src = image ? image.getAttribute('src') : ''
  return {
    open: Boolean(document.querySelector('.personal-center-page')),
    // 两张测试图只有尾段不同，截首部会看不出换没换。
    avatarTail: src ? src.slice(-24) : '(无图片)',
    nickname: name ? (name.textContent || '').trim() : '(无昵称)',
    formNickname: nicknameInput ? nicknameInput.value : '(无输入框)',
    refreshCalls: window.__refreshCalls
  }
})()`

async function run() {
  const window = new BrowserWindow({
    width: 1040,
    height: 760,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })
  // 取证窗口。不挂 preload，渲染层走 browserMock。

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(rendererIndex)
    await settle(1200)
    // 先写登录态再整体重载：browserMock 在模块初始化时读一次 localStorage。
    await window.webContents.executeJavaScript(buildSetupScript())
    window.reload()
    await settle(1500)

    // ---- 1. 头像来源不变：昵称要更新，头像地址必须原封不动 ----
    await window.webContents.executeJavaScript(buildStubScript('新昵称', AVATAR_B, 'https://example.com/a.png'))
    assert(await window.webContents.executeJavaScript(OPEN_SCRIPT), '没找到个人中心入口')
    await settle(900)

    const sameSource = await window.webContents.executeJavaScript(READ_SCRIPT)
    // 来源相同这一轮的界面状态。
    assert(sameSource.open, '个人中心没有打开')
    assert(sameSource.refreshCalls === 1, '打开个人中心必须重拉一次资料，实际调用 ' + sameSource.refreshCalls + ' 次')
    assert(sameSource.nickname === '新昵称', '刷新到的昵称没有生效，实际：' + sameSource.nickname)
    console.log('来源相同这一轮：', JSON.stringify(sameSource))
    assert(
      sameSource.avatarTail === AVATAR_A.slice(-24),
      '头像来源没变时不该换显示地址（会白闪一下）'
    )

    // ---- 2. 已打开时来回切侧栏不该反复请求 ----
    await window.webContents.executeJavaScript(`(() => {
      const settingsNav = Array.from(document.querySelectorAll('.settings-sidebar-button'))
        .find((button) => (button.textContent || '').includes('设置'))
      if (settingsNav) settingsNav.click()
      return Boolean(settingsNav)
    })()`)
    await settle(500)
    const afterNav = await window.webContents.executeJavaScript(READ_SCRIPT)
    // 切换侧栏后的调用次数。
    assert(afterNav.refreshCalls === 1, '已经打开时切侧栏不该再拉资料，实际累计 ' + afterNav.refreshCalls + ' 次')

    // ---- 3. 头像来源变了：必须换成新头像 ----
    assert(await window.webContents.executeJavaScript(CLOSE_SCRIPT), '没找到返回启动器按钮')
    await settle(600)
    await window.webContents.executeJavaScript(buildStubScript('新昵称', AVATAR_B, 'https://example.com/b.png'))
    assert(await window.webContents.executeJavaScript(OPEN_SCRIPT), '第二次没找到个人中心入口')
    await settle(900)

    const changedSource = await window.webContents.executeJavaScript(READ_SCRIPT)
    // 来源变化这一轮的界面状态。
    assert(changedSource.refreshCalls === 1, '重新打开要再拉一次资料，实际 ' + changedSource.refreshCalls + ' 次')
    console.log('来源变化这一轮：', JSON.stringify(changedSource))
    assert(
      changedSource.avatarTail === AVATAR_B.slice(-24),
      '头像来源变了必须换过去，实际尾段：' + changedSource.avatarTail + '，期望：' + AVATAR_B.slice(-24)
    )

    // ---- 4. 请求在途时用户已经开始打字：回包不能冲掉草稿 ----
    // 网络慢的时候这是必然会撞上的顺序，不是极端构造。
    assert(await window.webContents.executeJavaScript(CLOSE_SCRIPT), '第三次没找到返回启动器按钮')
    await settle(600)
    await window.webContents.executeJavaScript(buildStubScript('服务端昵称', AVATAR_B, 'https://example.com/c.png', 900))
    assert(await window.webContents.executeJavaScript(OPEN_SCRIPT), '第三次没找到个人中心入口')
    await settle(250)

    // 回包还没到，这时候开始改昵称。
    await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('.account-profile-fields input')
      if (!input) return false
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '我正在改的昵称')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await settle(1200)

    const withDraft = await window.webContents.executeJavaScript(READ_SCRIPT)
    // 回包落地后的界面状态。
    console.log('请求在途打字这一轮：', JSON.stringify(withDraft))
    assert(withDraft.refreshCalls === 1, '这一轮应当只拉一次资料，实际 ' + withDraft.refreshCalls + ' 次')
    assert(
      withDraft.formNickname === '我正在改的昵称',
      '回包不该冲掉正在编辑的草稿，实际变成了：' + withDraft.formNickname
    )

    console.log('smoke-profile-refresh: ok')
  } finally {
    window.destroy()
    app.quit()
  }
}

// GPU 进程在部分机器上会反复退出，取证窗口不在乎渲染性能，直接走软件合成。
app.disableHardwareAcceleration()

app.whenReady().then(() => {
  run().catch((error) => {
    console.error(error)
    process.exitCode = 1
    app.quit()
  })
})
