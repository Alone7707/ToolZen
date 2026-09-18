import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 个人中心打赏面板的布局取证。
 *
 * 不加载 preload，渲染层因此拿不到 window.toolzen，会自动退回 browserMock，整页能脱离
 * 主进程独立跑起来。但打赏的内容全部来自后台配置，browserMock 默认按「后台没开」处理，
 * 所以样本得靠 localStorage 键 toolzen-browser-donation 递进去（见 browserMock.ts 的
 * readBrowserDonation）。注意时序：App.vue 在 onMounted 就会读一次配置，读到「没开」时
 * 还会把 ?view=donation 打回「我的账号」，所以样本必须在页面重载之前写好——也就是
 * 跟主题一起写进 localStorage，再 window.reload()。
 *
 * 除了截图还带一组断言，针对的是这一片唯一真正容易错的几处：
 * 一是收款码框必须是正方且有宽度上限——.donation-codes 用 auto-fit + minmax(176px, 200px)，
 *   把上限写成 1fr 的话「只配了一张」时那张码会被抻成一整行宽的横条；
 * 二是框的底色在深色主题下也必须是白的——图床上多半是白底 PNG，跟着主题换成深色底会在
 *   二维码四周留一圈白边；
 * 三是侧栏「打赏」必须排在最后一项，且开关关掉时整项消失、页面退回「我的账号」。
 * 这些错误在类型检查和构建里一律沉默，只有量一遍算出来的样式才看得见。
 */

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

/** 让渲染层完成一次绘制。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/**
 * 把 getComputedStyle 给的颜色解析成 0-1 的三个通道加 alpha。
 *
 * 两种写法都要吃：rgba() 给 0-255，color(srgb ...) 给 0-1——同一条 background 声明，
 * 写成 color-mix() 时算出来就是后一种，直接比字符串会看走眼。
 */
function parseColor(text) {
  const numbers = String(text).match(/-?\d*\.?\d+/g)
  if (!numbers || numbers.length < 3) return null
  const scale = String(text).includes('srgb') ? 1 : 255
  return {
    channels: numbers.slice(0, 3).map((value) => Number(value) / scale),
    alpha: numbers.length > 3 ? Number(numbers[3]) : 1
  }
}

/**
 * 画一张「看起来像收款码」的内联 SVG 二维码。
 *
 * 用 data URL 而不是真的图床地址：取证脚本不该依赖网络，一次 DNS 失败就会把组件的
 * @error 兜底逼出来，那时量到的是 .donation-code-fallback 而不是正常态的图。
 * 不必是真能扫的码，只要点阵够碎、带三个定位角标，看上去就是一张收款码。
 */
function buildQrDataUrl(color) {
  const modules = 21
  // 模块数，照 QR 版本 1 的 21×21 来。
  const cell = 8
  // 单个模块的边长（px）。
  const span = modules * cell
  // 整张码的边长。
  const parts = [`<rect width="${span}" height="${span}" fill="#ffffff"/>`]
  // 先铺白底，再往上盖点阵。

  /** 画一个定位角标（左上 / 右上 / 左下那三个「回」字）。 */
  const finder = (col, row) => {
    const x = col * cell
    const y = row * cell
    parts.push(`<rect x="${x}" y="${y}" width="${cell * 7}" height="${cell * 7}" fill="${color}"/>`)
    parts.push(`<rect x="${x + cell}" y="${y + cell}" width="${cell * 5}" height="${cell * 5}" fill="#ffffff"/>`)
    parts.push(`<rect x="${x + cell * 2}" y="${y + cell * 2}" width="${cell * 3}" height="${cell * 3}" fill="${color}"/>`)
  }
  finder(0, 0)
  finder(modules - 7, 0)
  finder(0, modules - 7)

  /** 三个角标（含一圈留白）占掉的格子，点阵要避开。 */
  const inFinder = (col, row) =>
    (col < 8 && row < 8) || (col >= modules - 8 && row < 8) || (col < 8 && row >= modules - 8)

  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (inFinder(col, row)) continue
      // 固定的伪随机点阵：同一份样本每次跑出来都一样，截图之间才好比对。
      if ((col * 7 + row * 13 + col * row) % 5 < 2) {
        parts.push(`<rect x="${col * cell}" y="${row * cell}" width="${cell}" height="${cell}" fill="${color}"/>`)
      }
    }
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${span}" height="${span}" viewBox="0 0 ${span} ${span}">` +
    parts.join('') +
    '</svg>'
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg)
}

