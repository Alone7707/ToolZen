import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as createProbeServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 令牌过期时的启动噪声冒烟。
 *
 * 复现的是本地开发里最常撞见的一幕：令牌搁了七天过期，`pnpm dev` 一启动，控制台就甩出
 * 两串 `Error occurred in handler for 'developer:application' / 'feedback:unread'` 堆栈。
 *
 * 那两路请求是启动时的后台预热（对齐开发者身份、点亮反馈红点），没有任何人在等它们的结果。
 * 令牌过期对它们来说是预期结局而不是故障：requestServer 撞上 401 时已经把本地登录态清空、
 * 也已经给渲染层发过 auth:session-expired，再往上抛只是在控制台留一串看着像崩溃的东西。
 *
 * 断言分三头，缺一不可：
 * - 控制台里不能再出现那两条 handler 报错，且 IPC 调用必须是「正常返回未登录结果」而不是 reject；
 * - 但请求必须真的带着令牌打出去、并且本地登录态真的被清掉了。
 *   少了这一半，「假服务端压根没被访问」也能让上面那条静静地过；
 * - 最后再故意撞一个仍然该抛错的入口，确认 reject 和控制台里那行 marker 都还抓得到。
 *   少了这一条，探针自己失灵时上面两条也会一路绿灯。
 *
 * ---- 为什么用 CDP 主动调，而不是等启动时那两路预热自己打出去 ----
 *
 * 那样写过一版，会随机超时。启动时抢这个 401 的有两方：渲染层挂载后的预热，和主进程里
 * 延迟 8 秒起跑的反馈红点轮询（feedbackUnreadStartupDelayMs）。冷启动慢一点，轮询就先撞上
 * 401 把登录态清了，随后渲染层那两路预热都会在 `if (!currentUser.value) return` 处掉头，
 * developer:application 一次都不会发出去，冒烟只能等到超时。
 *
 * 所以这里换成从 CDP 直接调 preload 暴露的那两个方法：谁先谁后不再影响结果，而且能断言
 * 「Promise 正常 resolve 成未登录结果」——这比「控制台没动静」强得多，静默失败也逃不掉。
 *
 * 配套的两个安排：
 * - 假服务端起初一律回 200，等看到轮询的第一枪（约 8 秒）之后才翻成 401。下一次轮询在 5
 *   分钟以后，中间这段安静窗口里没人会把 401 从被测的那一路手里抢走。
 * - 每个阶段调用前都把数据文件重新 seed 回「已登录」。401 是真的把登录态清掉了，不补回去，
 *   feedback:unread 自己的前置判断（currentUserId 为空就直接回 0）会让它压根不发请求，401
 *   那条路就白测了。readData 每次都从磁盘现读、clearExpiredServerSession 也没有内存里的
 *   一次性开关，所以把令牌写回文件就够把下一枪重新装上。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录。
const mainBundle = resolve(desktopDir, 'out', 'main', 'index.js')
// 主进程构建产物。
const sandboxDir = resolve(process.cwd(), 'data', 'smoke-session-expired')
// 与真实环境隔离的冒烟沙盒。
const fakeTempDir = resolve(sandboxDir, 'temp')
// 冒充系统临时目录：客户端启动时会清一次更新缓存，别让它去动用户真实 temp 里的安装包。
const smokeDataPath = resolve(sandboxDir, 'atoolbox-data.json')
// 隔离的应用数据文件。
const expiredToken = 'smoke-expired-token'
// 冒烟用的令牌；翻牌之后假服务端见到它一律回 401。
const timeoutMs = Number(process.env.SMOKE_SESSION_EXPIRED_TIMEOUT || 150000)
// 整体超时。
const startedAt = Date.now()
// 起始时刻，用于日志里的相对耗时。

/** 被测的两条接口。 */
const DEVELOPER_PATH = '/api/user/developer-application'
const FEEDBACK_PATH = '/api/user/feedback/unread'

/** 这两条是被测的噪声本身，Electron 只在 ipcMain.handle 拒绝时才会打出来。 */
const NOISE_MARKERS = {
  [DEVELOPER_PATH]: "Error occurred in handler for 'developer:application'",
  [FEEDBACK_PATH]: "Error occurred in handler for 'feedback:unread'"
}

/** 断言条件成立，否则终止冒烟。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 等一段时间。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 带相对耗时的进度日志。 */
function log(message) {
  console.log(`[${String(Date.now() - startedAt).padStart(6)}ms] ${message}`)
}

