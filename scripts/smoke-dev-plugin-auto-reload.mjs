import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 调试插件「改完 dist 自动生效」的端到端烟测。
 *
 * 单独一条脚本而不是塞进 smoke-developer-window：那边要起开发者专区窗口、拖拽登记、
 * 标题栏拖动，链路长、还依赖服务端角色；这里要验的只有一件事——不点「重新加载」，
 * 只往 dist 里写文件，登记表的 revision 会不会自己往前走。
 *
 * 断言口径：
 *   1. 改一个真实产物文件 → revision 自动 +1，入口地址带上新 revision（否则 import 拿到旧模块）
 *   2. 一次构建的连串写入只算一次（防抖）
 *   3. 移除登记后再改文件，不会又冒出一条登记
 *   4. 目录被整个删掉再重建（构建器 clean），监听能自己接回来
 *
 * 跑法：pnpm run smoke:dev-plugin-auto-reload
 */
const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = join(desktopDir, 'out', 'main', 'index.js')
// 构建产物入口。
const exampleDir = resolve(process.cwd(), 'plugin-api-example', 'dist')
// 示例插件产物，作为被监听的 dist 来源。
const debugPort = Number(process.env.SMOKE_AUTO_RELOAD_PORT || 9335)
// CDP 调试端口。
const smokeDataDir = mkdtempSync(join(tmpdir(), 'toolzen-autoreload-'))
// 临时数据目录。
const smokeDataPath = join(smokeDataDir, 'toolzen-data.json')
// 临时数据文件。
const pluginDir = join(smokeDataDir, 'watched_plugin')
// 被监听的插件目录（示例产物的副本，改它的文件不影响仓库）。
const smokeUser = { id: 1, username: 'reload_smoke', nickname: '自动重载烟测', email: 'reload@smoke.test', role: 'developer', createdAt: new Date().toISOString() }
// 当前登录账号：角色要开发者，否则主进程拒绝读取调试插件。

/** 断言失败即中断，并给出可读原因。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 等一会儿，把时间让给渲染层与监听。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 反复取调试目标列表，直到某个目标满足条件或超时。 */
async function waitForTarget(match, description, waitMs = 40000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let lastSeen = []
  // 最近一次看到的目标地址，仅用于失败诊断。
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      // 调试目标列表响应。
      const targets = await response.json()
      // 当前所有调试目标。
      lastSeen = targets.map((item) => item.url)
      const hit = targets.find((item) => item.type === 'page' && match(item))
      // 命中的目标。
      if (hit) return hit
    } catch {
      // 端口还没起来，继续等。
    }
    await settle(300)
  }
  throw new Error(`等不到${description}，当前目标：${JSON.stringify(lastSeen)}`)
}

/** 连上一个调试目标，返回可以发 CDP 命令的会话。 */
function openSession(wsUrl) {
  return new Promise((done, fail) => {
    const socket = new WebSocket(wsUrl)
    // 与该渲染进程的调试连接。
    const pending = new Map()
    // 尚未收到回复的命令。
    let nextId = 1
    // 命令自增编号。
    socket.addEventListener('message', (event) => {
      const payload = JSON.parse(event.data)
      // 一条 CDP 消息（可能是命令回复，也可能是事件）。
      const entry = pending.get(payload.id)
      if (!entry) return
      pending.delete(payload.id)
      if (payload.error) entry.fail(new Error(payload.error.message))
      else entry.done(payload.result)
    })
    socket.addEventListener('error', () => fail(new Error('调试连接失败：' + wsUrl)))
    socket.addEventListener('open', () => done({
      send(method, params) {
        const id = nextId++
        // 本次命令编号。
        return new Promise((doneSend, failSend) => {
          pending.set(id, { done: doneSend, fail: failSend })
          socket.send(JSON.stringify({ id, method, params }))
        })
      },
      close() {
        try {
          socket.close()
        } catch {
          /* 已经关了 */
        }
      }
    }))
    setTimeout(() => fail(new Error('调试连接超时：' + wsUrl)), 10000)
  })
}

/** 在页面里求值，把异常原样抛回来。 */
async function evaluate(session, expression) {
  const result = await Promise.race([
    session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
    settle(20000).then(() => Promise.reject(new Error('页面求值一直没有返回：' + expression.slice(0, 120))))
  ])
  // 求值结果。
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面求值异常')
  }
  return result.result.value
}

