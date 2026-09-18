import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 退出竞态冒烟：主窗体销毁后，不能再有定时器挂在那个废对象上。
 *
 * 兜的是这个崩溃：更新下载完自动拉起安装包，安装器抢走焦点让主窗体失焦、武装最长 350ms 的
 * 失焦守卫，而安装器起来后 300ms 就 app.quit()。窗口先销毁，守卫定时器随后烧到
 * mainWindow.isFocused() 上，主进程抛 Object has been destroyed，用户看到的就是那个
 * 「A JavaScript error occurred in the main process」弹窗——更新装完了，但最后一眼是个报错框。
 *
 * 为什么当初没人收摊：清定时器的代码挂在 window-all-closed 里，而 Electron 只在「关完窗还不打算
 * 退出」时才发那个事件，显式 app.quit() 是不发的。加上 mainWindow 销毁后仍是真值，
 * isMainWindowPresented() 把「已经销毁」当成了「正在呈现」，`?.` 一路放行。
 *
 * 断言的是不变量，不是「这一次有没有崩」。守卫到点能不能正好落在「窗口已销毁、进程还没走完」
 * 那道缝里是台机器一个数，拿它当判据只会得到一个时不时飘绿的测试。所以主进程在 will-quit
 * （此时窗口已销毁，正是那段危险窗口期）上报三位，这里逐位检查。
 *
 * 反向验证过：把 isMainWindowPresented 的 isDestroyed 判断和 createWindow 里的 'closed'
 * 挂钩去掉，这个脚本必须失败（windowCleared / guardCleared 变成 false）。改动那两处之后
 * 请重跑一遍再确认它还红——绿得太容易的回归测试通常什么都没测。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录。
const mainBundle = resolve(desktopDir, 'out', 'main', 'index.js')
// 主进程构建产物。
const sandboxDir = resolve(process.cwd(), 'data', 'smoke-quit-race')
// 与真实环境隔离的冒烟沙盒。
const userDataDir = resolve(sandboxDir, 'user-data')
// 冒充 userData 的目录，通过 TOOLZEN_USER_DATA_PATH 注入（app.setPath 会盖掉 --user-data-dir）。
const smokeDataPath = resolve(sandboxDir, 'toolzen-data.json')
// 隔离的应用数据文件。
const launchTimeoutMs = Number(process.env.SMOKE_QUIT_RACE_TIMEOUT || 45000)
// 等子进程自己退出的上限。崩了的话主进程会弹一个模态错误框、卡在那里不退，只能靠这个超时兜。
const deadApiBaseUrl = 'http://127.0.0.1:9'
// 一个没人监听的地址：这一轮不该产生任何真实网络往来，更新检查也不该打到线上服务器。

/** 断言条件成立，否则终止冒烟。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 铺一份最小可用的本地数据。自动更新关掉：这一轮测的是退出收摊，不是更新链路。 */
function seedData() {
  writeFileSync(smokeDataPath, JSON.stringify({
    users: [],
    currentUserId: null,
    plugins: [],
    settings: { theme: 'light', autoUpdate: false, apiBaseUrl: deadApiBaseUrl }
  }, null, 2), 'utf8')
}

/** 结束子进程及其子孙进程。 */
function stop(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

/** 起一轮桌面端，等它自己退出，返回退出码与全部输出。 */
async function launch() {
  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), desktopDir], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TOOLZEN_SMOKE_QUIT_RACE: '1',
      TOOLZEN_DATA_PATH: smokeDataPath,
      // 不能用 Chromium 的 --user-data-dir：主进程会 app.setPath 把它盖掉，读写的就是用户真实那份目录。
      TOOLZEN_USER_DATA_PATH: userDataDir,
      TOOLZEN_API_BASE_URL: deadApiBaseUrl,
      // 别抢用户真实的全局快捷键。
      TOOLZEN_SMOKE_SHORTCUT: process.env.SMOKE_QUIT_RACE_SHORTCUT || 'CommandOrControl+Alt+Shift+F7'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 桌面端子进程。
  let output = ''
  // 子进程输出，失败时一起打出来。
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })

  const exitCode = await new Promise((done, fail) => {
    const timer = setTimeout(() => {
      stop(child)
      // 超时本身就是一种失败形态：主进程崩了会弹模态框、拿着主线程不放，永远等不到退出。
      fail(new Error(`等了 ${launchTimeoutMs}ms 子进程还没退出，主进程很可能崩在了模态错误框上。输出：\n${output}`))
    }, launchTimeoutMs)
    // 放弃等待的定时器。
    child.once('error', (error) => { clearTimeout(timer); fail(error) })
    child.once('exit', (code) => { clearTimeout(timer); done(code) })
  })
  return { exitCode, output }
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)
  rmSync(sandboxDir, { recursive: true, force: true })
  mkdirSync(userDataDir, { recursive: true })

  try {
    const { exitCode, output } = await launch()
    // 这一轮的退出码与全部输出。
    const match = output.match(/TOOLZEN_QUIT_RACE (\{[^\n]+\})/)
    // 主进程在 will-quit 上报的那一行。
    assert(match, '没等到 will-quit 的取样行，主进程可能压根没起来或提前挂了。输出：\n' + output)
    const report = JSON.parse(match[1])
    // 解析后的取样结果。

    // 探针自检放最前面：守卫没挂上的话，后两位无论真假都不说明任何事。
    assert(report.armedBeforeQuit === true, '退出前失焦守卫压根没挂上，这一轮是空过的（可见性锁或守卫时长改过？）：' + match[1])
    assert(report.windowCleared === true, '窗口销毁后 mainWindow 还指着那个废对象，isMainWindowPresented 会把它当成正在呈现，定时器一碰就是 Object has been destroyed：' + match[1])
    assert(report.guardCleared === true, '窗口已经销毁，失焦守卫定时器还挂着——它到点就会烧到废对象上，正是更新装完弹报错框的那条路：' + match[1])

    // 万一时序真凑上了，崩溃会直接留在输出里，顺手也当一条判据。
    assert(!output.includes('Object has been destroyed'), '输出里出现了 Object has been destroyed：\n' + output)
    assert(!output.includes('Uncaught Exception'), '主进程抛了未捕获异常：\n' + output)
    assert(exitCode === 0, `子进程退出码是 ${exitCode}，正常收摊应当是 0。输出：\n${output}`)

    console.log('smoke-quit-race: ok（守卫已武装，窗口销毁后变量与定时器都收干净了）')
  } finally {
    rmSync(sandboxDir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
