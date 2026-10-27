/**
 * 端到端验证：**真实的主进程**里 10 个文档型数据库通道都已注册。
 *
 * 与 `smoke-plugin-db.ts` 的分工：那个验存储逻辑（纯函数 + 临时目录真读写），
 * 这个验**接线**——通道名是否逐字对上、有没有漏注册一处。
 *
 * 漏注册不会报错，只会在插件调用时静默失败（渲染层得到 "No handler registered"），
 * 而注册发生在 `app.whenReady()` 之后，模块级读不到——只能旁听。
 *
 * 跑法：pnpm run smoke:plugin-db-ipc
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const timeoutMs = Number(process.env.SMOKE_DB_IPC_TIMEOUT || 90000)
// 等结果的超时。

const smokeDir = mkdtempSync(join(tmpdir(), 'toolzen-db-ipc-smoke-'))
// 本趟隔离出来的目录，跑完整个删掉。
const resultPath = join(smokeDir, 'result.json')
// 预加载钩子把结论写在这里。

/** 通道清单：与主进程 `ipcMain.handle('db:*')` 逐字一致。 */
const EXPECTED_CHANNELS = [
  'db:get-document',
  'db:put-document',
  'db:remove-document',
  'db:bulk-documents',
  'db:all-documents',
  'db:post-attachment',
  'db:get-attachment',
  'db:get-attachment-type',
  'db:remove-attachment',
  'db:storage-usage'
]

/** 预加载钩子：旁听 ipcMain.handle，等启动流程跑完再把结论写盘。 */
const HOOK_SOURCE = `
const { app, ipcMain } = require('electron')
const { writeFileSync } = require('node:fs')

const registered = []
const originalHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) => {
  registered.push(channel)
  return originalHandle(channel, listener)
}

const RESULT = ${JSON.stringify(resultPath)}
const EXPECTED = ${JSON.stringify(EXPECTED_CHANNELS)}

/** 结论写盘。 */
function report(payload) {
  try { writeFileSync(RESULT, JSON.stringify(payload), 'utf8') } catch { /* 写不进去只能靠退出码 */ }
}

app.whenReady().then(() => {
  setTimeout(() => {
    const missing = EXPECTED.filter((channel) => !registered.includes(channel))
    report({
      missing,
      registeredDbChannels: registered.filter((channel) => channel.startsWith('db:')),
      totalRegistered: registered.length
    })
    app.exit(missing.length ? 1 : 0)
  }, 3000)
}).catch((error) => {
  report({ fatal: error instanceof Error ? error.message : String(error) })
  app.exit(1)
})
`

/** 取 electron 真实可执行文件（读 path.txt，避开 .cmd + shell 的参数错位）。 */
function readElectronExecutable() {
  const electronPkgDir = join(desktopDir, 'node_modules', 'electron')
  const pathTxt = join(electronPkgDir, 'path.txt')
  try {
    const relative = readFileSync(pathTxt, 'utf8').trim()
    if (relative) return join(electronPkgDir, 'dist', relative)
  } catch {
    // 读不到就退回 .bin 那层。
  }
  return join(desktopDir, 'node_modules', '.bin', 'electron')
}

/** 清理隔离目录。 */
function cleanup() {
  try {
    rmSync(smokeDir, { recursive: true, force: true })
  } catch {
    // 清理失败不影响结论。
  }
}

/** 主流程。 */
function run() {
  const hookPath = join(smokeDir, 'hook.cjs')
  writeFileSync(hookPath, HOOK_SOURCE, 'utf8')

  const child = spawn(readElectronExecutable(), ['-r', hookPath, join(desktopDir, 'out', 'main', 'index.js')], {
    cwd: desktopDir,
    windowsHide: true,
    env: {
      ...process.env,
      // 与既有桌面烟测同一套隔离方式：不碰用户的真实数据。
      TOOLZEN_USER_DATA_PATH: join(smokeDir, 'toolzen-data.json')
    }
  })

  let stderr = ''
  let settled = false

  /** 收尾。 */
  const finish = (code, message) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    try {
      child.kill()
    } catch {
      // 已经退了。
    }
    if (message) console.error(message)
    cleanup()
    process.exitCode = code
  }

  const timer = setTimeout(() => {
    finish(1, `\n  ❌ 超时 ${String(timeoutMs)}ms 没拿到结论。stderr 片段：\n${stderr.slice(-1500)}`)
  }, timeoutMs)

  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8')
  })

  child.on('error', (error) => {
    finish(1, `\n  ❌ 启动失败：${error.message}`)
  })

  child.on('close', () => {
    if (settled) return
    let raw = ''
    try {
      raw = readFileSync(resultPath, 'utf8')
    } catch {
      finish(1, `\n  ❌ 钩子没写出结论。stderr 片段：\n${stderr.slice(-1500)}`)
      return
    }
    let result
    try {
      result = JSON.parse(raw)
    } catch (error) {
      finish(1, `\n  ❌ 结论不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    evaluate(result)
  })

  /** 判定结论。 */
  function evaluate(result) {
    if (result.fatal) {
      finish(1, `\n  ❌ 钩子报错：${result.fatal}`)
      return
    }
    const checks = [
      {
        label: `10 个 db 通道全部注册（实际注册 ${String(result.registeredDbChannels?.length ?? 0)} 个）`,
        pass: Array.isArray(result.missing) && result.missing.length === 0,
        detail: result.missing?.length ? `缺：${result.missing.join(', ')}` : ''
      },
      {
        label: '主进程整体注册了 IPC 通道（启动流程确实跑到接线那一步）',
        pass: Number(result.totalRegistered) > 50,
        detail: `共 ${String(result.totalRegistered)} 个`
      }
    ]
    for (const item of checks) {
      console.log(`  ${item.pass ? '✅' : '❌'} ${item.label}${item.detail ? ' — ' + item.detail : ''}`)
    }
    const failed = checks.filter((item) => !item.pass)
    if (failed.length) {
      finish(1, `\n  ❌ ${String(failed.length)} 项失败`)
      return
    }
    console.log('\nplugin db ipc: 主进程接线验证通过')
    finish(0)
  }
}

run()