/** 探测端口是否可绑定。 */
function canListen(candidate) {
  return new Promise((done) => {
    const tester = createProbeServer()
    // 临时端口探测服务。
    tester.once('error', () => done(false))
    tester.once('listening', () => tester.close(() => done(true)))
    tester.listen(candidate, '127.0.0.1')
  })
}

/** 从首选端口开始挑一个能用的。 */
async function selectPort(preferred) {
  for (let candidate = preferred; candidate < preferred + 200; candidate += 1) {
    if (await canListen(candidate)) return candidate
  }
  throw new Error(`${preferred} 起连续 200 个端口都不可用`)
}

/** 回一条 JSON。Content-Length 按字节算，中文消息不能按字符数发。 */
function sendJson(response, status, body) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  // 序列化后的响应体。
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length })
  response.end(payload)
}

/**
 * 起一个可以「中途翻脸」的假服务端。
 *
 * expired 翻成 true 之前，被测的两条接口都正常回 200；翻了之后才回 401。这样启动路上的
 * 反馈红点轮询会被正常应付掉，401 一定是被测的那一次调用自己撞上的。
 *
 * 其余接口一律回 200：启动路上别的请求要是也失败，控制台会被搅浑到看不出被测的那两条
 * 到底还在不在。
 */
function startSwitchableServer(port) {
  const requests = []
  // 收到的请求记录，用来证明这次冒烟没有跑空。
  const state = { expired: false }
  // 服务端当前是否已经翻脸。
  const server = createServer((request, response) => {
    const path = (request.url || '').split('?')[0]
    // 去掉查询串的请求路径。
    const hasToken = String(request.headers.authorization || '').includes(expiredToken)
    // 本次是否带上了那个令牌。
    requests.push({ path, hasToken, expired: state.expired, at: Date.now() - startedAt })
    if (state.expired && (path === DEVELOPER_PATH || path === FEEDBACK_PATH)) {
      // 与真实服务端逐字一致的 401 口径（server/src/main.ts 的鉴权中间件）。
      sendJson(response, 401, { code: 401, message: '未登录或登录状态已过期', data: null })
      return
    }
    if (path === DEVELOPER_PATH) {
      sendJson(response, 200, { code: 0, message: 'ok', data: { application: null, role: 'user', isDeveloper: false } })
      return
    }
    if (path === FEEDBACK_PATH) {
      sendJson(response, 200, { code: 0, message: 'ok', data: { unread: 0 } })
      return
    }
    if (path === '/api/app/donation') {
      sendJson(response, 200, { code: 0, message: 'ok', data: { enabled: false, wechat: '', alipay: '', note: '' } })
      return
    }
    sendJson(response, 200, { code: 0, message: 'ok', data: null })
  })
  return new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => done({ server, requests, state }))
  })
}

