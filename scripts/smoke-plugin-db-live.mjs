/**
 * 文档型数据库的**端到端**验证：真实主进程 + 真实 IPC + 真实磁盘。
 *
 * 前两份脚本各管一半：
 * - `smoke-plugin-db.ts` 验存储逻辑（纯函数 + 临时目录）；
 * - `smoke-plugin-db-ipc.mjs` 验通道有没有注册。
 *
 * 但两者合起来仍然证明不了「一个 HTTP 请求真的能从渲染层跑到磁盘再回来」——
 * 参数名对不上、pluginCode 注入没生效、返回值序列化出问题，都只有在真打一次时才暴露。
 *
 * 做法：主进程里起一个**只监听 127.0.0.1 的临时 HTTP 服务**（跑在钩子里），
 * 用窗口的 `webContents.executeJavaScript` 发 fetch，触发真实 `ipcRenderer.invoke`
 * → 真实 handler → 真实磁盘，再读回结果。
 *
 * 跑法：pnpm run smoke:plugin-db-live
 */
import { spawn } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录。
const timeoutMs = Number(process.env.SMOKE_DB_LIVE_TIMEOUT || 120000)
// 等结果的超时。

const smokeDir = mkdtempSync(join(tmpdir(), 'toolzen-db-live-smoke-'))
// 本趟隔离出来的目录，跑完整个删掉。
const resultPath = join(smokeDir, 'result.json')
// 结论写在这里。
const userDataDir = join(smokeDir, 'user-data')
// 隔离的宿主 userData **目录**（不是文件）。该环境变量决定 plugin-data 落在哪。

/**
 * 预加载钩子：主进程里起一个 HTTP 服务，让渲染层通过它发起真实的 IPC 调用。
 *
 * 为什么绕一道 HTTP 而不直接 `ipcMain.invoke`：`ipcMain.handle` 注册的 handler 只能由
 * **渲染进程**通过 `ipcRenderer.invoke` 触发，主进程内部没有公开的「调用自己 handler」的入口。
 * 而我们要验的正是「渲染层 → preload → IPC → handler → 磁盘」这整条链，
 * 所以必须有一个真实的渲染进程发起调用。HTTP 只是让这个测试窗口有个可以 await 的码头。
 */
const HOOK_SOURCE = `
const { app, BrowserWindow, ipcMain } = require('electron')
const { createServer } = require('node:http')
const { writeFileSync } = require('node:fs')

const RESULT = ${JSON.stringify(resultPath)}
let server
let win

/** 把结论写盘并退出。 */
function done(payload) {
  try { writeFileSync(RESULT, JSON.stringify(payload, null, 2), 'utf8') } catch { /* 退出码兜底 */ }
  app.exit(payload.failed ? 1 : 0)
}

app.whenReady().then(async () => {
  // 等启动流程把 handler 全部注册完。
  await new Promise((r) => setTimeout(r, 3000))

  server = createServer((req, res) => {
    // GET / 给测试窗口一个同源页面（fetch 才不会因为 opaque origin 被挡）。
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>db-smoke</title></head><body>ok</body></html>')
      return
    }
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}')
        globalThis.__lastBody = payload
        // 用隐藏窗口的渲染进程发起真实的 ipcRenderer.invoke。
        const value = await win.webContents.executeJavaScript(payload.script)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value }))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        try { writeFileSync(RESULT + '.last-error', message + '\\n' + String(globalThis.__lastBody?.script || ''), 'utf8') } catch { /* 兜底 */ }
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: message }))
      }
    })
  })

  await new Promise((resolvePort) => server.listen(0, '127.0.0.1', resolvePort))
  const port = server.address().port

  // 一个隐藏窗口：它只要有 preload 就能调 window.toolzen。
  //
  // 页面从**这个本地 http 服务**加载，而不是 data: URL —— data: 页面的 origin 是 opaque，
  // 对 http://127.0.0.1 的 fetch 会被当成跨源请求挡掉（实测 fetch failed，服务端根本没收到）。
  // 从同一个服务加载之后，页面与 /run 同源，fetch 才是普通请求。
  win = new BrowserWindow({
    width: 400, height: 300, show: false,
    webPreferences: { preload: ${JSON.stringify(join(desktopDir, 'out', 'preload', 'index.js'))}, contextIsolation: true, nodeIntegration: false }
  })
  await win.loadURL('http://127.0.0.1:' + String(port) + '/')
  const probe = await win.webContents.executeJavaScript('({ hasToolzen: typeof window.toolzen, hasDbPut: !!(window.toolzen && window.toolzen.dbPutDocument) })')

  /*
   * 只**报告**端口，不能退出——服务还要继续跑，等着外面发 /run 进来。
   * 之前这里调的是 done()（它内部 app.exit），结果端口刚写出去进程就没了，
   * 外面连上来只会得到 ECONNREFUSED。
   */
  writeFileSync(RESULT, JSON.stringify({ port, probe }, null, 2), 'utf8')
}).catch((error) => done({ failed: true, fatal: error instanceof Error ? error.message : String(error) }))
`

