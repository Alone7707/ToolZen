/**
 * AI 对话「发送即清空输入框」冒烟。
 *
 * 核心断言是同一帧上的组合：回复仍在进行中（存在停止按钮）时，输入框与待发附件已经清空，
 * 而内容已经作为用户气泡进了会话。旧实现要等 generate 整段跑完才清，那时停止按钮早就没了，
 * 这几条断言会直接失败——所以这个脚本能真正卡住「等回复结束才清空」的回归。
 *
 * 跑法：pnpm run smoke:ai-draft
 */
import { app, BrowserWindow } from 'electron'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。
// Electron 的 localStorage 落在 userData 目录里，多次运行互相残留；给每次运行一个一次性
// profile，免得上一轮留下的会话与草稿渗进来。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-ai-draft-')))

/** 本次发送的正文，断言时按它在页面文本里找气泡。 */
const DRAFT_TEXT = '冒烟发送正文：发送后输入框应当立刻为空'
const ATTACH_TEXT_NAME = '冒烟附件.txt'
const ATTACH_IMAGE_NAME = '冒烟图片.png'
const ATTACH_TEXT_BODY = '冒烟附件正文'
const REPLY_TEXT = '冒烟回复内容'
/** 1×1 透明 PNG，用来走一遍图片附件的真实读取路径。 */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

/** 回复「进行中」的窗口：第一个增量 1.2s、结束 3s，中间那一帧足够量一次。 */
const FIRST_CHUNK_MS = 1200
const DONE_MS = 3000

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 把当前窗口拍下来，供肉眼核对。 */
async function shoot(window, name) {
  const image = await window.webContents.capturePage()
  // 当前窗口的截图。
  const file = resolve(shotDir, name + '.png')
  writeFileSync(file, image.toPNG())
  console.log('已写出', file)
}

/** 反复问同一句，直到拿到真值或超时。 */
async function waitFor(window, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  // 本次等待的截止时间。
  let last = null
  while (Date.now() < deadline) {
    last = await window.webContents.executeJavaScript(expression)
    if (last) return last
    await settle(100)
  }
  throw new Error('等不到：' + label + '，最后一次读到 ' + JSON.stringify(last))
}

/** 写入登录态，并在已固定里放一个 AI 对话入口。 */
function buildSetupScript() {
  const now = new Date().toISOString()
  return `(() => {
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
    store.settings = Object.assign({}, store.settings, { theme: 'light', launcherLayout: 'grid' })
    // 固定项里放一个插件入口，点它就能进 AI 对话工作区。
    store.pinnedLaunchers = [{ id: 1, userId: 1, itemKey: 'plugin:ai_chat', itemType: 'plugin', title: 'AI 对话', description: '多模型对话', createdAt: ${JSON.stringify(now)} }]
    store.recentLaunchers = []
    localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
    return true
  })()`
}

/**
 * 把宿主的平台 AI 桥换成冒烟可控的慢流。
 *
 * browserMock 里平台 AI 服务是关掉的，直接发只会立刻落一个「不可用」的错误气泡，
 * 量不到「回复进行中」那一帧；这里补一份可用的模型配置，并把流式三件套换成自己的
 * 事件总线，由 startAiChat 按固定延时推增量与结束。
 */
function buildAiBridgeScript() {
  // 推给渲染层的分块是「上游原样转发的 SSE 文本」，解析器按空行分帧、按 data: 取 JSON，
  // 裸字符串推过去会被当成空帧丢掉（助手气泡最终是空的）。这里按 OpenAI 兼容的增量帧拼。
  const replyFrame = 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: REPLY_TEXT } }] }) + '\n\n'
  // 本次回复推给渲染层的那一帧 SSE。
  return `(() => {
    const api = window.toolzen
    if (!api) return { ok: false, reason: 'window.toolzen 不存在' }
    const listeners = { chunk: [], done: [], error: [] }
    const models = [{ id: 'smoke-model', label: '冒烟模型', kind: 'chat', dailyFreeLimit: 100, usedToday: 1, remaining: 99, unlimited: false }]
    window.__aiSmoke = { requests: [], chunks: [], doneCount: 0 }
    api.getAiChatConfig = async () => ({ loggedIn: true, enabled: true, reason: '', models, defaultModel: 'smoke-model' })
    api.getAiChatUsage = async () => ({ enabled: true, models })
    api.onAiChatChunk = (callback) => { listeners.chunk.push(callback); return () => {} }
    api.onAiChatDone = (callback) => { listeners.done.push(callback); return () => {} }
    api.onAiChatError = (callback) => { listeners.error.push(callback); return () => {} }
    api.startAiChat = async (payload) => {
      const requestId = 'smoke-' + (window.__aiSmoke.requests.length + 1)
      window.__aiSmoke.requests.push({ requestId, model: payload && payload.model })
      setTimeout(() => {
        window.__aiSmoke.chunks.push(requestId)
        listeners.chunk.forEach((callback) => callback({ requestId, chunk: ${JSON.stringify(replyFrame)} }))
      }, ${FIRST_CHUNK_MS})
      setTimeout(() => {
        window.__aiSmoke.doneCount += 1
        listeners.done.forEach((callback) => callback({ requestId, aborted: false }))
      }, ${DONE_MS})
      return requestId
    }
    api.abortAiChat = async () => true
    return { ok: true }
  })()`
}

