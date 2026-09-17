/**
 * 主窗体「复制图片后唤出」的加载提示与退格移除冒烟。
 *
 * 验两件事：
 * 1. 主进程读到剪贴板图片之前会先推一条 pending，搜索框立刻亮出「正在读取图片...」；
 *    图到了换成缩略图，没图可读（或与上一张相同）时由 empty 把加载态收掉。
 * 2. 搜索框里挂着图片候选时，退格能移除它——但只在「焦点在搜索框里且搜索框为空」时生效，
 *    有文字时退格必须还是删字。
 *
 * App.vue 是在挂载时订阅这条事件的，脚本事后补 window.toolzen 已经晚了，所以在构建产物的
 * index.html 上另存一份、在模块脚本之前插一段钩子，把订阅换成脚本能触发的登记表。
 * 这只改 out/ 里的产物，不碰产线代码。
 *
 * 跑法：pnpm run smoke:clipboard-hint
 */
import { app, BrowserWindow } from 'electron'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const rendererDir = resolve(process.cwd(), 'desktop-client', 'out', 'renderer')
// 构建产物目录。
const rendererIndex = resolve(rendererDir, 'index.html')
// 构建产物入口。
const hookedIndex = resolve(rendererDir, 'smoke-clipboard-hint.html')
// 带冒烟钩子的入口副本（写在产物目录里，相对资源路径才解析得到）。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。
// 一次性 profile：Electron 的 localStorage 落在 userData 里，免得上一轮种的数据渗进来。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-clipboard-hint-')))

/** 1×1 透明 PNG，冒充「读到的剪贴板图片」。 */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
/** 派发给页面的图片候选：与主进程推过来的同形（data URL）。 */
const CANDIDATE_DATA_URL = 'data:image/png;base64,' + PNG_BASE64
/** 写进搜索框的文字，用来验「有字时退格不吞图片」。 */
const KEYWORD_TEXT = '冒烟关键词'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 把当前窗口拍下来，供肉眼核对。 */
async function shoot(window, name) {
  const image = await window.webContents.capturePage()
  // 当前窗口的截图。
  const file = resolve(shotDir, name + '.png')
  writeFileSync(file, image.toPNG())
  console.log('已写出', file)
}

/**
 * 在模块脚本之前接管的 window.toolzen 赋值。
 *
 * 只替换剪贴板图片那两条订阅，其余方法原样透传；__fireImageCandidate / __fireImageState
 * 供脚本模拟主进程推候选与推状态，走的就是 App.vue 真实注册的那两个回调。
 */
const HOOK_SCRIPT = `<script>
  (function () {
    var real = null
    var stateListeners = []
    var candidateListeners = []
    Object.defineProperty(window, 'toolzen', {
      configurable: true,
      get: function () { return real },
      set: function (value) {
        real = value
        if (value && typeof value === 'object') {
          value.onShortcutClipboardImageState = function (callback) {
            stateListeners.push(callback)
            return function () { stateListeners = stateListeners.filter(function (item) { return item !== callback }) }
          }
          value.onShortcutClipboardImageCandidate = function (callback) {
            candidateListeners.push(callback)
            return function () { candidateListeners = candidateListeners.filter(function (item) { return item !== callback }) }
          }
        }
        window.__imageStateListeners = function () { return stateListeners.length }
        window.__imageCandidateListeners = function () { return candidateListeners.length }
        window.__fireImageState = function (phase) {
          stateListeners.slice().forEach(function (callback) { callback(phase) })
        }
        window.__fireImageCandidate = function (dataUrl) {
          candidateListeners.slice().forEach(function (callback) { callback(dataUrl) })
        }
      }
    })
  })()
</script>
`

/** 把钩子插到构建产物入口的模块脚本之前。 */
function writeHookedIndex() {
  const html = readFileSync(rendererIndex, 'utf-8')
  // 产物入口原文。
  const anchor = '<script type="module"'
  if (!html.includes(anchor)) throw new Error('产物入口里找不到模块脚本，钩子插不进去')
  writeFileSync(hookedIndex, html.replace(anchor, HOOK_SCRIPT + anchor))
}

/**
 * 种一个带 image 剪贴板规则的插件。
 *
 * browserMock 默认装的悬浮图片没有 clipboardRules（官方规则表里只有 json_toolbox），
 * 而搜索框的图片候选只对「声明了 image 规则或 img 指令的插件」可见，所以这里补一个。
 */
