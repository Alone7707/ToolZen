import { app, BrowserWindow } from 'electron'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

/**
 * 主窗体「已固定」网格拖拽排序的行为冒烟。
 *
 * 验证四件事：固定项卡片带着抓手光标与拖拽提示、拖拽经过时落点色条亮在正确的卡片边缘、
 * 松手后 DOM 顺序与持久化的数组顺序一起变、其他账号的固定记录在重排里原地不动。
 *
 * 不挂 preload，渲染层退回 browserMock；固定项样本靠 localStorage 键 toolzen-browser-data
 * 递进去（browserMock 在模块初始化时读一次，所以必须写完再 reload）。
 *
 * 拖拽走合成 DragEvent：Chromium 里拖拽会话由系统输入管线驱动，dispatchEvent 点不着，
 * 但被拖的三个监听器（dragstart/dragover/drop）都是挂在元素上的普通监听器，逐个派发
 * 就能驱动真实现走完一遍。事件对象必须带 dataTransfer（new DataTransfer()），否则
 * dragstart 里 setData 那一步没地方写。
 */

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
// Electron 的 localStorage 落在 userData 目录里，多次运行互相残留——上一轮列表排布段
// 写下的 launcherLayout: 'list' 会渗进下一轮的网格段。这里给每次运行一个一次性
// profile，保证第 1 段从 browserMock 的出厂默认（grid）起步。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-pinned-')))
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。