/** 取 electron 真实可执行文件。 */
function readElectronExecutable() {
  const electronPkgDir = join(desktopDir, 'node_modules', 'electron')
  try {
    const relative = readFileSync(join(electronPkgDir, 'path.txt'), 'utf8').trim()
    if (relative) return join(electronPkgDir, 'dist', relative)
  } catch {
    // 退回 .bin。
  }
  return join(desktopDir, 'node_modules', '.bin', 'electron')
}

/** 清理。 */
function cleanup() {
  try {
    rmSync(smokeDir, { recursive: true, force: true })
  } catch {
    // 忽略。
  }
}

const checks = []
// 已通过的检查项。
let failures = 0

/** 记一项结果。 */
function record(label, pass, detail = '') {
  checks.push({ label, pass, detail })
  console.log(`  ${pass ? '✅' : '❌'} ${label}${detail ? ' — ' + detail : ''}`)
  if (!pass) failures += 1
}

/**
 * 向那个临时服务发一条指令，返回渲染层的执行结果。
 *
 * **用 `node:http` 而不是 `fetch`。** 本机装了系统代理（`CC_CN_SYSTEM_PROXY_URL`），
 * Node 的 fetch 在 Windows 上会去读系统代理设置，即使 `NO_PROXY` 里有 127.0.0.1
 * 也可能仍然走代理 —— 表现就是一句没有上下文的 `fetch failed`，服务端根本没收到请求。
 * `http.request` 直连目标地址，不经过任何代理配置。
 */
function callRenderer(port, script) {
  const body = JSON.stringify({ script })
  return new Promise((resolvePromise, rejectPromise) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/run',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (response) => {
      let raw = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { raw += chunk })
      response.on('end', () => {
        try {
          const payload = JSON.parse(raw)
          if (!payload.ok) rejectPromise(new Error(payload.error || '渲染层调用失败'))
          else resolvePromise(payload.value)
        } catch (error) {
          rejectPromise(new Error(`返回的不是 JSON（${String(response.statusCode)}）：${raw.slice(0, 300)}`))
        }
      })
    })
    request.on('error', (error) => rejectPromise(error))
    request.write(body)
    request.end()
  })
}

