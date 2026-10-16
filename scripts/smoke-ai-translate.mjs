/**
 * AI 翻译内置插件的渲染层烟测（不启动主进程，跑构建产物 + browserMock）。
 *
 * 这个插件的核心契约是**客户端不认识上游**：地址与密钥只在服务端，客户端拿到的配置里
 * 不含它们、界面上也没有任何可以填它们的入口。所以这个文件里最重要的一段是第 2 节——
 * 直接对着 DOM 与配置对象断言「没有这些东西」，而不是只看翻译能不能跑通。
 *
 * 翻译本身在预览模式由 browserMock 推一段假流（见 browserMock 的 startTranslateStream），
 * 所以逐字出译文、复制译文这些交互都能真验到。
 *
 * 跑法：pnpm run smoke:ai-translate
 */
import { app, BrowserWindow } from 'electron'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-ai-translate-')))

/** 断言。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 把当前窗口拍下来，供肉眼看形态。 */
async function shoot(window, name) {
  mkdirSync(shotDir, { recursive: true })
  const image = await window.webContents.capturePage()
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

/** 把文本灌进原文框（走原生 setter + input 事件，Vue 才收得到）。 */
function seedScript(text) {
  return `(() => {
    const area = document.querySelector('.at-input')
    if (!area) return { ok: false, reason: '找不到原文框' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(area, ${JSON.stringify(text)})
    area.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true }
  })()`
}

/** 点状态条上文案命中的按钮（重新翻译 / 复制译文 / 停止）。 */
function clickActionScript(label) {
  return `(() => {
    const buttons = Array.from(document.querySelectorAll('.at-actions button'))
    const target = buttons.find((item) => (item.textContent || '').trim() === ${JSON.stringify(label)})
    if (!target) return { ok: false, reason: '找不到按钮 ' + ${JSON.stringify(label)} + '：' + JSON.stringify(buttons.map((item) => (item.textContent || '').trim())) }
    target.click()
    return { ok: true }
  })()`
}

/** 插件形态快照。 */
const STATE_SCRIPT = `(() => {
  const workspace = document.querySelector('.at-workspace')
  const output = document.querySelector('.at-output')
  return {
    hasWorkspace: Boolean(workspace),
    hasSourcePane: Boolean(document.querySelector('.at-input')),
    hasOutputPane: Boolean(output),
    // 语言下拉：源语言在前、目标语言在后。
    selects: Array.from(document.querySelectorAll('.at-select')).map((item) => item.value),
    selectOptionCounts: Array.from(document.querySelectorAll('.at-select')).map((item) => item.options.length),
    targetText: output ? (output.textContent || '').trim() : '',
    model: (document.querySelector('.at-model') || {}).textContent || '',
    quota: (document.querySelector('.at-quota') || {}).textContent || '',
    status: (document.querySelector('.at-status') || {}).textContent || '',
    statusDot: (document.querySelector('.at-dot') || {}).className || '',
    actions: Array.from(document.querySelectorAll('.at-actions button')).map((item) => (item.textContent || '').trim()),
    inPluginView: Boolean(document.querySelector('.at-workspace')),
    viewClass: (document.querySelector('.workspace') || {}).className || ''
  }
})()`

async function run() {
  const window = new BrowserWindow({
    width: 1000,
    height: 700,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(rendererIndex)
    await settle(2200)

    // ---- 1. 从真实入口进插件 ----
    const searched = await window.webContents.executeJavaScript(searchScript('翻译'))
    assert(searched.ok, '搜索框输入失败：' + (searched.reason || ''))
    await settle(500)
    const opened = await window.webContents.executeJavaScript(clickResultScript('AI翻译'))
    assert(opened.ok, '点「AI翻译」磁贴失败：' + (opened.reason || ''))
    await settle(1200)
    let state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('进入插件：', JSON.stringify({ hasWorkspace: state.hasWorkspace, selects: state.selects, model: state.model, quota: state.quota }))
    assert(state.hasWorkspace, '没进到 AI翻译 插件')
    assert(state.hasSourcePane && state.hasOutputPane, '原文框或译文区缺失')
    // 名称与图标：名字是不带空格的「AI翻译」；图标是随客户端交付的 PNG，不是烘焙的字符底图
    // （DESIGNED_GLYPHS 那条手绘兜底路径不该再被走到）。
    const branding = await window.webContents.executeJavaScript(`(() => {
      const title = document.querySelector('.plugin-frame-title')
      const icon = document.querySelector('.plugin-frame-icon')
      return { title: title ? title.textContent.trim() : '', src: icon ? icon.getAttribute('src') : '' }
    })()`)
    console.log('名称与图标：', JSON.stringify({ title: branding.title, srcKind: branding.src.slice(0, 24) }))
    assert(branding.title === 'AI翻译', '标题栏名称应当是「AI翻译」，实际 ' + JSON.stringify(branding.title))
    assert(branding.src.indexOf('data:image/svg+xml') !== 0, '图标应当用随客户端交付的 PNG，实际是烘焙的 SVG：' + branding.src.slice(0, 60))
    assert(branding.src.length > 0, '标题栏没有渲染图标')
    assert(state.selects.length === 2, '应当有源语言与目标语言两个下拉，实际 ' + JSON.stringify(state.selects))
    assert(state.selects[0] === 'auto' && state.selects[1] === 'zh', '默认方向应当是自动检测 → 简体中文，实际 ' + JSON.stringify(state.selects))
    assert(state.selectOptionCounts[0] === 11 && state.selectOptionCounts[1] === 10, '语言项数不对（源 11 / 目标 10），实际 ' + JSON.stringify(state.selectOptionCounts))
    // 模型名由服务端下发，界面上只展示，不可选。
    assert(state.model === 'preview-translate', '应当展示服务端下发的模型名，实际 ' + JSON.stringify(state.model))
    assert(state.quota.indexOf('今日剩余') === 0, '应当显示插件额度剩余次数，实际 ' + JSON.stringify(state.quota))

    // ---- 2. 客户端不暴露上游：配置里没有地址与密钥，界面上也没有能填它们的入口 ----
    const exposure = await window.webContents.executeJavaScript(`(async () => {
      const config = await window.toolzen.getTranslateConfig()
      // 配置对象的全部键。
      const keys = Object.keys(config || {})
      // 整个插件 DOM 里的输入框：只该有原文框与（折叠的）提示词框，不该出现密钥类字段。
      const inputs = Array.from(document.querySelectorAll('.at-workspace input, .at-workspace textarea'))
        .map((item) => ({ tag: item.tagName.toLowerCase(), type: item.type || '', placeholder: item.placeholder || '' }))
      // 页面上出现过的敏感字样。
      const html = (document.querySelector('.at-workspace') || {}).innerHTML || ''
      const suspicious = ['apiKey', 'api-key', 'apikey', 'baseUrl', 'base-url', 'Authorization', 'Bearer', 'sk-', 'bigmodel']
        .filter((word) => html.indexOf(word) >= 0)
      return { keys, inputs, suspicious }
    })()`)
    console.log('暴露面检查：', JSON.stringify(exposure))
    assert(!exposure.keys.some((key) => /key|url|secret|token/i.test(key)), '配置对象不该含地址或密钥字段，实际键：' + JSON.stringify(exposure.keys))
    assert(exposure.suspicious.length === 0, '插件 DOM 里出现了上游相关字样：' + JSON.stringify(exposure.suspicious))
    // 输入框只应有「原文」与「自定义提示词」两种用途。
    assert(exposure.inputs.length <= 2, '不该有额外的配置输入框，实际 ' + JSON.stringify(exposure.inputs))
    assert(!exposure.inputs.some((item) => item.type === 'password'), '不该有密钥输入框，实际 ' + JSON.stringify(exposure.inputs))

    // ---- 3. 填原文 → 重新翻译 → 逐字出译文 ----
    const seeded = await window.webContents.executeJavaScript(seedScript('Hello, world. This is a translation test.'))
    assert(seeded.ok, '灌原文失败：' + (seeded.reason || ''))
    await settle(300)

    const started = await window.webContents.executeJavaScript(clickActionScript('重新翻译'))
    assert(started.ok, '点重新翻译失败：' + (started.reason || ''))
    // 假流按 40ms 一个字推，先确认中途确实处于「正在翻译」且有部分译文。
    await settle(700)
    const midway = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('翻译中：', JSON.stringify({ status: midway.status, targetLength: midway.targetText.length, dot: midway.statusDot }))
    assert(midway.targetText.length > 0, '翻译过程中就该逐字出现译文，实际为空')
    assert(midway.status.indexOf('正在翻译') >= 0, '状态应当显示正在翻译，实际 ' + JSON.stringify(midway.status))
    assert(midway.actions.indexOf('停止') >= 0, '正在翻译时应当出现「停止」按钮，实际 ' + JSON.stringify(midway.actions))

    // 等假流推完。
    await settle(4000)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('翻译完成：', JSON.stringify({ status: state.status, target: state.targetText.slice(0, 40) }))
    assert(state.targetText === 'This is a preview translation. 真实译文由服务端代调上游模型返回。', '译文与假流推的内容不一致，实际 ' + JSON.stringify(state.targetText))
    assert(state.status.indexOf('完成') >= 0, '状态应当显示完成，实际 ' + JSON.stringify(state.status))
    assert(state.actions.indexOf('复制译文') >= 0, '完成时应当出现「复制译文」按钮，实际 ' + JSON.stringify(state.actions))
    await shoot(window, 'ai-translate-done')

    // ---- 4. 复制译文真的把译文交给了剪贴板 ----
    // 不去读真剪贴板：Clipboard API 要求文档获得焦点，而这个窗口是 show: false。
    // 包裹 copyClipboard 记录入参，断言的就是「插件把什么交给了剪贴板」这条契约。
    const copied = await window.webContents.executeJavaScript(`(async () => {
      window.__copied = []
      const original = window.toolzen.copyClipboard
      window.toolzen.copyClipboard = async (text) => { window.__copied.push(text); void original; return true }
      const button = Array.from(document.querySelectorAll('.at-actions button')).find((item) => (item.textContent || '').trim() === '复制译文')
      button.click()
      await new Promise((done) => setTimeout(done, 300))
      return window.__copied.slice()
    })()`)
    console.log('复制译文：', JSON.stringify(copied))
    assert(copied.length === 1, '应当把译文交给剪贴板一次，实际 ' + JSON.stringify(copied))
    assert(copied[0].indexOf('preview translation') >= 0, '交给剪贴板的应当是译文，实际 ' + JSON.stringify(copied[0]))

    // ---- 5. 交换方向：目标语言与源语言对调 ----
    const swapped = await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('.at-langs .at-icon-btn')
      if (!button) return { ok: false, reason: '找不到交换按钮' }
      button.click()
      return { ok: true }
    })()`)
    assert(swapped.ok, '交换方向失败：' + (swapped.reason || ''))
    await settle(400)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('交换方向后：', JSON.stringify({ selects: state.selects }))
    assert(state.selects[0] === 'zh' && state.selects[1] === 'en', '交换后应当是简体中文 → English，实际 ' + JSON.stringify(state.selects))

    // ---- 6. 自定义提示词面板可开合，且不引入任何上游配置项 ----
    const promptOpened = await window.webContents.executeJavaScript(`(() => {
      const buttons = Array.from(document.querySelectorAll('.at-meta .at-icon-btn'))
      if (!buttons.length) return { ok: false, reason: '找不到提示词按钮' }
      buttons[buttons.length - 1].click()
      return { ok: true }
    })()`)
    assert(promptOpened.ok, '打开提示词面板失败：' + (promptOpened.reason || ''))
    await settle(300)
    const prompt = await window.webContents.executeJavaScript(`(() => {
      const area = document.querySelector('.at-prompt textarea')
      return { present: Boolean(area), placeholder: area ? area.placeholder : '' }
    })()`)
    console.log('提示词面板：', JSON.stringify(prompt))
    assert(prompt.present, '提示词面板应当展开出一个文本域')
    await shoot(window, 'ai-translate-prompt')

    console.log('\nsmoke-ai-translate: ok')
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
