import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 插件在主窗体里那条宿主标题栏能不能拖动窗口、能不能双击分离的端到端烟测。
 *
 * 主窗体进插件页时会把搜索页那条 .titlebar 整个撤掉（v-if），改由宿主给插件套一层带标题栏的框架
 * （components/plugins/PluginFrameBar.vue）：图标 / 插件名 · 功能副标题 / 返回启动器 / 拖动 / 双击分离
 * 全归宿主，插件只管画自己那块内容。所以窗口拖不拖得动、双击分不分得出去，全看这一条
 * .plugin-frame-bar——它是插件页上唯一的拖动区，四个官方插件与所有三方插件共用同一份实现。
 *
 * 这条带子要同时干两件事：按住拖动窗口、双击分离独立窗口。所以它**不能**声明
 * -webkit-app-region: drag——拖动区会被系统当成原生标题栏，鼠标消息全进系统非客户区处理，
 * DOM 侧连 dblclick 都收不到。它改成渲染层自己接 pointer 事件驱动拖动
 * （composables/useWindowDragSurface.ts），独立窗口里的外壳标题栏没有双击需求，仍旧交给系统拖。
 *
 * 两套形态两套判据：
 * - 主窗体：先验顶栏的静态形态（插件名、功能副标题、右侧只有「返回启动器」、声明的是 no-drag，
 *   否则真实鼠标会被系统截走），再用 CDP 注入真实鼠标输入，看按下后拖动态起没起、抬手后收没收、
 *   按在按钮上是不是让位、真实双击能不能把插件搬走。
 * - 独立窗口：那边已经有一条外壳标题栏，宿主顶栏不该再出现（不能有两条标题栏）；外壳那条还是
 *   取点判定 app-region，拿 elementFromPoint 命中的元素沿祖先链找最近一个显式声明，这跟 Chromium
 *   自己算拖动区的口径一致（app-region 不继承，未声明的子元素不挖洞）。
 *
 * 覆盖范围：三个官方内置插件走搜索页的真实入口；三方插件拿 plugin-example 走开发者专区那条本地
 * 调试链路——顶栏是宿主的，三方插件一行代码不写也该有，副标题由它自己 api.setSubtitle 写进来，
 * 双击分离带走的内容由 api.setDetachPayload 交出。调试插件那一轮还顺手验一条与顶栏无关的规矩：
 * 它在主窗体里真打开过之后，启动器的「最近使用」——页面上那份与落盘那份——都不该多出它来。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = join(desktopDir, 'out', 'main', 'index.js')
// 构建产物入口。
const debugPort = Number(process.env.SMOKE_PLUGIN_DRAG_PORT || 9335)
// CDP 调试端口。
const timeoutMs = Number(process.env.SMOKE_PLUGIN_DRAG_TIMEOUT || 180000)
// 整体超时。
const startedAt = Date.now()
// 起始时刻，日志里带上耗时，卡在哪一步能一眼看出来。
const smokeDataDir = mkdtempSync(join(tmpdir(), 'atoolbox-plugindrag-'))
// 临时数据目录。
const smokeDataPath = join(smokeDataDir, 'atoolbox-data.json')
// 临时数据文件。
const smokeUser = { id: 1, username: 'drag_smoke', nickname: '拖动烟测', email: 'drag@smoke.test', role: 'developer', createdAt: new Date().toISOString() }
// 当前登录账号缓存。写成开发者角色，个人中心侧栏里才会有「开发者专区」入口——三方插件那条用例
// 要从那个窗口登记本地调试插件（登记与「在主窗体打开」两个通道都只对开发者专区窗口开放）。
const pluginDir = resolve(process.cwd(), 'plugin-example')
// 三方插件用例的素材：仓库自带的示例插件，也是文档里教人照抄的那份模板。
const pluginSessions = []
// 已经连上的附加窗口会话（插件独立窗口 / 开发者专区窗口），收尾时统一关掉。
const knownPluginWindowIds = new Set()
// 已经见过的插件独立窗口调试目标编号，用来把新开出来的那个认出来。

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
 * 读窗口尺寸用的表达式：一律取 innerWidth / innerHeight，不取 outer。
 *
 * 两者在非整数缩放下不是一回事。Chromium 把物理像素换回 DIP 有两套算法：
 * - **尺寸**（innerWidth/innerHeight 走这条）：只除以缩放倍率再向上取整，与窗口在屏幕上的位置无关；
 * - **矩形**（outerWidth/outerHeight 走这条）：取「包住」整个矩形的 DIP 矩形——原点向下取整、
 *   右下角向上取整，所以同一个物理高度，窗口 y 落在能被倍率整除的位置上读出 640，
 *   差一个物理像素就读出 641。
 *
 * 而拖动本来就会改 y（位移由主进程按真实光标算，跑测试期间人一动鼠标窗口就跟着挪），
 * 用 outer 判「有没有被撑大」等于掷硬币。真被撑大时物理尺寸真的变了，inner 一样看得见，
 * 而且现场那个 bug 是每帧 +1（往返一次撑 1px），8 次移动会撑出 8px，不会被 inner 的取整吃掉。
 */
const WINDOW_SIZE_EXPRESSION = `[window.innerWidth, window.innerHeight].join('x')`

/** 窗口几何全量，只在断言失败时打出来帮着定位（含与原点相关的 outer 与真实原点）。 */
const WINDOW_GEOMETRY_EXPRESSION = `({
  inner: window.innerWidth + 'x' + window.innerHeight,
  outer: window.outerWidth + 'x' + window.outerHeight,
  origin: window.screenX + ',' + window.screenY,
  dpr: window.devicePixelRatio
})`

/**
 * 等窗口尺寸稳定下来，返回稳定后的 "宽x高"。
 *
 * 插件页刚打开时主窗体正从启动器高度展开到插件页高度（主进程逐帧改高），这期间读到的尺寸每帧都在变。
 * 要断言「拖动没把窗口撑大」，得先等这段合法的动画跑完，否则会把动画中途当成被拖大。
 */
