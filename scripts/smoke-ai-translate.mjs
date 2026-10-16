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
    // **刻意不 trim**：译文前导空行是这个用例要盯的东西，这里 trim 掉就永远验不出来了。
    targetText: output ? (output.textContent || '') : '',
    sourceText: (document.querySelector('.at-input') || {}).value || '',
    quota: (document.querySelector('.at-quota') || {}).textContent || '',
    // 界面上不该有模型名，也不该有提示词入口；这两样都是「不给用户看 / 不给用户改」的。
    modelEl: Boolean(document.querySelector('.at-model')),
    promptEl: Boolean(document.querySelector('.at-prompt')),
    promptButtons: Array.from(document.querySelectorAll('.at-icon-btn')).filter((item) => (item.textContent || '').indexOf('✎') >= 0).length,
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

    // ---- 0. 搜索框里输入外文就匹配出 AI翻译 ----
    // 规则：不含中日韩字符、且含字母的文本算「外文」。中文、纯数字不该命中；
    // JSON 与网址也不该命中——它们有更专门的入口，翻译不去抢。
    const tilesScript = `Array.from(document.querySelectorAll('.icon-result-grid .icon-result-tile')).map((item) => (item.textContent || '').trim())`
    const searchAndReadTiles = async (text) => {
      const typed = await window.webContents.executeJavaScript(searchScript(text))
      assert(typed.ok, '搜索框输入失败：' + (typed.reason || ''))
      await settle(500)
      const tiles = await window.webContents.executeJavaScript(tilesScript)
      return { tiles, hitTranslate: tiles.some((title) => title.indexOf('AI翻译') >= 0) }
    }

    // 按名字仍然能搜到（这条走插件自身的 name/cmds 匹配，与本规则无关，一起钉住）。
    const byName = await searchAndReadTiles('翻译')
    assert(byName.hitTranslate, '按名字「翻译」应当能搜到 AI翻译，实际结果：' + JSON.stringify(byName.tiles))

    for (const text of ['hello world', 'Command failed with exit code', 'Привет мир']) {
      const matched = await searchAndReadTiles(text)
      console.log('输入外文「' + text + '」：', JSON.stringify({ hit: matched.hitTranslate, tiles: matched.tiles.slice(0, 3) }))
      assert(matched.hitTranslate, '输入外文「' + text + '」应当匹配出 AI翻译，实际结果：' + JSON.stringify(matched.tiles))
    }
    await shoot(window, 'ai-translate-search-match')

    for (const [text, why] of [['你好世界', '中文'], ['12345678', '纯数字'], ['2026-10-16', '无字母的日期'], ['{"a":1}', 'JSON'], ['https://toolzen.top', '网址']]) {
      const matched = await searchAndReadTiles(text)
      console.log('输入' + why + '「' + text + '」：', JSON.stringify({ hit: matched.hitTranslate, tiles: matched.tiles.slice(0, 3) }))
      assert(!matched.hitTranslate, '输入' + why + '「' + text + '」不该匹配出 AI翻译，实际结果：' + JSON.stringify(matched.tiles))
    }
    // JSON 要让位得干净：JSON 工具箱自己那张卡得照常出现。
    const jsonInput = await searchAndReadTiles('{"a":1}')
    assert(jsonInput.tiles.some((title) => title.indexOf('JSON') >= 0), 'JSON 输入应当仍由 JSON 工具箱接手，实际结果：' + JSON.stringify(jsonInput.tiles))

    // ---- 1. 点外文那张卡片进插件：原文要一起带过去 ----
    const seedFromSearch = 'Command failed with exit code'
    // 用户实际会输入的那段外文。
    await searchAndReadTiles(seedFromSearch)
    const opened = await window.webContents.executeJavaScript(clickResultScript('AI翻译'))
    assert(opened.ok, '点「AI翻译」磁贴失败：' + (opened.reason || ''))
    await settle(1400)
    let state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('进入插件：', JSON.stringify({ hasWorkspace: state.hasWorkspace, selects: state.selects, quota: state.quota, source: state.sourceText }))
    assert(state.hasWorkspace, '没进到 AI翻译 插件')
    assert(state.sourceText === seedFromSearch, '搜索框里那段外文应当被带进插件的原文框，实际 ' + JSON.stringify(state.sourceText))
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
    // 用的是哪个模型不告诉用户：界面上既没有模型名，也不该有可改提示词的入口。
    assert(!state.modelEl, '界面上不该出现模型名')
    assert(!state.promptEl, '不该有自定义提示词面板')
    assert(state.promptButtons === 0, '不该有打开提示词面板的按钮，实际 ' + state.promptButtons + ' 个')
    assert(state.quota.indexOf('今日剩余') === 0, '应当显示插件额度剩余次数，实际 ' + JSON.stringify(state.quota))

    // ---- 2. 客户端不暴露上游：配置里没有地址、密钥与模型名，界面上也没有能填它们的入口 ----
    const exposure = await window.webContents.executeJavaScript(`(async () => {
      const config = await window.toolzen.getTranslateConfig()
      // 配置对象的全部键。
      const keys = Object.keys(config || {})
      // 整个插件 DOM 里的输入框：只该有原文框，不该出现密钥或配置类字段。
      const inputs = Array.from(document.querySelectorAll('.at-workspace input, .at-workspace textarea'))
        .map((item) => ({ tag: item.tagName.toLowerCase(), type: item.type || '', placeholder: item.placeholder || '' }))
      // 页面上出现过的敏感字样。模型名也算：用户不该知道用的是哪个模型。
      const html = (document.querySelector('.at-workspace') || {}).innerHTML || ''
      const suspicious = ['apiKey', 'api-key', 'apikey', 'baseUrl', 'base-url', 'Authorization', 'Bearer', 'sk-', 'bigmodel', 'preview-translate']
        .filter((word) => html.indexOf(word) >= 0)
      // 配置对象序列化后也不该出现模型名。
      const configText = JSON.stringify(config || {})
      return { keys, inputs, suspicious, configText }
    })()`)
    console.log('暴露面检查：', JSON.stringify(exposure))
    assert(!exposure.keys.some((key) => /key|url|secret|token|model/i.test(key)), '配置对象不该含地址、密钥或模型名字段，实际键：' + JSON.stringify(exposure.keys))
    assert(exposure.suspicious.length === 0, '插件 DOM 里出现了上游相关字样：' + JSON.stringify(exposure.suspicious))
    assert(exposure.configText.indexOf('preview-translate') < 0, '配置响应里不该出现模型名：' + exposure.configText)
    // 输入框只应有「原文」这一种用途。
    assert(exposure.inputs.length <= 1, '不该有额外的配置输入框，实际 ' + JSON.stringify(exposure.inputs))
    assert(!exposure.inputs.some((item) => item.type === 'password'), '不该有密钥输入框，实际 ' + JSON.stringify(exposure.inputs))

    // ---- 3. 卡片带进来的那段外文应当自动开译（这就是用户从搜索框进来的实际体验） ----
    await settle(5200)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('搜索框带入后自动翻译：', JSON.stringify({ status: state.status, target: state.targetText.slice(0, 30) }))
    assert(state.status.indexOf('完成') >= 0, '带进来的外文应当自动译完，实际状态 ' + JSON.stringify(state.status))
    assert(state.targetText.length > 0, '带进来的外文应当已经译出内容，实际为空')

    // ---- 4. 填原文 → 重新翻译 → 逐字出译文 ----
    const seeded = await window.webContents.executeJavaScript(seedScript('Hello, world. This is a translation test.'))
    assert(seeded.ok, '灌原文失败：' + (seeded.reason || ''))
    await settle(300)

    // 包住发请求那一步，把插件实际交出去的请求体记下来。
    // 提示词是插件的核心行为之一（用户不能改它，也就没法自己纠正），所以这里验的是真发出去的那份。
    await window.webContents.executeJavaScript(`(() => {
      if (window.__capturedTranslate) return { ok: true }
      window.__capturedTranslate = []
      const original = window.toolzen.startTranslateStream
      window.toolzen.startTranslateStream = async (payload) => { window.__capturedTranslate.push(payload); return await original(payload) }
      return { ok: true }
    })()`)

    const started = await window.webContents.executeJavaScript(clickActionScript('重新翻译'))
    assert(started.ok, '点重新翻译失败：' + (started.reason || ''))
    // 假流按 40ms 一个字推，先确认中途确实处于「正在翻译」且有部分译文。
    await settle(700)
    const midway = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('翻译中：', JSON.stringify({ status: midway.status, targetLength: midway.targetText.length, dot: midway.statusDot }))
    assert(midway.targetText.length > 0, '翻译过程中就该逐字出现译文，实际为空')
    // 假流以两个换行开头；流式过程中也不该把它们显示出来。
    assert(midway.targetText.indexOf('\n') !== 0, '翻译过程中译文就不该以空行开头，实际 ' + JSON.stringify(midway.targetText.slice(0, 12)))
    assert(midway.status.indexOf('正在翻译') >= 0, '状态应当显示正在翻译，实际 ' + JSON.stringify(midway.status))
    assert(midway.actions.indexOf('停止') >= 0, '正在翻译时应当出现「停止」按钮，实际 ' + JSON.stringify(midway.actions))

    // ---- 3b. 发出去的请求体：提示词内置且禁得住「模型自作主张」 ----
    const sent = await window.webContents.executeJavaScript(`(() => {
      const list = window.__capturedTranslate || []
      const last = list[list.length - 1] || null
      if (!last) return null
      const system = (last.messages || []).find((item) => item.role === 'system') || {}
      const user = (last.messages || []).find((item) => item.role === 'user') || {}
      return { system: system.content || '', user: user.content || '', keys: Object.keys(last).sort(), count: list.length }
    })()`)
    console.log('发给上游的请求体：', JSON.stringify({ keys: sent && sent.keys, user: sent && sent.user, promptHead: sent && sent.system.slice(0, 34) }))
    assert(sent, '没有捕获到发出去的翻译请求')
    assert(sent.user === 'Hello, world. This is a translation test.', '用户消息应当就是原文，实际 ' + JSON.stringify(sent.user))
    // 请求体里不该有模型名：用哪个模型由服务端决定。
    assert(sent.keys.indexOf('model') < 0, '请求体里不该带模型，实际键 ' + JSON.stringify(sent.keys))
    // 提示词要明确挡住「原文残缺时补话」这类自作主张——用户看到多余的括号说明就是这么来的。
    assert(sent.system.indexOf('原文可能不完整') >= 0, '提示词里应当有「原文可能不完整」这条规则')
    assert(sent.system.indexOf('不要补全句意') >= 0, '提示词应当明确禁止补全残缺原文')
    assert(sent.system.indexOf('不要追问') >= 0, '提示词应当明确禁止向用户追问缺少什么')
    assert(sent.system.indexOf('简体中文（zh-CN）') >= 0, '提示词应当带上目标语言，实际 ' + JSON.stringify(sent.system.slice(0, 80)))

    // 等假流推完。
    await settle(4000)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('翻译完成：', JSON.stringify({ status: state.status, target: state.targetText.slice(0, 40) }))
    // 假流刻意以 \n\n 开头（模拟模型在正文前多吐换行），这里同时验「内容对」与「前导空行被清掉」。
    assert(state.targetText === 'This is a preview translation. 真实译文由服务端代调上游模型返回。', '译文与假流推的内容不一致，实际 ' + JSON.stringify(state.targetText))
    assert(state.targetText.indexOf('\n') !== 0, '译文前面不该多出空行，实际 ' + JSON.stringify(state.targetText.slice(0, 12)))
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

    // ---- 6. 双击标题栏能分离：原文与已译出的译文一起交给独立窗口 ----
    // 主窗体的分离链路是「双击标题栏 → 宿主调插件的 requestDetach → 插件 emit 载荷 →
    // 宿主 openPluginWindow」。预览模式没有独立窗口，所以包裹 openPluginWindow 记录载荷，
    // 断言插件到底交出去了什么——那正是用户双击之后新窗口会拿到的东西。
    await settle(4000)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    const detach = await window.webContents.executeJavaScript(`(async () => {
      window.__detachPayload = null
      window.toolzen.openPluginWindow = async (payload) => { window.__detachPayload = payload; return true }
      const bar = document.querySelector('.plugin-frame-bar')
      if (!bar) return { ok: false, reason: '找不到宿主标题栏' }
      const hint = bar.getAttribute('title') || ''
      bar.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await new Promise((done) => setTimeout(done, 500))
      return { ok: true, hint, payload: window.__detachPayload }
    })()`)
    const payload = detach.payload || {}
    console.log('分离：', JSON.stringify({ hint: detach.hint, pluginCode: payload.pluginCode, text: String(payload.initialText || '').slice(0, 20), output: String(payload.initialOutput || '').slice(0, 20) }))
    assert(detach.ok, '双击标题栏失败：' + (detach.reason || ''))
    assert(detach.hint.indexOf('双击分离') >= 0, '标题栏应当提示可双击分离，实际 ' + JSON.stringify(detach.hint))
    assert(detach.payload, '双击标题栏没有触发分离——这个插件没被登记进可分离名单，或者没暴露 requestDetach')
    assert(payload.pluginCode === 'ai_translate', '分离的应当是 AI翻译，实际 ' + JSON.stringify(payload.pluginCode))
    assert(payload.initialText === state.sourceText, '应当把原文交给新窗口，实际 ' + JSON.stringify(payload.initialText))
    assert(payload.initialOutput === state.targetText, '应当把已译出的译文交给新窗口，实际 ' + JSON.stringify(payload.initialOutput))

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
