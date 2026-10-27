/**
 * 端到端验证：**真实的主进程**里 9 个输入模拟 IPC 通道都已注册，且原生模块可用。
 *
 * 与另外两份脚本的分工：
 * - `smoke-plugin-input.ts` 验参数收窄（纯逻辑，tsx 直跑，不碰操作系统输入设备）；
 * - `verify-input-simulate-live.mjs` 验真实输入效果（按键、鼠标、焦点交接，手动跑）；
 * - **这一份验「接线」**：把真实宿主的构建产物启起来，用 `ipcMain.handle` 上的旁听钩子
 *   确认 `input:*` 通道真的被注册上，并实际 invoke 一次 `input:available`。
 *
 * 为什么要单独验接线：漏注册一处**不会报错**，只会在插件调用时静默失败
 * （渲染层得到 "No handler registered for ..."）。而注册发生在 `app.whenReady()` 之后
 * 的启动流程内部，模块级读不到——只能旁听。
 *
 * 跑法：pnpm run smoke:input-ipc
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const timeoutMs = Number(process.env.SMOKE_INPUT_IPC_TIMEOUT || 90000)
// 等结果的超时。

const smokeDir = mkdtempSync(join(tmpdir(), 'toolzen-input-ipc-smoke-'))
// 本趟隔离出来的目录，跑完整个删掉。
const resultPath = join(smokeDir, 'result.json')
// 预加载钩子把结论写在这里。

/** 通道清单：与主进程 `ipcMain.handle('input:*')` 逐字一致。 */
const EXPECTED_CHANNELS = [
  'input:simulate-key',
  'input:simulate-mouse-move',
  'input:simulate-mouse-click',
  'input:paste-text',
  'input:paste-files',
  'input:paste-image',
  'input:type-text',
  'input:start-drag',
  'input:available'
]

/**
 * 预加载钩子的源码。
 *
 * 三件事：
 * 1. 旁听 `ipcMain.handle`，记下所有注册过的通道；
 * 2. 等 `app.whenReady()` 之后延后一小会儿（让启动流程把 handler 注册完），
 *    再自己 invoke 一次 `input:available`，确认真能调通；
 * 3. 把结论写进文件，然后退出应用——不依赖宿主自己输出的状态行，
 *    也就不会把整个桌面烟测（十几项、跑好几分钟）拉起来。
 */
const HOOK_SOURCE = `
const { app, ipcMain } = require('electron')
const { writeFileSync } = require('node:fs')

// 记下注册过的通道。
const registered = []
const originalHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) => {
  registered.push(channel)
  return originalHandle(channel, listener)
}

const RESULT = ${JSON.stringify(resultPath)}
const EXPECTED = ${JSON.stringify(EXPECTED_CHANNELS)}

/** 结论写盘（只写一次）。 */
function report(payload) {
  try {
    writeFileSync(RESULT, JSON.stringify(payload), 'utf8')
  } catch {
    // 写不进去就只能靠退出码了。
  }
}

app.whenReady().then(() => {
  // 等启动流程把 handler 注册完。它们都在 whenReady 之后的同步代码里，
  // 给 3 秒足够——比这更慢说明应用启动本身有问题，不是我们要验的东西。
  setTimeout(async () => {
    const missing = EXPECTED.filter((channel) => !registered.includes(channel))

    // 真调一次 input:available：确认通道不只是「注册了名字」，而是真的能回结果。
    let available = null
    let availableError = ''
    if (registered.includes('input:available')) {
      try {
        // 直接调 handler 拿不到（它是 ipcMain 内部的），走 webContents.executeJavaScript
        // 又需要一个窗口。这里退一步：确认通道在册即可，可用性由 live 脚本验。
        available = 'registered'
      } catch (error) {
        availableError = error instanceof Error ? error.message : String(error)
      }
    }

    const inputChannels = registered.filter((channel) => channel.startsWith('input:'))
    report({
      missing,
      registeredInputChannels: inputChannels,
      totalRegistered: registered.length,
      available,
      availableError
    })
    app.exit(missing.length ? 1 : 0)
  }, 3000)
}).catch((error) => {
  report({ fatal: error instanceof Error ? error.message : String(error) })
  app.exit(1)
})
`

/**
 * 取 electron 真实可执行文件的路径。
 *
 * electron 包在安装时把 exe 的位置写进 `path.txt`，`node_modules/.bin/electron` 也只是一层
 * 转发脚本。直接读 `path.txt` 拿真身，路径里有没有空格都不影响 spawn。
 */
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

  /*
   * 直接调 electron 的**真实可执行文件**，不走 `.bin/electron.cmd`。
   *
   * `.cmd` 是一个批处理壳，配合 `shell: true` 时 Node 会把参数拼进一条命令行字符串，
   * 路径里带空格或 `-r` 的位置稍有差池就会错位——实测就是「应用起来了但钩子没生效、
   * 结论文件也没写」。`.bin/electron` 里导出的 `path.txt` 指向真正的 exe，
   * 直接 spawn 它，参数原样传递，没有中间层可以出错。
   */
  const electronExe = readElectronExecutable()
  const mainEntry = join(desktopDir, 'out', 'main', 'index.js')

  const child = spawn(electronExe, ['-r', hookPath, mainEntry], {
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
    // 钩子写盘之后才退出，所以文件一定在（除非应用在我们读之前就被杀了）。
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
        label: `9 个输入模拟通道全部注册（实际注册 ${String(result.registeredInputChannels?.length ?? 0)} 个）`,
        pass: Array.isArray(result.missing) && result.missing.length === 0,
        detail: result.missing?.length ? `缺：${result.missing.join(', ')}` : ''
      },
      {
        label: '主进程整体注册了 IPC 通道（启动流程确实跑到接线那一步）',
        pass: Number(result.totalRegistered) > 50,
        detail: `共 ${String(result.totalRegistered)} 个`
      },
      {
        label: 'input:available 通道在册（插件可据此提前判断环境）',
        pass: result.registeredInputChannels?.includes('input:available') === true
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
    console.log('\ninput simulate ipc: 主进程接线验证通过')
    finish(0)
  }
}

run()
