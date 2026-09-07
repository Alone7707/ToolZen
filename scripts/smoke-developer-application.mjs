import { spawn, spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 dotenv（pnpm workspace 不会提升到仓库根）。
const dotenv = require('dotenv')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

/**
 * 插件开发者申请冒烟：提交 → 审核 → 角色提升的整条链路。
 *
 * 覆盖的关键约定：
 * - 申请内容与联系方式的服务端校验（前端提示只是同一口径的复述，不能当保障）；
 * - 待审期间不可重复提交，被驳回后可以再提交；
 * - 通过后申请人自动变成 developer，并因此获得后台入口；
 * - admin / founder 通过申请时保持原角色，不被降级成 developer。
 */

const smokeSqliteFile = join(process.cwd(), 'data', 'toolzen-developer-application-smoke.db')
// SQLite 冒烟库文件，与真实库及其他冒烟库都隔离。
const smokeDataDir = join(process.cwd(), 'data', 'smoke-developer-application')
// 冒烟专用数据目录。
const founderName = 'smoke_da_founder'
// 播种出来的创始人用户名。
const founderPassword = 'founder123456'
// 创始人密码写死：生产模式下留空会随机生成、只打一次日志，冒烟就登不进去了。

let port = Number(process.env.SMOKE_DEVELOPER_APPLICATION_PORT || 3941)
// 冒烟服务端口（Windows 上 WinNAT 会保留成片端口，运行时自动改选可用的）。
let baseUrl = 'http://127.0.0.1:' + port
// 冒烟服务基址。
const timeoutMs = 30000
// 服务启动超时。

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
      if (candidate !== preferred) console.log(`端口 ${preferred} 不可绑定，改用 ${candidate}`)
      return
    }
  }
  throw new Error(`${preferred} 起连续 200 个端口都不可用`)
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function request(method, path, body, token, expectedStatuses = [200]) {
  const headers = { 'Content-Type': 'application/json' }
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(baseUrl + path, { method, headers, body: body == null ? undefined : JSON.stringify(body) })
  // HTTP 响应。
  const text = await response.text()
  // 响应正文。
  const payload = text ? JSON.parse(text) : null
  // 解析后的响应。
  assert(
    expectedStatuses.includes(response.status),
    method + ' ' + path + ' expected ' + expectedStatuses.join('/') + ' but got ' + response.status + ': ' + text
  )
  return { status: response.status, payload }
}

async function waitForServer() {
  const startedAt = Date.now()
  // 等待起点。
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(baseUrl + '/api/health/db')
      // 健康检查响应。
      if (response.ok) return
    } catch {
      await delay(500)
    }
  }
  throw new Error('server did not become ready')
}

/** 用创始人权限建号并登录，返回 { token, profile, id }。 */
async function createAccount(founderToken, username, email, role = 'user') {
  const created = await request(
    'POST',
    '/api/admin/users',
    { username, password: '123456', nickname: username, email, role },
    founderToken
  )
  // 后台建号响应。
  const login = await request('POST', '/api/auth/login', { username, password: '123456' })
  // 登录响应。
  const token = login.payload.data.token
  // 客户端令牌。
  assert(token, username + ' login did not return token')
  return { token, profile: login.payload.data.userInfo, id: created.payload.data.id }
}

/** 合法的申请正文，长度稳过服务端的最短限制。 */
const validPlan = '打算做一个批量重命名插件，支持正则替换与序号编号，解决整理下载目录时手动改名的问题。'

