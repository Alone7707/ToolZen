import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createProbeServer } from 'node:net'
import { resolve } from 'node:path'

/**
 * 安装包下载进度弹窗的端到端烟测。
 *
 * 起一个「限速的」假下载服务，再用 --remote-debugging-port 拉起真实构建产物，
 * 通过 CDP 在真渲染进程里跑断言。限速是这条链路的前提：本地环回下载一瞬间就完了，
 * 不慢下来根本抓不住 downloading 这一段，而弹窗、取消按钮、失焦保护全在这一段里。
 *
 * 覆盖两件事：
 * 1. 下载进度用弹窗展示而不是 toast，且能中途取消。除了弹窗本身的文案与进度条，
 *    还查了三处只有真跑起来才暴露的东西：--ps-* 设计令牌在这个新浮层类上解析得出来
 *    （漏登记就是个透明框）、Esc 不会误关下载、取消后临时文件真的被清掉、
 *    服务端那侧真的看到连接被掐断（只改 UI 状态而没停传输的话这里会露馅）。
 * 2. 下载期间主窗体不受失焦影响。三段式：先证明没有锁时抢焦点确实会把主窗体收起来，
 *    再证明下载期间同样的操作收不起来，最后证明取消之后锁被放掉、又能正常收起来。
 *    少了第一段和第三段，中间那段就可能只是「失焦压根没发生」或者「锁泄漏了」。
 *
 * 有意不覆盖：下载跑到完成。跑完就会去拉起安装器（Windows 上直接 spawn 那个 exe），
 * 假安装包拉不起来，而且真拉起来了还会把客户端自己退掉。这里只测到取消为止。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = resolve(desktopDir, 'out', 'main', 'index.js')
// 主进程构建产物。
const debugPort = Number(process.env.SMOKE_UPDATE_DIALOG_DEBUG_PORT || 9337)
// CDP 调试端口。
const timeoutMs = Number(process.env.SMOKE_UPDATE_DIALOG_TIMEOUT || 180000)
// 整体超时。
const sandboxDir = resolve(process.cwd(), 'data', 'smoke-update-dialog')
// 与真实环境隔离的冒烟沙盒。
const fakeTempDir = resolve(sandboxDir, 'temp')
// 冒充系统临时目录，客户端的 app.getPath('temp') 会落到这里。
const updatesDir = resolve(fakeTempDir, 'AToolBox', 'updates')
// 安装包下载目录，取消后要在这里确认没留下半成品。
const smokeDataPath = resolve(sandboxDir, 'atoolbox-data.json')
// 隔离的应用数据文件。
const totalBytes = 12 * 1024 * 1024
// 假安装包声明的总大小，和 seedSmokeApplicationUpdate 里那份 sizeBytes 对齐。
const chunkBytes = 96 * 1024
// 每次下发的数据块大小。
const chunkIntervalMs = 150
// 数据块下发间隔；约 640 KB/s，跑完整包要二十秒上下，足够做完中间那几段断言。
const startedAt = Date.now()
// 起始时刻，日志里带上耗时，卡在哪一步能一眼看出来。

let downloadRequests = 0
// 收到的安装包下载请求数。
let downloadBytesSent = 0
// 已经下发的字节数。
let downloadAborted = false
// 连接是否在传完之前被客户端掐断。

/** 断言失败即中断，并给出可读原因。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 等一会儿，把时间让给渲染层和主进程。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 带耗时的进度日志。 */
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

/**
 * 起一个限速下发安装包的假服务。
 *
 * 只提供 seedSmokeApplicationUpdate 里那条 downloadUrl，其余一律 404：
 * 客户端要是去请求了别的接口，这里会如实记下来而不是悄悄成功。
 */
