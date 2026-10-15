/**
 * JSON 工具箱的渲染层烟测（不启动主进程，直接跑构建产物 + browserMock）。
 *
 * 验三件事：
 * 1. **单一代码视图** —— 进插件就是一块可编辑的 JSON 编辑器，行号、语法着色、折叠箭头同处一屏，
 *    不再有「文本 / 树形」切换。
 * 2. **行内折叠** —— 点行号旁的折叠箭头收起对象/数组体；折叠全部 / 展开全部按钮同效。
 * 3. **Ctrl+F 查找** —— 命中在编辑器里就地高亮，Enter / Shift+Enter 在命中之间切换。
 *
 * 两个最容易回归的点单独盯着：
 * - **Esc 只能关查找栏**：宿主的全局 keydown 对 Escape 无条件接管，且在非搜索页会切回启动器。
 *   查找栏的 Esc 走捕获阶段抢在宿主前吃掉事件，这里断言插件视图还在。
 * - **编辑器挂载**：CodeMirror 是命令式挂载的，onMounted 里没建起来的话整块编辑区是空的。
 *
 * 灌内容一律走真实的粘贴事件（合成 ClipboardEvent + DataTransfer），不碰 CodeMirror 内部对象：
 * 编辑器不是 textarea，DOM 上没有 value 可写，而扒 view 实例属于测实现而非测行为。
 *
 * 跑法：pnpm run smoke:json-toolbox
 */
import { app, BrowserWindow } from 'electron'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-json-toolbox-')))

/** 覆盖全部值类型的种子 JSON，并留一个只在深层出现的词给查找用。 */
const SAMPLE = JSON.stringify({
  name: 'demo',
  n: 42,
  ok: true,
  nil: null,
  list: [1, 2, { deep: 'needle' }]
})

/** 断言。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 把当前窗口拍下来，供肉眼看形态。 */
async function shoot(window, name) {
  // 先逼渲染层走完一帧再抓：show: false 的窗口里合成器不会自己出帧，
  // 不这么做 capturePage 拿回来的是上一次画的那一屏（甚至空图）。
  await window.webContents.executeJavaScript(
    'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))'
  )
  await settle(300)
  const image = await window.capturePage()
  if (image.isEmpty()) throw new Error('截图为空：' + name)
  writeFileSync(resolve(shotDir, name + '.png'), image.toPNG())
  console.log('已写出 ' + resolve(shotDir, name + '.png'))
}

/** 在搜索框里输入关键词。 */
function searchScript(keyword) {
  return `(() => {
    const input = document.querySelector('.search-box input') || document.querySelector('.search-field input')
    if (!input) return { ok: false, reason: '找不到搜索框' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true }
  })()`
}

/** 点搜索结果里标题命中的那一张。 */
function clickResultScript(title) {
  return `(() => {
    const tiles = Array.from(document.querySelectorAll('.icon-result-grid .icon-result-tile'))
    const tile = tiles.find((item) => (item.textContent || '').trim().indexOf(${JSON.stringify(title)}) >= 0)
    if (!tile) return { ok: false, reason: '没找到 ' + ${JSON.stringify(title)} + '：' + JSON.stringify(tiles.map((item) => (item.textContent || '').trim())) }
    tile.click()
    return { ok: true }
  })()`
}

/**
 * 往编辑器里粘贴文本（等价于真实用户 Ctrl+A 后 Ctrl+V）。
 *
 * 全选必须走编辑器自己的 Ctrl+A：CodeMirror 不认 DOM 选区，用 range 铺满内容区没用——
 * 合法 JSON 之所以看起来正常，是组件在粘贴处理里整体替换了文档；非法 JSON（如带注释的 JSONC）
 * 走 CodeMirror 默认插入，只认它内部的选区，用 DOM 选区就会变成往光标处追加。
 */
