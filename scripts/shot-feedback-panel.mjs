import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 个人中心反馈面板的布局取证。
 *
 * 不加载 preload，渲染层因此拿不到 window.atoolbox，会自动退回 browserMock，整页能脱离
 * 主进程独立跑起来。但 browserMock 里的反馈是空的（它刻意不假装提交真的发出去了），
 * 所以这里在页面里把那几个方法换成固定样本，才看得到列表行与对话气泡长什么样。
 *
 * 除了截图还带两组断言。
 *
 * 一组是布局：提交表单默认收起，「我的反馈」必须落在折叠线以上。这条是收起态存在的全部
 * 理由，所以写成硬断言——表单摊开有七百多像素，列表被顶下去，用户翻不到就等于不知道
 * 自己提过反馈。要量它就不能自己先滚一下，故意不提供「把列表滚进视野」这种便利函数。
 *
 * 另一组针对这一片 CSS 唯一真正容易错的地方：个人中心整体挂在 .settings-modal 下，
 * 而 .settings-modal button（0,1,1）和 .settings-modal input 会盖掉裸的 .feedback-*（0,1,0）。
 * 凡是按钮、输入框、文本域，规则都必须写成 .settings-modal .feedback-* 才生效。这类错误在
 * 类型检查和构建里一律沉默，只有量一遍算出来的样式才看得见，所以下面把「未选中的胶囊底色
 * 不等于选中态底色」这种判据直接写成断言。
 */

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

/** 让渲染层完成一次绘制。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * 在页面里求值，把页面侧的报错原样带回来。
 *
 * 直接调 executeJavaScript 的话，页面里抛出的任何错误都只会变成一句「Script failed to
 * execute」——既不说是什么错，也不说在哪一行，而这个文件里的测量代码全是一长串 DOM 查询，
 * 靠这句话去猜等于重写一遍。包一层 try/catch 把 message 和 stack 捞出来，一眼就能定位。
 *
 * expression 传的是完整表达式（这里一律是 (() => { ... })() 这种形状），不是语句块。
 */
async function evaluate(window, expression) {
  const result = await window.webContents.executeJavaScript(`(() => {
    try {
      return { ok: true, value: ${expression} }
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error), stack: String((error && error.stack) || '') }
    }
  })()`)
  if (!result.ok) throw new Error('页面内求值失败：' + result.message + '\n' + result.stack)
  return result.value
}

/**
 * 硬断言：只用在「不成立就没法往下走」的地方——元素不存在、点不到、数量对不上。
 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const softFailures = []
// 样式类的判据攒在这里，跑完一起报。

let currentTheme = ''
// 当前正在跑的主题，只用来给软判据的报错加前缀——同一条判据在浅色过了深色没过是常事，
// 不标主题的话报出来的两行长得一模一样。

/**
 * 软判据：记下来但不打断。
 *
 * 样式问题从不阻塞后面的测量，一条不合就整轮停下，等于每修一处要重跑一整轮；
 * 而且截图也只剩半套。攒齐再报，一次就能看全。
 */
function check(condition, message) {
  if (!condition) softFailures.push('[' + currentTheme + '] ' + message)
}