async function waitForStableWindowSize(session, description, waitMs = 5000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let last = null
  // 上一次读到的尺寸。
  while (Date.now() < deadline) {
    const size = await evaluate(session, WINDOW_SIZE_EXPRESSION)
    // 当前窗口尺寸。
    if (size === last) return size
    last = size
    await settle(150)
  }
  throw new Error(`${description}的窗口尺寸一直在变，等不到它稳定下来，最后看到：${last}`)
}

/**
 * 独立窗口里的一条横带得真能拖动窗口，带子里该点的能点。
 *
 * 不写死取点比例：按钮在左（外壳标题栏的交通灯）还是在右（插件工具栏）会让固定比例误判，
 * 改成沿中线等距扫一遍，每个点按落点上有什么分开判——
 * 落在控件上必须是 no-drag（否则鼠标事件被交给系统拖窗口，按钮点不动），
 * 落在既没声明也没人接事件的地方（region 为 none）就是死区，
 * 其余空白必须是 drag，且可拖的空白得够多，免得整条带子被挖空、实际没地方下手还判成通过。
 */
async function assertDraggableStrip(session, options) {
  const probe = await evaluate(session, `(() => {
    const strip = document.querySelector(${JSON.stringify(options.selector)})
    if (!strip) return { strip: false, points: [], buttons: 0 }
    // 沿祖先链找最近一个显式声明，未声明的元素不挖洞，所以要继续往上找。
    const resolveRegion = (node) => {
      for (let current = node; current; current = current.parentElement) {
        const region = getComputedStyle(current).getPropertyValue('-webkit-app-region').trim()
        if (region === 'drag' || region === 'no-drag') return region
        if (current === strip) break
      }
      return 'none'
    }
    // 落点上有没有用户能点的东西；有就该让位给它，没有就该能拖窗口。
    const isInteractive = (node) => {
      for (let current = node; current; current = current.parentElement) {
        const tag = current.tagName
        if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
        if (current.getAttribute && current.getAttribute('role') === 'button') return true
        if (current === strip) break
      }
      return false
    }
    // SVG 元素的 className 是个对象，取 class 属性才有可读的名字。
    const describe = (node) => (node ? (node.getAttribute && node.getAttribute('class')) || node.tagName : '(无元素)')
    const box = strip.getBoundingClientRect()
    const y = box.top + box.height / 2
    const points = []
    for (let ratio = 0.05; ratio <= 0.951; ratio += 0.05) {
      const node = document.elementFromPoint(box.left + box.width * ratio, y)
      points.push({
        ratio: Number(ratio.toFixed(2)),
        interactive: isInteractive(node),
        region: resolveRegion(node),
        target: describe(node)
      })
    }
    return { strip: true, width: box.width, height: box.height, points, buttons: strip.querySelectorAll('button').length }
  })()`)
  assert(probe.strip, options.label + '没有渲染出来（选择器：' + options.selector + '）')
  assert(probe.height >= 24, options.label + '高度不足，拖不到：' + JSON.stringify(probe))
  const swallowed = probe.points.filter((point) => point.interactive && point.region !== 'no-drag')
  assert(swallowed.length === 0, options.label + '上的按钮被拖动区吞掉了：' + JSON.stringify(swallowed))
  const dead = probe.points.filter((point) => !point.interactive && point.region === 'none')
  assert(dead.length === 0, options.label + '上有既拖不动窗口、也没人接鼠标事件的位置：' + JSON.stringify(dead))
  const draggable = probe.points.filter((point) => !point.interactive && point.region === 'drag')
  assert(draggable.length >= 6, options.label + '上几乎没有可以下手拖动的空处：' + JSON.stringify(probe.points))
  assert(probe.buttons === options.buttons, options.label + '上的按钮不是 ' + options.buttons + ' 个，而是 ' + probe.buttons + ' 个')
  log(options.label + '可拖动（' + draggable.length + ' 处可下手，' + probe.buttons + ' 个按钮可点击）')
}

/** 往页面里注入一次真实鼠标输入。走 Chromium 的输入管线，pointer / 兼容鼠标事件都是真的。 */
function dispatchMouse(session, params) {
  return session.send('Input.dispatchMouseEvent', { button: 'left', clickCount: 1, ...params })
}

/** 读取拖动面当前的形态：拖动态、声明的 app-region、以及一个可以下手的空点坐标。 */
function probeDragSurface(session, selector) {
  return evaluate(session, `(() => {
    const surface = document.querySelector(${JSON.stringify(selector)})
    if (!surface) return { surface: false }
    const box = surface.getBoundingClientRect()
    const y = box.top + box.height / 2
    // 落点上有没有用户能点的东西；有就该让位给它，没有就该能拖窗口。
    const interactive = (node) => Boolean(node && node.closest && node.closest('button, a, input, textarea, select, [role="button"], [contenteditable="true"]'))
    const describe = (node) => (node ? (node.getAttribute && node.getAttribute('class')) || node.tagName : '(无元素)')
    const points = []
    for (let ratio = 0.05; ratio <= 0.951; ratio += 0.05) {
      const x = box.left + box.width * ratio
      const node = document.elementFromPoint(x, y)
      points.push({
        ratio: Number(ratio.toFixed(2)),
        x: Math.round(x),
        y: Math.round(y),
        // 事件要能冒泡到拖动面才谈得上拖动；被别的东西盖住就哪也去不了。
        inside: Boolean(node && surface.contains(node)),
        interactive: interactive(node),
        target: describe(node)
      })
    }
    const button = surface.querySelector('button')
    // 工具栏上任意一个按钮，用来验按下时拖动面会不会让位。
    const buttonBox = button ? button.getBoundingClientRect() : null
    return {
      surface: true,
      height: box.height,
      region: getComputedStyle(surface).getPropertyValue('-webkit-app-region').trim(),
      manual: surface.classList.contains('plugin-tool-drag-surface'),
      dragging: surface.classList.contains('is-window-dragging'),
      points,
      buttons: surface.querySelectorAll('button').length,
      buttonPoint: buttonBox ? { x: Math.round(buttonBox.left + buttonBox.width / 2), y: Math.round(buttonBox.top + buttonBox.height / 2) } : null
    }
  })()`)
}

