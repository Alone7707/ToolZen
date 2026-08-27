import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 开发者专区独立窗口的端到端烟测。
 *
 * 用 --remote-debugging-port 起构建产物，再通过 CDP 在真实的渲染进程里跑断言：
 * 拖拽登记走的是「渲染层读到本地路径 → 主进程按发送者放行」这条链，它只在真窗口里成立，
 * 挂 browserMock 的取证窗口和纯类型检查都覆盖不到。
 *
 * 覆盖：个人中心点开独立窗口、窗口里的面板落地、拖入目录登记为调试插件、
 * 不存在的路径给出可读原因、非开发者窗口调不动这个通道、「打开调试」把插件交给主窗体、
 * 第三方插件在主窗体里拿到宿主那条标题栏（名字 + setSubtitle 写的副标题，且自己没再声明拖动区）、
 * 两种窗口的标题栏都能拖动、标题栏风格（mac / win）按平台给初值并能实时切换、最大化与关闭。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = join(desktopDir, 'out', 'main', 'index.js')
// 构建产物入口。
const pluginDir = resolve(process.cwd(), 'plugin-api-example', 'dist')
// 用来拖入的插件 API 示例构建产物目录。
const debugPort = Number(process.env.SMOKE_DEVELOPER_PORT || 9333)
// CDP 调试端口。
const timeoutMs = Number(process.env.SMOKE_DEVELOPER_TIMEOUT || 180000)
// 整体超时。
const startedAt = Date.now()
// 起始时刻，日志里带上耗时，卡在哪一步能一眼看出来。
const smokeDataDir = mkdtempSync(join(tmpdir(), 'atoolbox-devwin-'))
// 临时数据目录。
const smokeDataPath = join(smokeDataDir, 'atoolbox-data.json')
// 临时数据文件：账号必须带开发者角色，否则主进程会直接拒绝开窗。
const smokeUser = { id: 1, username: 'dev_smoke', nickname: '开发者烟测', email: 'dev@smoke.test', role: 'developer', createdAt: new Date().toISOString() }
// 当前登录账号缓存。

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

