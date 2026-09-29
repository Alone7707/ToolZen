import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer as createProbeServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 插件版本闸的真实 Electron 烟测：老客户端打开「要求更高宿主能力」的插件时，
 * 到底会不会被拦住、拦成什么样、有没有留下副作用。
 *
 * 为什么必须起真实 Electron 而不能只测纯函数：
 * 判定逻辑本身已由 smoke:plugin-compat 覆盖（那是纯函数，跑得飞快）。这一份要卡的是
 * **接线**——判定做出来了，但 RemotePluginHost 有没有真的用上它、`ready` 有没有照发、
 * 宿主那层过场遮罩会不会永久卡住。这类事只有把窗口真开起来才看得见，也正是
 * 「代码写了但界面没验证过」最容易漏掉的那一层。
 *
 * 怎么在真实客户端上造出「老客户端」：
 * 当前客户端的 HOST_API_LEVEL 是 2，真实加载一个要求 screen:capture 的插件**会**通过，
 * 所以不能拿它当反例。这里反过来种一个**要求未来能力**的插件（requires 一项当前
 * capability 表里没有登记的名字），效果与「旧客户端遇到新能力」完全等价：
 * `hasCapability` 对未登记的名字返回 false，闸门据此拦下。
 *
 * 走的是真实链路：真实主进程、真实数据文件、真实 RemotePluginHost.vue。
 * 跑法：pnpm run smoke:plugin-compat-window
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = join(desktopDir, 'out', 'main', 'index.js')
// 构建产物入口。
const debugPort = Number(process.env.SMOKE_COMPAT_WINDOW_PORT || 9347)
// CDP 调试端口。
const timeoutMs = Number(process.env.SMOKE_COMPAT_WINDOW_TIMEOUT || 120000)
// 整体超时。
const startedAt = Date.now()
// 起始时刻，日志里带上耗时。

const smokeDataDir = mkdtempSync(join(tmpdir(), 'toolzen-compat-window-'))
// 临时数据目录（跑完删）。
const smokeDataPath = join(smokeDataDir, 'toolzen-data.json')
// 临时数据文件。
const smokeUserDataDir = join(smokeDataDir, 'user-data')
// 隔离的 userData：不隔离会与本机正在跑的实例争用 Chromium 磁盘缓存。
// 被拦下的插件**不该发起任何网络请求**：入口地址指向一个必然连不上的端口，
// 万一闸门漏了、模块真被加载，这条也会以「加载失败」而不是「静默通过」暴露出来。
const unreachableEntryUrl = 'http://127.0.0.1:1/compat-probe.js'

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
    // 探测用的临时服务。
    tester.once('error', fail)
    tester.listen(0, '127.0.0.1', () => {
      const address = tester.address()
      // 系统分配到的地址。
      const port = typeof address === 'object' && address ? address.port : 0
      tester.close(() => done(port))
    })
  })
}

/**
 * 写入烟测数据：一个「要求未来能力」的远程插件 + 一个正常的对照插件。
 *
 * 两个插件的入口都指向连不上的地址。对照插件（不挑宿主）必然会走到加载失败，
 * 这恰好是我们要的：证明**闸门只拦该拦的**——同一个入口，一个因版本闸被拦在提示页，
 * 另一个正常走到网络加载。
 */