function startDownloadServer(port) {
  const filler = Buffer.alloc(chunkBytes, 0x41)
  // 预分配的填充数据块。
  const server = createServer((request, response) => {
    if (!String(request.url || '').startsWith('/api/app/releases/9001/download')) {
      response.writeHead(404, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ code: 404, message: '假服务只提供安装包下载', data: null }))
      return
    }
    downloadRequests += 1
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(totalBytes) })
    let sent = 0
    // 本次连接已下发的字节数。
    const timer = setInterval(() => {
      if (response.destroyed || response.writableEnded) {
        clearInterval(timer)
        return
      }
      if (sent >= totalBytes) {
        clearInterval(timer)
        response.end()
        return
      }
      const size = Math.min(chunkBytes, totalBytes - sent)
      // 本次下发的字节数。
      sent += size
      downloadBytesSent = sent
      response.write(size === chunkBytes ? filler : filler.subarray(0, size))
    }, chunkIntervalMs)
    response.on('close', () => {
      clearInterval(timer)
      // writableFinished 为假就说明是客户端提前断的，正是「取消下载」该留下的痕迹。
      if (!response.writableFinished) downloadAborted = true
    })
  })
  return new Promise((done) => server.listen(port, '127.0.0.1', () => done(server)))
}

/** 取当前所有调试目标。 */
async function listTargets() {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  // 调试目标列表响应。
  return response.json()
}

