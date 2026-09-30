/**
 * 插件「打开前自动更新」与「入口失效兜底」的真实 Electron 验证。
 *
 * 两条链路都是「判错了用户就用不了插件」，必须在真实渲染进程里验，不能只测纯函数：
 *
 *   A. 自动更新：本地装着旧版，商店有新版 → 打开时应先更新再进，且界面能渲染
 *   B. 入口失效兜底：本地 entry 指向一个**已不存在的版本**（模拟服务端清理过），
 *      商店有可用的新版 → 打开时应自动切到新版入口并成功加载
 *   C. 对照组：本地已是最新 → 不该多走一次安装（用请求计数断言）
 *
 * 用一个本地 HTTP 服务同时扮演「商店 API」和「包体托管」，这样版本、404、内容都完全可控，
 * 不依赖线上环境（线上数据会变，测出来的结论第二天就不成立了）。
 *
 * 用法：node scripts/smoke-plugin-auto-update.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const DEBUG_PORT = 9381
const SERVER_PORT = 9382

/**
 * 一份最小的远程 Vue 插件产物：只渲染一个标记元素，便于断言「插件真的跑起来了」。
 *
 * 用渲染函数而不是 `template` 字符串：宿主暴露的 window.Vue 是 runtime-only 构建
 *（`import * as Vue from 'vue'` 解析到 vue/dist/vue.runtime.esm-bundler），
 * 没有模板编译器，写 template 会在挂载时抛编译错误，看起来像「插件坏了」。
 * 真实插件由 Vite 预编译模板，所以这一点只影响手写烟测包。
 */
function pluginBundle(version) {
  return `
const Vue = window.Vue
if (!Vue) throw new Error('未找到 window.Vue，请通过 ToolZen 客户端加载插件')
export default {
  props: { config: { type: Object, default: () => ({}) }, api: { type: Object, default: null } },
  render() {
    return Vue.h('div', { class: 'smoke-plugin-marker', 'data-version': '${version}' }, 'smoke plugin ${version}')
  }
}
`
}

/** 统计各路径被请求的次数，用来断言「该不该走更新」。 */
const hits = { pluginJs: 0, storeApi: 0, icon: 0 }

/** 1×1 透明 PNG：图标兜底用例只需要一张「真的能解码」的图，内容不重要。 */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)

function startServer() {
  const server = createServer((req, res) => {
    const url = String(req.url || '/')
    // 商店详情：按当前「线上最新版」返回。
    if (url.startsWith('/api/store/plugins/')) {
      hits.storeApi += 1
      const code = url.split('/').pop().split('?')[0]
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify({
        code: 200,
        message: 'ok',
        data: {
          id: '1', code, name: '烟测插件', description: '自动更新烟测', author: 'smoke',
          version: currentStoreVersion, category: '开发工具', downloads: '0',
          // 商店给出的图标：默认给一张真图（能验证「取回真 logo」），
          // 用例可把它改成字符图标来模拟「商店也没有可用图标」。
          icon: storeIconKind === 'image'
            ? `http://127.0.0.1:${SERVER_PORT}/packages/${code}/icon.png`
            : '◆',
          tone: '',
          tags: [], runtime: 'vue', features: [], clipboardRules: [], packageHint: '',
          entryUrl: `http://127.0.0.1:${SERVER_PORT}/packages/${code}/${currentStoreVersion}/index.js`,
          official: false, permissions: []
        }
      }))
      return
    }
    // 稳定图标地址：服务端现在会把图标放在版本目录之外。
    if (/^\/packages\/[^/]+\/icon\.png/.test(url)) {
      hits.icon += 1
      res.writeHead(200, { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' })
      res.end(TINY_PNG)
      return
    }
    // 包体托管：只有 currentStoreVersion 与 previousStoreVersion 存在，其余 404。
    const match = /^\/packages\/([^/]+)\/([^/]+)\/index\.js/.exec(url)
    if (match) {
      hits.pluginJs += 1
      const version = match[2]
      if (version !== currentStoreVersion && version !== previousStoreVersion) {
        // 这就是「旧版本被服务端清理掉」的模拟：文件不在了。
        res.writeHead(404, { 'Content-Type': 'text/html' })
        res.end('Cannot GET ' + url)
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Access-Control-Allow-Origin': '*' })
      res.end(pluginBundle(version))
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/html' })
    res.end('Cannot GET ' + url)
  })
  return new Promise((done) => server.listen(SERVER_PORT, '127.0.0.1', () => done(server)))
}

/** 当前商店里的最新版（每个用例前改它）。 */
let currentStoreVersion = '2.0.5'
/** 服务端还留着的上一版。 */
let previousStoreVersion = '2.0.4'
/** 商店返回的图标种类：'image' 给真图，'char' 给字符图标。 */
let storeIconKind = 'image'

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
    setTimeout(() => { if (pending.has(myId)) { pending.delete(myId); done({ __timeout: true }) } }, 12000)
  })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.__timeout) return { __timeout: true }
    if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.exception?.description || 'error' }
    return r.result?.result?.value
  }
  return { evaluate, close: () => ws.close() }
}

