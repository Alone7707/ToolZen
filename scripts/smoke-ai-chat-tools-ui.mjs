/**
 * AI 对话「内置工具」界面渲染冒烟。
 *
 * 前面两份烟测（smoke-ai-chat-tools / smoke-ai-chat-tools-loop）验的是逻辑：
 * 工具怎么解析、怎么执行、多轮循环怎么转。这一份验的是**最后那一层**——
 * 模型要求调工具时，界面上到底出现了什么：卡片有没有出来、状态有没有从
 * 「调用中」翻成「已完成」、结果能不能展开看到、一轮里的多条助手消息会不会
 * 各自都长出「重新生成」按钮。
 *
 * 上游是渲染层里换掉的一个假桥：第一次请求回「要调工具」，第二次回正文。
 * 所以这里验的是「插件自己那一侧的渲染与状态流转」，不碰真实网关。
 *
 * 跑法：pnpm run smoke:ai-tools-ui
 */
import { app, BrowserWindow } from 'electron'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

// 每次运行给一份一次性 profile，免得上一次留下的会话渗进来。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-ai-tools-')))

/** 用户提问的正文。 */
const ASK_TEXT = '帮我记住：这个项目用 pnpm 而不是 npm'
/** 模型要求调用的工具与参数。 */
const TOOL_NAME = 'memory'
const TOOL_ARGS = { action: 'save', content: '这个项目用 pnpm 而不是 npm' }
/** 工具返回的结果（memory 存成功后回的那一句）。 */
const TOOL_RESULT = '已记住(共 1 条)'
/** 模型拿到结果之后的最终回答。 */
const FINAL_TEXT = '好的，已经记住了'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * 把当前窗口拍下来，供肉眼核对。
 *
 * 窗口是 show:false 起的（不想在跑烟测时抢焦点），而隐藏窗口的合成器不再出新帧——
 * capturePage 只会拿到最后画过的那一帧，点击之后的展开态就拍不到。
 * 所以这里先 showInactive 让合成器动起来，拍完再藏回去（showInactive 不抢焦点）。
 */
