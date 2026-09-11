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

const smokeSqliteFile = join(process.cwd(), 'data', 'toolzen-store-roles-smoke.db')
// SQLite 冒烟库文件，与真实库和 smoke-store 的库都隔离。
const smokeDataDir = join(process.cwd(), 'data', 'smoke-roles')
// 冒烟专用数据目录：本用例会建备份，落在 <DATA_DIR>/backups 下，别混进本机开发时留的备份。
const founderName = 'smoke_founder'
// 播种出来的创始人用户名，与下面传给子进程的 ADMIN_USERNAME 一致。
const founderPassword = 'founder123456'
// 创始人密码写死：生产模式下 ADMIN_PASSWORD 留空会随机生成、只打一次日志，冒烟就登不进去了。

/**
 * 角色权限冒烟：user / developer / admin / founder 四档闸门。
 *
 * 生产模式的连带影响：没配 SMTP 时验证码不再打印到控制台，注册接口直接 500，
 * 所以账号一律由创始人经 POST /api/admin/users 建，不走注册。注册本身的最小权限
 * 由 smoke-server 覆盖。
 */

let port = Number(process.env.SMOKE_ROLES_PORT || 3921)
// Smoke server port（Windows 上 WinNAT 会保留成片端口，运行时自动改选可用的）。
let baseUrl = 'http://127.0.0.1:' + port
// Smoke server base URL.
const storePluginsPath = join(process.cwd(), 'data', 'store-plugins.json')
// Dev store records path.
const storePackagesDir = join(smokeDataDir, 'store-packages')
// 上传插件包的落盘目录。必须跟着 DATA_DIR 算：服务端就是这么定的，
// 按 cwd 算会清错地方——真正被读的那个目录留着上一轮的残留。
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

/** 用创始人权限建号并登录，返回 { token, profile }。生产模式下注册接口发不出验证码，只能走这条。 */
async function createAccount(founderToken, username, email, role = 'user') {
  const created = await request('POST', '/api/admin/users', { username, password: '123456', nickname: username, email, role }, founderToken)
  // 后台建号响应。
  const login = await request('POST', '/api/auth/login', { username, password: '123456' })
  // 登录响应。
  const token = login.payload.data.token
  assert(token, username + ' login did not return token')
  return { token, profile: login.payload.data.userInfo, id: created.payload.data.id }
}

/** 最小合法的插件元数据（外链模式，不必上传包）。 */
function buildDraft(code) {
  return { code, name: '角色冒烟插件', version: '1.0.0', description: '权限闸门冒烟', author: 'smoke', category: '开发工具', entryUrl: 'https://example.com/plugin/index.js' }
}