/**
 * 主窗体里的工具栏：同一片区域既要能按住拖窗口，又要能收双击。
 *
 * 先把静态形态验一遍（声明的是 no-drag、整条都挂着拖动面、空处够多），再注入真实鼠标输入
 * 验行为：按在空处拖动态要起来、抬手要收掉、按在按钮上必须让位给按钮。
 *
 * 注意：位移由主进程按**真实光标**算，注入的输入不会移动真实光标，所以这里窗口通常原地不动，
 * 验的是拖动会话有没有被正确开合、以及拖动过程不会把窗口尺寸改掉。真实位移那段在 verify:native-drag。
 * 跑测试期间人要是正在动鼠标，主窗体会跟着挪一点，抬手即止。
 */
async function assertManualDragSurface(session, options) {
  const probe = await probeDragSurface(session, options.selector)
  assert(probe.surface, options.label + '没有渲染出来（选择器：' + options.selector + '）')
  assert(probe.height >= 24, options.label + '高度不足，拖不到：' + JSON.stringify(probe))
  assert(probe.manual, options.label + '没有挂上自绘拖动面，整个插件页就一处都拖不动：' + JSON.stringify(probe))
  // 声明成 drag 的话，真实鼠标一按下就被系统当成拖原生标题栏，双击分离会安静地失灵。
  assert(probe.region === 'no-drag', options.label + '把自己声明成了系统拖动区，双击分离收不到事件：' + JSON.stringify(probe.region))
  assert(!probe.dragging, options.label + '还没按下就已经是拖动态：' + JSON.stringify(probe))
  const blocked = probe.points.filter((point) => !point.inside)
  assert(blocked.length === 0, options.label + '上有被别的东西盖住、按下也传不到拖动面的位置：' + JSON.stringify(blocked))
  const spots = probe.points.filter((point) => !point.interactive)
  assert(spots.length >= 6, options.label + '上几乎没有可以下手拖动的空处：' + JSON.stringify(probe.points))
  assert(probe.buttons === options.buttons, options.label + '上的按钮不是 ' + options.buttons + ' 个，而是 ' + probe.buttons + ' 个')

  // 按在空处：拖动会话要开起来，而且一路拖下去不能把窗口撑大。
  // 撑大与光标位移无关：主进程每帧向系统读回尺寸再写回去，非整数缩放（如 150%）下
  // DIP 与物理像素的「包住取整」会让宽高各 +1，往返几次就看得见，所以注入输入照样验得到。
  const spot = spots[Math.floor(spots.length / 2)]
  // 取中间那个空点下手，离两侧的控件都远。
  const sizeBefore = await waitForStableWindowSize(session, options.label)
  // 按下之前的窗口尺寸（等插件页的展开动画跑完再取，不然会把动画当成被拖大）。
  await dispatchMouse(session, { type: 'mousePressed', x: spot.x, y: spot.y, buttons: 1 })
  const pressed = await probeDragSurface(session, options.selector)
  for (let step = 1; step <= 8; step += 1) {
    await dispatchMouse(session, { type: 'mouseMoved', x: spot.x + step, y: spot.y + step, buttons: 1 })
  }
  const moved = await probeDragSurface(session, options.selector)
  await dispatchMouse(session, { type: 'mouseReleased', x: spot.x + 8, y: spot.y + 8, buttons: 0 })
  const released = await probeDragSurface(session, options.selector)
  await settle(200)
  const sizeAfter = await evaluate(session, WINDOW_SIZE_EXPRESSION)
  // 抬手之后的窗口尺寸。
  assert(pressed.dragging, options.label + '按在空处没有开始拖动窗口：' + JSON.stringify({ spot, pressed: pressed.dragging }))
  assert(moved.dragging, options.label + '拖动中途把拖动态丢了（光标移出去就跟不动了）：' + JSON.stringify(spot))
  assert(!released.dragging, options.label + '抬手之后还挂着拖动态，窗口会一直粘着光标：' + JSON.stringify(spot))
  if (sizeAfter !== sizeBefore) {
    const geometry = await evaluate(session, WINDOW_GEOMETRY_EXPRESSION)
    // 失败现场的窗口几何，用来分清是真被撑大还是别的东西改了高度。
    assert(false, options.label + '拖动把窗口尺寸改了（拖多久就长多大）：拖动前 ' + sizeBefore + '，拖动后 ' + sizeAfter + '，现场 ' + JSON.stringify(geometry))
  }

  // 按在按钮上：拖动面必须让位，否则按钮会变成拖窗口的把手。
  // 抬手要挪到空白处：按下与抬起落在不同元素上时，click 只会派发到它们的共同祖先，
  // 按钮自己的处理器不会触发——不然这条断言会顺手把「返回启动器」真按一次，插件当场就退了。
  if (probe.buttonPoint) {
    await dispatchMouse(session, { type: 'mousePressed', x: probe.buttonPoint.x, y: probe.buttonPoint.y, buttons: 1 })
    const onButton = await probeDragSurface(session, options.selector)
    await dispatchMouse(session, { type: 'mouseReleased', x: spot.x, y: spot.y, buttons: 0 })
    assert(!onButton.dragging, options.label + '按在按钮上也开始拖窗口了，按钮会点不动：' + JSON.stringify(probe.buttonPoint))
  }
  log(options.label + '按住可拖动窗口（' + spots.length + ' 处可下手，' + probe.buttons + ' 个按钮不抢手势）')
}