async function shoot(window, name) {
  const wasVisible = window.isVisible()
  if (!wasVisible) window.showInactive()
  // 等一帧真正合成出来，否则拍到的还是上一帧。
  await settle(400)
  const image = await window.webContents.capturePage()
  // 当前窗口的截图。
  const file = resolve(shotDir, name + '.png')
  writeFileSync(file, image.toPNG())
  if (!wasVisible) window.hide()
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
    store.pinnedLaunchers = [{ id: 1, userId: 1, itemKey: 'plugin:ai_chat', itemType: 'plugin', title: 'AI 对话', description: '多模型对话', createdAt: ${JSON.stringify(now)} }]
    store.recentLaunchers = []
    localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
    return true
  })()`
}

/**
 * 换掉平台 AI 桥：第一轮要求调工具，第二轮给最终回答。
 *
 * 推给渲染层的必须是「上游原样转发的 SSE 文本」——解析器按空行分帧、按 data: 取 JSON。
 * 工具调用那一轮要按 OpenAI 的分片形状推（首片带 id 与函数名，参数分两段），
 * 这样顺带验到了分片拼装这条真实路径。
 */
function buildAiBridgeScript() {
  // 第一轮：要求调用 memory，参数故意拆成三片推。
  const toolRound = [
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_smoke_1', type: 'function', function: { name: TOOL_NAME, arguments: '' } }] } }] }),
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"action":"save",' } }] } }] }),
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"这个项目用 pnpm' } }] } }] }),
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ' 而不是 npm"}' } }] } }] }),
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]',
    ''
  ].join('\n\n')
  // 第二轮：拿到工具结果之后的正式回答。
  const finalRound = [
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: FINAL_TEXT } }] }),
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    'data: [DONE]',
    ''
  ].join('\n\n')

  return `(() => {
    const api = window.toolzen
    if (!api) return { ok: false, reason: 'window.toolzen 不存在' }
    const listeners = { chunk: [], done: [], error: [] }
    const models = [{ id: 'smoke-model', label: '冒烟模型', kind: 'chat', dailyFreeLimit: 100, usedToday: 0, remaining: 100, unlimited: false }]
    window.__aiToolsSmoke = { requests: [] }
    api.getAiChatConfig = async () => ({ loggedIn: true, enabled: true, reason: '', models, defaultModel: 'smoke-model' })
    api.getAiChatUsage = async () => ({ enabled: true, models })
    api.onAiChatChunk = (callback) => { listeners.chunk.push(callback); return () => {} }
    api.onAiChatDone = (callback) => { listeners.done.push(callback); return () => {} }
    api.onAiChatError = (callback) => { listeners.error.push(callback); return () => {} }
    api.startAiChat = async (payload) => {
      const requestId = 'smoke-tools-' + (window.__aiToolsSmoke.requests.length + 1)
      // 记下这次请求的工具清单与消息形状，后面要断言它们真的带上了。
      const messages = (payload && payload.messages) || []
      window.__aiToolsSmoke.requests.push({
        requestId,
        toolNames: ((payload && payload.tools) || []).map((item) => item && item.function && item.function.name),
        hasToolResult: messages.some((item) => item && item.role === 'tool'),
        toolResultContent: (messages.find((item) => item && item.role === 'tool') || {}).content || ''
      })
      const round = window.__aiToolsSmoke.requests.length === 1 ? ${JSON.stringify(toolRound)} : ${JSON.stringify(finalRound)}
      setTimeout(() => {
        listeners.chunk.forEach((callback) => callback({ requestId, chunk: round }))
      }, 300)
      setTimeout(() => {
        listeners.done.forEach((callback) => callback({ requestId, aborted: false }))
      }, 700)
      return requestId
    }
    api.abortAiChat = async () => true
    window.__notifications = []
    api.isWindowActive = async () => true
    api.showNotification = async (payload) => { window.__notifications.push(payload); return true }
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

/** 写入正文。 */
const TYPE_SCRIPT = `(() => {
  const input = document.querySelector('textarea.plugin-composer__input')
  if (!input) return { ok: false, reason: '找不到输入框' }
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(input, ${JSON.stringify(ASK_TEXT)})
  input.dispatchEvent(new Event('input', { bubbles: true }))
  return { ok: true }
})()`

/** 点发送。 */
const SEND_SCRIPT = `(() => {
  const button = document.querySelector('.plugin-send')
  if (!button) return { ok: false, reason: '找不到发送键' }
  if (button.disabled) return { ok: false, reason: '发送键是禁用的' }
  button.click()
  return { ok: true }
})()`

/**
 * 量一次工具卡片的状态。
 *
 * 卡片头那行把「工具名 / 摘要 / 状态」都写在固定的类上，所以这里按类取，
 * 不依赖具体文案——文案改了不该让烟测红。
 */
const MEASURE_TOOL_SCRIPT = `(() => {
  const cards = Array.from(document.querySelectorAll('.plugin-tool'))
  return {
    count: cards.length,
    states: cards.map((card) => {
      const stateNode = card.querySelector('.plugin-tool__state')
      return stateNode ? String(stateNode.textContent || '').trim() : ''
    }),
    names: cards.map((card) => {
      const nameNode = card.querySelector('.plugin-tool__name')
      return nameNode ? String(nameNode.textContent || '').trim() : ''
    }),
    subtitles: cards.map((card) => {
      const node = card.querySelector('.plugin-tool__subtitle')
      return node ? String(node.textContent || '').trim() : ''
    }),
    running: cards.filter((card) => card.className.includes('plugin-tool--running')).length,
    ok: cards.filter((card) => card.className.includes('plugin-tool--ok')).length,
    error: cards.filter((card) => card.className.includes('plugin-tool--error')).length
  }
})()`

/** 展开卡片，读回里面的参数与结果。 */
const EXPAND_TOOL_SCRIPT = `(() => {
  const card = document.querySelector('.plugin-tool')
  if (!card) return { ok: false, reason: '没有工具卡片' }
  const head = card.querySelector('.plugin-tool__head')
  if (!head) return { ok: false, reason: '卡片没有头部按钮' }
  head.click()
  return { ok: true }
})()`

/** 读回展开后的内容。 */
const READ_TOOL_BODY_SCRIPT = `(() => {
  const card = document.querySelector('.plugin-tool')
  if (!card) return { ok: false, reason: '没有工具卡片' }
  const args = card.querySelector('.plugin-tool__args')
  const result = card.querySelector('.plugin-tool__result')
  const body = card.querySelector('.plugin-tool__body')
  const chevron = card.querySelector('.plugin-tool__chevron')
  const labels = Array.from(card.querySelectorAll('.plugin-tool__label')).map((node) => String(node.textContent || '').trim())
  return {
    ok: true,
    args: args ? String(args.textContent || '').trim() : '',
    result: result ? String(result.textContent || '').trim() : '',
    labels,
    // 展开是不是真的落到了渲染上：body 有高度、箭头翻了过来。
    bodyHeight: body ? Math.round(body.getBoundingClientRect().height) : 0,
    // SVG 元素的 className 是 SVGAnimatedString，不是字符串，必须用 getAttribute 读。
    chevronOpen: chevron ? String(chevron.getAttribute('class') || '').includes('is-open') : false,
    resultVisible: Boolean(result) && result.getBoundingClientRect().height > 0
  }
})()`

/** 数一数界面上有几个「重新生成」按钮、几条助手消息。 */
const MEASURE_MESSAGES_SCRIPT = `(() => {
  const assistants = Array.from(document.querySelectorAll('.plugin-msg--assistant'))
  return {
    assistants: assistants.length,
    regenerateButtons: Array.from(document.querySelectorAll('.plugin-msg--assistant .plugin-msg__foot-actions button[title="重新生成"]')).length,
    texts: assistants.map((node) => String(node.textContent || '').replace(/\\s+/g, ' ').trim())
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

    // ---- 2. 写正文并发送 ----
    const typed = await window.webContents.executeJavaScript(TYPE_SCRIPT)
    assert(typed.ok, '写不进输入框：' + (typed.reason || ''))
    await waitFor(window, `(() => {
      const button = document.querySelector('.plugin-send')
      return Boolean(button) && !button.disabled
    })()`, 8000, '发送键可用')

    const sent = await window.webContents.executeJavaScript(SEND_SCRIPT)
    console.log('发送：', JSON.stringify(sent))
    assert(sent.ok, '发送没点上：' + (sent.reason || ''))

    // ---- 3. 等工具卡片出现，并抓住「调用中」那一帧 ----
    // 工具本身跑得很快（计算器是同步的），「调用中」这一帧可能只有几毫秒，
    // 所以用 MutationObserver 记账，而不是靠某一帧去撞。
    await window.webContents.executeJavaScript(`(() => {
      window.__toolStates = []
      const record = () => {
        const cards = Array.from(document.querySelectorAll('.plugin-tool'))
        const snapshot = cards.map((card) => {
          const stateNode = card.querySelector('.plugin-tool__state')
          return stateNode ? String(stateNode.textContent || '').trim() : ''
        }).join('|')
        if (snapshot && window.__toolStates[window.__toolStates.length - 1] !== snapshot) window.__toolStates.push(snapshot)
      }
      record()
      window.__toolObserver = new MutationObserver(record)
      window.__toolObserver.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
      return true
    })()`)

    // 等这一整轮跑完（两轮请求 + 工具执行）
    await waitFor(window, `(() => {
      const running = document.querySelectorAll('.plugin-tool--running').length
      const cards = document.querySelectorAll('.plugin-tool').length
      const generating = Boolean(document.querySelector('.plugin-send--stop'))
      return cards > 0 && running === 0 && !generating
    })()`, 15000, '工具卡片完成且回复结束')

    const measured = await window.webContents.executeJavaScript(MEASURE_TOOL_SCRIPT)
    console.log('工具卡片：', JSON.stringify(measured))
    assert(measured.count === 1, `应当只有一张工具卡片，实际 ${measured.count} 张`)
    assert(measured.names[0] === '记忆', `工具名不对：${measured.names[0]}`)
    assert(measured.subtitles[0] === 'save · 这个项目用 pnpm 而不是 npm', `参数摘要不对：${measured.subtitles[0]}`)
    assert(measured.ok === 1, `状态应当是已完成，实际 ${JSON.stringify(measured.states)}`)
    assert(measured.states[0].includes('已完成'), `状态文案不对：${measured.states[0]}`)

    const states = await window.webContents.executeJavaScript('window.__toolStates')
    console.log('状态流转：', JSON.stringify(states))
    assert(states.some((item) => item.includes('调用中')), `应当出现过「调用中」这一帧：${JSON.stringify(states)}`)
    assert(states[states.length - 1].includes('已完成'), `最后应当停在「已完成」：${JSON.stringify(states)}`)
    await shoot(window, 'ai-chat-tool-call-collapsed')

    // ---- 4. 展开卡片看参数与结果 ----
    const expanded = await window.webContents.executeJavaScript(EXPAND_TOOL_SCRIPT)
    assert(expanded.ok, '展开卡片失败：' + (expanded.reason || ''))
    await settle(300)
    const body = await window.webContents.executeJavaScript(READ_TOOL_BODY_SCRIPT)
    console.log('展开内容：', JSON.stringify(body))
    assert(body.ok, '读不到卡片内容：' + (body.reason || ''))
    assert(body.args.includes('action'), `参数里没有 action：${body.args}`)
    assert(body.args.includes('这个项目用 pnpm 而不是 npm'), `参数值不对：${body.args}`)
    assert(body.result.includes(TOOL_RESULT), `结果里没有算出来的值：${body.result}`)
    assert(body.resultVisible, '结果区块不可见')
    assert(body.labels.some((label) => label.includes('参数')), `缺少「参数」标签：${JSON.stringify(body.labels)}`)
    assert(body.labels.some((label) => label.includes('返回')), `缺少「返回」标签：${JSON.stringify(body.labels)}`)
    // 展开必须真的落到渲染上：v-show 只切 display，DOM 里一直有节点，
    // 所以光断言「读得到文字」不够——要确认它真的占了高度、箭头也翻过来了。
    assert(body.chevronOpen, '展开后箭头没有翻转')
    assert(body.bodyHeight > 40, `展开后详情区没有高度：${body.bodyHeight}px`)
    await shoot(window, 'ai-chat-tool-call-expanded')

    // ---- 5. 请求侧：第一轮带工具、第二轮带工具结果 ----
    const requests = await window.webContents.executeJavaScript('window.__aiToolsSmoke.requests')
    console.log('上游请求：', JSON.stringify(requests))
    assert(requests.length === 2, `应当发两次请求，实际 ${requests.length} 次`)
    assert(requests[0].toolNames.includes(TOOL_NAME), `第一轮没带上工具清单：${JSON.stringify(requests[0].toolNames)}`)
    assert(requests[0].toolNames.length === 4, `工具清单应当有 4 个：${JSON.stringify(requests[0].toolNames)}`)
    assert(!requests[0].hasToolResult, '第一轮不该带工具结果')
    assert(requests[1].hasToolResult, '第二轮应当带上工具结果')
    assert(requests[1].toolResultContent.includes(TOOL_RESULT), `工具结果内容不对：${requests[1].toolResultContent}`)

    // ---- 6. 最终回答与「重新生成」按钮的落位 ----
    const messages = await window.webContents.executeJavaScript(MEASURE_MESSAGES_SCRIPT)
    console.log('助手消息：', JSON.stringify(messages))
    // 一轮回答只占一个气泡：数据里那一轮是「带 toolCalls 的助手消息 + 收尾回答」两条，
    // 但界面上有意合成一个气泡（见 ChatView 里那段注释），用户看到的是「一个回答的几个阶段」。
    assert(messages.assistants === 1, `一轮回答应当只占一个助手气泡，实际 ${messages.assistants} 个`)
    assert(
      messages.regenerateButtons === 1,
      `「重新生成」只该出现在收尾那条上，实际 ${messages.regenerateButtons} 个`
    )
    // 同一个气泡里既要看得到工具卡片，也要看得到最终回答。
    assert(messages.texts[0].includes('记忆'), `气泡里没有工具卡片：${messages.texts[0]}`)
    assert(messages.texts[0].includes(FINAL_TEXT), `最终回答不对：${messages.texts[0]}`)

    // ---- 7. 设置页：工具开关能读能写 ----
    // 切到设置页（侧栏底部那个按钮）。
    await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('.plugin-sessions__setting')
      if (button) button.click()
      return Boolean(button)
    })()`)
    await waitFor(window, `Boolean(document.querySelector('.plugin-tool-list'))`, 8000, '设置页的工具清单')

    const toolSettings = await window.webContents.executeJavaScript(`(() => {
      const rows = Array.from(document.querySelectorAll('.plugin-toolrow'))
      return {
        count: rows.length,
        names: rows.map((row) => {
          const code = row.querySelector('.plugin-toolrow__code')
          return code ? String(code.textContent || '').trim() : ''
        }),
        checked: rows.map((row) => {
          const box = row.querySelector('.plugin-toolrow__switch')
          return Boolean(box) && box.checked
        }),
        status: String((document.querySelector('.plugin-settings__status') || {}).textContent || '').trim()
      }
    })()`)
    console.log('设置页工具：', JSON.stringify(toolSettings))
    assert(toolSettings.count === 4, `设置页应当列出 4 个工具，实际 ${toolSettings.count} 个`)
    assert(toolSettings.names.join(',') === 'fetch_url,web_search,read_document,memory', `工具顺序不对：${toolSettings.names.join(',')}`)
    assert(toolSettings.checked.every(Boolean), '默认应当全部开着')
    assert(toolSettings.status.includes('4/4 个工具'), `页头汇总不对：${toolSettings.status}`)
    await shoot(window, 'ai-chat-tool-settings')

    // 关掉「读取网址」，确认状态回写、汇总跟着变
    const toggled = await window.webContents.executeJavaScript(`(() => {
      const row = Array.from(document.querySelectorAll('.plugin-toolrow')).find((node) => {
        const code = node.querySelector('.plugin-toolrow__code')
        return code && String(code.textContent || '').trim() === 'fetch_url'
      })
      if (!row) return { ok: false, reason: '找不到 fetch_url 那一行' }
      const box = row.querySelector('.plugin-toolrow__switch')
      box.checked = false
      box.dispatchEvent(new Event('change', { bubbles: true }))
      return { ok: true }
    })()`)
    assert(toggled.ok, '关掉工具失败：' + (toggled.reason || ''))
    const afterToggle = await waitFor(window, `(() => {
      const status = String((document.querySelector('.plugin-settings__status') || {}).textContent || '').trim()
      if (!status.includes('3/4 个工具')) return null
      const row = Array.from(document.querySelectorAll('.plugin-toolrow')).find((node) => {
        const code = node.querySelector('.plugin-toolrow__code')
        return code && String(code.textContent || '').trim() === 'fetch_url'
      })
      return {
        status,
        fetchOn: Boolean(row && row.querySelector('.plugin-toolrow__switch').checked),
        rowOn: Boolean(row && String(row.getAttribute('class') || '').includes('plugin-toolrow--on'))
      }
    })()`, 5000, '关掉 fetch_url 后的汇总')
    console.log('关掉 fetch_url：', JSON.stringify(afterToggle))
    assert(!afterToggle.fetchOn, '关掉之后开关应当不再勾选')
    assert(!afterToggle.rowOn, '关掉之后那一行不该再是「已开」样式')

    // 回到对话页，确认关掉的工具真的不进请求
    await window.webContents.executeJavaScript(`(() => {
      const back = document.querySelector('.plugin-settings__back')
      if (back) back.click()
      return Boolean(back)
    })()`)
    await waitFor(window, `Boolean(document.querySelector('textarea.plugin-composer__input'))`, 8000, '回到对话页')
    await window.webContents.executeJavaScript(TYPE_SCRIPT)
    await waitFor(window, `(() => {
      const button = document.querySelector('.plugin-send')
      return Boolean(button) && !button.disabled
    })()`, 8000, '发送键可用')
    await window.webContents.executeJavaScript(SEND_SCRIPT)
    await waitFor(window, `(() => {
      const generating = Boolean(document.querySelector('.plugin-send--stop'))
      return !generating
    })()`, 15000, '第二轮回复结束')
    const requestsAfter = await window.webContents.executeJavaScript('window.__aiToolsSmoke.requests')
    const lastRequest = requestsAfter[requestsAfter.length - 1]
    console.log('关掉工具后的请求：', JSON.stringify(lastRequest))
    assert(!lastRequest.toolNames.includes('fetch_url'), `关掉的工具不该进请求：${JSON.stringify(lastRequest.toolNames)}`)
    assert(lastRequest.toolNames.length === 3, `应当只剩 3 个工具：${JSON.stringify(lastRequest.toolNames)}`)
    assert(lastRequest.toolNames.includes('memory'), '没关掉的工具应当还在')

    console.log('\nAI 对话内置工具界面冒烟通过')
  } finally {
    window.destroy()
  }
}

app.whenReady().then(() => {
  run()
    .then(() => {
      app.exit(0)
    })
    .catch((error) => {
      console.error('\n冒烟失败：', error && error.message ? error.message : error)
      if (error && error.stack) console.error(error.stack)
      app.exit(1)
    })
})