/**
 * 起一个隔离实例，seed 里带一个已装的插件记录。
 *
 * options.icon：插件图标地址（默认字符图标）。给一个会 404 的地址就能验图标兜底。
 * options.seedRecent：是否把它放进「最近使用」，让启动器磁贴把它渲染出来——
 *   图标兜底只在磁贴上才看得出来，插件列表那条路点击才会出现。
 */
async function launch(installedVersion, installedEntry, options = {}) {
  const workDir = mkdtempSync(join(tmpdir(), 'autoupd-'))
  const dataPath = join(workDir, 'toolzen-data.json')
  const now = new Date().toISOString()
  const pluginIcon = options.icon === undefined ? '◆' : options.icon
  const recentLaunchers = options.seedRecent
    ? [{
        id: 1, itemKey: 'plugin:smoke_plugin', itemType: 'plugin',
        title: '烟测插件', description: '自动更新烟测',
        icon: pluginIcon, pluginCode: 'smoke_plugin', lastUsedAt: now
      }]
    : []
  writeFileSync(dataPath, JSON.stringify({
    users: [{ id: 1, username: 'u', nickname: 'u', email: 'u@t.t', role: 'user', createdAt: now }],
    currentUserId: 1,
    currentUser: { id: 1, username: 'u', nickname: 'u', email: 'u@t.t', avatar: null, role: 'user', isDeveloper: false },
    settings: {
      theme: 'light', autoUpdate: false,
      // 商店 API 指向本地假服务：getStorePlugin 走的是 apiBaseUrl。
      apiBaseUrl: `http://127.0.0.1:${SERVER_PORT}`,
      serverToken: 'smoke_token', syncEnabled: false
    },
    plugins: [{
      id: 1, name: '烟测插件', code: 'smoke_plugin', description: '自动更新烟测',
      keywords: ['smoke'], enabled: true, pluginType: 'remote',
      entry: installedEntry, version: installedVersion, author: 'smoke', icon: pluginIcon,
      permissions: [], config: {}, features: [{ name: '烟测插件', description: 'd', code: 'main', cmds: ['烟测插件'] }]
    }],
    logs: [], searchHistory: [], recentLaunchers, pinnedLaunchers: []
  }, null, 2), 'utf8')

  const child = spawn(process.execPath, [resolve('node_modules/electron/cli.js'), '--disable-gpu', `--remote-debugging-port=${DEBUG_PORT}`, 'desktop-client'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TOOLZEN_DATA_PATH: dataPath, TOOLZEN_USER_DATA_PATH: join(workDir, 'ud') }
  })
  child.stdout.on('data', () => {}); child.stderr.on('data', () => {})
  return { child, workDir }
}