/**
 * 装一个记录器：过场遮罩每次挂上/撤下、窗口每次变高都记一笔，带时刻与当时的窗口高度。
 *
 * 为什么要记录而不是轮询：遮罩只活在「进插件页 → 窗口高度落地」这段（快的时候两百来毫秒），
 * 轮询很可能整段都错过，判不出它到底有没有挂过。把遮罩与 resize 记在同一条时间线上，
 * 之后就能断言这条改动真正要的东西——窗口长高的过程是被遮罩盖住的，不是内容先露脸再长高。
 */
const VEIL_RECORDER_EXPRESSION = `(() => {
  window.__pluginVeil = { log: [] }
  const push = (type) => window.__pluginVeil.log.push({ type, height: window.innerHeight, at: Math.round(performance.now()) })
  // 记一笔当前时刻的窗口高度。
  const visible = () => Boolean(document.querySelector('.plugin-frame-loading'))
  // 当前有没有挂着过场遮罩。
  let lastVisible = visible()
  // 上一次看到的遮罩状态，只在翻转时记一笔。
  new MutationObserver(() => {
    const now = visible()
    if (now === lastVisible) return
    lastVisible = now
    push(now ? 'veil-on' : 'veil-off')
  }).observe(document.body, { childList: true, subtree: true })
  let lastHeight = window.innerHeight
  // 上一次看到的窗口高度，只记真的变了的那些。
  window.addEventListener('resize', () => {
    if (window.innerHeight === lastHeight) return
    lastHeight = window.innerHeight
    push('resize')
  })
  return true
})()`

/** 开下一个插件之前把记录清空，免得读到上一轮的。 */
const VEIL_RESET_EXPRESSION = `(() => { if (window.__pluginVeil) window.__pluginVeil.log = []; return true })()`

/**
 * 进插件页要先挂「插件加载中」，窗口长高的整段过程都得被它盖住，落地了才撤。
 *
 * 不挂遮罩的话，插件界面会先按启动器那个矮高度画出来，紧接着窗口才长高——用户看到的是内容
 * 先出现、框再变大。所以这里验三件事：遮罩是在窗口还矮着的时候挂上的、它一直挂到高度过渡走完、
 * 以及这中间窗口真的长到了插件页高度（不然前提不成立，断言等于没验）。
 *
 * 判据不看「撤下那一刻渲染层读到的高度」：高度是主进程逐帧改的，渲染层要隔一次跨进程通知才看得见，
 * 实测遮罩撤下时它手里的 innerHeight 还落在动画中途（记录里 466 / 640 两跳都排在 veil-off 后面），
 * 拿它当尺子会把正确实现判成错的。改看遮罩挂了多久：主进程那段过渡默认 120ms，正常实现盖住
 * 190ms 上下，而「一进页面就撤」的实现只有十几毫秒，两者差得很开。
 */
async function assertLoadingVeil(session, label) {
  await waitForPageState(session, `(() => ({ ok: !document.querySelector('.plugin-frame-loading') }))()`, `${label}的「插件加载中」撤掉`)
  const settledSize = await waitForStableWindowSize(session, label)
  // 遮罩撤掉后稳定下来的窗口尺寸。
  const settledHeight = Number(settledSize.split('x')[1])
  // 插件页最终高度。
  const veil = await evaluate(session, `window.__pluginVeil ? window.__pluginVeil.log : null`)
  // 本轮记录到的时间线。
  assert(Array.isArray(veil), `${label}的过场遮罩记录器没装上，这条断言等于没验`)
  const timeline = JSON.stringify(veil)
  // 失败时把整条时间线带出来。
  const mounted = veil.find((item) => item.type === 'veil-on')
  // 遮罩挂上的那一笔。
  assert(mounted, `${label}进插件页时没挂「插件加载中」，插件内容会在矮高度上先露一眼：` + timeline)
  assert(mounted.height < settledHeight, `${label}挂「插件加载中」时窗口已经长高了，遮住的不是高度过渡：` + timeline)
  const lifted = veil.find((item) => item.type === 'veil-off' && item.at >= mounted.at)
  // 遮罩撤下的那一笔。
  assert(lifted, `${label}的「插件加载中」没撤下来，可能是被兜底超时摘的：` + timeline)
  const heldMs = lifted.at - mounted.at
  // 遮罩挂了多久。
  assert(heldMs >= 90, `${label}的「插件加载中」只挂了 ${heldMs}ms 就撤了，没等高度过渡走完：` + timeline)
  assert(
    veil.some((item) => item.type === 'resize' && item.at >= mounted.at && item.height === settledHeight),
    `${label}进插件页时窗口压根没长到 ${settledHeight}，这条用例的前提不成立：` + timeline
  )
  log(`${label}进插件页先挂了「插件加载中」，盖住整段高度过渡（${heldMs}ms）直到窗口长到 ${settledSize}`)
}

/**
 * 宿主标题栏的静态形态：左边 `插件图标 + 插件名 · 功能副标题`，右边只有「返回启动器」。
 *
 * 这条顶栏归宿主所有（PluginFrameBar.vue），官方插件与三方插件共用同一份，所以两类用例都过这一遍。
 * 三方插件的副标题是组件挂载后调 api.setSubtitle 写进来的，而远程组件是异步加载的，所以轮询等它落地。
 */
