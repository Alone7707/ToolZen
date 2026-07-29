import { spawn, spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 mysql2 / dotenv（pnpm workspace 不会提升到仓库根）。
const mysql = require('mysql2/promise')
const dotenv = require('dotenv')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

/**
 * 插件商店全流程冒烟：
 * 上传包校验 → draft → submit → publish → 公开目录 → 拉取入口 ESM → 下载计数 → 版本不可变 → 删除。
 */

let port = Number(process.env.SMOKE_PORT || 3913)
// Smoke server port（Windows 上 WinNAT 会保留成片端口，运行时自动改选可用的）。
let baseUrl = 'http://127.0.0.1:' + port
// Smoke server base URL.
const smokeDatabase = process.env.SMOKE_DB_DATABASE || 'personal_tools_smoke'
// 冒烟测试专用库，与真实库隔离。
const storePluginsPath = join(process.cwd(), 'data', 'store-plugins.json')
// Dev store records path.
const storePackagesDir = join(process.cwd(), 'data', 'store-packages')
// Uploaded packages dir.
const timeoutMs = 30000
// Server startup timeout.

/** 探测端口能否真正绑定：Windows 上 WinNAT 保留区间会直接 EACCES。 */
async function canListen(candidate) {
  return new Promise((resolve) => {
    const tester = createServer()
    // 探测用的临时服务。
    tester.once('error', () => resolve(false))
    tester.once('listening', () => tester.close(() => resolve(true)))
    tester.listen(candidate)
  })
}

/** 从首选端口起向上找一个可用端口，并同步更新 baseUrl。 */
async function selectPort(preferred) {
  for (let candidate = preferred; candidate < preferred + 200; candidate += 1) {
    if (await canListen(candidate)) {
      port = candidate
      baseUrl = 'http://127.0.0.1:' + port
      if (candidate !== preferred) console.log(`端口 ${preferred} 不可绑定（可能落在 WinNAT 保留区间），改用 ${candidate}`)
      return
    }
  }
  throw new Error(`${preferred} 起连续 200 个端口都不可用`)
}

/** 丢弃冒烟库，让服务端重新建表，等价于过去删除 JSON 数据文件。 */
async function resetSmokeDatabase() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '10.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USERNAME || 'root',
    password: process.env.DB_PASSWORD || '',
    connectTimeout: 10000
  })
  try {
    await connection.query('DROP DATABASE IF EXISTS ??', [smokeDatabase])
  } finally {
    await connection.end()
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function request(method, path, body, token, expectedStatuses = [200]) {
  const headers = { 'Content-Type': 'application/json' }
  // Request headers.
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(baseUrl + path, { method, headers, body: body == null ? undefined : JSON.stringify(body) })
  // HTTP response.
  const text = await response.text()
  // Response text.
  const payload = text ? JSON.parse(text) : null
  // Parsed payload.
  assert(expectedStatuses.includes(response.status), method + ' ' + path + ' expected ' + expectedStatuses.join('/') + ' but got ' + response.status + ': ' + text)
  return { status: response.status, payload }
}

async function waitForServer() {
  const startedAt = Date.now()
  // Wait start time.
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(baseUrl + '/api/health/db')
      // Health response.
      if (response.ok) return
    } catch {
      await delay(500)
    }
  }
  throw new Error('server did not become ready')
}

/** 组装最小合法插件包文件。 */
function buildPackageFiles(code, version) {
  const manifest = {
    code,
    name: 'Smoke 计数器',
    version,
    description: '冒烟测试用第三方插件',
    author: 'smoke-dev',
    entry: 'index.js',
    runtime: 'vue',
    category: '开发工具',
    keywords: ['smoke', 'counter'],
    tags: ['测试'],
    icon: '#',
    permissions: ['clipboard:write'],
    features: [{ name: '计数', description: '点击 +1', code: 'counter', cmds: ['count', { type: 'regex', match: '^\\d+$' }] }],
    clipboardRules: [],
    homepage: 'https://example.com/smoke-counter',
    platform: ['win32', 'darwin', 'linux'],
    changelog: [{ version, date: '2025-07-01', notes: '冒烟版本' }]
  }
  // 包 manifest。
  const entry = [
    "import { STEP } from './step.mjs'",
    'const { defineComponent, ref, h } = window.Vue',
    'export default defineComponent({',
    "  name: 'SmokeCounter',",
    "  props: { config: { type: Object, default: () => ({}) }, initialText: { type: String, default: '' } },",
    '  setup() {',
    '    const count = ref(0)',
    "    return () => h('button', { onClick: () => { count.value += STEP } }, String(count.value))",
    '  }',
    '})'
  ].join('\n')
  // 入口组件源码。
  return [
    { path: 'manifest.json', content: JSON.stringify(manifest, null, 2) },
    { path: 'index.js', content: entry },
    { path: 'step.mjs', content: 'export const STEP = 1\n' },
    { path: 'README.md', content: '# smoke plugin\n' }
  ]
}

