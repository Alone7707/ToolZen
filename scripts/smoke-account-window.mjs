import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 个人中心独立窗口的端到端烟测。
 *
 * 用 --remote-debugging-port 起构建产物，再通过 CDP 在真实的渲染进程里跑断言。
 * 这条链路只在真窗口里成立，纯类型检查和挂 browserMock 的取证窗口都覆盖不到：
 * 双击手势要真的经过 pointerdown（顶栏同时是「按住拖动窗口」的拖动面，声明成
 * -webkit-app-region: drag 就再也收不到 dblclick），跨窗口同步要真的走主进程广播，
 * 「收回启动器」要真的把窗口关掉并让主窗体回到同一子页。
 *
 * 覆盖：双击顶栏分离、独立窗口的外壳几何与标题栏、主窗体的内嵌那份已关、
 * 独立窗口不改主窗体高度、点头像聚焦而不是再开一份、两个方向的实时同步、
 * 最大化时圆角归零、收回启动器、关掉之后还能再分离、标题栏的 ✕ 等于关窗（不是收回）、
 * 顶栏那颗 ✕ 与侧栏那颗返回键只在启动器里有。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = join(desktopDir, 'out', 'main', 'index.js')
// 构建产物入口。
const debugPort = Number(process.env.SMOKE_ACCOUNT_PORT || 9335)
// CDP 调试端口。
const timeoutMs = Number(process.env.SMOKE_ACCOUNT_TIMEOUT || 180000)
// 整体超时。
const startedAt = Date.now()
// 起始时刻，日志里带上耗时，卡在哪一步能一眼看出来。
const smokeDataDir = mkdtempSync(join(tmpdir(), 'atoolbox-accountwin-'))
// 临时数据目录。
const smokeDataPath = join(smokeDataDir, 'atoolbox-data.json')
// 临时数据文件。
const smokeUser = { id: 1, username: 'account_smoke', nickname: '个人中心烟测', email: 'account@smoke.test', role: 'user', createdAt: new Date().toISOString() }
// 当前登录账号缓存：登录态决定个人中心右侧是资料面板还是登录面板，退出同步那一步要靠它。
const titlebarHeight = 48
// 自绘标题栏高度，和 style.css 里的 --plugin-window-titlebar-height 对齐。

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

/** 确认某个调试目标已经消失。 */
async function waitForTargetGone(match, description, waitMs = 10000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  while (Date.now() < deadline) {
    try {
      const targets = await listTargets()
      // 当前所有调试目标。
      if (!targets.some((item) => item.type === 'page' && match(item))) return
    } catch {
      // 进程已退出也算消失。
      return
    }
    await settle(300)
  }
  throw new Error(`${description}没有消失`)
}

/** 数一数当前开着几个个人中心独立窗口。 */
async function countAccountWindows() {
  const targets = await listTargets()
  // 当前所有调试目标。
  return targets.filter((item) => item.type === 'page' && item.url.includes('window=account')).length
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
async function waitForPageState(session, expression, description, waitMs = 15000) {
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

/**
 * 在某个元素上做一次真实的双击。
 *
 * 不用 dispatchEvent 合成 dblclick：那样绕开了 pointerdown，而这条顶栏同时是「按住拖动窗口」
 * 的拖动面（pointerdown 里会 setPointerCapture 并让主进程开始跟随光标）。合成事件测不出
 * 「拖动实现把双击吞掉」这类回归，走 Input 域才是用户真按下去的那条路径。
 */
async function doubleClickElement(session, selector, description, offsetX = 40) {
  const box = await evaluate(session, `(() => {
    const node = document.querySelector(${JSON.stringify(selector)})
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return { x: Math.round(rect.left + ${offsetX}), y: Math.round(rect.top + rect.height / 2), width: Math.round(rect.width), height: Math.round(rect.height) }
  })()`)
  // 落点与元素尺寸。
  assert(box && box.width > 0 && box.height > 0, `找不到${description}（${selector}）：` + JSON.stringify(box))
  for (const clickCount of [1, 2]) {
    await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount })
    await settle(40)
    await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount })
    await settle(40)
  }
  return box
}

/**
 * 标题栏得真能拖动窗口，窗口控制按钮得真能点。
 *
 * 与 smoke-developer-window.mjs 同一套取点判定：-webkit-app-region 不继承，只有显式的 no-drag
 * 会在拖动区上挖洞，所以拿 elementFromPoint 命中的元素往上找最近一个显式声明，
 * 这跟 Chromium 自己算拖动区的口径一致。沿中线等距扫一遍，按落点上有什么分开判。
 */