function buildSetupScript() {
  return `(() => {
    const store = JSON.parse(localStorage.getItem('toolzen-browser-data') || '{}')
    // 必须带登录态：未登录时渲染层与 browserMock 都会把非内置插件清掉（只留官方内置），
    // 种进去的本地插件会被丢掉，图片候选就永远没有能处理它的插件。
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
    const plugins = (store.plugins || []).filter((item) => item.code !== 'smoke_image_rule')
    plugins.push({
      id: 9901,
      name: '冒烟图片规则',
      code: 'smoke_image_rule',
      description: '冒烟用：声明剪贴板图片规则',
      keywords: ['冒烟'],
      enabled: true,
      pluginType: 'local',
      icon: '🖼️',
      tone: 'amber',
      version: '1.0.0',
      author: 'smoke',
      permissions: ['clipboard:read'],
      clipboardRules: [{ name: '剪贴板图片', pattern: '剪贴板中的图片内容', example: '截图后唤出主窗口', action: '悬浮显示图片', matchType: 'image' }]
    })
    store.plugins = plugins
    localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
    return true
  })()`
}

/** 当前搜索框与图片候选的状态。 */
const MEASURE_SCRIPT = `(() => {
  const chip = document.querySelector('.search-image-chip')
  const thumb = document.querySelector('.search-image-chip-thumb')
  const input = document.querySelector('.search-box input')
  const field = document.querySelector('.search-field')
  const box = document.querySelector('.search-box')
  return {
    listeners: window.__imageStateListeners ? window.__imageStateListeners() : -1,
    candidateListeners: window.__imageCandidateListeners ? window.__imageCandidateListeners() : -1,
    hasChip: Boolean(chip),
    loading: Boolean(chip && chip.classList.contains('is-loading')),
    spinner: Boolean(document.querySelector('.search-image-loading-indicator')),
    ariaBusy: field ? field.getAttribute('aria-busy') : null,
    placeholder: input ? input.placeholder : '',
    keyword: input ? input.value : '',
    inputFocused: Boolean(input) && document.activeElement === input,
    thumbSrc: thumb ? (thumb.getAttribute('src') || '') : '',
    dismissVisible: Boolean(document.querySelector('.search-image-chip-dismiss')),
    boxMarked: Boolean(box && box.classList.contains('has-image-candidate'))
  }
})()`

/** 诊断：看看渲染层到底认了哪些插件、其中哪些声明了 image 规则。 */
const PLUGIN_DIAG_SCRIPT = `(async () => {
  const api = window.toolzen
  const raw = JSON.parse(localStorage.getItem('toolzen-browser-data') || '{}')
  const stored = (raw.plugins || []).filter((item) => item.code === 'smoke_image_rule')
  if (!api || !api.getData) return { ok: false, reason: '没有 getData', stored }
  const data = await api.getData()
  const plugins = data.plugins || []
  return {
    ok: true,
    stored: stored.map((item) => ({ code: item.code, enabled: item.enabled, type: item.pluginType, rules: (item.clipboardRules || []).length })),
    total: plugins.length,
    imageRulePlugins: plugins
      .filter((item) => (item.clipboardRules || []).some((rule) => rule.matchType === 'image'))
      .map((item) => ({ code: item.code, enabled: item.enabled, type: item.pluginType })),
    codes: plugins.map((item) => item.code)
  }
})()`

/** 模拟主进程推一条剪贴板图片读取状态。 */
function fireStateScript(phase) {
  return `(() => {
    if (!window.__fireImageState) return { ok: false, reason: '钩子没装上' }
    window.__fireImageState(${JSON.stringify(phase)})
    return { ok: true }
  })()`
}

/** 模拟主进程推一张剪贴板图片候选。 */
function fireCandidateScript(dataUrl) {
  return `(() => {
    if (!window.__fireImageCandidate) return { ok: false, reason: '钩子没装上' }
    window.__fireImageCandidate(${JSON.stringify(dataUrl)})
    return { ok: true }
  })()`
}

