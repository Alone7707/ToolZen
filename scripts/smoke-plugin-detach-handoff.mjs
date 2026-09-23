import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as createProbeServer } from 'node:net'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 「分离独立窗口时，正在生成的回答要跟着走」的端到端烟测。
 *
 * 要卡住的回归：独立插件窗口是一个**全新的渲染进程**（openPluginWindow 每次都 new BrowserWindow
 * 再加载渲染入口），插件里那份模块级单例、AbortController、解析到一半的 SSE 缓冲全都带不过去。
 * 于是「生成到一半双击标题栏分离」过去的表现是：回答停在分离那一刻，再也不往下出，
 * 停止按钮也没了——新窗口只能读到上一次落盘的快照。
 *
 * 修法是把流的所有权放到主进程：窗口只是订阅方，分离时新窗口「挂回」同一条流，
 * 主进程把已推过的分块从头重放一遍、后续增量改推给新窗口。所以这条用例的关键断言是
 * **独立窗口里的回答必须比分离那一刻更长，并且最终等于完整回答**——只重放不接着推（或者
 * 只接着推不重放）都会在下面被抓住。
 *
 * 走的是真实链路，不是复刻：
 *  - 起一个假服务端，按 ToolZen 的统一响应体回平台 AI 配置与 SSE 流；
 *  - 平台对话真的走主进程签名转发（ai:chat-start → runAiChatStream → ai:chat-* 分块）；
 *  - 双击标题栏用 CDP 注入真实鼠标输入（按下-抬起两轮凑一次双击），不是合成 dblclick；
 *  - 独立窗口靠 remote-debugging 新出现的那个调试目标认人。
 *
 * 跑法：pnpm run smoke:detach-handoff
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = join(desktopDir, 'out', 'main', 'index.js')
// 构建产物入口。
const debugPort = Number(process.env.SMOKE_DETACH_HANDOFF_PORT || 9341)
// CDP 调试端口。
const timeoutMs = Number(process.env.SMOKE_DETACH_HANDOFF_TIMEOUT || 180000)
// 整体超时。
const startedAt = Date.now()
// 起始时刻，日志里带上耗时，卡在哪一步能一眼看出来。

/** 回答被切成几段推、每段之间隔多久。分段是为了让「分离」一定发生在回答中途。 */
const REPLY_SEGMENTS = ['分离前的第一段。', '分离后的第二段。', '分离后的第三段。']
/** 每段之间的间隔：留足时间让人在中间那次双击分离。 */
const SEGMENT_INTERVAL_MS = 2200
/** 第一段之前先等一会儿，确保分离时已经「有内容、但还没出完」。 */
const FIRST_SEGMENT_DELAY_MS = 1200

const smokeDataDir = mkdtempSync(join(tmpdir(), 'toolzen-detach-handoff-'))
// 临时数据目录。
const smokeDataPath = join(smokeDataDir, 'toolzen-data.json')
// 临时数据文件。

/** 断言失败即中断，并给出可读原因。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 等一会儿，把时间让给渲染层。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 带耗时的进度日志。 */
function log(message) {
  console.log(`[${String(Date.now() - startedAt).padStart(6)}ms] ${message}`)
}

/** 找一块空闲端口。 */
function freePort() {
  return new Promise((done, fail) => {
    const tester = createProbeServer()
    tester.once('error', fail)
    tester.listen(0, '127.0.0.1', () => {
      const address = tester.address()
      const port = typeof address === 'object' && address ? address.port : 0
      tester.close(() => done(port))
    })
  })
}