const alipayQr = buildQrDataUrl('#1677ff')
// 支付宝样本收款码（蓝）。
const wechatQr = buildQrDataUrl('#07c160')
// 微信样本收款码（绿）。

/**
 * 伪造一个已登录账号、写死主题，并把这一轮的打赏样本一起放好。
 *
 * browserMock 只在模块初始化时读一次账号数据，打赏配置也只在 onMounted 读一次，
 * 所以这三样都得写完再 reload——在同一页里改 localStorage 是不会有任何反应的。
 */
function buildSetupScript(theme, donation) {
  return `(async () => {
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
    store.settings = Object.assign({}, store.settings, { theme: ${JSON.stringify(theme)} })
    localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
    localStorage.setItem('toolzen-browser-donation', ${JSON.stringify(JSON.stringify(donation))})
    return true
  })()`
}

/**
 * 带着这一轮的样本把整页重新起一遍。
 *
 * 每个 case 都从 loadFile 开始，不指望在同一页里换样本：配置是 onMounted 读的，
 * 而「打赏」这一项在不在侧栏、页面会不会被打回账号页，都是那一次读出来的结果决定的。
 */
async function reload(window, theme, donation) {
  await window.loadFile(rendererIndex, { query: { window: 'account', titlebar: 'win', view: 'donation' } })
  await settle(1200)
  await window.webContents.executeJavaScript(buildSetupScript(theme, donation))
  window.reload()
  await settle(1500)

  // 启动时那次切页会过一道未保存拦截。真弹出来的话得先确认放弃，否则整页还停在账号资料。
  const discarded = await window.webContents.executeJavaScript(`(() => {
    const confirmButton = Array.from(document.querySelectorAll('button'))
      .find((button) => (button.textContent || '').trim() === '放弃修改')
    if (confirmButton) confirmButton.click()
    return Boolean(confirmButton)
  })()`)
  if (discarded) await settle(900)
}

/** 把这一页里跟打赏有关的东西一次量完。 */
function measureScript() {
  return `(() => {
    const panel = document.querySelector('.donation-panel')
    const navButtons = Array.from(document.querySelectorAll('.settings-sidebar-nav .settings-sidebar-button'))
    const donationNav = navButtons.find((button) => (button.textContent || '').includes('打赏'))
    const codesBox = document.querySelector('.donation-codes')
    const header = document.querySelector('.settings-view-header h2')
    const refresh = Array.from(document.querySelectorAll('.donation-panel .settings-card-title .settings-reset-button'))
      .find((button) => (button.textContent || '').includes('刷新'))
    const caption = (selector) => {
      const node = document.querySelector(selector)
      if (!node) return null
      return { text: (node.textContent || '').trim(), color: getComputedStyle(node).color }
    }
    return {
      // 落没落在打赏页，以及标题行的文案（关掉开关时它应当变成「我的账号」）。
      hasPanel: Boolean(panel),
      viewTitle: header ? (header.textContent || '').trim() : null,
      // 面板不该被拉满：align-content 是 start，卡片才会贴着上边而不是纵向铺开。
      panelAlignContent: panel ? getComputedStyle(panel).alignContent : null,
      cards: document.querySelectorAll('.donation-panel .settings-card').length,
      hasRefresh: Boolean(refresh),
      // 侧栏「打赏」：在不在、是不是最后一项、有没有选中态。
      navCount: navButtons.length,
      navLabels: navButtons.map((button) => (button.textContent || '').trim()),
      donationNavIndex: donationNav ? navButtons.indexOf(donationNav) : -1,
      donationNavActive: donationNav ? donationNav.classList.contains('active') : null,
      // 收款码本体。
      codes: document.querySelectorAll('.donation-code').length,
      images: document.querySelectorAll('.donation-code-frame img').length,
      frames: Array.from(document.querySelectorAll('.donation-code')).map((code) => {
        const frame = code.querySelector('.donation-code-frame')
        const box = frame.getBoundingClientRect()
        const style = getComputedStyle(frame)
        const image = frame.querySelector('img')
        return {
          width: Math.round(box.width),
          height: Math.round(box.height),
          backgroundColor: style.backgroundColor,
          hasImage: Boolean(image),
          // 图真解码出来了才算数：naturalWidth 为 0 说明那份 data URL 是坏的。
          naturalWidth: image ? image.naturalWidth : 0,
          hasFallback: Boolean(frame.querySelector('.donation-code-fallback')),
          caption: (code.querySelector('.donation-code-caption strong') || {}).className || null
        }
      }),
      // 横向溢出：一列放不下时应当自己折行，而不是把卡片撑出一条横向滚动条。
      codesScrollWidth: codesBox ? codesBox.scrollWidth : null,
      codesClientWidth: codesBox ? codesBox.clientWidth : null,
      alipayCaption: caption('.donation-code-caption strong.is-alipay'),
      wechatCaption: caption('.donation-code-caption strong.is-wechat'),
      // 三种复用自反馈的态。
      empty: Boolean(document.querySelector('p.feedback-empty')),
      error: Boolean(document.querySelector('p.feedback-error')),
      loading: Boolean(document.querySelector('.donation-panel .feedback-loading'))
    }
  })()`
}