async function run() {
  mkdirSync(shotDir, { recursive: true })
  writeHookedIndex()
  const window = new BrowserWindow({
    width: 900,
    height: 720,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(hookedIndex)
    await settle(1200)
    // 先种数据再整体重载：browserMock 在模块初始化时读一次 localStorage。
    await window.webContents.executeJavaScript(buildSetupScript())
    window.reload()
    await settle(2000)

    // ---- 1. App 挂载时订阅上了状态事件 ----
    const mounted = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    console.log('挂载后：', JSON.stringify(mounted))
    const diag = await window.webContents.executeJavaScript(PLUGIN_DIAG_SCRIPT)
    console.log('插件诊断：', JSON.stringify(diag))
    assert(mounted.listeners === 1, 'App.vue 没有订阅剪贴板图片状态事件，订阅数 ' + mounted.listeners)
    assert(mounted.candidateListeners === 1, 'App.vue 没有订阅剪贴板图片候选事件，订阅数 ' + mounted.candidateListeners)
    assert(diag.imageRulePlugins && diag.imageRulePlugins.length > 0, '没有声明 image 规则的插件，图片候选这条链路整条都不可用：' + JSON.stringify(diag))

    // ---- 2. 主进程说「开始读了」：立刻要有加载提示 ----
    const pending = await window.webContents.executeJavaScript(fireStateScript('pending'))
    assert(pending.ok, '推 pending 失败：' + (pending.reason || ''))
    await settle(300)
    const loading = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    console.log('读到 pending：', JSON.stringify(loading))
    assert(loading.hasChip, 'pending 之后搜索框里应当挂出图片挂件')
    assert(loading.loading, 'pending 之后挂件应当处于加载态')
    assert(loading.spinner, 'pending 之后应当出现转圈指示')
    assert(loading.ariaBusy === 'true', 'pending 之后搜索框应当标记 aria-busy=true，实际 ' + JSON.stringify(loading.ariaBusy))
    assert(loading.placeholder === '正在读取图片...', 'pending 之后占位文案应当是加载提示，实际 ' + JSON.stringify(loading.placeholder))
    assert(loading.boxMarked, 'pending 之后搜索框应当带上图片态')
    await shoot(window, 'clipboard-image-loading')

    // ---- 3. 图到了：换成缩略图，加载态收掉，出现移除键 ----
    const candidate = await window.webContents.executeJavaScript(fireCandidateScript(CANDIDATE_DATA_URL))
    assert(candidate.ok, '推图片候选失败：' + (candidate.reason || ''))
    const ready = await (async () => {
      const deadline = Date.now() + 6000
      // 缩略图解码完成前 loading 仍为真，等它落地。
      let last = null
      while (Date.now() < deadline) {
        last = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
        if (last.thumbSrc.startsWith('data:image/') && !last.loading) return last
        await settle(150)
      }
      return last
    })()
    console.log('图片就位：', JSON.stringify(ready))
    assert(ready.thumbSrc.startsWith('data:image/'), '缩略图没挂上，实际 ' + JSON.stringify(ready.thumbSrc))
    assert(!ready.loading && !ready.spinner, '缩略图就位后不该还留着加载态')
    assert(ready.dismissVisible, '缩略图就位后应当出现移除键')
    assert(ready.inputFocused, '图片候选就位后焦点应当在搜索框里，退格才谈得上')
    await shoot(window, 'clipboard-image-ready')

    // ---- 4. 搜索框空着按退格：图片候选被移除 ----
    const backspace = await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('.search-box input')
      if (!input) return { ok: false, reason: '找不到搜索框' }
      input.focus()
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
      return { ok: true, keyword: input.value }
    })()`)
    assert(backspace.ok, '退格派发失败：' + (backspace.reason || ''))
    await settle(300)
    const removed = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    console.log('空框退格后：', JSON.stringify(removed))
    assert(!removed.hasChip, '空搜索框按退格应当移除图片候选')
    assert(!removed.boxMarked, '移除之后搜索框不该还挂着图片态')
    assert(removed.keyword === '', '移除图片不该改动搜索框文字')
    await shoot(window, 'clipboard-image-removed')

    // ---- 5. 搜索框里有字时按退格：只删字，不能顺手把图片吞掉 ----
    await window.webContents.executeJavaScript(fireCandidateScript(CANDIDATE_DATA_URL))
    await settle(600)
    await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('.search-box input')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, ${JSON.stringify(KEYWORD_TEXT)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.focus()
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
      return true
    })()`)
    await settle(300)
    const withText = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    console.log('有字退格后：', JSON.stringify({ hasChip: withText.hasChip, keyword: withText.keyword }))
    assert(withText.hasChip, '搜索框里有字时按退格不该移除图片候选（那是删字的手势）')
    assert(withText.keyword === KEYWORD_TEXT, '有字时退格应当留给搜索框自己处理，实际文字 ' + JSON.stringify(withText.keyword))

    // ---- 6. Esc 仍然能移除（老手势不能因为加退格而坏掉） ----
    await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('.search-box input')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      input.blur()
      return true
    })()`)
    await settle(250)
    const escaped = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    assert(!escaped.hasChip, 'Esc 仍然应当能移除图片候选')

    // ---- 7. 这轮没图可读：pending 之后补一条 empty，加载态必须收掉 ----
    await window.webContents.executeJavaScript(fireStateScript('pending'))
    await settle(250)
    const pendingAgain = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    assert(pendingAgain.loading, '清掉候选之后再推 pending，应当重新亮起加载态')
    await window.webContents.executeJavaScript(fireStateScript('empty'))
    await settle(250)
    const emptied = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    console.log('empty 之后：', JSON.stringify({ hasChip: emptied.hasChip, loading: emptied.loading }))
    assert(!emptied.loading && !emptied.spinner, 'empty 之后加载态必须收掉，否则会一直转圈')
    assert(!emptied.hasChip, 'empty 之后不该留着一个空挂件')

    console.log('\nsmoke-clipboard-hint: ok')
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