function pasteScript(text) {
  return `(() => {
    const content = document.querySelector('.json-editor-host .cm-content')
    if (!content) return { ok: false, reason: '找不到编辑器内容区' }
    content.focus()
    content.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }))
    const data = new DataTransfer()
    data.setData('text/plain', ${JSON.stringify(text)})
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    content.dispatchEvent(event)
    return { ok: true }
  })()`
}

/**
 * 点操作栏上文案命中的按钮。
 *
 * 动作全部收在顶部操作栏里（不再有底部操作条），所以只需要这一个辅助函数。
 */
function clickActionScript(label) {
  return `(() => {
    const buttons = Array.from(document.querySelectorAll('.json-toolbar-actions .plugin-tool-button'))
    const target = buttons.find((item) => (item.textContent || '').trim() === ${JSON.stringify(label)})
    if (!target) return { ok: false, reason: '找不到按钮 ' + ${JSON.stringify(label)} + '：' + JSON.stringify(buttons.map((item) => (item.textContent || '').trim())) }
    target.click()
    return { ok: true }
  })()`
}

/** 操作栏上全部按钮的文案，用来断言动作集合本身。 */
const ACTION_LABELS_SCRIPT = `Array.from(document.querySelectorAll('.json-toolbar-actions .plugin-tool-button')).map((b) => (b.textContent || '').trim())`

/**
 * 当前插件形态快照。
 *
 * 文档内容从已渲染的 .cm-line 拼回来——CodeMirror 只画视口内的行，但本用例的文档只有十行左右，
 * 全部都在视口里，拼出来的就是全文。这样不用去取 CM 的实例。
 */
const STATE_SCRIPT = `(() => {
  const host = document.querySelector('.json-editor-host')
  const lines = host ? Array.from(host.querySelectorAll('.cm-line')) : []
  return {
    hasWorkspace: Boolean(document.querySelector('.json-tool-workspace')),
    hasEditor: Boolean(host && host.querySelector('.cm-editor')),
    docText: lines.map((line) => line.textContent).join('\\n'),
    visibleLines: lines.length,
    // 折叠 gutter 里的箭头数：能折的行才有。箭头是自绘 SVG（.json-fold-marker），不是字形。
    foldMarkers: host ? host.querySelectorAll('.cm-foldGutter .json-fold-marker').length : 0,
    // 折叠后的占位符（…）。
    placeholders: host ? host.querySelectorAll('.cm-foldPlaceholder').length : 0,
    // 箭头几何：宽高与相对所在行的垂直偏移。用来盯住「又小又歪」这类退化。
    arrowGeometry: (() => {
      const arrow = host && host.querySelector('.cm-foldGutter .json-fold-marker')
      const gutterRow = arrow && arrow.closest('.cm-gutterElement')
      if (!arrow || !gutterRow) return null
      const arrowBox = arrow.getBoundingClientRect()
      const rowBox = gutterRow.getBoundingClientRect()
      return {
        width: Math.round(arrowBox.width),
        height: Math.round(arrowBox.height),
        // 箭头中心相对行中心的偏移；接近 0 就是居中。
        offsetFromRowCenter: Math.round((arrowBox.top + arrowBox.height / 2) - (rowBox.top + rowBox.height / 2))
      }
    })(),
    // 语法着色：CodeMirror 用匿名哈希类名 + 注入 CSS，读计算后的颜色才是真相。
    tokenColors: Array.from(new Set(Array.from(document.querySelectorAll('.json-editor-host .cm-content span')).map((el) => getComputedStyle(el).color))).sort(),
    lineNumbers: host ? host.querySelectorAll('.cm-lineNumbers .cm-gutterElement').length : 0,
    findOpen: Boolean(document.querySelector('.json-find-bar')),
    findCount: (document.querySelector('.json-find-count') || {}).textContent || '',
    findFocused: document.activeElement === document.querySelector('.json-find-input'),
    matchMarks: document.querySelectorAll('.json-editor-host .cm-json-find-hit').length,
    activeMarks: document.querySelectorAll('.json-editor-host .cm-json-find-active').length,
    // 内容统计（操作栏右侧）。
    stats: (document.querySelector('.json-toolbar-actions ~ .plugin-tool-status') || {}).textContent || '',
    // 操作提示由宿主的状态气泡渲染（组件是 emit('status') 上抛的），不在插件自己的 DOM 里。
    status: (document.querySelector('.global-status-toast') || {}).textContent || '',
    inPluginView: Boolean(document.querySelector('.json-tool-workspace')),
    viewClass: (document.querySelector('.workspace') || {}).className || ''
  }
})()`