/**
 * 「开着打赏」这几个 case 的公共取证。
 *
 * expectedCodes 是这一轮该出现几张码：2（两张都配了）、1（只配了一张）、0（都没配）。
 */
async function reportDonationState(window, label, expectedCodes) {
  const state = await window.webContents.executeJavaScript(measureScript())
  console.log(label + '：', JSON.stringify(state, null, 2))

  // 落在打赏页：?view=donation 生效了，也没被未保存拦截挡在账号资料页上。
  assert(state.hasPanel, '没能落到打赏面板：?view=donation 没生效，或者样本写晚了被打回账号页')
  assert(state.viewTitle === '打赏', '页面标题应当是「打赏」，实际 ' + state.viewTitle)
  assert(state.cards === 1, '打赏页应当只有一张卡，实际 ' + state.cards)
  assert(state.hasRefresh, '标题行里找不到刷新按钮')

  // 侧栏那一项必须排在最后：它是「可有可无的附加项」，插在设置前面会显得比设置更重要。
  assert(state.donationNavIndex >= 0, '侧栏里没有「打赏」这一项')
  assert(
    state.donationNavIndex === state.navCount - 1,
    '「打赏」必须是侧栏的最后一项，实际排在第 ' + (state.donationNavIndex + 1) + ' / ' + state.navCount + '：' + JSON.stringify(state.navLabels)
  )
  assert(state.donationNavActive === true, '停在打赏页时侧栏「打赏」应当是选中态')

  // 面板不被纵向拉满，否则卡片会跟着容器高度一起抻开。
  assert(state.panelAlignContent === 'start', '.donation-panel 的 align-content 应当是 start，实际 ' + state.panelAlignContent)

  assert(state.codes === expectedCodes, '这一轮应当有 ' + expectedCodes + ' 张收款码，实际 ' + state.codes)

  if (expectedCodes === 0) {
    // 开着开关但两张都没配：得给一句话，不能是一张空卡。
    assert(state.empty, '两张收款码都没配时应当出现空态提示')
    assert(!state.error, '这一轮不该出现错误态')
    assert(!state.loading, '这一轮不该还停在加载态')
    return state
  }

  assert(state.images === expectedCodes, '框里的 img 数量应当是 ' + expectedCodes + '，实际 ' + state.images)
  assert(!state.empty, '有收款码时不该出现空态提示')
  assert(!state.error, '这一轮不该出现错误态')

  for (const frame of state.frames) {
    // 方框：aspect-ratio: 1 一旦被别的规则盖掉，码就会被压成扁的。
    assert(
      Math.abs(frame.width - frame.height) <= 2,
      '收款码框应当近似正方，实际 ' + frame.width + '×' + frame.height
    )
    // 宽度上限：列宽的 max 写成 1fr 的话，单张码会被抻成一整行宽的横条。
    assert(frame.width <= 200, '收款码框宽度应当不超过 200px，实际 ' + frame.width + 'px')
    // 白底是刻意的：深色主题下也一样，否则白底 PNG 的码四周会有一圈白边。
    assert(
      frame.backgroundColor === 'rgb(255, 255, 255)',
      '收款码框底色必须固定为白（深色主题下也一样），实际 ' + frame.backgroundColor
    )
    assert(frame.hasImage, '框里应当是 img，而不是兜底文案')
    assert(!frame.hasFallback, '样本用的是内联 data URL，不该走到「图片没加载出来」的兜底')
    assert(frame.naturalWidth > 0, '样本收款码没解码出来，naturalWidth 是 0：data URL 编码坏了')
  }

  // 没有横向溢出。
  assert(
    state.codesScrollWidth <= state.codesClientWidth + 1,
    '.donation-codes 出现横向溢出：scrollWidth ' + state.codesScrollWidth + ' > clientWidth ' + state.codesClientWidth
  )

  if (expectedCodes === 2) {
    // 两个渠道各用自家品牌色：颜色一样的话，扫之前分不清哪张是哪张。
    assert(state.alipayCaption && state.wechatCaption, '两张码的渠道名应当各出现一次，实际 ' + JSON.stringify([state.alipayCaption, state.wechatCaption]))
    assert(
      state.alipayCaption.color !== state.wechatCaption.color,
      '支付宝与微信的渠道名字色不能相同，实际都是 ' + state.alipayCaption.color
    )
  }
  return state
}