/** 伪造一个已登录账号并写死主题；browserMock 只在模块初始化时读一次，写完要重载。 */
function buildSetupScript(theme) {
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
    return true
  })()`
}

/**
 * 把 browserMock 的反馈接口换成固定样本。
 *
 * 四条分别落在四个状态与四个类型上：这一片的颜色语义（待处理金、已回复蓝、已解决绿、
 * 已关闭灰；建议蓝、问题橙红、吐槽紫、其他灰）要跟后台那套标签色对得上，
 * 一次截图里四种都在才好一起比。截图里的缩略图用内联 SVG，省掉一次网络请求。
 */
function buildFixtureScript() {
  return `(() => {
    const shot = 'data:image/svg+xml;utf8,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120">' +
      '<rect width="160" height="120" fill="#4f46e5"/>' +
      '<text x="80" y="66" font-size="16" fill="#fff" text-anchor="middle">shot</text></svg>'
    )
    const base = {
      userId: 1,
      attachments: [],
      appVersion: '1.4.2',
      platform: 'win32',
      arch: 'x64',
      adminUnread: false,
      createdAt: '2026-08-18T02:31:00.000Z',
      updatedAt: '2026-08-19T07:12:00.000Z'
    }
    const items = [
      Object.assign({}, base, {
        id: 41, type: 'bug', status: 'replied', userUnread: true, replyCount: 3,
        lastReplyAt: '2026-08-19T07:12:00.000Z',
        title: '搜索框粘贴长文本后窗口高度不回落',
        content: '在搜索框里粘贴一段两千字左右的文本，窗口会被撑高，清空输入之后高度没有回落，只能重启客户端才恢复。',
        attachments: [shot, shot]
      }),
      Object.assign({}, base, {
        id: 38, type: 'suggestion', status: 'pending', userUnread: false, replyCount: 0,
        lastReplyAt: null, title: '希望搜索结果能按最近使用排序',
        content: '常用的那几个工具每次都要往下翻，按最近用过的排在前面会顺手很多。'
      }),
      Object.assign({}, base, {
        id: 33, type: 'experience', status: 'resolved', userUnread: false, replyCount: 2,
        lastReplyAt: '2026-08-14T09:02:00.000Z', title: '深色主题下插件商店的卡片边框太重',
        content: '切到深色之后卡片边框比浅色明显重一档，一屏十几张排在一起有点晃眼。'
      }),
      Object.assign({}, base, {
        id: 27, type: 'other', status: 'closed', userUnread: false, replyCount: 1,
        lastReplyAt: '2026-08-09T11:40:00.000Z', title: '问一下插件能不能读取剪贴板历史',
        content: '想做一个剪贴板增强插件，不确定宿主开放了哪些能力，文档里没找到这块。'
      })
    ]
    const detail = Object.assign({}, items[0], {
      userUnread: false,
      replies: [
        {
          id: 101, feedbackId: 41, authorId: 9, authorName: '官方支持', authorAvatar: null,
          isStaff: true, content: '已经复现了，是清空输入后没有触发一次高度重算。下个版本会修。',
          attachments: [], createdAt: '2026-08-18T06:20:00.000Z'
        },
        {
          id: 102, feedbackId: 41, authorId: 1, authorName: '我', authorAvatar: null,
          isStaff: false, content: '补充一下：粘贴纯英文长文本也一样，和中文无关。',
          attachments: [shot], createdAt: '2026-08-19T01:05:00.000Z'
        },
        {
          id: 103, feedbackId: 41, authorId: 9, authorName: '官方支持', authorAvatar: null,
          isStaff: true, content: '收到，那就是和字符集无关。修的时候一起覆盖掉，辛苦。',
          attachments: [], createdAt: '2026-08-19T07:12:00.000Z'
        }
      ]
    })
    window.atoolbox.listFeedback = async () => ({ items, unread: 1 })
    window.atoolbox.getFeedbackUnread = async () => 1
    // 按 ID 返回：只有 41 号带完整对话，33 号是已解决的，用来看「不接受追问」那一态。
    window.atoolbox.getFeedbackDetail = async (id) => {
      if (Number(id) === detail.id) return { item: detail, unread: 0 }
      const hit = items.find((item) => item.id === Number(id)) || items[0]
      return { item: Object.assign({}, hit, { userUnread: false, replies: [] }), unread: 0 }
    }
    return items.length
  })()`
}

/**
 * 让列表带着样本重新加载一次。
 *
 * 注意不能靠点侧栏：requestSelectPersonalCenterView 对「已经在这一页」直接 return，
 * 而 ?view=feedback 启动时就已经落在这一页了，再点一次什么都不会发生。
 * 改点「我的反馈」标题行里的刷新——它就是走 loadFeedbackList，这时样本已经就位。
 */
async function openFeedbackView(window) {
  // 启动时那次切页会过一道未保存拦截。真弹出来的话得先确认放弃，否则整页还停在账号资料。
  const discarded = await evaluate(window, `(() => {
    const confirmButton = Array.from(document.querySelectorAll('button'))
      .find((button) => (button.textContent || '').trim() === '放弃修改')
    if (confirmButton) confirmButton.click()
    return Boolean(confirmButton)
  })()`)
  if (discarded) await settle(900)

  const refreshed = await evaluate(window, `(() => {
    if (!document.querySelector('.feedback-panel')) return 'no-panel'
    const refresh = Array.from(document.querySelectorAll('.feedback-panel .settings-reset-button'))
      .find((button) => (button.textContent || '').includes('刷新'))
    if (!refresh) return 'no-refresh'
    refresh.click()
    return 'ok'
  })()`)
  assert(refreshed !== 'no-panel', '没能落到反馈面板：?view=feedback 没生效，或者被未保存拦截挡住了')
  assert(refreshed !== 'no-refresh', '「我的反馈」标题行里找不到刷新按钮')
  await settle(900)
}

/** 点开列表里第一条工单，进入对话形态。 */
async function openFirstTicket(window) {
  const clicked = await evaluate(window, `(() => {
    const row = document.querySelector('.feedback-item')
    if (row) row.click()
    return Boolean(row)
  })()`)
  assert(clicked, '列表里没有可点开的工单行')
  await settle(900)
}

/** 展开提交表单：收起态里那些控件压根不在 DOM 里，量之前必须先点开。 */
async function expandCompose(window) {
  const clicked = await evaluate(window, `(() => {
    const toggle = Array.from(document.querySelectorAll('.feedback-panel .settings-reset-button'))
      .find((button) => (button.textContent || '').includes('写反馈'))
    if (toggle) toggle.click()
    return Boolean(toggle)
  })()`)
  assert(clicked, '「写新反馈」标题行里找不到展开按钮')
  await settle(700)
}

/**
 * 列表形态的样式取证。
 *
 * 头等大事是「进来第一眼看到什么」：提交表单默认收起，四条工单必须整个落在折叠线以上。
 * 这是这次改版的全部理由——表单摊开有七百多像素，「我的反馈」会被整个顶下去，
 * 用户翻不到就等于不知道自己提过反馈。所以这两条写成硬断言，不是软判据。
 *
 * 其余量的是 .settings-modal 基础规则会盖掉的属性：列表行是 button，不写
 * .settings-modal 前缀就会被染成主色实心、文字居中、挤成 32px 一行。
 */
async function reportListState(window) {
  const state = await evaluate(window, `(() => {
    const rows = Array.from(document.querySelectorAll('.feedback-item'))
    const row = rows[0]
    // 样本里第一条就是有新回复的那条，所以已读那条要另外挑，否则等于拿同一个元素跟自己比。
    const readRow = document.querySelector('.feedback-item:not(.unread)')
    const unreadRow = document.querySelector('.feedback-item.unread')
    const list = document.querySelector('.feedback-list')
    const listCard = list ? list.closest('.settings-card') : null
    const toggle = Array.from(document.querySelectorAll('.feedback-panel .settings-reset-button'))
      .find((button) => (button.textContent || '').includes('写反馈'))
    const sidebar = Array.from(document.querySelectorAll('.settings-sidebar-button'))
      .find((button) => (button.textContent || '').includes('反馈与意见'))
    // 折叠线取真正负责滚动的那个祖先的可视底边，不是窗口高度：反馈面板自己开了 overflow-y:auto，
    // 它上面每一层都是 hidden，所以窗口高度里还含着标题栏和外层内边距，拿它当折叠线会偏乐观。
    //
    // 判据只看 overflow-y 是不是 auto/scroll，不要求它此刻真的溢出——收起态下内容恰好装得下，
    // 加上「scrollHeight > clientHeight」这一条就会一个都匹配不到，反而退回窗口高度。
    const scroller = (() => {
      let node = listCard
      while (node && node !== document.body) {
        if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node
        node = node.parentElement
      }
      return null
    })()
    const pill = (selector) => {
      const node = document.querySelector(selector)
      if (!node) return null
      const style = getComputedStyle(node)
      return { text: (node.textContent || '').trim(), color: style.color, background: style.backgroundColor }
    }
    return {
      rows: rows.length,
      cards: document.querySelectorAll('.feedback-panel .settings-card').length,
      // 收起态的判据：表单里的控件一个都不该在 DOM 里。
      composeCollapsed: document.querySelector('.feedback-textarea') === null,
      toggleText: toggle ? (toggle.textContent || '').trim() : null,
      scrollerTag: scroller ? scroller.className : 'document',
      scrollTop: scroller ? Math.round(scroller.scrollTop) : Math.round(window.scrollY),
      foldBottom: Math.round(scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight),
      // 折叠线判据万一挂了，光有两个数字看不出是谁在滚。把祖先链的溢出情况一起带回来。
      overflowChain: (() => {
        const chain = []
        let node = listCard
        while (node && node !== document.body) {
          const style = getComputedStyle(node)
          chain.push({
            cls: String(node.className || node.tagName).slice(0, 40),
            overflowY: style.overflowY,
            scrollHeight: node.scrollHeight,
            clientHeight: node.clientHeight
          })
          node = node.parentElement
        }
        return chain
      })(),
      listCardTop: listCard ? Math.round(listCard.getBoundingClientRect().top) : null,
      lastRowBottom: rows.length ? Math.round(rows[rows.length - 1].getBoundingClientRect().bottom) : null,
      row: row ? {
        textAlign: getComputedStyle(row).textAlign,
        background: getComputedStyle(row).backgroundColor,
        height: Math.round(row.getBoundingClientRect().height),
        display: getComputedStyle(row).display
      } : null,
      unreadRowBackground: unreadRow ? getComputedStyle(unreadRow).backgroundColor : null,
      readRowBackground: readRow ? getComputedStyle(readRow).backgroundColor : null,
      // 侧栏那颗红点是绝对定位的，行内右侧必须留出位置，否则会压在文字上。
      sidebarPaddingRight: sidebar ? getComputedStyle(sidebar).paddingRight : null,
      sidebarDot: sidebar ? sidebar.querySelector('.application-update-dot') !== null : null,
      statusPills: ['is-pending', 'is-replied', 'is-resolved', 'is-closed'].map((name) => pill('.feedback-status.' + name)),
      typePills: ['is-suggestion', 'is-bug', 'is-experience', 'is-other'].map((name) => pill('.feedback-chip-tag.' + name))
    }
  })()`)
  console.log('反馈列表：', JSON.stringify(state, null, 2))

  assert(state.rows === 4, '样本应当有 4 条工单，实际 ' + state.rows)
  assert(state.cards === 2, '列表形态应当是「写新反馈」+「我的反馈」两张卡，实际 ' + state.cards)

  // 收起态本身：有历史反馈的账号进来不该先看见一张空表单。
  assert(state.composeCollapsed, '已经有反馈记录时提交表单应当默认收起，实际是展开的')
  check(state.toggleText === '写反馈', '收起时按钮应当写「写反馈」，实际 ' + state.toggleText)

  // 首屏可见性。量的是没有任何滚动时的位置，先确认这个前提成立。
  assert(state.scrollTop === 0, '量首屏可见性之前不该有滚动，实际 scrollTop=' + state.scrollTop)
  assert(state.listCardTop !== null, '「我的反馈」那张卡没有渲染出来')
  assert(
    state.listCardTop < state.foldBottom,
    '「我的反馈」整张卡都在折叠线以下：卡片顶边 ' + state.listCardTop + '，折叠线 ' + state.foldBottom
  )
  check(
    state.lastRowBottom !== null && state.lastRowBottom <= state.foldBottom,
    '四条工单没能全部落进首屏：最后一行底边 ' + state.lastRowBottom + '，折叠线 ' + state.foldBottom
  )

  // 列表行：文字必须左对齐、也不能被压成一行按钮的高度。底色是否被染成主色在展开态里比。
  assert(state.row, '列表行没有渲染出来')
  check(state.row.textAlign === 'left', '列表行文字必须左对齐，实际 ' + state.row.textAlign)
  check(state.row.height >= 48, '列表行应当撑到两行文字的高度，实际 ' + state.row.height + 'px')

  // 有新回复的那一行要能在列表里被一眼挑出来，光靠行尾一颗小红点不够。
  assert(state.unreadRowBackground && state.readRowBackground, '样本里应当同时有未读与已读的行')
  check(
    state.unreadRowBackground !== state.readRowBackground,
    '有新回复的行底色应当与已读行不同，实际都是 ' + state.readRowBackground
  )

  // 侧栏红点要有位置可站。
  assert(state.sidebarDot === true, '有未读时侧栏应当出现红点')
  check(parseFloat(state.sidebarPaddingRight) >= 30, '侧栏红点位没留够，实际 ' + state.sidebarPaddingRight)

  // 四个状态、四个类型的颜色必须两两不同，否则语义就退化成一种颜色了。
  const statusColors = state.statusPills.filter(Boolean).map((item) => item.color)
  assert(state.statusPills.every(Boolean), '四种状态标签应当各出现一次，实际 ' + JSON.stringify(state.statusPills))
  check(new Set(statusColors).size === 4, '四种状态的字色不能重复：' + JSON.stringify(statusColors))
  const typeColors = state.typePills.filter(Boolean).map((item) => item.color)
  assert(state.typePills.every(Boolean), '四种类型标签应当各出现一次，实际 ' + JSON.stringify(state.typePills))
  check(new Set(typeColors).size === 4, '四种类型的字色不能重复：' + JSON.stringify(typeColors))
  return state
}

/**
 * 展开后的提交表单取证。
 *
 * 表单里的控件全是 .settings-modal 基础规则的重灾区：胶囊与添加截图都是 button，
 * 正文是 textarea（基础规则只覆盖 input），不写 .settings-modal 前缀就各自跑偏。
 * 列表行的底色也在这里比——只有展开态里胶囊与列表行同时在 DOM 里，才有得比。
 */
async function reportComposeState(window) {
  const state = await evaluate(window, `(() => {
    const chips = Array.from(document.querySelectorAll('.feedback-chip'))
    const activeChip = chips.find((chip) => chip.classList.contains('active'))
    const idleChip = chips.find((chip) => !chip.classList.contains('active'))
    const textarea = document.querySelector('.feedback-textarea')
    const addShot = document.querySelector('.feedback-shot-add')
    const row = document.querySelector('.feedback-item')
    const submitRow = document.querySelector('.feedback-submit-row')
    const hint = submitRow ? submitRow.querySelector('.feedback-hint') : null
    const submitButton = submitRow ? submitRow.querySelector('button') : null
    const toggle = Array.from(document.querySelectorAll('.feedback-panel .settings-reset-button'))
      .find((button) => (button.textContent || '').includes('收起'))
    return {
      chips: chips.length,
      toggleText: toggle ? (toggle.textContent || '').trim() : null,
      idleChip: idleChip ? { background: getComputedStyle(idleChip).backgroundColor, color: getComputedStyle(idleChip).color } : null,
      activeChip: activeChip ? { background: getComputedStyle(activeChip).backgroundColor, color: getComputedStyle(activeChip).color } : null,
      rowBackground: row ? getComputedStyle(row).backgroundColor : null,
      textarea: textarea ? {
        minHeight: getComputedStyle(textarea).minHeight,
        borderWidth: getComputedStyle(textarea).borderTopWidth,
        resize: getComputedStyle(textarea).resize,
        background: getComputedStyle(textarea).backgroundColor,
        borderColor: getComputedStyle(textarea).borderTopColor
      } : null,
      // 同一张卡里的单行输入框，用来比对正文框有没有跑偏。
      input: (() => {
        const node = document.querySelector('.feedback-panel input')
        if (!node) return null
        const style = getComputedStyle(node)
        return { background: style.backgroundColor, borderColor: style.borderTopColor }
      })(),
      addShot: addShot ? {
        width: Math.round(addShot.getBoundingClientRect().width),
        height: Math.round(addShot.getBoundingClientRect().height),
        flexDirection: getComputedStyle(addShot).flexDirection
      } : null,
      // 说明在左、按钮在右：靠 .feedback-hint 的 margin-right: auto 顶开。
      submitRow: hint && submitButton ? {
        hintLeft: Math.round(hint.getBoundingClientRect().left),
        buttonLeft: Math.round(submitButton.getBoundingClientRect().left)
      } : null
    }
  })()`)
  console.log('提交表单：', JSON.stringify(state, null, 2))

  assert(state.chips === 4, '展开后应当有 4 个类型胶囊，实际 ' + state.chips)
  check(state.toggleText === '收起', '展开时按钮应当写「收起」，实际 ' + state.toggleText)

  // 胶囊：未选中态必须已经被压回描边样式，否则四个类型全是主色实心，选中态就看不出来了。
  assert(state.idleChip && state.activeChip, '类型胶囊没有渲染出来')
  check(
    state.idleChip.background !== state.activeChip.background,
    '未选中胶囊的底色被 .settings-modal button 盖成了主色：规则要写成 .settings-modal .feedback-chip'
  )

  // 列表行不能被基础按钮规则染成主色实心。拿选中胶囊当主色样本。
  assert(state.rowBackground, '展开表单后列表行应当还在')
  check(state.rowBackground !== state.activeChip.background, '列表行底色被基础按钮规则盖成了主色')

  // 文本域：.settings-modal 的基础规则只覆盖 input，textarea 不补就是一块看不出能输入的空白。
  assert(state.textarea, '正文文本域没有渲染出来')
  check(parseFloat(state.textarea.minHeight) > 100, '正文文本域起始高度太矮，实际 ' + state.textarea.minHeight)
  check(parseFloat(state.textarea.borderWidth) > 0, '正文文本域必须有可见边框，否则看不出能输入')
  check(state.textarea.resize === 'vertical', '正文文本域应当只允许纵向拉伸，实际 ' + state.textarea.resize)

  // 正文框与同一张卡里的单行输入框必须长得一样：它们是同一张表单里的相邻字段，
  // 底色或描边差一档，看上去就像其中一个是禁用态。这条把两者钉在一起，防止以后各自漂移。
  assert(state.input, '这张卡里应当有单行输入框可供比对')
  check(
    state.textarea.background === state.input.background,
    '正文框底色与单行输入框不一致：' + state.textarea.background + ' vs ' + state.input.background
  )
  check(
    state.textarea.borderColor === state.input.borderColor,
    '正文框描边与单行输入框不一致：' + state.textarea.borderColor + ' vs ' + state.input.borderColor
  )

  // 添加截图那个占位块要是方的，而不是被压成 32px 高的按钮。
  assert(state.addShot, '添加截图按钮没有渲染出来')
  check(state.addShot.height >= 80, '添加截图占位块被压扁了，实际 ' + state.addShot.height + 'px')
  check(state.addShot.flexDirection === 'column', '添加截图占位块应当图标在上文字在下')

  // 提交行：说明在左、按钮在右。
  assert(state.submitRow, '提交行里应当同时有说明与按钮')
  check(
    state.submitRow.buttonLeft > state.submitRow.hintLeft,
    '提交按钮应当在说明文字右侧，实际按钮在 ' + state.submitRow.buttonLeft + '，说明在 ' + state.submitRow.hintLeft
  )
  return state
}

/** 对话形态的样式取证：气泡分边、返回按钮靠左、追问框存在。 */
async function reportDetailState(window) {
  const state = await evaluate(window, `(() => {
    const rows = Array.from(document.querySelectorAll('.feedback-bubble-row'))
    const back = document.querySelector('.feedback-back')
    const title = document.querySelector('.settings-card-title')
    const reply = document.querySelector('.feedback-reply-textarea')
    const conversation = document.querySelector('.feedback-conversation')
    return {
      bubbles: rows.length,
      // 自己的气泡靠右、官方的靠左：只看每个气泡自己的左边距够不够说明问题。
      alignment: rows.map((row) => {
        const bubble = row.querySelector('.feedback-bubble')
        const rowBox = row.getBoundingClientRect()
        const box = bubble.getBoundingClientRect()
        return {
          staff: row.classList.contains('staff'),
          leftGap: Math.round(box.left - rowBox.left),
          rightGap: Math.round(rowBox.right - box.right),
          background: getComputedStyle(bubble).backgroundColor,
          maxWidthRatio: Math.round((box.width / rowBox.width) * 100)
        }
      }),
      backLeft: back && title ? Math.round(back.getBoundingClientRect().left - title.getBoundingClientRect().left) : null,
      shots: document.querySelectorAll('.feedback-bubble-shots img').length,
      replyMinHeight: reply ? getComputedStyle(reply).minHeight : null,
      conversationDisplay: conversation ? getComputedStyle(conversation).display : null,
      metaItems: document.querySelectorAll('.feedback-detail-meta > span').length
    }
  })()`)
  console.log('反馈对话：', JSON.stringify(state, null, 2))

  // 样本里 3 条回复 + 首条正文合成的那一条 = 4 个气泡。首条必须补出来，
  // 否则官方的第一条回复看起来像在回答一段不存在的话。
  assert(state.bubbles === 4, '对话应当是首条正文 + 3 条回复共 4 个气泡，实际 ' + state.bubbles)

  const staff = state.alignment.filter((item) => item.staff)
  const mine = state.alignment.filter((item) => !item.staff)
  assert(staff.length === 2 && mine.length === 2, '样本里官方与自己各 2 条，实际 ' + JSON.stringify(state.alignment.map((i) => i.staff)))
  check(staff.every((item) => item.leftGap === 0), '官方气泡应当贴左')
  check(mine.every((item) => item.rightGap === 0), '自己的气泡应当贴右')
  check(
    staff[0].background !== mine[0].background,
    '两侧气泡底色必须不同，否则分不清谁说的'
  )
  check(
    state.alignment.every((item) => item.maxWidthRatio <= 80),
    '气泡不该占满整行，实际占比 ' + JSON.stringify(state.alignment.map((i) => i.maxWidthRatio))
  )

  // 返回按钮：基础规则里 .settings-card-title .settings-reset-button 带 margin-left: auto，
  // 会把它顶到标题行最右边，必须压掉。
  assert(state.backLeft !== null, '返回列表按钮没有渲染出来')
  check(state.backLeft < 40, '返回按钮被顶到了标题行右侧，偏移 ' + state.backLeft + 'px')

  // 样本里首条正文带 2 张、自己追问那条带 1 张。首条的截图是从主表 attachments 搬到
  // 合成气泡上的，这一条顺带证明那次搬运没漏。
  assert(state.shots === 3, '对话里应当出现 3 张截图（首条 2 + 追问 1），实际 ' + state.shots)
  check(state.replyMinHeight && parseFloat(state.replyMinHeight) < 100, '追问框应当比正文框矮，实际 ' + state.replyMinHeight)
  assert(state.metaItems === 3, '详情摘要应当有状态、提交时间、环境三项，实际 ' + state.metaItems)
  return state
}

/**
 * 一条反馈都没有的账号：表单应当默认展开。
 *
 * 这一态是 composeOpen 默认判断的另一半——收起是为了让「我的反馈」露出来，可新用户的列表
 * 本来就是空的，收起就只剩两行标题，等于把唯一能做的事藏进折叠区。这里把样本换成空列表
 * 再刷一次，验的就是这个分支。
 */
async function reportEmptyState(window) {
  const back = await evaluate(window, `(() => {
    const button = document.querySelector('.feedback-back')
    if (button) button.click()
    return Boolean(button)
  })()`)
  assert(back, '详情里找不到返回列表按钮')
  await settle(700)

  const refreshed = await evaluate(window, `(() => {
    window.atoolbox.listFeedback = async () => ({ items: [], unread: 0 })
    window.atoolbox.getFeedbackUnread = async () => 0
    const refresh = Array.from(document.querySelectorAll('.feedback-panel .settings-reset-button'))
      .find((button) => (button.textContent || '').includes('刷新'))
    if (refresh) refresh.click()
    return Boolean(refresh)
  })()`)
  assert(refreshed, '「我的反馈」标题行里找不到刷新按钮')
  await settle(900)

  const state = await evaluate(window, `(() => {
    const empty = document.querySelector('.feedback-empty')
    const toggle = Array.from(document.querySelectorAll('.feedback-panel .settings-reset-button'))
      .find((button) => /收起|写反馈/.test(button.textContent || ''))
    const sidebar = Array.from(document.querySelectorAll('.settings-sidebar-button'))
      .find((button) => (button.textContent || '').includes('反馈与意见'))
    return {
      rows: document.querySelectorAll('.feedback-item').length,
      composeOpen: document.querySelector('.feedback-textarea') !== null,
      toggleText: toggle ? (toggle.textContent || '').trim() : null,
      empty: empty ? (empty.textContent || '').trim() : null,
      sidebarDot: sidebar ? sidebar.querySelector('.application-update-dot') !== null : null
    }
  })()`)
  console.log('空列表态：', JSON.stringify(state, null, 2))

  assert(state.rows === 0, '换成空列表后不该还剩工单行，实际 ' + state.rows)
  check(state.composeOpen, '一条反馈都没有时提交表单应当默认展开，实际是收起的')
  check(state.toggleText === '收起', '默认展开时按钮应当写「收起」，实际 ' + state.toggleText)
  check(state.empty && state.empty.includes('还没有'), '空列表要有一句话说明，实际 ' + state.empty)
  // 未读数一起归零：红点跟的是接口返回值，不是本地缓存，换样本后必须跟着消失。
  check(state.sidebarDot === false, '未读归零后侧栏红点应当消失')
  return state
}

/**
 * 回列表，再点开那条已解决的工单。
 *
 * 已解决 / 已关闭不接受追问，模板走的是另一条分支：不给输入框，只留一句说明。
 * 这一态在真实账号里不常见，但它是与服务端 409 对齐的那一半，必须看一眼。
 */
async function openResolvedTicket(window) {
  const back = await evaluate(window, `(() => {
    const button = document.querySelector('.feedback-back')
    if (button) button.click()
    return Boolean(button)
  })()`)
  assert(back, '详情里找不到返回列表按钮')
  await settle(700)

  const clicked = await evaluate(window, `(() => {
    const row = Array.from(document.querySelectorAll('.feedback-item'))
      .find((item) => (item.textContent || '').includes('已解决'))
    if (row) row.click()
    return Boolean(row)
  })()`)
  assert(clicked, '列表里找不到已解决的那条工单')
  await settle(900)
}

/** 已解决态：不该有追问框，该有一句说明。 */
async function reportResolvedState(window) {
  const state = await evaluate(window, `(() => {
    const note = document.querySelector('.feedback-note')
    return {
      status: (document.querySelector('.feedback-status') || {}).textContent || '',
      hasReplyBox: document.querySelector('.feedback-reply-textarea') !== null,
      hasSubmitRow: document.querySelector('.feedback-submit-row') !== null,
      note: note ? (note.textContent || '').trim() : null,
      noteBackground: note ? getComputedStyle(note).backgroundColor : null
    }
  })()`)
  console.log('已解决态：', JSON.stringify(state, null, 2))

  assert(state.status.includes('已解决'), '打开的应当是已解决那条，实际状态 ' + state.status)
  check(!state.hasReplyBox, '已解决的工单不该还留着追问输入框——服务端会 409，让人写完再被拒才是不友好')
  check(!state.hasSubmitRow, '追问框藏了，提交按钮也要一起藏掉，否则是个点了没反应的按钮')
  check(state.note && state.note.includes('已解决'), '要有一句说明讲清为什么不能再追问，实际 ' + state.note)
  // 状态名自带「已」字，句子里再补一个就成了「已已解决」。这条只能靠读一遍成品文案发现。
  check(state.note && !state.note.includes('已已'), '说明里的状态名重复了「已」字：' + state.note)
  check(state.note.includes('另提一条'), '说明里要给出去处，而不是只说不能追问')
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
    for (const theme of ['light', 'dark']) {
      currentTheme = theme
      await window.loadFile(rendererIndex, { query: { window: 'account', titlebar: 'win', view: 'feedback' } })
      await settle(1200)
      await window.webContents.executeJavaScript(buildSetupScript(theme))
      window.reload()
      await settle(1500)

      const count = await window.webContents.executeJavaScript(buildFixtureScript())
      console.log(`\n===== ${theme} =====\n已注入 ${count} 条样本`)

      // 先截图再量。断言失败时也要留下图：这种活儿最怕「报了个错但什么都没看到」。
      await openFeedbackView(window)
      await shoot(window, 'feedback-list-' + theme)
      await reportListState(window)

      await expandCompose(window)
      await shoot(window, 'feedback-form-' + theme)
      await reportComposeState(window)

      await openFirstTicket(window)
      await shoot(window, 'feedback-detail-' + theme)
      await reportDetailState(window)

      await openResolvedTicket(window)
      await shoot(window, 'feedback-resolved-' + theme)
      await reportResolvedState(window)

      await reportEmptyState(window)
      await shoot(window, 'feedback-empty-' + theme)
    }
    if (softFailures.length) {
      console.error('\n以下样式判据没过：')
      for (const message of softFailures) console.error('  - ' + message)
      throw new Error(softFailures.length + ' 条样式判据没过')
    }
    console.log('\nshot-feedback-panel: ok')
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
