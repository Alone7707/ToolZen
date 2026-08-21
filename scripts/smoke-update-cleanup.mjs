import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

/**
 * 应用更新缓存清理冒烟。
 *
 * 起真实构建产物，把 TEMP / TMPDIR 指到隔离沙盒里，再看启动时那一趟
 * cleanupApplicationUpdateDirectory() 到底删了什么、留了什么。
 *
 * 之所以值得单独一个脚本：这是唯一一处会主动 unlink 用户磁盘上文件的逻辑，
 * 而它要删的东西（两百兆的安装包）就躺在「正在运行的客户端自己」旁边。
 * 三条保命线各自都有对应断言：
 * - 历史安装包和 .download 半成品要删掉；
 * - 正在运行的自己（process.execPath / APPIMAGE）绝不能删——Linux 的 AppImage 更新
 *   就是直接跑在这个目录里，删掉等于把用户刚更新好的客户端从盘上抹掉；
 * - 子目录一概不碰，别让清缓存变成递归删除。
 *
 * 没覆盖的一段：下载完成、拉起安装器之前那次 cleanup(installerPath)。那条路要真实的
 * 服务端发布记录和一次真实下载，成本太高，这里只测启动这一趟。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录。
const mainBundle = resolve(desktopDir, 'out', 'main', 'index.js')
// 主进程构建产物。
const sandboxDir = resolve(process.cwd(), 'data', 'smoke-update-cleanup')
// 与真实环境隔离的冒烟沙盒。
const fakeTempDir = resolve(sandboxDir, 'temp')
// 冒充系统临时目录，客户端的 app.getPath('temp') 会落到这里。
const updatesDir = resolve(fakeTempDir, 'AToolBox', 'updates')
// 被测的更新缓存目录。
const smokeDataPath = resolve(sandboxDir, 'atoolbox-data.json')
// 隔离的应用数据文件。
const timeoutMs = 90000
// 整体超时。
const startedAt = Date.now()
// 起始时刻，用于日志里的相对耗时。

/** 断言条件成立，否则终止冒烟。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 带相对耗时的进度日志。 */
function log(message) {
  console.log(`[${String(Date.now() - startedAt).padStart(6)}ms] ${message}`)
}

/** 等待指定毫秒数。 */
async function delay(ms) {
  await new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

/** 当前平台上 electron 可执行文件的文件名，即客户端里 basename(process.execPath) 的值。 */
function electronBinaryName() {
  const pathFile = resolve(process.cwd(), 'node_modules', 'electron', 'path.txt')
  // electron 包里记录二进制相对路径的文件。
  assert(existsSync(pathFile), '找不到 node_modules/electron/path.txt，无法推断 electron 可执行文件名')
  return basename(readFileSync(pathFile, 'utf8').trim().replace(/\\/g, '/'))
}

/** 重建沙盒并铺好这一轮的测试文件。 */
function prepareSandbox(selfName, appImageName) {
  rmSync(sandboxDir, { recursive: true, force: true })
  mkdirSync(updatesDir, { recursive: true })
  mkdirSync(resolve(updatesDir, 'nested'), { recursive: true })

  // 该被删掉的：上个版本的安装包（三个平台的产物各来一个）与崩溃留下的下载半成品。
  const doomed = [
    'AToolBox-Setup-0.0.1-x64.exe',
    'AToolBox-0.0.1-x64.dmg',
    'AToolBox-Setup-0.0.2-x64.exe.5f1c8a3e.download'
  ]
  for (const name of doomed) writeFileSync(resolve(updatesDir, name), 'stale installer', 'utf8')

  // 该留下的：正在运行的自己（execPath 和 APPIMAGE 两条），以及一个子目录及其内容。
  const spared = [selfName, appImageName]
  for (const name of spared) writeFileSync(resolve(updatesDir, name), 'running app', 'utf8')
  writeFileSync(resolve(updatesDir, 'nested', 'inner.txt'), 'do not touch', 'utf8')

  writeFileSync(smokeDataPath, JSON.stringify({ plugins: [], settings: { theme: 'light', autoUpdate: false } }, null, 2), 'utf8')
  return { doomed, spared }
}

/** 结束子进程及其子孙进程。 */
function cleanup(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)

  const selfName = electronBinaryName()
  // 客户端进程自己的可执行文件名。
  const appImageName = 'AToolBox-0.0.3-x64.AppImage'
  // 冒充「正在运行的 AppImage」的文件名，通过 APPIMAGE 环境变量告知客户端。
  const { doomed, spared } = prepareSandbox(selfName, appImageName)
  log(`沙盒就绪：待删 ${doomed.length} 个，应留 ${spared.length} 个 + 一个子目录`)

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), desktopDir], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      // Windows 认 TMP/TEMP，POSIX 认 TMPDIR；Electron 的 app.getPath('temp') 最终读的就是它们。
      TMP: fakeTempDir,
      TEMP: fakeTempDir,
      TMPDIR: fakeTempDir,
      ATOOLBOX_DATA_PATH: smokeDataPath,
      // 别抢用户真实的全局快捷键。
      ATOOLBOX_SMOKE_SHORTCUT: process.env.SMOKE_UPDATE_CLEANUP_SHORTCUT || 'CommandOrControl+Alt+Shift+F9',
      // 冒充 Linux 下由 AppImage 启动的场景，验证那条保命分支。
      APPIMAGE: resolve(updatesDir, appImageName)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 桌面端子进程。
  let output = ''
  // 子进程输出，失败时一起打出来。
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  child.on('exit', (code) => { output += `\n[exit ${code}]` })

  try {
    // 轮询等清理那一趟跑完：三个待删文件都不见了就说明遍历已经走完整个目录。
    const deadline = Date.now() + timeoutMs
    // 轮询截止时刻。
    let cleaned = false
    // 待删文件是否已全部消失。
    while (Date.now() < deadline) {
      if (doomed.every((name) => !existsSync(resolve(updatesDir, name)))) { cleaned = true; break }
      await delay(250)
    }
    assert(cleaned, '等到超时，历史安装包仍然留在更新目录里：' + doomed.filter((name) => existsSync(resolve(updatesDir, name))).join('、'))
    log('历史安装包与 .download 半成品都清掉了')

    for (const name of spared) {
      assert(existsSync(resolve(updatesDir, name)), `正在运行的 ${name} 被误删了——AppImage 场景下这等于抹掉用户刚更新好的客户端`)
    }
    log('正在运行的自己（execPath 与 APPIMAGE 两条）都保住了')

    assert(existsSync(resolve(updatesDir, 'nested', 'inner.txt')), '子目录里的文件被删了，清理逻辑不该递归')
    log('子目录没被碰')

    assert(
      /Update cache cleaned: removed 3, in use 0/.test(output),
      '主进程没有打出预期的清理日志，可能压根没走到这段逻辑。实际输出：\n' + output
    )
    log('主进程日志确认删了 3 个、0 个被占用')

    console.log('smoke-update-cleanup: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    cleanup(child)
    rmSync(sandboxDir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
