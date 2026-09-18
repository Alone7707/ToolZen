/**
 * 取色放大镜的对比度烟测。
 *
 * 直接把主进程里那个 buildScreenPickOverlayHtml 抠出来跑（它只做字符串拼接，能整段取出来执行），
 * 把桥桩掉、铺一层纯白/纯黑的底，抓图后逐像素量一遍：
 *
 *   · 纯白底上放大镜里必须有明显偏暗的像素 —— 网格线与中心标记，否则取白色区域就是一块白板；
 *   · 纯黑底上必须有明显偏亮的像素 —— 同一套线在深色底上也得看得见；
 *   · 色值条必须是不透明深底 + 白字（原来 rgba(0,0,0,.6) 压在白底放大镜上会灰掉）。
 *
 * 起因：用户对比别的取色器，我们取白色区域时「完全看不清」。
 *
 * 跑法：node scripts/smoke-screen-pick-loupe.mjs（读源码，不需要先构建）
 */
import { app, BrowserWindow } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

// 一次性 profile：这个烟测不开真窗口，只是别把 Electron 的缓存写进日常目录。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-pick-loupe-')))
// GPU 进程在部分机器上会反复退出，这里只抓静态一帧，直接走软件合成。
app.disableHardwareAcceleration()

const overlaySource = resolve(process.cwd(), 'desktop-client', 'src', 'main', 'index.ts')
// 放大镜 HTML 的出处（主进程源码）。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * 从主进程源码里整段抠出 buildScreenPickOverlayHtml（到顶格的收尾大括号为止）。
 */
function extractOverlayBuilder() {
  const source = readFileSync(overlaySource, 'utf-8')
  const start = source.indexOf('function buildScreenPickOverlayHtml()')
  // 函数在源码里的起始位置。
  if (start < 0) throw new Error('主进程源码里找不到 buildScreenPickOverlayHtml')
  const lines = source.slice(start).split('\n')
  const end = lines.findIndex((line, index) => index > 0 && line.startsWith('}'))
  // 函数体收尾那一行。
  if (end < 0) throw new Error('找不到 buildScreenPickOverlayHtml 的收尾大括号')
  return lines
    .slice(0, end + 1)
    .join('\n')
    .replace('function buildScreenPickOverlayHtml(): string {', 'function buildScreenPickOverlayHtml() {')
}

/**
 * 执行源码里的那个函数，拿到覆盖窗 HTML。
 */
function buildOverlayHtml() {
  const body = extractOverlayBuilder()
  // 抠出来的函数源码。
  return new Function(body + '\nreturn buildScreenPickOverlayHtml()')()
}

/**
 * 铺在覆盖窗脚本前面的桩：把桥换成只返回固定采样块，并把窗口底色铺成实色。
 *
 * 覆盖窗本身是全透明的，抓图拿到的是透明像素；要量对比度就得垫一层实色底，
 * 正好也是真实使用时的最坏情况：整屏纯白 / 整屏纯黑。
 */
function buildStubScript(rgb, hex) {
  return `<script>
  (function () {
    var style = document.createElement('style')
    style.textContent = 'html,body{background:rgb(${rgb}) !important}'
    document.head.appendChild(style)
    var width = 11, height = 11
    var rgba = new Uint8ClampedArray(width * height * 4)
    for (var index = 0; index < width * height; index += 1) {
      rgba[index * 4] = ${rgb.split(',')[0]}
      rgba[index * 4 + 1] = ${rgb.split(',')[1]}
      rgba[index * 4 + 2] = ${rgb.split(',')[2]}
      rgba[index * 4 + 3] = 255
    }
    window.__pickLog = { samples: [], completes: [] }
    window.toolzen = {
      sampleScreenPick: function (payload) {
        window.__pickLog.samples.push(payload)
        return Promise.resolve({ width: width, height: height, rgba: rgba, hex: '${hex}', centerX: 5, centerY: 5 })
      },
      onScreenPickState: function (callback) {
        window.__pickStateCallback = callback
        setTimeout(function () { callback({ ready: true, x: 240, y: 180 }) }, 20)
        return function () {}
      },
      completeScreenPick: function (value) { window.__pickLog.completes.push(value) }
    }
  })()
</script>`
}

/** 抓图里的灰度：位图是 BGRA。 */
function luminanceAt(bitmap, width, x, y) {
  const offset = (y * width + x) * 4
  // 目标像素在 BGRA 位图里的偏移。
  return 0.114 * bitmap[offset] + 0.587 * bitmap[offset + 1] + 0.299 * bitmap[offset + 2]
}