/** 结束子进程及其子孙进程。 */
function cleanup(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)
  assert(existsSync(join(exampleDir, 'manifest.json')), '缺少示例插件产物：' + exampleDir)

  cpSync(exampleDir, pluginDir, { recursive: true })
  const manifestPath = join(pluginDir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, code: 'auto_reload_smoke', name: '自动重载烟测' }, null, 2), 'utf8')
  writeFileSync(smokeDataPath, JSON.stringify({ users: [smokeUser], currentUserId: smokeUser.id, settings: { theme: 'light', serverToken: 'smoke-token' } }, null, 2), 'utf8')

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    env: { ...process.env, TOOLZEN_DATA_PATH: smokeDataPath, TOOLZEN_SMOKE_SHORTCUT: process.env.SMOKE_AUTO_RELOAD_SHORTCUT || 'CommandOrControl+Alt+Shift+F10' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 桌面端子进程。
  let output = ''
  // 子进程输出，失败时一起打出来。
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })

  const timer = setTimeout(() => {
    console.error(output)
    cleanup(child)
    process.exit(1)
  }, 180000)
  // 整体超时句柄；到点直接红掉，避免进程悬挂把后续构建挤爆内存。
  timer.unref?.()

  let session = null
  // 主窗体调试会话。
  let developerSession = null
  // 开发者专区窗口调试会话：登记与移除这两个通道只对它开放。
  try {
    const target = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程')
    session = await openSession(target.webSocketDebuggerUrl)
    await settle(1800)

    // ---- 0. 登记目录：走真实 IPC ----
    // addDevPluginPaths 只认开发者专区窗口的发送者（它直接吃渲染层给的绝对路径），
    // 这里先把专区窗口开出来，用它的会话登记，之后的查询仍回主窗体做。
    await evaluate(session, 'window.toolzen.openDeveloperWindow()')
    const developerTarget = await waitForTarget((item) => item.url.includes('window=developer'), '开发者专区窗口')
    developerSession = await openSession(developerTarget.webSocketDebuggerUrl)
    await settle(1200)

    const added = await evaluate(developerSession, `window.toolzen.addDevPluginPaths([${JSON.stringify(pluginDir)}])`)
    assert(added.records.length === 1, '登记调试插件目录失败：' + JSON.stringify(added))
    const code = added.records[0].code
    // 本次登记的插件编码。
    const initial = added.devPlugins.find((item) => item.code === code)
    assert(initial && initial.revision === 1, '首次登记后 revision 应当是 1：' + JSON.stringify(initial))
    assert(initial.entryUrl.includes('?r=1'), '入口地址应当带 r=1：' + initial.entryUrl)

    // ---- 1. 改一个真实产物文件：不点重新加载，revision 要自己往前走 ----
    writeFileSync(join(pluginDir, 'index.js'), readFileSync(join(pluginDir, 'index.js'), 'utf8') + '\n// auto reload smoke\n', 'utf8')
    // 防抖 600ms，留足余量。
    await settle(2500)
    const afterOne = await evaluate(session, 'window.toolzen.listDevPlugins()')
    const recordOne = afterOne.devPlugins.find((item) => item.code === code)
    // 改一次之后的登记。
    assert(recordOne, '自动重载后这个调试插件从列表里消失了')
    assert(recordOne.revision === 2, '改一次 dist 之后 revision 应当自动变成 2（不点重新加载），实际 ' + recordOne.revision)
    assert(recordOne.entryUrl.includes('?r=2'), '入口地址应当换成 r=2，否则 import 拿到的还是旧模块：' + recordOne.entryUrl)
    console.log('自动重载：改一次文件 → r=' + recordOne.revision)

    // ---- 2. 一次构建的连串写入只能算一次 ----
    for (let index = 0; index < 5; index += 1) {
      writeFileSync(join(pluginDir, 'chunk-' + index + '.js'), 'export default ' + index + '\n', 'utf8')
      await settle(40)
    }
    await settle(2500)
    const afterBurst = await evaluate(session, 'window.toolzen.listDevPlugins()')
    const recordBurst = afterBurst.devPlugins.find((item) => item.code === code)
    // 连串写入之后的登记。
    assert(recordBurst.revision === 3, '一次构建写多个文件应当合并成一次重载（期望 3），实际 ' + recordBurst.revision)
    console.log('自动重载：连写 5 个文件 → r=' + recordBurst.revision)

    // ---- 3. 移除登记之后，再改文件不该又冒出来 ----
    const removed = await evaluate(developerSession, `window.toolzen.removeDevPlugin(${JSON.stringify(code)})`)
    assert(!removed.devPlugins.some((item) => item.code === code), '移除调试插件失败：' + JSON.stringify(removed.devPlugins))
    writeFileSync(join(pluginDir, 'index.js'), 'export default { removed: true }\n', 'utf8')
    await settle(1800)
    const afterRemove = await evaluate(session, 'window.toolzen.listDevPlugins()')
    assert(!afterRemove.devPlugins.some((item) => item.code === code), '移除之后监听还在，插件又被自动登记回来了')

    // ---- 4. 目录被整个删掉再重建（构建器 clean）：监听要自己接回来 ----
    const reAdded = await evaluate(developerSession, `window.toolzen.addDevPluginPaths([${JSON.stringify(pluginDir)}])`)
    assert(reAdded.records.length === 1, '重新登记失败：' + JSON.stringify(reAdded))
    const beforeClean = reAdded.devPlugins.find((item) => item.code === code)?.revision
    // 删掉重建之前的 revision。
    assert(typeof beforeClean === 'number', '重新登记后读不到 revision')

    rmSync(pluginDir, { recursive: true, force: true })
    await settle(400)
    // 构建器 clean 之后会重新 mkdir 再落文件，这里照着来。
    mkdirSync(pluginDir, { recursive: true })
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, code: 'auto_reload_smoke', name: '自动重载烟测' }, null, 2), 'utf8')
    writeFileSync(join(pluginDir, 'index.js'), 'export default { rebuilt: true }\n', 'utf8')
    // 父目录事件 + 重挂 + 防抖，留足余量。
    await settle(2600)
    writeFileSync(join(pluginDir, 'index.js'), 'export default { rebuilt: 2 }\n', 'utf8')
    await settle(2500)
    const afterClean = await evaluate(session, 'window.toolzen.listDevPlugins()')
    const recordClean = afterClean.devPlugins.find((item) => item.code === code)
    // 目录重建之后的登记。
    assert(recordClean, '目录重建后这个调试插件不见了')
    assert(recordClean.revision > beforeClean, '目录被删掉重建之后监听应当自己接回来，revision 要大于 ' + beforeClean + '，实际 ' + recordClean.revision)
    console.log('自动重载：目录删掉重建 → r=' + recordClean.revision)

    console.log('smoke-dev-plugin-auto-reload: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    session?.close()
    developerSession?.close()
    cleanup(child)
    rmSync(smokeDataDir, { recursive: true, force: true })
    // 监听器挂在主进程里，烟测跑完必须显式退出，别把进程留在后台吃内存。
    setTimeout(() => process.exit(process.exitCode || 0), 200)
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
