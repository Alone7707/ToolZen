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
/** 生成期间提交的那条：应当进排队，等当前这轮结束再自动发出。 */
const QUEUE_TEXT = '排队正文：先提交的一条'
/** 后提交的一条：拖动之后它要排到最前面，因此要先发出去。 */
const QUEUE_TEXT_2 = '排队二号：拖到最前之后应当先发'
/** 撤排队正文：这条排上之后要撤掉。 */
const CANCELLED_TEXT = '撤排队正文：这条排上之后要撤掉'
/** 「修改」用例：正在生成的那一轮正文。 */
const EDIT_ROUND_TEXT = '修改用例正文：这一轮生成期间排一条再取回'
/** 被取回输入框修改的那条排队消息。 */
const EDIT_QUEUE_TEXT = '待取回修改的排队正文'
/** 「插话」用例：正在生成的那一轮正文。 */
const INTERJECT_ROUND_TEXT = '插话用例正文：这一轮会被插话打断'
/** 插话用例里原本排在前面的一条。 */
const INTERJECT_FIRST_TEXT = '插话甲：原本排在前面，插话后仍要轮到它'
/** 插话用例里被点了插话的那条：要越过甲先发出去。 */
const INTERJECT_SECOND_TEXT = '插话乙：点了插话就要立刻发'
/** 通知用例：用户正看着对话时的那一轮正文。 */
const NOTIFY_WATCHING_TEXT = '通知用例：看着的时候不该弹'
/** 通知用例：用户已经切走（窗口不激活）时的那一轮正文。 */
const NOTIFY_AWAY_TEXT = '通知用例：切走之后要弹系统通知'
/** 通知用例：主窗口还在前台、但用户已经回到启动器页面的那一轮正文。 */
const NOTIFY_BACK_TEXT = '通知用例：回到启动器之后也要弹'
/** 通知用例：人不在时排了两条，只该提醒最后那一次。 */
const NOTIFY_QUEUE_FIRST_TEXT = '通知用例：排队第一条（不该单独提醒）'
/** 通知用例：排队的第二条，它结束后才提醒。 */
const NOTIFY_QUEUE_SECOND_TEXT = '通知用例：排队第二条（它的结束才提醒）'
/** 读系统通知记录。 */
const READ_NOTIFICATIONS_SCRIPT = '(() => window.__notifications || [])()'
/** 1×1 透明 PNG，用来走一遍图片附件的真实读取路径。 */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

/** 回复「进行中」的窗口：第一个增量 1.2s、结束 3.6s。
 *  拖动排队那一步必须在当前这轮结束之前做完，窗口留得比它宽裕一些。 */
const FIRST_CHUNK_MS = 1200
/** 排队的每一轮也按这个时长走。 */
const DONE_MS = 3600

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
      const messages = (payload && payload.messages) || []
      // 这一次请求带上去的最后一条用户消息：用来核对排队按什么次序发出。
      const lastUser = [...messages].reverse().find((item) => item && item.role === 'user')
      const content = lastUser ? lastUser.content : ''
      const requestId = 'smoke-' + (window.__aiSmoke.requests.length + 1)
      window.__aiSmoke.requests.push({ requestId, model: payload && payload.model, lastUser: typeof content === 'string' ? content : JSON.stringify(content) })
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
    // 回复结束时本插件会问「用户还在不在看」：宿主窗口激活状态由冒烟控制，
    // 系统通知记在 __notifications 里，好断言到底发没发、发的是什么。
    window.__notifications = []
    window.__aiSmokeWindowActive = true
    api.isWindowActive = async () => window.__aiSmokeWindowActive !== false
    api.showNotification = async (payload) => {
      window.__notifications.push(payload)
      return true
    }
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

/** 往输入框里写一段文字（v-model 靠 input 事件回写）。 */
function buildTypeScript(text) {
  return `(() => {
    const input = document.querySelector('textarea.plugin-composer__input')
    if (!input) return { ok: false, reason: '找不到输入框' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(text)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true }
  })()`
}

/** 挂一张图片附件（走真实附件输入框）。 */
function buildAttachImageScript(name) {
  return `(() => {
    const fileInput = document.querySelector('.plugin-composer__file-input')
    if (!fileInput) return { ok: false, reason: '找不到附件输入框' }
    const bytes = Uint8Array.from(atob(${JSON.stringify(PNG_BASE64)}), (char) => char.charCodeAt(0))
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: 'image/png' }))
    fileInput.files = dataTransfer.files
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true }
  })()`
}

/** 在输入框上派发一次按键。 */
function buildKeyScript(key) {
  return `(() => {
    const input = document.querySelector('textarea.plugin-composer__input')
    if (!input) return { ok: false, reason: '找不到输入框' }
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))
    return { ok: true }
  })()`
}

/** 点发送（生成中点的是那个「排队」键，要排掉左边同名的停止键）。 */
const SEND_SCRIPT = `(() => {
  const button = document.querySelector('.plugin-send:not(.plugin-send--stop)')
  if (!button) return { ok: false, reason: '找不到发送按钮' }
  if (button.disabled) return { ok: false, reason: '发送按钮是禁用态' }
  button.click()
  return { ok: true }
})()`

/** 拖起一条排队条目，返回落点坐标（由 pointFn 用当时的行矩形算）。 */
function buildQueueDragScript(fromIndex, pointFn) {
  return `(() => {
    const rows = Array.from(document.querySelectorAll('.plugin-queue__item'))
    const source = rows[${fromIndex}]
    if (!source) return { ok: false, reason: '找不到第 ${fromIndex} 条排队条目，实际 ' + rows.length + ' 条' }
    const rect = source.getBoundingClientRect()
    const dataTransfer = new DataTransfer()
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }))
    return { ok: true, dataTypes: Array.from(dataTransfer.types), point: ${pointFn} }
  })()`
}

/** 悬停那一帧的量测：拖动态与落点提示条各在哪一条上。 */
const QUEUE_CARET_SCRIPT = `(() => {
  return Array.from(document.querySelectorAll('.plugin-queue__item')).map((node, index) => ({
    index,
    dragging: node.classList.contains('is-dragging'),
    before: node.classList.contains('is-drop-before'),
    after: node.classList.contains('is-drop-after')
  }))
})()`

