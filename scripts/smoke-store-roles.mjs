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
const smokeDataDir = join(process.cwd(), 'data', 'smoke-roles')
// 冒烟专用数据目录：本用例会建备份，落在 <DATA_DIR>/backups 下，别混进本机开发时留的备份。

/**
 * 角色权限冒烟：user / developer / admin 三档闸门。
 *
 * 本用例验证带外管理员路径（STORE_ADMIN_USER_IDS）：
 * - 配成 '1' 以关掉「未配置 = 谁都能发」的开发便利分支，保证闸门生效
 * - 关闭自动播种（ADMIN_SEED_ENABLED=false），让第一个注册拿到 uid=1
 * - smoke-server.mjs 已覆盖创始人路径，本用例专门测试创始人失联时的恢复入口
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

/** 丢弃冒烟库与冒烟数据目录，让服务端重新建表。 */
async function resetSmokeDatabase() {
  for (const suffix of ['', '-wal', '-shm']) rmSync(smokeSqliteFile + suffix, { force: true })
  rmSync(smokeDataDir, { recursive: true, force: true })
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
      // 备份落在 <DATA_DIR>/backups 下，隔到冒烟目录里。
      DATA_DIR: smokeDataDir,
      // 清空 SMTP：冒烟不能真的发信，逼服务端把验证码打到控制台,下面从 stdout 抓。
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_USERNAME: '',
      SMTP_PASSWORD: '',
      SMTP_FROM: '',
      SMTP_SECURE: '',
      // 本用例的核心前提：配上带外管理员（STORE_ADMIN_USER_IDS），关掉「未配置 = 谁都能发」的兜底分支。
      STORE_ADMIN_USER_IDS: '1',
      // 关闭自动播种：本用例要测试带外管理员，不需要代码生成的创始人占用 uid=1。
      ADMIN_SEED_ENABLED: 'false',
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

    // 1. 第一个注册的用户拿到 uid=1，成为带外管理员（STORE_ADMIN_USER_IDS=1），第二个是普通用户。
    const admin = await createAccount('smoke_admin_' + suffix, `smoke_admin_${suffix}@example.com`)
    assert(admin.profile.id === 1, 'first registered user must be id 1 for STORE_ADMIN_USER_IDS=1 to apply, got ' + admin.profile.id)
    assert(admin.profile.role === 'user', 'registration must always grant the least privilege, got ' + admin.profile.role)
    // 注意 role 仍是 user：带外管理员身份来自 STORE_ADMIN_USER_IDS，不写库。这正是带外信任根的含义。

    const member = await createAccount('smoke_member_' + suffix, `smoke_member_${suffix}@example.com`)
    assert(member.profile.role === 'user', 'second user must default to role=user, got ' + member.profile.role)

    const code = 'smoke_role_' + suffix

    // 2. role=user 打不开开发者接口。
    await request('POST', '/api/dev/plugins', buildDraft(code), member.token, [403])
    await request('POST', '/api/dev/plugins/' + code + '/submit', null, member.token, [403])
    // 3. role=user 打不开后台接口。
    await request('GET', '/api/admin/users', null, member.token, [403])
    await request('PUT', '/api/admin/users/1/role', { role: 'admin' }, member.token, [403])

    // 4. 带外管理员（STORE_ADMIN_USER_IDS）可以进后台，且列表带出 role 字段。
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
    // 下架与运营属性也是管理员动作：作者能改自己的插件，但改不到它在商店里的位置。
    await request('POST', '/api/dev/plugins/' + code + '/unpublish', { reason: 'no' }, member.token, [403])
    await request('PUT', '/api/dev/plugins/' + code + '/curation', { featured: true }, member.token, [403])

    // 7. 角色要能扛过一次写库往返（role 必须在 upsert 的列清单与 update 清单里）。
    const relogin = await request('POST', '/api/auth/login', { username: member.profile.username, password: '123456' })
    assert(relogin.payload.data.userInfo.role === 'developer', 'role did not survive a write/read round trip — check the users upsert column list')

    // 8. 提到 admin 后，库内角色本身就足以发布与进后台，不再依赖环境变量。
    await request('PUT', '/api/admin/users/2/role', { role: 'admin' }, admin.token)
    await request('GET', '/api/admin/users', null, member.token)
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, member.token)
    const catalog = await request('GET', '/api/store/plugins', null)
    assert(catalog.payload.data.some((item) => item.code === code), 'published plugin missing from catalog')

    // 8.05 运营属性：分类走白名单，推荐位与官方标记只有管理员改得动。
    await request('PUT', '/api/dev/plugins/' + code + '/curation', { category: '不存在的分类' }, admin.token, [400])
    const curated = await request('PUT', '/api/dev/plugins/' + code + '/curation', {
      category: '效率办公',
      featured: true,
      official: false
    }, admin.token)
    assert(curated.payload.data.featured === true, '运营接口没有写入推荐位')
    assert(curated.payload.data.category === '效率办公', '运营接口没有写入分类')

    // 推荐位要能扛过一次写库往返：featured 是后加的列，upsert 的列清单漏了它就会静默丢值。
    const curatedCatalog = await request('GET', '/api/store/plugins', null)
    const curatedItem = curatedCatalog.payload.data.find((item) => item.code === code)
    // 商店目录里的那一条。
    assert(curatedItem?.featured === true, '推荐位没有落库 — 检查 store_plugins 的 upsert 列清单')

    // 8.06 下架：插件从公开目录消失，但记录还在，作者那边回到 draft 可以改版重投。
    const unpublished = await request('POST', '/api/dev/plugins/' + code + '/unpublish', { reason: '违规' }, admin.token)
    assert(unpublished.payload.data.status === 'draft', '下架后状态应回到 draft')
    assert(!unpublished.payload.data.publishedVersion, '下架后仍留着 publishedVersion')
    const afterUnpublish = await request('GET', '/api/store/plugins', null)
    assert(!afterUnpublish.payload.data.some((item) => item.code === code), '下架后插件仍在商店目录里')

    // 重新发布能回来：下架不是删除。
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, admin.token)
    const republished = await request('GET', '/api/store/plugins', null)
    assert(republished.payload.data.some((item) => item.code === code), '重新发布后插件没有回到商店目录')

    // 8.1 备份的权限是两档的：普通管理员能建能删，但下载要 canManageAdmins。
    //     整库副本里带着全部用户的密码哈希与库内配好的 SMTP 口令，
    //     这是「能管用户」与「能把账号库整个拷走」的分界，smoke-server 那边只跑得到创始人一侧。
    const memberView = await request('GET', '/api/admin/system/backups', null, member.token)
    assert(memberView.payload.data.canDownload === false, '普通管理员不该被标记为可下载备份')
    const adminView = await request('GET', '/api/admin/system/backups', null, admin.token)
    assert(adminView.payload.data.canDownload === true, '带外管理员应当可以下载备份')

    const madeByMember = await request('POST', '/api/admin/system/backups', null, member.token)
    const backupName = madeByMember.payload.data.created.name
    // 普通管理员建出来的备份文件名。
    await request('GET', `/api/admin/system/backups/${backupName}/download`, null, member.token, [403])
    await request('DELETE', `/api/admin/system/backups/${backupName}`, null, member.token)

    // 9. 降回 user 后闸门立刻重新关上。
    await request('PUT', '/api/admin/users/2/role', { role: 'user' }, admin.token)
    await request('GET', '/api/admin/users', null, member.token, [403])
    await request('GET', '/api/admin/system/backups', null, member.token, [403])
    await request('POST', '/api/dev/plugins', buildDraft(code + '_again'), member.token, [403])

    // 10. 后台建号与改资料同样受管理员闸门保护。
    await request('POST', '/api/admin/users', { username: 'smoke_evil_' + suffix, password: '123456' }, member.token, [403])
    await request('PUT', '/api/admin/users/1', { nickname: 'hijacked' }, member.token, [403])

    // 11. 后台建号：不需要邮箱验证码（邮箱未必在管理员手里），建完能直接登录。
    const createdName = 'smoke_created_' + suffix
    // 后台新建的账号名。
    const created = await request('POST', '/api/admin/users', {
      username: createdName,
      password: 'init123456',
      nickname: '后台建号',
      email: `smoke_created_${suffix}@example.com`,
      role: 'developer'
    }, admin.token)
    assert(created.payload.data.role === 'developer', '建号未按请求写入角色，实际为 ' + created.payload.data.role)
    assert(created.payload.data.password === undefined, '建号响应泄漏了密码哈希')
    const createdId = created.payload.data.id
    // 新账号 ID。
    const createdLogin = await request('POST', '/api/auth/login', { username: createdName, password: 'init123456' })
    assert(createdLogin.payload.data.userInfo.id === createdId, '后台建的号无法用初始密码登录')

    // 12. 建号接口不能造出管理员：否则它就成了绕过「创始人独占授予权」的后门。
    await request('POST', '/api/admin/users', { username: createdName + '_a', password: '123456', role: 'admin' }, admin.token, [400])
    await request('POST', '/api/admin/users', { username: createdName + '_f', password: '123456', role: 'founder' }, admin.token, [400])

    // 13. 建号入参校验与查重，口径与注册接口一致。
    await request('POST', '/api/admin/users', { username: createdName, password: '123456' }, admin.token, [409])
    await request('POST', '/api/admin/users', { username: createdName + '_b', password: '123', role: 'user' }, admin.token, [400])
    await request('POST', '/api/admin/users', { username: createdName + '_c', password: '123456', email: 'not-an-email' }, admin.token, [400])
    await request('POST', '/api/admin/users', { username: createdName + '_d', password: '123456', email: `smoke_created_${suffix}@example.com` }, admin.token, [409])

    // 14. 改资料：只动传入的字段，未传的保持原值。
    const renamed = await request('PUT', '/api/admin/users/' + createdId, { nickname: '改过的昵称' }, admin.token)
    assert(renamed.payload.data.nickname === '改过的昵称', '昵称未被改写')
    assert(renamed.payload.data.email === `smoke_created_${suffix}@example.com`, '未传的邮箱字段被清掉了')
    assert(renamed.payload.data.role === 'developer', '改资料不应动到角色')

    // 15. 邮箱可清空，但不能与他人重复。
    await request('PUT', '/api/admin/users/' + createdId, { email: `smoke_member_${suffix}@example.com` }, admin.token, [409])
    const cleared = await request('PUT', '/api/admin/users/' + createdId, { email: '' }, admin.token)
    assert(cleared.payload.data.email === null, '邮箱未被清空')

    // 16. 重置密码后旧密码立即失效。
    await request('PUT', '/api/admin/users/' + createdId, { password: 'reset123456' }, admin.token)
    await request('POST', '/api/auth/login', { username: createdName, password: 'init123456' }, null, [401])
    await request('POST', '/api/auth/login', { username: createdName, password: 'reset123456' })

    // 17. 改资料的边界：空请求、非法长度、不存在的用户。
    await request('PUT', '/api/admin/users/' + createdId, {}, admin.token, [400])
    await request('PUT', '/api/admin/users/' + createdId, { nickname: '' }, admin.token, [400])
    await request('PUT', '/api/admin/users/' + createdId, { password: '123' }, admin.token, [400])
    await request('PUT', '/api/admin/users/9999', { nickname: 'x' }, admin.token, [404])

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
