/**
 * A/B 对照：同一组危险输入，分别喂给「修复前」与「修复后」的实现。
 *
 * 为什么要 A/B 而不是只测修复后：只测修复后，「返回了」既可能是修复生效，
 * 也可能是这条路压根没被走到（前面的端到端尝试就栽在这——插件界面根本没渲染出来，
 * 于是「主线程可响应」变成了没有信息量的结论）。
 * 把两份实现并排跑，同一个引擎、同一份输入，结论才闭合。
 *
 * 两份实现都从**真实源码**取：
 *   - 修复后：C:\Work\toolzen-plugin\rename\src\lib\format.js 的当前内容
 *   - 修复前：从当前文件里把守卫去掉，还原成事故版本（改法写在下面，可核对）
 * 然后一起注入渲染进程执行，比较行为。
 *
 * 用法：node scripts/exp-ab-loop.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const DEBUG_PORT = 9361
const SRC = 'C:/Work/toolzen-plugin/rename/src/lib/format.js'

async function waitForTarget(waitMs = 30000) {
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`, { signal: AbortSignal.timeout(1500) })).json()
      const found = list.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('window='))
      if (found) return found
    } catch { /* 等端口 */ }
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error('等不到主窗体')
}

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 1
  const pending = new Map()
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  })
  const send = (method, params = {}) => new Promise((done) => {
    const myId = id++
    pending.set(myId, done)
    ws.send(JSON.stringify({ id: myId, method, params }))
    setTimeout(() => { if (pending.has(myId)) { pending.delete(myId); done({ __timeout: true }) } }, 6000)
  })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.__timeout) return { __timeout: true }
    if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.exception?.description || 'error' }
    return r.result?.result?.value
  }
  return { evaluate, close: () => ws.close() }
}

/** 把修复后的 format.js 还原成事故版本（去掉三道防线）。 */
function makeBuggyVersion(fixedSource) {
  let buggy = fixedSource
  // ① 去掉 toChineseNumber 的有限性短路与循环上界
  buggy = buggy.replace(
    "  if (!Number.isFinite(value)) return String(value)\n  const sections = []",
    '  const sections = []'
  )
  buggy = buggy.replace('while (rest > 0 && sections.length < MAX_SEQUENCE_SECTIONS) {', 'while (rest > 0) {')
  // ② 去掉 toAlphaNumber 的短路与上界
  buggy = buggy.replace(
    "  if (!Number.isFinite(value)) return String(value)\n  let rest = Math.max(1, Math.floor(value))",
    '  let rest = Math.max(1, Math.floor(value))'
  )
  buggy = buggy.replace('while (rest > 0 && output.length < MAX_SEQUENCE_CHARS) {', 'while (rest > 0) {')
  // ③ 去掉 formatNumber 入口的收敛（注意产物里是 `const safeValue = normalizeSequenceValue(value)`）
  buggy = buggy.replace('const safeValue = normalizeSequenceValue(value)', 'const safeValue = value')
  return buggy
}

