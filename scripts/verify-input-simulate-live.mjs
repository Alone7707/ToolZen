/**
 * 输入模拟的**真实链路**验证：真的按键、真的动鼠标、真的把焦点交给外部程序再粘贴。
 *
 * 这份脚本会**移动鼠标、占用键盘**，并且需要一个真实窗口取得系统前台，所以不进日常烟测。
 * 需要时手动跑：`electron scripts/verify-input-simulate-live.mjs`
 *
 * ## 验什么
 *
 * 1. nut-js 在 Electron 主进程里能加载（N-API ABI 这一关）；
 * 2. 模拟按键真的能打出一个字符（用自己造的可观测落点）；
 * 3. 模拟鼠标真的能移动指针；
 * 4. **焦点交接链路**：外部窗口在前台 → 捕获 → 隐藏 → 交还 → 复核 → 粘贴。
 *    这是 hideMainWindowPaste* 三兄弟的全部技术前提，也是唯一一条「做错了会往用户
 *    没预期的窗口里敲内容」的路径，必须端到端验。
 *
 * ## 为什么要在脚本里自己造窗口
 *
 * 不依赖机器上装了什么编辑器，也不去动用户正在用的程序。两个 Electron 窗口分别扮演
 * 「外部程序」和「ToolZen 主窗口」，输入落点、焦点切换、剪贴板恢复都能精确观测。
 *
 * ## 已知的环境依赖
 *
 * 从终端启动时，**终端窗口一直占着系统前台**，我们的窗口 `isFocused()` 是 true 但系统
 * 前台根本没给它。所以取前台要用真实鼠标点击（SendInput），而不是 `win.focus()`。
 * 这一点在下面 `clickToForeground` 里处理。
 */

import { app, BrowserWindow, clipboard, screen } from 'electron'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

app.disableHardwareAcceleration()

/*
 * 拦下「所有窗口关闭就退出」的默认行为。
 *
 * 这份脚本会分阶段创建、销毁窗口，中间必然出现"一个窗口都没有"的瞬间。
 * 不拦的话 Electron 会在那时直接退出（exit code 0），后面的检查项一声不响地全跳过——
 * 看上去像"跑了但没输出"，极难判断是脚本坏了还是被测代码坏了。
 */
app.on('window-all-closed', () => undefined)

const results = []
// 每一项：{ label, pass, detail }

/** 记录一项结果。 */
function record(label, pass, detail = '') {
  results.push({ label, pass, detail })
  console.log(`  ${pass ? '✅' : '❌'} ${label}${detail ? ' — ' + detail : ''}`)
}

const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

const EXTERNAL_HTML = `<!doctype html><html><body style="margin:0;background:#fff">
<textarea id="t" style="width:100%;height:100%;box-sizing:border-box;font-size:20px;border:0"></textarea>
<script>
  window.__read = () => document.getElementById('t').value
  window.__clear = () => { document.getElementById('t').value = '' }
</script></body></html>`

const PROBE_HTML = `<!doctype html><html><body style="margin:0">
<textarea id="t" style="width:560px;height:180px;font-size:18px"></textarea>
<script>
  window.__read = () => document.getElementById('t').value
  window.__clear = () => { document.getElementById('t').value = '' }
</script></body></html>`