/** 组装官方上传权限测试使用的最小合法插件包。 */
function buildPackageFiles(code) {
  const manifest = {
    code,
    name: '官方上传角色冒烟',
    version: '1.0.0',
    description: '验证官方插件上传权限',
    author: 'smoke',
    entry: 'index.js',
    runtime: 'vue',
    category: '开发工具'
  }
  // 插件清单。
  return [
    { path: 'manifest.json', content: JSON.stringify(manifest) },
    { path: 'index.js', content: 'export default {}\n' }
  ]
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
      // 清空 SMTP：冒烟不能真的发信。生产模式下这也意味着验证码发不出去，
      // 注册链路直接 500 —— 所以本用例的账号全部由创始人经后台建号接口创建。
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_USERNAME: '',
      SMTP_PASSWORD: '',
      SMTP_FROM: '',
      SMTP_SECURE: '',
      // 生产模式用于同时覆盖生产环境的注册与密钥策略；角色权限本身不再依赖环境。
      NODE_ENV: 'production',
      // 创始人是唯一的管理员来源，必须播种出来；密码写死，否则生产模式会随机生成。
      ADMIN_SEED_ENABLED: 'true',
      ADMIN_USERNAME: founderName,
      ADMIN_PASSWORD: founderPassword,
      ADMIN_EMAIL: 'smoke_founder@example.com',
      API_RATE_LIMIT_MAX: '5000',
      AUTH_RATE_LIMIT_MAX: '500',
      // 关掉后台登录的滑块验证码：这组用例探的是权限闸门，不该被三步验证流程挡住。
      // 验证码自己的回归在 pnpm smoke:login-captcha。
      LOGIN_CAPTCHA_ENABLED: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // Server child process.

  child.stdout.on('data', (chunk) => {
    process.stdout.write('[server] ' + chunk.toString())
  })
  child.stderr.on('data', (chunk) => {
    process.stderr.write('[server] ' + chunk.toString())
  })

  try {
    await waitForServer()
    const suffix = String(Date.now())
    // Unique test suffix.

    // 1. 创始人在生产模式下被播种出来：管理员身份必须来自库内 role，而不是任何旁路。
    const founderLogin = await request('POST', '/api/admin/auth/login', { username: founderName, password: founderPassword })
    // 创始人后台登录响应。
    const founderToken = founderLogin.payload.data.token
    assert(founderToken, 'seeded founder could not log in')
    const founder = founderLogin.payload.data.userInfo
    // 创始人资料。
    assert(founder.role === 'founder', 'seeded account must have role=founder, got ' + founder.role)
    assert(founder.isFounder === true, 'seeded founder must be flagged isFounder')
    assert(founder.isAdmin === true, 'founder must count as admin')
    assert(founder.canManageAdmins === true, 'founder must be able to manage admins')

    // 生产模式 + 未配 SMTP：注册链路的验证码发不出去，接口必须 500 而不是静默放行。
    await request('POST', '/api/auth/email-code', { email: 'smoke_nobody_' + suffix + '@example.com' }, null, [500])

    // 2. 创始人建两个账号：一个普通用户，一个带 developer 初始角色。
    const member = await createAccount(founderToken, 'smoke_member_' + suffix, `smoke_member_${suffix}@example.com`)
    assert(member.profile.role === 'user', 'backend-created account must default to role=user, got ' + member.profile.role)
    const dev = await createAccount(founderToken, 'smoke_dev_' + suffix, `smoke_dev_${suffix}@example.com`, 'developer')
    assert(dev.profile.role === 'developer', 'backend-created developer account must keep role=developer, got ' + dev.profile.role)
    await request('POST', '/api/admin/auth/login', { username: member.profile.username, password: '123456' }, null, [403])
    const developerAdminLogin = await request('POST', '/api/admin/auth/login', { username: dev.profile.username, password: '123456' })
    // 开发者后台登录响应。
    assert(developerAdminLogin.payload.data.userInfo.role === 'developer', 'developer must keep developer role in admin portal')
    const developerToken = developerAdminLogin.payload.data.token
    // 开发者后台会话令牌。
    await request('GET', '/api/admin/auth/profile', null, developerToken)
    await request('GET', '/api/admin/users', null, developerToken, [403])
    const initialGuide = await request('GET', '/api/admin/developer-guide', null, developerToken)
    // 开发者只读获取到的初始指南。
    assert(initialGuide.payload.data.content.includes('# ToolZen 插件开发指南'), 'developer guide seed content is missing')
    assert(initialGuide.payload.data.canEdit === false, 'developer must not receive guide edit capability')
    await request('PUT', '/api/admin/developer-guide', { content: '# developer overwrite' }, developerToken, [403])

    const code = 'smoke_role_' + suffix
    // 第三方角色测试插件编码。
    const officialCode = 'smoke_official_role_' + suffix
    // 官方上传权限测试插件编码。

    // 3. role=user 打不开开发者接口。
    await request('GET', '/api/dev/plugins', null, member.token, [403])
    await request('POST', '/api/dev/plugins', buildDraft(code), member.token, [403])
    await request('POST', '/api/dev/plugins/' + code + '/submit', null, member.token, [403])
    // 4. role=user 打不开后台接口。
    await request('GET', '/api/admin/users', null, member.token, [403])
    await request('PUT', `/api/admin/users/${dev.id}/role`, { role: 'admin' }, member.token, [403])

    // 5. 创始人可以进后台，且列表带出 role 字段。
    const listed = await request('GET', '/api/admin/users', null, founderToken)
    assert(listed.payload.data.length === 3, 'founder user list should contain all three accounts')
    assert(listed.payload.data.every((item) => typeof item.role === 'string'), 'admin user list must expose role')
    assert(listed.payload.data.every((item) => item.password === undefined), 'admin user list must not leak password hashes')

    // 6. 入参校验：不能改自己、角色必须合法、用户必须存在。
    await request('PUT', `/api/admin/users/${founder.id}/role`, { role: 'user' }, founderToken, [400])
    await request('PUT', `/api/admin/users/${dev.id}/role`, { role: 'superuser' }, founderToken, [400])
    await request('PUT', '/api/admin/users/9999/role', { role: 'developer' }, founderToken, [404])

    // 7. 授予 developer 后即可创建草稿与送审，但仍不能发布。
    await request('PUT', `/api/admin/users/${member.id}/role`, { role: 'developer' }, founderToken)
    const memberDeveloperLogin = await request('POST', '/api/admin/auth/login', { username: member.profile.username, password: '123456' })
    // 普通用户升级为开发者后的后台登录响应。
    assert(memberDeveloperLogin.payload.data.userInfo.role === 'developer', 'promoted developer could not enter admin portal')
    await request('POST', '/api/dev/plugins', buildDraft(code), member.token)
    await request('POST', '/api/dev/plugins/' + code + '/submit', null, member.token)
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, member.token, [403])
    await request('POST', '/api/dev/plugins/' + code + '/reject', { reason: 'no' }, member.token, [403])
    await request('POST', '/api/dev/plugins/' + officialCode + '/package', {
      officialUpload: true,
      files: buildPackageFiles(officialCode)
    }, member.token, [403])
    // 下架与运营属性也是管理员动作：作者能改自己的插件，但改不到它在商店里的位置。
    await request('POST', '/api/dev/plugins/' + code + '/unpublish', { reason: 'no' }, member.token, [403])
    await request('PUT', '/api/dev/plugins/' + code + '/curation', { featured: true }, member.token, [403])

    // 8. 角色要能扛过一次写库往返（role 必须在 upsert 的列清单与 update 清单里）。
    const relogin = await request('POST', '/api/auth/login', { username: member.profile.username, password: '123456' })
    assert(relogin.payload.data.userInfo.role === 'developer', 'role did not survive a write/read round trip — check the users upsert column list')

    const officialPublished = await request('POST', '/api/dev/plugins/' + officialCode + '/package', {
      officialUpload: true,
      files: buildPackageFiles(officialCode)
    }, founderToken)
    // 创始人直接发布的官方远程插件。
    assert(officialPublished.payload.data.status === 'published', 'founder official upload was not published')
    assert(officialPublished.payload.data.official === true, 'founder official upload lost official flag')
    assert(officialPublished.payload.data.authorUserId === 0, 'founder official upload must be platform-owned')

    // 9. 提到 admin 后默认继承完整运营权限，但权限分配始终由创始人独占。
    const promoted = await request('PUT', `/api/admin/users/${member.id}/role`, { role: 'admin' }, founderToken)
    // 新管理员资料。
    assert(promoted.payload.data.adminPermissions.includes('users.view'), 'new admin did not inherit default user permission')
    assert(promoted.payload.data.adminPermissions.includes('plugins.publish'), 'new admin did not inherit default plugin permission')
    assert(promoted.payload.data.adminPermissions.includes('developer-guide.manage'), 'new admin did not inherit guide management permission')
    assert(!promoted.payload.data.adminPermissions.includes('permissions.manage'), 'ordinary admin must not receive permission management')
    await request('GET', '/api/admin/permissions', null, member.token, [403])

    const guideContent = `# 角色冒烟指南\n\n版本：${suffix}`
    // 管理员本次发布的 Markdown 内容。
    const publishedGuide = await request('PUT', '/api/admin/developer-guide', { content: guideContent }, member.token)
    assert(publishedGuide.payload.data.content === guideContent, 'admin guide update did not persist content')
    assert(publishedGuide.payload.data.canEdit === true, 'admin guide response must expose edit capability')
    assert(publishedGuide.payload.data.updatedBy === member.profile.username, 'guide updater username is incorrect')
    const developerGuide = await request('GET', '/api/admin/developer-guide', null, developerToken)
    // 管理员发布后开发者读取到的指南。
    assert(developerGuide.payload.data.content === guideContent, 'developer did not receive the latest published guide')
    assert(developerGuide.payload.data.canEdit === false, 'developer gained guide edit capability after admin publish')

    const permissionConfig = await request('GET', '/api/admin/permissions', null, founderToken)
    // 创始人读取到的权限配置。
    const memberPermissionState = permissionConfig.payload.data.administrators.find((item) => item.id === member.id)
    // 当前管理员的授权摘要。
    assert(memberPermissionState?.usesDefault === true, 'new admin should inherit default permissions')

    const restricted = await request(
      'PUT',
      `/api/admin/users/${member.id}/permissions`,
      { permissions: ['dashboard.view', 'logs.clear'] },
      founderToken
    )
    // 收窄后的管理员授权摘要。
    assert(restricted.payload.data.permissions.includes('logs.view'), 'logs.clear dependency did not add logs.view')
    assert(restricted.payload.data.usesDefault === false, 'custom permission state was not persisted')
    await request('GET', '/api/admin/dashboard', null, member.token)
    await request('GET', '/api/admin/logs', null, member.token)
    await request('GET', '/api/admin/users', null, member.token, [403])
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, member.token, [403])
    await request('GET', '/api/admin/system', null, member.token, [403])

    const restrictedRelogin = await request('POST', '/api/auth/login', { username: member.profile.username, password: '123456' })
    // 重新登录后的权限资料，用于验证数据库往返。
    assert(restrictedRelogin.payload.data.userInfo.adminPermissions.includes('dashboard.view'), 'custom permissions did not survive relogin')
    assert(!restrictedRelogin.payload.data.userInfo.adminPermissions.includes('users.view'), 'revoked permission reappeared after relogin')

    const restoredPermissions = await request(
      'PUT',
      `/api/admin/users/${member.id}/permissions`,
      { permissions: null },
      founderToken
    )
    // 恢复默认后的管理员授权摘要。
    assert(restoredPermissions.payload.data.usesDefault === true, 'default permission inheritance was not restored')

    // 默认权限恢复后，库内 admin 角色足以发布与进入原有后台模块。
    await request('GET', '/api/admin/users', null, member.token)
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, member.token)
    const catalog = await request('GET', '/api/store/plugins', null)
    assert(catalog.payload.data.some((item) => item.code === code), 'published plugin missing from catalog')

    // 9.05 管理员授予不出新人：普通管理员不能自己拉一个同级出来，「创始人唯一且最高」必须成立。
    await request('PUT', `/api/admin/users/${dev.id}/role`, { role: 'admin' }, member.token, [403])
    // 回收同理，否则管理员之间可以互相踢，一样绕开了创始人。
    await request('PUT', `/api/admin/users/${member.id}/role`, { role: 'user' }, member.token, [400])
    // 创始人的角色谁都动不了，包括管理员。
    await request('PUT', `/api/admin/users/${founder.id}/role`, { role: 'user' }, member.token, [403])

    // 10. 运营属性：分类走白名单；平台推荐必须同时满足已发布与官方标记。
    await request('PUT', '/api/dev/plugins/' + code + '/curation', { category: '不存在的分类' }, founderToken, [400])
    await request('PUT', '/api/dev/plugins/' + code + '/curation', {
      featured: true,
      official: false
    }, founderToken, [400])
    const curated = await request('PUT', '/api/dev/plugins/' + code + '/curation', {
      category: '效率办公',
      featured: true,
      official: true
    }, founderToken)
    assert(curated.payload.data.featured === true, '运营接口没有写入平台推荐')
    assert(curated.payload.data.official === true, '平台推荐插件没有保留官方标记')
    assert(curated.payload.data.category === '效率办公', '运营接口没有写入分类')

    // 平台推荐要能扛过一次写库往返，并排在默认推荐目录首位。
    const curatedCatalog = await request('GET', '/api/store/plugins', null)
    const curatedItem = curatedCatalog.payload.data.find((item) => item.code === code)
    // 商店目录里的那一条。
    assert(curatedItem?.featured === true, '平台推荐没有落库 — 检查 store_plugins 的 upsert 列清单')
    assert(curatedCatalog.payload.data[0]?.code === code, '平台推荐插件没有排在推荐目录首位')

    // 11. 下架：插件从公开目录消失，但记录还在，作者那边回到 draft 可以改版重投。
    const unpublished = await request('POST', '/api/dev/plugins/' + code + '/unpublish', { reason: '违规' }, founderToken)
    assert(unpublished.payload.data.status === 'draft', '下架后状态应回到 draft')
    assert(!unpublished.payload.data.publishedVersion, '下架后仍留着 publishedVersion')
    assert(unpublished.payload.data.featured === false, '下架后仍保留平台推荐标记')
    const afterUnpublish = await request('GET', '/api/store/plugins', null)
    assert(!afterUnpublish.payload.data.some((item) => item.code === code), '下架后插件仍在商店目录里')

    // 重新发布能回来：下架不是删除。
    await request('POST', '/api/dev/plugins/' + code + '/publish', null, founderToken)
    const republished = await request('GET', '/api/store/plugins', null)
    assert(republished.payload.data.some((item) => item.code === code), '重新发布后插件没有回到商店目录')
    assert(republished.payload.data.find((item) => item.code === code)?.featured === false, '重新发布后不应自动恢复平台推荐')

    // 12. 备份的权限是两档的：普通管理员能建能删，但下载要 canManageAdmins（只有创始人）。
    //     整库副本里带着全部用户的密码哈希与库内配好的 SMTP 口令，
    //     这是「能管用户」与「能把账号库整个拷走」的分界。
    const memberView = await request('GET', '/api/admin/system/backups', null, member.token)
    assert(memberView.payload.data.canDownload === false, '普通管理员不该被标记为可下载备份')
    const founderView = await request('GET', '/api/admin/system/backups', null, founderToken)
    assert(founderView.payload.data.canDownload === true, '创始人应当可以下载备份')

    const madeByMember = await request('POST', '/api/admin/system/backups', null, member.token)
    const backupName = madeByMember.payload.data.created.name
    // 普通管理员建出来的备份文件名。
    await request('GET', `/api/admin/system/backups/${backupName}/download`, null, member.token, [403])
    await request('DELETE', `/api/admin/system/backups/${backupName}`, null, member.token)

    // 13. 降回 user 后闸门立刻重新关上。
    await request('PUT', `/api/admin/users/${member.id}/role`, { role: 'user' }, founderToken)
    await request('GET', '/api/admin/auth/profile', null, member.token, [403])
    await request('POST', '/api/admin/auth/login', { username: member.profile.username, password: '123456' }, null, [403])
    await request('GET', '/api/admin/users', null, member.token, [403])
    await request('GET', '/api/admin/system/backups', null, member.token, [403])
    await request('GET', '/api/dev/plugins', null, member.token, [403])
    await request('POST', '/api/dev/plugins', buildDraft(code + '_again'), member.token, [403])

    // 14. 后台建号与改资料同样受管理员闸门保护。
    await request('POST', '/api/admin/users', { username: 'smoke_evil_' + suffix, password: '123456' }, member.token, [403])
    await request('PUT', `/api/admin/users/${founder.id}`, { nickname: 'hijacked' }, member.token, [403])

    // 15. 后台建号：不需要邮箱验证码（邮箱未必在管理员手里），建完能直接登录。
    const createdName = 'smoke_created_' + suffix
    // 后台新建的账号名。
    const created = await request('POST', '/api/admin/users', {
      username: createdName,
      password: 'init123456',
      nickname: '后台建号',
      email: `smoke_created_${suffix}@example.com`,
      role: 'developer'
    }, founderToken)
    assert(created.payload.data.role === 'developer', '建号未按请求写入角色，实际为 ' + created.payload.data.role)
    assert(created.payload.data.password === undefined, '建号响应泄漏了密码哈希')
    const createdId = created.payload.data.id
    // 新账号 ID。
    const createdLogin = await request('POST', '/api/auth/login', { username: createdName, password: 'init123456' })
    assert(createdLogin.payload.data.userInfo.id === createdId, '后台建的号无法用初始密码登录')

    // 16. 建号接口不能造出管理员：否则它就成了绕过「创始人独占授予权」的后门。
    await request('POST', '/api/admin/users', { username: createdName + '_a', password: '123456', role: 'admin' }, founderToken, [400])
    await request('POST', '/api/admin/users', { username: createdName + '_f', password: '123456', role: 'founder' }, founderToken, [400])

    // 17. 建号入参校验与查重，口径与注册接口一致。
    await request('POST', '/api/admin/users', { username: createdName, password: '123456' }, founderToken, [409])
    await request('POST', '/api/admin/users', { username: createdName + '_b', password: '123', role: 'user' }, founderToken, [400])
    await request('POST', '/api/admin/users', { username: createdName + '_c', password: '123456', email: 'not-an-email' }, founderToken, [400])
    await request('POST', '/api/admin/users', { username: createdName + '_d', password: '123456', email: `smoke_created_${suffix}@example.com` }, founderToken, [409])

    // 18. 改资料：只动传入的字段，未传的保持原值。
    const renamed = await request('PUT', '/api/admin/users/' + createdId, { nickname: '改过的昵称' }, founderToken)
    assert(renamed.payload.data.nickname === '改过的昵称', '昵称未被改写')
    assert(renamed.payload.data.email === `smoke_created_${suffix}@example.com`, '未传的邮箱字段被清掉了')
    assert(renamed.payload.data.role === 'developer', '改资料不应动到角色')

    // 19. 邮箱可清空，但不能与他人重复。
    await request('PUT', '/api/admin/users/' + createdId, { email: `smoke_member_${suffix}@example.com` }, founderToken, [409])
    const cleared = await request('PUT', '/api/admin/users/' + createdId, { email: '' }, founderToken)
    assert(cleared.payload.data.email === null, '邮箱未被清空')

    // 20. 重置密码后旧密码立即失效。
    await request('PUT', '/api/admin/users/' + createdId, { password: 'reset123456' }, founderToken)
    await request('POST', '/api/auth/login', { username: createdName, password: 'init123456' }, null, [401])
    await request('POST', '/api/auth/login', { username: createdName, password: 'reset123456' })

    // 21. 改资料的边界：空请求、非法长度、不存在的用户。
    await request('PUT', '/api/admin/users/' + createdId, {}, founderToken, [400])
    await request('PUT', '/api/admin/users/' + createdId, { nickname: '' }, founderToken, [400])
    await request('PUT', '/api/admin/users/' + createdId, { password: '123' }, founderToken, [400])
    await request('PUT', '/api/admin/users/9999', { nickname: 'x' }, founderToken, [404])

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
