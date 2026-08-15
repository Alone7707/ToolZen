import { app, BrowserWindow } from 'electron'
import { spawnSync } from 'node:child_process'
import { existsSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * 「装完软件不重启客户端就能搜到」的端到端冒烟。
 *
 * 拉起真实主进程（真实的目录监听、扫描与 IPC），在它运行期间往开始菜单丢一个真实
 * 快捷方式，然后在不重新加载界面、不手动调用 application:list 的前提下，
 * 断言这个应用自己出现在了搜索结果里。
 *
 * 这条路径正是历史上失效的地方：扫描一直是对的，但渲染层只在启动和登录时各拉一次
 * 列表，之后整个会话都不再更新，新装的软件必须重启客户端才搜得到。
 */

const probeName = 'ZZLiveProbe' + Date.now()
// 探针应用名，随机后缀避免与真实软件冲突。
const probePath = join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', probeName + '.lnk')
// 探针快捷方式路径：新装软件的快捷方式通常落在这里。

/** 断言失败时抛出可读错误。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 等待指定毫秒。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 通过 PowerShell 创建指向 notepad.exe 的真实快捷方式。 */
function createProbeShortcut() {
  const script = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${probePath}');$s.TargetPath='C:\\Windows\\System32\\notepad.exe';$s.Save()`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf-8', windowsHide: true, timeout: 20000 })
  assert(result.status === 0, '创建探针快捷方式失败：' + (result.stderr || result.status))
}

/** 在搜索框里填入关键词。 */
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

/** 判断搜索结果里有没有出现探针。 */
function buildProbePresenceScript() {
  return `document.body.innerText.includes(${JSON.stringify(probeName)})`
}

await import(pathToFileURL(resolve(process.cwd(), 'desktop-client', 'out', 'main', 'index.js')).href)

app.whenReady().then(async () => {
  let failure = null
  // 本次冒烟的失败原因。
  try {
    // 真实主进程也注册了 whenReady：这里排在它后面，再给建窗与首次数据加载留时间。
    await settle(6000)
    const mainWindow = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed() && item.getTitle() === 'AToolBox')
    // 主窗口。
    assert(mainWindow, '未找到主窗口')
    assert(!existsSync(probePath), '探针快捷方式已存在，请重试：' + probePath)

    const injected = await mainWindow.webContents.executeJavaScript(buildSearchScript(probeName))
    assert(injected === 'OK', '搜索框注入失败：' + injected)
    await settle(1200)
    const foundBefore = await mainWindow.webContents.executeJavaScript(buildProbePresenceScript())
    assert(!foundBefore, '探针在创建前就被搜到，测试前提不成立')

    // 界面保持原样：不重新加载、不手动拉列表，完全靠主进程的目录监听把新应用推过来。
    createProbeShortcut()
    assert(existsSync(probePath), '探针快捷方式创建后不存在')

    // 防抖 800ms + 扫描 + 推送，给足余量。
    let foundAfter = false
    // 探针是否已经出现在界面上。
    for (let attempt = 0; attempt < 20 && !foundAfter; attempt += 1) {
      await settle(500)
      // 重新触发一次搜索渲染即可，列表数据本身由主进程主动推送更新。
      await mainWindow.webContents.executeJavaScript(buildSearchScript(probeName))
      foundAfter = await mainWindow.webContents.executeJavaScript(buildProbePresenceScript())
    }
    assert(foundAfter, '运行期新增的快捷方式没有自动出现在界面上（目录监听或渲染层订阅失效）')

    console.log('smoke-app-live-watch: ok (探针 ' + probeName + ' 在不重启客户端的情况下被搜到)')
  } catch (error) {
    failure = error
    console.error(error instanceof Error ? error.message : String(error))
  } finally {
    try { if (existsSync(probePath)) unlinkSync(probePath) } catch {}
    app.exit(failure ? 1 : 0)
  }
})