/** 把「看着已登录」的本地状态写回数据文件。 */
function seedLoggedInData(apiBaseUrl) {
  // users 里刻意不放 passwordHash / salt，否则会被 readData 当成旧版本地账号直接丢弃，
  // 令牌根本发不出去，这次冒烟就白跑了。
  const existing = existsSync(smokeDataPath) ? JSON.parse(readFileSync(smokeDataPath, 'utf8')) : {}
  // 已经落盘的数据，日志之类的东西要留着，别把上一阶段的痕迹冲掉。
  writeFileSync(smokeDataPath, JSON.stringify({
    ...existing,
    users: [{ id: 1, username: 'smoke_user', nickname: '冒烟账号', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' }],
    currentUserId: 1,
    plugins: [],
    // autoUpdate 关掉：更新检查会往假服务端再打一路请求，与被测的那两条无关。
    settings: { ...(existing.settings || {}), theme: 'light', autoUpdate: false, apiBaseUrl, serverToken: expiredToken, syncEnabled: true }
  }, null, 2), 'utf8')
}

/** 取当前所有调试目标。 */
async function listTargets(debugPort) {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  // 调试目标列表响应。
  return response.json()
}

/** 反复取调试目标列表，直到某个目标满足条件或超时。 */
async function waitForTarget(debugPort, match, description, waitMs = 60000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let lastSeen = []
  // 最近一次看到的目标地址，仅用于失败时的诊断。
  while (Date.now() < deadline) {
    try {
      const targets = await listTargets(debugPort)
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
    settle(30000).then(() => Promise.reject(new Error('页面求值一直没有返回：' + expression.slice(0, 120))))
  ])
  // 求值结果。
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面求值异常')
  }
  return result.result.value
}

/**
 * 调一次 preload 上的方法，并把「resolve 还是 reject」如实带回来。
 *
 * 关键就在这里不让异常穿透到 evaluate：被测的正是「不许 reject」，所以 reject 必须变成
 * 一条可断言的数据，而不是把冒烟脚本自己炸掉、只留一句没有上下文的堆栈。
 */
function callPreload(session, expression) {
  return evaluate(session, `(async () => {
    try {
      return { rejected: false, value: await ${expression} }
    } catch (error) {
      return { rejected: true, message: String((error && error.message) || error) }
    }
  })()`)
}

/** 反馈红点轮询的起跑延迟，与 main/index.ts 的 feedbackUnreadStartupDelayMs 对齐。 */
const feedbackPollerStartupDelayMs = 8000

/**
 * 等反馈红点轮询的第一枪打完（此时服务端还没翻脸，它会被正常应付掉）。
 *
 * 轮询是在 app ready 里紧跟 createWindow() 起的，所以「看到主窗体调试目标」这个时刻不会早于
 * 轮询的起跑点，从它往后数 8 秒再留点抖动余量，就能确定第一枪已经过去了。等它过去的意义在于：
 * 下一枪在 5 分钟以后，被测的两个阶段可以在一段没人打扰的窗口里跑，401 不会被轮询抢走。
 */
async function waitForPollerTick(requests, anchorAt, waitMs = 60000) {
  const notBefore = anchorAt + feedbackPollerStartupDelayMs - 1000
  // 认定「这条是轮询打的」的最早时刻，往前放 1 秒容差。
  const readyAt = anchorAt + feedbackPollerStartupDelayMs + 2000
  // 可以往下走的时刻：第一枪最迟也该在这之前打完。
  const until = Date.now() - startedAt + waitMs
  // 截止时刻（同为相对耗时）。
  while (Date.now() - startedAt < until) {
    const elapsed = Date.now() - startedAt
    // 当前相对耗时。
    const hit = requests.find((item) => item.path === FEEDBACK_PATH && item.hasToken && item.at >= notBefore)
    // 起跑点之后打到反馈接口的请求，只可能来自轮询。
    if (hit && elapsed >= readyAt) return hit
    await settle(200)
  }
  throw new Error(`等不到反馈红点轮询的第一枪，实际收到：${JSON.stringify(requests)}`)
}

/** 读落盘后的应用数据。 */
function readPersisted() {
  return existsSync(smokeDataPath) ? JSON.parse(readFileSync(smokeDataPath, 'utf8')) : {}
}

/** 数一数目前落盘了几条「令牌被拒」的日志。 */
function countRejectionLogs() {
  return (readPersisted().logs || []).filter((item) => item.type === 'auth' && String(item.detail || '').includes('Server token rejected')).length
}

/**
 * 断言本地登录态被清成了未登录，并且这一阶段新留下了一条可追溯的日志。
 *
 * 日志要比「有没有」更严一点：seed 回已登录时是刻意保留 logs 的，只查存在性的话，第二阶段
 * 会拿第一阶段留下的那条来交差。所以传入调用前的条数，要求它真的又多了一条。
 */
function assertSessionCleared(stage, rejectionsBefore) {
  const persisted = readPersisted()
  // 落盘后的应用数据。
  assert(persisted.settings.serverToken === '', `${stage}：过期令牌没有被清掉：` + JSON.stringify(persisted.settings.serverToken))
  assert(persisted.currentUserId === null, `${stage}：本地登录态没有退回未登录：` + JSON.stringify(persisted.currentUserId))
  assert(persisted.settings.syncEnabled === false, `${stage}：同步开关没有跟着关掉：` + JSON.stringify(persisted.settings.syncEnabled))
  // 清空这件事必须留痕，否则用户回头查不出「我怎么突然被登出了」。
  const rejections = countRejectionLogs()
  // 当前累计的「令牌被拒」日志条数。
  assert(rejections > rejectionsBefore, `${stage}：没有新增令牌被拒的操作日志（${rejectionsBefore} -> ${rejections}）：` + JSON.stringify((persisted.logs || []).slice(0, 3)))
}

/**
 * 调一次预热接口，并保证它确实是「带着令牌撞上 401」的那一路。
 *
 * 会重试，但只重试一种情形：调用发起前令牌已经被别人（反馈红点轮询）清掉了，请求于是匿名
 * 打出去，撞上的是普通 HTTP 401 而不是「带令牌被拒」——requestServer 对匿名 401 照旧抛错，
 * 那本来就不是被测对象。真正的回归（带着令牌撞完 401 之后仍然 reject）一次都不重试。
 *
 * 每次重试前重新 seed 数据文件把令牌装回去。readData 每次现读磁盘，写回文件即可重新装弹。
 */
async function probeThroughExpiredToken(session, expression, path, apiBaseUrl, requests) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    seedLoggedInData(apiBaseUrl)
    const rejectionsBefore = countRejectionLogs()
    // 本次调用之前累计的「令牌被拒」日志条数。
    const seen = requests.length
    // 起点：只认这之后新来的请求。
    const outcome = await callPreload(session, expression)
    // 本次调用的结果（resolve 还是 reject 都在里面）。
    const sent = requests.slice(seen).filter((item) => item.path === path)
    // 本次调用引出的请求。
    if (sent.some((item) => item.hasToken)) return { outcome, sent, rejectionsBefore }
    log(`第 ${attempt} 次调用 ${path} 时令牌已经不在了（本次请求：${JSON.stringify(sent)}），重新装弹再来`)
    await settle(800)
  }
  throw new Error(`连续三次都没能让 ${path} 带着令牌打出去，这一阶段跑空了`)
}