async function run() {
  await selectPort(port)
  await resetSmokeDatabase()
  if (existsSync(storePluginsPath)) rmSync(storePluginsPath, { force: true })
  rmSync(storePackagesDir, { recursive: true, force: true })

  const child = spawn(process.execPath, ['server/dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      DB_CONNECT_RETRIES: '3',
      JWT_SECRET: 'smoke_secret',
      DB_DATABASE: smokeDatabase,
      // 未配置管理员 + 开发模式：走「任意登录用户可发布」的本地便利分支，本用例正是要覆盖它。
      // 必须显式写死 development，否则外部 shell 里的 NODE_ENV=production 会让发布接口全拒。
      STORE_ADMIN_USER_IDS: '',
      NODE_ENV: 'development',
      API_RATE_LIMIT_MAX: '5000',
      AUTH_RATE_LIMIT_MAX: '500'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // Server child process.

  child.stdout.on('data', (chunk) => process.stdout.write('[server] ' + chunk.toString()))
  child.stderr.on('data', (chunk) => process.stderr.write('[server] ' + chunk.toString()))

  try {
    await waitForServer()
    const suffix = String(Date.now())
    // Unique test suffix.
    const username = 'smoke_dev_' + suffix
    // Developer account.
    await request('POST', '/api/auth/register', { username, password: '123456', nickname: 'Dev' })
    const login = await request('POST', '/api/auth/login', { username, password: '123456' })
    const token = login.payload.data.token
    // Developer JWT.
    assert(token, 'login did not return token')

    const code = 'smoke_counter'
    // Plugin code under test.

    // 1. 未登录不可上传。
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles(code, '1.0.0') }, null, [401])

    // 2. 非法包被 400 拒绝（路径穿越 + 非法扩展名 + code 不一致）。
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: [{ path: '../evil.js', content: 'x' }] }, token, [400])
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: [{ path: 'run.exe', content: 'x' }] }, token, [400])
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles('other_code', '1.0.0') }, token, [400])

    // 3. 合法上传 → draft，公开目录不可见。
    const uploaded = await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles(code, '1.0.0') }, token)
    assert(uploaded.payload.data.status === 'draft', 'uploaded package is not draft')
    assert(uploaded.payload.data.entryUrl === '/store-packages/' + code + '/1.0.0/index.js', 'entryUrl mismatch: ' + uploaded.payload.data.entryUrl)
    let catalog = await request('GET', '/api/store/plugins', null)
    assert(!catalog.payload.data.some((item) => item.code === code), 'draft plugin leaked into public catalog')

    // 4. submit → publish → 公开目录可见，entryUrl 为绝对地址。
    await request('POST', '/api/dev/plugins/' + code + '/submit', null, token)
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, token)
    catalog = await request('GET', '/api/store/plugins', null)
    const published = catalog.payload.data.find((item) => item.code === code)
    // Published catalog item.
    assert(published, 'published plugin missing from catalog')
    assert(published.version === '1.0.0', 'published version mismatch')
    assert(published.entryUrl && published.entryUrl.startsWith('http'), 'catalog entryUrl is not absolute: ' + published.entryUrl)
    assert(Array.isArray(published.features) && published.features[0]?.cmds?.length === 2, 'features[].cmds lost through publish')
    assert(published.homepage === 'https://example.com/smoke-counter', 'homepage lost through publish')
    assert(Array.isArray(published.changelog) && published.changelog.length === 1, 'changelog lost through publish')
    assert(Array.isArray(published.platform) && published.platform.length === 3, 'platform lost through publish')

    // 5. 入口与依赖模块可静态拉取，JS MIME 正确。
    const entryResponse = await fetch(published.entryUrl)
    assert(entryResponse.ok, 'entry file fetch failed: ' + entryResponse.status)
    assert((entryResponse.headers.get('content-type') || '').includes('javascript'), 'entry mime is not javascript')
    const entryText = await entryResponse.text()
    assert(entryText.includes('SmokeCounter'), 'entry content mismatch')
    const moduleResponse = await fetch(published.entryUrl.replace('index.js', 'step.mjs'))
    assert(moduleResponse.ok && (await moduleResponse.text()).includes('STEP'), 'relative module fetch failed')

    // 6. 下载计数。
    await request('POST', '/api/store/plugins/' + code + '/download', null)
    await request('POST', '/api/store/plugins/' + code + '/download', null)
    const detail = await request('GET', '/api/store/plugins/' + code, null)
    assert(detail.payload.data.downloads === '2', 'download count mismatch: ' + detail.payload.data.downloads)

    // 7. 已发布版本不可覆盖上传；bump 版本回到 draft，旧版本仍在目录。
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles(code, '1.0.0') }, token, [400])
    const bumped = await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles(code, '1.1.0') }, token)
    assert(bumped.payload.data.status === 'draft', 'bumped version is not draft')
    catalog = await request('GET', '/api/store/plugins', null)
    assert(catalog.payload.data.find((item) => item.code === code)?.version === '1.0.0', 'old published version disappeared before re-publish')

    // 8. 元数据登记（外链模式）与非法 manifest 校验。
    await request('POST', '/api/dev/plugins', { code: 'bad code!', name: 'x', version: '1.0.0', description: 'd', author: 'a', category: '开发工具' }, token, [400])
    const external = await request('POST', '/api/dev/plugins', { code: 'smoke_external', name: '外链插件', version: '1.0.0', description: '外链模式', author: 'smoke-dev', category: '系统工具', entryUrl: 'https://example.com/plugin/index.js' }, token)
    assert(external.payload.data.status === 'draft', 'external plugin is not draft')

    // 9. 删除后从目录移除。
    await request('DELETE', '/api/dev/plugins/' + code, null, token)
    catalog = await request('GET', '/api/store/plugins', null)
    assert(!catalog.payload.data.some((item) => item.code === code), 'deleted plugin still in catalog')

    console.log('smoke-store: ok')
  } finally {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
    child.unref()
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