/** 量一块矩形里的灰度分布。 */
function measure(bitmap, width, rect) {
  const stats = { min: 255, max: 0, dark: 0, light: 0, total: 0 }
  // 这块矩形里的灰度统计。
  for (let y = Math.ceil(rect.y); y < Math.floor(rect.y + rect.height); y += 1) {
    for (let x = Math.ceil(rect.x); x < Math.floor(rect.x + rect.width); x += 1) {
      if (x < 0 || y < 0 || x >= width) continue
      const value = luminanceAt(bitmap, width, x, y)
      stats.min = Math.min(stats.min, value)
      stats.max = Math.max(stats.max, value)
      if (value < 220) stats.dark += 1
      if (value > 200) stats.light += 1
      stats.total += 1
    }
  }
  return stats
}

/**
 * 在同一个窗口里量一轮（换底就换窗口底色，页面重载一次）。
 */
async function probe(window, kind, rgb, hex) {
  const html = buildOverlayHtml().replace('<body>', '<body>' + buildStubScript(rgb, hex))
  // 塞好桩的覆盖窗文档。
  const pagePath = resolve(shotDir, 'pick-loupe-' + kind + '.html')
  // 这一轮的临时页面（data/ 已在 .gitignore 里）。
  writeFileSync(pagePath, html)
  window.setBackgroundColor(rgb)
  await window.loadFile(pagePath)
  await settle(800)
  const geometry = await window.webContents.executeJavaScript(`(() => {
      const loupe = document.getElementById('loupe')
      const zoom = document.getElementById('zoom')
      const hex = document.getElementById('hex')
      const loupeRect = loupe.getBoundingClientRect()
      const zoomRect = zoom.getBoundingClientRect()
      const hexRect = hex.getBoundingClientRect()
      return {
        display: getComputedStyle(loupe).display,
        devicePixelRatio: window.devicePixelRatio,
        canvasPixelWidth: zoom.width,
        canvasPixelHeight: zoom.height,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        loupeRect: { x: loupeRect.x, y: loupeRect.y, width: loupeRect.width, height: loupeRect.height },
        zoomRect: { x: zoomRect.x, y: zoomRect.y, width: zoomRect.width, height: zoomRect.height },
        hexRect: { x: hexRect.x, y: hexRect.y, width: hexRect.width, height: hexRect.height },
        hexText: (hex.textContent || '').trim(),
        insideViewport: loupeRect.x >= 0 && loupeRect.y >= 0 && loupeRect.right <= window.innerWidth && loupeRect.bottom <= window.innerHeight
      }
    })()`)
  const image = await window.webContents.capturePage()
  writeFileSync(resolve(shotDir, 'pick-loupe-' + kind + '.png'), image.toPNG())
  const bitmap = image.toBitmap()
  // 抓到的 BGRA 位图。
  const imageWidth = image.getSize().width
  // 位图宽度（物理像素）。
  const scale = imageWidth / geometry.viewport.width
  // 逻辑像素到物理像素的比例。
  const toImage = (rect) => ({ x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale })
  const zoomStats = measure(bitmap, imageWidth, toImage(geometry.zoomRect))
  // 采样画布区域的灰度统计。
  const hexStats = measure(bitmap, imageWidth, toImage(geometry.hexRect))
  // 色值条区域的灰度统计。
  const hexBarLeft = luminanceAt(bitmap, imageWidth, Math.round((geometry.hexRect.x + 3) * scale), Math.round((geometry.hexRect.y + geometry.hexRect.height / 2) * scale))
  // 色值条左侧空白处的底色灰度。
  return { kind, geometry, scale, zoomStats, hexStats, hexBarLeft }
}