/** 把当前窗口拍下来，供肉眼核对落点色条的样子。 */
async function shoot(window, name) {
  const image = await window.webContents.capturePage()
  // 当前窗口的截图。
  const file = resolve(shotDir, name + '.png')
  writeFileSync(file, image.toPNG())
  console.log('已写出', file)
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 六条属于演示账号的固定项 + 两条属于别的账号的固定项。 */
const PINNED_TITLES = ['演示应用一', '演示应用二', '演示应用三', '演示应用四', '演示应用五', '演示应用六']
const FOREIGN_TITLES = ['其他账号甲', '其他账号乙']

/**
 * 写入登录态、主题与固定项样本。
 *
 * 其他账号的记录排在数组末尾：重排按「当前用户占用的下标」换位，这两条必须一个不动——
 * 整体重写数组的话换账号登录时另一边的顺序会被顺手洗掉，正是要防的回归。
 */
function buildSetupScript() {
  const now = new Date().toISOString()
  const pinned = []
  PINNED_TITLES.forEach((title, index) => {
    pinned.push({ id: index + 1, userId: 1, itemKey: `app:demo-${index + 1}`, itemType: 'app', title, description: '演示描述', createdAt: now })
  })
  FOREIGN_TITLES.forEach((title, index) => {
    pinned.push({ id: 7 + index, userId: 2, itemKey: `app:foreign-${index + 1}`, itemType: 'app', title, description: '别的账号', createdAt: now })
  })
  return `(() => {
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
    store.settings = Object.assign({}, store.settings, { theme: 'light', launcherLayout: 'grid' })
    store.pinnedLaunchers = ${JSON.stringify(pinned)}
    localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
    return true
  })()`
}

/** 把已固定网格当前的样子一次量完。 */
function measureGridScript() {
  return `(() => {
    const grid = document.querySelector('.pinned-grid')
    if (!grid) return { found: false }
    const gridRect = grid.getBoundingClientRect()
    const tiles = Array.from(grid.querySelectorAll('.launcher-tile'))
    return {
      found: true,
      gridCollapsedHeight: Math.round(gridRect.height),
      tiles: tiles.map((tile, index) => {
        const rect = tile.getBoundingClientRect()
        return {
          title: (tile.querySelector('strong') || {}).textContent || '',
          draggable: tile.getAttribute('draggable'),
          cursor: getComputedStyle(tile).cursor,
          title2: tile.getAttribute('title') || '',
          classes: tile.className,
          rect: { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
          index
        }
      })
    }
  })()`
}

/** 读持久化里固定项的当前顺序（itemKey 一起读，user 1 / user 2 的记录都看得到）。 */
const READ_STORE_SCRIPT = `(() => {
  const store = JSON.parse(localStorage.getItem('toolzen-browser-data') || '{}')
  return (store.pinnedLaunchers || []).map((item) => ({ itemKey: item.itemKey, userId: item.userId, title: item.title }))
})()`

/**
 * 走一遍「拖起 → 悬停 → 松手」。
 *
 * pointFn 在拖起来之后算落点坐标（拿到的是当时的卡片矩形），返回 null 表示这一轮悬停
 * 什么都不传（用来自测「落点在自己身上时指示条不该亮」）。dropAt 为 false 时不派发
 * drop，用来验证 dragend 单独收尾也能清干净状态。
 */
function buildDragScript(fromTitle, pointFn, options = {}) {
  return `(() => {
    const grid = document.querySelector('.pinned-grid')
    const tiles = Array.from(grid.querySelectorAll('.launcher-tile'))
    const source = tiles.find((tile) => ((tile.querySelector('strong') || {}).textContent || '') === ${JSON.stringify(fromTitle)})
    if (!source) return { ok: false, reason: 'source not found' }
    const sourceRect = source.getBoundingClientRect()
    const dataTransfer = new DataTransfer()
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer, clientX: sourceRect.left + sourceRect.width / 2, clientY: sourceRect.top + sourceRect.height / 2 }))
    return { ok: true, dataTypes: Array.from(dataTransfer.types), point: ${pointFn} }
  })()`
}

/** 悬停那一帧的量测：指示条亮在哪张卡片的哪一侧。 */
const MEASURE_CARET_SCRIPT = `(() => {
  const grid = document.querySelector('.pinned-grid')
  const tiles = Array.from(grid.querySelectorAll('.launcher-tile'))
  return tiles.map((tile, index) => ({
    index,
    dragging: tile.classList.contains('tile-dragging'),
    before: tile.classList.contains('tile-drop-before'),
    after: tile.classList.contains('tile-drop-after')
  }))
})()`

/** 松手（或收尾）。 */
function buildDropScript(kind) {
  return `(() => {
    const grid = document.querySelector('.pinned-grid')
    if (${JSON.stringify(kind)} === 'drop') grid.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }))
    else grid.querySelector('.launcher-tile').dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }))
    return true
  })()`
}

async function run() {
  mkdirSync(shotDir, { recursive: true })
  const window = new BrowserWindow({
    width: 1080,
    height: 860,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })
  // 取证窗口。不挂 preload，渲染层走 browserMock。

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(rendererIndex)
    await settle(1200)
    // 先写样本再整体重载：browserMock 在模块初始化时读一次 localStorage。
    await window.webContents.executeJavaScript(buildSetupScript())
    window.reload()
    await settle(1800)

    // ---- 1. 静态态：八张卡都渲染、都可拖、带抓手光标与提示 ----
    const grid = await window.webContents.executeJavaScript(measureGridScript())
    console.log('已固定网格静态态：', JSON.stringify(grid, null, 2))
    assert(grid.found, '页面上找不到 .pinned-grid：固定项没渲染出来')
    assert(grid.tiles.length === PINNED_TITLES.length + FOREIGN_TITLES.length, '固定项卡片数不对，实际 ' + grid.tiles.length)
    for (const tile of grid.tiles) {
      assert(tile.draggable === 'true', '「' + tile.title + '」没有 draggable=true，用户拖不动它')
      assert(tile.cursor === 'grab', '「' + tile.title + '」的光标应当是 grab，实际 ' + tile.cursor + '：这里没有任何别的入口提示可以排序')
      assert(tile.title2.includes('拖动可调整顺序'), '「' + tile.title + '」的悬停提示里没有拖拽说明')
      assert(!tile.classes.includes('tile-dragging') && !tile.classes.includes('tile-drop-before') && !tile.classes.includes('tile-drop-after'), '静态态不该残留拖拽类名：' + tile.classes)
    }

    // ---- 2. 拖第一张到第四张右半：指示条亮在第四张右缘，松手后顺序 0 → 3 ----
    const dragStart = await window.webContents.executeJavaScript(buildDragScript('演示应用一', `(() => {
      const tiles = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))
      const target = tiles[3]
      const rect = target.getBoundingClientRect()
      // 右半：指针压在目标卡片右缘往里一点。
      return { x: rect.left + rect.width * 0.75, y: rect.top + rect.height / 2 }
    })()`))
    console.log('dragstart：', JSON.stringify(dragStart))
    assert(dragStart.ok, '没找到拖拽源卡片')
    assert(dragStart.dataTypes.includes('text/plain'), 'dragstart 没写 dataTransfer：Firefox 下根本起不来拖')
    await settle(120)
    await window.webContents.executeJavaScript(`(() => {
      const grid = document.querySelector('.pinned-grid')
      const tiles = Array.from(grid.querySelectorAll('.launcher-tile'))
      grid.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: ${dragStart.point.x}, clientY: ${dragStart.point.y} }))
      return true
    })()`)
    await settle(120)
    const caret = await window.webContents.executeJavaScript(MEASURE_CARET_SCRIPT)
    console.log('悬停第四张右半时的指示条：', JSON.stringify(caret))
    assert(caret[0].dragging, '被拖的卡片没进拖动态（tile-dragging 缺失）')
    assert(caret[3].after, '落点在第四张右半时指示条应当亮在第四张右缘')
    assert(caret.every((tile) => !tile.before && !tile.after || tile.index === 3), '指示条亮错了卡片：' + JSON.stringify(caret))
    // 网格排布的竖向插入条也要量一遍：光有类名不算数，伪元素得真的算出尺寸和颜色。
    const gridBar = await window.webContents.executeJavaScript(`(() => {
      const tile = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))[3]
      const style = getComputedStyle(tile, '::after')
      const host = getComputedStyle(tile)
      return { content: style.content, position: style.position, width: style.width, top: style.top, right: style.right, background: style.backgroundColor, hostPosition: host.position, hostOverflow: host.overflow }
    })()`)
    console.log('网格排布插入条：', JSON.stringify(gridBar))
    assert(gridBar.content !== 'none' && gridBar.position === 'absolute' && gridBar.width === '3px', '网格排布的插入条没有生效：' + JSON.stringify(gridBar))
    await shoot(window, 'pinned-reorder-caret-grid')

    await window.webContents.executeJavaScript(buildDropScript('drop'))
    await settle(500)
    const afterFirst = await window.webContents.executeJavaScript(measureGridScript())
    const firstOrder = afterFirst.tiles.map((tile) => tile.title)
    console.log('第一次松手后的顺序：', JSON.stringify(firstOrder))
    assert(
      JSON.stringify(firstOrder.slice(0, 6)) === JSON.stringify(['演示应用二', '演示应用三', '演示应用四', '演示应用一', '演示应用五', '演示应用六']),
      '拖第一张到第四张右半，顺序应当是 二三四一五六，实际 ' + JSON.stringify(firstOrder)
    )
    assert(afterFirst.tiles.every((tile) => !tile.classes.includes('tile-dragging') && !tile.classes.includes('tile-drop-before') && !tile.classes.includes('tile-drop-after')), '松手后不该残留拖拽类名')

    // 持久化的数组顺序必须跟 DOM 一致，而且别的账号那两条原地不动。
    const stored = await window.webContents.executeJavaScript(READ_STORE_SCRIPT)
    console.log('持久化顺序：', JSON.stringify(stored))
    assert(
      JSON.stringify(stored.slice(0, 6).map((item) => item.title)) === JSON.stringify(['演示应用二', '演示应用三', '演示应用四', '演示应用一', '演示应用五', '演示应用六']),
      '持久化的数组顺序没有跟上：' + JSON.stringify(stored)
    )
    assert(
      stored[6].userId === 2 && stored[6].title === '其他账号甲' && stored[7].userId === 2 && stored[7].title === '其他账号乙',
      '其他账号的固定记录被重排动了：' + JSON.stringify(stored.slice(6))
    )

    // ---- 3. 落点在自己身上：指示条不该亮，松手顺序不变 ----
    const selfDrag = await window.webContents.executeJavaScript(buildDragScript('演示应用二', `(() => {
      const tile = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))[0]
      const rect = tile.getBoundingClientRect()
      // 左半：插到自己前面等于没动。
      return { x: rect.left + rect.width * 0.25, y: rect.top + rect.height / 2 }
    })()`))
    assert(selfDrag.ok, '第二次没找到拖拽源卡片')
    await settle(120)
    await window.webContents.executeJavaScript(`(() => {
      const grid = document.querySelector('.pinned-grid')
      grid.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: ${selfDrag.point.x}, clientY: ${selfDrag.point.y} }))
      return true
    })()`)
    await settle(120)
    const selfCaret = await window.webContents.executeJavaScript(MEASURE_CARET_SCRIPT)
    console.log('悬停自己左半时的指示条：', JSON.stringify(selfCaret))
    assert(selfCaret.every((tile) => !tile.before && !tile.after), '落点就是原地时指示条不该亮：' + JSON.stringify(selfCaret))
    await window.webContents.executeJavaScript(buildDropScript('drop'))
    await settle(500)
    const afterSelf = await window.webContents.executeJavaScript(measureGridScript())
    assert(
      JSON.stringify(afterSelf.tiles.map((tile) => tile.title)) === JSON.stringify(firstOrder),
      '原地松手不该改变顺序，实际 ' + JSON.stringify(afterSelf.tiles.map((tile) => tile.title))
    )

    // ---- 4. 拖到一半在网格外松手：dragend 单独收尾也要清干净状态 ----
    const escapedDrag = await window.webContents.executeJavaScript(buildDragScript('演示应用三', `(() => null)()`))
    assert(escapedDrag.ok, '第三次没找到拖拽源卡片')
    await settle(120)
    await window.webContents.executeJavaScript(buildDropScript('dragend'))
    await settle(300)
    const afterEscaped = await window.webContents.executeJavaScript(measureGridScript())
    assert(
      JSON.stringify(afterEscaped.tiles.map((tile) => tile.title)) === JSON.stringify(firstOrder),
      '网格外松手不该改变顺序'
    )
    assert(
      afterEscaped.tiles.every((tile) => !tile.classes.includes('tile-dragging') && !tile.classes.includes('tile-drop-before') && !tile.classes.includes('tile-drop-after')),
      'dragend 之后拖拽状态没清干净：' + JSON.stringify(afterEscaped.tiles.filter((tile) => tile.classes.includes('tile-')).map((tile) => tile.classes))
    )

    // ---- 5. 换成列表排布再跑一遍核心重排：色条换到行的上下缘 ----
    await window.webContents.executeJavaScript(`(() => {
      const store = JSON.parse(localStorage.getItem('toolzen-browser-data') || '{}')
      store.settings = Object.assign({}, store.settings, { launcherLayout: 'list' })
      localStorage.setItem('toolzen-browser-data', JSON.stringify(store))
      return true
    })()`)
    window.reload()
    await settle(1800)

    const listDrag = await window.webContents.executeJavaScript(buildDragScript('演示应用六', `(() => {
      const tiles = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))
      const target = tiles[0]
      const rect = target.getBoundingClientRect()
      // 列表里目标是第一行：指针压上半截，落点应当是「插到它前面」。
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.25 }
    })()`))
    assert(listDrag.ok, '列表排布下没找到拖拽源卡片')
    await settle(120)
    await window.webContents.executeJavaScript(`(() => {
      const grid = document.querySelector('.pinned-grid')
      grid.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: ${listDrag.point.x}, clientY: ${listDrag.point.y} }))
      return true
    })()`)
    await settle(120)
    const listCaret = await window.webContents.executeJavaScript(MEASURE_CARET_SCRIPT)
    console.log('列表排布悬停第一行上半时的指示条：', JSON.stringify(listCaret))
    assert(listCaret[0].before, '列表排布落点在第一行上半时，指示条应当亮在它上缘')
    // 插入条要趁悬停帧量：松手之后类名清掉，伪元素就没了。这轮源卡片是第六张，
    // 色条亮在第一张（演示应用二）上，量它。
    const listBar = await window.webContents.executeJavaScript(`(() => {
      const tile = Array.from(document.querySelectorAll('.pinned-grid .launcher-tile'))[0]
      if (!tile) return null
      const style = getComputedStyle(tile, '::before')
      return { width: style.width, height: style.height, left: style.left, top: style.top, position: style.position, content: style.content }
    })()`)
    console.log('列表排布插入条：', JSON.stringify(listBar))
    assert(listBar && listBar.content !== 'none', '插入条伪元素没有挂上（content 为 none）')
    assert(listBar.position === 'absolute', '插入条必须是绝对定位（grid 里静态伪元素会被当成多出来的一格顶开布局）：' + JSON.stringify(listBar))
    assert(listBar.height === '3px' && listBar.width.endsWith('px') && Number(listBar.width.replace('px', '')) > 100, '列表排布的插入条没有横过来：' + JSON.stringify(listBar))
    await shoot(window, 'pinned-reorder-caret-list')
    await window.webContents.executeJavaScript(buildDropScript('drop'))
    await settle(500)
    const afterList = await window.webContents.executeJavaScript(measureGridScript())
    const listOrder = afterList.tiles.map((tile) => tile.title)
    console.log('列表排布松手后的顺序：', JSON.stringify(listOrder))
    assert(
      JSON.stringify(listOrder.slice(0, 6)) === JSON.stringify(['演示应用六', '演示应用二', '演示应用三', '演示应用四', '演示应用一', '演示应用五']),
      '列表排布下拖第六张到第一张上半，顺序应当是 六二三四一五，实际 ' + JSON.stringify(listOrder)
    )

    console.log('\nsmoke-pinned-reorder: ok')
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