function seedData() {
  const now = new Date().toISOString()
  writeFileSync(smokeDataPath, JSON.stringify({
    users: [{ id: 1, username: 'compat_smoke', nickname: '兼容烟测', email: 'compat@smoke.test', role: 'user', createdAt: now }],
    currentUserId: 1,
    currentUser: { id: 1, username: 'compat_smoke', nickname: '兼容烟测', email: 'compat@smoke.test', avatar: null, role: 'user', isDeveloper: false },
    settings: {
      theme: 'light',
      autoUpdate: false,
      // 指向必然连不上的地址：这一趟不测商店，避免任何真实网络请求。
      apiBaseUrl: 'http://127.0.0.1:1',
      serverToken: 'compat_smoke_token',
      syncEnabled: false
    },
    plugins: [
      {
        id: 1,
        name: '需要未来能力',
        code: 'future_capability_probe',
        description: '硬依赖一项当前客户端没有的能力',
        keywords: ['future'],
        enabled: true,
        pluginType: 'remote',
        entry: unreachableEntryUrl,
        version: '1.0.0',
        author: 'smoke',
        permissions: [],
        // 关键：这一项在客户端的 HOST_CAPABILITY_LEVELS 里没有登记，
        // 等价于「旧客户端遇到它那个年代还不存在的能力」。
        requires: ['window:overlay'],
        optional: []
      },
      {
        id: 2,
        name: '不挑宿主',
        code: 'no_requirement_probe',
        description: '没声明任何兼容字段的普通插件',
        keywords: ['plain'],
        enabled: true,
        pluginType: 'remote',
        entry: unreachableEntryUrl,
        version: '1.0.0',
        author: 'smoke',
        permissions: [],
        minApiLevel: 0,
        requires: [],
        optional: []
      },
      {
        // 只缺**可选**能力：插件必须照常加载，但界面上要给出降级提示。
        // 这条路径此前是死代码——missingOptionalHint 定义了却没接进模板，
        // 所以「缺了可选能力」时用户什么都看不到，只会以为插件坏了。
        id: 3,
        name: '可选能力缺失',
        code: 'optional_missing_probe',
        description: '硬依赖都满足，只是有些可选功能用不了',
        keywords: ['optional'],
        enabled: true,
        pluginType: 'remote',
        entry: unreachableEntryUrl,
        version: '1.0.0',
        author: 'smoke',
        permissions: [],
        minApiLevel: 0,
        requires: [],
        optional: ['window:overlay', 'system:tray']
      }
    ],
    logs: [],
    searchHistory: [],
    recentLaunchers: [],
    pinnedLaunchers: []
  }, null, 2), 'utf8')
}

