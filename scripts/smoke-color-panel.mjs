/**
 * 取色面板的渲染层烟测（不启动主进程，直接跑构建产物 + browserMock）。
 *
 * 验三件事：
 * 1. 搜索「取色」出来的两条结果是「全屏取色」和「取色面板」——插件那条不能再叫「取色器」。
 * 2. 点「取色面板」进的是面板：能一键全屏取色、能看最近取色、能录全局取色快捷键。
 * 3. 点「全屏取色」走的是另一条路：立刻取色并退回启动器，不把用户留在面板上。
 *
 * browserMock 的 pickScreenColor 在 Electron 环境里会跟 window.EyeDropper 替身互相调用形成死循环
 * （见 utils/screenEyeDropper.ts），所以这里把 pickScreenColor 换成一个立刻返回的桩，顺手记下被调了几次。
 *
 * 跑法：pnpm run smoke:color-panel
 */
import { app, BrowserWindow } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const hookedIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'smoke-color-panel.html')
// 带钩子的入口副本（写在产物目录里，相对资源路径才解析得到）。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。
// 一次性 profile：Electron 的 localStorage 落在 userData 里，免得上一轮种的数据渗进来。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-color-panel-')))

const PICKED_HEX = '#3B82F6'
// 桩取色返回的颜色。

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 把当前窗口拍下来，供肉眼看面板形态。 */
async function shoot(window, name) {
  const image = await window.webContents.capturePage()
  // 当前窗口截图。
  writeFileSync(resolve(shotDir, name + '.png'), image.toPNG())
  console.log('已写出 ' + resolve(shotDir, name + '.png'))
}

/**
 * 在模块脚本之前接管的 window.toolzen 赋值：把全屏取色换成能立刻返回的桩。
 */