/** 点某条排队行上的某个操作钮（edit / interject / remove）。 */
function buildQueueActionScript(index, kind) {
  return `(() => {
    const rows = Array.from(document.querySelectorAll('.plugin-queue__item'))
    const row = rows[${index}]
    if (!row) return { ok: false, reason: '找不到第 ${index} 条排队条目，实际 ' + rows.length + ' 条' }
    const button = row.querySelector('.plugin-queue__${kind}')
    if (!button) return { ok: false, reason: '这一条上没有 ${kind} 钮' }
    const rect = button.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return { ok: false, reason: '${kind} 钮没有面积：' + Math.round(rect.width) + 'x' + Math.round(rect.height) }
    button.click()
    return { ok: true }
  })()`
}

/** 读每次请求带上去的最后一条用户消息，用来核对排队按什么次序发出。 */
const READ_REQUESTS_SCRIPT = `(() => (window.__aiSmoke ? window.__aiSmoke.requests.map((item) => ({ requestId: item.requestId, lastUser: item.lastUser })) : []))()`

/**
 * 点一下排队标题栏（折叠开关），并带回点之前的状态和输入区几何。
 *
 * 输入区的几何是这次改动最要紧的那条证据：排队浮层脱离标准流之后，不管展开还是折叠，
 * 输入框自己都不该挪动一分。
 */
const QUEUE_FOLD_SCRIPT = `(() => {
  const head = document.querySelector('.plugin-queue__head')
  if (!head) return { ok: false, reason: '没有排队标题栏' }
  const list = document.querySelector('.plugin-queue__list')
  const composer = document.querySelector('.plugin-composer')
  const rect = composer.getBoundingClientRect()
  const state = {
    ok: true,
    expanded: head.getAttribute('aria-expanded'),
    listDisplayed: Boolean(list && list.getClientRects().length),
    composerTop: rect.top,
    composerHeight: rect.height
  }
  head.click()
  return state
})()`

/** 排队浮层这一帧的几何：标题、列表显示与否、浮层与输入区的位置、条目的位置。 */
const MEASURE_QUEUE_FOLD_SCRIPT = `(() => {
  const box = (node) => {
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), h: Math.round(rect.height), w: Math.round(rect.width) }
  }
  const head = document.querySelector('.plugin-queue__head')
  const list = document.querySelector('.plugin-queue__list')
  return {
    expanded: head ? head.getAttribute('aria-expanded') : null,
    headText: head ? head.innerText.trim() : '',
    listDisplayed: Boolean(list && list.getClientRects().length),
    panelRect: box(document.querySelector('.plugin-composer__queue')),
    composerRect: box(document.querySelector('.plugin-composer')),
    // 箭头是这一块的折叠提示：折起来要朝上（点它是展开），展开时朝下（点它是往下折）。
    // 这里量的是类挂没挂上，外加样式表里那条翻转规则在不在 —— 不去量计算后的 transform：
    // 烟测窗口可能被系统当成被遮挡，渲染被节流，CSS 过渡根本不推进，计算值会一直停在
    // 恒等矩阵上，那种量法只会得到一个假失败。
    chevronCollapsed: (() => {
      const node = document.querySelector('.plugin-queue__chevron')
      return node ? node.classList.contains('is-collapsed') : null
    })(),
    chevronRotateRule: (() => {
      const found = []
      let scanned = 0
      const scan = (rules) => {
        for (const rule of Array.from(rules || [])) {
          scanned += 1
          const selector = rule.selectorText || ''
          const transform = (rule.style && rule.style.transform) || ''
          if (selector.includes('plugin-queue__chevron')) found.push(selector + ' => ' + transform)
          // 用 includes 而不是正则：这一段是模板字符串里的脚本，正则里的反斜杠转义
          // 会被模板字面量先吃掉一层（\s 变成 s），写出来的是另一条正则，还查不出问题。
          if (selector.includes('.plugin-queue__chevron.is-collapsed') && transform.includes('rotate') && transform.includes('180')) return true
          // 嵌套规则（@media 之类）要进一层。注意别用「if (rule.cssRules)」判断：
          // 现在每条普通样式规则也带一个空的 cssRules，那样写会把所有规则都跳过。
          const nested = rule.cssRules
          if (nested && nested.length && scan(nested)) return true
        }
        return false
      }
      const sheets = Array.from(document.styleSheets)
      const ok = sheets.some((sheet) => {
        try {
          return scan(sheet.cssRules)
        } catch {
          return false
        }
      })
      return { ok, sheets: sheets.length, scanned, found }
    })(),
    // 折叠这一下不该把正在打字的人赶出输入区：点完光标要回到输入框里。
    activeEl: (() => {
      const node = document.activeElement
      return node ? String(node.className || node.tagName) : null
    })(),
    rowRects: Array.from(document.querySelectorAll('.plugin-queue__item')).map(box)
  }
})()`

/**
 * 量发送之后的状态。
 *
 * 气泡与回复都按页面文本判断，不去猜消息列表的类名；generating 用停止按钮的存在表示。
 */