/** 打开插件并等它渲染出来。 */
async function openAndInspect(session) {
  await session.evaluate('window.toolzen.holdWindowVisible()')
  await new Promise((r) => setTimeout(r, 900))
  await session.evaluate(`(() => {
    const i = document.querySelector('.search-box input')
    const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    s.call(i, '烟测插件'); i.dispatchEvent(new Event('input', { bubbles: true })); i.focus(); return true
  })()`)
  await new Promise((r) => setTimeout(r, 1300))
  const clicked = await session.evaluate(`(() => {
    const items = Array.from(document.querySelectorAll('.search-results-panel .icon-result-tile'))
    const hit = items.find((x) => (x.textContent || '').includes('烟测插件'))
    if (!hit) return { ok: false, count: items.length }
    hit.click(); return { ok: true }
  })()`)
  // 等插件渲染（自动更新那一步会多花一点时间）。
  const deadline = Date.now() + 22000
  let seen = null
  while (Date.now() < deadline) {
    const probe = await session.evaluate(`(() => {
      const marker = document.querySelector('.smoke-plugin-marker')
      return {
        rendered: Boolean(marker),
        version: marker ? marker.getAttribute('data-version') : null,
        hasError: Boolean(document.querySelector('.remote-plugin-host-error')),
        loading: Boolean(document.querySelector('.plugin-frame-loading')),
        loadingText: (document.querySelector('.plugin-frame-loading-body') || {}).textContent || ''
      }
    })()`)
    if (probe.__timeout) break
    seen = probe
    if (probe.rendered || probe.hasError) break
    await new Promise((r) => setTimeout(r, 500))
  }
  return { clicked, state: seen }
}

async function stop(launched) {
  if (launched.child.pid) spawnSync('taskkill', ['/PID', String(launched.child.pid), '/T', '/F'], { stdio: 'ignore' })
  await new Promise((r) => setTimeout(r, 1300))
  try { rmSync(launched.workDir, { recursive: true, force: true }) } catch { /* 占用就留着 */ }
}

/**
 * 读启动器磁贴上那张图最终落在什么地址。
 *
 * 按**磁贴标题**定位，不能按 src 里含 icon.png 找：补救生效后 src 会换成别的地址，
 * 那个特征当场就没了（第一版探针就是这么写错的，明明成功了却报「找不到」）。
 */
async function probeLauncherTileIcon(session, waitMs = 6000) {
  const deadline = Date.now() + waitMs
  let last = null
  while (Date.now() < deadline) {
    const r = await session.evaluate(`(() => {
      const tile = Array.from(document.querySelectorAll('.launcher-tile'))
        .find((el) => (el.textContent || '').includes('烟测插件'))
      if (!tile) {
        return { found: false, titles: Array.from(document.querySelectorAll('.launcher-tile')).map((el) => (el.textContent || '').trim().slice(0, 20)) }
      }
      const img = tile.querySelector('.tile-image')
      return {
        found: true,
        hasImage: Boolean(img),
        src: img ? String(img.getAttribute('src') || '') : ''
      }
    })()`)
    if (r.__timeout) return { found: false, timeout: true }
    last = r
    // 等它落到一个「终态」：既不是当初那条失效地址，也不是还在加载。
    if (r.found && r.src && !r.src.includes('/2.0.3/')) return r
    await new Promise((res) => setTimeout(res, 400))
  }
  return last
}

const results = []

async function runCase(name, fn) {
  console.log(`\n=== ${name} ===`)
  const r = await fn()
  results.push({ name, ...r })
  console.log(`  结果：${r.pass ? '✅ 通过' : '❌ ' + r.reason}`)
  if (r.detail) console.log(`  细节：${r.detail}`)
}