async function run() {
  const cases = [
    { kind: 'white', rgb: '255,255,255', hex: '#FFFFFF' },
    { kind: 'black', rgb: '0,0,0', hex: '#000000' }
  ]
  const window = new BrowserWindow({
    width: 560,
    height: 460,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  // 两种底色共用同一个窗口，换底就换窗口底色。
  const report = []
  // 两种底色的量测结果。
  try {
    for (const item of cases) {
      const result = await probe(window, item.kind, item.rgb, item.hex)
      report.push(result)
      console.log(result.kind + '：', JSON.stringify({
        display: result.geometry.display,
        loupeRect: result.geometry.loupeRect,
        zoom: result.geometry.zoomRect,
        devicePixelRatio: result.geometry.devicePixelRatio,
        canvasPixelWidth: result.geometry.canvasPixelWidth,
        hexText: result.geometry.hexText,
        insideViewport: result.geometry.insideViewport,
        zoomMin: Math.round(result.zoomStats.min),
        zoomMax: Math.round(result.zoomStats.max),
        zoomDarkRatio: Number((result.zoomStats.dark / result.zoomStats.total).toFixed(3)),
        hexBarLeft: Math.round(result.hexBarLeft),
        hexLightPixels: result.hexStats.light
      }))
      const expectedCanvasPixels = Math.round(132 * result.geometry.devicePixelRatio)
      if (result.geometry.canvasPixelWidth !== expectedCanvasPixels) {
        throw new Error(item.kind + '：放大镜画布没有按屏幕缩放比开后备像素，实际 ' + result.geometry.canvasPixelWidth + '，按 devicePixelRatio ' + result.geometry.devicePixelRatio + ' 应当是 ' + expectedCanvasPixels)
      }
      if (result.geometry.display !== 'flex') throw new Error(item.kind + '：放大镜没有显示出来（display=' + result.geometry.display + '）')
      if (!result.geometry.insideViewport) throw new Error(item.kind + '：放大镜跑到窗口外面去了 ' + JSON.stringify(result.geometry.loupeRect))
      if (result.geometry.hexText !== item.hex) throw new Error(item.kind + '：色值条显示的不是采样色 ' + JSON.stringify(result.geometry.hexText))
      if (result.hexBarLeft > 90) throw new Error(item.kind + '：色值条底色不够深（灰度 ' + Math.round(result.hexBarLeft) + '），白底上会灰掉')
      if (result.hexStats.light < 20) throw new Error(item.kind + '：色值条上没有白字 ' + JSON.stringify(result.hexStats))
    }

    // ---- 交互：移动、点击取色、Esc 取消、会话结束收起放大镜 ----
    const interaction = await window.webContents.executeJavaScript(`(async () => {
      const log = window.__pickLog
      const loupe = document.getElementById('loupe')
      const samplesBefore = log.samples.length
      const firstTransform = loupe.style.transform
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 40, bubbles: true }))
      await new Promise((done) => setTimeout(done, 120))
      const movedTransform = loupe.style.transform
      const lastSample = log.samples[log.samples.length - 1]
      document.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      window.__pickStateCallback({ ready: false })
      await new Promise((done) => setTimeout(done, 40))
      return {
        samplesBefore,
        samplesAfter: log.samples.length,
        lastSample,
        completes: log.completes.slice(),
        firstTransform,
        movedTransform,
        hiddenAfterSessionEnd: getComputedStyle(loupe).display
      }
    })()`)
    console.log('交互：', JSON.stringify(interaction))
    if (interaction.samplesAfter <= interaction.samplesBefore) throw new Error('鼠标移动之后没有再采样：' + JSON.stringify(interaction))
    if (interaction.lastSample && (interaction.lastSample.x !== 60 || interaction.lastSample.y !== 40)) {
      throw new Error('采样点没有跟着鼠标走：' + JSON.stringify(interaction.lastSample))
    }
    if (interaction.movedTransform === interaction.firstTransform) throw new Error('放大镜没有跟着鼠标挪位置：' + JSON.stringify(interaction.movedTransform))
    if (interaction.completes[0] !== cases[cases.length - 1].hex) throw new Error('左键没有把当前色值回传：' + JSON.stringify(interaction.completes))
    if (interaction.completes[1] !== null) throw new Error('Esc 没有取消取色：' + JSON.stringify(interaction.completes))
    if (interaction.hiddenAfterSessionEnd !== 'none') throw new Error('会话结束后放大镜没有收起：' + interaction.hiddenAfterSessionEnd)
  } finally {
    window.destroy()
  }

  const white = report.find((item) => item.kind === 'white')
  // 纯白底那一轮。
  const black = report.find((item) => item.kind === 'black')
  // 纯黑底那一轮。
  if (white.zoomStats.dark / white.zoomStats.total < 0.02) {
    throw new Error('纯白底上看不见网格与中心标记：偏暗像素只占 ' + (white.zoomStats.dark / white.zoomStats.total).toFixed(4) + '，最暗 ' + Math.round(white.zoomStats.min))
  }
  if (white.zoomStats.min > 140) {
    throw new Error('纯白底上最暗的像素还是太亮（' + Math.round(white.zoomStats.min) + '），线看不清')
  }
  if (black.zoomStats.max < 110) {
    throw new Error('纯黑底上最亮的像素还是太暗（' + Math.round(black.zoomStats.max) + '），线看不清')
  }

  console.log('\nsmoke-screen-pick-loupe: ok')
}

app.whenReady().then(() => {
  run().catch((error) => {
    console.error(error)
    process.exitCode = 1
    app.quit()
  })
})