async function assertTitlebarDraggable(session, label) {
  const probe = await evaluate(session, `(() => {
    const bar = document.querySelector('.plugin-window-titlebar')
    if (!bar) return { bar: false, points: [], controls: [] }
    const resolve = (node) => {
      for (let current = node; current; current = current.parentElement) {
        const region = getComputedStyle(current).getPropertyValue('-webkit-app-region').trim()
        if (region === 'drag' || region === 'no-drag') return region
        if (current === bar) break
      }
      return 'none'
    }
    const isInteractive = (node) => {
      for (let current = node; current; current = current.parentElement) {
        if (current.tagName === 'BUTTON' || (current.getAttribute && current.getAttribute('role') === 'button')) return true
        if (current === bar) break
      }
      return false
    }
    const describe = (node) => (node ? String(node.className || node.tagName) : '(无元素)')
    const box = bar.getBoundingClientRect()
    const y = box.top + box.height / 2
    const points = []
    for (let ratio = 0.05; ratio <= 0.951; ratio += 0.05) {
      const node = document.elementFromPoint(box.left + box.width * ratio, y)
      points.push({ ratio: Number(ratio.toFixed(2)), interactive: isInteractive(node), region: resolve(node), target: describe(node) })
    }
    const controls = Array.from(bar.querySelectorAll('.plugin-window-control')).map((button) => {
      const rect = button.getBoundingClientRect()
      const node = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return { title: button.getAttribute('title') || '', region: resolve(node), target: describe(node) }
    })
    return { bar: true, points, controls }
  })()`)
  assert(probe.bar, label + '没有渲染标题栏')
  const swallowed = probe.points.filter((point) => point.interactive && point.region !== 'no-drag')
  assert(swallowed.length === 0, label + '标题栏上的按钮被拖动区吞掉了：' + JSON.stringify(swallowed))
  const dead = probe.points.filter((point) => !point.interactive && point.region === 'none')
  assert(dead.length === 0, label + '标题栏上有既拖不动窗口、也没人接鼠标事件的位置：' + JSON.stringify(dead))
  const draggable = probe.points.filter((point) => !point.interactive && point.region === 'drag')
  assert(draggable.length >= 4, label + '标题栏上几乎没有可以下手拖动的空处：' + JSON.stringify(probe.points))
  assert(probe.controls.length === 3, label + '标题栏上的窗口控制按钮不是三个：' + JSON.stringify(probe.controls))
  const blocked = probe.controls.filter((control) => control.region !== 'no-drag')
  assert(blocked.length === 0, label + '的窗口控制按钮被拖动区吞掉了：' + JSON.stringify(blocked))
  log(label + '标题栏可拖动（' + draggable.length + ' 处可下手），控制按钮可点击')
}

/** 读取标题栏当前标注的风格，以及三个控制按钮按屏幕位置从左到右排出来的几何。 */
function readTitleBarLayout(session) {
  return evaluate(session, `(() => {
    const shell = document.querySelector('.app-shell.plugin-window-shell')
    const bar = document.querySelector('.plugin-window-titlebar')
    const title = document.querySelector('.plugin-window-title')
    if (!shell || !bar || !title) return { ok: false, shell: shell !== null, bar: bar !== null, title: title !== null }
    // 按 DOM 上的类名认按钮：zoom 的 title 会随最大化状态在「最大化 / 还原」之间变，不能拿来认人。
    const kindOf = (button) => {
      if (button.classList.contains('plugin-window-control-close')) return 'close'
      if (button.classList.contains('plugin-window-control-minimize')) return 'minimize'
      if (button.classList.contains('plugin-window-control-zoom')) return 'zoom'
      return 'unknown'
    }
    const box = bar.getBoundingClientRect()
    const titleBox = title.getBoundingClientRect()
    const controls = Array.from(bar.querySelectorAll('.plugin-window-control'))
      .map((button) => {
        const rect = button.getBoundingClientRect()
        return {
          kind: kindOf(button),
          centerX: Math.round(rect.left + rect.width / 2),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        }
      })
      .sort((left, right) => left.centerX - right.centerX)
    return {
      ok: true,
      style: shell.classList.contains('titlebar-win') ? 'win' : shell.classList.contains('titlebar-mac') ? 'mac' : '(没有标注风格)',
      barWidth: Math.round(box.width),
      barHeight: Math.round(box.height),
      barCenterX: Math.round(box.left + box.width / 2),
      barTop: Math.round(box.top),
      barBottom: Math.round(box.bottom),
      titleText: (title.textContent || '').trim(),
      titleAlign: getComputedStyle(title).textAlign,
      titleBox: {
        left: Math.round(titleBox.left),
        top: Math.round(titleBox.top),
        bottom: Math.round(titleBox.bottom),
        width: Math.round(titleBox.width),
        height: Math.round(titleBox.height)
      },
      controls
    }
  })()`)
}

/**
 * 断言标题栏真的长成了指定风格。
 *
 * 只看 class 不够：那只证明设置传到了渲染层，不证明样式生效。这里按几何判——
 * win 风格是三个通高方块贴在右上角、从左到右 最小化 → 最大化 → 关闭、标题左对齐；
 * mac 风格是三个 13px 圆点在左上角、从左到右 关闭 → 最小化 → 最大化、标题居中。
 */