/** 结束子进程及其子孙进程。 */
function stopClient(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)

  const port = await selectPort(Number(process.env.SMOKE_SESSION_EXPIRED_PORT || 3951))
  // 假服务端端口。
  const debugPort = await selectPort(Number(process.env.SMOKE_SESSION_EXPIRED_DEBUG_PORT || 9341))
  // CDP 调试端口。
  const apiBaseUrl = `http://127.0.0.1:${port}`
  // 客户端要连的服务端地址。
  const { server, requests, state } = await startSwitchableServer(port)
  // 可以中途翻脸的假服务端。
  log(`假服务端已就绪：${apiBaseUrl}，先一律回 200，稍后再翻成 401`)

  rmSync(sandboxDir, { recursive: true, force: true })
  mkdirSync(fakeTempDir, { recursive: true })
  seedLoggedInData(apiBaseUrl)

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TMP: fakeTempDir,
      TEMP: fakeTempDir,
      TMPDIR: fakeTempDir,
      ATOOLBOX_DATA_PATH: smokeDataPath,
      ATOOLBOX_API_BASE_URL: apiBaseUrl,
      ATOOLBOX_SMOKE_SHORTCUT: process.env.SMOKE_SESSION_EXPIRED_SHORTCUT || 'CommandOrControl+Alt+Shift+F9'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 桌面端子进程。
  let output = ''
  // 子进程输出，既是断言对象也是失败时的现场。
  child.stdout.on('data', (chunk) => { output += chunk.toString('utf8') })
  child.stderr.on('data', (chunk) => { output += chunk.toString('utf8') })
  child.on('exit', (code) => { output += `\n[exit ${code}]` })

  const timer = setTimeout(() => {
    console.error(output)
    stopClient(child)
    throw new Error('令牌过期启动噪声冒烟超时')
  }, timeoutMs)
  // 整体超时句柄。

  let session = null
  // 主窗体调试会话。
  try {
    const mainTarget = await waitForTarget(debugPort, (item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程')
    session = await openSession(mainTarget.webSocketDebuggerUrl)
    const pollerAnchorAt = Date.now() - startedAt
    // 主窗体调试目标出现的时刻，用来推算反馈红点轮询的起跑点。
    await settle(1000)
    log('主窗体已就绪')

    // 记一下渲染层有没有收到「登录态失效」，静默不等于什么都不做。
    await evaluate(session, `(() => {
      window.__expiredSmokeCount = 0
      if (window.__expiredSmokeOff) window.__expiredSmokeOff()
      window.__expiredSmokeOff = window.atoolbox.onSessionExpired(() => { window.__expiredSmokeCount += 1 })
      return true
    })()`)

    // 先让反馈红点轮询的第一枪在服务端还正常的时候打完，下一枪在 5 分钟以后。
    const pollerTick = await waitForPollerTick(requests, pollerAnchorAt)
    log(`反馈红点轮询的第一枪（${pollerTick.at}ms）已被正常应付，接下来 5 分钟没人会来抢 401`)

    state.expired = true
    log('假服务端已翻脸：两条被测接口开始回 401')

    // ---- 第一阶段：开发者身份预热 ----
    const developerProbe = await probeThroughExpiredToken(session, 'window.atoolbox.getDeveloperApplication()', DEVELOPER_PATH, apiBaseUrl, requests)
    // 令牌过期时开发者身份预热的这一次调用。
    assert(!developerProbe.outcome.rejected, `developer:application 仍然抛错，控制台就会留下那串堆栈：${developerProbe.outcome.message}`)
    const developerValue = developerProbe.outcome.value || {}
    // 返回的开发者状态。
    assert(developerValue.application === null && developerValue.role === 'user' && developerValue.isDeveloper === false,
      'developer:application 没有退回未登录的空结果：' + JSON.stringify(developerValue))
    // 这一条最要紧：auth:session-expired 已经发出去了，此时再把本地缓存里的 currentUser
    // 回给渲染层，等于把刚退掉的登录态又顶回来，界面会停在「看着已登录、每步都报错」。
    assert(developerValue.currentUser === null, 'developer:application 把已经失效的登录用户又顶回给渲染层了：' + JSON.stringify(developerValue.currentUser))
    log(`developer:application 正常返回未登录结果，请求确实带着令牌打出去了：${JSON.stringify(developerProbe.sent)}`)

    await settle(1200)
    assertSessionCleared('developer:application', developerProbe.rejectionsBefore)
    log('本地登录态已清空：令牌、当前用户、同步开关都退回未登录，并留下了操作日志')

    // ---- 第二阶段：反馈红点预热 ----
    // 上一枪已经把登录态真清了，probeThroughExpiredToken 会先把令牌 seed 回去再调；
    // 不补回去的话 feedback:unread 会在自己的前置判断里直接回 0，401 那条路就白测了。
    const feedbackProbe = await probeThroughExpiredToken(session, 'window.atoolbox.getFeedbackUnread()', FEEDBACK_PATH, apiBaseUrl, requests)
    // 令牌过期时反馈红点预热的这一次调用。
    assert(!feedbackProbe.outcome.rejected, `feedback:unread 仍然抛错，控制台就会留下那串堆栈：${feedbackProbe.outcome.message}`)
    assert(feedbackProbe.outcome.value === 0, 'feedback:unread 没有退回「没登录就没红点」的 0：' + JSON.stringify(feedbackProbe.outcome.value))
    log(`feedback:unread 正常返回 0，请求确实带着令牌打出去了：${JSON.stringify(feedbackProbe.sent)}`)

    await settle(1200)
    assertSessionCleared('feedback:unread', feedbackProbe.rejectionsBefore)
    log('第二次 401 同样把本地登录态清干净了')

    // ---- 控制台里不能再有那两条 handler 报错 ----
    for (const [path, marker] of Object.entries(NOISE_MARKERS)) {
      assert(!output.includes(marker), `控制台里仍然有 handler 报错（${path}）：${marker}\n---- 子进程输出 ----\n${output}`)
    }
    log('控制台里没有 handler 报错堆栈')

    // 静默不等于什么都不做：渲染层那侧仍然收到了 auth:session-expired，
    // 由 App.vue 弹「登录状态已过期，请重新登录」，这条路本次没改动。
    const expiredCount = await evaluate(session, 'window.__expiredSmokeCount')
    // 渲染层收到登录态失效通知的次数。
    assert(expiredCount >= 2, `渲染层没有收到两次 auth:session-expired（实际 ${expiredCount} 次），用户会以为自己还登着`)
    log(`渲染层收到了 ${expiredCount} 次 auth:session-expired，退回未登录这件事仍然是有声的`)

    // ---- 最后一步：证明上面那条「控制台没有 handler 报错」不是因为探针失灵 ----
    //
    // 必须排在噪声断言之后：这一步是故意去撞一个仍然该抛错的入口，撞完控制台里就有那串堆栈了。
    // 撞的是登录态已经清空之后再调 developer:application——handler 自己那句
    // `if (!currentUser) throw new Error('请先登录账号')` 会拦下来，压根不发请求。这条路本来
    // 就该抛（用户没登录时点进开发者面板，就得如实报「请先登录账号」），改动没有碰它。
    //
    // 一次调用同时验了探针的两半：callPreload 能把 reject 如实带回来，Electron 也确实会在
    // handler 拒绝时把那行 marker 写进控制台。两半都活着，上面那条静静通过才算数。
    const detector = await callPreload(session, 'window.atoolbox.getDeveloperApplication()')
    // 未登录状态下再调一次开发者身份，用来验探针。
    assert(detector.rejected, '登录态已清空之后 developer:application 竟然还正常返回，探针的一半失灵了：' + JSON.stringify(detector.value))
    assert(detector.message.includes('请先登录账号'), '未登录时的报错文案变了：' + detector.message)
    await settle(600)
    assert(output.includes(NOISE_MARKERS[DEVELOPER_PATH]), `handler 拒绝时控制台没有出现 ${NOISE_MARKERS[DEVELOPER_PATH]}，说明这次冒烟根本抓不住噪声`)
    log('探针自检通过：handler 真拒绝时，reject 与控制台堆栈都抓得到')

    log('smoke-session-expired: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    if (session) session.close()
    stopClient(child)
    server.close()
    await settle(300)
    rmSync(sandboxDir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