async function assertPluginFrame(session, options) {
  const frame = await waitForPageState(session, `(() => {
    const read = (selector) => ((document.querySelector(selector) || {}).textContent || '').trim()
    // 顶栏上某个元素的文本。
    const subtitle = read('.plugin-frame-subtitle')
    // 当前功能副标题。
    return {
      ok: Boolean(document.querySelector('.plugin-frame-bar') && read('.plugin-frame-title') && subtitle),
      bar: document.querySelector('.plugin-frame-bar') !== null,
      title: read('.plugin-frame-title'),
      subtitle,
      icons: document.querySelectorAll('.plugin-frame-bar .plugin-frame-icon').length,
      texts: Array.from(document.querySelectorAll('.plugin-frame-bar button')).map((item) => (item.textContent || '').trim())
    }
  })()`, `${options.label}的宿主标题栏`)
  assert(frame.title === options.title, `${options.label}顶栏上的插件名不对：` + JSON.stringify(frame))
  assert(frame.subtitle === options.subtitle, `${options.label}顶栏上的功能副标题不对：` + JSON.stringify(frame))
  assert(frame.icons === 1, `${options.label}顶栏上没有插件图标：` + JSON.stringify(frame))
  // 分离入口是双击顶栏本身，和拖动共用同一片区域，不再占一个按钮位。
  assert(!frame.texts.some((text) => text.includes('独立窗口')), `${options.label}顶栏上又摆出了「独立窗口」按钮：` + JSON.stringify(frame.texts))
  assert(frame.texts.length === 1 && frame.texts[0].includes('返回启动器'), `${options.label}顶栏右侧不是只有「返回启动器」：` + JSON.stringify(frame.texts))
  log(`${options.label}拿到了宿主标题栏：${frame.title} · ${frame.subtitle}`)
}

/**
 * 双击宿主标题栏的空白处把插件分离出去，返回新独立窗口的调试会话。
 *
 * 注入的是走 Chromium 输入管线的真实鼠标输入，不是合成 dblclick：按下-抬起两轮才凑出一次双击，
 * 跟真人操作走的是同一条链路。系统那层的窗口命中测试这里仍然碰不到，靠「顶栏必须声明 no-drag」
 * 那条兜住——一旦有人把 drag 加回来，真实双击会被系统截走，而注入的输入照样能过。
 * 插件独立窗口的地址里不带插件编码，几个窗口的 url 完全一样，只能按新出现的调试目标编号认人。
 */
async function detachByDoubleClick(mainSession, label) {
  const probe = await probeDragSurface(mainSession, '.plugin-frame-bar')
  // 顶栏当前的取点结果。
  const spots = probe.points.filter((point) => !point.interactive)
  // 顶栏上没有控件的空点。
  const target = spots[Math.floor(spots.length / 2)]
  // 顶栏中间那个空点，离两侧的控件都远。
  assert(target, `${label}的顶栏上没有可以双击的空处：` + JSON.stringify(probe.points))
  for (const clickCount of [1, 2]) {
    await dispatchMouse(mainSession, { type: 'mousePressed', x: target.x, y: target.y, buttons: 1, clickCount })
    await dispatchMouse(mainSession, { type: 'mouseReleased', x: target.x, y: target.y, buttons: 0, clickCount })
  }
  await settle(900)

  const pluginTarget = await waitForTarget(
    (item) => item.url.includes('window=plugin') && !knownPluginWindowIds.has(item.id),
    `${label}的独立窗口`
  )
  knownPluginWindowIds.add(pluginTarget.id)
  const pluginSession = await openSession(pluginTarget.webSocketDebuggerUrl)
  // 这个独立窗口的调试会话。
  pluginSessions.push(pluginSession)
  await settle(1500)
  return pluginSession
}

/**
 * 分离出去的独立窗口上只该有一条标题栏，而且是外壳自己那条。
 *
 * 外壳标题栏没有双击分离的需求，整条交给系统拖动区，判据是取点看 app-region（三个窗口控制按钮
 * 必须是 no-drag，否则点不动）。宿主那条顶栏在这里不该出现——那边的功能名由窗口标题带着，
 * 再画一条就是两条标题栏；自绘拖动面同理，挂上反而会把系统拖动区关掉，整条带子就拖不动了。
 */
async function assertDetachedWindowChrome(pluginSession, label) {
  await assertDraggableStrip(pluginSession, { selector: '.plugin-window-titlebar', label: `「${label}」独立窗口的外壳标题栏`, buttons: 3 })
  const strips = await evaluate(pluginSession, `({
    frameBars: document.querySelectorAll('.plugin-frame-bar').length,
    manualSurfaces: document.querySelectorAll('.plugin-tool-drag-surface').length
  })`)
  // 独立窗口里出现的宿主顶栏与自绘拖动面数量。
  assert(strips.frameBars === 0, `${label}的独立窗口里又画了一条宿主顶栏，成了两条标题栏：` + JSON.stringify(strips))
  assert(strips.manualSurfaces === 0, `${label}的独立窗口里挂了自绘拖动面，会把系统拖动区关掉：` + JSON.stringify(strips))
}

/**
 * 从搜索页打开一个官方插件，验证它在主窗体里那条宿主标题栏既能按住拖窗口、又能双击分离。
 *
 * options.windowTitle 给了就继续验分离出去的独立窗口——两个可分离的官方插件走的是两条不同的
 * 分离链路（编码助手 / 内置插件宿主），所以逐个过；不给就只验主窗体这一段，验完点「返回启动器」
 * 退回搜索页。
 */