function assertTitleBarLayout(layout, label, expected) {
  assert(layout.ok, label + '没有渲染出标题栏：' + JSON.stringify(layout))
  assert(layout.style === expected, label + '标注的标题栏风格不是 ' + expected + '：' + JSON.stringify(layout))
  assert(layout.controls.length === 3, label + '标题栏上的窗口控制按钮不是三个：' + JSON.stringify(layout.controls))
  assert(
    layout.titleBox.width > 0 && layout.titleBox.height >= 20,
    label + '的标题量出来是个空盒子（大概被挤出标题栏那一行了）：' + JSON.stringify(layout)
  )
  assert(
    layout.titleBox.top >= layout.barTop - 1 && layout.titleBox.bottom <= layout.barBottom + 1,
    label + '的标题没有落在标题栏那一行里：' + JSON.stringify(layout)
  )
  const order = layout.controls.map((control) => control.kind).join(' → ')
  // 按钮从左到右的实际视觉顺序。
  if (expected === 'win') {
    assert(order === 'minimize → zoom → close', label + '的 win 风格按钮顺序不对：' + order)
    const misplaced = layout.controls.filter((control) => control.centerX <= layout.barCenterX)
    assert(misplaced.length === 0, label + '的 win 风格按钮没有全部落在标题栏右半边：' + JSON.stringify(layout))
    const wrongSize = layout.controls.filter((control) => Math.abs(control.width - 46) > 2 || Math.abs(control.height - layout.barHeight) > 2)
    assert(wrongSize.length === 0, label + '的 win 风格按钮不是 46px 宽的通高方块：' + JSON.stringify(layout))
    assert(layout.titleAlign === 'left', label + '的 win 风格标题没有左对齐：' + layout.titleAlign)
    assert(layout.titleBox.left < layout.barCenterX, label + '的 win 风格标题没有起在标题栏左半边：' + JSON.stringify(layout))
  } else {
    assert(order === 'close → minimize → zoom', label + '的 mac 风格交通灯顺序不对：' + order)
    const misplaced = layout.controls.filter((control) => control.centerX >= layout.barCenterX)
    assert(misplaced.length === 0, label + '的 mac 风格交通灯没有全部落在标题栏左半边：' + JSON.stringify(layout))
    const wrongSize = layout.controls.filter((control) => Math.abs(control.width - 13) > 2 || Math.abs(control.height - 13) > 2)
    assert(wrongSize.length === 0, label + '的 mac 风格交通灯不是 13px 圆点：' + JSON.stringify(layout))
    assert(layout.titleAlign === 'center', label + '的 mac 风格标题没有居中：' + layout.titleAlign)
  }
  log(label + '的标题栏是 ' + expected + ' 风格（' + order + '）')
}

/** 读个人中心窗口的外壳几何与形态：工作区要严丝合缝填满标题栏下面那一行。 */
function readAccountShell(session) {
  return evaluate(session, `(() => {
    const shell = document.querySelector('.app-shell')
    const bar = document.querySelector('.plugin-window-titlebar')
    const workspace = document.querySelector('.workspace')
    const page = document.querySelector('.personal-center-page')
    if (!shell || !bar || !workspace || !page) {
      return { ok: false, shell: shell !== null, bar: bar !== null, workspace: workspace !== null, page: page !== null }
    }
    const barBox = bar.getBoundingClientRect()
    const workspaceBox = workspace.getBoundingClientRect()
    const pageStyle = getComputedStyle(page)
    const activeNav = Array.from(document.querySelectorAll('.settings-sidebar-button'))
      .filter((button) => button.classList.contains('active'))
      .map((button) => (button.textContent || '').trim())
    return {
      ok: true,
      classes: Array.from(shell.classList),
      documentTitle: document.title,
      barHeight: Math.round(barBox.height),
      workspaceTop: Math.round(workspaceBox.top),
      workspaceHeight: Math.round(workspaceBox.height),
      workspaceWidth: Math.round(workspaceBox.width),
      workspaceRadius: getComputedStyle(workspace).borderTopLeftRadius,
      shellRadius: getComputedStyle(shell).borderTopLeftRadius,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      pageRadius: pageStyle.borderTopLeftRadius,
      pageBorderWidth: pageStyle.borderTopWidth,
      pageShadow: pageStyle.boxShadow,
      headerRegion: getComputedStyle(document.querySelector('.personal-center-header')).getPropertyValue('-webkit-app-region').trim(),
      headerIsDragSurface: document.querySelector('.personal-center-header').classList.contains('personal-center-drag-surface'),
      inPageClose: document.querySelector('.personal-center-close') !== null,
      titlebarClose: document.querySelector('.plugin-window-titlebar .plugin-window-control-close') !== null,
      sidebarBack: document.querySelector('.settings-sidebar-back') !== null,
      activeNav,
      launcherTitlebar: document.querySelector('header.titlebar') !== null,
      launcherSearch: document.querySelector('.search-panel') !== null,
      loggedIn: document.querySelector('.account-panel') !== null,
      loginPanel: document.querySelector('.settings-auth') !== null
    }
  })()`)
}

