import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 个人中心打赏面板的布局取证。
 *
 * 不加载 preload，渲染层因此拿不到 window.atoolbox，会自动退回 browserMock，整页能脱离
 * 主进程独立跑起来。但打赏的内容全部来自后台配置，browserMock 默认按「后台没开」处理，
 * 所以样本得靠 localStorage 键 atoolbox-browser-donation 递进去（见 browserMock.ts 的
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
    const store = JSON.parse(localStorage.getItem('atoolbox-browser-data') || '{}')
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
    localStorage.setItem('atoolbox-browser-data', JSON.stringify(store))
    localStorage.setItem('atoolbox-browser-donation', ${JSON.stringify(JSON.stringify(donation))})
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

/** 关掉开关那一轮的取证：侧栏没有这一项，页面也被打回「我的账号」。 */
async function reportDisabledState(window) {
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
