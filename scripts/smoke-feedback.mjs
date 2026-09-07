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
 * 意见反馈冒烟：提交 → 官方回复 → 用户追问 → 收尾 → 删除的整条工单链路。
 *
 * 覆盖的关键约定：
 * - 全部用户端接口都要登录，401 文案得是能直接摆给用户看的中文；
 * - 别人的工单一律 404 而不是 403：403 等于承认这个 ID 存在，能被拿去枚举；
 * - 截图只收 http(s) 地址，data: 一律拒——客户端手里没有图床令牌，绕过代理上传就是绕过审计；
 * - 未读位的方向：自己提的对自己不算未读，官方回复才置用户未读，读一次就清掉；
 * - 已解决 / 已关闭的工单不接受追问（桌面端同样藏掉输入框，两边是同一口径）；
 * - 邮件发不出去不能连带把回复本身弄失败：回复早已落库，邮件只是顺带提醒；
 * - 只有查看权限的管理员看得到列表，但回复、改状态、删除全部 403；
 * - 24 小时提交条数上限真的拦得住。
 */

const smokeSqliteFile = join(process.cwd(), 'data', 'toolzen-feedback-smoke.db')
// SQLite 冒烟库文件，与真实库及其他冒烟库都隔离。
const smokeDataDir = join(process.cwd(), 'data', 'smoke-feedback')
// 冒烟专用数据目录。
const founderName = 'smoke_fb_founder'
// 播种出来的创始人用户名。
const founderPassword = 'founder123456'
// 创始人密码写死：生产模式下留空会随机生成、只打一次日志，冒烟就登不进去了。
const maxDailySubmissions = 5
// 与服务端 MAX_DAILY_SUBMISSIONS 同一口径，超出这个数应当被 429 拦下。

let port = Number(process.env.SMOKE_FEEDBACK_PORT || 3947)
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