const MEASURE_SENT_SCRIPT = `(() => {
  const text = document.body.innerText || ''
  const conversation = (document.querySelector('.plugin-chat__messages') || {}).innerText || ''
  const queueItems = Array.from(document.querySelectorAll('.plugin-queue__item'))
  return {
    draft: (document.querySelector('textarea.plugin-composer__input') || {}).value,
    // 输入区还在不在：用来识破「插件被宿主关掉、量到的都是空」这类假通过。
    composerAlive: Boolean(document.querySelector('textarea.plugin-composer__input')),
    chips: document.querySelectorAll('.plugin-file').length,
    attachmentsVisible: Boolean(document.querySelector('.plugin-composer__files')),
    generating: Boolean(document.querySelector('.plugin-send--stop')),
    sendQueueButton: Boolean(document.querySelector('.plugin-send:not(.plugin-send--stop)')),
    // 「生成中且有草稿」——此刻那个按钮位换成了排队发送键。
    // 单看 stop 键判断不了这件事：打字之后 stop 键就不在了，而生成其实还在继续。
    queueMode: Boolean(document.querySelector('.plugin-send--queue')),
    sendDisabled: (document.querySelector('.plugin-send:not(.plugin-send--stop)') || { disabled: null }).disabled,
    hasSentBubble: text.includes(${JSON.stringify(DRAFT_TEXT)}),
    hasAttachmentName: text.includes(${JSON.stringify(ATTACH_TEXT_NAME)}),
    replyShown: text.includes(${JSON.stringify(REPLY_TEXT)}),
    queueCount: queueItems.length,
    queueTexts: Array.from(document.querySelectorAll('.plugin-queue__item .plugin-queue__text')).map((node) => node.innerText.trim()),
    // 纵排的硬证据：各行左边界一致、上边界递增。横排回归的话这两条立刻不成立。
    queueRows: Array.from(document.querySelectorAll('.plugin-queue__item')).map((node) => {
      const rect = node.getBoundingClientRect()
      return { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width) }
    }),
    queueHead: (document.querySelector('.plugin-queue__head') || {}).innerText || '',
    // 每条排队的三个操作钮必须真的有面积、且落在这一行里：往窄行里再塞两个钮，
    // 很容易把它们挤出去或压成 0 宽——那时用户看不见也就点不到。
    queueActions: Array.from(document.querySelectorAll('.plugin-queue__item')).map((row) => {
      const rowRect = row.getBoundingClientRect()
      return ['edit', 'interject', 'remove'].map((kind) => {
        const node = row.querySelector('.plugin-queue__' + kind)
        if (!node) return { kind, missing: true }
        const rect = node.getBoundingClientRect()
        // 图标本身也要有形状与颜色：按钮有面积但里面的图形画不出来（空 path 之类），
        // 用户看到的就是一个空圈，这种事只有量图形包围盒才能发现。
        // 量整块 svg 而不是第一条 path：铅笔那类图标第一条 path 可能只是一段横线（量出来高 0），
        // 取消钮更是文字字形没有 svg，所以两者分开记。
        const svg = node.querySelector('svg')
        const box = svg ? svg.getBBox() : null
        return {
          kind,
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          inside: rect.left >= rowRect.left - 1 && rect.right <= rowRect.right + 1 && rect.top >= rowRect.top - 1 && rect.bottom <= rowRect.bottom + 1,
          iconW: box ? Math.round(box.width * 10) / 10 : 0,
          iconH: box ? Math.round(box.height * 10) / 10 : 0,
          glyph: svg ? '' : (node.textContent || '').trim(),
          color: window.getComputedStyle(node).color
        }
      })
    }),
    // 排队区必须真的画在输入区里：光有节点不算数，被挤到可视区外就等于用户看不见、也撤不掉。
    queueRect: (() => {
      const node = document.querySelector('.plugin-composer__queue')
      if (!node) return null
      const rect = node.getBoundingClientRect()
      return { w: Math.round(rect.width), h: Math.round(rect.height), top: Math.round(rect.top), bottom: Math.round(rect.bottom) }
    })(),
    composerRect: (() => {
      const node = document.querySelector('.plugin-composer')
      if (!node) return null
      const rect = node.getBoundingClientRect()
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) }
    })(),
    // 排队浮层必须真的盖在会话区上面：它是脱离标准流的绝对定位层，要是被消息区压住，
    // 用户看得见却点不到（拖动、修改、插话全失效）。
    queueOverlayHit: (() => {
      const row = document.querySelector('.plugin-queue__item')
      if (!row) return null
      const rect = row.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return {
        insideQueue: Boolean(hit && hit.closest && hit.closest('.plugin-composer__queue')),
        hit: hit ? String(hit.className || hit.tagName) : ''
      }
    })(),
    // 浮层要真的把下面的会话盖住：底色得是不透明的，否则底下的文字会透上来糊成一片。
    queuePanelPaint: (() => {
      const node = document.querySelector('.plugin-composer__queue')
      if (!node) return null
      const style = window.getComputedStyle(node)
      return { bg: style.backgroundColor, opacity: style.opacity, borderTop: style.borderTopWidth, position: style.position }
    })(),
    conversation,
    requests: (window.__aiSmoke && window.__aiSmoke.requests.length) || 0,
    doneCount: (window.__aiSmoke && window.__aiSmoke.doneCount) || 0,
    chatTail: text.slice(-160)
  }
})()`

/**
 * 记录整轮里出现过的所有状态提示。
 *
 * 插件的 toast 走 `emit('status')` → 宿主 App.vue 的 setStatus → 页面上那个
 * `.global-status-toast`。它可能只亮两三秒，所以用 MutationObserver 全程记账，
 * 而不是在某一帧去数——「点了不该弹提示」这种断言必须做到一条都不漏。
 * 用 textContent 而不是 innerText：插件视图盖在上面时 innerText 会按可见性返回空。
 */
