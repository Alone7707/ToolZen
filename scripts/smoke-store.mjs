import { spawn, spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 dotenv（pnpm workspace 不会提升到仓库根）。
const dotenv = require('dotenv')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

const smokeSqliteFile = join(process.cwd(), 'data', 'toolzen-store-smoke.db')
// SQLite 冒烟库文件，与真实库隔离。

/**
 * 插件商店全流程冒烟：
 * 上传包校验 → draft → submit → publish → 公开目录 → 拉取入口 ESM → 下载计数 → 版本不可变 → 删除。
 */

let port = Number(process.env.SMOKE_PORT || 3913)
// Smoke server port（Windows 上 WinNAT 会保留成片端口，运行时自动改选可用的）。
let baseUrl = 'http://127.0.0.1:' + port
// Smoke server base URL.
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
  // 直接删库文件（含 WAL / SHM 副本）。
  for (const suffix of ['', '-wal', '-shm']) rmSync(smokeSqliteFile + suffix, { force: true })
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

const verificationCodes = new Map()
// 邮箱 → 验证码明文，从服务端控制台输出里抓取。

/** 从服务端输出里抓开发模式打印的注册验证码。 */
function captureVerificationCode(text) {
  const pattern = /开发模式验证码直接输出：(\S+?)\s*->\s*(\d+)/g
  // 与 server/src/email.ts 的开发模式日志格式对应。
  let matched = pattern.exec(text)
  // 单次匹配结果。
  while (matched) {
    verificationCodes.set(matched[1], matched[2])
    matched = pattern.exec(text)
  }
}

/** 请求验证码并等它出现在控制台输出里。 */
async function requestVerificationCode(email) {
  verificationCodes.delete(email)
  await request('POST', '/api/auth/email-code', { email })
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const code = verificationCodes.get(email)
    // 已抓到的验证码。
    if (code) return code
    await delay(100)
  }
  throw new Error(`未能从服务端输出里抓到 ${email} 的验证码`)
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
      DB_SQLITE_FILE: smokeSqliteFile,
      // 清空 SMTP：冒烟不能真的发信，逼服务端把验证码打到控制台，下面从 stdout 抓。
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_USERNAME: '',
      SMTP_PASSWORD: '',
      SMTP_FROM: '',
      SMTP_SECURE: '',
      // 开发模式用于从控制台读取注册验证码；角色权限在所有环境下都按数据库角色执行。
      NODE_ENV: 'development',
      ADMIN_SEED_ENABLED: 'true',
      ADMIN_USERNAME: 'smoke_store_founder',
      ADMIN_PASSWORD: 'founder123456',
      API_RATE_LIMIT_MAX: '5000',
      AUTH_RATE_LIMIT_MAX: '500',
      // 关掉后台登录的滑块验证码：这组用例探的是商店与权限闸门，不该被三步验证流程挡住。
      // 验证码自己的回归在 pnpm smoke:login-captcha。
      LOGIN_CAPTCHA_ENABLED: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // Server child process.

  child.stdout.on('data', (chunk) => {
    const text = chunk.toString()
    // 服务端输出片段。
    captureVerificationCode(text)
    process.stdout.write('[server] ' + text)
  })
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString()
    // 服务端错误输出：验证码走的是 console.warn，落在 stderr。
    captureVerificationCode(text)
    process.stderr.write('[server] ' + text)
  })

  try {
    await waitForServer()
    const suffix = String(Date.now())
    // Unique test suffix.
    const username = 'smoke_dev_' + suffix
    // Developer account.
    const email = `smoke_dev_${suffix}@example.com`
    // 注册邮箱：验证码的归属键。
    const emailCode = await requestVerificationCode(email)
    // 开发模式下从服务端控制台抓到的验证码。
    const registered = await request('POST', '/api/auth/register', { username, password: '123456', nickname: 'Dev', email, emailCode })
    // 尚未授予开发者角色的普通用户。
    await request('POST', '/api/admin/auth/login', { username, password: '123456' }, null, [403])
    const founderLogin = await request('POST', '/api/admin/auth/login', { username: 'smoke_store_founder', password: 'founder123456' })
    // 创始人后台登录响应。
    const founderToken = founderLogin.payload.data.token
    // 创始人后台令牌。
    assert(founderToken, 'founder admin login did not return token')
    await request('PUT', `/api/admin/users/${registered.payload.data.id}/role`, { role: 'developer' }, founderToken)
    const login = await request('POST', '/api/admin/auth/login', { username, password: '123456' })
    // 获得开发者角色后的后台登录响应。
    const token = login.payload.data.token
    // 开发者后台令牌。
    assert(token, 'developer admin login did not return token')
    assert(login.payload.data.userInfo.role === 'developer', 'admin portal must preserve developer role')
    await request('GET', '/api/admin/auth/profile', null, token)
    await request('GET', '/api/admin/users', null, token, [403])

    const officialBuiltinCodes = ['encoding_assistant', 'json_toolbox', 'color_picker', 'float_image']
    // 必须随客户端交付的四个官方插件编码。
    const seededCatalogResponse = await request('GET', '/api/store/plugins', null)
    // 服务启动后由官方种子生成的公开目录。
    const seededCatalog = seededCatalogResponse.payload.data
    // 官方商店目录项。
    const builtinDownloadAttempt = await request('POST', '/api/store/plugins/encoding_assistant/download', null)
    // 内置插件的公开下载计数上报结果。
    assert(builtinDownloadAttempt.payload.data.downloadCount === null, 'builtin plugin download reporting must be a no-op')
    const builtinDetail = await request('GET', '/api/store/plugins/encoding_assistant', null)
    // 内置插件详情。
    assert(builtinDetail.payload.data.downloads === '内置' && builtinDetail.payload.data.downloadCount === 0, 'builtin plugin download count was mutated')
    const managedPluginsResponse = await request('GET', '/api/dev/plugins', null, founderToken)
    // 审核后台可见的插件记录。
    const managedPlugins = managedPluginsResponse.payload.data
    // 后台插件列表。
    for (const builtinCode of officialBuiltinCodes) {
      const catalogItem = seededCatalog.find((item) => item.code === builtinCode)
      // 当前官方插件的公开目录项。
      assert(catalogItem, 'official builtin missing from catalog: ' + builtinCode)
      assert(catalogItem.builtin === true, 'official plugin is not builtin: ' + builtinCode)
      assert(catalogItem.runtime === 'builtin', 'official plugin runtime mismatch: ' + builtinCode)
      assert(!catalogItem.entryUrl, 'official builtin leaked entryUrl: ' + builtinCode)
      assert(catalogItem.downloads === '内置', 'official builtin download label mismatch: ' + builtinCode)

      const managedItem = managedPlugins.find((item) => item.code === builtinCode)
      // 当前官方插件的审核后台记录。
      assert(managedItem?.builtin === true, 'managed official plugin is not builtin: ' + builtinCode)
      assert(!managedItem.entryUrl, 'managed official builtin leaked entryUrl: ' + builtinCode)
      await request('POST', '/api/dev/plugins/' + builtinCode + '/publish', null, founderToken, [400])
    }

    const curatedBuiltin = await request('PUT', '/api/dev/plugins/json_toolbox/curation', { official: false }, founderToken)
    // 尝试取消官方标记后的内置插件记录。
    assert(curatedBuiltin.payload.data.official === true, 'builtin official flag can be disabled')

    const officialCode = 'smoke_official_remote'
    // 后台直接上传的官方远程插件编码。
    const officialUploaded = await request('POST', '/api/dev/plugins/' + officialCode + '/package', {
      officialUpload: true,
      featured: true,
      files: buildPackageFiles(officialCode, '1.0.0')
    }, founderToken)
    // 官方插件直接发布响应。
    assert(officialUploaded.payload.data.status === 'published', 'official upload was not published immediately')
    assert(officialUploaded.payload.data.official === true, 'official upload lost official flag')
    assert(officialUploaded.payload.data.builtin === false, 'official remote upload was marked builtin')
    assert(officialUploaded.payload.data.runtime === 'vue', 'official remote upload runtime mismatch')
    assert(officialUploaded.payload.data.author === 'ToolZen Official', 'official upload author mismatch')
    assert(officialUploaded.payload.data.authorUserId === 0, 'official upload must be platform-owned')
    assert(officialUploaded.payload.data.publishedVersion === '1.0.0', 'official upload publishedVersion mismatch')
    assert(officialUploaded.payload.data.featured === true, 'official upload did not atomically set featured state')
    const officialCatalogResponse = await request('GET', '/api/store/plugins', null)
    // 官方上传后的公开目录。
    const officialCatalogItem = officialCatalogResponse.payload.data.find((item) => item.code === officialCode)
    // 公开目录中的官方远程插件。
    assert(officialCatalogItem?.official === true, 'official upload missing from catalog')
    assert(officialCatalogItem?.builtin === false, 'official catalog item was marked builtin')
    assert(officialCatalogItem?.entryUrl?.startsWith('http'), 'official catalog entryUrl is not absolute')
    const featuredCatalogResponse = await request('GET', '/api/store/plugins', null)
    // 开启平台推荐后的推荐目录。
    assert(featuredCatalogResponse.payload.data[0]?.code === officialCode, 'featured official plugin was not first in recommended catalog')
    await request('POST', '/api/dev/plugins/json_toolbox/package', {
      officialUpload: true,
      files: buildPackageFiles('json_toolbox', '9.0.0')
    }, founderToken, [400])

    const code = 'smoke_counter'
    // Plugin code under test.

    // 1. 未登录不可上传。
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles(code, '1.0.0') }, null, [401])

    // 2. 非法包被 400 拒绝（路径穿越 + 非法扩展名 + code 不一致）。
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: [{ path: '../evil.js', content: 'x' }] }, token, [400])
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: [{ path: 'run.exe', content: 'x' }] }, token, [400])
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles('other_code', '1.0.0') }, token, [400])
    const invalidBase64Files = buildPackageFiles(code, '1.0.0').map((file) =>
      file.path === 'README.md' ? { ...file, content: '%%%not-base64%%%', encoding: 'base64' } : file
    )
    // 非法 Base64 不得被静默解码为空文件，否则上传成功后插件包已经损坏。
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: invalidBase64Files }, token, [400])

    // 3. 合法上传 → draft，公开目录不可见。
    const uploaded = await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles(code, '1.0.0') }, token)
    assert(uploaded.payload.data.status === 'draft', 'uploaded package is not draft')
    assert(uploaded.payload.data.entryUrl === '/store-packages/' + code + '/1.0.0/index.js', 'entryUrl mismatch: ' + uploaded.payload.data.entryUrl)
    const hiddenDownloadAttempt = await request('POST', '/api/store/plugins/' + code + '/download', null)
    // 未公开插件的下载计数上报结果。
    assert(hiddenDownloadAttempt.payload.data.downloadCount === null, 'draft plugin download reporting must be a no-op')
    const hiddenDeveloperList = await request('GET', '/api/dev/plugins', null, token)
    // 开发者侧的草稿记录。
    assert(hiddenDeveloperList.payload.data.find((item) => item.code === code)?.downloadCount === 0, 'draft plugin download count was mutated')
    await request('POST', '/api/dev/plugins/' + code + '/package', {
      officialUpload: true,
      files: buildPackageFiles(code, '2.0.0')
    }, token, [403])
    let catalog = await request('GET', '/api/store/plugins', null)
    assert(!catalog.payload.data.some((item) => item.code === code), 'draft plugin leaked into public catalog')

    // 4. submit → publish → 公开目录可见，entryUrl 为绝对地址。
    await request('POST', '/api/dev/plugins/' + code + '/submit', null, token)
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, token, [403])
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, founderToken)
    catalog = await request('GET', '/api/store/plugins', null)
    const published = catalog.payload.data.find((item) => item.code === code)
    // Published catalog item.
    assert(published, 'published plugin missing from catalog')
    assert(published.version === '1.0.0', 'published version mismatch')
    assert(published.entryUrl && published.entryUrl.startsWith('http'), 'catalog entryUrl is not absolute: ' + published.entryUrl)
    assert(Array.isArray(published.features) && published.features[0]?.cmds?.length === 2, 'features[].cmds lost through publish')
    assert(published.homepage === 'https://example.com/smoke-counter', 'homepage lost through publish')
    assert(Array.isArray(published.changelog) && published.changelog.length === 1, 'changelog lost through publish')
    // manifest 里的 platform 是历史字段，服务端已废弃并 dropColumn（见 main.ts 的 store_plugins 迁移），
    // 这里只要求它被安静忽略：老插件包带着它上传不能报错，也不该再出现在目录里。
    assert(published.platform === undefined, 'platform is a retired field and must not come back through publish')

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
    const concurrentDownloads = await Promise.all(Array.from({ length: 20 }, () => request('POST', '/api/store/plugins/' + code + '/download', null)))
    // 同一已发布插件的并发下载计数请求。
    assert(concurrentDownloads.every((item) => item.payload.data.downloadCount !== null), 'published plugin download requests were not accepted')
    const detail = await request('GET', '/api/store/plugins/' + code, null)
    assert(detail.payload.data.downloads === '22', 'concurrent download count mismatch: ' + detail.payload.data.downloads)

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
    await request('DELETE', '/api/dev/plugins/' + officialCode, null, founderToken)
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