const HOOK_SCRIPT = `<script>
  (function () {
    var real = null
    Object.defineProperty(window, 'toolzen', {
      configurable: true,
      get: function () { return real },
      set: function (value) {
        real = value
        if (value && typeof value === 'object') {
          window.__colorPickCalls = 0
          value.pickScreenColor = function () {
            window.__colorPickCalls += 1
            return Promise.resolve({ sRGBHex: '${PICKED_HEX}' })
          }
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

/** 在搜索框里输入关键词。 */
function searchScript(keyword) {
  return `(() => {
    const input = document.querySelector('.search-box input')
    if (!input) return { ok: false, reason: '找不到搜索框' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true }
  })()`
}

/** 搜索结果网格里的标题列表。 */
const RESULTS_SCRIPT = `(() => {
  const tiles = Array.from(document.querySelectorAll('.icon-result-grid .icon-result-tile'))
  return tiles.map((tile) => ({
    title: (tile.textContent || '').trim(),
    key: tile.getAttribute('title') || ''
  }))
})()`

/** 点搜索结果里标题命中的那一张。 */
function clickResultScript(title) {
  return `(() => {
    const tiles = Array.from(document.querySelectorAll('.icon-result-grid .icon-result-tile'))
    const tile = tiles.find((item) => (item.textContent || '').trim().indexOf(${JSON.stringify(title)}) >= 0)
    if (!tile) return { ok: false, reason: '没找到标题为 ' + ${JSON.stringify(title)} + ' 的结果：' + JSON.stringify(tiles.map((item) => (item.textContent || '').trim())) }
    tile.click()
    return { ok: true }
  })()`
}

/** 取色面板此刻的形态。 */
const PANEL_SCRIPT = `(() => {
  const panel = document.querySelector('.color-panel')
  const chip = document.querySelector('.color-panel-shortcut-chip')
  const pick = document.querySelector('.color-panel-pick')
  const launch = document.querySelector('.color-picker-launch-state')
  const hex = document.querySelector('.color-panel-hex')
  return {
    hasPanel: Boolean(panel),
    hasLaunchState: Boolean(launch),
    pickText: pick ? (pick.textContent || '').trim() : '',
    chipText: chip ? (chip.textContent || '').trim() : '',
    chipRecording: Boolean(chip && chip.classList.contains('recording')),
    currentHex: hex ? (hex.textContent || '').trim() : '',
    recentItems: Array.from(document.querySelectorAll('.color-panel-recent-item')).map((item) => (item.textContent || '').trim()),
    pickCalls: window.__colorPickCalls || 0,
    view: document.querySelector('.plugin-tool-workspace') ? 'plugin' : 'launcher'
  }
})()`

/** 点面板上的某个按钮。 */
function clickPanelScript(selector) {
  return `(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    if (!target) return { ok: false, reason: '找不到 ' + ${JSON.stringify(selector)} }
    target.click()
    return { ok: true }
  })()`
}

/** 按下一次组合键（录制取色快捷键用）。 */
function pressKeysScript(key, options) {
  return `(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }, ${JSON.stringify(options)})))
    return true
  })()`
}

/** 预览数据里存着的设置。 */
const SETTINGS_SCRIPT = `(async () => {
  const data = await window.toolzen.getData()
  return { colorPickerShortcut: data.settings.colorPickerShortcut, shortcut: data.settings.shortcut }
})()`

async function run() {
  writeHookedIndex()
  const window = new BrowserWindow({
    width: 860,
    height: 640,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(hookedIndex)
    await settle(2000)

    // ---- 1. 搜索结果：两条，插件那条必须叫「取色面板」 ----
    const searched = await window.webContents.executeJavaScript(searchScript('取色'))
    assert(searched.ok, '搜索框输入失败：' + (searched.reason || ''))
    await settle(400)
    const results = await window.webContents.executeJavaScript(RESULTS_SCRIPT)
    console.log('搜索结果：', JSON.stringify(results.map((item) => item.title)))
    const titles = results.map((item) => item.title.replace(/\s+/g, ' '))
    assert(results.length === 2, '搜「取色」应当只剩两条结果，实际 ' + JSON.stringify(titles))
    assert(titles.some((title) => title.indexOf('全屏取色') >= 0), '缺少「全屏取色」这条功能指令：' + JSON.stringify(titles))
    assert(titles.some((title) => title.indexOf('取色面板') >= 0), '插件那条结果应当叫「取色面板」：' + JSON.stringify(titles))
    assert(!titles.some((title) => title.indexOf('取色器') >= 0), '搜索结果里不该再出现「取色器」：' + JSON.stringify(titles))

    // ---- 2. 点插件那条：进的是面板，不是立刻取色 ----
    const openedPanel = await window.webContents.executeJavaScript(clickResultScript('取色面板'))
    assert(openedPanel.ok, '点「取色面板」失败：' + (openedPanel.reason || ''))
    await settle(900)
    const panel = await window.webContents.executeJavaScript(PANEL_SCRIPT)
    console.log('面板形态：', JSON.stringify(panel))
    assert(panel.hasPanel, '点「取色面板」应当进面板，实际 ' + JSON.stringify(panel))
    assert(!panel.hasLaunchState, '面板入口不该落到「正在启动屏幕取色」那张卡片上')
    assert(panel.pickText.indexOf('全屏取色') >= 0, '面板上要有「全屏取色」按钮，实际 ' + JSON.stringify(panel.pickText))
    assert(panel.chipText.indexOf('未设置') >= 0, '没配过快捷键时按钮应当显示「未设置」，实际 ' + JSON.stringify(panel.chipText))
    assert(panel.currentHex.indexOf('还没有取过色') >= 0, '首屏不该凭空有一个颜色，实际 ' + JSON.stringify(panel.currentHex))
    assert(panel.pickCalls === 0, '进面板不该自动取色，实际调了 ' + panel.pickCalls + ' 次')
    await shoot(window, 'color-panel-empty')

    // ---- 3. 面板上点「全屏取色」：取到色、复制、写进最近取色，面板留着 ----
    const picked = await window.webContents.executeJavaScript(clickPanelScript('.color-panel-pick'))
    assert(picked.ok, '点「全屏取色」失败：' + (picked.reason || ''))
    await settle(600)
    const afterPick = await window.webContents.executeJavaScript(PANEL_SCRIPT)
    console.log('取色之后：', JSON.stringify(afterPick))
    assert(afterPick.pickCalls === 1, '「全屏取色」应当调一次取色，实际 ' + afterPick.pickCalls + ' 次')
    assert(afterPick.currentHex.indexOf(PICKED_HEX) >= 0, '取到的颜色应当出现在面板上，实际 ' + JSON.stringify(afterPick.currentHex))
    assert(afterPick.recentItems.length === 1 && afterPick.recentItems[0].indexOf(PICKED_HEX) >= 0, '取到的颜色应当进最近取色：' + JSON.stringify(afterPick.recentItems))
    assert(afterPick.hasPanel, '从面板取色不该把面板收掉')
    const clipboardText = await window.webContents.executeJavaScript('navigator.clipboard ? navigator.clipboard.readText().catch(() => "") : ""')
    console.log('剪贴板：', JSON.stringify(clipboardText))
    await shoot(window, 'color-panel-picked')

    // ---- 4. 录一个取色快捷键：面板显示组合键，设置里存下来 ----
    const startRecording = await window.webContents.executeJavaScript(clickPanelScript('.color-panel-shortcut-chip'))
    assert(startRecording.ok, '点取色快捷键按钮失败：' + (startRecording.reason || ''))
    await settle(300)
    const recording = await window.webContents.executeJavaScript(PANEL_SCRIPT)
    assert(recording.chipRecording && recording.chipText.indexOf('请按下组合键') >= 0, '录制中按钮应当变成「请按下组合键...」：' + JSON.stringify({ text: recording.chipText, recording: recording.chipRecording }))
    await window.webContents.executeJavaScript(pressKeysScript('F7', { ctrlKey: true, altKey: true, shiftKey: true }))
    await settle(900)
    const recorded = await window.webContents.executeJavaScript(PANEL_SCRIPT)
    console.log('录制之后：', JSON.stringify({ chip: recorded.chipText, recording: recorded.chipRecording }))
    assert(!recorded.chipRecording, '录完不该还停在录制态')
    assert(recorded.chipText.indexOf('F7') >= 0, '按钮应当显示录到的组合键，实际 ' + JSON.stringify(recorded.chipText))
    const savedSettings = await window.webContents.executeJavaScript(SETTINGS_SCRIPT)
    console.log('设置：', JSON.stringify(savedSettings))
    assert(savedSettings.colorPickerShortcut === 'Control+Alt+Shift+F7', '取色快捷键没有存进设置：' + JSON.stringify(savedSettings))
    await shoot(window, 'color-panel-shortcut')

    // ---- 5. 清除快捷键 ----
    const cleared = await window.webContents.executeJavaScript(clickPanelScript('.color-panel-clear-shortcut'))
    assert(cleared.ok, '点「清除」失败：' + (cleared.reason || ''))
    await settle(600)
    const afterClear = await window.webContents.executeJavaScript(PANEL_SCRIPT)
    const settingsAfterClear = await window.webContents.executeJavaScript(SETTINGS_SCRIPT)
    assert(afterClear.chipText.indexOf('未设置') >= 0, '清除之后按钮应当回到「未设置」，实际 ' + JSON.stringify(afterClear.chipText))
    assert(settingsAfterClear.colorPickerShortcut === '', '设置里的取色快捷键应当被清空：' + JSON.stringify(settingsAfterClear))

    // ---- 6. 走「全屏取色」功能指令：立刻取色并退回启动器 ----
    await window.webContents.executeJavaScript(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true })()`)
    await settle(500)
    await window.webContents.executeJavaScript(searchScript('取色'))
    await settle(400)
    const openedPicker = await window.webContents.executeJavaScript(clickResultScript('全屏取色'))
    assert(openedPicker.ok, '点「全屏取色」失败：' + (openedPicker.reason || ''))
    await settle(900)
    const afterEntry = await window.webContents.executeJavaScript(PANEL_SCRIPT)
    console.log('功能指令进来之后：', JSON.stringify(afterEntry))
    assert(afterEntry.pickCalls === 2, '「全屏取色」进来应当立刻取一次色，实际 ' + afterEntry.pickCalls + ' 次')
    assert(!afterEntry.hasPanel, '走功能指令不该留在面板上，实际 ' + JSON.stringify(afterEntry))

    console.log('\nsmoke-color-panel: ok')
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