/** 一份长度稳过服务端下限的合法反馈。 */
function validFeedback(overrides = {}) {
  return {
    type: 'bug',
    title: '搜索框粘贴长文本后窗口高度不回落',
    content: '在搜索框里粘贴一段两千字左右的文本，窗口会被撑高，清空输入之后高度没有回落，只能重启客户端恢复。',
    attachments: [],
    appVersion: '1.4.2',
    platform: 'win32',
    arch: 'x64',
    ...overrides
  }
}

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
      ADMIN_EMAIL: 'smoke_fb_founder@example.com',
      API_RATE_LIMIT_MAX: '5000',
      AUTH_RATE_LIMIT_MAX: '500',
      // 关掉后台登录的滑块验证码：这组用例探的是反馈流转，不该被三步验证流程挡住。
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
    for (const permission of ['feedback.view', 'feedback.reply', 'feedback.delete']) {
      assert(
        founderLogin.payload.data.userInfo.adminPermissions.includes(permission),
        `founder must hold ${permission}`
      )
    }

    const reporter = await createAccount(founderToken, 'smoke_fb_user_' + suffix, `smoke_fb_user_${suffix}@example.com`)
    const stranger = await createAccount(founderToken, 'smoke_fb_other_' + suffix, `smoke_fb_other_${suffix}@example.com`)

    // 1. 未登录读写全都挡在门外。
    await request('GET', '/api/user/feedback', null, null, [401])
    await request('GET', '/api/user/feedback/unread', null, null, [401])
    await request('GET', '/api/user/feedback/1', null, null, [401])
    await request('POST', '/api/user/feedback', validFeedback(), null, [401])
    await request('POST', '/api/user/feedback/1/replies', { content: '在吗' }, null, [401])

    // 401 文案必须是中文：桌面端会把它原样摆给用户看，一句 Unauthorized 既不说明
    // 发生了什么，也不告诉人该做什么。
    const rejectedToken = await request('GET', '/api/user/feedback', null, 'not-a-real-token', [401])
    // 无效令牌的响应。
    assert(
      /未登录|过期/.test(String(rejectedToken.payload.message || '')),
      '401 文案必须是可读中文，实际是：' + rejectedToken.payload.message
    )

    // 2. 从未提交过时是空列表 + 0 未读，不是 404。
    const initialList = await request('GET', '/api/user/feedback', null, reporter.token)
    // 空列表响应。
    assert(Array.isArray(initialList.payload.data.items), 'list must always return an items array')
    assert(initialList.payload.data.items.length === 0, 'a fresh account must have no feedback')
    assert(initialList.payload.data.unread === 0, 'a fresh account must have no unread feedback')

    // 3. ID 解析：非数字 / 0 / 负数是 400，格式对但不存在才是 404。
    await request('GET', '/api/user/feedback/abc', null, reporter.token, [400])
    await request('GET', '/api/user/feedback/0', null, reporter.token, [400])
    await request('GET', '/api/user/feedback/-1', null, reporter.token, [400])
    await request('GET', '/api/user/feedback/999999', null, reporter.token, [404])

    // 4. 内容校验：类型、标题、正文。
    await request('POST', '/api/user/feedback', validFeedback({ type: 'complaint' }), reporter.token, [400])
    await request('POST', '/api/user/feedback', validFeedback({ title: '卡' }), reporter.token, [400])
    await request('POST', '/api/user/feedback', validFeedback({ content: '卡了' }), reporter.token, [400])

    // 5. 截图只认 http(s)：data: 与本地路径都必须被拒。
    //
    // 这条不是格式洁癖。客户端手里没有图床令牌，截图只能走服务端代理上传，
    // 放开 data: 就等于允许把任意字节直接塞进工单，绕开代理那一层的体积与审计。
    await request('POST', '/api/user/feedback', validFeedback({ attachments: ['data:image/png;base64,iVBORw0KGgo='] }), reporter.token, [400])
    await request('POST', '/api/user/feedback', validFeedback({ attachments: ['C:/Users/me/shot.png'] }), reporter.token, [400])
    await request('POST', '/api/user/feedback', validFeedback({ attachments: ['javascript:alert(1)'] }), reporter.token, [400])
    await request(
      'POST',
      '/api/user/feedback',
      validFeedback({ attachments: ['https://img.example.com/1.png', 'https://img.example.com/2.png', 'https://img.example.com/3.png', 'https://img.example.com/4.png'] }),
      reporter.token,
      [400]
    )

    // 6. 正常提交：环境信息按客户端报的存下来，提交人对自己这条不算未读。
    const submitted = await request(
      'POST',
      '/api/user/feedback',
      validFeedback({ attachments: ['https://img.example.com/shot-1.png'] }),
      reporter.token,
      [201]
    )
    // 提交响应。
    const ticket = submitted.payload.data.item
    // 新建的工单。
    assert(ticket.id > 0, 'submitted feedback must have an id')
    assert(ticket.status === 'pending', 'a new feedback must be pending')
    assert(ticket.replyCount === 0, 'a new feedback has no replies yet')
    assert(ticket.userUnread === false, '自己提的工单对自己不该是未读')
    assert(ticket.adminUnread === true, '新工单必须对后台标未读，否则没人知道有新反馈')
    assert(ticket.attachments.length === 1, 'the http screenshot must survive normalization')
    assert(ticket.appVersion === '1.4.2' && ticket.platform === 'win32' && ticket.arch === 'x64', '环境信息必须原样存下来')
    assert(submitted.payload.data.unread === 0, '提交完自己的未读数仍是 0')

    // 7. 超长环境信息截断而不是报错：它是排查线索，不该因为格式把提交挡掉。
    const longEnv = await request(
      'POST',
      '/api/user/feedback',
      validFeedback({ title: '环境信息超长时应当截断', appVersion: 'v'.repeat(120), platform: 'p'.repeat(60), arch: 'a'.repeat(60) }),
      reporter.token,
      [201]
    )
    // 超长环境信息的提交响应。
    assert(longEnv.payload.data.item.appVersion.length === 50, 'appVersion must be clamped to 50 chars')
    assert(longEnv.payload.data.item.platform.length === 20, 'platform must be clamped to 20 chars')
    assert(longEnv.payload.data.item.arch.length === 20, 'arch must be clamped to 20 chars')

    // 7b. 老客户端仍会带 contactType / contact 上来。这两个字段已经下线（官方一律用账号邮箱
    //     联系），服务端必须静默忽略而不是报 400——一升级就把全部存量客户端的提交入口打死，
    //     换来的只是拒收一个本来就选填的字段。
    const legacy = await request(
      'POST',
      '/api/user/feedback',
      { ...validFeedback({ title: '老客户端带着联系方式提交' }), contactType: 'qq', contact: '123456789' },
      reporter.token,
      [201]
    )
    // 带着已下线字段的提交响应。
    assert(legacy.payload.data.item.contact === undefined, '响应里不该再出现 contact')
    assert(legacy.payload.data.item.contactType === undefined, '响应里不该再出现 contactType')

    // 8. 别人的工单一律 404：403 等于承认这个 ID 存在，能被拿去枚举。
    await request('GET', `/api/user/feedback/${ticket.id}`, null, stranger.token, [404])
    await request('POST', `/api/user/feedback/${ticket.id}/replies`, { content: '我也遇到了' }, stranger.token, [404])
    const strangerList = await request('GET', '/api/user/feedback', null, stranger.token)
    // 无关账号看到的列表。
    assert(strangerList.payload.data.items.length === 0, '列表必须按提交人隔离')

    // 9. 用户端也进不了后台接口。
    await request('GET', '/api/admin/feedback', null, reporter.token, [403])
    await request('POST', `/api/admin/feedback/${ticket.id}/replies`, { content: '我自己回自己' }, reporter.token, [403])
    await request('DELETE', `/api/admin/feedback/${ticket.id}`, null, reporter.token, [403])

    // 10. 后台列表能看到这一条，带提交人邮箱与分状态计数。
    const adminList = await request('GET', '/api/admin/feedback?status=pending', null, founderToken)
    // 后台待处理列表。
    const adminItem = adminList.payload.data.items.find((item) => item.id === ticket.id)
    assert(adminItem, '新提交的反馈必须出现在后台待处理列表里')
    assert(adminItem.username === reporter.profile.username, '列表项要带上提交人用户名')
    // 邮箱是唯一的站外联系通道，而且只能由服务端从 users 表联查——请求体里压根没有这一项。
    assert(adminItem.email === reporter.profile.email, '列表项要带上提交人邮箱')
    assert(adminItem.adminUnread === true, '没读过的工单在列表里应当是未读')
    assert(adminList.payload.data.counts.pending >= 2, '分状态计数要反映队列真实长度')
    assert(adminList.payload.data.canReply === true && adminList.payload.data.canDelete === true, 'founder 应当既能回复也能删除')

    // 只看未读的筛选要真的起作用。
    const unreadOnly = await request('GET', '/api/admin/feedback?unread=1', null, founderToken)
    // 只看未读的列表。
    assert(unreadOnly.payload.data.items.every((item) => item.adminUnread), 'unread=1 只应当返回未读工单')

    // 11. 后台读详情后清掉后台未读位。
    const adminDetail = await request('GET', `/api/admin/feedback/${ticket.id}`, null, founderToken)
    // 后台详情。
    assert(adminDetail.payload.data.item.adminUnread === false, '读过之后后台未读位要清掉')
    assert(adminDetail.payload.data.item.email === reporter.profile.email, '后台详情要带上提交人邮箱，回复通知靠它')

    // 12. 回复参数校验：空内容、非法状态。
    await request('POST', `/api/admin/feedback/${ticket.id}/replies`, { content: '   ' }, founderToken, [400])
    await request('POST', `/api/admin/feedback/${ticket.id}/replies`, { content: '收到', status: 'pending' }, founderToken, [400])
    await request('POST', '/api/admin/feedback/999999/replies', { content: '收到' }, founderToken, [404])

    // 13. 官方回复：置用户未读，状态落到已回复。
    //
    // SMTP 在冒烟里是空的，所以邮件必然发不出去——这里要的正是这个场景：
    // 回复本身必须照样成功落库，只在提示语里说明邮件没发出。
    const staffReply = await request(
      'POST',
      `/api/admin/feedback/${ticket.id}/replies`,
      { content: '已经复现了，下个版本会修。清空输入后窗口高度回落这块确实漏了。' },
      founderToken,
      [201]
    )
    // 官方回复响应。
    assert(staffReply.payload.data.item.status === 'replied', '回复后状态应当落到已回复')
    assert(staffReply.payload.data.item.userUnread === true, '官方回复必须把用户未读位点亮')
    assert(staffReply.payload.data.item.replyCount === 1, '回复条数要跟着涨')
    assert(
      staffReply.payload.data.item.replies.some((reply) => reply.isStaff),
      '官方那条回复必须带 isStaff，桌面端靠它决定气泡靠哪边'
    )
    assert(
      String(staffReply.payload.message || '').includes('邮件'),
      '邮件没发出要在提示里说清楚，实际是：' + staffReply.payload.message
    )

    // 14. 用户这边红点亮起来，读一次就清掉。
    const unreadAfterReply = await request('GET', '/api/user/feedback/unread', null, reporter.token)
    // 官方回复后的未读数。
    assert(unreadAfterReply.payload.data.unread === 1, '官方回复后用户应当有 1 条未读')

    const userDetail = await request('GET', `/api/user/feedback/${ticket.id}`, null, reporter.token)
    // 用户读到的详情。
    assert(userDetail.payload.data.item.userUnread === false, '读过之后回包里的未读位要是 false')
    assert(userDetail.payload.data.unread === 0, '读过之后未读总数要归零')
    assert(userDetail.payload.data.item.replies.length === 1, '用户要能看到官方那条回复')

    const unreadAfterRead = await request('GET', '/api/user/feedback/unread', null, reporter.token)
    // 再查一次未读数。
    assert(unreadAfterRead.payload.data.unread === 0, '未读位必须真的落库清掉，而不是只改回包')

    // 15. 用户追问：工单回到待处理，后台未读位重新点亮。
    await request('POST', `/api/user/feedback/${ticket.id}/replies`, { content: '' }, reporter.token, [400])
    const userReply = await request(
      'POST',
      `/api/user/feedback/${ticket.id}/replies`,
      { content: '补充一下：粘贴纯英文长文本也一样，和中文无关。', attachments: ['https://img.example.com/shot-2.png'] },
      reporter.token,
      [201]
    )
    // 追问响应。
    assert(userReply.payload.data.item.status === 'pending', '用户追问后工单要回到待处理')
    assert(userReply.payload.data.item.adminUnread === true, '用户追问必须把后台未读位点亮')
    assert(userReply.payload.data.item.replyCount === 2, '追问也算一条对话')
    assert(userReply.payload.data.unread === 0, '自己追问不该把自己标成未读')

    // 16. 只有查看权限的管理员：看得到，但回复 / 改状态 / 删除全部 403。
    const viewer = await createAccount(founderToken, 'smoke_fb_viewer_' + suffix, `smoke_fb_viewer_${suffix}@example.com`)
    await request('PUT', `/api/admin/users/${viewer.id}/role`, { role: 'admin' }, founderToken)
    await request('PUT', `/api/admin/users/${viewer.id}/permissions`, { permissions: ['dashboard.view', 'feedback.view'] }, founderToken)
    const viewerLogin = await request('POST', '/api/auth/login', { username: viewer.profile.username, password: '123456' })
    // 受限管理员重新登录拿到的令牌。
    const viewerToken = viewerLogin.payload.data.token
    const viewerList = await request('GET', '/api/admin/feedback', null, viewerToken)
    // 受限管理员看到的列表。
    assert(viewerList.payload.data.canReply === false, '只读管理员要被明确告知不能回复，否则前端会摆一个点了就 403 的按钮')
    assert(viewerList.payload.data.canDelete === false, '只读管理员要被明确告知不能删除')
    await request('POST', `/api/admin/feedback/${ticket.id}/replies`, { content: '越权回复' }, viewerToken, [403])
    await request('PUT', `/api/admin/feedback/${ticket.id}/status`, { status: 'closed' }, viewerToken, [403])
    await request('DELETE', `/api/admin/feedback/${ticket.id}`, null, viewerToken, [403])

    // 17. 后台直接改状态：不产生对话内容，同一状态改两次是 409。
    await request('PUT', `/api/admin/feedback/${ticket.id}/status`, { status: 'archived' }, founderToken, [400])
    const resolved = await request('PUT', `/api/admin/feedback/${ticket.id}/status`, { status: 'resolved' }, founderToken)
    // 标记已解决的响应。
    assert(resolved.payload.data.item.status === 'resolved', '状态要真的改过去')
    assert(resolved.payload.data.item.replyCount === 2, '改状态不该顺手多出一条对话')
    await request('PUT', `/api/admin/feedback/${ticket.id}/status`, { status: 'resolved' }, founderToken, [409])

    // 18. 已解决的工单不接受追问：桌面端同样藏掉输入框，两边是同一口径。
    await request('POST', `/api/user/feedback/${ticket.id}/replies`, { content: '还是有问题' }, reporter.token, [409])

    // 19. 24 小时提交上限。前面已成功提交 3 条，补到上限后第 N+1 条应当被 429 拦下。
    const filled = [ticket.id, longEnv.payload.data.item.id, legacy.payload.data.item.id]
    // 已经成功提交的工单 ID。
    while (filled.length < maxDailySubmissions) {
      const extra = await request(
        'POST',
        '/api/user/feedback',
        validFeedback({ type: 'suggestion', title: `凑满每日上限的第 ${filled.length + 1} 条` }),
        reporter.token,
        [201]
      )
      // 用于凑满上限的提交。
      filled.push(extra.payload.data.item.id)
    }
    const capped = await request('POST', '/api/user/feedback', validFeedback({ title: '第六条应当被拦下' }), reporter.token, [429])
    // 触顶的提交响应。
    assert(
      String(capped.payload.message || '').includes('追加'),
      '触顶时要告诉用户去已有反馈里补充，而不是只报一句超限：' + capped.payload.message
    )

    // 上限是按人算的，不能把别人也一起锁死。
    await request('POST', '/api/user/feedback', validFeedback({ title: '换个人提交不该受别人的上限影响' }), stranger.token, [201])

    // 20. 删除：连带对话一起消失，两边都读不到了。
    const doomed = filled[filled.length - 1]
    // 待删除的工单 ID。
    await request('DELETE', '/api/admin/feedback/999999', null, founderToken, [404])
    await request('DELETE', `/api/admin/feedback/${doomed}`, null, founderToken)
    await request('GET', `/api/admin/feedback/${doomed}`, null, founderToken, [404])
    await request('GET', `/api/user/feedback/${doomed}`, null, reporter.token, [404])
    const afterDelete = await request('GET', '/api/user/feedback', null, reporter.token)
    // 删除后用户看到的列表。
    assert(
      !afterDelete.payload.data.items.some((item) => item.id === doomed),
      '删掉的工单不该还留在用户列表里'
    )

    console.log('smoke-feedback: ok')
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