/** 点已固定里的 AI 对话入口，进插件工作区。 */
const OPEN_PLUGIN_SCRIPT = `(() => {
  const tiles = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))
  const tile = tiles.find((node) => (((node.querySelector('strong') || {}).textContent) || '').trim() === 'AI 对话')
  if (!tile) return { ok: false, reason: '已固定里找不到 AI 对话入口' }
  tile.click()
  return { ok: true }
})()`

/** 输入正文并挂上两个附件（一个文本、一张图片），都走真实的 input / change 事件。 */
const COMPOSE_SCRIPT = `(() => {
  const input = document.querySelector('textarea.plugin-composer__input')
  if (!input) return { ok: false, reason: '找不到输入框' }
  // v-model 靠 input 事件回写，直接改 value 不生效。
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(input, ${JSON.stringify(DRAFT_TEXT)})
  input.dispatchEvent(new Event('input', { bubbles: true }))
  const fileInput = document.querySelector('.plugin-composer__file-input')
  if (!fileInput) return { ok: false, reason: '找不到附件输入框' }
  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(new File([${JSON.stringify(ATTACH_TEXT_BODY)}], ${JSON.stringify(ATTACH_TEXT_NAME)}, { type: 'text/plain' }))
  const png = Uint8Array.from(atob(${JSON.stringify(PNG_BASE64)}), (char) => char.charCodeAt(0))
  dataTransfer.items.add(new File([png], ${JSON.stringify(ATTACH_IMAGE_NAME)}, { type: 'image/png' }))
  fileInput.files = dataTransfer.files
  fileInput.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true, files: fileInput.files.length }
})()`

/** 点发送。 */
const SEND_SCRIPT = `(() => {
  const button = document.querySelector('.plugin-send')
  if (!button) return { ok: false, reason: '找不到发送按钮' }
  if (button.disabled) return { ok: false, reason: '发送按钮是禁用态' }
  button.click()
  return { ok: true }
})()`

/**
 * 量发送之后的状态。
 *
 * 气泡与回复都按页面文本判断，不去猜消息列表的类名；generating 用停止按钮的存在表示。
 */
const MEASURE_SENT_SCRIPT = `(() => {
  const text = document.body.innerText || ''
  return {
    draft: (document.querySelector('textarea.plugin-composer__input') || {}).value,
    chips: document.querySelectorAll('.plugin-file').length,
    attachmentsVisible: Boolean(document.querySelector('.plugin-composer__files')),
    generating: Boolean(document.querySelector('.plugin-send--stop')),
    sendDisabled: (document.querySelector('.plugin-send') || { disabled: null }).disabled,
    hasSentBubble: text.includes(${JSON.stringify(DRAFT_TEXT)}),
    hasAttachmentName: text.includes(${JSON.stringify(ATTACH_TEXT_NAME)}),
    replyShown: text.includes(${JSON.stringify(REPLY_TEXT)}),
    requests: (window.__aiSmoke && window.__aiSmoke.requests.length) || 0,
    doneCount: (window.__aiSmoke && window.__aiSmoke.doneCount) || 0,
    chatTail: text.slice(-160)
  }
})()`