async function run() {
  await selectPort(port)
  for (const suffix of ['', '-wal', '-shm']) rmSync(smokeSqliteFile + suffix, { force: true })
  rmSync(smokeDataDir, { recursive: true, force: true })

  const child = spawn(process.execPath, [join('server', 'dist', 'main.js')], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      DB_CONNECT_RETRIES: '3',
      JWT_SECRET: 'smoke_secret',
      DB_SQLITE_FILE: smokeSqliteFile,
      DATA_DIR: smokeDataDir,
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_USERNAME: '',
      SMTP_PASSWORD: '',
      SMTP_FROM: '',
      SMTP_SECURE: '',
      NODE_ENV: 'production',
      ADMIN_SEED_ENABLED: 'true',
      ADMIN_USERNAME: founderName,
      ADMIN_PASSWORD: founderPassword,
      ADMIN_EMAIL: 'smoke_da_founder@example.com',
      API_RATE_LIMIT_MAX: '5000',
      AUTH_RATE_LIMIT_MAX: '500',
      // 关掉后台登录的滑块验证码：这组用例探的是开发者申请审核，不该被三步验证流程挡住。
      // 验证码自己的回归在 pnpm smoke:login-captcha。
      LOGIN_CAPTCHA_ENABLED: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 冒烟服务子进程。

  child.stdout.on('data', (chunk) => process.stdout.write('[server] ' + chunk.toString()))
  child.stderr.on('data', (chunk) => process.stderr.write('[server] ' + chunk.toString()))

  try {
    await waitForServer()
    const suffix = String(Date.now())
    // 本次运行的唯一后缀。

    const founderLogin = await request('POST', '/api/admin/auth/login', { username: founderName, password: founderPassword })
    // 创始人后台登录响应。
    const founderToken = founderLogin.payload.data.token
    assert(founderToken, 'seeded founder could not log in')
    assert(
      founderLogin.payload.data.userInfo.adminPermissions.includes('developer-applications.review'),
      'founder must hold the new developer-applications.review permission'
    )

    const applicant = await createAccount(founderToken, 'smoke_da_user_' + suffix, `smoke_da_user_${suffix}@example.com`)
    assert(applicant.profile.role === 'user', 'applicant must start as a plain user')

    // 1. 未登录不能读写申请。
    await request('GET', '/api/user/developer-application', null, null, [401])
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'qq', contact: '12345' }, null, [401])

    // 令牌无效时的 401 文案必须是中文：桌面端会把它直接摆给用户看，
    // 一句 'Unauthorized' 既不说明发生了什么，也不告诉人该做什么。
    const rejectedToken = await request('GET', '/api/user/developer-application', null, 'not-a-real-token', [401])
    // 无效令牌的响应。
    assert(
      /未登录|过期/.test(String(rejectedToken.payload.message || '')),
      '401 文案必须是可读中文，实际是：' + rejectedToken.payload.message
    )
    // 密码错误同样是 401，但它要如实报自己的原因，不能被说成登录过期。
    const badLogin = await request('POST', '/api/auth/login', { username: founderName, password: 'wrong-password' }, null, [401])
    // 密码错误的响应。
    assert(
      String(badLogin.payload.message || '').includes('用户名或密码'),
      '登录失败要报自己的原因，实际是：' + badLogin.payload.message
    )

    // 2. 从未申请过时返回空状态，而不是 404。
    const initial = await request('GET', '/api/user/developer-application', null, applicant.token)
    assert(initial.payload.data.application === null, 'a fresh account must have no application')
    assert(initial.payload.data.isDeveloper === false, 'a fresh account must not be a developer')
    assert(initial.payload.data.role === 'user', 'role must come back with the application state')

    // 3. 内容校验：说明太短、联系方式类型非法、各类联系方式的格式。
    await request('POST', '/api/user/developer-application', { plan: '想做插件', contactType: 'qq', contact: '123456' }, applicant.token, [400])
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'email', contact: 'a@b.c' }, applicant.token, [400])
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'qq', contact: '007' }, applicant.token, [400])
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'phone', contact: '12345678901' }, applicant.token, [400])
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'wechat', contact: '1abc' }, applicant.token, [400])
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'qq', contact: '' }, applicant.token, [400])

    // 4. 正常提交。
    const submitted = await request(
      'POST',
      '/api/user/developer-application',
      { plan: validPlan, contactType: 'qq', contact: '123456789' },
      applicant.token
    )
    // 提交响应。
    const applicationId = submitted.payload.data.application.id
    assert(applicationId > 0, 'submitted application must have an id')
    assert(submitted.payload.data.application.status === 'pending', 'a new application must be pending')

    // 5. 待审期间不能再交一条：审核队列里同一个人排两条没有意义。
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'qq', contact: '123456789' }, applicant.token, [409])

    // 6. 申请人自己看不到后台列表。
    await request('GET', '/api/admin/developer-applications', null, applicant.token, [403])

    // 7. 后台能看到这一条，且带上申请人资料与计数。
    const pendingList = await request('GET', '/api/admin/developer-applications?status=pending', null, founderToken)
    // 待审列表。
    const pendingItem = pendingList.payload.data.items.find((item) => item.id === applicationId)
    assert(pendingItem, 'submitted application must show up in the pending list')
    assert(pendingItem.username === applicant.profile.username, 'list item must carry the applicant username')
    assert(pendingItem.contact === '123456789', 'list item must carry the contact')
    assert(pendingItem.attempts === 1, 'first submission must count as attempt 1')
    assert(pendingList.payload.data.counts.pending >= 1, 'pending count must reflect the queue')
    assert(pendingList.payload.data.canReview === true, 'founder must be allowed to review')

    // 8. 审核参数校验：结论非法、驳回不带理由、申请不存在。
    await request('POST', `/api/admin/developer-applications/${applicationId}/review`, { decision: 'maybe' }, founderToken, [400])
    await request('POST', `/api/admin/developer-applications/${applicationId}/review`, { decision: 'rejected', note: '  ' }, founderToken, [400])
    await request('POST', '/api/admin/developer-applications/999999/review', { decision: 'approved' }, founderToken, [404])

    // 9. 驳回后申请人能看到理由，且角色不变。
    const rejected = await request(
      'POST',
      `/api/admin/developer-applications/${applicationId}/review`,
      { decision: 'rejected', note: '插件说明过于笼统，请补充具体功能' },
      founderToken
    )
    // 驳回响应。
    assert(rejected.payload.data.promoted === false, 'rejecting must not promote anyone')
    const afterReject = await request('GET', '/api/user/developer-application', null, applicant.token)
    // 驳回后的申请状态。
    assert(afterReject.payload.data.application.status === 'rejected', 'applicant must see the rejected status')
    assert(afterReject.payload.data.application.reviewNote.includes('过于笼统'), 'applicant must see the rejection reason')
    assert(afterReject.payload.data.role === 'user', 'a rejected applicant stays a plain user')

    // 10. 同一条申请不能被处理两次。
    await request('POST', `/api/admin/developer-applications/${applicationId}/review`, { decision: 'approved' }, founderToken, [409])

    // 11. 被驳回后可以重新申请。
    const resubmitted = await request(
      'POST',
      '/api/user/developer-application',
      { plan: validPlan + ' 补充：支持撤销上一次批量重命名。', contactType: 'wechat', contact: 'smoke_dev_wx' },
      applicant.token
    )
    // 重新提交的申请。
    const secondId = resubmitted.payload.data.application.id
    assert(secondId !== applicationId, 'resubmission must create a new record, not overwrite the old one')

    const secondList = await request('GET', '/api/admin/developer-applications?status=pending', null, founderToken)
    // 重新提交后的待审列表。
    const secondItem = secondList.payload.data.items.find((item) => item.id === secondId)
    assert(secondItem.attempts === 2, 'second submission must be reported as attempt 2')

    // 12. 通过后申请人自动成为插件开发者。
    const approved = await request(
      'POST',
      `/api/admin/developer-applications/${secondId}/review`,
      { decision: 'approved', note: '' },
      founderToken
    )
    // 通过响应。
    assert(approved.payload.data.promoted === true, 'approving a plain user must promote them')

    const afterApprove = await request('GET', '/api/user/developer-application', null, applicant.token)
    // 通过后的申请状态。
    assert(afterApprove.payload.data.role === 'developer', 'approved applicant must become a developer')
    assert(afterApprove.payload.data.isDeveloper === true, 'approved applicant must be flagged as developer')

    // 13. 成为开发者后就能进后台，且不必再申请。
    const developerPortal = await request('POST', '/api/admin/auth/login', { username: applicant.profile.username, password: '123456' })
    // 开发者后台登录响应。
    assert(developerPortal.payload.data.userInfo.role === 'developer', 'developer must reach the admin portal')
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'qq', contact: '123456789' }, applicant.token, [409])

    // 14. 管理员申请通过时保持管理员角色：developer 是它的子集，改过去等于静默降权。
    const adminUser = await createAccount(founderToken, 'smoke_da_admin_' + suffix, `smoke_da_admin_${suffix}@example.com`)
    await request('PUT', `/api/admin/users/${adminUser.id}/role`, { role: 'admin' }, founderToken)
    const adminLogin = await request('POST', '/api/auth/login', { username: adminUser.profile.username, password: '123456' })
    // 提权后重新登录拿到的令牌。
    const adminToken = adminLogin.payload.data.token
    // 管理员已具备开发者权限，提交接口应当直接拒绝。
    await request('POST', '/api/user/developer-application', { plan: validPlan, contactType: 'qq', contact: '123456789' }, adminToken, [409])

    // 15. 只有查看权限的管理员看得到列表但审不了。
    const viewerUser = await createAccount(founderToken, 'smoke_da_viewer_' + suffix, `smoke_da_viewer_${suffix}@example.com`)
    await request('PUT', `/api/admin/users/${viewerUser.id}/role`, { role: 'admin' }, founderToken)
    await request(
      'PUT',
      `/api/admin/users/${viewerUser.id}/permissions`,
      { permissions: ['dashboard.view', 'developer-applications.view'] },
      founderToken
    )
    const viewerLogin = await request('POST', '/api/auth/login', { username: viewerUser.profile.username, password: '123456' })
    // 受限管理员的令牌。
    const viewerToken = viewerLogin.payload.data.token
    const viewerList = await request('GET', '/api/admin/developer-applications', null, viewerToken)
    // 受限管理员看到的列表。
    assert(viewerList.payload.data.canReview === false, 'view-only admin must be told they cannot review')

    const thirdApplicant = await createAccount(founderToken, 'smoke_da_third_' + suffix, `smoke_da_third_${suffix}@example.com`)
    const thirdSubmitted = await request(
      'POST',
      '/api/user/developer-application',
      { plan: validPlan, contactType: 'phone', contact: '13800138000' },
      thirdApplicant.token
    )
    // 第三位申请人的申请。
    await request(
      'POST',
      `/api/admin/developer-applications/${thirdSubmitted.payload.data.application.id}/review`,
      { decision: 'approved' },
      viewerToken,
      [403]
    )

    console.log('smoke-developer-application: ok')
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