async function checkOfficialPlugin(mainSession, options) {
  await waitForPageState(mainSession, `(() => {
    const workspace = document.querySelector('.workspace')
    // 主窗体工作区容器。
    return {
      ok: Boolean(document.querySelector('.search-field input') && workspace && !workspace.classList.contains('plugin-active')),
      hasInput: document.querySelector('.search-field input') !== null,
      pluginActive: Boolean(workspace && workspace.classList.contains('plugin-active'))
    }
  })()`, '主窗体回到搜索页')

  // 走真实入口：搜索框输入关键词，点搜索结果里的磁贴。
  await evaluate(mainSession, VEIL_RESET_EXPRESSION)
  const entered = await evaluate(mainSession, `(async () => {
    const input = document.querySelector('.search-field input')
    if (!input) return { input: false }
    input.focus()
    input.value = ${JSON.stringify(options.keyword)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((done) => setTimeout(done, 900))
    const tile = Array.from(document.querySelectorAll('.icon-result-tile'))
      .find((item) => (item.getAttribute('title') || '').includes(${JSON.stringify(options.tile)}))
    if (!tile) {
      return { input: true, tile: false, tiles: Array.from(document.querySelectorAll('.icon-result-tile')).map((item) => item.getAttribute('title')) }
    }
    tile.click()
    return { input: true, tile: true }
  })()`)
  assert(entered.input, '主窗体里找不到搜索输入框')
  assert(entered.tile, `搜索 ${options.keyword} 没有命中${options.label}：` + JSON.stringify(entered))

  const pluginPage = await waitForPageState(mainSession, `(() => {
    const workspace = document.querySelector('.workspace')
    // 主窗体工作区容器。
    return {
      ok: Boolean(workspace && workspace.classList.contains('plugin-active') && document.querySelector('.plugin-frame-bar')),
      pluginActive: Boolean(workspace && workspace.classList.contains('plugin-active')),
      frameBar: document.querySelector('.plugin-frame-bar') !== null,
      searchTitlebar: document.querySelector('.titlebar') !== null
    }
  })()`, `主窗体进入官方插件：${options.label}`)
  // 搜索页那条顶栏在插件页会被撤掉，所以窗口能不能拖全看宿主给插件的这条标题栏。
  assert(!pluginPage.searchTitlebar, '插件页上搜索顶栏还在，本条断言的前提不成立：' + JSON.stringify(pluginPage))
  log(`主窗体已进入官方插件：${options.label}`)

  await assertLoadingVeil(mainSession, `官方插件「${options.label}」`)
  await assertPluginFrame(mainSession, { label: `「${options.label}」`, title: options.title, subtitle: options.subtitle })
  await assertManualDragSurface(mainSession, {
    selector: '.plugin-frame-bar',
    label: `主窗体里「${options.label}」的宿主标题栏`,
    buttons: 1
  })

  if (!options.windowTitle) {
    // 不支持分离的插件到这里就验完了，退回搜索页给下一轮用。
    await clickFrameBack(mainSession, options.label)
    return
  }

  const pluginSession = await detachByDoubleClick(mainSession, options.label)
  const shellTitle = await evaluate(pluginSession, `((document.querySelector('.plugin-window-title') || {}).textContent || '').trim()`)
  // 外壳标题栏上的标题，由分离请求带过去。
  assert(shellTitle.includes(options.windowTitle), `${options.label}的独立窗口标题不对：` + JSON.stringify(shellTitle))
  await assertDetachedWindowChrome(pluginSession, options.label)
}

/** 点宿主顶栏右边的「返回启动器」退回搜索页。 */
async function clickFrameBack(mainSession, label) {
  const closed = await evaluate(mainSession, `(async () => {
    const back = Array.from(document.querySelectorAll('.plugin-frame-bar button'))
      .find((item) => (item.textContent || '').includes('返回启动器'))
    if (!back) return false
    back.click()
    await new Promise((done) => setTimeout(done, 600))
    return document.querySelector('.search-field input') !== null && !document.querySelector('.plugin-frame-bar')
  })()`)
  assert(closed, `${label}顶栏上的「返回启动器」没能退回搜索页`)
  log(`${label}已由顶栏的「返回启动器」退回搜索页`)
}

/**
 * 三方插件：本轮改动的核心收益——插件一行代码都不写，也该拿到宿主那条标题栏。
 *
 * 素材用仓库自带的 plugin-example，链路走开发者专区那条本地调试通道（登记目录、在主窗体里打开
 * 这两个 IPC 都只对开发者专区窗口开放，所以必须在那个窗口的会话里调，主窗体调会被主进程拒掉）：
 *   头像 → 个人中心侧栏「开发者专区」（另开窗口）→ addDevPluginPaths(plugin-example)
 *   → openDevPluginInMainWindow(code) → 主窗体里打开这个插件
 *
 * 三方插件往顶栏里塞的两样东西也一起验：副标题来自它 onMounted 里调的 api.setSubtitle，
 * 双击分离带走的内容来自 api.setDetachPayload——所以先往编辑区打一段字，再看它有没有跟着过去。
 *
 * 插件要开两次：「返回启动器」和「双击分离」都会让主窗体退出插件页（分离是搬走语义），
 * 一次只验得了一条。
 */