async function run() {
  mkdirSync(shotDir, { recursive: true })
  const window = new BrowserWindow({
    width: 1080,
    height: 860,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })
  // 取证窗口。不挂 preload，渲染层走 browserMock。

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(rendererIndex)
    await settle(1200)
    // 先写样本再整体重载：browserMock 在模块初始化时读一次 localStorage。
    await window.webContents.executeJavaScript(buildSetupScript())
    window.reload()
    await settle(1800)

    // ---- 1. 换掉平台 AI 桥，再点固定项进 AI 对话 ----
    const bridge = await window.webContents.executeJavaScript(buildAiBridgeScript())
    console.log('AI 桥：', JSON.stringify(bridge))
    assert(bridge.ok, '换 AI 桥失败：' + (bridge.reason || ''))

    const opened = await window.webContents.executeJavaScript(OPEN_PLUGIN_SCRIPT)
    console.log('打开插件：', JSON.stringify(opened))
    assert(opened.ok, '进不了 AI 对话：' + (opened.reason || ''))
    await waitFor(window, `Boolean(document.querySelector('textarea.plugin-composer__input'))`, 8000, 'AI 对话输入框')

    // ---- 2. 写一行正文 + 两个附件 ----
    const composed = await window.webContents.executeJavaScript(COMPOSE_SCRIPT)
    console.log('写入输入区：', JSON.stringify(composed))
    assert(composed.ok, '输入区不可用：' + (composed.reason || ''))
    const ready = await waitFor(window, `(() => {
      const input = document.querySelector('textarea.plugin-composer__input')
      const button = document.querySelector('.plugin-send')
      const state = { draft: input ? input.value : '', chips: document.querySelectorAll('.plugin-file').length, canSend: Boolean(button) && !button.disabled }
      return state.draft && state.chips === 2 && state.canSend ? state : null
    })()`, 8000, '正文与两个附件都就位')
    console.log('发送前：', JSON.stringify(ready))
    assert(ready.chips === 2, '附件没挂上，实际 ' + ready.chips + ' 个')
    await shoot(window, 'ai-chat-before-send')

    // ---- 3. 发送，并在「回复进行中」那一帧量一次 ----
    const sent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    console.log('发送：', JSON.stringify(sent))
    assert(sent.ok, '发送没点上：' + (sent.reason || ''))
    await settle(500)

    const during = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('发送后（回复进行中）：', JSON.stringify(during))
    assert(during.requests === 1, '请求没发出去，requests=' + during.requests)
    assert(during.generating, '这一帧已经不是「回复进行中」了，量不到要验的时机')
    assert(during.draft === '', '回复还没结束，输入框就应当已经清空，实际还是 ' + JSON.stringify(during.draft))
    assert(during.chips === 0 && !during.attachmentsVisible, '回复还没结束，附件就应当已经清空，实际还剩 ' + during.chips + ' 个')
    assert(during.hasSentBubble, '正文没有进会话：会话里找不到刚发的内容')
    assert(during.hasAttachmentName, '附件名没有跟着进会话气泡')
    assert(!during.replyShown, '回复已经出来了，这一帧不再是「进行中」')
    await shoot(window, 'ai-chat-sent-cleared')

    // ---- 4. 回复结束后：气泡还在，停止按钮消失，输入框可以接着用 ----
    const finished = await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      return state.doneCount >= 1 && !state.generating ? state : null
    })()`, 12000, '回复结束')
    console.log('回复结束：', JSON.stringify(finished))
    assert(finished.replyShown, '回复内容没出现在会话里，会话末尾是：' + JSON.stringify(finished.chatTail))
    assert(finished.hasSentBubble && finished.hasAttachmentName, '回复结束后，刚才那条提问与附件名应当还在')
    assert(finished.draft === '', '回复结束后输入框仍应当是空的（内容已经作为气泡发出去了）')
    assert(finished.sendDisabled, '空输入框下发送按钮应当是禁用态')
    await shoot(window, 'ai-chat-reply-done')

    // ---- 5. 接着再输入一条：输入框没有被上一轮卡住 ----
    const typed = await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('textarea.plugin-composer__input')
      if (!input) return { ok: false, reason: '找不到输入框' }
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(input, '第二轮正文')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return { ok: true }
    })()`)
    assert(typed.ok, '第二轮输入失败：' + (typed.reason || ''))
    // 按钮的禁用态是 canSend 算出来的，要等 Vue 重渲染之后再读，否则读到的是上一帧。
    await settle(250)
    const again = await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('textarea.plugin-composer__input')
      const button = document.querySelector('.plugin-send')
      return { draft: input ? input.value : null, canSend: Boolean(button) && !button.disabled }
    })()`)
    console.log('第二轮输入：', JSON.stringify(again))
    assert(again.draft === '第二轮正文', '第二轮正文没进输入框，实际 ' + JSON.stringify(again.draft))
    assert(again.canSend, '第二轮输入不可用，输入框被上一轮卡住了')

    console.log('\nsmoke-ai-draft: ok')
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
