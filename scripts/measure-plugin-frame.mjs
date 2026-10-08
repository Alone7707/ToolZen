/**
 * 实测插件页的像素尺寸。
 *
 * 尺寸这件事**不该靠读 CSS 推断**：宽度受栅格列（app-shell 的 184px 首列）、媒体查询、
 * 以及插件页自身 padding 的影响；高度由主进程按内容自适应、又被屏幕工作区上限裁剪。
 * 这几层任意一层改了，纸面推算就会失准。所以这里开真窗口、进真插件页、量真像素。
 *
 * 量三样：
 *   1. 窗口尺寸（主进程 getBounds 报的 DIP）；
 *   2. 插件页容器（.plugin-page）的盒子——插件**真正能用的**那块区域；
 *   3. 宿主标题栏（.plugin-frame-bar）占掉多少。
 *
 * 用法：node scripts/measure-plugin-frame.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录。
const smokeDir = mkdtempSync(join(tmpdir(), 'toolzen-measure-'))
// 隔离的数据目录。

/** 结束子进程树。 */
function stop(child) {
  if (!child || !child.pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGKILL')
  child.unref()
}

function run() {
  return new Promise((resolveRun, rejectRun) => {
    const env = { ...process.env }
    // Electron 判断的是这个变量存不存在，置空串没用。
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), desktopDir], {
      cwd: process.cwd(),
      env: {
        ...env,
        TOOLZEN_SMOKE: '1',
        TOOLZEN_SMOKE_MEASURE_FRAME: '1',
        TOOLZEN_DATA_PATH: join(smokeDir, 'toolzen-data.json'),
        TOOLZEN_USER_DATA_PATH: join(smokeDir, 'user-data'),
        TOOLZEN_API_BASE_URL: 'http://127.0.0.1:1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    let status = null
    const consume = (chunk) => {
      output += chunk.toString()
      if (status) return
      const match = output.match(/TOOLZEN_SMOKE_STATUS (\{[^\n]+\})/)
      if (!match) return
      try {
        status = JSON.parse(match[1])
      } catch (error) {
        rejectRun(new Error('状态行不是合法 JSON：' + (error instanceof Error ? error.message : String(error))))
        return
      }
      resolveRun({ status, output: () => output, child })
    }
    child.stdout.on('data', consume)
    child.stderr.on('data', consume)
    child.on('exit', (code) => {
      if (status) return
      rejectRun(new Error(`客户端提前退出（exit ${code}）：\n` + output))
    })
    setTimeout(() => {
      if (status) return
      rejectRun(new Error('等状态行超时：\n' + output))
    }, 120000).unref()
  })
}

run()
  .then(({ status, output, child }) => {
    const result = status.pluginFrameMeasure
    stop(child)
    if (!result) {
      console.error('  ❌ 状态行里没有 pluginFrameMeasure：' + JSON.stringify(Object.keys(status)))
      console.error('--- 输出尾部 ---\n' + output().slice(-3000))
      process.exitCode = 1
      return
    }
    console.log(JSON.stringify(result, null, 2))
  })
  .catch((error) => {
    console.error('\n  ❌ ' + (error instanceof Error ? error.message : String(error)))
    process.exitCode = 1
  })
  .finally(() => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(smokeDir, { recursive: true, force: true })
        return
      } catch {
        spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},250)'], { stdio: 'ignore' })
      }
    }
  })