async function run() {
  const fixedSource = readFileSync(SRC, 'utf8')
  const buggySource = makeBuggyVersion(fixedSource)

  // 自检：还原是否真的生效。
  // 注意别拿 `normalizeSequenceValue(value)` 当标志——函数**定义**那行
  //（`function normalizeSequenceValue(value) {`）本身就含这个子串，会误报残留。
  // 要查的是**调用点**：`const safeValue = normalizeSequenceValue(value)`。
  const stillHasGuards = [
    'sections.length < MAX_SEQUENCE_SECTIONS',
    'output.length < MAX_SEQUENCE_CHARS',
    'const safeValue = normalizeSequenceValue(value)'
  ].filter((s) => buggySource.includes(s))
  console.log('还原成事故版本的自检：')
  console.log('  仍残留的守卫:', stillHasGuards.length ? stillHasGuards : '(无，还原成功)')
  console.log('  两份源码长度:', fixedSource.length, 'vs', buggySource.length)
  if (stillHasGuards.length) {
    throw new Error('还原不完整，A/B 对照不成立')
  }

  // 把两份源码都改写成可在渲染进程里调用的形式：
  // 去掉 export 关键字，末尾附上各自的测试入口。
  const toInjectable = (source, tag) => source
    .replace(/^export\s+/gm, '')
    + `\n; globalThis.__${tag} = { formatNumber, toSequenceNumber, toChineseNumber };\n`

  const fixedCode = toInjectable(fixedSource, 'fixed')
  const buggyCode = toInjectable(buggySource, 'buggy')

  const workDir = mkdtempSync(join(tmpdir(), 'ab-'))
  const dataPath = join(workDir, 'toolzen-data.json')
  const now = new Date().toISOString()
  writeFileSync(dataPath, JSON.stringify({
    users: [{ id: 1, username: 'u', nickname: 'u', email: 'u@t.t', role: 'user', createdAt: now }],
    currentUserId: 1,
    currentUser: { id: 1, username: 'u', nickname: 'u', email: 'u@t.t', avatar: null, role: 'user', isDeveloper: false },
    settings: { theme: 'light', autoUpdate: false, apiBaseUrl: 'http://127.0.0.1:1', serverToken: 't', syncEnabled: false },
    plugins: [], logs: [], searchHistory: [], recentLaunchers: [], pinnedLaunchers: []
  }, null, 2), 'utf8')

  const child = spawn(process.execPath, [resolve('node_modules/electron/cli.js'), '--disable-gpu', `--remote-debugging-port=${DEBUG_PORT}`, 'desktop-client'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TOOLZEN_DATA_PATH: dataPath, TOOLZEN_USER_DATA_PATH: join(workDir, 'ud') }
  })
  child.stdout.on('data', () => {}); child.stderr.on('data', () => {})

  let session = null
  try {
    const target = await waitForTarget()
    session = await connect(target)
    console.log('\n主窗体已就绪，开始 A/B\n')

    // ---- 先跑「修复后」：应该秒回 ----
    const fixedRun = await session.evaluate(`(async () => {
      ${fixedCode}
      const t0 = performance.now()
      const out = []
      out.push(['chinese + Infinity', __fixed.formatNumber(Infinity, { type: 'chinese' })])
      out.push(['chinese + -Infinity', __fixed.formatNumber(-Infinity, { type: 'chinese' })])
      out.push(['chineseUpper + Infinity', __fixed.formatNumber(Infinity, { type: 'chineseUpper' })])
      out.push(['alphaLower + Infinity', __fixed.formatNumber(Infinity, { type: 'alphaLower' })])
      out.push(['alphaUpper + Infinity', __fixed.formatNumber(Infinity, { type: 'alphaUpper' })])
      out.push(['toSequenceNumber(1e999)', String(__fixed.toSequenceNumber('1e999', 1))])
      out.push(['chinese + 10000（正常值）', __fixed.formatNumber(10000, { type: 'chinese' })])
      out.push(['alphaLower + 27（正常值）', __fixed.formatNumber(27, { type: 'alphaLower' })])
      // 模拟 applyAutoNumber：start=1, step=Infinity, index=1
      const s = __fixed.toSequenceNumber('1e999', 1)
      const st = __fixed.toSequenceNumber('1e999', 1)
      out.push(['start+1*step（原为 Infinity）', __fixed.formatNumber(s + 1 * st, { type: 'chinese' })])
      return { elapsedMs: Math.round(performance.now() - t0), out }
    })()`)

    if (fixedRun.__timeout) throw new Error('❌ 修复后的实现也超时了，说明修复无效')
    console.log(`=== 修复后（耗时 ${fixedRun.elapsedMs}ms）===`)
    for (const [k, v] of fixedRun.out) console.log(`  ${String(k).padEnd(30)} → ${JSON.stringify(v)}`)

    // ---- 再跑「修复前」：应该卡死 ----
    // 关键：这条**故意**让它卡住。用 setTimeout 包一层并在 CDP 侧超时，
    // 这样即使渲染主线程被占死，我们也能从「求值超时」得到结论。
    console.log('\n=== 修复前（预期卡死）===')
    const buggyRun = await session.evaluate(`(async () => {
      ${buggyCode}
      // 只跑一次危险输入，并且用 2 秒后自杀的方式兜底——
      // 但死循环是同步的，自杀定时器根本没机会跑，所以这里必然超时。
      const t0 = performance.now()
      const r = __buggy.formatNumber(Infinity, { type: 'chinese' })
      return { elapsedMs: Math.round(performance.now() - t0), r }
    })()`)

    if (buggyRun.__timeout) {
      console.log('  ✅ 修复前：求值超时 → 主线程被死循环占死（复现成功）')
      console.log('     这同时证明修复后的秒回是修复的功劳，而不是「这条路没被走到」')
    } else if (buggyRun.__err && /Invalid array length|out of memory|Array buffer allocation/i.test(buggyRun.__err)) {
      // 这条比「超时」更精确：sections.push 一直往数组里塞，塞到 2^32-1 时 V8 抛
      // RangeError: Invalid array length。异常本身就证明循环跑了天文数字次。
      // 线上那次没崩、而是内存涨到 7 GB 卡住，差别只在「先撞到数组长度上限还是先耗尽内存」。
      console.log('  ✅ 修复前：抛 RangeError（数组长度撞上 2^32-1 上限）')
      console.log(`     ${String(buggyRun.__err).split('\n')[0]}`)
      console.log('     → 循环确实在无限 push，复现成功')
    } else {
      console.log(`  ⚠️ 修复前没有按预期失败：${JSON.stringify(buggyRun)}`)
      console.log('     A/B 结论不成立，需要复查还原是否完整')
      process.exitCode = 1
    }
  } catch (error) {
    console.error(`\n${error.message}`)
    process.exitCode = 1
  } finally {
    if (session) session.close()
    if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    await new Promise((r) => setTimeout(r, 1200))
    try { rmSync(workDir, { recursive: true, force: true }) } catch { /* 占用就留着 */ }
  }
}

run().catch((e) => { console.error(e.message); process.exitCode = 1 })