/**
 * 量一遍收款码按钮此刻算出来的皮肤。
 *
 * 静态态和 hover 态都要用，所以单拎出来。
 */
const zoomSkinScript = `(() => {
  const zoom = document.querySelector('.donation-code-zoom')
  if (!zoom) return { found: false }
  const style = getComputedStyle(zoom)
  return {
    found: true,
    cursor: style.cursor,
    background: style.backgroundColor,
    padding: style.padding,
    pointerEvents: style.pointerEvents
  }
})()`

/**
 * 量 hover 态下收款码按钮的皮肤。
 *
 * 走 CDP 的 CSS.forcePseudoState——devtools 里那个 :hov 勾选框就是这条，跟真实光标在哪无关。
 * 不用注入鼠标事件是量出来的结论：sendInputEvent 发 mouseMove（乃至先 mouseEnter、
 * 或者分两步挪出位移）在这套环境里一律不会让元素进入 :hover，document.querySelectorAll(':hover')
 * 始终是空的；只有完整的按下抬起序列会把光标「留」在元素上——那正是之前那次 flake 的成因
 * （上一轮主题点完，光标停在码上，下一轮一进来就是 hover 态）。
 *
 * 附带两点脾气：forcePseudoState 只改样式级联，不改 Element.matches(':hover')，所以别拿
 * matches 当自检位；而它到底生效没有，用一条自己注入的 hover 规则来验——只依赖这个机制本身，
 * 不依赖界面上任何别的样式，将来谁改 CSS 都不会把这个自检位弄坏。
 */
async function measureZoomHover(window) {
  const { debugger: cdp } = window.webContents
  cdp.attach('1.3')
  try {
    await cdp.sendCommand('DOM.enable')
    await cdp.sendCommand('CSS.enable')
    const { root } = await cdp.sendCommand('DOM.getDocument', { depth: 0 })
    const { nodeId } = await cdp.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '.donation-code-zoom' })
    if (!nodeId) return { found: false, forceWorks: false }

    // 自检位：这条规则只在 hover 时才该生效，字距也不会跟界面上任何东西撞。
    await window.webContents.executeJavaScript(`(() => {
      const style = document.createElement('style')
      style.id = '__hover-probe'
      style.textContent = '.donation-code-zoom:hover { letter-spacing: 7px; }'
      document.head.appendChild(style)
      return true
    })()`)
    await cdp.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
    await settle(200)
    const forceWorks = await window.webContents.executeJavaScript(
      `getComputedStyle(document.querySelector('.donation-code-zoom')).letterSpacing === '7px'`
    )
    await window.webContents.executeJavaScript(`(() => {
      document.getElementById('__hover-probe').remove()
      return true
    })()`)
    await settle(200)

    const skin = await window.webContents.executeJavaScript(zoomSkinScript)
    await cdp.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
    return Object.assign(skin, { forceWorks })
  } finally {
    cdp.detach()
  }
}