const TOAST_WATCH_SCRIPT = `(() => {
  window.__toastLog = []
  const record = () => {
    const node = document.querySelector('[data-testid="global-status-toast"]')
    const text = node ? String(node.textContent || '').trim() : ''
    if (text && window.__toastLog[window.__toastLog.length - 1] !== text) window.__toastLog.push(text)
  }
  record()
  window.__toastObserver = new MutationObserver(record)
  window.__toastObserver.observe(document.body, { childList: true, subtree: true, characterData: true })
  return true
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
    // 从这一刻起记录所有状态提示（插件操作钮点下去不该弹提示，要一条都不漏地验）。
    await window.webContents.executeJavaScript(TOAST_WATCH_SCRIPT)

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
    // 一个按钮位按状态换角色：生成中且输入框空着时它是「停止」，打字之后才变成排队的发送键。
    // 并排摆两个键会让人犹豫点哪个，而这两个动作本就互斥（见 ChatView 里那段注释）。
    // 所以这里断言的是「此刻是停止、不是发送」，排队那条路在下一步（打完字再发）验。
    assert(!during.sendQueueButton, '输入框空着时不该摆出发送键，实际两个键同时在')
    assert(during.draft === '', '回复还没结束，输入框就应当已经清空，实际还是 ' + JSON.stringify(during.draft))
    assert(during.chips === 0 && !during.attachmentsVisible, '回复还没结束，附件就应当已经清空，实际还剩 ' + during.chips + ' 个')
    assert(during.hasSentBubble, '正文没有进会话：会话里找不到刚发的内容')
    assert(during.hasAttachmentName, '附件名没有跟着进会话气泡')
    assert(!during.replyShown, '回复已经出来了，这一帧不再是「进行中」')
    await shoot(window, 'ai-chat-sent-cleared')

    // ---- 4. 回复进行中再提交两条：进排队，输入框照样立刻清空，气泡先不出现 ----
    for (const text of [QUEUE_TEXT, QUEUE_TEXT_2]) {
      const typed = await window.webContents.executeJavaScript(buildTypeScript(text))
      assert(typed.ok, '排队输入失败：' + (typed.reason || ''))
      // 按钮的禁用态是 canSend 算出来的，要等 Vue 重渲染之后再读。
      await settle(250)
      const ready = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
      // 判据是「按钮位已换成排队发送键」——那正是「生成中且有草稿」这个状态本身。
      // 不能拿 stop 键判：打完字它就被换下去了，而生成其实还在继续。
      assert(ready.queueMode, '这一帧应当仍在生成中且有草稿（按钮应当处于排队态）')
      assert(!ready.sendDisabled, '生成中仍然要能提交（排队），发送键不该被禁用')
      const clicked = await window.webContents.executeJavaScript(SEND_SCRIPT)
      assert(clicked.ok, '排队没点上：' + (clicked.reason || ''))
      await settle(350)
    }
    const queued = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('排队后：', JSON.stringify({ draft: queued.draft, generating: queued.generating, queueCount: queued.queueCount, queueTexts: queued.queueTexts, queueHead: queued.queueHead, requests: queued.requests }))
    assert(queued.generating, '排队这一帧应当仍在生成中')
    assert(queued.draft === '', '排队之后输入框也应当立刻清空，实际还是 ' + JSON.stringify(queued.draft))
    assert(queued.queueCount === 2, '排队条数应当是 2，实际 ' + queued.queueCount)
    assert(queued.queueTexts[0] === QUEUE_TEXT && queued.queueTexts[1] === QUEUE_TEXT_2, '排队区应当按提交顺序纵排，实际 ' + JSON.stringify(queued.queueTexts))
    assert(queued.queueHead.includes('已排队 2 条'), '排队区缺少条数提示，实际 ' + JSON.stringify(queued.queueHead))
    assert(
      queued.queueRows.length === 2 && queued.queueRows[0].top < queued.queueRows[1].top && queued.queueRows[0].left === queued.queueRows[1].left,
      '排队区应当是纵排一列，实际各行位置 ' + JSON.stringify(queued.queueRows)
    )
    assert(queued.queueRect && queued.queueRect.w > 0 && queued.queueRect.h > 0, '排队区没画出来（尺寸为 0）：' + JSON.stringify(queued.queueRect))
    // 脱离标准流以后，排队浮层贴在输入区上缘之上，而不是把输入区往下推。
    assert(
      queued.composerRect && queued.queueRect.bottom <= queued.composerRect.top,
      '排队浮层应当贴在输入区上缘之上，实际 ' + JSON.stringify({ queue: queued.queueRect, composer: queued.composerRect })
    )
    // 「不占高度」的硬证据：排上两条之后，输入区自身的位置和高度一点没变。
    assert(
      during.composerRect && queued.composerRect
        && Math.abs(queued.composerRect.top - during.composerRect.top) < 1
        && Math.abs(queued.composerRect.bottom - during.composerRect.bottom) < 1,
      '排队列表不该把输入区顶上去：排队前后输入区位置应当一致，实际 ' + JSON.stringify({ before: during.composerRect, after: queued.composerRect })
    )
    assert(
      queued.queueOverlayHit && queued.queueOverlayHit.insideQueue,
      '排队浮层没有盖在会话区上面（被别的层挡住了就点不到）：' + JSON.stringify(queued.queueOverlayHit)
    )
    const paint = queued.queuePanelPaint || {}
    // rgb(...) 不带 alpha，rgba(...,1) 是全不透明；其它情况都是「能让底下的字透上来」。
    const opaquePanel = /^rgb\(/.test(String(paint.bg)) || /,\s*1\)$/.test(String(paint.bg))
    assert(
      paint.position === 'absolute' && opaquePanel && paint.opacity === '1' && parseFloat(paint.borderTop) > 0,
      '排队浮层应当是脱离标准流的不透明层（透明底会把会话文字透上来）：' + JSON.stringify(paint)
    )
    assert(!queued.conversation.includes(QUEUE_TEXT) && !queued.conversation.includes(QUEUE_TEXT_2), '还没轮到的排队消息不该先出现在会话里')
    assert(queued.requests === 1, '排队期间不该新起请求，requests=' + queued.requests)
    await shoot(window, 'ai-chat-queued')

    // ---- 4b. 拖动排队列表：把第二条拖到最前面 ----
    const queueDrag = await window.webContents.executeJavaScript(buildQueueDragScript(1, `(() => {
      const first = document.querySelectorAll('.plugin-queue__item')[0]
      const rect = first.getBoundingClientRect()
      // 第一条的上四分之一：落点应当插到它之前。
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.25 }
    })()`))
    console.log('排队拖动 dragstart：', JSON.stringify(queueDrag))
    assert(queueDrag.ok, '拖不起排队条目：' + (queueDrag.reason || ''))
    assert(queueDrag.dataTypes.includes('text/plain'), 'dragstart 没写 dataTransfer：Chromium 下松手会走默认行为')
    await settle(120)
    await window.webContents.executeJavaScript(`(() => {
      const list = document.querySelector('.plugin-queue__list')
      list.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: ${queueDrag.point.x}, clientY: ${queueDrag.point.y} }))
      return true
    })()`)
    await settle(120)
    const queueCaret = await window.webContents.executeJavaScript(QUEUE_CARET_SCRIPT)
    console.log('排队拖动提示条：', JSON.stringify(queueCaret))
    assert(queueCaret.length === 2, '拖动途中排队条数变了（当前这轮已经结束把第一条发走了），实际 ' + queueCaret.length + ' 条')
    assert(queueCaret[1].dragging, '被拖的第二条应当进入拖动态')
    assert(queueCaret[0] && queueCaret[0].before, '落点在最前面时，提示条应当亮在第一条上缘')
    assert(queueCaret.filter((row) => row.before || row.after).length === 1, '提示条只该亮一处：' + JSON.stringify(queueCaret))
    await shoot(window, 'ai-chat-queue-drag')
    await window.webContents.executeJavaScript(`(() => {
      const list = document.querySelector('.plugin-queue__list')
      list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }))
      return true
    })()`)
    await settle(300)
    const reordered = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('排队拖动后：', JSON.stringify(reordered.queueTexts))
    assert(
      reordered.queueTexts[0] === QUEUE_TEXT_2 && reordered.queueTexts[1] === QUEUE_TEXT,
      '拖动之后次序应当是「二号、正文」，实际 ' + JSON.stringify(reordered.queueTexts)
    )
    assert(reordered.queueCount === 2, '拖动不该改变条数，实际 ' + reordered.queueCount)
    assert(reordered.requests === 1, '拖动排序不该新起请求，requests=' + reordered.requests)

    // ---- 5. 当前这轮结束后，排队的两条按拖动后的次序依次自动发出 ----
    const drained = await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      return state.requests >= 3 && state.queueCount === 0 ? state : null
    })()`, 30000, '排队的两条都被自动发出')
    const requestLog = await window.webContents.executeJavaScript(READ_REQUESTS_SCRIPT)
    console.log('请求次序：', JSON.stringify(requestLog.map((item) => item.lastUser)))
    assert(drained.queueCount === 0, '发出之后排队区应当空了')
    assert(requestLog.length === 3, '应当一共三个请求（首发 + 排队两条），实际 ' + requestLog.length)
    assert(requestLog[1].lastUser.includes(QUEUE_TEXT_2), '先发的应当是拖动后排到最前的那条，实际 ' + JSON.stringify(requestLog[1].lastUser))
    assert(requestLog[2].lastUser.includes(QUEUE_TEXT), '后发的应当是原来排第一的那条，实际 ' + JSON.stringify(requestLog[2].lastUser))
    assert(drained.conversation.includes(QUEUE_TEXT) && drained.conversation.includes(QUEUE_TEXT_2), '两条排队消息都应当进了会话')

    // ---- 6. 排队之后能撤掉：撤掉的那条不会发出去 ----
    assert(drained.generating, '这一帧应当是排队最后一条正在生成，才谈得上撤下一条')
    const cancelTyped = await window.webContents.executeJavaScript(buildTypeScript(CANCELLED_TEXT))
    assert(cancelTyped.ok, '撤销用例输入失败：' + (cancelTyped.reason || ''))
    await settle(250)
    const cancelSent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(cancelSent.ok, '撤销用例的排队没点上：' + (cancelSent.reason || ''))
    await settle(350)
    const cancelQueued = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    assert(cancelQueued.queueCount === 1, '这一条应当先排上队，实际 ' + cancelQueued.queueCount)

    // ---- 6b. 往下折叠：点标题，列表消失、只剩输入框上方那一条，输入区位置纹丝不动 ----
    const foldBefore = await window.webContents.executeJavaScript(QUEUE_FOLD_SCRIPT)
    assert(foldBefore.ok, '找不到排队标题栏：' + (foldBefore.reason || ''))
    assert(foldBefore.expanded === 'true' && foldBefore.listDisplayed, '折叠前排队列表应当是展开的：' + JSON.stringify(foldBefore))
    await settle(200)
    const folded = await window.webContents.executeJavaScript(MEASURE_QUEUE_FOLD_SCRIPT)
    console.log('折叠后：', JSON.stringify({ head: folded.headText, listDisplayed: folded.listDisplayed, panel: folded.panelRect, composer: folded.composerRect }))
    assert(folded.expanded === 'false', '点标题之后 aria-expanded 应当是 false，实际 ' + folded.expanded)
    assert(!folded.listDisplayed, '折叠之后列表不该再占位置（display:none）')
    assert(folded.panelRect && folded.panelRect.h > 0 && folded.panelRect.h < 40, '折叠之后应当只剩细杆一条，实际高 ' + (folded.panelRect && folded.panelRect.h))
    assert(
      folded.panelRect && folded.composerRect && folded.panelRect.bottom <= folded.composerRect.top,
      '折叠之后那条也该停在输入框上方，实际 ' + JSON.stringify({ panel: folded.panelRect, composer: folded.composerRect })
    )
    assert(
      folded.headText.includes('已排队 1 条') && folded.headText.includes(CANCELLED_TEXT.slice(0, 6)),
      '折叠之后标题要把排的是什么带出来（否则像被清空了），实际 ' + JSON.stringify(folded.headText)
    )
    assert(
      Math.abs(folded.composerRect.top - foldBefore.composerTop) < 1 && Math.abs(folded.composerRect.h - foldBefore.composerHeight) < 1,
      '折叠全程输入区不该动：实际 ' + JSON.stringify({ before: { top: foldBefore.composerTop, h: foldBefore.composerHeight }, after: folded.composerRect })
    )
    assert(
      folded.chevronCollapsed === true && folded.chevronRotateRule && folded.chevronRotateRule.ok === true,
      '折叠之后箭头要翻转朝上（点它是展开）：类与翻转规则都得在，实际 ' + JSON.stringify({ collapsed: folded.chevronCollapsed, rule: folded.chevronRotateRule })
    )
    assert(
      String(folded.activeEl).includes('plugin-composer__input'),
      '折叠这一下不该把光标赶出输入区，实际焦点在：' + JSON.stringify(folded.activeEl)
    )
    await shoot(window, 'ai-chat-queue-folded')

    // ---- 6c. 再点一次展开回来：条目还在、还能撤 ----
    await window.webContents.executeJavaScript(QUEUE_FOLD_SCRIPT)
    await settle(200)
    const unfolded = await window.webContents.executeJavaScript(MEASURE_QUEUE_FOLD_SCRIPT)
    assert(unfolded.expanded === 'true' && unfolded.listDisplayed, '再点一次应当展开回来：' + JSON.stringify(unfolded))
    assert(
      unfolded.chevronCollapsed === false,
      '展开之后箭头要指回下方（点它是往下折），实际还挂着折叠类：' + JSON.stringify(unfolded.chevronCollapsed)
    )
    assert(
      unfolded.rowRects.length === 1 && unfolded.rowRects[0].h > 0,
      '展开之后排队条目要回来，实际 ' + JSON.stringify(unfolded.rowRects)
    )

    const removed = await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('.plugin-queue__remove')
      if (!button) return false
      button.click()
      return true
    })()`)
    assert(removed, '找不到排队条上的取消键')
    await settle(300)
    const afterRemove = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('撤销排队后：', JSON.stringify({ queueCount: afterRemove.queueCount, requests: afterRemove.requests }))
    assert(afterRemove.queueCount === 0, '撤掉之后排队区应当是空的，实际 ' + afterRemove.queueCount)

    const settled = await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      return !state.generating && state.doneCount >= 3 ? state : null
    })()`, 30000, '撤销用例这一轮结束')
    console.log('撤销用例收尾：', JSON.stringify({ requests: settled.requests, doneCount: settled.doneCount, generating: settled.generating }))
    assert(settled.requests === 3, '撤掉的排队消息不该产生新请求，requests=' + settled.requests)
    assert(!settled.conversation.includes(CANCELLED_TEXT), '撤掉的排队消息不该出现在会话里')
    assert(settled.conversation.includes(QUEUE_TEXT), '先前那条排队消息与它的回复应当还在会话里')
    await shoot(window, 'ai-chat-queue-removed')

    // ---- 7. 队列清空后，输入框照常可用 ----
    const againTyped = await window.webContents.executeJavaScript(buildTypeScript('第三轮正文'))
    assert(againTyped.ok, '第三轮输入失败：' + (againTyped.reason || ''))
    await settle(250)
    const again = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('第三轮输入：', JSON.stringify({ draft: again.draft, sendDisabled: again.sendDisabled }))
    assert(again.draft === '第三轮正文', '第三轮正文没进输入框，实际 ' + JSON.stringify(again.draft))
    assert(!again.sendDisabled, '第三轮输入后发送键应当可用，输入框被上一轮卡住了')

    // ---- 8. 退格删附件：正文空着时退格撤掉最后一个待发附件 ----
    await window.webContents.executeJavaScript(buildTypeScript(''))
    await settle(200)
    const attachOne = await window.webContents.executeJavaScript(buildAttachImageScript('退格图一.png'))
    assert(attachOne.ok, '挂附件失败：' + (attachOne.reason || ''))
    await settle(400)
    const beforeBackspace = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    assert(beforeBackspace.chips === 1, '应当挂上 1 个附件，实际 ' + beforeBackspace.chips)
    const backspaced = await window.webContents.executeJavaScript(buildKeyScript('Backspace'))
    assert(backspaced.ok, '退格派发失败：' + (backspaced.reason || ''))
    await settle(300)
    const afterBackspace = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('空框退格后：', JSON.stringify({ draft: afterBackspace.draft, chips: afterBackspace.chips }))
    assert(afterBackspace.chips === 0, '正文空着时按退格应当撤掉附件，实际还剩 ' + afterBackspace.chips + ' 个')
    assert(afterBackspace.draft === '', '退格撤附件不该改动正文')

    // ---- 9. 有正文时退格是删字，不能顺手把图片也吃掉 ----
    await window.webContents.executeJavaScript(buildAttachImageScript('退格图二.png'))
    await settle(300)
    await window.webContents.executeJavaScript(buildTypeScript('正文占位'))
    await settle(250)
    await window.webContents.executeJavaScript(buildKeyScript('Backspace'))
    await settle(300)
    const withDraft = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('有正文退格后：', JSON.stringify({ draft: withDraft.draft, chips: withDraft.chips }))
    assert(withDraft.chips === 1, '有正文时按退格不该撤附件')
    assert(withDraft.draft === '正文占位', '有正文时退格应当留给输入框自己处理，实际 ' + JSON.stringify(withDraft.draft))

    // ---- 10. Esc 收起全部待发附件 ----
    await window.webContents.executeJavaScript(buildAttachImageScript('退格图三.png'))
    await settle(400)
    const twoChips = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    assert(twoChips.chips === 2, '应当有 2 个附件，实际 ' + twoChips.chips)
    const escaped = await window.webContents.executeJavaScript(buildKeyScript('Escape'))
    assert(escaped.ok, 'Esc 派发失败：' + (escaped.reason || ''))
    await settle(300)
    const afterEscape = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('Esc 后：', JSON.stringify({ chips: afterEscape.chips, composerAlive: afterEscape.composerAlive }))
    assert(afterEscape.chips === 0, 'Esc 应当收起全部待发附件，实际还剩 ' + afterEscape.chips + ' 个')
    // 这条不能少：宿主 App.vue 的全局 Esc 是「回到启动器」，插件一旦被它关掉，
    // 上面的「附件数为 0」就是空跑出来的假通过。
    assert(afterEscape.composerAlive, 'Esc 之后插件被整个关掉了（说明按键冒泡到了宿主），附件为 0 只是假象')

    // ---- 11. 排队行的「修改」：把这条连同附件取回输入框，并且真的不再发出去 ----
    await window.webContents.executeJavaScript(buildTypeScript(EDIT_ROUND_TEXT))
    await settle(250)
    const editRoundSent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(editRoundSent.ok, '修改用例的第一轮没发出去：' + (editRoundSent.reason || ''))
    await settle(400)
    // 排队的那条带一个附件：验证附件也跟着回到输入区。
    const editTyped = await window.webContents.executeJavaScript(buildTypeScript(EDIT_QUEUE_TEXT))
    assert(editTyped.ok, '修改用例正文输入失败：' + (editTyped.reason || ''))
    const editAttached = await window.webContents.executeJavaScript(buildAttachImageScript('取回图.png'))
    assert(editAttached.ok, '修改用例挂附件失败：' + (editAttached.reason || ''))
    await settle(300)
    const editSent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(editSent.ok, '修改用例的排队没点上：' + (editSent.reason || ''))
    await settle(400)
    const editQueued = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('修改前排队：', JSON.stringify({ queueCount: editQueued.queueCount, queueTexts: editQueued.queueTexts, actions: editQueued.queueActions }))
    assert(editQueued.queueCount === 1, '修改用例应当先排上 1 条，实际 ' + editQueued.queueCount)
    const actions = (editQueued.queueActions[0] || [])
    assert(actions.length === 3 && actions.every((item) => !item.missing), '排队行上应当有修改/插话/取消三个钮，实际 ' + JSON.stringify(actions))
    assert(actions.every((item) => item.w > 0 && item.h > 0 && item.inside), '三个操作钮必须都画在这一行里且有面积，实际 ' + JSON.stringify(actions))
    const svgActions = actions.filter((item) => !item.glyph)
    // 绘图图标（修改 / 插话）。
    const glyphActions = actions.filter((item) => item.glyph)
    // 文字字形图标（取消的 ✕），没有 svg，只能看字形文本在不在。
    assert(svgActions.length === 2 && glyphActions.length === 1, '三个钮应当是「两个绘图图标 + 一个 ✕ 字形」，实际 ' + JSON.stringify(actions.map((item) => ({ kind: item.kind, glyph: item.glyph }))))
    assert(svgActions.every((item) => item.iconW >= 9 && item.iconH >= 9), '绘图图标的图形必须真的画出形状（空 path 会量出 0），实际 ' + JSON.stringify(svgActions.map((item) => ({ kind: item.kind, iconW: item.iconW, iconH: item.iconH }))))
    assert(actions.every((item) => !/rgba\(0, 0, 0, 0\)|transparent/.test(item.color)), '三个操作钮的图标必须有可见颜色，实际 ' + JSON.stringify(actions.map((item) => item.color)))
    const editClicked = await window.webContents.executeJavaScript(buildQueueActionScript(0, 'edit'))
    console.log('点修改：', JSON.stringify(editClicked))
    assert(editClicked.ok, '修改钮点不动：' + (editClicked.reason || ''))
    await settle(400)
    const afterEdit = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('取回输入框后：', JSON.stringify({ draft: afterEdit.draft, chips: afterEdit.chips, queueCount: afterEdit.queueCount, requests: afterEdit.requests }))
    assert(afterEdit.queueCount === 0, '取回输入框之后这条应当已从排队里移出，实际还剩 ' + afterEdit.queueCount + ' 条')
    assert(afterEdit.draft.includes(EDIT_QUEUE_TEXT), '取回的正文没进输入框，实际 ' + JSON.stringify(afterEdit.draft))
    assert(afterEdit.chips === 1, '取回时附件应当一起回到输入区，实际 ' + afterEdit.chips + ' 个')
    assert(afterEdit.requests === settled.requests + 1, '取回本身不该新起请求，requests=' + afterEdit.requests)
    await shoot(window, 'ai-chat-queue-edit')
    // 收走输入区（用已验过的退格手势撤附件），免得影响后面两条腿。
    await window.webContents.executeJavaScript(buildTypeScript(''))
    await settle(200)
    await window.webContents.executeJavaScript(buildKeyScript('Backspace'))
    await settle(250)
    const clearedForInterject = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    assert(clearedForInterject.chips === 0 && clearedForInterject.draft === '', '取回用例收尾没清干净：' + JSON.stringify({ chips: clearedForInterject.chips, draft: clearedForInterject.draft }))

    // 这一轮结束后被取回的那条绝不能自己发出去。
    const editSettled = await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      return !state.generating ? state : null
    })()`, 30000, '修改用例这一轮结束')
    const editRequests = await window.webContents.executeJavaScript(READ_REQUESTS_SCRIPT)
    console.log('修改用例收尾：', JSON.stringify({ requests: editRequests.map((item) => item.lastUser), queueCount: editSettled.queueCount }))
    assert(editRequests.length === afterEdit.requests, '被取回的那条不该再发出去，请求数从 ' + afterEdit.requests + ' 变成了 ' + editRequests.length)
    assert(!editSettled.conversation.includes(EDIT_QUEUE_TEXT), '被取回修改的消息不该出现在会话里')

    // ---- 12. 排队行的「插话」：打断当前回答，这条立刻发出去，其余排队次序不乱 ----
    await window.webContents.executeJavaScript(buildTypeScript(INTERJECT_ROUND_TEXT))
    await settle(250)
    const interjectRoundSent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(interjectRoundSent.ok, '插话用例的第一轮没发出去：' + (interjectRoundSent.reason || ''))
    await settle(400)
    const baseRequests = (await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)).requests
    // 先排两条，再对第二条插话：它要越过第一条先发，第一条仍留在队里等。
    for (const text of [INTERJECT_FIRST_TEXT, INTERJECT_SECOND_TEXT]) {
      await window.webContents.executeJavaScript(buildTypeScript(text))
      await settle(250)
      const queuedOne = await window.webContents.executeJavaScript(SEND_SCRIPT)
      assert(queuedOne.ok, '插话用例排队失败：' + (queuedOne.reason || ''))
      await settle(350)
    }
    const interjectQueued = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('插话前排队：', JSON.stringify({ queueTexts: interjectQueued.queueTexts, generating: interjectQueued.generating }))
    assert(interjectQueued.queueCount === 2, '插话用例应当先排上 2 条，实际 ' + interjectQueued.queueCount)
    assert(interjectQueued.generating, '插话这一帧应当仍在生成中，否则无话可插')
    const interjectClicked = await window.webContents.executeJavaScript(buildQueueActionScript(1, 'interject'))
    console.log('点插话：', JSON.stringify(interjectClicked))
    assert(interjectClicked.ok, '插话钮点不动：' + (interjectClicked.reason || ''))
    // 打断 + 接力发送，给足两个微任务与一次渲染的时间。
    await settle(600)
    const afterInterject = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    console.log('插话后：', JSON.stringify({
      queueCount: afterInterject.queueCount,
      queueTexts: afterInterject.queueTexts,
      requests: afterInterject.requests,
      stopped: afterInterject.conversation.includes('已停止')
    }))
    assert(afterInterject.queueCount === 1 && afterInterject.queueTexts[0] === INTERJECT_FIRST_TEXT, '插话的那条应当已经离开队伍、另一条仍在队里，实际 ' + JSON.stringify(afterInterject.queueTexts))
    assert(afterInterject.conversation.includes(INTERJECT_SECOND_TEXT), '插话的消息应当立刻进了会话')
    assert(afterInterject.requests === baseRequests + 1, '插话应当立刻起一个新请求，requests=' + afterInterject.requests)
    assert(afterInterject.conversation.includes('已停止'), '插话要打断当前回答，被掐掉的那轮应当标出「已停止」')
    await shoot(window, 'ai-chat-queue-interject')

    // 插话那条发完之后，原本排在它前面的那条要接着正常发出——插话不能把队伍弄丢。
    await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      return state.queueCount === 0 && state.requests >= ${baseRequests + 2} ? state : null
    })()`, 40000, '插话之后剩下的排队也被发出')
    const interjectLog = await window.webContents.executeJavaScript(READ_REQUESTS_SCRIPT)
    console.log('插话用例请求次序：', JSON.stringify(interjectLog.map((item) => item.lastUser)))
    assert(interjectLog[baseRequests].lastUser.includes(INTERJECT_SECOND_TEXT), '紧跟着插话发出去的应当是插话那条，实际 ' + JSON.stringify(interjectLog[baseRequests].lastUser))
    assert(interjectLog[baseRequests + 1].lastUser.includes(INTERJECT_FIRST_TEXT), '插话之后应当接着发原来排在前面那条，实际 ' + JSON.stringify(interjectLog[baseRequests + 1].lastUser))

    // ---- 13. 排队行的操作钮点下去不弹提示 ----
    const toastLog = await window.webContents.executeJavaScript('window.__toastLog || []')
    console.log('整轮出现过的提示：', JSON.stringify(toastLog))
    // 先证明这套观测是活的：排队提交本身就会弹一条「已排队…」，认不出它就说明后面
    // 「这些文案从不出现」是永远成立的空断言。
    assert(toastLog.some((item) => item.includes('已排队')), '整轮没记录到「已排队」提示，提示观测失效，后面的断言不可信：' + JSON.stringify(toastLog))
    const bannedToasts = ['已取回输入框', '已插话', '已发送']
    // 队列操作钮曾经弹过的那几句提示。
    const bannedHit = toastLog.find((item) => bannedToasts.some((word) => item.includes(word)))
    assert(!bannedHit, '排队行的操作钮点下去不该弹提示，却出现了：' + JSON.stringify(bannedHit))

    // ---- 14. 回复结束时用户正看着对话：不发系统通知 ----
    await window.webContents.executeJavaScript('window.__notifications = []; window.__aiSmokeWindowActive = true; true')
    await window.webContents.executeJavaScript(buildTypeScript(NOTIFY_WATCHING_TEXT))
    await settle(250)
    const watchingSent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(watchingSent.ok, '通知用例（看着）没发出去：' + (watchingSent.reason || ''))
    await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      return !state.generating ? state : null
    })()`, 30000, '通知用例（看着）这一轮结束')
    const watchingNotifications = await window.webContents.executeJavaScript(READ_NOTIFICATIONS_SCRIPT)
    console.log('看着时收到的通知：', JSON.stringify(watchingNotifications))
    assert(watchingNotifications.length === 0, '用户正看着对话，回复结束不该弹系统通知，实际 ' + JSON.stringify(watchingNotifications))

    // ---- 15. 用户切走了（宿主窗口不激活）：回复结束要弹系统通知 ----
    await window.webContents.executeJavaScript('window.__notifications = []; window.__aiSmokeWindowActive = false; true')
    await window.webContents.executeJavaScript(buildTypeScript(NOTIFY_AWAY_TEXT))
    await settle(250)
    const awaySent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(awaySent.ok, '通知用例（切走）没发出去：' + (awaySent.reason || ''))
    await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      return !state.generating ? state : null
    })()`, 30000, '通知用例（切走）这一轮结束')
    const awayNotifications = await window.webContents.executeJavaScript(READ_NOTIFICATIONS_SCRIPT)
    console.log('切走后收到的通知：', JSON.stringify(awayNotifications))
    assert(awayNotifications.length === 1, '切走之后回复结束应当恰好弹一条系统通知，实际 ' + JSON.stringify(awayNotifications))
    assert(String(awayNotifications[0].body || '').includes('回复已生成'), '通知正文应当说明回复已生成，实际 ' + JSON.stringify(awayNotifications[0]))
    assert(String(awayNotifications[0].body || '').includes(REPLY_TEXT.slice(0, 6)), '通知正文应当带上回复开头，让人一眼知道值不值得回去看，实际 ' + JSON.stringify(awayNotifications[0]))
    assert(String(awayNotifications[0].title || '').length > 0, '系统通知要有标题，实际 ' + JSON.stringify(awayNotifications[0]))
    await shoot(window, 'ai-chat-notify-away')

    // ---- 16. 主窗口仍在前台，但用户已经回到启动器页面：同样要弹 ----
    // 窗口是激活的，只有「插件页面已经被卸载」这一条能发现用户没在看对话。
    await window.webContents.executeJavaScript('window.__notifications = []; window.__aiSmokeWindowActive = true; true')
    await window.webContents.executeJavaScript(buildTypeScript(NOTIFY_BACK_TEXT))
    await settle(250)
    const backSent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(backSent.ok, '通知用例（回启动器）没发出去：' + (backSent.reason || ''))
    await settle(400)
    // 回到启动器：Esc 会被宿主接住并切回搜索视图，插件页随之卸载（生成仍在 store 里跑完）。
    await window.webContents.executeJavaScript(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    })()`)
    await waitFor(window, `!document.querySelector('textarea.plugin-composer__input')`, 8000, '插件页被卸载（回到启动器）')
    const backNotifications = await waitFor(window, `(() => {
      const list = ${READ_NOTIFICATIONS_SCRIPT}
      return list.length ? list : null
    })()`, 30000, '回到启动器后那轮结束时的系统通知')
    console.log('回到启动器后收到的通知：', JSON.stringify(backNotifications))
    assert(backNotifications.length === 1, '窗口还激活但插件页已经卸载时，回复结束同样要弹通知，实际 ' + JSON.stringify(backNotifications))
    assert(String(backNotifications[0].body || '').includes('回复已生成'), '通知正文应当说明回复已生成，实际 ' + JSON.stringify(backNotifications[0]))

    // ---- 17. 人不在、而且排了队：整批只提醒最后那一次 ----
    // 一次排五条就弹五条系统通知，对离开的人就是骚扰；提醒应当落在这批的最后一条上。
    await window.webContents.executeJavaScript('window.__notifications = []; window.__aiSmokeWindowActive = false; true')
    await window.webContents.executeJavaScript(`(() => {
      const tile = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile')).find((node) => (((node.querySelector('strong') || {}).textContent) || '').trim() === 'AI 对话')
      if (tile) tile.click()
      return true
    })()`)
    await waitFor(window, `Boolean(document.querySelector('textarea.plugin-composer__input'))`, 8000, '重新进入 AI 对话')
    await window.webContents.executeJavaScript(buildTypeScript(NOTIFY_QUEUE_FIRST_TEXT))
    await settle(250)
    const queueNotifySent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(queueNotifySent.ok, '通知用例（排队）第一条没发出去：' + (queueNotifySent.reason || ''))
    await settle(400)
    await window.webContents.executeJavaScript(buildTypeScript(NOTIFY_QUEUE_SECOND_TEXT))
    await settle(250)
    const queueNotifyQueued = await window.webContents.executeJavaScript(SEND_SCRIPT)
    assert(queueNotifyQueued.ok, '通知用例（排队）第二条没排上：' + (queueNotifyQueued.reason || ''))
    const queueNotifyState = await window.webContents.executeJavaScript(MEASURE_SENT_SCRIPT)
    assert(queueNotifyState.queueCount === 1, '通知用例（排队）应当有 1 条在队里，实际 ' + queueNotifyState.queueCount)
    const queueNotifications = await waitFor(window, `(() => {
      const state = (${MEASURE_SENT_SCRIPT})
      const list = ${READ_NOTIFICATIONS_SCRIPT}
      return !state.generating && state.queueCount === 0 && list.length ? list : null
    })()`, 40000, '排队两条都发完')
    console.log('排队两条都发完后的通知：', JSON.stringify(queueNotifications))
    assert(queueNotifications.length === 1, '一批排队消息只该提醒一次（最后那条结束时），实际 ' + queueNotifications.length + ' 次：' + JSON.stringify(queueNotifications))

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
