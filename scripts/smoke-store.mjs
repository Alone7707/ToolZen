import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'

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

/**
 * 带客户端能力头的商店请求。
 *
 * 用来验证「服务端按客户端自报的 apiLevel 标注兼容性」这条链路：
 * 同一份目录，不同级别的客户端应当拿到不同的 compatible 结论。
 */
async function requestAsClient(path, apiLevel, appVersion = '0.0.28') {
  const headers = { 'Content-Type': 'application/json' }
  // Request headers.
  if (apiLevel != null) headers['X-ToolZen-Api-Level'] = String(apiLevel)
  if (appVersion != null) headers['X-ToolZen-App-Version'] = String(appVersion)
  const response = await fetch(baseUrl + path, { headers })
  // HTTP response.
  const text = await response.text()
  // Response text.
  const payload = text ? JSON.parse(text) : null
  // Parsed payload.
  assert(response.status === 200, 'GET ' + path + ' (apiLevel=' + apiLevel + ') expected 200 but got ' + response.status + ': ' + text)
  return payload
}

/** 上传插件包 zip：请求体是原始字节，官方上传那两个开关走 query。 */
async function uploadZip(code, zipBuffer, token, expectedStatuses = [200], query = '') {
  const headers = { 'Content-Type': 'application/zip' }
  // Request headers.
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(baseUrl + '/api/dev/plugins/' + code + '/package' + query, { method: 'POST', headers, body: zipBuffer })
  // HTTP response.
  const text = await response.text()
  // Response text.
  const payload = text ? JSON.parse(text) : null
  // Parsed payload.
  assert(expectedStatuses.includes(response.status), 'POST zip ' + code + ' expected ' + expectedStatuses.join('/') + ' but got ' + response.status + ': ' + text)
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
    permissions: ['clipboard:write', 'file:read', 'file:write'],
    features: [{ name: '计数', description: '点击 +1', code: 'counter', cmds: ['count', { type: 'regex', match: '^\\d+$' }, { type: 'file' }] }],
    clipboardRules: [{ name: '剪贴板文件', pattern: '剪贴板中复制的文件', example: '复制几个文件后唤出主窗口', action: '批量重命名', matchType: 'file' }],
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

/** 把包内文件打成 zip；prefix 用来模拟打包工具多套的那一层目录。 */
async function buildPackageZip(files, prefix = '') {
  const zip = new JSZip()
  // 待打包内容。
  for (const file of files) zip.file(prefix + file.path, file.content)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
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
    const officialUploaded = await uploadZip(officialCode, await buildPackageZip(buildPackageFiles(officialCode, '1.0.0')), founderToken, [200], '?officialUpload=1&featured=1')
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
    await uploadZip('json_toolbox', await buildPackageZip(buildPackageFiles('json_toolbox', '9.0.0')), founderToken, [400], '?officialUpload=1')

    const code = 'smoke_counter'
    // Plugin code under test.

    // 1. 未登录不可上传。
    await uploadZip(code, await buildPackageZip(buildPackageFiles(code, '1.0.0')), null, [401])

    // 2. 非法包被 400 拒绝（路径穿越 + 非法扩展名 + code 不一致）。
    await uploadZip(code, await buildPackageZip([{ path: '../evil.js', content: 'x' }]), token, [400])
    await uploadZip(code, await buildPackageZip([{ path: 'run.exe', content: 'x' }]), token, [400])
    await uploadZip(code, await buildPackageZip(buildPackageFiles('other_code', '1.0.0')), token, [400])
    // JSON 散文件协议已经撤掉，再拿 JSON 传包要给出可读的提示，而不是当成合法包收下。
    await request('POST', '/api/dev/plugins/' + code + '/package', { files: buildPackageFiles(code, '1.0.0') }, token, [400])
    // 权限白名单之外的值必须被拒（file:delete 不在 clipboard:read / file:write 这一档里）。
    await uploadZip(code, await buildPackageZip(buildPackageFiles(code, '1.0.0').map((file) => (
      file.path === 'manifest.json'
        ? { ...file, content: JSON.stringify({ ...JSON.parse(file.content), permissions: ['file:delete'] }, null, 2) }
        : file
    ))), token, [400])
    // 剪贴板识别规则的 matchType 同理，写个不存在的类型要拒。
    await uploadZip(code, await buildPackageZip(buildPackageFiles(code, '1.0.0').map((file) => (
      file.path === 'manifest.json'
        ? { ...file, content: JSON.stringify({ ...JSON.parse(file.content), clipboardRules: [{ name: 'x', pattern: 'x', example: 'x', action: 'x', matchType: 'folder' }] }, null, 2) }
        : file
    ))), token, [400])

    // 3. 合法上传 → draft，公开目录不可见。
    const uploaded = await uploadZip(code, await buildPackageZip(buildPackageFiles(code, '1.0.0')), token)
    assert(uploaded.payload.data.status === 'draft', 'uploaded package is not draft')
    assert(uploaded.payload.data.entryUrl === '/store-packages/' + code + '/1.0.0/index.js', 'entryUrl mismatch: ' + uploaded.payload.data.entryUrl)
    // 新开放的文件权限与 file 形态的指令 / 剪贴板规则都要原样收下（白名单放宽之后别被顺手砍掉）。
    assert((uploaded.payload.data.permissions || []).includes('file:read') && (uploaded.payload.data.permissions || []).includes('file:write'), 'uploaded manifest lost the new file permissions: ' + JSON.stringify(uploaded.payload.data.permissions))
    assert((uploaded.payload.data.clipboardRules || []).some((rule) => rule.matchType === 'file'), 'uploaded manifest lost the file clipboard rule: ' + JSON.stringify(uploaded.payload.data.clipboardRules))
    assert((uploaded.payload.data.features || []).some((feature) => (feature.cmds || []).some((cmd) => cmd && cmd.type === 'file')), 'uploaded manifest lost the file cmd: ' + JSON.stringify(uploaded.payload.data.features))
    const hiddenDownloadAttempt = await request('POST', '/api/store/plugins/' + code + '/download', null)
    // 未公开插件的下载计数上报结果。
    assert(hiddenDownloadAttempt.payload.data.downloadCount === null, 'draft plugin download reporting must be a no-op')
    const hiddenDeveloperList = await request('GET', '/api/dev/plugins', null, token)
    // 开发者侧的草稿记录。
    assert(hiddenDeveloperList.payload.data.find((item) => item.code === code)?.downloadCount === 0, 'draft plugin download count was mutated')
    await uploadZip(code, await buildPackageZip(buildPackageFiles(code, '2.0.0')), token, [403], '?officialUpload=1')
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
    assert(Array.isArray(published.features) && published.features[0]?.cmds?.length === 3, 'features[].cmds lost through publish')
    assert((published.features[0]?.cmds || []).some((cmd) => cmd && cmd.type === 'file'), 'file cmd lost through publish')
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
    await uploadZip(code, await buildPackageZip(buildPackageFiles(code, '1.0.0')), token, [400])
    const bumped = await uploadZip(code, await buildPackageZip(buildPackageFiles(code, '1.1.0')), token)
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

    // 10. zip 包上传：后台与一键脚本走的就是这条。
    const zipCode = 'smoke_zip'
    // zip 上传用的插件编码。
    const zipBytes = await buildPackageZip(buildPackageFiles(zipCode, '1.0.0'))
    // 最小合法插件包 zip。
    await uploadZip(zipCode, Buffer.from('not a zip at all'), token, [400])
    await uploadZip(zipCode, await buildPackageZip([{ path: 'index.js', content: 'export default {}\n' }]), token, [400])
    await uploadZip(zipCode, await buildPackageZip(buildPackageFiles(zipCode, '1.0.0').map((file) => (
      file.path === 'index.js' ? { ...file, path: '../evil.js' } : file
    ))), token, [400])
    const zipUploaded = await uploadZip(zipCode, zipBytes, token)
    assert(zipUploaded.payload.data.status === 'draft', 'zip upload is not draft: ' + JSON.stringify(zipUploaded.payload.data.status))
    assert(zipUploaded.payload.data.entryUrl === '/store-packages/' + zipCode + '/1.0.0/index.js', 'zip upload entryUrl mismatch: ' + zipUploaded.payload.data.entryUrl)
    const zipEntry = await fetch(baseUrl + zipUploaded.payload.data.entryUrl)
    // 解包后落盘的入口文件。
    assert(zipEntry.ok, 'zip uploaded entry is not served: ' + zipEntry.status)
    assert((await zipEntry.text()).includes('SmokeCounter'), 'zip uploaded entry content mismatch')
    const zipStep = await fetch(baseUrl + '/store-packages/' + zipCode + '/1.0.0/step.mjs')
    // 解包后落盘的非入口文件。
    assert(zipStep.ok, 'zip uploaded extra file is not served: ' + zipStep.status)
    // 多套一层目录（右键压缩 dist 文件夹压出来的形态）也要认。
    const wrappedZip = await buildPackageZip(buildPackageFiles(zipCode, '2.0.0'), 'dist/')
    const wrappedUploaded = await uploadZip(zipCode, wrappedZip, token)
    assert(wrappedUploaded.payload.data.status === 'draft', 'wrapped zip upload is not draft')
    assert(wrappedUploaded.payload.data.version === '2.0.0', 'wrapped zip version mismatch: ' + wrappedUploaded.payload.data.version)
    // 官方 zip 上传：officialUpload 与 featured 走 query。
    const zipOfficialCode = 'smoke_zip_official'
    // 官方 zip 上传用的插件编码。
    const zipOfficial = await uploadZip(zipOfficialCode, await buildPackageZip(buildPackageFiles(zipOfficialCode, '1.0.0')), founderToken, [200], '?officialUpload=1&featured=1')
    assert(zipOfficial.payload.data.status === 'published', 'official zip upload was not published: ' + zipOfficial.payload.data.status)
    assert(zipOfficial.payload.data.official === true && zipOfficial.payload.data.featured === true, 'official zip upload lost official/featured flags')
    await uploadZip(zipOfficialCode, await buildPackageZip(buildPackageFiles(zipCode, '3.0.0')), token, [403], '?officialUpload=1')
    await request('DELETE', '/api/dev/plugins/' + zipCode, null, token)
    await request('DELETE', '/api/dev/plugins/' + zipOfficialCode, null, founderToken)

    // 11. 一键上传脚本：把目录打成 zip 走同一条接口。
    const cliDir = mkdtempSync(join(tmpdir(), 'toolzen-publish-cli-'))
    // 临时插件目录。
    const cliCode = 'smoke_cli_plugin'
    // 脚本上传用的插件编码。
    writeFileSync(join(cliDir, 'manifest.json'), JSON.stringify({
      code: cliCode,
      name: 'CLI 冒烟插件',
      version: '1.0.0',
      description: '一键上传脚本冒烟',
      author: 'smoke-dev',
      entry: 'index.js',
      runtime: 'vue',
      category: '开发工具'
    }, null, 2), 'utf8')
    writeFileSync(join(cliDir, 'index.js'), 'export default {}\n', 'utf8')
    const cliRun = spawnSync(process.execPath, [
      join(process.cwd(), 'scripts', 'publish-plugin.mjs'), cliDir,
      '--api', baseUrl, '--username', username, '--password', '123456'
    ], { encoding: 'utf8' })
    // publish-plugin.mjs 的输出。
    assert(cliRun.status === 0, 'publish-plugin.mjs 失败: ' + cliRun.stdout + cliRun.stderr)
    assert(cliRun.stdout.includes('个文件打包成'), 'publish-plugin.mjs 没有报出 zip 打包结果: ' + cliRun.stdout)
    const cliList = await request('GET', '/api/dev/plugins', null, token)
    assert(cliList.payload.data.some((item) => item.code === cliCode && item.status === 'draft'), 'publish-plugin.mjs 上传的插件不在草稿列表里')
    const cliEntry = await fetch(baseUrl + '/store-packages/' + cliCode + '/1.0.0/index.js')
    // 脚本上传后落盘的入口文件。
    assert(cliEntry.ok, 'publish-plugin.mjs 上传的包没有解包落盘: ' + cliEntry.status)
    await request('DELETE', '/api/dev/plugins/' + cliCode, null, token)
    rmSync(cliDir, { recursive: true, force: true })

    // 12. 后台「插件分类」页的那套 CRUD：改清单 → 公开接口跟着变 → 上传校验按新清单走。
    const defaults = await request('GET', '/api/store/categories', null)
    // 默认分类清单（内置四类）。
    assert(
      JSON.stringify(defaults.payload.data.categories) === JSON.stringify(['开发工具', '效率办公', '媒体处理', '系统工具']),
      '默认分类清单不对：' + JSON.stringify(defaults.payload.data.categories)
    )
    const managedDefaults = await request('GET', '/api/admin/plugin-categories', null, founderToken)
    // 后台分类管理列表。
    assert(managedDefaults.payload.data.length === 4, '后台分类列表不是 4 条：' + managedDefaults.payload.data.length)
    assert(managedDefaults.payload.data[0].sortOrder <= managedDefaults.payload.data[1].sortOrder, '分类列表没有按顺序返回')

    const created = await request('POST', '/api/admin/plugin-categories', { name: '生活服务' }, founderToken)
    // 新增分类后的清单。
    const createdRecord = created.payload.data.find((item) => item.name === '生活服务')
    assert(Boolean(createdRecord), '新增分类没有出现在清单里')
    await request('POST', '/api/admin/plugin-categories', { name: '生活服务' }, founderToken, [400])
    // 重名与空名都要被挡。
    await request('POST', '/api/admin/plugin-categories', { name: '   ' }, founderToken, [400])

    // 上移一位：顺序即客户端筛选条的顺序。
    await request('POST', '/api/admin/plugin-categories/' + createdRecord.id + '/move', { direction: 'up' }, founderToken)
    const reordered = await request('GET', '/api/admin/plugin-categories', null, founderToken)
    // 换位后的清单。
    assert(reordered.payload.data[reordered.payload.data.length - 2].name === '生活服务', '上移没生效：' + JSON.stringify(reordered.payload.data.map((item) => item.name)))
    await request('POST', '/api/admin/plugin-categories/' + createdRecord.id + '/move', { direction: 'sideways' }, founderToken, [400])

    const publicAfterCreate = await request('GET', '/api/store/categories', null)
    // 公开接口在新增之后的清单。
    assert(publicAfterCreate.payload.data.categories.includes('生活服务'), '新增的分类没有进入公开清单')

    // 用它上传：新清单里的分类收，已经删掉的分类不收。
    const categoryCode = 'smoke_category'
    // 用自定义分类上传的插件编码。
    const withCategory = (files, category) => files.map((file) => (
      file.path === 'manifest.json' ? { ...file, content: file.content.replace('"开发工具"', '"' + category + '"') } : file
    ))
    const customUploaded = await uploadZip(categoryCode, await buildPackageZip(withCategory(buildPackageFiles(categoryCode, '1.0.0'), '生活服务')), token)
    // 新分类下的上传结果。
    assert(customUploaded.payload.data.category === '生活服务', '自定义分类没写进记录：' + customUploaded.payload.data.category)
    // 运营属性那条路（后台运营下拉）同样只认当前清单。
    const curated = await request('PUT', '/api/dev/plugins/' + categoryCode + '/curation', { category: '生活服务' }, founderToken)
    // 改到清单内分类的运营结果。
    assert(curated.payload.data.category === '生活服务', '运营属性没接受清单内的分类：' + curated.payload.data.category)
    await request('PUT', '/api/dev/plugins/' + categoryCode + '/curation', { category: '不存在分类' }, founderToken, [400])

    // 删除：还在被插件使用时先 409 挡一道，把占用数回给前端让运营确认。
    const blocked = await request('DELETE', '/api/admin/plugin-categories/' + createdRecord.id, null, founderToken, [409])
    // 被占用的删除请求。
    assert(blocked.payload.data.pluginCount === 1, '占用计数不对：' + JSON.stringify(blocked.payload.data))

    // 改名：只改清单，已经在用旧名字的插件不被自动改掉，并且回传受影响数量。
    const renamed = await request('PUT', '/api/admin/plugin-categories/' + createdRecord.id, { name: '居家生活' }, founderToken)
    // 改名结果。
    assert(renamed.payload.data.categories.some((item) => item.name === '居家生活'), '改名没生效')
    assert(renamed.payload.data.previousName === '生活服务', '改名结果没带上原名：' + renamed.payload.data.previousName)
    assert(renamed.payload.data.stalePlugins === 1, '改名没报出还在用旧名字的插件数：' + renamed.payload.data.stalePlugins)
    const publicAfterRename = await request('GET', '/api/store/categories', null)
    // 改名后的公开清单。
    assert(publicAfterRename.payload.data.categories.includes('居家生活') && !publicAfterRename.payload.data.categories.includes('生活服务'), '改名没有同步到公开清单')
    const renamedPlugin = await request('GET', '/api/dev/plugins', null, token)
    // 改名后插件记录里的分类（草稿只在开发者列表里）。
    const renamedRecord = renamedPlugin.payload.data.find((item) => item.code === categoryCode)
    assert(renamedRecord?.category === '生活服务', '改名把插件的分类也顺手改了：' + renamedRecord?.category)

    // 确认删除：带 force 才真的删。
    await request('DELETE', '/api/admin/plugin-categories/' + createdRecord.id + '?force=1', null, founderToken)
    const publicAfterDelete = await request('GET', '/api/store/categories', null)
    // 删除后的公开清单。
    assert(!publicAfterDelete.payload.data.categories.includes('居家生活'), '删除的分类还在公开清单里')
    await request('DELETE', '/api/admin/plugin-categories/' + createdRecord.id + '?force=1', null, founderToken, [404])
    // 删过之后，这个分类不能再被用来上传。
    await uploadZip(categoryCode, await buildPackageZip(withCategory(buildPackageFiles(categoryCode, '2.0.0'), '居家生活')), token, [400])
    await request('DELETE', '/api/dev/plugins/' + categoryCode, null, token)

    // 权限闸门：开发者令牌不能改分类。
    await request('POST', '/api/admin/plugin-categories', { name: '不该建成' }, token, [403])

    // ---- 兼容性标注：同一份目录，不同 apiLevel 的客户端拿到不同结论 ----
    {
      // 一个硬依赖屏幕采集（需要 2 级）的插件。
      const captureCode = 'smoke_capture_plugin'
      // 兼容性冒烟用的插件编码。
      const captureManifest = buildPackageFiles(captureCode, '1.0.0')
      // 这份包的原始文件清单。
      const patched = captureManifest.map((file) => {
        if (file.path !== 'manifest.json') return file
        const manifest = JSON.parse(file.content)
        // 包内 manifest。
        manifest.permissions = ['screen:capture']
        manifest.requires = ['screen:capture']
        manifest.minApiLevel = 2
        return { path: file.path, content: JSON.stringify(manifest, null, 2) }
      })
      const uploaded = await uploadZip(captureCode, await buildPackageZip(patched), token, [200])
      // 上传结果。
      await request('POST', '/api/dev/plugins/' + captureCode + '/submit', null, token)
      await request('POST', '/api/dev/plugins/' + captureCode + '/publish', null, founderToken)

      // 1 级客户端（旧版本）：应当被标注为不兼容，并列出缺的能力。
      const legacy = await requestAsClient('/api/store/plugins', 1)
      // 旧客户端看到的目录。
      const legacyItem = legacy.data.find((item) => item.code === captureCode)
      assert(legacyItem, '1 级客户端目录里找不到刚发布的插件')
      assert(legacyItem.compatible === false, '1 级客户端应当被标注为跑不动这个插件：' + JSON.stringify(legacyItem.compatible))
      assert(legacyItem.requiredApiLevel === 2, '要求级别应当报 2：' + legacyItem.requiredApiLevel)
      assert(
        Array.isArray(legacyItem.missingCapabilities) && legacyItem.missingCapabilities.includes('screen:capture'),
        '应当报出缺 screen:capture：' + JSON.stringify(legacyItem.missingCapabilities)
      )
      assert(legacyItem.upgradeRecommended === true, '级别不够时应当建议升级客户端')

      // 2 级客户端（当前版本）：同一插件应当被标注为兼容。
      const current = await requestAsClient('/api/store/plugins', 2)
      // 当前客户端看到的目录。
      const currentItem = current.data.find((item) => item.code === captureCode)
      assert(currentItem, '2 级客户端目录里找不到刚发布的插件')
      assert(currentItem.compatible === true, '2 级客户端应当能跑这个插件：' + JSON.stringify(currentItem.compatible))
      assert(
        Array.isArray(currentItem.missingCapabilities) && currentItem.missingCapabilities.length === 0,
        '2 级客户端不该缺任何能力：' + JSON.stringify(currentItem.missingCapabilities)
      )
      assert(currentItem.upgradeRecommended === false, '兼容时不该建议升级')

      // 不带头的请求（老客户端 / 官网 / curl）：一个字都不标注，由客户端运行时闸门兜底。
      const anonymous = await request('GET', '/api/store/plugins', null)
      // 没带客户端身份的目录。
      const anonymousItem = anonymous.payload.data.find((item) => item.code === captureCode)
      assert(anonymousItem, '无头目录里找不到刚发布的插件')
      assert(anonymousItem.compatible === undefined, '没带级别头时不该给兼容结论：' + JSON.stringify(anonymousItem.compatible))
      assert(anonymousItem.requiredApiLevel === undefined, '没带级别头时不该出现 requiredApiLevel')

      // 详情接口与列表同一口径，否则会出现「卡片说不能装、详情页说能装」。
      const legacyDetail = await requestAsClient('/api/store/plugins/' + captureCode, 1)
      // 旧客户端看到的详情。
      assert(legacyDetail.data.compatible === false, '详情接口的结论必须与列表一致')

      await request('DELETE', '/api/dev/plugins/' + captureCode, null, token)
      console.log('  ✅ 兼容性标注：1 级客户端看到 compatible=false 并列出缺的能力，2 级看到 true，无头请求不做标注（列表与详情口径一致）')
    }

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