/** 在查找框里输入。 */
function typeFindScript(text) {
  return `(() => {
    const input = document.querySelector('.json-find-input')
    if (!input) return { ok: false, reason: '找不到查找框' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(text)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true }
  })()`
}

/** 派发一次键盘事件。 */
function pressScript(key, options) {
  return `(() => {
    const target = document.activeElement || document.body
    target.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }, ${JSON.stringify(options || {})})))
    return true
  })()`
}

/** 点某一行行号旁的折叠箭头。行号从 1 起。 */
function clickFoldMarkerScript(lineNumber) {
  return `(() => {
    const gutters = document.querySelectorAll('.cm-foldGutter .cm-gutterElement')
    const marker = gutters[${lineNumber - 1}]
    const arrow = marker && marker.querySelector('.json-fold-marker')
    if (!arrow) return { ok: false, reason: '第 ' + ${lineNumber} + ' 行没有折叠箭头' }
    arrow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return { ok: true }
  })()`
}

async function run() {
  mkdirSync(shotDir, { recursive: true })

  const window = new BrowserWindow({
    width: 900,
    height: 680,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(rendererIndex)
    await settle(2200)

    // ---- 0. 从真实入口进插件 ----
    const searched = await window.webContents.executeJavaScript(searchScript('json'))
    assert(searched.ok, '搜索框输入失败：' + (searched.reason || ''))
    await settle(500)
    const opened = await window.webContents.executeJavaScript(clickResultScript('JSON'))
    assert(opened.ok, '点 JSON 磁贴失败：' + (opened.reason || ''))
    await settle(1200)
    let state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('进入插件：', JSON.stringify({ hasWorkspace: state.hasWorkspace, hasEditor: state.hasEditor }))
    assert(state.hasWorkspace, '没进到 JSON 工具箱')
    assert(state.hasEditor, '编辑器没挂载：.json-editor-host 里没有 CodeMirror')

    // ---- 1. 不再有视图切换标签 ----
    const tabs = await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.json-view-switch .plugin-tool-tab')).map((t) => t.textContent.trim())`)
    assert(tabs.length === 0, '不该再有「文本 / 树形」切换，实际 ' + JSON.stringify(tabs))

    // ---- 1b. 动作全部收在顶部操作栏，且就是约定的那九个 ----
    const actions = await window.webContents.executeJavaScript(ACTION_LABELS_SCRIPT)
    console.log('操作栏：', JSON.stringify(actions))
    const expectedActions = ['格式化', '折叠全部', '展开全部', '去除注释', '压缩JSON并复制', '压缩转义JSON并复制', '转TS并复制', '校验', '清空']
    assert(
      JSON.stringify(actions) === JSON.stringify(expectedActions),
      '操作栏应当正好是 ' + JSON.stringify(expectedActions) + '，实际 ' + JSON.stringify(actions)
    )
    // 底部操作条已合并上去，不该再存在。
    const footerActions = await window.webContents.executeJavaScript(`document.querySelectorAll('.plugin-tool-actions .plugin-tool-button').length`)
    assert(footerActions === 0, '底部操作条应当已合并到操作栏，实际还有 ' + footerActions + ' 个按钮')

    // ---- 1c. 动作栏必须恒定一行：所有按钮的顶边一致，且容器不换行 ----
    const barLayout = await window.webContents.executeJavaScript(`(() => {
      const actions = document.querySelector('.json-toolbar-actions')
      const buttons = Array.from(actions.querySelectorAll('.plugin-tool-button'))
      return {
        // 每个按钮的顶边：去重后只剩一个值，才说明真在同一行里。
        distinctTops: Array.from(new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top)))).length,
        flexWrap: getComputedStyle(actions).flexWrap,
        // 装不下时靠横向滚动兜住，而不是折行。
        scrollable: getComputedStyle(actions).overflowX,
        groups: document.querySelectorAll('.json-action-group').length,
        buttonCount: buttons.length
      }
    })()`)
    console.log('动作栏布局：', JSON.stringify(barLayout))
    assert(barLayout.distinctTops === 1, '动作栏必须只有一行，实际按钮分布在 ' + barLayout.distinctTops + ' 行')
    assert(barLayout.flexWrap === 'nowrap', '动作栏不该允许换行，实际 flex-wrap: ' + barLayout.flexWrap)
    assert(barLayout.scrollable === 'auto', '动作栏应当靠横向滚动容纳溢出，实际 overflow-x: ' + barLayout.scrollable)
    assert(barLayout.buttonCount === expectedActions.length, '九个动作都该在栏里，实际 ' + barLayout.buttonCount)
    assert(barLayout.groups === 5, '动作应当分成 5 组（主操作 / 视图 / 清洗 / 导出 / 辅助），实际 ' + barLayout.groups)

    // ---- 2. 粘贴 JSON → 格式化：仍在同一视图，且已缩进 ----
    const seeded = await window.webContents.executeJavaScript(pasteScript(SAMPLE))
    assert(seeded.ok, '粘贴失败：' + (seeded.reason || ''))
    await settle(400)
    const formatted = await window.webContents.executeJavaScript(clickActionScript('格式化'))
    assert(formatted.ok, '点格式化失败：' + (formatted.reason || ''))
    await settle(700)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('格式化之后：', JSON.stringify({ lines: state.visibleLines, colors: state.tokenColors, foldMarkers: state.foldMarkers, lineNumbers: state.lineNumbers }))
    assert(state.docText.indexOf('\n  "name": "demo"') >= 0, '格式化没生效，文档不是缩进 JSON：' + JSON.stringify(state.docText.slice(0, 120)))
    assert(state.lineNumbers >= 9, '行号栏应当有 9 行以上，实际 ' + state.lineNumbers)
    assert(state.foldMarkers >= 4, '对象/数组行应当有折叠箭头，实际 ' + state.foldMarkers)
    // 键名 / 字符串 / 数字 / 布尔 / null 五种值类型各占一色，少于 4 色说明高亮没接上。
    assert(state.tokenColors.length >= 4, '语法着色应当区分多种值类型，实际只有 ' + JSON.stringify(state.tokenColors))
    // 箭头要够大且压在行中线上：这两条是用户直接看得见的，别退化成默认字形那种又小又歪。
    const arrow = state.arrowGeometry
    console.log('折叠箭头几何：', JSON.stringify(arrow))
    assert(arrow, '找不到折叠箭头，无法核对几何')
    assert(arrow.width >= 11 && arrow.height >= 11, '折叠箭头太小：' + JSON.stringify(arrow))
    assert(Math.abs(arrow.offsetFromRowCenter) <= 1, '折叠箭头没有垂直居中（相对行中心偏移过大）：' + JSON.stringify(arrow))
    await shoot(window, 'json-toolbox-editor')

    // ---- 3. 点第 1 行的箭头折叠根对象 ----
    const collapsedRoot = await window.webContents.executeJavaScript(clickFoldMarkerScript(1))
    assert(collapsedRoot.ok, '折叠根对象失败：' + (collapsedRoot.reason || ''))
    await settle(400)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('折叠根之后：', JSON.stringify({ visibleLines: state.visibleLines, placeholders: state.placeholders }))
    assert(state.visibleLines === 1, '折叠根之后应当只剩 1 行，实际 ' + state.visibleLines)
    assert(state.placeholders === 1, '折叠之后应当出现 1 个 … 占位符，实际 ' + state.placeholders)
    await shoot(window, 'json-toolbox-folded')

    // ---- 4. 再点一次展开回来 ----
    const expandedRoot = await window.webContents.executeJavaScript(clickFoldMarkerScript(1))
    assert(expandedRoot.ok, '展开根对象失败：' + (expandedRoot.reason || ''))
    await settle(400)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    assert(state.visibleLines > 1, '再点一次应当展开回多行，实际 ' + state.visibleLines)
    assert(state.placeholders === 0, '展开后不该再有占位符')

    // ---- 5. 折叠全部 / 展开全部 ----
    const collapsedAll = await window.webContents.executeJavaScript(clickActionScript('折叠全部'))
    assert(collapsedAll.ok, '点折叠全部失败：' + (collapsedAll.reason || ''))
    await settle(400)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('折叠全部之后：', JSON.stringify({ visibleLines: state.visibleLines, placeholders: state.placeholders }))
    assert(state.placeholders > 0, '折叠全部之后应当有占位符，实际 ' + state.placeholders)
    const expandedAll = await window.webContents.executeJavaScript(clickActionScript('展开全部'))
    assert(expandedAll.ok, '点展开全部失败：' + (expandedAll.reason || ''))
    await settle(400)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    assert(state.placeholders === 0, '展开全部之后不该再有占位符，实际 ' + state.placeholders)
    assert(state.visibleLines > 1, '展开全部之后应当回到多行，实际 ' + state.visibleLines)

    // ---- 5b. 快速连点箭头：既不能选中行号，也不能把点击吃掉 ----
    // 这里必须发真实鼠标事件（sendInputEvent）并递增 clickCount：element.click() 不会触发
    // 浏览器的多击选择逻辑，用它会漏掉这个 bug。曾经的现象是连点几次后整片行号被选蓝。
    const arrowPoint = await window.webContents.executeJavaScript(`(() => {
      const arrow = document.querySelector('.cm-foldGutter .json-fold-marker')
      if (!arrow) return null
      const box = arrow.getBoundingClientRect()
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }
    })()`)
    assert(arrowPoint, '找不到折叠箭头，无法测连点')
    const lineCount = () => window.webContents.executeJavaScript(`document.querySelectorAll('.json-editor-host .cm-line').length`)
    // 起点：上一步刚「展开全部」，应是多行。
    const beforeRapid = await lineCount()
    const toggles = []
    for (let clickCount = 1; clickCount <= 4; clickCount++) {
      window.webContents.sendInputEvent({ type: 'mouseDown', x: arrowPoint.x, y: arrowPoint.y, button: 'left', clickCount })
      window.webContents.sendInputEvent({ type: 'mouseUp', x: arrowPoint.x, y: arrowPoint.y, button: 'left', clickCount })
      await settle(140)
      toggles.push(await lineCount())
    }
    const selectionAfterRapid = await window.webContents.executeJavaScript(`String(window.getSelection())`)
    console.log('连点箭头：', JSON.stringify({ before: beforeRapid, after: toggles, selection: selectionAfterRapid.slice(0, 40) }))
    assert(selectionAfterRapid === '', '连点折叠箭头不该选中任何文本（行号栏必须 user-select: none），实际选中了 ' + JSON.stringify(selectionAfterRapid.slice(0, 60)))
    // 每次点击都该翻转折叠状态：行数应当逐次在「多行 / 1 行」之间交替。
    toggles.forEach((count, index) => {
      const expectedSingle = index % 2 === 0
      assert(
        expectedSingle ? count === 1 : count === beforeRapid,
        '第 ' + (index + 1) + ' 次连点没有正确切换折叠：期望 ' + (expectedSingle ? 1 : beforeRapid) + ' 行，实际 ' + count
      )
    })
    // 连点收尾在多行上（4 次，偶数），继续后面的用例。
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    assert(state.visibleLines === beforeRapid, '连点之后应当回到展开态，实际 ' + state.visibleLines)

    // ---- 5c. 去除注释：JSONC 文本能被救回合法 JSON ----
    const withComments = '{\n  // 字段说明\n  "name": "demo",\n  /* 块注释 */\n  "n": 1\n}'
    const commentSeeded = await window.webContents.executeJavaScript(pasteScript(withComments))
    assert(commentSeeded.ok, '粘贴带注释文本失败：' + (commentSeeded.reason || ''))
    await settle(400)
    const stripped = await window.webContents.executeJavaScript(clickActionScript('去除注释'))
    assert(stripped.ok, '点去除注释失败：' + (stripped.reason || ''))
    await settle(600)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('去除注释之后：', JSON.stringify({ doc: state.docText.slice(0, 60), status: state.status }))
    assert(state.docText.indexOf('//') < 0 && state.docText.indexOf('/*') < 0, '注释应当被去掉，实际 ' + JSON.stringify(state.docText))
    assert(state.docText.indexOf('"name": "demo"') >= 0, '去注释之后应当保留字段内容，实际 ' + JSON.stringify(state.docText))

    // ---- 5d. 三个「并复制」动作：交给剪贴板的文本正确，且不回填编辑区 ----
    // 不去读真剪贴板：Clipboard API 要求文档获得焦点，而这个窗口是 show: false，
    // writeText / readText 都会抛 "Document is not focused"。所以包裹 copyClipboard 记录入参，
    // 断言的是「组件把什么交给了剪贴板」——这正是本用例要盯的契约。
    const installClipboardSpy = () => window.webContents.executeJavaScript(`(() => {
      if (window.__copiedTexts) { window.__copiedTexts.length = 0; return { ok: true } }
      window.__copiedTexts = []
      const original = window.toolzen.copyClipboard
      window.toolzen.copyClipboard = async (text) => { window.__copiedTexts.push(text); void original; return true }
      return { ok: true }
    })()`)
    const readCopied = () => window.webContents.executeJavaScript(`window.__copiedTexts.slice()`)
    const spy = await installClipboardSpy()
    assert(spy.ok, '装剪贴板探针失败')

    // 重新灌一份含中文的样本，好让「压缩转义」有东西可转。
    const escapeSample = '{"名字":"工具","ok":true}'
    const escapeSeeded = await window.webContents.executeJavaScript(pasteScript(escapeSample))
    assert(escapeSeeded.ok, '粘贴转义样本失败：' + (escapeSeeded.reason || ''))
    await settle(500)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    const docBeforeCopies = state.docText

    // 压缩 JSON 并复制：交给剪贴板的是单行紧凑 JSON。
    const compressCopy = await window.webContents.executeJavaScript(clickActionScript('压缩JSON并复制'))
    assert(compressCopy.ok, '点压缩JSON并复制失败：' + (compressCopy.reason || ''))
    await settle(500)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    const copied = await readCopied()
    console.log('压缩并复制：', JSON.stringify({ status: state.status, copied }))
    assert(state.status.indexOf('已压缩并复制') >= 0, '状态栏应当报已压缩并复制，实际 ' + JSON.stringify(state.status))
    assert(copied.length === 1 && copied[0] === '{"名字":"工具","ok":true}', '应当把压缩后的 JSON 交给剪贴板，实际 ' + JSON.stringify(copied))
    // 压缩结果只进剪贴板，编辑区不动。
    assert(state.docText === docBeforeCopies, '压缩并复制不该回填编辑区，实际 ' + JSON.stringify(state.docText))

    // 压缩转义 JSON 并复制：非 ASCII 变成 \uXXXX。
    await installClipboardSpy()
    const escapedCopy = await window.webContents.executeJavaScript(clickActionScript('压缩转义JSON并复制'))
    assert(escapedCopy.ok, '点压缩转义JSON并复制失败：' + (escapedCopy.reason || ''))
    await settle(500)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    const escaped = await readCopied()
    console.log('压缩转义并复制：', JSON.stringify({ status: state.status, copied: escaped }))
    assert(state.status.indexOf('已压缩转义并复制') >= 0, '状态栏应当报已压缩转义并复制，实际 ' + JSON.stringify(state.status))
    assert(escaped.length === 1 && escaped[0] === '{"\\u540d\\u5b57":"\\u5de5\\u5177","ok":true}', '应当是转义后的纯 ASCII JSON，实际 ' + JSON.stringify(escaped))
    // 转义结果全 ASCII，且必须仍能解析回原值。
    assert(/^[\x00-\x7f]*$/.test(escaped[0]), '转义结果不该含非 ASCII 字符，实际 ' + JSON.stringify(escaped[0]))
    assert(JSON.stringify(JSON.parse(escaped[0])) === JSON.stringify({ 名字: '工具', ok: true }), '转义结果解析回来应当与原值一致')
    assert(state.docText === docBeforeCopies, '压缩转义并复制不该回填编辑区')

    // 转 TS 并复制：交给剪贴板的是 interface 声明。
    await installClipboardSpy()
    const tsCopy = await window.webContents.executeJavaScript(clickActionScript('转TS并复制'))
    assert(tsCopy.ok, '点转TS并复制失败：' + (tsCopy.reason || ''))
    await settle(500)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    const tsClip = (await readCopied())[0] || ''
    console.log('转TS并复制：', JSON.stringify({ status: state.status, copied: tsClip }))
    assert(state.status.indexOf('已复制 TypeScript 类型') >= 0, '状态栏应当报已复制 TS 类型，实际 ' + JSON.stringify(state.status))
    assert(tsClip.indexOf('export interface Root') === 0, '应当是 interface 声明，实际 ' + JSON.stringify(tsClip))
    assert(tsClip.indexOf('ok: boolean') >= 0, 'interface 应当含推导出的字段类型，实际 ' + JSON.stringify(tsClip))
    assert(state.docText === docBeforeCopies, '转TS并复制不该回填编辑区')

    // ---- 6. Ctrl+F 打开查找栏 ----
    // 前面的「并复制」用例把文档换成了转义样本，查找用例需要回原来那份含 needle 的数据。
    const reseed = await window.webContents.executeJavaScript(pasteScript(SAMPLE))
    assert(reseed.ok, '为查找用例重灌样本失败：' + (reseed.reason || ''))
    await settle(500)
    await window.webContents.executeJavaScript(pressScript('f', { ctrlKey: true }))
    await settle(400)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('Ctrl+F 之后：', JSON.stringify({ findOpen: state.findOpen, findFocused: state.findFocused }))
    assert(state.findOpen, 'Ctrl+F 应当打开查找栏')
    assert(state.findFocused, '打开后焦点应当在查找框里')

    // ---- 7. 搜深层命中项：就地高亮 ----
    const typed = await window.webContents.executeJavaScript(typeFindScript('needle'))
    assert(typed.ok, '查找框输入失败：' + (typed.reason || ''))
    await settle(500)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('搜 needle：', JSON.stringify({ count: state.findCount, marks: state.matchMarks, active: state.activeMarks }))
    assert(state.findCount === '1/1', '计数应当是 1/1，实际 ' + JSON.stringify(state.findCount))
    assert(state.matchMarks + state.activeMarks === 1, '应当有 1 处命中高亮，实际 ' + JSON.stringify({ hit: state.matchMarks, active: state.activeMarks }))
    await shoot(window, 'json-toolbox-find')

    // ---- 8. Enter 在多个命中之间切换 ----
    await window.webContents.executeJavaScript(typeFindScript('e'))
    await settle(400)
    const multi = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('搜 e（多命中）：', JSON.stringify({ count: multi.findCount, marks: multi.matchMarks }))
    assert(multi.matchMarks + multi.activeMarks > 1, '搜「e」应当有多个命中，实际 ' + JSON.stringify({ hit: multi.matchMarks, active: multi.activeMarks }))
    await window.webContents.executeJavaScript(pressScript('Enter'))
    await settle(300)
    const afterEnter = await window.webContents.executeJavaScript(STATE_SCRIPT)
    assert(afterEnter.findCount !== multi.findCount, 'Enter 应当切到下一个命中（计数应当变化）：' + JSON.stringify({ before: multi.findCount, after: afterEnter.findCount }))
    await window.webContents.executeJavaScript(pressScript('Enter', { shiftKey: true }))
    await settle(300)
    const afterShift = await window.webContents.executeJavaScript(STATE_SCRIPT)
    assert(afterShift.findCount === multi.findCount, 'Shift+Enter 应当退回上一个命中：' + JSON.stringify({ want: multi.findCount, got: afterShift.findCount }))

    // ---- 9. Esc 只关查找栏，不能把插件视图关掉（宿主会抢 Escape） ----
    await window.webContents.executeJavaScript(pressScript('Escape'))
    await settle(500)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('Esc 之后：', JSON.stringify({ findOpen: state.findOpen, inPlugin: state.inPluginView, viewClass: state.viewClass }))
    assert(!state.findOpen, 'Esc 应当关掉查找栏')
    assert(state.inPluginView, 'Esc 不该把插件视图也关掉（宿主全局 keydown 会抢 Escape，查找栏必须在捕获阶段拦下）')
    assert(state.viewClass.indexOf('plugin-active') >= 0, '工作区应当仍处于插件态，实际 ' + JSON.stringify(state.viewClass))

    // ---- 10. 粘贴合法 JSON 会被自动格式化，且改动同步到状态栏 ----
    const edited = await window.webContents.executeJavaScript(pasteScript('{"edited":1}'))
    assert(edited.ok, '粘贴新内容失败：' + (edited.reason || ''))
    await settle(400)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('粘贴新内容之后：', JSON.stringify({ doc: state.docText, stats: state.stats, status: state.status }))
    // 粘贴的是一行紧凑 JSON，插件会自动格式化，所以是 3 行——这同时证明粘贴转换接在了编辑器上。
    assert(state.docText === '{\n  "edited": 1\n}', '粘贴的 JSON 应当被自动格式化，实际 ' + JSON.stringify(state.docText))
    // 内容统计（操作栏右侧）应当反映新的行数。
    assert(state.stats.indexOf('3 行') === 0, '内容统计应当反映 3 行，实际 ' + JSON.stringify(state.stats))

    // ---- 11. 非法 JSON 下编辑器照样可用（不再有「退回文本视图」这回事） ----
    // 非 JSON、非 URL Params 的粘贴不会被组件接管，走 CodeMirror 的默认插入——
    // 用 Ctrl+A 走编辑器自己的全选，粘贴才是整体替换。
    const invalid = await window.webContents.executeJavaScript(`(() => {
      const content = document.querySelector('.json-editor-host .cm-content')
      if (!content) return { ok: false, reason: '找不到编辑器内容区' }
      content.focus()
      content.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }))
      const data = new DataTransfer()
      data.setData('text/plain', '{ not json')
      content.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      return { ok: true }
    })()`)
    assert(invalid.ok, '粘贴非法内容失败：' + (invalid.reason || ''))
    await settle(500)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('非法内容之后：', JSON.stringify({ doc: state.docText, hasEditor: state.hasEditor }))
    assert(state.hasEditor, '非法 JSON 下编辑器不该消失')
    assert(state.docText.indexOf('{ not json') >= 0, '非法内容应当留在编辑器里，实际 ' + JSON.stringify(state.docText))

    console.log('\nsmoke-json-toolbox: ok')
  } finally {
    window.destroy()
    app.quit()
  }
}

// GPU 进程在部分机器上会反复退出，取证窗口不在乎渲染性能，直接走软件合成。
app.disableHardwareAcceleration()

app.whenReady().then(() => {
  run().catch((error) => {
    console.error(error)
    process.exitCode = 1
    app.quit()
  })
})