/**
 * 点收款码放大那一路的取证。
 *
 * 这里刻意走输入层（sendInputEvent）而不是 element.click()：这一条曾经骗过我一次——
 * 合成的 click 会直接派发到元素上，只要监听器还在就一定「通过」，而真实鼠标要先过一遍
 * 命中测试，被别的东西盖住、或者点在按钮之外都会静静地什么都不发生。两者的差别就是
 * 「代码看着对」和「用户点得动」的差别。
 *
 * 另外：窗口必须先 show + focus，没焦点的窗口收不到注入的鼠标事件（同样是量出来的，
 * 不是猜的——这个脚本平时是 show: false 跑的）。
 *
 * 真正盯的是四件事：
 * 一是那几条样式没被 .settings-modal button 抢走——打赏面板挂在 .settings-modal 里，
 *   那条「button 默认即主按钮」按类 + 标签算两级权重，压得住单个类名，被抢走时收款码会
 *   变成一块蓝底、左右被 14px 内边距挤窄、光标还是普通 pointer 的主按钮，
 *   看上去根本不像能点；
 * 二是 hover 态下也没被抢走（见下面 forcePseudoState 那段）；
 * 三是整张白卡片都在点击区里，而不是只有正中间那张图；
 * 四是遮罩真的铺满窗口、而且是一层够暗的底——遮罩上的说明文字和关闭圈都按「底是暗的」
 *   定死成白色，底色要是跟着主题翻成浅色（深色主题下那套令牌里的字色就是接近白的），
 *   那几行字当场糊没；铺不满窗口则说明被某个祖先的 overflow 裁掉了。
 */