/** 主流程。 */
async function run() {
  const hookPath = join(smokeDir, 'hook.cjs')
  writeFileSync(hookPath, HOOK_SOURCE, 'utf8')

  const child = spawn(readElectronExecutable(), ['-r', hookPath, join(desktopDir, 'out', 'main', 'index.js')], {
    cwd: desktopDir,
    windowsHide: true,
    env: {
      ...process.env,
      TOOLZEN_USER_DATA_PATH: userDataDir
    }
  })

  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })

  // 等钩子把端口写出来（主进程启动约 3 秒）。
  const deadline = Date.now() + timeoutMs
  let port = 0
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500))
    try {
      const raw = readFileSync(resultPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed.failed) throw new Error(parsed.fatal || '钩子启动失败')
      if (parsed.port) {
        port = parsed.port
        console.log('  ℹ️  钩子探测：' + JSON.stringify(parsed.probe))
        break
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('钩子启动失败')) throw error
      // 文件还没写出来，继续等。
    }
  }

  if (!port) {
    child.kill()
    cleanup()
    throw new Error(`等不到钩子端口。stderr 片段：${stderr.slice(-1200)}`)
  }

  /** 一条调 db 的脚本：pluginCode 由渲染层注入（这里手写，模拟真实插件实例）。 */
  const script = (expr) => `(async () => {
    const api = { db: null }
    const pc = 'smoke_plugin'
    try { return await (${expr}) } catch (e) { return { __error: e instanceof Error ? e.message : String(e) } }
  })()`

  try {
    // ---- 1. 新建 + 读回 ----
    const created = await callRenderer(port, script(`
      window.toolzen.dbPutDocument({ doc: { _id: 'smoke.1', text: '第一版' }, pluginCode: pc })
    `))
    record('新建文档成功并返回 rev', created?.ok === true && typeof created.rev === 'string', JSON.stringify(created))

    const readBack = await callRenderer(port, script(`
      window.toolzen.dbGetDocument({ id: 'smoke.1', pluginCode: pc })
    `))
    record('按 id 读回内容正确', readBack?.text === '第一版' && readBack._rev === created?.rev, JSON.stringify(readBack))

    // ---- 2. rev 冲突 ----
    const stale = await callRenderer(port, script(`
      window.toolzen.dbPutDocument({ doc: { _id: 'smoke.1', _rev: '${String(created?.rev)}-wrong', text: '硬覆盖' }, pluginCode: pc })
    `))
    record('旧 rev 写入被拒为 conflict', stale?.ok === false && stale.code === 'conflict', JSON.stringify(stale))

    const stillOld = await callRenderer(port, script(`
      window.toolzen.dbGetDocument({ id: 'smoke.1', pluginCode: pc })
    `))
    record('冲突时内容未被覆盖', stillOld?.text === '第一版', JSON.stringify(stillOld?.text))

    // ---- 3. 批量 + 前缀查询 ----
    const bulk = await callRenderer(port, script(`
      window.toolzen.dbBulkDocuments({ docs: [
        { _id: 'smoke.a', n: 1 },
        { _id: 'smoke.b', n: 2 },
        { _id: '非法 id!', n: 3 }
      ], pluginCode: pc })
    `))
    record('批量写入逐条独立（2 成 1 败）',
      Array.isArray(bulk) && bulk[0]?.ok && bulk[1]?.ok && bulk[2]?.ok === false,
      JSON.stringify(bulk?.map((item) => item?.ok)))

    const listed = await callRenderer(port, script(`
      window.toolzen.dbAllDocuments({ filter: 'smoke.', pluginCode: pc })
    `))
    record('按前缀查回 3 条（含前面那条）', Array.isArray(listed) && listed.length === 3,
      `${String(listed?.length)} 条：${JSON.stringify(listed?.map((doc) => doc._id))}`)

    // ---- 4. 附件往返 ----
    const posted = await callRenderer(port, script(`
      window.toolzen.dbPostAttachment({ id: 'smoke.att', data: [1,2,3,4,5], type: 'image/png', pluginCode: pc })
    `))
    record('写附件成功', posted?.ok === true, JSON.stringify(posted))

    const bytes = await callRenderer(port, script(`
      window.toolzen.dbGetAttachment({ id: 'smoke.att', pluginCode: pc })
    `))
    record('读回字节一致', Array.isArray(bytes) && bytes.join(',') === '1,2,3,4,5', JSON.stringify(bytes))

    const mime = await callRenderer(port, script(`
      window.toolzen.dbGetAttachmentType({ id: 'smoke.att', pluginCode: pc })
    `))
    record('读回 MIME 一致', mime === 'image/png', String(mime))

    // ---- 5. 真实磁盘上确实落了文件 ----
    //
    // 落点是 `<TOOLZEN_USER_DATA_PATH>/plugin-data/<code>/db/documents/`。
    // 注意 `TOOLZEN_USER_DATA_PATH` 是**目录**（数据文件是它下面的 toolzen-data.json），
    // 不是文件路径——一开始按文件路径拼，找错了地方。
    const docFile = join(userDataDir, 'plugin-data', 'smoke_plugin', 'db', 'documents', 'smoke.1.json')
    let onDisk = null
    try {
      onDisk = JSON.parse(readFileSync(docFile, 'utf8'))
    } catch {
      onDisk = null
    }
    record('文档真的落在插件数据目录里', onDisk?._id === 'smoke.1', docFile)

    // ---- 6. 存储占用 ----
    const usage = await callRenderer(port, script(`
      window.toolzen.dbStorageUsage({ pluginCode: pc })
    `))
    record('存储占用可读且大于 0', Number(usage?.usedBytes) > 0 && Number(usage?.limitBytes) > 0, JSON.stringify(usage))

    // ---- 7. 没有 pluginCode 时必须拒绝（不能猜一个） ----
    const noCode = await callRenderer(port, script(`
      window.toolzen.dbPutDocument({ doc: { _id: 'no.code', v: 1 }, pluginCode: '' })
    `))
    record('没给 pluginCode 时写入被拒', noCode?.ok === false, JSON.stringify(noCode))

    const allDocs = await callRenderer(port, script(`
      window.toolzen.dbAllDocuments({ pluginCode: pc })
    `))
    record('被拒的写入没有落进任何插件的库', Array.isArray(allDocs) && allDocs.every((doc) => doc._id !== 'no.code'),
      JSON.stringify(allDocs?.map((doc) => doc._id)))
  } finally {
    try {
      child.kill()
    } catch {
      // 已退出。
    }
  }
}

run().then(() => {
  console.log(`\n=== ${failures ? String(failures) + ' 项失败' : '全部通过'} ===`)
  cleanup()
  process.exitCode = failures ? 1 : 0
}).catch((error) => {
  console.error('\n  ❌ ' + (error instanceof Error ? error.message : String(error)))
  cleanup()
  process.exitCode = 1
})