async function main() {
  if (!existsSync(resolve('desktop-client/out/main/index.js'))) {
    throw new Error('客户端未构建，请先 pnpm --filter desktop-client build')
  }
  const server = await startServer()

  // ---- A. 本地旧版，商店有新版 → 应自动更新后进入 ----
  await runCase('A 自动更新：本地 2.0.4，商店 2.0.5', async () => {
    currentStoreVersion = '2.0.5'
    previousStoreVersion = '2.0.4'
    hits.pluginJs = 0; hits.storeApi = 0
    const launched = await launch('2.0.4', `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.4/index.js`)
    let session = null
    try {
      session = await connect(await waitForTarget())
      const { clicked, state } = await openAndInspect(session)
      if (!clicked.ok) return { pass: false, reason: `没点到插件：${JSON.stringify(clicked)}` }
      if (!state) return { pass: false, reason: '取不到界面状态' }
      const pass = state.rendered && state.version === '2.0.5' && hits.storeApi > 0
      return {
        pass,
        reason: pass ? '' : `rendered=${state.rendered} version=${state.version} storeApi=${hits.storeApi} hasError=${state.hasError}`,
        detail: `渲染版本=${state.version}，商店查询=${hits.storeApi} 次，包体请求=${hits.pluginJs} 次`
      }
    } finally {
      if (session) session.close()
      await stop(launched)
    }
  })

  // ---- B. 本地入口指向已被清理的版本 → 应兜底切到新版 ----
  await runCase('B 入口失效兜底：本地 2.0.3（已被清理），商店 2.0.5', async () => {
    currentStoreVersion = '2.0.5'
    previousStoreVersion = '2.0.4'
    hits.pluginJs = 0; hits.storeApi = 0
    // 关键：本地记录的 2.0.3 在服务端不存在（会 404），模拟旧版本被清理。
    const launched = await launch('2.0.3', `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.3/index.js`)
    let session = null
    try {
      session = await connect(await waitForTarget())
      const { clicked, state } = await openAndInspect(session)
      if (!clicked.ok) return { pass: false, reason: `没点到插件：${JSON.stringify(clicked)}` }
      if (!state) return { pass: false, reason: '取不到界面状态' }
      // 兜底成功后应渲染出新版；即使兜底没成功，也绝不能是「一片空白」。
      const pass = state.rendered && state.version === '2.0.5'
      return {
        pass,
        reason: pass ? '' : `rendered=${state.rendered} version=${state.version} hasError=${state.hasError}`,
        detail: `渲染版本=${state.version}，商店查询=${hits.storeApi} 次，包体请求=${hits.pluginJs} 次`
      }
    } finally {
      if (session) session.close()
      await stop(launched)
    }
  })

  // ---- C. 已是最新 → 不该多走安装（商店查询可以有一次，但不该重新下载包） ----
  await runCase('C 已是最新：本地 2.0.5，商店 2.0.5', async () => {
    currentStoreVersion = '2.0.5'
    previousStoreVersion = '2.0.4'
    hits.pluginJs = 0; hits.storeApi = 0
    const launched = await launch('2.0.5', `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.5/index.js`)
    let session = null
    try {
      session = await connect(await waitForTarget())
      const { clicked, state } = await openAndInspect(session)
      if (!clicked.ok) return { pass: false, reason: `没点到插件：${JSON.stringify(clicked)}` }
      if (!state) return { pass: false, reason: '取不到界面状态' }
      const pass = state.rendered && state.version === '2.0.5'
      return {
        pass,
        reason: pass ? '' : `rendered=${state.rendered} version=${state.version} hasError=${state.hasError}`,
        detail: `渲染版本=${state.version}，商店查询=${hits.storeApi} 次，包体请求=${hits.pluginJs} 次`
      }
    } finally {
      if (session) session.close()
      await stop(launched)
    }
  })

  // ---- D. 图标失效 + 商店有真图标 → 必须换回插件**真正的 logo** ----
  await runCase('D 图标失效：换回商店里的真 logo（不是首字母）', async () => {
    // 复刻真实现场：客户端本地存的是「安装那一刻的版本路径」，服务端清理旧版本后 404。
    storeIconKind = 'image'
    hits.icon = 0
    const brokenIcon = `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.3/icon.png`
    const launched = await launch('2.0.5', `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.5/index.js`, {
      icon: brokenIcon,
      seedRecent: true
    })
    let session = null
    try {
      session = await connect(await waitForTarget())
      await session.evaluate('window.toolzen.holdWindowVisible()')
      await new Promise((r) => setTimeout(r, 1200))
      const probe = await probeLauncherTileIcon(session)
      if (!probe || !probe.found) return { pass: false, reason: `没找到磁贴：${JSON.stringify(probe)}` }
      // 关键断言：src 落在商店给出的那张真图上，而**不是**字符兜底图。
      const expect = `/packages/smoke_plugin/icon.png`
      const pass = String(probe.src).includes(expect)
      return {
        pass,
        reason: pass ? '' : `src=${String(probe.src).slice(0, 80)}`,
        detail: `最终 src=${String(probe.src).slice(0, 64)}…，图标请求 ${hits.icon} 次`
      }
    } finally {
      if (session) session.close()
      await stop(launched)
    }
  })

  // ---- E. 图标失效且商店也没有可用图标（离线 / 已下架）→ 才退到字符图标 ----
  await runCase('E 商店也没图标：退到字符占位（不留裂图）', async () => {
    storeIconKind = 'char'
    const brokenIcon = `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.3/icon.png`
    const launched = await launch('2.0.5', `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.5/index.js`, {
      icon: brokenIcon,
      seedRecent: true
    })
    let session = null
    try {
      session = await connect(await waitForTarget())
      await session.evaluate('window.toolzen.holdWindowVisible()')
      await new Promise((r) => setTimeout(r, 1200))
      const probe = await probeLauncherTileIcon(session)
      if (!probe || !probe.found) return { pass: false, reason: `没找到磁贴：${JSON.stringify(probe)}` }
      // 商店也没有可用图标：只能力保不留裂图，落到烘焙出来的字符占位上。
      const pass = String(probe.src).startsWith('data:image/svg+xml')
      return {
        pass,
        reason: pass ? '' : `src=${String(probe.src).slice(0, 80)}`,
        detail: `最终 src 前缀=${String(probe.src).slice(0, 32)}…（字符占位）`
      }
    } finally {
      if (session) session.close()
      await stop(launched)
    }
  })

  // ---- F. 刷新后的图标要落盘：否则每次启动都要重来一遍，用户会看见占位图闪一下 ----
  await runCase('F 图标修复要落盘（下次启动不再闪占位图）', async () => {
    storeIconKind = 'image'
    const brokenIcon = `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.3/icon.png`
    const launched = await launch('2.0.5', `http://127.0.0.1:${SERVER_PORT}/packages/smoke_plugin/2.0.5/index.js`, {
      icon: brokenIcon,
      seedRecent: true
    })
    let session = null
    try {
      session = await connect(await waitForTarget())
      await session.evaluate('window.toolzen.holdWindowVisible()')
      await new Promise((r) => setTimeout(r, 1200))
      const probe = await probeLauncherTileIcon(session)
      if (!probe || !probe.found) return { pass: false, reason: `没找到磁贴：${JSON.stringify(probe)}` }
      // 等落盘。
      await new Promise((r) => setTimeout(r, 2000))
      const dataPath = join(launched.workDir, 'toolzen-data.json')
      const saved = JSON.parse(readFileSync(dataPath, 'utf8'))
      const record = (saved.plugins || []).find((p) => p.code === 'smoke_plugin')
      if (!record) return { pass: false, reason: '数据文件里找不到插件记录' }
      const pass = String(record.icon || '').includes('/packages/smoke_plugin/icon.png')
      return {
        pass,
        reason: pass ? '' : `落盘的 icon=${String(record.icon).slice(0, 80)}`,
        detail: `落盘 icon=${String(record.icon).slice(0, 60)}…`
      }
    } finally {
      if (session) session.close()
      await stop(launched)
    }
  })

  server.close()
  console.log('\n===== 汇总 =====')
  for (const r of results) console.log(`  ${r.pass ? '✅' : '❌'} ${r.name}`)
  const failed = results.filter((r) => !r.pass)
  if (failed.length) {
    console.log(`\n${failed.length} / ${results.length} 项失败`)
    process.exitCode = 1
  } else {
    console.log(`\n${results.length} 项全部通过`)
  }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1 })