async function reportZoomState(window, theme) {
  window.show()
  window.focus()
  await settle(400)

  const before = await window.webContents.executeJavaScript(`(() => {
    const zoom = document.querySelector('.donation-code-zoom')
    const frame = document.querySelector('.donation-code-frame')
    if (!zoom || !frame) return { found: false }
    const box = zoom.getBoundingClientRect()
    const frameBox = frame.getBoundingClientRect()
    const center = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    // 贴着方框上沿往里 5px：这一圈原来是方框自己的 padding，现在归按钮，应当也点得动。
    const edge = { x: frameBox.left + frameBox.width / 2, y: frameBox.top + 5 }
    const at = (point) => {
      const node = document.elementFromPoint(point.x, point.y)
      return node ? { tag: node.tagName, insideZoom: zoom.contains(node) || node === zoom } : null
    }
    return Object.assign(${zoomSkinScript}, {
      point: { x: Math.round(center.x), y: Math.round(center.y) },
      frameWidth: Math.round(frameBox.width),
      zoomWidth: Math.round(box.width),
      hitCenter: at(center),
      hitEdge: at(edge),
      overlay: Boolean(document.querySelector('.donation-preview-overlay'))
    })
  })()`)
  console.log(`打赏（点击放大 / ${theme}）点击前：`, JSON.stringify(before))

  const hover = await measureZoomHover(window)
  console.log(`打赏（点击放大 / ${theme}）hover 态：`, JSON.stringify(hover))

  assert(before.found, '找不到 .donation-code-zoom：收款码没被包成可点的按钮')
  // 自检位：遮罩必须一开始就不在，否则后面「点完出现了」这条等于什么都没量。
  assert(!before.overlay, '还没点就已经有放大遮罩了，这一轮量不出东西')
  // 自检位：hover 是真的强制上了，下面那条 hover 皮肤才算真的量过。
  assert(hover.found && hover.forceWorks, 'CSS.forcePseudoState 没把 hover 强制上（探针规则没生效），hover 那一轮等于没量')

  // 样式没被 .settings-modal button 那一族抢走。静态态和 hover 态各量一遍：那一族里
  // 带 :hover 的那条权重更高，「静态下干净、鼠标一移上去整块变蓝」是真出现过的样子。
  for (const [label, skin] of [['静态', before], ['hover', hover]]) {
    assert(skin.cursor === 'zoom-in', label + '态收款码的光标应当是 zoom-in（唯一在提示「这里能放大」的东西），实际 ' + skin.cursor)
    assert(
      skin.background === 'rgba(0, 0, 0, 0)' || skin.background === 'transparent',
      label + '态收款码按钮不该有自己的底色，实际 ' + skin.background + '——被 .settings-modal button 那一族的主按钮底色抢走了'
    )
    assert(skin.padding === '10px', label + '态收款码按钮的内边距应当是四边各 10px，实际 ' + skin.padding)
    assert(skin.pointerEvents === 'auto', label + '态收款码按钮的 pointer-events 被关掉了：' + skin.pointerEvents)
  }

  // 整张卡片都能点：按钮把方框的留白接过来了，宽度因此跟方框一致（差的是 1px 边框）。
  assert(
    before.frameWidth - before.zoomWidth <= 2,
    '按钮没铺满方框（方框 ' + before.frameWidth + 'px / 按钮 ' + before.zoomWidth + 'px）：卡片留白那一圈点不动'
  )
  assert(before.hitCenter && before.hitCenter.insideZoom, '点收款码正中间没命中按钮，命中的是 ' + JSON.stringify(before.hitCenter))
  assert(before.hitEdge && before.hitEdge.insideZoom, '点卡片留白那一圈没命中按钮，命中的是 ' + JSON.stringify(before.hitEdge))

  // 真实鼠标点下去。
  window.webContents.sendInputEvent({ type: 'mouseMove', x: before.point.x, y: before.point.y })
  await settle(120)
  window.webContents.sendInputEvent({ type: 'mouseDown', x: before.point.x, y: before.point.y, button: 'left', clickCount: 1 })
  await settle(80)
  window.webContents.sendInputEvent({ type: 'mouseUp', x: before.point.x, y: before.point.y, button: 'left', clickCount: 1 })
  await settle(400)

  const opened = await window.webContents.executeJavaScript(`(() => {
    const overlay = document.querySelector('.donation-preview-overlay')
    if (!overlay) return { overlay: false }
    const box = overlay.getBoundingClientRect()
    const style = getComputedStyle(overlay)
    const image = overlay.querySelector('.donation-preview-frame img')
    const close = overlay.querySelector('.donation-preview-close')
    const closeStyle = close ? getComputedStyle(close) : null
    return {
      overlay: true,
      box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) },
      background: style.backgroundColor,
      visibility: style.visibility,
      opacity: style.opacity,
      imageNaturalWidth: image ? image.naturalWidth : 0,
      imageWidth: image ? Math.round(image.getBoundingClientRect().width) : 0,
      closeRadius: closeStyle ? closeStyle.borderRadius : null,
      closeBackground: closeStyle ? closeStyle.backgroundColor : null
    }
  })()`)
  console.log(`打赏（点击放大 / ${theme}）点击后：`, JSON.stringify(opened))

  assert(opened.overlay, '真实鼠标点在收款码上没弹出放大遮罩——用户点了「没反应」就是这一条')
  assert(opened.visibility === 'visible' && opened.opacity === '1', '放大遮罩在但看不见：visibility ' + opened.visibility + ' / opacity ' + opened.opacity)
  // 底色不能是全透明：遮罩没有底的话，点开了跟没点一样。
  assert(
    opened.background !== 'rgba(0, 0, 0, 0)' && opened.background !== 'transparent',
    '放大遮罩没有底色（' + opened.background + '）：压暗背景那一层失效了'
  )
  // 而且必须真的是「压暗」：遮罩上的说明文字和关闭圈都按暗底定死成白色，底色一旦跟着
  // 主题翻成浅色（深色主题的 --ps-on-surface 就是接近白的），那些字当场看不见。
  const dim = parseColor(opened.background)
  assert(dim, '解析不出放大遮罩的底色：' + opened.background)
  const dimAverage = (dim.channels[0] + dim.channels[1] + dim.channels[2]) / 3
  assert(
    dimAverage < 0.35 && dim.alpha >= 0.5,
    '放大遮罩必须是一层够暗的底（实际通道均值 ' + dimAverage.toFixed(3) + ' / alpha ' + dim.alpha + '）：' +
      '上面的白字和白色关闭圈是按暗底定死的，浅色遮罩会把它们糊没'
  )
  const bounds = window.getContentBounds()
  assert(
    opened.box.x === 0 && opened.box.y === 0 && Math.abs(opened.box.w - bounds.width) <= 2 && Math.abs(opened.box.h - bounds.height) <= 2,
    '放大遮罩应当铺满整个窗口（' + bounds.width + '×' + bounds.height + '），实际 ' + JSON.stringify(opened.box) + '：被某个祖先的 overflow 裁掉了'
  )
  assert(opened.imageNaturalWidth > 0, '放大后的码没解码出来，naturalWidth 是 0')
  // 放大的意义就在于比卡片里那张大，不然点开也白点。
  assert(
    opened.imageWidth > before.zoomWidth,
    '放大后的码（' + opened.imageWidth + 'px）不比卡片里那张（' + before.zoomWidth + 'px）大'
  )
  assert(opened.closeRadius === '50%', '关闭按钮应当是个圆，实际 border-radius ' + opened.closeRadius + '——被 .settings-modal button 的 8px 圆角抢走了')
  assert(
    opened.closeBackground !== 'rgb(10, 132, 255)',
    '关闭按钮变成了蓝色主按钮：底色被 .settings-modal button 抢走了'
  )

  await shoot(window, 'donation-zoom-' + theme)

  // Esc 收起。这一条同时管着那个捕获阶段的按键监听：不拦住的话，独立账号窗口里按 Esc
  // 是连整个窗口一起关掉的。
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await settle(400)
  const closed = await window.webContents.executeJavaScript(`(() => ({
    overlay: Boolean(document.querySelector('.donation-preview-overlay')),
    stillOnPanel: Boolean(document.querySelector('.donation-panel'))
  }))()`)
  console.log(`打赏（点击放大 / ${theme}）按 Esc 之后：`, JSON.stringify(closed))
  assert(!closed.overlay, '按 Esc 之后放大遮罩还在')
  assert(closed.stillOnPanel, '按 Esc 收起放大时把整页也带走了：那个捕获阶段的监听没拦住 Esc')

  // 这里不 hide()：窗口一旦显示过再隐藏，capturePage 就会报「没有可捕获的显示表面」，
  // 后面几轮的截图会全部失败。整个脚本本来是 show: false 跑的，走到这一步之后它就一直亮着。
  return opened
}