async function run() {
  // 用源码构建产物的依赖路径加载 nut-js：这个脚本跑在仓库根目录，不在 desktop-client 下。
  const nutPath = resolve(process.cwd(), 'desktop-client/node_modules/@nut-tree-fork/nut-js/dist/index.js')
  const nut = await import('file:///' + nutPath.replace(/\\/g, '/'))
  const { keyboard, mouse, Key, Button, Point, Window, providerRegistry, getActiveWindow } = nut

  const handleOf = (w) => (w && typeof w === 'object' ? (w.windowHandle ?? null) : null)
  const nativeHandle = (win) => {
    const buf = win.getNativeWindowHandle()
    return buf.length === 8 ? Number(buf.readBigInt64LE(0)) : buf.readInt32LE(0)
  }
  const foreground = async () => {
    try {
      return handleOf(await getActiveWindow())
    } catch {
      return null
    }
  }

  /** 用真实鼠标点击窗口中央，合法取得系统前台。 */
  const clickToForeground = async (win) => {
    const b = win.getBounds()
    const own = nativeHandle(win)
    for (let i = 0; i < 3; i += 1) {
      try {
        await mouse.setPosition(new Point(Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)))
        await wait(80)
        await mouse.click(Button.LEFT)
      } catch { /* 重试 */ }
      await wait(450)
      if ((await foreground()) === own) return true
    }
    return false
  }

  console.log('\n=== 1. 原生模块在 Electron 里加载 ===')
  record('nut-js 在 Electron 主进程里可加载', typeof keyboard.pressKey === 'function' && typeof getActiveWindow === 'function',
    `electron ${process.versions.electron} / node ${process.versions.node}`)

  // ---- 2. 模拟按键 ----
  console.log('\n=== 2. 模拟按键 ===')
  {
    const probe = new BrowserWindow({ width: 620, height: 260, x: 80, y: 80, show: true })
    await probe.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PROBE_HTML))
    await probe.webContents.executeJavaScript("document.getElementById('t').focus()")
    const got = await clickToForeground(probe)
    if (!got) {
      record('模拟按键', false, '环境无法让测试窗口取得系统前台（被终端占着），本项跳过')
    } else {
      await probe.webContents.executeJavaScript('window.__clear()')
      // 逐字符打，与实现里的节奏一致。
      for (const char of 'abc') {
        await keyboard.type(char)
        await wait(20)
      }
      await wait(300)
      const value = await probe.webContents.executeJavaScript('window.__read()')
      record('模拟按键打出 ASCII', value === 'abc', `期望 "abc"，实际 ${JSON.stringify(value)}`)
    }
    probe.destroy()
  }

  // ---- 3. 模拟鼠标 ----
  console.log('\n=== 3. 模拟鼠标 ===')
  {
    /*
     * setPosition 不是「瞬移」：它走的是系统的绝对坐标注入，而**若用户在跑脚本时还在动鼠标，
     * 或系统有指针加速/精度调节，落点会差几个像素**。实测过一次差 25px（当时鼠标正被
     * 上一项的真实点击带过去）。所以这里给一个容差，重点是「确实移到了指定位置附近」，
     * 而不是像素级相等——像素级相等不是这个 API 的契约，也不该是。
     */
    const before = await mouse.getPosition()
    const targetX = before.x + 40
    const targetY = before.y + 40
    await mouse.setPosition(new Point(targetX, targetY))
    await wait(250)
    const moved = await mouse.getPosition()
    // 容差 30px：足以覆盖指针加速与用户手动微动，又远小于「完全没动」。
    const withinTolerance = Math.abs(moved.x - targetX) <= 30 && Math.abs(moved.y - targetY) <= 30
    record('鼠标移动到目标坐标附近', withinTolerance,
      `从 ${JSON.stringify(before)} 到 ${JSON.stringify(moved)}（目标 ${targetX},${targetY}，容差 30px）`)
    // 还原，别把用户的鼠标留在别处。
    await mouse.setPosition(new Point(before.x, before.y))
  }

  // ---- 4. 焦点交接 + 粘贴（hideMainWindowPasteText 的全部前提）----
  console.log('\n=== 4. 焦点交接与粘贴 ===')
  {
    const area = screen.getPrimaryDisplay().workArea
    // 外部程序。
    const external = new BrowserWindow({
      width: 620,
      height: 220,
      x: Math.round(area.x + area.width * 0.08),
      y: Math.round(area.y + area.height * 0.08),
      show: true
    })
    await external.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(EXTERNAL_HTML))
    await external.webContents.executeJavaScript("document.getElementById('t').focus()")

    const gotExternal = await clickToForeground(external)
    if (!gotExternal) {
      record('焦点交接', false, '环境无法让外部窗口取得系统前台，本项跳过')
      external.destroy()
      return
    }
    const externalHandle = nativeHandle(external)

    // ==== 关键：在主窗口显示之前捕获前台 ====
    const captured = await foreground()
    record('显示前捕获到用户正在用的窗口', captured === externalHandle, `捕获 ${captured} / 目标 ${externalHandle}`)

    // 主窗口显示（模拟用户按热键唤起）。
    const main = new BrowserWindow({
      width: 440,
      height: 140,
      x: Math.round(area.x + area.width * 0.1),
      y: Math.round(area.y + area.height * 0.62),
      show: true
    })
    await main.loadURL('data:text/html;charset=utf-8,<h3>扮演主窗口</h3>')
    const gotMain = await clickToForeground(main)
    // 这一项只报告、不算失败：主窗口是否真的取得前台取决于跑脚本那一刻有没有别的窗口
    // （终端、通知、输入法候选框）抢走点击，与被测的交接逻辑无关。真正要紧的是下面那条——
    // 隐藏之后能不能把焦点交还给**捕获到的**外部窗口，那条无论主窗口有没有拿到前台都必须成立。
    console.log(`  ℹ️  主窗口取到系统前台 = ${String(gotMain)}（前台=${String(await foreground())}；不影响后续判定）`)

    // 存好剪贴板原值。
    const originalClipboard = clipboard.readText()

    // 模拟实现里的顺序：hide → focus(捕获的) → 复核 → 粘贴。
    clipboard.writeText('焦点交接验证内容')
    await wait(150)
    main.hide()
    await wait(300)

    let focusReturn = null
    try {
      focusReturn = await new Window(providerRegistry, captured).focus()
    } catch (error) {
      focusReturn = 'throw:' + error.message
    }
    await wait(400)

    const nowForeground = await foreground()
    const focusOk = nowForeground === captured
    record('hide 之后能把焦点交还给目标窗口', focusOk, `focus 返回=${String(focusReturn)}，系统前台=${nowForeground}`)

    if (focusOk) {
      await keyboard.pressKey(Key.LeftControl, Key.V)
      await keyboard.releaseKey(Key.V, Key.LeftControl)
      await wait(600)
      const value = await external.webContents.executeJavaScript('window.__read()')
      record('粘贴内容落进目标窗口', value === '焦点交接验证内容', `实际 ${JSON.stringify(value)}`)
    } else {
      record('粘贴内容落进目标窗口', false, '焦点没交还，按护栏中止（这正是实现该做的事）')
    }

    // 剪贴板恢复。
    clipboard.writeText(originalClipboard)
    await wait(100)
    record('剪贴板能恢复原内容', clipboard.readText() === originalClipboard, `恢复为 ${JSON.stringify(originalClipboard)}`)

    // ---- 5. 护栏：目标窗口关闭后必须识别出来 ----
    console.log('\n=== 5. 护栏 ===')
    {
      const doomed = new BrowserWindow({ width: 400, height: 160, x: 100, y: 500, show: true })
      await doomed.loadURL('data:text/html,<p>将被关闭</p>')
      await clickToForeground(doomed)
      const doomedHandle = nativeHandle(doomed)
      doomed.destroy()
      await wait(500)
      let closeReturn = null
      try {
        closeReturn = await new Window(providerRegistry, doomedHandle).focus()
      } catch { /* 抛错也算识别出来 */ }
      const afterClose = await foreground()
      // 关键断言：不论 focus 返回什么，**复核必须识别出前台没变到那个句柄上**。
      record('目标已关闭时复核能拦下（不盲打）', afterClose !== doomedHandle,
        `focus 返回=${String(closeReturn)}，复核前台=${afterClose}（目标 ${doomedHandle}）`)
    }

    main.destroy()
    external.destroy()
  }
}

app.whenReady().then(run).then(() => {
  const failed = results.filter((item) => !item.pass)
  console.log(`\n=== 结果：${String(results.length - failed.length)}/${String(results.length)} 通过 ===`)
  if (failed.length) {
    console.log('失败项：')
    for (const item of failed) console.log(`  - ${item.label}: ${item.detail}`)
  }
  app.exit(failed.length ? 1 : 0)
}).catch((error) => {
  console.error('[verify] FAIL', error)
  app.exit(1)
})