/** 反复取调试目标列表，直到某个目标满足条件或超时。 */
async function waitForTarget(match, description, waitMs = 20000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let lastSeen = []
  // 最近一次看到的目标地址，仅用于失败时诊断。
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      // 调试目标列表响应。
      const targets = await response.json()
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
      // 一条 CDP 消息。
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

/**
 * 从插件视图点「返回启动器」，回到能搜索的启动器页。
 *
 * 这一步是必须的：插件视图里标题栏（含主搜索框）被 `v-if` 收了起来，
 * 不回启动器就没法用搜索打开下一个插件。
 *
 * 按钮认 `.plugin-tool-return`：它是宿主顶栏 PluginFrameBar 里那颗图标按钮，
 * **没有可见文字**（只有 title / aria-label），按文字找是找不到的。
 */
async function backToLauncher(session) {
  const clicked = await evaluate(session, `(() => {
    const hit = document.querySelector('.plugin-tool-return')
    if (!hit) return { clicked: false }
    hit.click()
    return { clicked: true }
  })()`)
  await settle(900)
  return clicked
}

/**
 * 通过搜索框打开一个插件，等它落到插件工作区。
 *
 * 选择器都按真实类名写：主搜索框是 `.search-box input`（它自己没有类名），
 * 搜索结果项是 `.icon-result-tile`（LauncherTileButton 的 variant='result'）。
 */
async function openPluginBySearch(session, keyword) {
  await evaluate(session, `(async () => {
    const input = document.querySelector('.search-box input')
    if (!input) throw new Error('找不到主搜索框 .search-box input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    // Vue 的 v-model 认原生 setter 触发的那次 input 事件。
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.focus()
    return true
  })()`)
  await settle(900)
  const clicked = await evaluate(session, `(() => {
    const items = Array.from(document.querySelectorAll('.search-results-panel .icon-result-tile'))
    const hit = items.find((item) => (item.textContent || '').includes(${JSON.stringify(keyword)}))
    if (!hit) return { clicked: false, count: items.length, sample: items.slice(0, 8).map((item) => (item.textContent || '').trim().slice(0, 24)) }
    hit.click()
    return { clicked: true, count: items.length }
  })()`)
  return clicked
}

/**
 * 读取宿主容器当前的形态。
 *
 * 三个分支分开报，断言时才能区分「被闸门拦住」与「压根没进插件页」——
 * 两者都表现为「看不到插件内容」，但只有前者是我们要的。
 */
async function readHostState(session) {
  return evaluate(session, `(() => {
    const host = document.querySelector('.remote-plugin-host')
    const incompatible = document.querySelector('.remote-plugin-host-incompatible')
    const error = document.querySelector('.remote-plugin-host-error')
    const loading = document.querySelector('.remote-plugin-host-loading')
    const title = incompatible ? (incompatible.querySelector('.remote-plugin-host-incompatible-title')?.textContent || '').trim() : ''
    const reason = incompatible ? (incompatible.querySelector('.remote-plugin-host-incompatible-reason')?.textContent || '').trim() : ''
    const hint = incompatible ? (incompatible.querySelector('.remote-plugin-host-incompatible-hint')?.textContent || '').trim() : ''
    const updateButton = incompatible ? (incompatible.querySelector('.remote-plugin-host-update')?.textContent || '').trim() : ''
    return {
      hasHost: Boolean(host),
      hasIncompatible: Boolean(incompatible),
      hasError: Boolean(error),
      hasLoading: Boolean(loading),
      title, reason, hint, updateButton
    }
  })()`)
}

/** 等宿主容器稳定到某个形态（或超时后如实回报最后一次的样子）。 */
async function waitForHostState(session, predicate, description, waitMs = 15000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let last = null
  while (Date.now() < deadline) {
    last = await readHostState(session)
    if (predicate(last)) return last
    await settle(300)
  }
  throw new Error(`等不到${description}，最后一次读到：${JSON.stringify(last)}`)
}

/**
 * 等过场遮罩消失，返回是否消失与耗时。
 *
 * 「仍在参与渲染」才算盖着：display:none / visibility:hidden / opacity:0 都不算。
 * 单看元素是否存在会误判——它可能只是被隐藏了。
 */
async function waitForOverlayGone(session, waitMs) {
  const startedAt = Date.now()
  // 开始等待的时刻。
  let last = null
  while (Date.now() - startedAt < waitMs) {
    last = await evaluate(session, `(() => {
      const overlay = document.querySelector('.plugin-frame-loading')
      if (!overlay) return { present: false, visible: false }
      const style = window.getComputedStyle(overlay)
      const visible = style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0.01
      return { present: true, visible, display: style.display, opacity: style.opacity }
    })()`)
    if (!last.visible) return { gone: true, elapsedMs: Date.now() - startedAt, last }
    await settle(200)
  }
  return { gone: false, elapsedMs: Date.now() - startedAt, last }
}

/**
 * 等降级提示出现，返回是否出现与文本。
 *
 * 单独写一个而不是复用 waitForHostState：那条等的是「容器落到某个终态」，
 * 而这里要等的是一条**可能在加载过程中就出现**的提示——入口连不上时插件永远到不了终态，
 * 拿终态当条件会一直等下去（第一版就是这么写错的）。
 */
async function waitForDegradedHint(session, waitMs) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let last = { present: false, text: '' }
  while (Date.now() < deadline) {
    last = await evaluate(session, `(() => {
      const hint = document.querySelector('.remote-plugin-host-degraded')
      return { present: Boolean(hint), text: hint ? hint.textContent.trim() : '' }
    })()`)
    if (last.present) return last
    await settle(250)
  }
  return last
}