/** 关掉开关那一轮的取证：侧栏没有这一项，页面也被打回「我的账号」。 */async function reportDisabledState(window) {
  const state = await window.webContents.executeJavaScript(measureScript())
  console.log('打赏（开关关掉）：', JSON.stringify(state, null, 2))

  assert(state.donationNavIndex === -1, '开关关掉时侧栏不该出现「打赏」，实际 ' + JSON.stringify(state.navLabels))
  assert(!state.hasPanel, '开关关掉时不该还渲染打赏面板')
  // 带着 ?view=donation 起来也得退回去：不能把人留在一个菜单里已经没有的页面上。
  assert(
    state.viewTitle === '我的账号',
    '开关关掉时应当退回「我的账号」，实际标题是 ' + state.viewTitle
  )
  return state
}

/**
 * 会话中途在后台把开关打开：不该等到重启客户端才认。
 *
 * 这一条走的是启动器形态——侧栏那一项就是「点头像打开个人中心」那一下读出来的。手上这份是「没开」
 * 时必须重新确认（主进程对负结果只压 60 秒），否则菜单不出现、而能强制刷新的按钮又恰恰在那个
 * 进不去的页面里，用户唯一的出路就只剩重启。
 */
async function reportReenabledState(window) {
  await window.loadFile(rendererIndex, { query: { titlebar: 'win' } })
  await settle(1200)
  await window.webContents.executeJavaScript(buildSetupScript('light', { enabled: false, alipayQr, wechatQr }))
  window.reload()
  await settle(1500)

  const clickAvatar = `(() => {
    const button = document.querySelector('.avatar-circle-button')
    if (button) button.click()
    return Boolean(button)
  })()`
  // 点头像 = 走 openPersonalCenter 那条路。
  assert(await window.webContents.executeJavaScript(clickAvatar), '启动器上找不到头像按钮，进不去个人中心')
  await settle(900)
  const before = await window.webContents.executeJavaScript(measureScript())
  assert(before.donationNavIndex === -1, '开关关着时侧栏就不该有「打赏」，这一轮的前提没成立')

  // 后台打开开关：只换 localStorage 里那份样本，刻意不重载页面——要量的正是「不重启也能拿到」。
  await window.webContents.executeJavaScript(
    `localStorage.setItem('toolzen-browser-donation', ${JSON.stringify(JSON.stringify({ enabled: true, alipayQr, wechatQr }))})`
  )
  assert(await window.webContents.executeJavaScript(clickAvatar), '第二次点头像失败了')
  await settle(900)
  const after = await window.webContents.executeJavaScript(measureScript())
  console.log('打赏（会话中途打开开关）：', JSON.stringify(after, null, 2))
  assert(
    after.donationNavIndex >= 0,
    '后台已经把开关打开了，再开一次个人中心还是看不到「打赏」：手上那份「没开」没有被重新确认'
  )
  assert(after.donationNavIndex === after.navCount - 1, '重新出现的「打赏」应当仍排在最后一项，实际 ' + JSON.stringify(after.navLabels))
  return after
}