/** 把一段文本包成 OpenAI 兼容的 SSE 增量帧。 */
function sseChunk(text) {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`
}

/**
 * 假服务端：只回这条用例需要的三个接口。
 *
 * 平台 AI 的票据与签名都在主进程算，这里刻意**不校验签名**——本用例要验的是流的交接，
 * 不是签名（那部分有自己的烟测）。但配置里必须给 ticket 与 signKey，否则主进程会认为
 * 拿不到票据而直接失败。
 */
function startFakeServer(port, state) {
  const server = createServer((request, response) => {
    const url = request.url || ''
    // 本次请求路径。
    if (url.startsWith('/api/user/ai-chat/config')) {
      state.configRequests += 1
      const data = {
        enabled: true,
        reason: '',
        models: [{ id: 'smoke-model', label: '冒烟模型', kind: 'chat', dailyFreeLimit: 100, usedToday: 1, remaining: 99, unlimited: false }],
        defaultModel: 'smoke-model',
        ticket: 'smoke-ticket',
        signKey: 'smoke-sign-key',
        expiresAt: Date.now() + 3600 * 1000
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ code: 0, message: 'ok', data }))
      return
    }
    if (url.startsWith('/api/user/ai-chat/usage')) {
      const data = {
        enabled: true,
        models: [{ id: 'smoke-model', label: '冒烟模型', kind: 'chat', dailyFreeLimit: 100, usedToday: 1, remaining: 99, unlimited: false }]
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ code: 0, message: 'ok', data }))
      return
    }
    if (url.startsWith('/api/user/ai-chat/stream')) {
      state.streamRequests += 1
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      // 分段推送：每段之间留足时间，好让「分离」落在回答中途。
      let index = 0
      const push = () => {
        if (index >= REPLY_SEGMENTS.length) {
          response.write('data: [DONE]\n\n')
          response.end()
          return
        }
        const text = REPLY_SEGMENTS[index]
        index += 1
        response.write(sseChunk(text))
        state.sentSegments.push(text)
        setTimeout(push, SEGMENT_INTERVAL_MS)
      }
      setTimeout(push, FIRST_SEGMENT_DELAY_MS)
      return
    }
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ code: 404, message: 'not found', data: null }))
  })
  return new Promise((done) => server.listen(port, '127.0.0.1', () => done(server)))
}

/** 写入登录态、服务端地址与一个 AI 对话的已固定入口。 */
function seedData(apiBaseUrl) {
  const now = new Date().toISOString()
  writeFileSync(smokeDataPath, JSON.stringify({
    users: [{ id: 1, username: 'handoff_smoke', nickname: '交接烟测', email: 'handoff@smoke.test', role: 'user', createdAt: now }],
    currentUserId: 1,
    currentUser: { id: 1, username: 'handoff_smoke', nickname: '交接烟测', email: 'handoff@smoke.test', avatar: null, role: 'user', isDeveloper: false },
    settings: {
      theme: 'light',
      autoUpdate: false,
      apiBaseUrl,
      serverToken: 'handoff_smoke_token',
      syncEnabled: false
    },
    plugins: [],
    logs: [],
    searchHistory: [],
    recentLaunchers: [],
    pinnedLaunchers: [{ id: 1, userId: 1, itemKey: 'plugin:ai_chat', itemType: 'plugin', title: 'AI 对话', description: '多模型对话', createdAt: now }]
  }, null, 2), 'utf8')
}

/** 反复取调试目标列表，直到某个目标满足条件或超时。 */
async function waitForTarget(match, description, waitMs = 20000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let lastSeen = []
  // 最近一次看到的目标地址，仅用于失败时的诊断。
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      // 调试目标列表响应。
      const targets = await response.json()
      // 当前所有调试目标。
      lastSeen = targets.map((item) => item.url)
      const hit = targets.find((item) => item.type === 'page' && match(item))
      // 命中的目标。
      if (hit) return hit
    } catch {
      // 端口还没起来，继续等。
    }
    await settle(300)
  }
  throw new Error(`等不到${description}，当前目标：${JSON.stringify(lastSeen)}`)
}

/** 连上一个调试目标，返回可以发 CDP 命令的会话。 */
function openSession(wsUrl) {
  return new Promise((done, fail) => {
    const socket = new WebSocket(wsUrl)
    // 与该渲染进程的调试连接。
    const pending = new Map()
    // 尚未收到回复的命令。
    let nextId = 1
    // 命令自增编号。
    socket.addEventListener('message', (event) => {
      const payload = JSON.parse(event.data)
      // 一条 CDP 消息（可能是命令回复，也可能是事件）。
      const entry = pending.get(payload.id)
      if (!entry) return
      pending.delete(payload.id)
      if (payload.error) entry.fail(new Error(payload.error.message))
      else entry.done(payload.result)
    })
    socket.addEventListener('error', () => fail(new Error('调试连接失败：' + wsUrl)))
    socket.addEventListener('open', () => done({
      send(method, params) {
        const id = nextId++
        // 本次命令编号。
        return new Promise((doneSend, failSend) => {
          pending.set(id, { done: doneSend, fail: failSend })
          socket.send(JSON.stringify({ id, method, params }))
        })
      },
      close() {
        socket.close()
      }
    }))
  })
}

/** 在目标页面里求值，Promise 会被等待，异常按原样抛回来。 */
async function evaluate(session, expression) {
  const result = await Promise.race([
    session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
    settle(20000).then(() => Promise.reject(new Error('页面求值一直没有返回：' + expression.slice(0, 120))))
  ])
  // 求值结果。
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面求值异常')
  }
  return result.result.value
}

/** 反复在页面里求值，直到返回的 ok 为真或超时；失败时把最后一次看到的状态带出来。 */
async function waitForPageState(session, expression, description, waitMs = 20000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let last = null
  // 最后一次求值结果，仅用于失败时的诊断。
  while (Date.now() < deadline) {
    last = await evaluate(session, expression)
    if (last?.ok) return last
    await settle(300)
  }
  throw new Error(`等不到${description}，最后一次看到：${JSON.stringify(last)}`)
}

/** 往页面里注入一次真实鼠标输入。走 Chromium 的输入管线，pointer / 兼容鼠标事件都是真的。 */
function dispatchMouse(session, params) {
  return session.send('Input.dispatchMouseEvent', { button: 'left', clickCount: 1, ...params })
}

/**
 * 量当前窗口里那条回答的正文。
 *
 * 按页面文本判，不去猜消息列表的类名；同时把「生成中」与「输入框还在不在」一起量回来——
 * 后者用来识破「插件被整个关掉、量到的都是空」这类假通过。
 */
const MEASURE_SCRIPT = `(() => {
  const root = document.querySelector('.plugin-ai-chat')
  // 一律用 textContent 而不是 innerText：进插件页时那层过场遮罩会盖在插件上面，
  // 而 innerText 按可见性取值——被盖住时整段读成空串，会把「插件明明在」判成没渲染出来。
  const text = root ? (root.textContent || '') : ''
  const conversationNode = document.querySelector('.plugin-chat__messages')
  return {
    rootPresent: Boolean(root),
    alive: Boolean(root && document.querySelector('textarea.plugin-composer__input')),
    conversation: conversationNode ? (conversationNode.textContent || '') : '',
    // 停止按钮在不在 = 这一轮还在不在生成（与 smoke:ai-draft 同一套判据）。
    generating: Boolean(document.querySelector('.plugin-send--stop')),
    // 分离按钮只画在主窗体那一侧（独立窗口里 state.detached 为真）。
    hasDetachButton: Boolean(document.querySelector('.plugin-chat__action')),
    body: text.slice(-400)
  }
})()`

/** 读某一段正文在页面上出现了没有。 */
function buildHasTextScript(text) {
  return `(() => {
    const root = document.querySelector('.plugin-ai-chat')
    // 同上：遮罩盖着的时候只有 textContent 读得到内容。
    const body = root ? (root.textContent || '') : ''
    return { ok: body.includes(${JSON.stringify(text)}), rootPresent: Boolean(root), length: body.length }
  })()`
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)

  const port = await freePort()
  // 假服务端端口。
  const apiBaseUrl = `http://127.0.0.1:${port}`
  const serverState = { configRequests: 0, streamRequests: 0, sentSegments: [] }
  const server = await startFakeServer(port, serverState)
  log(`假服务端已就绪：${apiBaseUrl}`)
  seedData(apiBaseUrl)

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    env: { ...process.env, TOOLZEN_DATA_PATH: smokeDataPath },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 桌面端子进程。
  let output = ''
  // 子进程输出，失败时一起打出来。
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  child.on('exit', (code) => { output += `\n[exit ${code}]` })

  const timer = setTimeout(() => {
    console.error(output)
    cleanup(child)
    throw new Error('分离交接烟测超时')
  }, timeoutMs)
  // 整体超时句柄。

  let mainSession = null
  // 主窗体调试会话。
  let pluginSession = null
  // 独立窗口调试会话。
  try {
    const mainTarget = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程', 40000)
    mainSession = await openSession(mainTarget.webSocketDebuggerUrl)
    await settle(1500)
    // 主窗体默认失焦即隐藏，取可见性锁把它按住，免得后面的取点撞上隐藏时机。
    await evaluate(mainSession, 'window.toolzen.holdWindowVisible()')
    await settle(600)
    log('主窗体已就绪')

    // ---- 1. 从已固定入口进 AI 对话 ----
    const opened = await evaluate(mainSession, `(async () => {
      const tiles = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))
      const tile = tiles.find((node) => (((node.querySelector('strong') || {}).textContent) || '').trim() === 'AI 对话')
      if (!tile) return { ok: false, reason: '已固定里找不到 AI 对话入口' }
      tile.click()
      return { ok: true }
    })()`)
    assert(opened.ok, '进不了 AI 对话：' + (opened.reason || ''))
    await waitForPageState(mainSession, `(() => {
      const input = document.querySelector('textarea.plugin-composer__input')
      const send = document.querySelector('.plugin-send:not(.plugin-send--stop)')
      return { ok: Boolean(input && send), input: Boolean(input), send: Boolean(send) }
    })()`, 'AI 对话输入框与发送键')
    log('已进入 AI 对话工作区')

    // ---- 2. 发一条消息，等第一段出来（此时「有内容、但还没出完」） ----
    const sent = await evaluate(mainSession, `(async () => {
      const input = document.querySelector('textarea.plugin-composer__input')
      if (!input) return { ok: false, reason: '找不到输入框' }
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(input, '分离交接用例：这一轮回答要在独立窗口里接着出')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((done) => setTimeout(done, 300))
      const button = document.querySelector('.plugin-send:not(.plugin-send--stop)')
      if (!button || button.disabled) return { ok: false, reason: '发送键不可用' }
      button.click()
      return { ok: true }
    })()`)
    assert(sent.ok, '发送没点上：' + (sent.reason || ''))
    log('已发送，等第一段回答')

    await waitForPageState(mainSession, buildHasTextScript(REPLY_SEGMENTS[0]), '主窗体里出现第一段回答')
    const before = await evaluate(mainSession, MEASURE_SCRIPT)
    log('分离前：' + JSON.stringify({ generating: before.generating, hasDetachButton: before.hasDetachButton }))
    assert(before.generating, '第一段出来时这一轮应当还在生成，否则「分离后接着出」无从验起')
    assert(before.hasDetachButton, '主窗体里没有分离按钮（state.detached 不对）')
    // 关键前提：此刻还**没有**后面的内容，否则「独立窗口里有后续」这条断言等于没验。
    const laterBefore = await evaluate(mainSession, buildHasTextScript(REPLY_SEGMENTS[2]))
    assert(!laterBefore.ok, '分离前最后一段就已经出来了，这条用例的前提不成立')
    assert(serverState.streamRequests === 1, '平台对话应当只发了一次请求，实际 ' + serverState.streamRequests)

    // ---- 3. 双击宿主标题栏分离（真实鼠标输入） ----
    const probe = await evaluate(mainSession, `(() => {
      const bar = document.querySelector('.plugin-frame-bar')
      if (!bar) return { bar: false }
      const box = bar.getBoundingClientRect()
      const y = box.top + box.height / 2
      // 沿中线扫一遍，挑一个没有控件、也没人接事件的位置下手。
      const spots = []
      for (let ratio = 0.05; ratio <= 0.951; ratio += 0.05) {
        const x = box.left + box.width * ratio
        const node = document.elementFromPoint(x, y)
        const interactive = Boolean(node && node.closest && node.closest('button, a, input, textarea, select, [role="button"]'))
        if (!interactive && node && bar.contains(node)) spots.push({ x: Math.round(x), y: Math.round(y) })
      }
      return { bar: true, height: box.height, spots }
    })()`)
    assert(probe.bar, '插件页上没有宿主标题栏，双击分离无从下手')
    assert(probe.spots.length >= 4, '标题栏上没有可双击的空处：' + JSON.stringify(probe))
    const target = probe.spots[Math.floor(probe.spots.length / 2)]
    // 双击的落点。
    for (const clickCount of [1, 2]) {
      await dispatchMouse(mainSession, { type: 'mousePressed', x: target.x, y: target.y, buttons: 1, clickCount })
      await dispatchMouse(mainSession, { type: 'mouseReleased', x: target.x, y: target.y, buttons: 0, clickCount })
    }
    log('已双击标题栏请求分离')

    // ---- 4. 独立窗口起来，并且要看到「分离前那一段」——重放的证据 ----
    const pluginTarget = await waitForTarget((item) => item.url.includes('window=plugin'), '插件独立窗口')
    pluginSession = await openSession(pluginTarget.webSocketDebuggerUrl)
    await settle(1200)
    await waitForPageState(pluginSession, `(() => {
      const root = document.querySelector('.plugin-ai-chat')
      return { ok: Boolean(root && document.querySelector('.plugin-chat__messages')), hasRoot: Boolean(root) }
    })()`, '独立窗口里的 AI 对话')
    await waitForPageState(pluginSession, buildHasTextScript(REPLY_SEGMENTS[0]), '独立窗口里出现分离前那一段（重放）')
    const replayed = await evaluate(pluginSession, MEASURE_SCRIPT)
    log('独立窗口重放后：' + JSON.stringify({ generating: replayed.generating, hasDetachButton: replayed.hasDetachButton }))
    assert(!replayed.hasDetachButton, '独立窗口里不该再有分离按钮（state.detached 应为真）')
    assert(replayed.generating, '独立窗口里这一轮应当还在生成中，实际已经收尾了')

    // ---- 5. 核心断言：独立窗口里的回答要继续长出来，直到完整 ----
    await waitForPageState(pluginSession, buildHasTextScript(REPLY_SEGMENTS[2]), '独立窗口里出现分离之后才产生的最后一段', 30000)
    log('独立窗口已收到分离之后的增量')
    // 等这一轮真正收尾（停止按钮消失），再量最终正文。
    await waitForPageState(pluginSession, `(() => {
      const stop = document.querySelector('.plugin-send--stop')
      return { ok: !stop }
    })()`, '独立窗口里这一轮生成结束', 30000)
    const final = await evaluate(pluginSession, MEASURE_SCRIPT)
    log('独立窗口最终正文：' + JSON.stringify(final.conversation.slice(-160)))
    for (const segment of REPLY_SEGMENTS) {
      assert(final.conversation.includes(segment), `独立窗口的最终回答缺少这一段：${segment}`)
    }
    // 顺序也要对：接续不是把内容拼到前面去。
    const positions = REPLY_SEGMENTS.map((segment) => final.conversation.indexOf(segment))
    assert(
      positions[0] < positions[1] && positions[1] < positions[2],
      '三段回答在独立窗口里的顺序不对：' + JSON.stringify(positions)
    )
    // 分离前那一段只该出现一次：从头重放 + 接续很容易把它拼成两份。
    const firstSegmentCount = final.conversation.split(REPLY_SEGMENTS[0]).length - 1
    assert(firstSegmentCount === 1, `分离前那一段在独立窗口里出现了 ${firstSegmentCount} 次，应当是 1 次`)
    assert(serverState.streamRequests === 1, '接续不该重新向服务端发一次请求，实际请求数 ' + serverState.streamRequests)

    // ---- 6. 老窗口要收手：不该再把这条回答写回去（两个窗口抢同一份存储） ----
    const mainAfter = await evaluate(mainSession, `(() => {
      const root = document.querySelector('.plugin-ai-chat')
      return { pluginAlive: Boolean(root) }
    })()`)
    log('主窗体分离后：' + JSON.stringify({ pluginAlive: mainAfter.pluginAlive }))
    assert(!mainAfter.pluginAlive, '分离是「搬走」语义，主窗体这边不该还留着插件页')

    /*
     * 这一条是本用例最要紧的收尾断言：老窗口在交接之后必须彻底收手。
     *
     * 老窗口手里那份会话只到分离那一刻（第一段），它在交接之后要是还照常落盘，就会把独立窗口
     * 写下的完整回答盖回旧快照——用户下次进来看到的是半句话，而且这个坏法是静默的。
     * 两个窗口同源共用一份 localStorage，所以直接读存储就是最硬的证据。
     */
    await settle(1200)
    const stored = await evaluate(mainSession, `(() => {
      const raw = localStorage.getItem('chat_sessions_v1')
      if (!raw) return { ok: false, reason: '存储里没有会话' }
      let sessions = null
      try {
        sessions = JSON.parse(raw)
      } catch (error) {
        return { ok: false, reason: '会话存储不是合法 JSON：' + String(error) }
      }
      const session = Array.isArray(sessions) ? sessions[sessions.length - 1] : null
      const messages = session && Array.isArray(session.messages) ? session.messages : []
      const assistant = [...messages].reverse().find((item) => item && item.role === 'assistant')
      return { ok: true, content: assistant ? String(assistant.content || '') : '', count: messages.length }
    })()`)
    assert(stored.ok, '读不到落盘的会话：' + (stored.reason || ''))
    log('落盘的助手正文：' + JSON.stringify(stored.content))
    for (const segment of REPLY_SEGMENTS) {
      assert(
        stored.content.includes(segment),
        `落盘的会话里缺少这一段（说明老窗口把独立窗口的内容盖回了旧快照）：${segment}`
      )
    }
    assert(
      stored.content.split(REPLY_SEGMENTS[0]).length - 1 === 1,
      '落盘的会话里分离前那一段出现了不止一次：' + JSON.stringify(stored.content)
    )

    // 顺带钉住一条与分离相关的既有行为：插件已经开着独立窗口时，主窗体再点它的入口只是把那个
    // 窗口调到前面，主窗体这边不该自己再开一份（两边各改各的，用户会以为哪边坏了）。
    const refocused = await evaluate(mainSession, `(async () => {
      const tiles = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))
      const tile = tiles.find((node) => (((node.querySelector('strong') || {}).textContent) || '').trim() === 'AI 对话')
      if (!tile) return { ok: false, reason: '已固定里找不到 AI 对话入口' }
      tile.click()
      await new Promise((done) => setTimeout(done, 1500))
      return {
        ok: true,
        mainStillOnSearch: Boolean(document.querySelector('.search-field input')),
        mainHasPluginPage: Boolean(document.querySelector('.plugin-ai-chat'))
      }
    })()`)
    assert(refocused.ok, '重新点入口失败：' + (refocused.reason || ''))
    assert(
      refocused.mainStillOnSearch && !refocused.mainHasPluginPage,
      '插件已开着独立窗口时，主窗体不该自己再开一份：' + JSON.stringify(refocused)
    )
    // 独立窗口那边应当还活着，而且内容没被这一下点动过。
    const stillAlive = await evaluate(pluginSession, buildHasTextScript(REPLY_SEGMENTS[2]))
    assert(stillAlive.ok, '把独立窗口调到前面之后，它的回答不该变：' + JSON.stringify(stillAlive))
    log('插件已开着独立窗口时，主窗体只做聚焦，没有再开一份')

    console.log('smoke-detach-handoff: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    mainSession?.close()
    pluginSession?.close()
    cleanup(child)
    server.close()
    rmSync(smokeDataDir, { recursive: true, force: true })
  }
}

/** 结束子进程及其子孙进程。 */
function cleanup(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