/** 收尾：杀掉子进程并删掉临时目录。 */
function cleanup(child) {
  if (!child) return
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill('SIGKILL')
  }
  child.unref()
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)

  /*
   * ELECTRON_RUN_AS_NODE 会让 Electron 以纯 Node 模式启动：Chromium 完全不加载，
   * 于是 `--remote-debugging-port` 被当成 Node 选项拒掉（bad option），
   * 而 app.setName 之类会报 "Cannot read properties of undefined"。
   * 这不是本项目的配置问题，但踩上之后报错与真实原因毫无关系，所以先明确拦一道。
   */
  assert(
    !process.env.ELECTRON_RUN_AS_NODE,
    '检测到 ELECTRON_RUN_AS_NODE 已设置：Electron 会以纯 Node 模式启动，CDP 端口不会打开。请先清除该环境变量再跑本烟测'
  )

  seedData()
  /*
   * --disable-gpu：这台机器上 GPU 进程会反复退出（exit_code=34），合成器恢复期间
   * 渲染进程的求值会挂住，表现成「页面求值一直没有返回」。断言不在乎渲染性能，
   * 走软件合成换稳定输出（shot-developer-panel.mjs 出于同一原因走 app.disableHardwareAcceleration）。
   */
  const child = spawn(process.execPath, [
    resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'),
    '--disable-gpu',
    `--remote-debugging-port=${debugPort}`,
    desktopDir
  ], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TOOLZEN_DATA_PATH: smokeDataPath,
      TOOLZEN_USER_DATA_PATH: smokeUserDataDir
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
    cleanup(child)
    console.error('版本闸烟测超时')
    process.exitCode = 1
  }, timeoutMs)
  // 整体超时句柄。

  let session = null
  try {
    /*
     * 连上主窗体。
     *
     * 带重试是必要的：`/json/list` 报出目标与 WebSocket 真正建立之间，页面可能刚好在导航
     * （构建产物加载、或初始重定向），此时那个 webSocketDebuggerUrl 已经作废，连上去直接失败。
     * 直接抛出去会得到一个与真实原因无关的「调试连接失败」。
     */
    let connected = false
    // 是否已经建立可用会话。
    let lastConnectError = null
    // 最近一次连接失败原因。
    for (let attempt = 0; attempt < 6 && !connected; attempt += 1) {
      const target = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程', 40000)
      try {
        session = await openSession(target.webSocketDebuggerUrl)
        // 立刻探一次：连接建立但页面已作废时，这一步会先炸出来。
        await evaluate(session, '1')
        connected = true
      } catch (error) {
        lastConnectError = error
        if (session) session.close()
        session = null
        await settle(600)
      }
    }
    assert(connected && session, `连不上主窗体调试目标：${lastConnectError instanceof Error ? lastConnectError.message : String(lastConnectError)}`)
    await settle(2000)
    log('主窗体已就绪')

    // 主窗体默认失焦即隐藏，取可见性锁把它按住，免得后续操作撞上隐藏时机。
    await evaluate(session, 'window.toolzen.holdWindowVisible()')
    await settle(500)

    // ---- 1. 要求未来能力的插件：必须被版本闸拦在提示页 ----
    const opened = await openPluginBySearch(session, '需要未来能力')
    assert(opened.clicked, `搜索后没能点开插件：${JSON.stringify(opened)}`)
    const blocked = await waitForHostState(session, (state) => state.hasIncompatible, '插件提示页')
    assert(blocked.hasIncompatible, `要求未来能力的插件应当被拦下：${JSON.stringify(blocked)}`)
    assert(!blocked.hasError, `被闸门拦下时不该同时出现加载失败：${JSON.stringify(blocked)}`)
    assert(blocked.title.includes('需要更新客户端'), `提示页标题应当说明要更新客户端：${blocked.title}`)
    // 原因必须点明缺的是哪一项，而不是一句笼统的「不兼容」。
    assert(blocked.reason.includes('window:overlay'), `提示页应当点明缺哪项能力（未登记的能力退回原名）：${blocked.reason}`)
    assert(blocked.updateButton.includes('更新'), `提示页应当给出更新入口：${blocked.updateButton}`)
    log(`被拦下：${blocked.title} / ${blocked.reason}`)

    // ---- 2. 被拦下时不能留下卡住的过场遮罩 ----
    // 不兼容时模块根本不会被加载，也就没人发 ready 事件；若宿主没在闸门里补发，
    // 用户看到的会是一片盖住整个界面的过场，连提示页都点不到。
    // 这条必须紧跟在「刚被拦下」之后查——切走再回来就不是同一个状态了。
    //
    // 用轮询而不是「立刻查一次」：宿主撤遮罩要等窗口高度落地（IPC 往返），
    // 中间有几十到几百毫秒是正常的。要紧的是**它最终会不会撤**，以及**要多久**——
    // 所以这里把耗时一并报出来，真变成「一直不撤」时也一眼看得出是哪一种。
    const overlay = await waitForOverlayGone(session, 8000)
    assert(overlay.gone, `被拦下后过场遮罩一直没有撤掉（ready 没有补发，提示页被盖住点不到）：${JSON.stringify(overlay)}`)
    log(`过场遮罩已撤（耗时 ${overlay.elapsedMs}ms），提示页可交互`)

    // ---- 3. 提示页可点：更新按钮真的能点（不抛异常） ----
    const clickable = await evaluate(session, `(() => {
      const button = document.querySelector('.remote-plugin-host-incompatible .remote-plugin-host-update')
      if (!button) return { found: false }
      button.click()
      return { found: true, disabled: Boolean(button.disabled) }
    })()`)
    assert(clickable.found, '提示页上的更新按钮不存在')
    assert(!clickable.disabled, '提示页上的更新按钮是禁用的')
    await settle(800)
    log('更新按钮可点击')

    // ---- 4. 闸门不能误伤不挑宿主的插件 ----
    // 两个插件的入口地址完全相同且都连不上：区别只在于一个声明了 requires。
    // 因此「一个停在提示页、另一个照常走到加载失败」正好证明闸门是按声明精确拦的，
    // 而不是把插件页整体搞坏了——这是这条用例里最要紧的反向断言。
    const back = await backToLauncher(session)
    assert(back.clicked, `没能从插件页返回启动器，拿不到搜索框：${JSON.stringify(back)}`)
    const plainOpened = await openPluginBySearch(session, '不挑宿主')
    assert(plainOpened.clicked, `搜索后没能点开对照插件：${JSON.stringify(plainOpened)}`)
    const plainState = await waitForHostState(
      session,
      (state) => state.hasError || state.hasIncompatible,
      '对照插件落到某个终态'
    )
    assert(!plainState.hasIncompatible, `不挑宿主的插件不该被版本闸拦下：${JSON.stringify(plainState)}`)
    assert(plainState.hasError, `不挑宿主的插件应当照常走到加载失败（入口故意指向连不上的地址）：${JSON.stringify(plainState)}`)
    log('对照插件未被拦下，照常走到加载失败')

    // ---- 5. 只缺可选能力：放行 + 给出降级提示 ----
    // 这条路径此前是死代码（missingOptionalHint 定义了却没接进模板）：
    // 插件照常加载，但用户看不到任何「有些功能用不了」的说明，只会以为插件坏了。
    const back2 = await backToLauncher(session)
    assert(back2.clicked, `没能返回启动器：${JSON.stringify(back2)}`)
    const optOpened = await openPluginBySearch(session, '可选能力缺失')
    assert(optOpened.clicked, `没能点开「可选能力缺失」插件：${JSON.stringify(optOpened)}`)
    // 等降级提示出现即可——入口连不上，插件最终会走到加载失败，但那条提示必须在
    // **加载中**就已经显示（它挂在 Suspense 之外，不受异步解析挂起影响）。
    const degraded = await waitForDegradedHint(session, 8000)
    assert(degraded.present, `缺可选能力时应当给出降级提示，实际没找到 .remote-plugin-host-degraded：${JSON.stringify(degraded)}`)
    assert(degraded.text.includes('2'), `提示应当说明缺了几项（本用例缺 2 项）：${degraded.text}`)
    // 同时确认它没被版本闸误拦。
    const optState = await readHostState(session)
    assert(!optState.hasIncompatible, `只缺可选能力时不该被拦下：${JSON.stringify(optState)}`)
    log(`降级提示已显示：${degraded.text}`)

    console.log('smoke-plugin-compat-window: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    if (session) session.close()
    cleanup(child)
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