/** 读主窗体这边和个人中心有关的形态。 */
function readMainState(session) {
  return evaluate(session, `(() => {
    const shell = document.querySelector('.app-shell')
    const workspace = document.querySelector('.workspace')
    const activeNav = Array.from(document.querySelectorAll('.settings-sidebar-button'))
      .filter((button) => button.classList.contains('active'))
      .map((button) => (button.textContent || '').trim())
    return {
      classes: shell ? Array.from(shell.classList) : [],
      personalCenterActive: Boolean(workspace && workspace.classList.contains('personal-center-active')),
      hasPersonalCenterPage: document.querySelector('.personal-center-page') !== null,
      activeNav,
      innerHeight: window.innerHeight
    }
  })()`)
}

/** 点某个按钮：按文字找，找不到就把候选项带出来。 */
async function clickButton(session, selector, text, description) {
  const clicked = await evaluate(session, `(() => {
    const buttons = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
    const hit = buttons.find((button) => (button.textContent || '').includes(${JSON.stringify(text)}))
    if (!hit) return { ok: false, candidates: buttons.map((button) => (button.textContent || '').trim()) }
    hit.click()
    return { ok: true, candidates: [] }
  })()`)
  assert(clicked.ok, `找不到${description}，当前候选：` + JSON.stringify(clicked.candidates))
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)
  writeFileSync(smokeDataPath, JSON.stringify({ users: [smokeUser], currentUserId: smokeUser.id, settings: { theme: 'light' } }, null, 2), 'utf8')

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    env: { ...process.env, ATOOLBOX_DATA_PATH: smokeDataPath, ATOOLBOX_SMOKE_SHORTCUT: process.env.SMOKE_ACCOUNT_SHORTCUT || 'CommandOrControl+Alt+Shift+F10' },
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
    throw new Error('个人中心独立窗口烟测超时')
  }, timeoutMs)
  // 整体超时句柄。

  let mainSession = null
  // 主窗体调试会话。
  let accountSession = null
  // 个人中心独立窗口调试会话。
  try {
    const mainTarget = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程', 40000)
    mainSession = await openSession(mainTarget.webSocketDebuggerUrl)
    await settle(1500)
    log('主窗体已就绪')

    // 标题栏风格没写进烟测数据文件，主进程会按本机平台补默认值——个人中心窗口开出来就该是这个风格。
    const platformTitleBarStyle = await evaluate(mainSession, 'window.atoolbox.getDefaultTitleBarStyle()')
    // 本机平台默认的标题栏风格。
    assert(platformTitleBarStyle === 'mac' || platformTitleBarStyle === 'win', '本机默认的标题栏风格不是 mac / win：' + JSON.stringify(platformTitleBarStyle))

    const initialState = await evaluate(mainSession, 'window.atoolbox.getAccountWindowState()')
    // 个人中心窗口的初始状态。
    assert(initialState && initialState.open === false, '启动时就报告个人中心窗口开着：' + JSON.stringify(initialState))

    // 走真实入口：点头像打开内嵌的个人中心。
    await clickButton(mainSession, 'button.avatar-circle-button', '', '主窗体的头像入口')
    const embedded = await waitForPageState(mainSession, `(() => {
      const workspace = document.querySelector('.workspace')
      const header = document.querySelector('.personal-center-header')
      return {
        ok: Boolean(workspace && workspace.classList.contains('personal-center-active') && header),
        personalCenterActive: Boolean(workspace && workspace.classList.contains('personal-center-active')),
        header: header !== null,
        region: header ? getComputedStyle(header).getPropertyValue('-webkit-app-region').trim() : '(无元素)',
        dragSurface: header ? header.classList.contains('personal-center-drag-surface') : false,
        hint: header ? (header.getAttribute('title') || '') : '',
        inPageClose: document.querySelector('.personal-center-close') !== null,
        sidebarBack: ((document.querySelector('.settings-sidebar-back') || {}).textContent || '').trim()
      }
    })()`, '主窗体打开内嵌个人中心')
    /*
     * 顶栏必须是 no-drag。
     *
     * 这是本功能最容易悄悄坏掉的一处：把顶栏写回 -webkit-app-region: drag，界面上一点看不出来，
     * 按住照样能拖窗口，但按下的鼠标消息进的是系统非客户区处理，DOM 侧连 dblclick 都收不到，
     * 「双击分离」就彻底没了。拖动改由 useWindowDragSurface 自己驱动，两个手势才能共用整片区域。
     */
    assert(embedded.region === 'no-drag', '个人中心顶栏被声明成了原生拖动区，双击手势会被系统吞掉：' + JSON.stringify(embedded))
    assert(embedded.dragSurface, '个人中心顶栏没有挂上自绘拖动面：' + JSON.stringify(embedded))
    assert(embedded.hint.includes('双击'), '个人中心顶栏没有提示可以双击分离：' + JSON.stringify(embedded))
    // 启动器里这颗 ✕ 是唯一的关闭入口（另外两条是 Esc 和侧栏左下角那颗返回键），必须在。
    // 它同时是下面「独立窗口里没有它」那条的对照：选择器写错或按钮改名的话这里先炸，
    // 不会让那条断言凭空为真。左下角那颗返回键同理，两颗都只在启动器里出现。
    assert(embedded.inPageClose, '启动器里的个人中心顶栏没有那颗 ✕：' + JSON.stringify(embedded))
    assert(embedded.sidebarBack === '返回启动器', '启动器里侧栏左下角那颗键不是「返回启动器」：' + JSON.stringify(embedded))
    log('主窗体内嵌个人中心已打开，顶栏同时是拖动面与双击手势区')

    // 双击顶栏分离。
    await doubleClickElement(mainSession, '.personal-center-header', '主窗体的个人中心顶栏')
    const accountTarget = await waitForTarget((item) => item.url.includes('window=account'), '个人中心独立窗口')
    assert(accountTarget.url.includes('view=account'), '分离时没有把当前子页带到独立窗口：' + accountTarget.url)
    accountSession = await openSession(accountTarget.webSocketDebuggerUrl)
    await settle(1500)
    log('双击顶栏分离出了个人中心独立窗口')

    // 独立窗口的外壳：两行 grid，工作区严丝合缝填满标题栏下面那一行，内嵌态的圆角 / 描边 / 阴影全撤掉。
    const shell = await readAccountShell(accountSession)
    assert(shell.ok, '个人中心独立窗口没有渲染出外壳：' + JSON.stringify(shell))
    assert(shell.documentTitle === '个人中心', '个人中心独立窗口的文档标题不对：' + JSON.stringify(shell.documentTitle))
    for (const expected of ['plugin-window-shell', 'account-window-shell', 'titlebar-' + platformTitleBarStyle]) {
      assert(shell.classes.includes(expected), '个人中心独立窗口的外壳少了 ' + expected + '：' + JSON.stringify(shell.classes))
    }
    assert(Math.abs(shell.barHeight - titlebarHeight) <= 1, '个人中心独立窗口的标题栏不是 ' + titlebarHeight + 'px 高：' + JSON.stringify(shell))
    assert(Math.abs(shell.workspaceTop - shell.barHeight) <= 1, '工作区没有紧贴在标题栏下面：' + JSON.stringify(shell))
    /*
     * 工作区的高宽是本改动最容易翻车的地方。
     *
     * .workspace 本体写的是 width: 100vw; height: 100vh（还带一条 .app-shell.light .workspace 的
     * 同权重声明），照原样放进两行 grid 就会比第二行整整高出一条标题栏，底部被 overflow: hidden 裁掉。
     */
    assert(Math.abs(shell.workspaceHeight - (shell.innerHeight - shell.barHeight)) <= 1, '工作区没有填满标题栏下面那一行：' + JSON.stringify(shell))
    assert(Math.abs(shell.workspaceWidth - shell.innerWidth) <= 1, '工作区的宽度不等于窗口宽度：' + JSON.stringify(shell))
    assert(shell.scrollWidth <= shell.innerWidth + 1, '个人中心独立窗口出现了横向溢出：' + JSON.stringify(shell))
    assert(shell.workspaceRadius === '0px', '独立窗口里的工作区还留着内嵌态的圆角：' + JSON.stringify(shell))
    assert(shell.pageRadius === '0px', '独立窗口里的个人中心还留着内嵌态的圆角：' + JSON.stringify(shell))
    assert(shell.pageBorderWidth === '0px', '独立窗口里的个人中心还留着内嵌态的描边：' + JSON.stringify(shell))
    assert(shell.pageShadow === 'none', '独立窗口里的个人中心还留着内嵌态的阴影：' + JSON.stringify(shell))
    // 独立窗口里的顶栏就是一条普通标题条：拖窗口交给上面那条自绘标题栏，它自己不能再去拖主窗体。
    assert(shell.headerRegion === 'no-drag', '独立窗口里的个人中心顶栏被算进了原生拖动区：' + JSON.stringify(shell))
    assert(!shell.headerIsDragSurface, '独立窗口里的个人中心顶栏还挂着拖主窗体的拖动面：' + JSON.stringify(shell))
    /*
     * 顶栏里那颗 ✕ 在独立窗口里必须没有。
     *
     * 标题栏上已经有一颗，两颗点下去还是同一个 requestClosePersonalCenter；量出来一颗在
     * top 0、一颗在 top 70，右边缘只差 20px，就是上下叠在右上角的两个同义按钮。开发者专区
     * 那个独立窗口用的是同源顶栏，那边本来就没有这颗（DeveloperWindowApp.vue），两边对齐。
     */
    assert(shell.titlebarClose, '独立窗口的自绘标题栏里没有关闭按钮：' + JSON.stringify(shell))
    assert(!shell.inPageClose, '独立窗口的个人中心顶栏里还留着那颗 ✕，右上角变成两颗同义的关闭按钮：' + JSON.stringify(shell))
    /*
     * 侧栏左下角那颗键同样不该在。
     *
     * 它在独立窗口里的含义是「收回启动器」，而从托盘或悬浮球直接打开设置窗口的人从没分离过什么，
     * 一颗让窗口消失、启动器里却多出一份个人中心的按钮只会让人以为点错了。收回那条链路没删，
     * 下面那一步直接调 preload 的 reattachAccountWindow 覆盖它。
     */
    assert(!shell.sidebarBack, '独立窗口的侧栏左下角还留着那颗返回键：' + JSON.stringify(shell))
    assert(!shell.launcherTitlebar, '个人中心独立窗口里还留着启动器的标题栏：' + JSON.stringify(shell))
    assert(!shell.launcherSearch, '个人中心独立窗口里还留着启动器的搜索面板：' + JSON.stringify(shell))
    assert(shell.loggedIn && !shell.loginPanel, '个人中心独立窗口没有读到登录态：' + JSON.stringify(shell))
    assert(shell.activeNav.join(' / ') === '我的账号', '个人中心独立窗口没有停在分离时的子页：' + JSON.stringify(shell.activeNav))
    log('个人中心独立窗口的外壳与内容都已落地')

    await assertTitlebarDraggable(accountSession, '个人中心窗口')
    // 初值走的是加载 URL 上的 titlebar 参数，所以开窗第一帧就该是平台风格，不该先画一帧 mac 再跳。
    const accountLayout = await readTitleBarLayout(accountSession)
    assertTitleBarLayout(accountLayout, '个人中心窗口', platformTitleBarStyle)
    assert(accountLayout.titleText === '个人中心', '个人中心窗口标题栏上的标题不对：' + JSON.stringify(accountLayout.titleText))

    // 主窗体这边：内嵌那份要关掉（搬走语义，全程只存在一份个人中心）。
    const afterDetach = await waitForPageState(mainSession, `(() => {
      const workspace = document.querySelector('.workspace')
      return {
        ok: Boolean(workspace) && !workspace.classList.contains('personal-center-active') && document.querySelector('.personal-center-page') === null,
        personalCenterActive: Boolean(workspace && workspace.classList.contains('personal-center-active')),
        hasPersonalCenterPage: document.querySelector('.personal-center-page') !== null
      }
    })()`, '主窗体收起内嵌个人中心')
    assert(!afterDetach.hasPersonalCenterPage, '分离后主窗体里的个人中心没有关掉：' + JSON.stringify(afterDetach))
    const detachedState = await evaluate(mainSession, 'window.atoolbox.getAccountWindowState()')
    // 分离后主进程报告的窗口状态。
    assert(detachedState && detachedState.open === true, '分离后主进程没有报告个人中心窗口开着：' + JSON.stringify(detachedState))
    log('分离后主窗体只剩启动器，个人中心只有独立窗口这一份')

    /*
     * 独立窗口不能改主窗体的高度。
     *
     * 渲染层的自适应高度最终调 window:resize-height，而主进程那个通道不看 sender、只改主窗体。
     * 独立窗口里切到「设置」（内嵌态下这一页会把启动器顶到 580px 起）时，主窗体的高度必须一动不动。
     */
    await settle(1200)
    const heightBefore = (await readMainState(mainSession)).innerHeight
    // 切子页之前主窗体的可视高度。
    await clickButton(accountSession, '.settings-sidebar-button', '设置', '独立窗口侧栏的「设置」')
    await waitForPageState(accountSession, `(() => {
      const active = Array.from(document.querySelectorAll('.settings-sidebar-button')).filter((button) => button.classList.contains('active'))
      const labels = active.map((button) => (button.textContent || '').trim())
      return { ok: labels.some((label) => label.includes('设置')), labels }
    })()`, '独立窗口切到设置页')
    await settle(900)
    const heightAfter = (await readMainState(mainSession)).innerHeight
    // 切子页之后主窗体的可视高度。
    assert(Math.abs(heightAfter - heightBefore) <= 4, '独立窗口切子页把主窗体的高度改了：' + heightBefore + ' → ' + heightAfter)
    log('独立窗口切子页没有动到主窗体的高度')

    // 点头像：不该再开第二份，而是把独立窗口叫到前面并切回「我的账号」。
    await clickButton(mainSession, 'button.avatar-circle-button', '', '主窗体的头像入口')
    await waitForPageState(accountSession, `(() => {
      const active = Array.from(document.querySelectorAll('.settings-sidebar-button')).filter((button) => button.classList.contains('active'))
      const labels = active.map((button) => (button.textContent || '').trim())
      return { ok: labels.some((label) => label.includes('我的账号')), labels }
    })()`, '独立窗口按头像的请求切回我的账号')
    const openedCount = await countAccountWindows()
    // 点完头像之后开着的个人中心窗口数量。
    assert(openedCount === 1, '点头像又开了一份个人中心：当前有 ' + openedCount + ' 个独立窗口')
    const mainAfterAvatar = await readMainState(mainSession)
    // 点完头像之后主窗体的形态。
    assert(!mainAfterAvatar.hasPersonalCenterPage, '点头像时主窗体又内嵌打开了一份个人中心：' + JSON.stringify(mainAfterAvatar))
    log('独立窗口开着时点头像只是把它叫到前面')

    /*
     * 实时同步（独立窗口 → 主窗体）。
     *
     * 直接调 IPC 存设置，绕开表单，这样发起方自己的界面不会变——主窗体那边跟着换主题，
     * 就只能是主进程广播 app:data-changed、主窗体重读数据的结果。
     */
    // 先确认主窗体现在是浅色，否则「跟着变深色」这条断言可能本来就成立，测不出同步坏掉。
    const themeBefore = await readMainState(mainSession)
    // 存设置之前主窗体的外壳类名。
    assert(!themeBefore.classes.includes('dark'), '主窗体一开始就是深色，主题这条同步断言测不出东西：' + JSON.stringify(themeBefore.classes))
    const savedTheme = await evaluate(accountSession, `(async () => {
      const data = await window.atoolbox.getData()
      // 当前应用数据：其余设置项照原样回写，只动主题这一项。
      const settings = await window.atoolbox.saveSettings({ ...data.settings, theme: 'dark' })
      return settings.theme
    })()`)
    assert(savedTheme === 'dark', '独立窗口保存主题失败：' + JSON.stringify(savedTheme))
    await waitForPageState(mainSession, `(() => {
      const shell = document.querySelector('.app-shell')
      return { ok: Boolean(shell && shell.classList.contains('dark')), classes: shell ? Array.from(shell.classList) : [] }
    })()`, '主窗体跟着独立窗口换成深色')
    log('实时同步：独立窗口存的设置立刻落到主窗体')

    /*
     * 实时同步（主窗体 → 独立窗口）。
     *
     * 同样绕开界面：主窗体直接调退出登录，独立窗口必须自己重读数据、换成登录面板，
     * 顺带证明上一步存的深色主题在它重读时也一起生效了。
     */
    const loggedOut = await evaluate(mainSession, 'window.atoolbox.logoutUser()')
    assert(loggedOut === true, '主窗体退出登录失败：' + JSON.stringify(loggedOut))
    await waitForPageState(accountSession, `(() => {
      const shell = document.querySelector('.app-shell')
      return {
        ok: document.querySelector('.settings-auth') !== null && document.querySelector('.account-panel') === null && Boolean(shell && shell.classList.contains('dark')),
        loginPanel: document.querySelector('.settings-auth') !== null,
        profilePanel: document.querySelector('.account-panel') !== null,
        classes: shell ? Array.from(shell.classList) : []
      }
    })()`, '独立窗口跟着主窗体退出登录')
    log('实时同步：主窗体的登录态变化立刻落到独立窗口')

    // 窗口控制：最大化时圆角要归零，还原后要回来。
    const beforeMaximize = await evaluate(accountSession, 'window.atoolbox.getAccountWindowState()')
    assert(beforeMaximize && beforeMaximize.maximized === false, '个人中心窗口初始就报告最大化：' + JSON.stringify(beforeMaximize))
    const maximized = await evaluate(accountSession, 'window.atoolbox.toggleAccountWindowMaximize()')
    assert(maximized && maximized.maximized === true, '个人中心窗口没有最大化：' + JSON.stringify(maximized))
    const maximizedShell = await waitForPageState(accountSession, `(() => {
      const shell = document.querySelector('.app-shell')
      if (!shell) return { ok: false }
      const radius = getComputedStyle(shell).borderTopLeftRadius
      return { ok: shell.classList.contains('is-maximized') && radius === '0px', radius, classes: Array.from(shell.classList) }
    })()`, '个人中心窗口最大化后圆角归零')
    assert(maximizedShell.radius === '0px', '个人中心窗口最大化后还留着圆角：' + JSON.stringify(maximizedShell))
    const restored = await evaluate(accountSession, 'window.atoolbox.toggleAccountWindowMaximize()')
    assert(restored && restored.maximized === false, '个人中心窗口没有还原：' + JSON.stringify(restored))
    const restoredShell = await waitForPageState(accountSession, `(() => {
      const shell = document.querySelector('.app-shell')
      if (!shell) return { ok: false }
      const radius = getComputedStyle(shell).borderTopLeftRadius
      return { ok: !shell.classList.contains('is-maximized') && radius !== '0px', radius, classes: Array.from(shell.classList) }
    })()`, '个人中心窗口还原后圆角回来')
    log('个人中心窗口最大化 / 还原正常，圆角随之收放（还原后 ' + restoredShell.radius + '）')

    // 收回启动器：先切到「设置」，收回来之后主窗体要停在同一子页。
    await clickButton(accountSession, '.settings-sidebar-button', '设置', '独立窗口侧栏的「设置」')
    await waitForPageState(accountSession, `(() => {
      const active = Array.from(document.querySelectorAll('.settings-sidebar-button')).filter((button) => button.classList.contains('active'))
      const labels = active.map((button) => (button.textContent || '').trim())
      return { ok: labels.some((label) => label.includes('设置')), labels }
    })()`, '独立窗口切到设置页')
    /*
     * 收回改成直接调那条 preload API，不再点按钮——独立窗口里那颗返回键已经撤了（上面单独断过）。
     * 覆盖的仍是原来那件事：主进程收到 account-window:reattach 之后要关掉独立窗口、并让启动器
     * 按同一子页把内嵌那份打开。渲染层的按钮撤了不代表这条链路可以坏掉：它还整条接着，
     * 将来把「收回」摆回界面上（换个位置、进右键菜单）时这一段就是它的现成回归。
     * 一调窗口就没了，等这次求值的返回值会等到超时，所以让它下一拍再走。
     */
    await evaluate(accountSession, `(() => {
      if (typeof window.atoolbox.reattachAccountWindow !== 'function') throw new Error('preload 没有暴露 reattachAccountWindow')
      setTimeout(() => window.atoolbox.reattachAccountWindow('settings'), 0)
      return true
    })()`)
    await waitForTargetGone((item) => item.url.includes('window=account'), '收回启动器后的个人中心独立窗口')
    accountSession.close()
    accountSession = null
    const reattached = await waitForPageState(mainSession, `(() => {
      const workspace = document.querySelector('.workspace')
      const active = Array.from(document.querySelectorAll('.settings-sidebar-button')).filter((button) => button.classList.contains('active'))
      const labels = active.map((button) => (button.textContent || '').trim())
      return {
        ok: Boolean(workspace && workspace.classList.contains('personal-center-active')) && labels.some((label) => label.includes('设置')),
        personalCenterActive: Boolean(workspace && workspace.classList.contains('personal-center-active')),
        labels
      }
    })()`, '主窗体按同一子页收回个人中心')
    assert(reattached.labels.some((label) => label.includes('设置')), '收回启动器后主窗体没有停在同一子页：' + JSON.stringify(reattached))
    const afterReattach = await evaluate(mainSession, 'window.atoolbox.getAccountWindowState()')
    // 收回之后主进程报告的窗口状态。
    assert(afterReattach && afterReattach.open === false, '收回启动器后主进程还报告个人中心窗口开着：' + JSON.stringify(afterReattach))
    log('收回启动器：独立窗口关掉，主窗体回到同一子页')

    // 关掉之后还得能再分离：单例引用要在 closed 里归零，否则第二次双击就没反应了。
    await doubleClickElement(mainSession, '.personal-center-header', '主窗体的个人中心顶栏')
    const reopenedTarget = await waitForTarget((item) => item.url.includes('window=account'), '再次分离出的个人中心独立窗口')
    assert(reopenedTarget.url.includes('view=settings'), '再次分离时没有把当前子页带过去：' + reopenedTarget.url)
    accountSession = await openSession(reopenedTarget.webSocketDebuggerUrl)
    await settle(1200)
    const reopenedShell = await readAccountShell(accountSession)
    assert(reopenedShell.ok, '再次分离出的窗口没有渲染出外壳：' + JSON.stringify(reopenedShell))
    assert(reopenedShell.activeNav.join(' / ').includes('设置'), '再次分离出的窗口没有停在分离时的子页：' + JSON.stringify(reopenedShell.activeNav))
    log('收回之后可以再次双击分离，子页照旧带过去')

    // 独立窗口里的 ✕ 等于关窗，不是收回：关掉之后主窗体不该冒出一份内嵌的个人中心。
    // 点的是标题栏那颗——顶栏里那颗已经撤了，独立窗口只留这一个关闭入口。
    await evaluate(accountSession, `(() => {
      const close = document.querySelector('.plugin-window-titlebar .plugin-window-control-close')
      if (!close) throw new Error('独立窗口的标题栏里没有那颗关闭按钮')
      setTimeout(() => close.click(), 0)
      return true
    })()`)
    await waitForTargetGone((item) => item.url.includes('window=account'), '被 ✕ 关掉的个人中心独立窗口')
    accountSession.close()
    accountSession = null
    await settle(900)
    const afterClose = await readMainState(mainSession)
    // ✕ 关窗之后主窗体的形态。
    assert(!afterClose.hasPersonalCenterPage, '独立窗口的 ✕ 把个人中心退回了主窗体：' + JSON.stringify(afterClose))
    const closedState = await evaluate(mainSession, 'window.atoolbox.getAccountWindowState()')
    // ✕ 关窗之后主进程报告的窗口状态。
    assert(closedState && closedState.open === false, '独立窗口关掉后主进程还报告它开着：' + JSON.stringify(closedState))
    log('独立窗口的 ✕ 就是关窗，主窗体保持在启动器')

    console.log('smoke-account-window: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    mainSession?.close()
    accountSession?.close()
    cleanup(child)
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
