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

const smokeSqliteFile = join(process.cwd(), 'data', 'atoolbox-store-roles-smoke.db')
// SQLite 冒烟库文件，与真实库和 smoke-store 的库都隔离。

/**
 * 角色权限冒烟：user / developer / admin 三档闸门。
 *
 * 关键前提：本用例把 STORE_ADMIN_USER_IDS 配成 '1'。
 * smoke-store.mjs 特意留空以覆盖「未配置管理员 + 开发模式 = 谁都能发」的本地便利分支，
 * 那条分支会让所有权限判定恒真，测不出闸门。这里配上管理员正是为了把那条分支关掉。
 */

let port = Number(process.env.SMOKE_ROLES_PORT || 3921)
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

/** 丢弃冒烟库，让服务端重新建表。 */
async function resetSmokeDatabase() {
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

/** 注册并登录一个账号，返回 { token, profile }。 */
async function createAccount(username, email) {
  const emailCode = await requestVerificationCode(email)
  // 开发模式下从服务端控制台抓到的验证码。
  await request('POST', '/api/auth/register', { username, password: '123456', nickname: username, email, emailCode })
  const login = await request('POST', '/api/auth/login', { username, password: '123456' })
  // 登录响应。
  const token = login.payload.data.token
  assert(token, username + ' login did not return token')
  return { token, profile: login.payload.data.userInfo }
}

/** 最小合法的插件元数据（外链模式，不必上传包）。 */
function buildDraft(code) {
  return { code, name: '角色冒烟插件', version: '1.0.0', description: '权限闸门冒烟', author: 'smoke', category: '开发工具', entryUrl: 'https://example.com/plugin/index.js' }
}

async function run() {
  await selectPort(port)
  await resetSmokeDatabase()
  if (existsSync(storePluginsPath)) rmSync(storePluginsPath, { force: true })
  rmSync(storePackagesDir, { recursive: true, force: true })

  const child = spawn(process.execPath, [join('server', 'dist', 'main.js')], {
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
      // 本用例的核心前提：配上环境变量管理员，关掉「未配置 = 谁都能发」的兜底分支。
      STORE_ADMIN_USER_IDS: '1',
      NODE_ENV: 'development',
      API_RATE_LIMIT_MAX: '5000',
      AUTH_RATE_LIMIT_MAX: '500'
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

    // 1. 第一个注册的是环境变量指定的管理员（id 1），第二个是普通用户。
    const admin = await createAccount('smoke_admin_' + suffix, `smoke_admin_${suffix}@example.com`)
    assert(admin.profile.id === 1, 'first registered user must be id 1 for STORE_ADMIN_USER_IDS=1 to apply, got ' + admin.profile.id)
    assert(admin.profile.role === 'user', 'registration must always grant the least privilege, got ' + admin.profile.role)
    // 注意 role 仍是 user：管理员身份来自环境变量，不写库。这正是带外信任根的含义。

    const member = await createAccount('smoke_member_' + suffix, `smoke_member_${suffix}@example.com`)
    assert(member.profile.role === 'user', 'second user must default to role=user, got ' + member.profile.role)

    const code = 'smoke_role_' + suffix

    // 2. role=user 打不开开发者接口。
    await request('POST', '/api/dev/plugins', buildDraft(code), member.token, [403])
    await request('POST', '/api/dev/plugins/' + code + '/submit', null, member.token, [403])
    // 3. role=user 打不开后台接口。
    await request('GET', '/api/admin/users', null, member.token, [403])
    await request('PUT', '/api/admin/users/1/role', { role: 'admin' }, member.token, [403])

    // 4. 环境变量管理员可以进后台，且列表带出 role 字段。
    const listed = await request('GET', '/api/admin/users', null, admin.token)
    assert(listed.payload.data.length === 2, 'admin user list should contain both accounts')
    assert(listed.payload.data.every((item) => typeof item.role === 'string'), 'admin user list must expose role')
    assert(listed.payload.data.every((item) => item.password === undefined), 'admin user list must not leak password hashes')

    // 5. 入参校验：不能改自己、角色必须合法、用户必须存在。
    await request('PUT', '/api/admin/users/1/role', { role: 'user' }, admin.token, [400])
    await request('PUT', '/api/admin/users/2/role', { role: 'superuser' }, admin.token, [400])
    await request('PUT', '/api/admin/users/9999/role', { role: 'developer' }, admin.token, [404])

    // 6. 授予 developer 后即可创建草稿与送审，但仍不能发布。
    const granted = await request('PUT', '/api/admin/users/2/role', { role: 'developer' }, admin.token)
    assert(granted.payload.data.role === 'developer', 'grant response should echo the new role')
    await request('POST', '/api/dev/plugins', buildDraft(code), member.token)
    await request('POST', '/api/dev/plugins/' + code + '/submit', null, member.token)
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, member.token, [403])
    await request('POST', '/api/dev/plugins/' + code + '/reject', { reason: 'no' }, member.token, [403])

    // 7. 角色要能扛过一次写库往返（role 必须在 upsert 的列清单与 update 清单里）。
    const relogin = await request('POST', '/api/auth/login', { username: member.profile.username, password: '123456' })
    assert(relogin.payload.data.userInfo.role === 'developer', 'role did not survive a write/read round trip — check the users upsert column list')

    // 8. 提到 admin 后，库内角色本身就足以发布与进后台，不再依赖环境变量。
    await request('PUT', '/api/admin/users/2/role', { role: 'admin' }, admin.token)
    await request('GET', '/api/admin/users', null, member.token)
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, member.token)
    const catalog = await request('GET', '/api/store/plugins', null)
    assert(catalog.payload.data.some((item) => item.code === code), 'published plugin missing from catalog')

    // 9. 降回 user 后闸门立刻重新关上。
    await request('PUT', '/api/admin/users/2/role', { role: 'user' }, admin.token)
    await request('GET', '/api/admin/users', null, member.token, [403])
    await request('POST', '/api/dev/plugins', buildDraft(code + '_again'), member.token, [403])

    console.log('smoke-store-roles: ok')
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