/** 反复取调试目标列表，直到某个目标满足条件或超时。 */
async function waitForTarget(match, description, waitMs = 20000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let lastSeen = []
  // 最近一次看到的目标地址，仅用于失败时的诊断。
  while (Date.now() < deadline) {
    try {
      const targets = await listTargets()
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
    await settle(200)
  }
  throw new Error(`等不到${description}，最后一次看到：${JSON.stringify(last)}`)
}

/** 读进度弹窗当前的形态；不存在时返回 present: false。 */
function readDialogState(session) {
  return evaluate(session, `(() => {
    const overlay = document.querySelector('.app-update-progress-overlay')
    const toast = document.querySelector('.global-status-toast')
    if (!overlay) {
      return { present: false, overlayCount: document.querySelectorAll('.app-update-progress-overlay').length, toast: toast ? toast.textContent.trim() : '' }
    }
    const overlayStyle = getComputedStyle(overlay)
    const dialog = overlay.querySelector('.app-update-progress-dialog')
    const bar = overlay.querySelector('.app-update-progress-bar')
    const track = overlay.querySelector('[role="progressbar"]')
    const cancel = overlay.querySelector('.app-update-progress-cancel')
    return {
      present: true,
      overlayCount: document.querySelectorAll('.app-update-progress-overlay').length,
      themeClasses: Array.from(overlay.classList).filter((name) => name === 'light' || name === 'dark'),
      position: overlayStyle.position,
      zIndex: overlayStyle.zIndex,
      surfaceToken: overlayStyle.getPropertyValue('--ps-surface-lowest').trim(),
      primaryToken: overlayStyle.getPropertyValue('--ps-primary').trim(),
      dialogBackground: dialog ? getComputedStyle(dialog).backgroundColor : '',
      ariaModal: dialog ? dialog.getAttribute('aria-modal') : null,
      heading: overlay.querySelector('.app-update-progress-heading strong')?.textContent.trim() || '',
      message: overlay.querySelector('.app-update-progress-heading span')?.textContent.trim() || '',
      percentText: overlay.querySelector('.app-update-progress-percent')?.textContent.trim() || '',
      sizeText: overlay.querySelector('.app-update-progress-size')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      ariaValueNow: track ? Number(track.getAttribute('aria-valuenow')) : null,
      barWidth: bar ? bar.getBoundingClientRect().width : 0,
      spinner: overlay.querySelector('.app-update-progress-spinner') !== null,
      cancelLabel: cancel ? cancel.textContent.trim() : '',
      cancelDisabled: cancel ? cancel.disabled : null,
      toast: toast ? toast.textContent.trim() : ''
    }
  })()`)
}

/** 把主窗体重新推到「已呈现」状态，并等失焦保护窗口过去。 */
async function presentMainWindow(session) {
  await evaluate(session, 'window.atoolbox.holdWindowVisible()')
  await evaluate(session, 'window.atoolbox.releaseWindowVisible()')
  // releaseMainWindowVisibilityLock 会留 350ms 失焦保护，等它过去，否则下一步的失焦会被这层挡掉。
  await settle(700)
}

/** 抢走主窗体的焦点：开个人中心独立窗口，等它真的出现。 */
async function stealFocus(session) {
  await evaluate(session, 'window.atoolbox.openAccountWindow()')
  const target = await waitForTarget((item) => item.url.includes('window=account'), '个人中心独立窗口', 20000)
  // 个人中心独立窗口的调试目标。
  const accountSession = await openSession(target.webSocketDebuggerUrl)
  // 与个人中心独立窗口的调试连接。
  await settle(1200)
  return accountSession
}

/** 确认某个调试目标已经消失。 */
async function waitForTargetGone(match, description, waitMs = 15000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  while (Date.now() < deadline) {
    try {
      const targets = await listTargets()
      // 当前所有调试目标。
      if (!targets.some((item) => item.type === 'page' && match(item))) return
    } catch {
      // 端口没了也算消失。
      return
    }
    await settle(300)
  }
  throw new Error(`${description}没有消失`)
}

/**
 * 关掉个人中心独立窗口；只有它自己发的关闭请求才会被受理。
 *
 * 不能等这次 invoke 的返回：窗口一关，发起请求的那个渲染进程就没了，回执永远送不回来。
 * 发出去就撒手，改成盯调试目标消失。
 */
async function dropFocusThief(accountSession) {
  await evaluate(accountSession, `(() => {
    window.atoolbox.closeAccountWindow()
    return true
  })()`)
  accountSession.close()
  await waitForTargetGone((item) => item.url.includes('window=account'), '个人中心独立窗口')
  await settle(600)
}

/** 结束子进程及其子孙进程。 */
function stopClient(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

/** 更新目录里当前残留的下载半成品。 */
function listPartialDownloads() {
  if (!existsSync(updatesDir)) return []
  return readdirSync(updatesDir).filter((name) => name.endsWith('.download'))
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)

  const port = await selectPort(Number(process.env.SMOKE_UPDATE_DIALOG_PORT || 3941))
  // 假下载服务端口。
  const apiBaseUrl = `http://127.0.0.1:${port}`
  // 客户端要连的服务端地址。
  const server = await startDownloadServer(port)
  // 限速下发安装包的假服务。
  log(`假下载服务已就绪：${apiBaseUrl}，${(totalBytes / 1024 / 1024).toFixed(0)} MB / 约 ${Math.round(totalBytes / chunkBytes * chunkIntervalMs / 1000)} 秒`)

  rmSync(sandboxDir, { recursive: true, force: true })
  mkdirSync(fakeTempDir, { recursive: true })
  // autoUpdate 关掉：每日静默检查会整体重写更新状态，别让它掺进这条时间线。
  writeFileSync(smokeDataPath, JSON.stringify({
    plugins: [],
    settings: { theme: 'light', autoUpdate: false, apiBaseUrl }
  }, null, 2), 'utf8')

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TMP: fakeTempDir,
      TEMP: fakeTempDir,
      TMPDIR: fakeTempDir,
      ATOOLBOX_DATA_PATH: smokeDataPath,
      ATOOLBOX_API_BASE_URL: apiBaseUrl,
      // 让主进程直接带着一个「有新版本」的状态启动，省掉一次真实版本查询。
      ATOOLBOX_SMOKE_UPDATE_AVAILABLE: '1',
      ATOOLBOX_SMOKE_SHORTCUT: process.env.SMOKE_UPDATE_DIALOG_SHORTCUT || 'CommandOrControl+Alt+Shift+F11'
    },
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
    stopClient(child)
    throw new Error('安装包下载进度弹窗烟测超时')
  }, timeoutMs)
  // 整体超时句柄。

  let mainSession = null
  // 主窗体调试会话。
  try {
    const mainTarget = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程', 60000)
    mainSession = await openSession(mainTarget.webSocketDebuggerUrl)
    await settle(1500)
    log('主窗体已就绪')

    const seeded = await evaluate(mainSession, 'window.atoolbox.getUpdateState()')
    // 启动时注入的更新状态。
    assert(seeded && seeded.phase === 'available' && seeded.updateAvailable === true, '启动时没有拿到「有新版本」状态：' + JSON.stringify(seeded))
    assert(seeded.downloadedBytes === 0, '新增的 downloadedBytes 字段没有跨 IPC 传过来：' + JSON.stringify(seeded))
    assert(seeded.sizeBytes === totalBytes, `注入版本的 sizeBytes 与假服务不一致：${seeded.sizeBytes} vs ${totalBytes}`)
    log('更新状态就位，且 downloadedBytes 已随状态下发')

    const idle = await readDialogState(mainSession)
    // 还没开始下载时的弹窗形态。
    assert(idle.present === false, '没开始下载就挂出了进度弹窗：' + JSON.stringify(idle))
    log('未下载时没有进度弹窗')

    // 挂一个自己的隐藏计数：主窗体每被收起来一次，这个数就加一。
    await evaluate(mainSession, `(() => {
      window.__updateSmokeHidden = 0
      if (window.__updateSmokeOff) window.__updateSmokeOff()
      window.__updateSmokeOff = window.atoolbox.onWindowHidden(() => { window.__updateSmokeHidden += 1 })
      return true
    })()`)

    // ---- 第一段：没有锁的时候，抢焦点确实会把主窗体收起来 ----
    await presentMainWindow(mainSession)
    await evaluate(mainSession, 'window.__updateSmokeHidden = 0')
    let thief = await stealFocus(mainSession)
    // 抢走焦点的个人中心独立窗口。
    const baselineHidden = await evaluate(mainSession, 'window.__updateSmokeHidden')
    // 无锁状态下主窗体被收起的次数。
    assert(baselineHidden >= 1, '没有可见性锁时抢焦点也没能把主窗体收起来，后面那段「不受失焦影响」就测不出东西了')
    await dropFocusThief(thief)
    log('基线成立：无锁时失焦会收起主窗体')

    // ---- 第二段：下载期间同样的操作收不起来 ----
    await presentMainWindow(mainSession)
    await evaluate(mainSession, 'window.__updateSmokeHidden = 0')
    // 不能 await：这个 invoke 要等整包下完才返回，而我们就是要在下载途中做断言。
    await evaluate(mainSession, `(() => {
      window.__updateSmokeResult = 'pending'
      window.atoolbox.downloadUpdate()
        .then((value) => { window.__updateSmokeResult = value })
        .catch((error) => { window.__updateSmokeResult = 'rejected:' + (error && error.message) })
      return true
    })()`)

    const downloading = await waitForPageState(mainSession, `(() => {
      const overlay = document.querySelector('.app-update-progress-overlay')
      const track = overlay ? overlay.querySelector('[role="progressbar"]') : null
      const value = track ? Number(track.getAttribute('aria-valuenow')) : -1
      return { ok: Boolean(overlay) && value >= 5, value, overlay: overlay !== null }
    })()`, '进度弹窗出现并且进度过 5%', 40000)
    log(`进度弹窗已出现，进度 ${downloading.value}%`)

    const dialog = await readDialogState(mainSession)
    // 下载途中的弹窗形态。
    assert(dialog.present, '下载途中读不到进度弹窗：' + JSON.stringify(dialog))
    assert(dialog.overlayCount === 1, '同时挂了多个进度弹窗：' + JSON.stringify(dialog))
    assert(dialog.ariaModal === 'true', '进度弹窗没有声明 aria-modal，读屏用户会以为背后还能操作：' + JSON.stringify(dialog))
    assert(dialog.position === 'absolute' && Number(dialog.zIndex) >= 70, '进度弹窗没有盖在最上层：' + JSON.stringify(dialog))
    // 令牌解析不出来就是漏在 style.css 的 --ps-* 选择器列表里没登记，界面上是个透明框。
    assert(dialog.themeClasses.length === 1, '进度弹窗没有带上主题类：' + JSON.stringify(dialog))
    assert(dialog.surfaceToken && dialog.primaryToken, '进度弹窗上的 --ps-* 设计令牌没解析出来，多半是没登记到主题选择器里：' + JSON.stringify(dialog))
    assert(!/rgba\(0, 0, 0, 0\)|transparent/.test(dialog.dialogBackground), '进度弹窗是透明的：' + JSON.stringify(dialog))
    assert(dialog.heading.includes('9.9.9'), '进度弹窗标题里没有版本号：' + JSON.stringify(dialog))
    assert(/%$/.test(dialog.percentText), '进度弹窗没有百分比文案：' + JSON.stringify(dialog))
    assert(dialog.sizeText.includes('/') && dialog.sizeText.includes('12.0 MB'), '进度弹窗没有「已下载 / 总大小」文案：' + JSON.stringify(dialog))
    assert(dialog.barWidth > 0, '进度条没有宽度：' + JSON.stringify(dialog))
    assert(dialog.spinner, '下载阶段没有转圈图标：' + JSON.stringify(dialog))
    assert(dialog.cancelLabel.includes('取消下载'), '进度弹窗上没有取消下载按钮：' + JSON.stringify(dialog))
    assert(dialog.cancelDisabled === false, '下载阶段的取消按钮是禁用的：' + JSON.stringify(dialog))
    // 这条是需求本身：进度不许再走 toast。
    assert(!/正在下载|下载进度|%/.test(dialog.toast), '进度还在用 toast 播报：' + JSON.stringify(dialog.toast))
    log('弹窗形态、设计令牌、取消按钮都对，且进度没有再走 toast')

    const partials = listPartialDownloads()
    // 下载途中的临时文件。
    assert(partials.length === 1, '下载途中更新目录里的 .download 半成品不是一个：' + JSON.stringify(readdirSync(updatesDir)))
    log('临时文件已落盘：' + partials[0])

    // ---- 下载期间抢焦点，主窗体必须还在 ----
    thief = await stealFocus(mainSession)
    const lockedHidden = await evaluate(mainSession, 'window.__updateSmokeHidden')
    // 下载期间主窗体被收起的次数。
    assert(lockedHidden === 0, `下载期间失焦把主窗体收起来了（${lockedHidden} 次）`)
    const stillOpen = await readDialogState(mainSession)
    // 抢焦点之后的弹窗形态。
    assert(stillOpen.present, '下载期间抢焦点之后进度弹窗没了：' + JSON.stringify(stillOpen))
    assert(stillOpen.ariaValueNow > dialog.ariaValueNow, `抢焦点之后下载不再推进：${dialog.ariaValueNow}% -> ${stillOpen.ariaValueNow}%`)
    await dropFocusThief(thief)
    log(`下载期间失焦不收窗，进度继续走到 ${stillOpen.ariaValueNow}%`)

    // ---- Esc 不该把下载弹窗按掉 ----
    for (const type of ['rawKeyDown', 'keyDown', 'keyUp']) {
      await mainSession.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    }
    await settle(600)
    const afterEscape = await readDialogState(mainSession)
    // 按过 Esc 之后的弹窗形态。
    assert(afterEscape.present, 'Esc 把下载进度弹窗按掉了，几百兆的下载不能被一次误按取消掉')
    const escapeState = await evaluate(mainSession, 'window.atoolbox.getUpdateState()')
    // 按过 Esc 之后的更新状态。
    assert(escapeState.phase === 'downloading', 'Esc 之后下载阶段变了：' + JSON.stringify(escapeState))
    log('Esc 没能关掉下载弹窗，下载照常')

    // ---- 点真实的取消按钮 ----
    const sentBeforeCancel = downloadBytesSent
    // 取消前服务端已下发的字节数。
    await evaluate(mainSession, `(() => {
      const button = document.querySelector('.app-update-progress-cancel')
      if (!button) throw new Error('找不到取消下载按钮')
      button.click()
      return true
    })()`)
    const cancelled = await waitForPageState(mainSession, `(async () => {
      const state = await window.atoolbox.getUpdateState()
      return { ok: state.phase === 'available', phase: state.phase, progress: state.progress, downloadedBytes: state.downloadedBytes, message: state.message }
    })()`, '取消后阶段退回 available', 30000)
    assert(cancelled.progress === 0 && cancelled.downloadedBytes === 0, '取消后进度没有归零：' + JSON.stringify(cancelled))
    assert(cancelled.message.includes('已取消'), '取消后的状态文案不对：' + JSON.stringify(cancelled))
    log('取消受理，阶段退回 available：' + cancelled.message)

    const afterCancel = await waitForPageState(mainSession, `(() => {
      const overlay = document.querySelector('.app-update-progress-overlay')
      const toast = document.querySelector('.global-status-toast')
      return { ok: overlay === null, toast: toast ? toast.textContent.trim() : '' }
    })()`, '进度弹窗关闭', 10000)
    assert(afterCancel.toast.includes('已取消下载'), '取消后没有给出提示：' + JSON.stringify(afterCancel))
    log('进度弹窗已关闭，并给了「已取消下载」提示')

    const settledResult = await waitForPageState(mainSession, `(() => {
      const value = window.__updateSmokeResult
      return { ok: value !== 'pending', value }
    })()`, 'downloadUpdate 返回', 15000)
    assert(settledResult.value === false, 'downloadUpdate 在用户取消时没有正常返回 false：' + JSON.stringify(settledResult))
    log('downloadUpdate 以 false 收尾，取消不算故障')

    // 只改 UI 状态而没真的停传输的话，这两条会露馅。
    await settle(1000)
    assert(downloadAborted, '服务端没看到连接被掐断，取消可能只改了界面而没停下载')
    assert(downloadBytesSent < totalBytes, `服务端把整包都发完了（${downloadBytesSent}/${totalBytes}），下载没有被真正中断`)
    const sentAfterCancel = downloadBytesSent
    // 取消后服务端最终下发的字节数。
    assert(sentAfterCancel - sentBeforeCancel < totalBytes / 4, '取消之后服务端还在大量下发数据')
    assert(downloadRequests === 1, '假服务收到的下载请求数不是 1：' + downloadRequests)
    log(`传输已中断：服务端下发 ${(downloadBytesSent / 1024 / 1024).toFixed(1)} MB / ${(totalBytes / 1024 / 1024).toFixed(0)} MB`)

    const leftovers = listPartialDownloads()
    // 取消后残留的下载半成品。
    assert(leftovers.length === 0, '取消后更新目录里还留着下载半成品：' + JSON.stringify(leftovers))
    log('临时文件已清干净')

    // ---- 第三段：取消之后锁必须放掉，失焦又能正常收窗 ----
    await presentMainWindow(mainSession)
    await evaluate(mainSession, 'window.__updateSmokeHidden = 0')
    thief = await stealFocus(mainSession)
    const releasedHidden = await evaluate(mainSession, 'window.__updateSmokeHidden')
    // 取消之后主窗体被收起的次数。
    assert(releasedHidden >= 1, '取消之后主窗体还是收不起来，下载期间拿的可见性锁没有放掉')
    await dropFocusThief(thief)
    log('取消后可见性锁已释放，失焦恢复正常收窗')

    // ---- 取消之后还能重来 ----
    await presentMainWindow(mainSession)
    await evaluate(mainSession, `(() => {
      window.atoolbox.downloadUpdate().catch(() => {})
      return true
    })()`)
    const retry = await waitForPageState(mainSession, `(() => {
      const overlay = document.querySelector('.app-update-progress-overlay')
      return { ok: overlay !== null, overlay: overlay !== null }
    })()`, '重新下载时进度弹窗再次出现', 30000)
    assert(retry.ok, '取消之后再点下载就没反应了')
    await evaluate(mainSession, 'window.atoolbox.cancelUpdate()')
    await waitForPageState(mainSession, `(async () => {
      const state = await window.atoolbox.getUpdateState()
      return { ok: state.phase === 'available', phase: state.phase }
    })()`, '第二次取消完成', 20000)
    assert(downloadRequests === 2, '第二次下载没有真的重新发起请求：' + downloadRequests)
    log('取消之后可以重新下载，红点没有作废')

    console.log('smoke-app-update-download: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    if (mainSession) mainSession.close()
    stopClient(child)
    server.close()
    rmSync(sandboxDir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