/** 确认某个调试目标已经消失。 */
async function waitForTargetGone(match, description, waitMs = 10000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      // 调试目标列表响应。
      const targets = await response.json()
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

/** 在目标页面里求值，但把异常收成 { ok, message }，用于验证「应该被拒」的调用。 */
function evaluateExpectingRejection(session, expression) {
  return evaluate(session, `(async () => {
    try {
      await ${expression}
      return { ok: true, message: '' }
    } catch (error) {
      return { ok: false, message: String(error && error.message || error) }
    }
  })()`)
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
 * 标题栏得真能拖动窗口，窗口控制按钮得真能点。
 *
 * 拖动区完全由 CSS 声明：-webkit-app-region 不继承，只有显式的 no-drag 会在拖动区上挖洞。
 * 于是「标题撑满中间一整列 + 写了 no-drag」这种回归在界面上一点看不出来——标题栏长得毫无异样，
 * 但最顺手的那一大片已经拖不动了。只能取点判定：拿 elementFromPoint 命中的元素往上找，
 * 看最近一个显式声明是 drag 还是 no-drag，这跟 Chromium 自己算拖动区的口径一致。
 *
 * 不写死「哪个比例必须能拖」：按钮是 mac 风格的左上角圆点，还是 win 风格通高贴在右上角的方块，
 * 会让固定比例误判（win 风格下右端那一段本来就该是按钮）。改成沿中线等距扫一遍，按落点上有什么
 * 分开判——落在按钮上必须是 no-drag（否则鼠标事件被交给系统拖窗口，按钮就点不动了），
 * 落在既没声明也没人接事件的地方（region 为 none）就是死区，
 * 其余空白里可下手拖动的处数得够多，免得整条标题栏被挖空还判成通过。
 */
async function assertTitlebarDraggable(session, label) {
  const probe = await evaluate(session, `(() => {
    const bar = document.querySelector('.plugin-window-titlebar')
    if (!bar) return { bar: false, points: [], controls: [] }
    // 沿祖先链找最近一个显式声明，未声明的元素不挖洞，所以要继续往上找。
    const resolve = (node) => {
      for (let current = node; current; current = current.parentElement) {
        const region = getComputedStyle(current).getPropertyValue('-webkit-app-region').trim()
        if (region === 'drag' || region === 'no-drag') return region
        if (current === bar) break
      }
      return 'none'
    }
    // 落点上有没有用户能点的东西；有就该让位给它，没有就该能拖窗口。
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
    // 窗口控制按钮反过来必须是 no-drag，否则按钮点不动。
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
  /*
   * 标题得真的量在标题栏那一行里。
   *
   * 光看 text-align 会漏掉整类问题：win 风格里交通灯指到第 2 列之后，只给标题指第 1 列，
   * grid 会把它挤到自动生成的第二行、高度归零，再被标题栏的 overflow: hidden 裁掉——
   * text-align 照样是 left，人眼看到的却是标题不见了。
   */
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
    assert(
      layout.titleBox.left < layout.barCenterX,
      label + '的 win 风格标题没有起在标题栏左半边：' + JSON.stringify(layout)
    )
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

/** 等到某个独立窗口换装成指定风格，再把几何断言做掉。 */
async function waitForTitleBarStyle(session, label, expected, waitMs = 10000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let layout = null
  // 最后一次看到的标题栏形态，仅用于失败时的诊断。
  while (Date.now() < deadline) {
    layout = await readTitleBarLayout(session)
    if (layout.ok && layout.style === expected) {
      assertTitleBarLayout(layout, label, expected)
      return layout
    }
    await settle(200)
  }
  throw new Error(`等不到${label}换成 ${expected} 风格的标题栏，最后一次看到：${JSON.stringify(layout)}`)
}

/** 从主窗体走「设置 - 保存」那条 IPC 切换标题栏风格，返回主进程规范化后的值。 */
async function saveTitleBarStyle(mainSession, titleBarStyle) {
  const saved = await evaluate(mainSession, `(async () => {
    const data = await window.atoolbox.getData()
    // 当前应用数据：其余设置项照原样回写，只动标题栏风格这一项。
    const settings = await window.atoolbox.saveSettings({ ...data.settings, titleBarStyle: ${JSON.stringify(titleBarStyle)} })
    return settings.titleBarStyle
  })()`)
  assert(saved === titleBarStyle, '保存标题栏风格 ' + titleBarStyle + ' 后主进程回给的值是：' + saved)
  return saved
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)
  assert(existsSync(join(pluginDir, 'manifest.json')), '缺少示例插件目录：' + pluginDir)
  writeFileSync(smokeDataPath, JSON.stringify({ users: [smokeUser], currentUserId: smokeUser.id, settings: { theme: 'light' } }, null, 2), 'utf8')

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    env: { ...process.env, ATOOLBOX_DATA_PATH: smokeDataPath, ATOOLBOX_SMOKE_SHORTCUT: process.env.SMOKE_DEVELOPER_SHORTCUT || 'CommandOrControl+Alt+Shift+F11' },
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
    throw new Error('开发者专区烟测超时')
  }, timeoutMs)
  // 整体超时句柄。

  let mainSession = null
  // 主窗体调试会话。
  let developerSession = null
  // 开发者专区窗口调试会话。
  let pluginSession = null
  // 插件独立窗口调试会话。
  try {
    const mainTarget = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程', 40000)
    mainSession = await openSession(mainTarget.webSocketDebuggerUrl)
    await settle(1500)
    log('主窗体已就绪')

    // 标题栏风格没写进烟测数据文件，主进程会按本机平台补默认值——两个独立窗口开出来就该是这个风格。
    const platformTitleBarStyle = await evaluate(mainSession, 'window.atoolbox.getDefaultTitleBarStyle()')
    // 本机平台默认的标题栏风格。
    assert(platformTitleBarStyle === 'mac' || platformTitleBarStyle === 'win', '本机默认的标题栏风格不是 mac / win：' + JSON.stringify(platformTitleBarStyle))
    const settingsStyle = await evaluate(mainSession, '(async () => (await window.atoolbox.getData()).settings.titleBarStyle)()')
    // 规范化之后落到设置里的标题栏风格。
    assert(settingsStyle === platformTitleBarStyle, '老配置里没有标题栏风格时没有补成平台默认值：' + JSON.stringify(settingsStyle))
    log('标题栏风格按平台补到了默认值：' + platformTitleBarStyle)

    // 走真实入口：点头像进个人中心，再点侧栏的「开发者专区」。
    const opened = await evaluate(mainSession, `(async () => {
      const buttons = Array.from(document.querySelectorAll('button'))
      const avatar = buttons.find((button) => button.classList.contains('avatar-circle-button'))
      if (!avatar) return { avatar: false }
      avatar.click()
      await new Promise((done) => setTimeout(done, 900))
      const entry = Array.from(document.querySelectorAll('.settings-sidebar-button'))
        .find((button) => (button.textContent || '').includes('开发者专区'))
      if (!entry) return { avatar: true, entry: false }
      const marked = entry.querySelector('.settings-sidebar-external') !== null
      entry.click()
      return { avatar: true, entry: true, marked }
    })()`)
    assert(opened.avatar, '主窗体里找不到头像入口')
    assert(opened.entry, '个人中心侧栏里没有「开发者专区」，账号角色可能没被识别为开发者')
    assert(opened.marked, '侧栏的「开发者专区」没有标出「另开窗口」的图标')

    const developerTarget = await waitForTarget((item) => item.url.includes('window=developer'), '开发者专区窗口')
    developerSession = await openSession(developerTarget.webSocketDebuggerUrl)
    await settle(1500)

    const layout = await evaluate(developerSession, `({
      title: ((document.querySelector('.plugin-window-title') || {}).textContent || '').trim(),
      cards: document.querySelectorAll('.developer-panel .settings-card').length,
      hasDropRow: document.querySelector('.developer-drop-row') !== null,
      rows: document.querySelectorAll('.developer-plugin-item').length
    })`)
    assert(layout.title === '开发者专区', '开发者专区窗口标题不对：' + JSON.stringify(layout))
    assert(layout.cards === 2, '开发者专区窗口没有渲染出后台与调试两张卡：' + JSON.stringify(layout))
    assert(layout.hasDropRow, '开发者专区窗口没有渲染拖拽落点')
    log('开发者专区窗口已落地')

    await assertTitlebarDraggable(developerSession, '开发者专区窗口')
    // 初值走的是加载 URL 上的 titlebar 参数，所以开窗第一帧就该是平台风格，不该先画一帧 mac 再跳。
    assertTitleBarLayout(await readTitleBarLayout(developerSession), '开发者专区窗口', platformTitleBarStyle)

    // 拖拽登记：真实的拖放拿不到，但拖放之后走的就是这一个通道。
    const added = await evaluate(developerSession, `window.atoolbox.addDevPluginPaths([${JSON.stringify(pluginDir)}])`)
    assert(added.records.length === 1, '拖入示例插件目录没有登记成功：' + JSON.stringify(added))
    assert(added.failures.length === 0, '登记示例插件目录时报了错：' + JSON.stringify(added.failures))
    assert(added.devPlugins.some((item) => item.code === added.records[0].code && item.available), '登记后的调试插件不可用：' + JSON.stringify(added.devPlugins))
    assert(added.plugins.some((item) => item.code === added.records[0].code), '登记后的调试插件没有进插件表')
    const devPluginCode = added.records[0].code
    // 本次登记的调试插件编码。

    await settle(600)
    // 面板自己那份列表是拿调用返回值刷的，这里绕开组件直接调 IPC，所以点一次「刷新」把它拉回来。
    const listed = await evaluate(developerSession, `(async () => {
      const refresh = Array.from(document.querySelectorAll('.developer-panel button'))
        .find((button) => (button.textContent || '').includes('刷新'))
      if (!refresh) return -1
      refresh.click()
      await new Promise((done) => setTimeout(done, 900))
      return document.querySelectorAll('.developer-plugin-item').length
    })()`)
    assert(listed === 1, '登记成功但列表没有出现这一行：' + listed)

    // manifest.json 也应当被认成插件根目录。
    const viaManifest = await evaluate(developerSession, `window.atoolbox.addDevPluginPaths([${JSON.stringify(join(pluginDir, 'manifest.json'))}])`)
    assert(viaManifest.records.length === 1, '拖入 manifest.json 没有被归一成插件根目录：' + JSON.stringify(viaManifest))

    // 不存在的路径要给出可读原因，而不是把 ENOENT 原文摆到面板上。
    const missing = await evaluate(developerSession, `window.atoolbox.addDevPluginPaths([${JSON.stringify(join(smokeDataDir, 'not-exist'))}])`)
    assert(missing.records.length === 0, '不存在的路径竟然登记成功了')
    assert(missing.failures[0]?.message === '这个路径已经不存在了', '不存在的路径没有给出可读原因：' + JSON.stringify(missing.failures))

    // 通道只对开发者专区窗口开放。
    const fromMain = await evaluateExpectingRejection(mainSession, `window.atoolbox.addDevPluginPaths([${JSON.stringify(pluginDir)}])`)
    assert(!fromMain.ok, '主窗体也能调拖拽登记通道')
    assert(fromMain.message.includes('只有开发者专区窗口'), '拒绝主窗体时的原因不对：' + fromMain.message)
    log('拖拽登记链路通过')

    // 打开调试：插件要落到主窗体里（自适应高度、返回搜索、进入动作都长在那条链上），不再另开窗口。
    const debugOpened = await evaluate(developerSession, `(async () => {
      const button = Array.from(document.querySelectorAll('.developer-plugin-item button'))
        .find((item) => (item.textContent || '').includes('打开调试'))
      if (!button) return { clicked: false, error: '', status: '' }
      button.click()
      // 提示 3 秒后自己消失，边等边取，别等成空串。
      const deadline = Date.now() + 2500
      let status = ''
      while (Date.now() < deadline) {
        status = ((document.querySelector('.global-status-toast') || {}).textContent || '').trim()
        if (status) break
        await new Promise((done) => setTimeout(done, 100))
      }
      return { clicked: true, error: ((document.querySelector('.developer-error span') || {}).textContent || '').trim(), status }
    })()`)
    assert(debugOpened.clicked, '列表里没有「打开调试」按钮')
    assert(!debugOpened.error, '点「打开调试」后面板报错：' + debugOpened.error)
    assert(debugOpened.status.includes('已在主窗体打开'), '点「打开调试」后没有提示已交给主窗体：' + JSON.stringify(debugOpened))

    // 主窗体这边：被唤出来、进插件页、盖在工作区上的个人中心浮层收起。
    // 主窗体在开发者专区抢焦点时已经隐藏，唤出时可能先做一次会话重置，所以这里要轮询等它落地。
    const inMain = await waitForPageState(mainSession, `(() => {
      const workspace = document.querySelector('.workspace')
      // 主窗体工作区容器。
      const host = document.querySelector('.remote-plugin-page-host')
      // 选中插件的远程宿主；调试插件的入口是本机 http，走的就是这个宿主。
      return {
        ok: Boolean(workspace && workspace.classList.contains('plugin-active') && host),
        pluginActive: Boolean(workspace && workspace.classList.contains('plugin-active')),
        personalCenterActive: Boolean(workspace && workspace.classList.contains('personal-center-active')),
        host: host !== null,
        fallbackList: document.querySelector('.plugin-page .plugin-list') !== null,
        hostError: ((document.querySelector('.remote-plugin-host-error') || {}).textContent || '').trim()
      }
    })()`, '主窗体进入调试插件页')
    assert(!inMain.personalCenterActive, '主窗体打开插件时个人中心浮层没有收起：' + JSON.stringify(inMain))
    assert(!inMain.fallbackList, '主窗体只是停在插件列表上，没有打开那个调试插件：' + JSON.stringify(inMain))
    // 插件自身能不能加载由 verify-plugin-api-example 负责，这里只把它报出来，不当成本条断言的失败。
    if (inMain.hostError) log('提示：调试插件在主窗体里加载失败：' + inMain.hostError)
    else {
      // 顶栏归宿主：插件不再自绘标题栏、也不再自己声明拖动区（那片区域会被系统当成原生标题栏，
      // 吞掉里面所有鼠标事件）。示例插件往顶栏里塞的副标题是在 onMounted 里调 api.setSubtitle 写的，
      // 远程组件是异步加载的，所以轮询等它落地。
      const frame = await waitForPageState(mainSession, `(() => {
        const read = (selector) => ((document.querySelector(selector) || {}).textContent || '').trim()
        // 顶栏上某个元素的文本。
        const region = (selector) => {
          const node = document.querySelector(selector)
          // 待读取的元素。
          return node ? getComputedStyle(node).getPropertyValue('-webkit-app-region').trim() : '(无元素)'
        }
        const subtitle = read('.plugin-frame-subtitle')
        // 宿主顶栏上的副标题。
        return {
          ok: Boolean(document.querySelector('.plugin-frame-bar') && subtitle),
          bar: document.querySelector('.plugin-frame-bar') !== null,
          title: read('.plugin-frame-title'),
          subtitle,
          selfDrawnHeader: region('.plugin-api-example__header')
        }
      })()`, '调试插件的宿主顶栏与副标题')
      assert(frame.title === '插件 API 示例', '宿主顶栏上的插件名不对：' + JSON.stringify(frame))
      assert(frame.subtitle === 'API 示例', '示例插件用 api.setSubtitle 写的副标题没有落到宿主顶栏上：' + JSON.stringify(frame))
      assert(frame.selfDrawnHeader !== 'drag', '示例插件又自己声明了系统拖动区，会吞掉那片区域的鼠标事件：' + JSON.stringify(frame))
      log('调试插件拿到了宿主顶栏：' + frame.title + ' · ' + frame.subtitle)
    }

    // 反过来也要成立：这个按钮不该再开插件独立窗口。
    const targetsAfterDebug = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json())
    // 点完「打开调试」之后的全部调试目标。
    assert(
      !targetsAfterDebug.some((item) => item.type === 'page' && item.url.includes('window=plugin')),
      '点「打开调试」还是另开了插件独立窗口：' + JSON.stringify(targetsAfterDebug.map((item) => item.url))
    )
    log('主窗体已打开调试插件，没有另开窗口')

    // 插件独立窗口（官方插件的分离窗口走的是同一套外壳）仍然得能拖动顶部移动窗口。
    // 「打开调试」不再开它了，就按正常路径从主窗体分离一个出来测。
    const detached = await evaluate(mainSession, `window.atoolbox.openPluginWindow({ pluginCode: ${JSON.stringify(devPluginCode)} })`)
    assert(detached === true, '主窗体分离插件独立窗口失败：' + JSON.stringify(detached))
    const pluginTarget = await waitForTarget((item) => item.url.includes('window=plugin'), '插件独立窗口')
    pluginSession = await openSession(pluginTarget.webSocketDebuggerUrl)
    await settle(1200)
    await assertTitlebarDraggable(pluginSession, '插件独立窗口')
    assertTitleBarLayout(await readTitleBarLayout(pluginSession), '插件独立窗口', platformTitleBarStyle)

    // 标题栏风格实时切换：走的是设置面板同一条 IPC，覆盖 保存 → 规范化 → 广播 → 已开窗口换装 全链路。
    const otherTitleBarStyle = platformTitleBarStyle === 'win' ? 'mac' : 'win'
    // 另一种风格，用来验两个方向都能切。
    await saveTitleBarStyle(mainSession, otherTitleBarStyle)
    await waitForTitleBarStyle(developerSession, '切换后的开发者专区窗口', otherTitleBarStyle)
    await waitForTitleBarStyle(pluginSession, '切换后的插件独立窗口', otherTitleBarStyle)
    // 换了装还得能拖：两种风格的按钮位置不同，拖动区被挖的洞也不同。
    await assertTitlebarDraggable(developerSession, '切换成 ' + otherTitleBarStyle + ' 风格的开发者专区窗口')
    await assertTitlebarDraggable(pluginSession, '切换成 ' + otherTitleBarStyle + ' 风格的插件独立窗口')
    await saveTitleBarStyle(mainSession, platformTitleBarStyle)
    await waitForTitleBarStyle(developerSession, '切回来的开发者专区窗口', platformTitleBarStyle)
    await waitForTitleBarStyle(pluginSession, '切回来的插件独立窗口', platformTitleBarStyle)
    log('标题栏风格可以在两个方向上实时切换')

    // 窗口控制。
    const state = await evaluate(developerSession, 'window.atoolbox.getDeveloperWindowState()')
    assert(state && state.maximized === false, '开发者专区窗口初始状态不对：' + JSON.stringify(state))
    const maximized = await evaluate(developerSession, 'window.atoolbox.toggleDeveloperWindowMaximize()')
    assert(maximized && maximized.maximized === true, '开发者专区窗口没有最大化：' + JSON.stringify(maximized))
    const restored = await evaluate(developerSession, 'window.atoolbox.toggleDeveloperWindowMaximize()')
    assert(restored && restored.maximized === false, '开发者专区窗口没有还原：' + JSON.stringify(restored))

    // 不能等这次调用的返回值：窗口一关，渲染进程就没了，那个 Promise 永远不会有结果。
    await evaluate(developerSession, 'void window.atoolbox.closeDeveloperWindow()')
    await waitForTargetGone((item) => item.url.includes('window=developer'), '开发者专区窗口')
    log('窗口控制与关闭通过')

    // 关掉之后还得能再开：单例引用要在 closed 里归零，否则第二次点入口就没反应了。
    const reopened = await evaluate(mainSession, 'window.atoolbox.openDeveloperWindow()')
    assert(reopened === true, '关闭后再打开开发者专区窗口失败：' + JSON.stringify(reopened))
    await waitForTarget((item) => item.url.includes('window=developer'), '重新打开的开发者专区窗口')
    log('关闭后可以再次打开')

    // 角色校验：入口在界面上已按角色分流，但 IPC 是公开面，主进程这一道才是真正管用的。
    writeFileSync(smokeDataPath, JSON.stringify({ users: [{ ...smokeUser, role: 'user' }], currentUserId: smokeUser.id, settings: { theme: 'light' } }, null, 2), 'utf8')
    const refused = await evaluateExpectingRejection(mainSession, 'window.atoolbox.openDeveloperWindow()')
    assert(!refused.ok, '普通账号也能打开开发者专区窗口')
    assert(refused.message.includes('插件开发者权限'), '拒绝普通账号时的原因不对：' + refused.message)
    log('非开发者账号被拒绝')

    console.log('smoke-developer-window: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    mainSession?.close()
    developerSession?.close()
    pluginSession?.close()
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