async function checkDevPlugin(mainSession) {
  const opened = await evaluate(mainSession, `(async () => {
    const avatar = Array.from(document.querySelectorAll('button')).find((button) => button.classList.contains('avatar-circle-button'))
    if (!avatar) return { avatar: false }
    avatar.click()
    await new Promise((done) => setTimeout(done, 900))
    const entry = Array.from(document.querySelectorAll('.settings-sidebar-button'))
      .find((button) => (button.textContent || '').includes('开发者专区'))
    if (!entry) return { avatar: true, entry: false }
    entry.click()
    return { avatar: true, entry: true }
  })()`)
  assert(opened.avatar, '主窗体里找不到头像入口')
  assert(opened.entry, '个人中心侧栏里没有「开发者专区」，种子账号的角色可能没被识别为开发者')

  const developerTarget = await waitForTarget((item) => item.url.includes('window=developer'), '开发者专区窗口')
  const developerSession = await openSession(developerTarget.webSocketDebuggerUrl)
  // 开发者专区窗口的调试会话（收尾时和插件独立窗口一起关）。
  pluginSessions.push(developerSession)
  await settle(1200)

  const added = await evaluate(developerSession, `window.atoolbox.addDevPluginPaths([${JSON.stringify(pluginDir)}])`)
  assert(added.records.length === 1, '登记示例插件目录失败：' + JSON.stringify(added))
  const devPluginCode = added.records[0].code
  // 本次登记的调试插件编码。
  assert(devPluginCode === 'plugin_example', '示例插件的编码变了，用例里的断言要跟着改：' + devPluginCode)
  await evaluate(mainSession, VEIL_RESET_EXPRESSION)
  const requested = await evaluate(developerSession, `window.atoolbox.openDevPluginInMainWindow(${JSON.stringify(devPluginCode)})`)
  assert(requested === true, '开发者专区没能把调试插件交给主窗体打开：' + JSON.stringify(requested))
  log('开发者专区已登记示例插件并请求主窗体打开')

  /**
   * 等主窗体那边的调试插件页落地。
   *
   * 被唤出来、盖在工作区上的个人中心浮层收起、插件页渲染出来都要等到。唤出主窗体时可能先做一次
   * 会话重置（重置在打开请求之前发），所以这里轮询等它落地。
   */
  const waitForDevPluginPage = async (description) => {
    const state = await waitForPageState(mainSession, `(() => {
      const workspace = document.querySelector('.workspace')
      // 主窗体工作区容器。
      const host = document.querySelector('.remote-plugin-page-host')
      // 三方插件宿主；调试插件的入口是本机 http，走的就是这个宿主。
      return {
        ok: Boolean(workspace && workspace.classList.contains('plugin-active') && host && !workspace.classList.contains('personal-center-active')),
        pluginActive: Boolean(workspace && workspace.classList.contains('plugin-active')),
        personalCenterActive: Boolean(workspace && workspace.classList.contains('personal-center-active')),
        host: host !== null,
        hostError: ((document.querySelector('.remote-plugin-host-error') || {}).textContent || '').trim()
      }
    })()`, description)
    // 顶栏在插件加载失败时照样会渲染，但副标题要等插件自己调 setSubtitle，所以加载失败得先报出来。
    assert(!state.hostError, '调试插件在主窗体里加载失败，后面的顶栏断言无从谈起：' + state.hostError)
    return state
  }

  await waitForDevPluginPage('主窗体进入调试插件页')
  log('主窗体已进入三方插件：插件开发示例')

  // 三方插件的模块要现拉，遮罩比官方插件多等一手（等到 RemotePluginHost 报出结果），一起验掉。
  await assertLoadingVeil(mainSession, '三方插件「插件开发示例」')
  await assertPluginFrame(mainSession, { label: '三方插件「插件开发示例」', title: '插件开发示例', subtitle: '文本工作台' })
  await assertManualDragSurface(mainSession, {
    selector: '.plugin-frame-bar',
    label: '主窗体里三方插件的宿主标题栏',
    buttons: 1
  })

  // 「返回启动器」这条要排在分离之前：分离是「搬走」语义（独立窗口起来后主窗体自己退回搜索页），
  // 分离完顶栏连同那颗按钮都不在了，两件事只能各开一次插件分别验。
  await clickFrameBack(mainSession, '三方插件')

  // 插件已经真打开过一次，最近使用这时候该是「什么都没多」。
  await assertDevPluginNotInRecents(mainSession, '插件开发示例')

  const reopened = await evaluate(developerSession, `window.atoolbox.openDevPluginInMainWindow(${JSON.stringify(devPluginCode)})`)
  assert(reopened === true, '第二次把调试插件交给主窗体打开失败：' + JSON.stringify(reopened))
  await waitForDevPluginPage('主窗体再次进入调试插件页')

  // 往编辑区打一段字，双击分离时它该跟着过去——那份内容是插件用 setDetachPayload 交出来的。
  const typed = '分离载荷烟测 ' + startedAt
  // 编辑区里的当前内容，随进程时刻变化，免得撞上上一轮跑测试留下的窗口。
  const filled = await evaluate(mainSession, `(() => {
    const area = document.querySelector('.plugin-example__textarea')
    if (!area) return false
    area.focus()
    area.value = ${JSON.stringify(typed)}
    area.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  assert(filled, '三方插件的编辑区没有渲染出来，没法验分离载荷')

  const pluginSession = await detachByDoubleClick(mainSession, '三方插件')
  const detached = await waitForPageState(pluginSession, `(() => {
    const area = document.querySelector('.plugin-example__textarea')
    // 独立窗口里那份插件实例的编辑区。
    return {
      ok: Boolean(area),
      title: ((document.querySelector('.plugin-window-title') || {}).textContent || '').trim(),
      text: area ? area.value : ''
    }
  })()`, '三方插件独立窗口里的插件实例')
  assert(detached.title.includes('插件开发示例'), '三方插件独立窗口的标题不对：' + JSON.stringify(detached.title))
  assert(detached.text === typed, 'api.setDetachPayload 交出的内容没被带进独立窗口：' + JSON.stringify(detached))
  await assertDetachedWindowChrome(pluginSession, '三方插件')
  log('三方插件双击分离成功，编辑区内容随 setDetachPayload 一起带走')

  // 分离是搬走不是复制：独立窗口起来之后主窗体这边该自己退回搜索页，不能两处各留一份插件。
  await waitForPageState(mainSession, `(() => {
    const workspace = document.querySelector('.workspace')
    // 主窗体工作区容器。
    return {
      ok: Boolean(document.querySelector('.search-field input') && workspace && !workspace.classList.contains('plugin-active') && !document.querySelector('.plugin-frame-bar')),
      pluginActive: Boolean(workspace && workspace.classList.contains('plugin-active')),
      frameBar: document.querySelector('.plugin-frame-bar') !== null
    }
  })()`, '三方插件分离后主窗体自己退回搜索页')
  log('三方插件分离后主窗体已退回搜索页，插件没有两处各留一份')
}

/**
 * 主窗体的「最近使用」里不该出现开发者调试插件。
 *
 * 调试插件是开发者临时登记的本地目录：改一版重登记一次、调完就撤，混进启动器的最近使用
 * 只会攒下一堆点不开的磁贴。渲染层分不出它和普通本地插件（主进程的 applyDevPlugins 把它按
 * pluginType: 'local' 并进 plugins，渲染层的数据里根本没有 devPlugins 这份名单），
 * 所以闸门在主进程：写入侧 addRecentLauncherRecord 直接不收，读取侧 normalizeRecentLaunchers
 * 顺手把历史记录清掉。这条用例走的是写入侧——插件已经在主窗体里真打开过一次了。
 *
 * 顺手验一条「最近使用里有官方插件」：不然哪天这一块整个渲染不出来，上面那条会静悄悄地通过。
 * 搜索框要先清空——有关键词时搜索页显示的是结果列表，最近使用那一块压根不渲染。
 */
async function assertDevPluginNotInRecents(mainSession, devPluginName) {
  const recents = await waitForPageState(mainSession, `(async () => {
    const input = document.querySelector('.search-field input')
    if (input && input.value) {
      input.value = ''
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((done) => setTimeout(done, 500))
    }
    const grid = document.querySelector('.recent-grid')
    // 「最近使用」那一格网格；已固定是另一格（.pinned-grid），不能混着数。
    const titles = grid ? Array.from(grid.querySelectorAll('.launcher-tile strong')).map((item) => (item.textContent || '').trim()) : []
    // 网格里每张磁贴的标题。
    return { ok: titles.length > 0, keyword: input ? input.value : '(无输入框)', grid: grid !== null, titles }
  })()`, '主窗体搜索页的最近使用列表')
  assert(
    !recents.titles.includes(devPluginName),
    `「${devPluginName}」是调试插件，不该出现在最近使用里：` + JSON.stringify(recents.titles)
  )
  log('最近使用里没有调试插件（当前 ' + recents.titles.length + ' 项：' + recents.titles.join('、') + '）')
}

/**
 * 落盘的最近使用记录里也不该有调试插件。
 *
 * 页面上的那条断言看的是渲染层手里的数组，这条看的是磁盘：主进程若只在返回值里滤掉、
 * 却把记录写进了库，下次启动它就又冒出来了。
 */
function assertDevPluginNotPersisted(devPluginCode) {
  const stored = JSON.parse(readFileSync(smokeDataPath, 'utf8'))
  // 本次烟测的持久化数据。
  const recents = stored.recentLaunchers || []
  // 落盘的最近使用记录。
  const leaked = recents.filter((item) => String(item.pluginCode || item.itemKey || '').includes(devPluginCode))
  assert(leaked.length === 0, '调试插件被写进了落盘的最近使用记录：' + JSON.stringify(leaked))
  const devPlugins = stored.devPlugins || []
  // 落盘的调试插件登记，用来确认这条断言的前提（插件真的以调试身份登记过）成立。
  assert(
    devPlugins.some((record) => record.code === devPluginCode),
    '库里没有这条调试插件登记，上面那条断言等于没验：' + JSON.stringify(devPlugins.map((record) => record.code))
  )
  log('落盘的最近使用记录里也没有调试插件（共 ' + recents.length + ' 条）')
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)
  assert(existsSync(join(pluginDir, 'manifest.json')), '缺少三方插件用例的素材目录：' + pluginDir)
  writeFileSync(smokeDataPath, JSON.stringify({ users: [smokeUser], currentUserId: smokeUser.id, settings: { theme: 'light' } }, null, 2), 'utf8')

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    env: { ...process.env, ATOOLBOX_DATA_PATH: smokeDataPath, ATOOLBOX_SMOKE_SHORTCUT: process.env.SMOKE_PLUGIN_DRAG_SHORTCUT || 'CommandOrControl+Alt+Shift+F10' },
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
    throw new Error('官方插件拖动烟测超时')
  }, timeoutMs)
  // 整体超时句柄。

  let mainSession = null
  // 主窗体调试会话。
  try {
    const mainTarget = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程', 40000)
    mainSession = await openSession(mainTarget.webSocketDebuggerUrl)
    await settle(1500)
    // 主窗体默认失焦即隐藏，取可见性锁把它按住，免得布局取点撞上隐藏时机。
    await evaluate(mainSession, 'window.atoolbox.holdWindowVisible()')
    await settle(600)
    // 过场遮罩活得很短，得先在页面里装好记录器，之后每次进插件页都能回看它挂了没、什么时候撤的。
    await evaluate(mainSession, VEIL_RECORDER_EXPRESSION)
    log('主窗体已就绪')

    // 顶栏是同一个组件，但插件名 / 副标题 / 能不能分离是逐个插件配的，所以逐个走真实入口过一遍。
    // 两个可分离的插件还各走一条不同的分离链路（编码助手 / 内置插件宿主）。
    // 取色器进页面就拉起全屏取色浮层，没法在无人值守下点，这里覆盖不到，它与悬浮图片同构。
    await checkOfficialPlugin(mainSession, { keyword: 'md5', tile: 'MD5', label: '编码助手', title: '编码助手', subtitle: 'MD5 encrypt(MD5加密)', windowTitle: '编码助手' })
    await checkOfficialPlugin(mainSession, { keyword: 'json', tile: 'JSON', label: 'JSON 工具', title: 'JSON', subtitle: '格式化与转换', windowTitle: 'JSON' })
    await checkOfficialPlugin(mainSession, { keyword: '悬浮', tile: '悬浮图片', label: '悬浮图片', title: '悬浮图片', subtitle: '图片置顶' })
    // 三方插件放最后：它要开个人中心与开发者专区窗口，会扰动主窗体的视图状态。
    await checkDevPlugin(mainSession)
    assertDevPluginNotPersisted('plugin_example')

    console.log('smoke-plugin-titlebar-drag: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    mainSession?.close()
    for (const session of pluginSessions) session.close()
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
