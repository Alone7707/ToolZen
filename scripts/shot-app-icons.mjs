import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * 主界面应用图标的取证截图。
 *
 * 拉起的是真实主进程构建产物（含真实的扫描、图标提取与 IPC），不是 browserMock，
 * 所以截出来的就是用户会看到的那一屏。
 *
 * 连拍两张：一张在图标后台补齐之前，一张在之后，用来确认渐进补齐真的把图标推到了界面。
 */

const shotDirectory = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。
mkdirSync(shotDirectory, { recursive: true })

const searchKeyword = process.argv.slice(2).find((item) => !item.startsWith('-')) || 'e'
// 本次要搜索的关键词，用来挑出想看的那批应用。

/** 等待指定毫秒。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 在搜索框里填入关键词，让应用结果网格出现。 */
function buildSearchScript(keyword) {
  return `(() => {
    const input = document.querySelector('.search-box input')
    if (!input) return 'NO_INPUT'
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return 'OK'
  })()`
}

/** 统计当前结果网格里有多少真图标、多少首字母兜底块。 */
const countIconsScript = `(() => {
  const tiles = Array.from(document.querySelectorAll('.tile-image, .tile-icon'))
  const images = tiles.filter((el) => el.tagName === 'IMG')
  return JSON.stringify({
    total: tiles.length,
    image: images.length,
    letter: tiles.length - images.length,
    // 统计尺寸，通用图标与真图标的分辨率差异一眼可见。
    widths: images.slice(0, 8).map((el) => el.naturalWidth)
  })
})()`

await import(pathToFileURL(resolve(process.cwd(), 'desktop-client', 'out', 'main', 'index.js')).href)

app.whenReady().then(async () => {
  // 真实主进程也注册了 whenReady：这里排在它后面，再给建窗和首次数据加载留点时间。
  await settle(6000)

  const windows = BrowserWindow.getAllWindows()
  // 当前全部窗口。主进程还会预热取色遮罩窗口，不能拿到第一个就用。
  console.log('窗口数：' + windows.length)
  for (const item of windows) {
    console.log(`  [${item.id}] title=${JSON.stringify(item.getTitle())} url=${item.webContents.getURL()} visible=${item.isVisible()} size=${JSON.stringify(item.getBounds())}`)
  }
  const mainWindow = windows.find((item) => !item.isDestroyed() && item.getTitle() === 'AToolBox')
    || windows.find((item) => !item.isDestroyed() && !item.webContents.getURL().includes('plugin'))
    || null
  // 主窗口。
  if (!mainWindow) {
    console.error('未找到主窗口')
    app.exit(1)
    return
  }

  mainWindow.show()
  mainWindow.setOpacity(1)
  await settle(1500)

  const searchResult = await mainWindow.webContents.executeJavaScript(buildSearchScript(searchKeyword))
  console.log('搜索框注入：' + searchResult)
  await settle(2000)

  writeFileSync(join(shotDirectory, `apps-${searchKeyword}-early.png`), mainWindow.webContents.capturePage ? (await mainWindow.webContents.capturePage()).toPNG() : Buffer.alloc(0))
  console.log('早期统计：' + (await mainWindow.webContents.executeJavaScript(countIconsScript)))

  // 等后台把图标补齐并推到界面。
  await settle(12000)
  await mainWindow.webContents.executeJavaScript(buildSearchScript(searchKeyword))
  await settle(1500)

  writeFileSync(join(shotDirectory, `apps-${searchKeyword}-settled.png`), (await mainWindow.webContents.capturePage()).toPNG())
  console.log('补齐后统计：' + (await mainWindow.webContents.executeJavaScript(countIconsScript)))
  console.log('截图目录：' + shotDirectory)

  app.exit(0)
})