async function shoot(window, name) {
  const image = await window.webContents.capturePage()
  // 当前窗口的截图。
  const file = resolve(shotDir, name + '.png')
  writeFileSync(file, image.toPNG())
  console.log('已写出', file)
}

async function run() {
  mkdirSync(shotDir, { recursive: true })
  const window = new BrowserWindow({
    width: 1080,
    height: 900,
    show: false,
    webPreferences: { sandbox: false }
  })
  // 取证窗口。

  try {
    // 两张码 / 只配一张：这两种都要在浅色与深色下各看一遍——渠道名的字色和「框底固定为白」
    // 这两条都只在深色主题下才会露馅。
    for (const theme of ['light', 'dark']) {
      console.log(`\n===== 两张码 / ${theme} =====`)
      await reload(window, theme, { enabled: true, alipayQr, wechatQr })
      await reportDonationState(window, `打赏（两张码 / ${theme}）`, 2)
      await shoot(window, 'donation-two-' + theme)

      // 点击放大也两种主题各走一遍：遮罩的底色是 color-mix(--ps-on-surface)，浅色主题下
      // 那一层要够暗、深色主题下不能反过来把码衬没了，只看一种主题量不出这件事。
      console.log(`\n===== 点击放大 / ${theme} =====`)
      await reportZoomState(window, theme)

      console.log(`\n===== 只配一张 / ${theme} =====`)
      await reload(window, theme, { enabled: true, alipayQr: '', wechatQr })
      const single = await reportDonationState(window, `打赏（只配一张 / ${theme}）`, 1)
      // 只配了一张时那张码得靠左待着保持原样，不能被抻成一整行宽。
      assert(single.wechatCaption && !single.alipayCaption, '这一轮只配了微信，不该出现支付宝那张')
      await shoot(window, 'donation-one-' + theme)
    }

    // 开着但两张都没配：只看一遍就够，空态那句灰字两种主题下走的是同一条规则。
    console.log('\n===== 开着但没配码 =====')
    await reload(window, 'light', { enabled: true, alipayQr: '', wechatQr: '' })
    await reportDonationState(window, '打赏（开着但没配码）', 0)
    await shoot(window, 'donation-empty')

    // 关掉开关：这一轮量的是「入口消失 + 页面退回」，没有界面可截。
    console.log('\n===== 开关关掉 =====')
    await reload(window, 'light', { enabled: false, alipayQr, wechatQr })
    await reportDisabledState(window)

    // 会话中途在后台打开开关：不重启客户端也该把入口拿回来。
    console.log('\n===== 会话中途打开开关 =====')
    await reportReenabledState(window)

    console.log('\nshot-donation-panel: ok')
  } finally {
    window.destroy()
  }
}

app.whenReady().then(async () => {
  try {
    await run()
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
