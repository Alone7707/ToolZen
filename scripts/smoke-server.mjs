import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 dotenv（pnpm workspace 不会提升到仓库根）。
const dotenv = require('dotenv')
// 直连冒烟库用：造 500 条以上的历史日志只能走 SQL，用接口刷同样多的请求会先撞上限流。
const Sqlite = require('better-sqlite3')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

const smokeSqliteFile = join(process.cwd(), 'data', 'toolzen-smoke.db')
// SQLite 冒烟库文件，与真实库隔离。
const smokeDataDir = join(process.cwd(), 'data', 'smoke')
// 冒烟专用数据目录。只为把备份产物隔出去：备份写在 <DATA_DIR>/backups 下，
// 沿用默认的 data/ 会让冒烟的保留策略去删本机开发时留的备份。

let port = Number(process.env.SMOKE_PORT || 3911)
// Smoke server port（Windows 上 WinNAT 会保留成片端口，运行时自动改选可用的）。
let baseUrl = 'http://127.0.0.1:' + port
// Smoke server base URL.
const timeoutMs = 30000
// Server startup timeout.
const allowedOrigin = 'http://localhost:5173'
// 冒烟测试中配置的跨域白名单来源之一（多条来源里的第一条）。
const allowedOriginSecond = 'https://toolzen.top'
// 白名单里的第二条来源。**必须有第二条**：白名单是精确字符串比较，只配一条时
// 「解析逗号分隔列表」这段代码等于没验，线上就出过「白名单只写了 www、用户从裸域进来
// 所有接口全挂」的事故。这里刻意用「裸域 + 带 www」这组真实形状。
const allowedOriginSecondWww = 'https://www.toolzen.top'
// 白名单里的第三条来源，与上一条同域不同前缀，专门钉住「裸域与 www 是两条独立条目」。
const authRateLimitMax = 40
// 冒烟测试中认证接口的单 IP 配额：要高于主流程用掉的认证请求数，又低到能快速打满。
// 用户生命周期那一组会反复登录（停用前后、删除前后、恢复之后各一次），把用量推到 20 以上，
// 配额留在 20 会让那些用例自己撞上 429，断言看到的就不是它们要探的 401 了。
const rateLimitWindowMs = 600000
// 限流窗口拉长到 10 分钟：每次登录都要全量读库，探测本身耗时可观，
// 用默认的 60 秒窗口会在打满前先跨窗重置，计数清零，断言随机失败。
const smokeImageBedUrl = 'https://smoke-image-bed.invalid'
// 冒烟环境的图床地址。必须显式钉住：配置写入用例要断言「撤销覆盖后回落到环境变量的这个值」，
// 不钉的话本机 .env 里配了什么都会左右断言结果。
const smokeSmtpPassword = 'smoke-smtp-password-must-not-leak'
// 冒烟环境的 SMTP 口令，用于验证密钥类配置既不回给前端也不进审计流水。
const smokePackageCode = 'smoke_restore_fixture'
// 备份/还原用例放进去的插件包标识（目录名与包名都用它）。
const smokePackageBody = 'export default { name: "smoke restore fixture" }\n'
// 上面那个插件的包体内容。还原之后要比对它，确认搬回来的是同一份。'
// 用来探「密钥不出进程」的哨兵值。它会被写进配置，然后在返回体与操作日志里逐个字面量搜。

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

/** 丢弃冒烟库与冒烟数据目录，让服务端重新建表，等价于过去删除 JSON 数据文件。 */
async function resetSmokeDatabase() {
  // 直接删库文件（含 WAL / SHM 副本）。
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
  const controller = new AbortController()
  // Per-request timeout controller.
  const timer = setTimeout(() => controller.abort(), Number(process.env.SMOKE_REQUEST_TIMEOUT || 15000))
  // Per-request timeout handle.
  let response
  try {
    response = await fetch(baseUrl + path, { method, headers, body: body == null ? undefined : JSON.stringify(body), signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
  // HTTP response.
  const text = await response.text()
  // Response text.
  const payload = text ? JSON.parse(text) : null
  // Parsed response payload.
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

/** 基础安全响应头必须存在，且不暴露 Express 指纹。 */
async function verifySecurityHeaders() {
  const response = await fetch(baseUrl + '/api/health/db')
  // 健康检查响应。
  assert(response.headers.get('x-content-type-options') === 'nosniff', 'missing X-Content-Type-Options: nosniff')
  assert(response.headers.get('x-frame-options') === 'DENY', 'missing X-Frame-Options: DENY')
  assert(!response.headers.get('x-powered-by'), 'X-Powered-By must be disabled')
}

/**
 * 跨域白名单：白名单内来源放行，白名单外来源不回 Access-Control-Allow-Origin，
 * 无 Origin 的桌面客户端请求不受影响。
 *
 * 覆盖多条来源与预检两条线，是因为线上真出过事：白名单只写了 `https://www.toolzen.top`，
 * 用户从 `https://toolzen.top`（裸域）进来时浏览器发的 Origin 命不中，服务端一个 CORS 头
 * 都不回，页面上的接口全挂，而控制台只报「Access-Control-Allow-Origin 头缺失」——
 * 看起来像部署坏了，实际是配置漏写了一个域。所以这里逐条验：**列表里每一条**都要能过，
 * 且裸域与 www 必须被当成两条独立条目（只配其中一条时另一条必须被拒）。
 */
async function verifyCorsAllowlist() {
  // 白名单里的每一条都要放行：只验第一条的话，「解析逗号分隔列表」这段代码等于没验。
  for (const origin of [allowedOrigin, allowedOriginSecond, allowedOriginSecondWww]) {
    const response = await fetch(baseUrl + '/api/health/db', { headers: { Origin: origin } })
    // 该来源的响应。
    assert(
      response.headers.get('access-control-allow-origin') === origin,
      `allowlisted origin was not echoed back: ${origin} -> ${response.headers.get('access-control-allow-origin')}`
    )
  }

  const blocked = await fetch(baseUrl + '/api/health/db', { headers: { Origin: 'https://evil.example' } })
  // 白名单外来源的响应。
  assert(!blocked.headers.get('access-control-allow-origin'), 'unlisted origin must not receive CORS approval')

  // 同域不同前缀是两条独立条目：只配 www 时裸域必须被拒，反之亦然。
  // 这一条正是线上事故的形状——两个域名在前端代码里都被当成自家来源，
  // 少配一个不会有任何提示，只会在用户那边静默失效。
  const sibling = await fetch(baseUrl + '/api/health/db', { headers: { Origin: 'https://api.toolzen.top' } })
  // 未列入白名单的同域兄弟来源。
  assert(!sibling.headers.get('access-control-allow-origin'), 'a sibling subdomain must not inherit CORS approval from the allowlist')

  // 预检（OPTIONS）：后台登录接口那条路走的就是它，浏览器先发预检，预检不过连请求都不发。
  const preflight = await fetch(baseUrl + '/api/health/db', {
    method: 'OPTIONS',
    headers: { Origin: allowedOriginSecond, 'Access-Control-Request-Method': 'GET' }
  })
  // 白名单来源的预检响应。
  assert(
    preflight.headers.get('access-control-allow-origin') === allowedOriginSecond,
    'preflight from an allowlisted origin must be approved (the browser sends no real request otherwise)'
  )

  const native = await fetch(baseUrl + '/api/health/db')
  // 无 Origin（桌面客户端）请求的响应。
  assert(native.ok, 'requests without Origin (desktop client) must still be served')
}

let serverOutput = ''
// 服务端输出缓冲：未配置 SMTP 时，注册验证码只会打印在这里。

/**
 * 走完整注册流程：先要验证码，再带码注册。
 * 冒烟环境刻意不配 SMTP，服务端会把验证码打到控制台，从子进程输出里捞即可。
 */
async function registerWithEmailCode(payload) {
  const marker = payload.email + ' -> '
  // 服务端日志里验证码前缀。
  await request('POST', '/api/auth/email-code', { email: payload.email })
  const deadline = Date.now() + 5000
  // 等待日志落到管道里的截止时刻。
  while (Date.now() < deadline) {
    const index = serverOutput.lastIndexOf(marker)
    // 该邮箱最后一次发码的日志位置。
    const matched = index >= 0 ? serverOutput.slice(index + marker.length).match(/^\d{6}/) : null
    // 捞到的 6 位验证码。
    if (matched) return await request('POST', '/api/auth/register', { ...payload, emailCode: matched[0] })
    await delay(100)
  }
  throw new Error('未能从服务端日志中取到 ' + payload.email + ' 的注册验证码')
}

/**
 * 创始人不变量：唯一、最高权限、不可被改角色或禁用，且只有它能授予 / 回收管理员。
 *
 * 这几条是「唯一最高权限」的全部支撑：任一条漏掉，founder 就退化成管理员之间能互相顶掉的位置。
 * 冒烟库每次重建，播种出的创始人固定是 admin / admin123456（开发模式弱口令）。
 */
async function verifyFounderInvariants(idA, tokenA, idB, tokenB) {
  const founderLogin = await request('POST', '/api/auth/login', { username: 'admin', password: 'admin123456' })
  // 播种创始人的登录结果。
  const founderToken = founderLogin.payload.data.token
  // 创始人令牌。
  assert(founderToken, '播种的创始人账号无法登录')
  const founder = founderLogin.payload.data.userInfo
  // 创始人资料。
  assert(founder.role === 'founder', `播种账号的角色应为 founder，实际为 ${founder.role}`)
  assert(founder.isFounder && founder.isAdmin && founder.canManageAdmins, '创始人资料缺少 isFounder / isAdmin / canManageAdmins')

  const users = await request('GET', '/api/admin/users', null, founderToken)
  // 全量用户列表。
  const founders = users.payload.data.filter((item) => item.role === 'founder')
  // 库内创始人。
  assert(founders.length === 1, `创始人必须唯一，实际有 ${founders.length} 个`)
  assert(founders[0].id === founder.id, '用户列表里的创始人与登录身份不一致')

  // 普通用户没有后台权限，不能改创始人的角色或状态。
  await request('PUT', `/api/admin/users/${founder.id}/role`, { role: 'user' }, tokenA, [403])
  await request('PUT', `/api/admin/users/${founder.id}/status`, { status: 0 }, tokenA, [403])
  // 创始人角色不可授予：连创始人自己也不能再造一个。
  await request('PUT', `/api/admin/users/${idA}/role`, { role: 'founder' }, founderToken, [400])

  // 授予管理员：只有创始人能做。
  const granted = await request('PUT', `/api/admin/users/${idA}/role`, { role: 'admin' }, founderToken)
  assert(granted.payload.data.role === 'admin', '创始人授予管理员失败')
  // 普通管理员既不能再授予管理员，也不能回收别人的管理员——否则可以绕开创始人互相踢。
  await request('PUT', `/api/admin/users/${idB}/role`, { role: 'admin' }, tokenA, [403])
  await request('PUT', `/api/admin/users/${idA}/role`, { role: 'user' }, tokenB, [403])
  // 回收管理员：同样只有创始人能做。
  const revoked = await request('PUT', `/api/admin/users/${idA}/role`, { role: 'user' }, founderToken)
  assert(revoked.payload.data.role === 'user', '创始人回收管理员失败')

  // 创始人的资料只能本人改：普通管理员若能改掉创始人的邮箱＋密码，就等于接管了最高权限账号。
  await request('PUT', `/api/admin/users/${founder.id}`, { nickname: '被顶替的创始人' }, tokenA, [403])
  const selfEdited = await request('PUT', `/api/admin/users/${founder.id}`, { nickname: '系统创始人' }, founderToken)
  assert(selfEdited.payload.data.nickname === '系统创始人', '创始人无法修改自己的资料')

  console.log(`创始人不变量校验通过：uid ${founder.id} 唯一、不可改角色 / 不可禁用 / 资料仅本人可改，管理员授予与回收均受创始人独占`)
  return founderToken
}

/** 验证 SQLite 管理仅限创始人，并覆盖结构查看、分页搜索与完整 CRUD。 */
async function verifySqliteManagement(founderToken, nonFounderToken) {
  await request('GET', '/api/admin/sqlite/tables', null, null, [401])
  await request('GET', '/api/admin/sqlite/tables', null, nonFounderToken, [403])

  const tables = await request('GET', '/api/admin/sqlite/tables', null, founderToken)
  // SQLite 业务表摘要响应。
  assert(tables.payload.data.tables.some((table) => table.name === 'developer_guides'), 'SQLite 管理未列出 developer_guides 表')
  assert(tables.payload.data.tables.every((table) => !table.name.startsWith('sqlite_')), 'SQLite 内部表不应出现在管理列表')

  const tablePath = '/api/admin/sqlite/tables/developer_guides/rows'
  // 用于 CRUD 验证的开发者指南表接口。
  const initial = await request('GET', `${tablePath}?limit=1&offset=0&sortBy=guide_key&sortOrder=asc`, null, founderToken)
  // 字段结构与首个分页响应。
  assert(initial.payload.data.table.primaryKeys.includes('guide_key'), 'SQLite 管理未识别文本主键')
  assert(initial.payload.data.limit === 1, 'SQLite 管理分页条数未生效')

  const key = 'sqlite_smoke_' + Date.now()
  // 隔离于内置开发指南的冒烟数据主键。
  const created = await request('POST', tablePath, {
    values: { guide_key: key, content: 'created by sqlite smoke', updated_by: null }
  }, founderToken, [201])
  assert(created.payload.data.key.guide_key === key, 'SQLite 管理新增数据未返回正确主键')

  const searched = await request('GET', `${tablePath}?limit=25&offset=0&keyword=${encodeURIComponent(key)}`, null, founderToken)
  // 按全字段搜索命中的新增行。
  assert(searched.payload.data.rows.some((row) => row.key.guide_key === key), 'SQLite 管理全字段搜索未命中新数据')

  const updated = await request('PUT', tablePath, {
    key: { guide_key: key },
    values: { content: 'updated by sqlite smoke' }
  }, founderToken)
  assert(updated.payload.data.values.content === 'updated by sqlite smoke', 'SQLite 管理修改数据未生效')
  await request('PUT', tablePath, {
    key: { guide_key: key },
    values: { guide_key: 'changed_primary_key' }
  }, founderToken, [400])

  const users = await request('GET', '/api/admin/users', null, founderToken)
  // 当前数据库中的创始人资料。
  const founder = users.payload.data.find((user) => user.role === 'founder')
  // SQLite 管理必须保护的当前创始人账号。
  assert(founder, 'SQLite 管理保护验证找不到创始人账号')
  const usersPath = '/api/admin/sqlite/tables/users/rows'
  // 用户表结构化 CRUD 接口。
  await request('PUT', usersPath, { key: { id: founder.id }, values: { status: 0 } }, founderToken, [400])
  await request('DELETE', usersPath, { key: { id: founder.id } }, founderToken, [400])

  const removed = await request('DELETE', tablePath, { key: { guide_key: key } }, founderToken)
  assert(removed.payload.data.key.guide_key === key, 'SQLite 管理删除数据未返回正确主键')
  const afterDelete = await request('GET', `${tablePath}?limit=25&offset=0&keyword=${encodeURIComponent(key)}`, null, founderToken)
  // 删除后的搜索结果。
  assert(afterDelete.payload.data.total === 0, 'SQLite 管理删除后数据仍然存在')

  const audit = await request('GET', '/api/admin/logs?keyword=sqlite:developer_guides&limit=20', null, founderToken)
  // SQLite 管理写入的审计日志。
  assert(audit.payload.data.items.length >= 3, 'SQLite 管理新增、修改、删除未完整写入审计日志')
}

/**
 * 系统信息接口：必须要登录，且绝不能把密钥原值带出进程。
 *
 * 后台那一页跑在浏览器里，返回体会落到 DOM 上；任何一次 XSS 都能把它整份顺走。
 * 所以这里逐个字面量地搜一遍返回体——将来谁往响应里加了 jwtSecret / SMTP 口令这类字段，
 * 冒烟会直接红掉，而不是等到线上被人翻出来。
 *
 */
async function verifySystemInfo(founderToken) {
  await request('GET', '/api/admin/system', null, null, [401])
  const info = await request('GET', '/api/admin/system', null, founderToken)
  const data = info.payload.data
  // 系统信息返回体。
  assert(data && data.runtime && data.database && data.security, '系统信息缺少 runtime / database / security')
  assert(data.settings && Array.isArray(data.settings.items), '系统信息缺少 settings.items')
  assert(data.database.connected === true, `系统信息里数据库应为已连接，实际 ${data.database.pingError || '未连接'}`)
  assert(data.runtime.port === port, `系统信息里的端口应为 ${port}，实际 ${data.runtime.port}`)
  // smoke_secret 不在弱值名单里，这里应报「已自定义」；若判定口径被改坏，这条会先响。
  assert(data.security.jwtSecretWeak === false, 'JWT_SECRET 已显式配置，jwtSecretWeak 不应为真')
  assert(data.settings.overrideDisabled === false, '未设 SYSTEM_SETTINGS_DISABLED，overrideDisabled 不应为真')

  // 只搜「值」不搜「键名」：envOnlyKeys 与 envKeys 本来就要把 JWT_SECRET、SMTP_PASSWORD
  // 这些名字告诉前端（页面要标出该去改哪个环境变量），键名出现是正常的，值出现才是泄露。
  assertNoSecretValues(data, '系统信息')

  await verifySettingsWrites(founderToken)
  console.log('系统信息接口校验通过：未登录 401、返回体不含任何密钥原值')
}

/** 在返回体里逐个字面量搜一遍密钥原值。将来谁往响应里加了带值的字段，这条会先红。 */
function assertNoSecretValues(payload, label) {
  const serialized = JSON.stringify(payload)
  // 序列化后的返回体，用来做字面量比对。
  for (const secret of ['smoke_secret', 'admin123456', smokeSmtpPassword]) {
    assert(!serialized.includes(secret), `${label}返回体泄露了敏感值：${secret}`)
  }
}

/** 从 GET /api/admin/system 的返回里取一项配置。 */
function findSetting(items, key) {
  const item = items.find((entry) => entry.key === key)
  // 目标配置项。
  assert(item, `系统配置里缺少 ${key}`)
  return item
}

/**
 * 配置写入：库优先、环境变量回落这条链路的端到端校验。
 *
 * 挑 IMAGE_BED_URL 作为常规项来回写，是因为它在冒烟流程里没有任何下游依赖——
 * 换成限流或跨域，写进去就会把后面的 verifyAuthRateLimit / 跨域断言一起搅了。
 * 环境变量在启动时显式钉成 smokeImageBedUrl，否则本机 .env 里配了什么都会左右 source 断言。
 */
async function verifySettingsWrites(founderToken) {
  await request('PUT', '/api/admin/system/settings', { settings: { IMAGE_BED_URL: 'https://x.invalid' } }, null, [401])

  const before = await request('GET', '/api/admin/system', null, founderToken)
  const envBacked = findSetting(before.payload.data.settings.items, 'IMAGE_BED_URL')
  // 写入前的图床地址项。
  assert(envBacked.source === 'env', `写入前 IMAGE_BED_URL 应来自环境变量，实际 ${envBacked.source}`)
  assert(envBacked.value === smokeImageBedUrl, `写入前 IMAGE_BED_URL 应为 ${smokeImageBedUrl}，实际 ${envBacked.value}`)
  assert(envBacked.dbConfigured === false, '写入前 IMAGE_BED_URL 不该有库内覆盖')
  assert(envBacked.envConfigured === true, '写入前 IMAGE_BED_URL 应标记环境变量已配置')

  const overridden = 'https://smoke-override.invalid'
  // 后台写入的图床地址。
  const saved = await request('PUT', '/api/admin/system/settings', { settings: { IMAGE_BED_URL: overridden } }, founderToken)
  assert(saved.payload.data.changed.includes('IMAGE_BED_URL'), '保存结果里没有 IMAGE_BED_URL')

  const afterWrite = await request('GET', '/api/admin/system', null, founderToken)
  const dbBacked = findSetting(afterWrite.payload.data.settings.items, 'IMAGE_BED_URL')
  // 写入后的图床地址项。
  assert(dbBacked.source === 'db', `写入后 IMAGE_BED_URL 应来自库，实际 ${dbBacked.source}`)
  assert(dbBacked.value === overridden, `写入后 IMAGE_BED_URL 应为 ${overridden}，实际 ${dbBacked.value}`)
  assert(dbBacked.dbConfigured === true, '写入后 IMAGE_BED_URL 应标记有库内覆盖')

  // 越界值必须被挡住：AUTH_RATE_LIMIT_MAX 的下限刻意不是 1 而是 3，
  // 一个窗口只许试一次登录等于把自己也关在门外。
  await request('PUT', '/api/admin/system/settings', { settings: { AUTH_RATE_LIMIT_MAX: '0' } }, founderToken, [400])
  // 未知键必须被挡住——这同时也是「刻意留在环境变量里的项无法从后台绕进来」的断言：
  // JWT_SECRET 不在可改清单里，走这个接口只会得到 400，而不是被悄悄写进库。
  await request('PUT', '/api/admin/system/settings', { settings: { JWT_SECRET: 'hacked_by_admin_page' } }, founderToken, [400])
  await request('PUT', '/api/admin/system/settings', { settings: { NOT_A_REAL_SETTING: 'x' } }, founderToken, [400])
  const afterRejects = await request('GET', '/api/admin/system', null, founderToken)
  const authMax = findSetting(afterRejects.payload.data.settings.items, 'AUTH_RATE_LIMIT_MAX')
  // 被拒写入后的认证限流配额。
  assert(authMax.source === 'env', `越界写入被拒后 AUTH_RATE_LIMIT_MAX 仍应来自环境变量，实际 ${authMax.source}`)
  assert(
    Number(authMax.value) === authRateLimitMax,
    `越界写入被拒后 AUTH_RATE_LIMIT_MAX 应保持 ${authRateLimitMax}，实际 ${authMax.value}`
  )

  // 密钥项：写得进去，但值绝不回来。这里连操作日志一起查——
  // 审计日志只记键名不记值，否则口令会顺着「操作日志」页流到浏览器上。
  await request('PUT', '/api/admin/system/settings', { settings: { SMTP_PASSWORD: smokeSmtpPassword } }, founderToken)
  const afterSecret = await request('GET', '/api/admin/system', null, founderToken)
  const secretItem = findSetting(afterSecret.payload.data.settings.items, 'SMTP_PASSWORD')
  // 写入后的 SMTP 密码项。
  assert(secretItem.configured === true, '写入后 SMTP_PASSWORD 应标记为已配置')
  assert(secretItem.value === '', 'SMTP_PASSWORD 的值绝不能回给前端')
  assert(secretItem.source === 'db', `写入后 SMTP_PASSWORD 应来自库，实际 ${secretItem.source}`)
  assertNoSecretValues(afterSecret.payload.data, '写入密钥后的系统信息')
  const logs = await request('GET', '/api/admin/logs?keyword=system_settings&limit=50', null, founderToken)
  assertNoSecretValues(logs.payload.data, '操作日志')
  const settingsLog = (logs.payload.data.items || []).find((entry) => entry.target === 'system_settings')
  // 配置变更的日志条目。
  assert(settingsLog, '修改系统配置后没有留下操作日志')
  assert(settingsLog.detail.includes('SMTP_PASSWORD'), '配置变更日志里应记下键名')

  // 撤销覆盖：null 表示删除库内覆盖，让该项回落到环境变量。
  const reverted = await request(
    'PUT',
    '/api/admin/system/settings',
    { settings: { IMAGE_BED_URL: null, SMTP_PASSWORD: null } },
    founderToken
  )
  assert(reverted.payload.data.changed.length === 2, `撤销两项覆盖应报 2 项变化，实际 ${reverted.payload.data.changed.length}`)

  const afterRevert = await request('GET', '/api/admin/system', null, founderToken)
  const fallback = findSetting(afterRevert.payload.data.settings.items, 'IMAGE_BED_URL')
  // 撤销后的图床地址项。
  assert(fallback.source === 'env', `撤销覆盖后 IMAGE_BED_URL 应回落到环境变量，实际 ${fallback.source}`)
  assert(fallback.value === smokeImageBedUrl, `撤销覆盖后 IMAGE_BED_URL 应为 ${smokeImageBedUrl}，实际 ${fallback.value}`)
  assert(fallback.dbConfigured === false, '撤销覆盖后 IMAGE_BED_URL 不该再有库内覆盖')
  // 环境变量里刻意没配 SMTP_PASSWORD，撤销后应彻底回到未配置状态。
  const secretGone = findSetting(afterRevert.payload.data.settings.items, 'SMTP_PASSWORD')
  // 撤销后的 SMTP 密码项。
  assert(secretGone.configured === false, '环境变量未配 SMTP_PASSWORD，撤销覆盖后应回到未配置')

  console.log('系统配置写入校验通过：库优先 / 撤销后回落环境变量 / 越界与未知键被拒 / 密钥值不出进程也不进日志')
}

/**
 * 运维项：maintenance 分组的四个设置项，以及测试邮件那条闸门。
 *
 * 重点是 BACKUP_SCHEDULE_HOURS 的默认值必须是 0——它开着就意味着调度器会在某个整点
 * 自己动手写文件，而这一版之前的部署里没有这回事。默认值一旦漂成非 0，
 * 升级上去的实例会毫无预告地开始定时备份。
 */
async function verifyMaintenanceSettings(founderToken) {
  const info = await request('GET', '/api/admin/system', null, founderToken)
  const items = info.payload.data.settings.items
  // 全部配置项。

  const expected = {
    BACKUP_SCHEDULE_HOURS: '0',
    BACKUP_RETENTION: '10',
    LOGIN_LOG_RETENTION_DAYS: '30',
    OPERATION_LOG_RETENTION_DAYS: '90'
  }
  // 维护项与各自的兜底默认值。
  for (const [key, fallback] of Object.entries(expected)) {
    const item = findSetting(items, key)
    assert(item.group === 'maintenance', `${key} 应属于 maintenance 分组，实际 ${item.group}`)
    assert(item.type === 'number', `${key} 应为数字项，实际 ${item.type}`)
    assert(item.fallback === fallback, `${key} 的默认值应为 ${fallback}，实际 ${item.fallback}`)
  }
  // 自动备份默认关：升级上来的实例不该突然开始自己写文件。
  const schedule = findSetting(items, 'BACKUP_SCHEDULE_HOURS')
  assert(schedule.value === '0', `未配置时自动备份必须是关的，实际 BACKUP_SCHEDULE_HOURS=${schedule.value}`)

  // 保留份数是真读设置而不是常量：改了它，备份区块回的 retention 要跟着变。
  await request('PUT', '/api/admin/system/settings', { settings: { BACKUP_RETENTION: '3' } }, founderToken)
  const scoped = await request('GET', '/api/admin/system/backups', null, founderToken)
  assert(scoped.payload.data.retention === 3, `改了 BACKUP_RETENTION 后备份区块应报 3，实际 ${scoped.payload.data.retention}`)
  await request('PUT', '/api/admin/system/settings', { settings: { BACKUP_RETENTION: null } }, founderToken)

  // 越界值挡在门外：0 份保留等于每次备份完就把自己删掉。
  await request('PUT', '/api/admin/system/settings', { settings: { BACKUP_RETENTION: '0' } }, founderToken, [400])
  await request('PUT', '/api/admin/system/settings', { settings: { BACKUP_SCHEDULE_HOURS: '-1' } }, founderToken, [400])

  // 测试邮件：未登录一律挡掉。收件人由服务端固定为发起者自己的邮箱，请求体里没有地址可填，
  // 能指定收件人的话这个接口就是一台开放中继。冒烟环境没配 SMTP，应当得到 400 而不是 500。
  await request('POST', '/api/admin/system/email-test', null, null, [401])
  await request('POST', '/api/admin/system/email-test', null, founderToken, [400])

  console.log('运维项校验通过：四个维护设置齐备 / 自动备份默认关 / 保留份数实时生效 / 测试邮件不接受任意收件人')
}

/**
 * 打赏：三个配置项，加客户端要读的那条公开接口。
 *
 * 三条不能松的口径：
 * 1. 开关默认关。升级上来的实例不该在客户端凭空多出一个打赏入口。
 * 2. 图片项只收 http(s) 外链。放行 data: 的话一张收款码就是几十 KB base64，
 *    撞上配置值那条 500 字上限，报出来的会是一句莫名其妙的「长度超限」。
 * 3. 开关关着时公开接口连地址都不给。客户端只看 enabled，但收款码地址不该在
 *    作者已经关掉打赏之后，还能被任何人从公网原样读走。
 *
 * 第四条口径「这三项仅创始人可改」由 verifyDonationFounderOnly 单独探：那边要临时造一个
 * 非创始人管理员，混进这里会把上面三条的前置状态搅乱。
 */
async function verifyDonationSettings(founderToken) {
  const info = await request('GET', '/api/admin/system', null, founderToken)
  const items = info.payload.data.settings.items
  // 全部配置项。

  const switchItem = findSetting(items, 'DONATION_ENABLED')
  // 打赏开关项。
  assert(switchItem.group === 'donation', `DONATION_ENABLED 应属于 donation 分组，实际 ${switchItem.group}`)
  assert(switchItem.type === 'boolean', `DONATION_ENABLED 应为开关项，实际 ${switchItem.type}`)
  assert(switchItem.fallback === 'false', `DONATION_ENABLED 的默认值应为 false，实际 ${switchItem.fallback}`)
  assert(switchItem.value === 'false', `未配置时打赏必须是关的，实际 DONATION_ENABLED=${switchItem.value}`)
  // founderOnly 是这三项唯一的「仅创始人」信号，而且只有创始人拿得到（别人整项不返回）。
  // 它悄悄掉成 false，服务端那两道闸还在，但后台页面就不再标出这项别的管理员改不了。
  assert(switchItem.founderOnly === true, `DONATION_ENABLED 应标记 founderOnly，实际 ${switchItem.founderOnly}`)
  for (const key of ['DONATION_ALIPAY_QR', 'DONATION_WECHAT_QR']) {
    const item = findSetting(items, key)
    // 收款码项。
    assert(item.group === 'donation', `${key} 应属于 donation 分组，实际 ${item.group}`)
    assert(item.type === 'image', `${key} 应为图片项，实际 ${item.type}`)
    assert(item.value === '', `${key} 默认应为空，实际 ${item.value}`)
    assert(item.founderOnly === true, `${key} 应标记 founderOnly，实际 ${item.founderOnly}`)
  }

  // 公开接口不需要登录（客户端未登录也能打赏），但关着的时候只有一句 enabled: false。
  const closed = await request('GET', '/api/app/donation')
  assert(closed.payload.data.enabled === false, '默认状态下公开接口应报 enabled: false')
  assert(!closed.payload.data.alipayQr && !closed.payload.data.wechatQr, '关着的时候不该给出任何收款码地址')

  const alipay = smokeImageBedUrl + '/alipay.png'
  // 冒烟用的支付宝收款码地址。指向不存在的域名即可，这里只走配置链路，不真的取图。
  const wechat = smokeImageBedUrl + '/wechat.png'
  // 冒烟用的微信收款码地址。
  await request('PUT', '/api/admin/system/settings', { settings: { DONATION_ALIPAY_QR: 'data:image/png;base64,AAAA' } }, founderToken, [400])
  await request('PUT', '/api/admin/system/settings', { settings: { DONATION_ALIPAY_QR: 'javascript:alert(1)' } }, founderToken, [400])
  await request('PUT', '/api/admin/system/settings', { settings: { DONATION_ALIPAY_QR: smokeImageBedUrl + '/' + 'x'.repeat(500) } }, founderToken, [400])

  const opened = await request(
    'PUT',
    '/api/admin/system/settings',
    { settings: { DONATION_ENABLED: 'true', DONATION_ALIPAY_QR: alipay, DONATION_WECHAT_QR: wechat } },
    founderToken
  )
  assert(opened.payload.data.changed.length === 3, `开启打赏应报 3 项变化，实际 ${opened.payload.data.changed.length}`)
  const visible = await request('GET', '/api/app/donation')
  // 开着时的公开配置。
  assert(visible.payload.data.enabled === true, '开关打开后公开接口应报 enabled: true')
  assert(visible.payload.data.alipayQr === alipay, `公开接口给出的支付宝收款码应为 ${alipay}，实际 ${visible.payload.data.alipayQr}`)
  assert(visible.payload.data.wechatQr === wechat, `公开接口给出的微信收款码应为 ${wechat}，实际 ${visible.payload.data.wechatQr}`)

  // 只关开关、两张地址仍留在库里：这时候一个字都不该给出去。
  await request('PUT', '/api/admin/system/settings', { settings: { DONATION_ENABLED: 'false' } }, founderToken)
  const hidden = await request('GET', '/api/app/donation')
  // 关掉之后的公开配置。
  assert(hidden.payload.data.enabled === false, '关掉开关后公开接口应报 enabled: false')
  assert(!hidden.payload.data.alipayQr && !hidden.payload.data.wechatQr, '关掉开关后公开接口不该再给出收款码地址')

  // 上传接口：未登录挡掉；键必须是图片类配置项，拿别的键来借用图床凭据走不通。
  await request('POST', '/api/admin/system/settings/image', { key: 'DONATION_ALIPAY_QR' }, null, [401])
  await request('POST', '/api/admin/system/settings/image', { key: 'IMAGE_BED_URL' }, founderToken, [400])
  await request('POST', '/api/admin/system/settings/image', { key: '' }, founderToken, [400])

  // 收拾干净：撤掉这三项的库内覆盖，不给后面的用例留下状态。
  await request(
    'PUT',
    '/api/admin/system/settings',
    { settings: { DONATION_ENABLED: null, DONATION_ALIPAY_QR: null, DONATION_WECHAT_QR: null } },
    founderToken
  )

  console.log('打赏配置校验通过：默认关 / 图片项只收外链 / 只有开着才给收款码 / 上传接口需登录且只认图片项')
}

/**
 * 打赏三项仅创始人可改：收款码收的是创始人本人的钱，普通管理员一项都不该看到，更改不得。
 *
 * 三处闸门要各探一次，它们在服务端是三段互不相干的代码：GET 那边是「整项不返回」，
 * PUT 与图片上传各自一道 403。少了上传那道，普通管理员照样能把图片推上图床拿到外链，
 * 而操作日志上写的却是「上传支付宝收款码」。
 *
 * 探这三处的账号必须是**带 system.settings 权限**的管理员：权限不够时 403 是权限闸挡下的，
 * 创始人闸门整段被删掉断言也照样绿。所以这里既断言授权里含 system.settings，
 * 也断言 403 文案里有「创始人」——两者合起来才说明挡住它的确实是创始人这道闸。
 * 账号沿用 verifyFounderInvariants 那条路（创始人授予 admin，新管理员默认权限即含 system.settings），
 * 探完立刻回收。
 */
async function verifyDonationFounderOnly(founderToken, adminId, adminToken) {
  const donationPatch = {
    DONATION_ENABLED: 'true',
    DONATION_ALIPAY_QR: smokeImageBedUrl + '/hijacked-alipay.png',
    DONATION_WECHAT_QR: smokeImageBedUrl + '/hijacked-wechat.png'
  }
  // 三项各自一个能过值校验的合法值。刻意不用随手写的 'x'：闸门一旦拆掉，这几发请求就会
  // 真把收款账户改成别人的（200）；而 'x' 会先被值校验挡成 400，断言只看「非 200」就漏了。

  const granted = await request('PUT', `/api/admin/users/${adminId}/role`, { role: 'admin' }, founderToken)
  // 临时管理员的授权结果。
  assert(
    granted.payload.data.adminPermissions.includes('system.settings'),
    '临时管理员的默认权限里应含 system.settings，否则下面几条 403 是权限闸挡的，探不到创始人闸门'
  )

  // 对非创始人管理员整项不返回，而不是返回后由前端藏起来：收款码地址本身就是要护住的东西，
  // 返回了再藏等于没藏，F12 一开就在响应体里。
  const adminView = await request('GET', '/api/admin/system', null, adminToken)
  const visibleKeys = adminView.payload.data.settings.items.map((item) => item.key)
  // 该管理员能看到的配置键。
  for (const key of Object.keys(donationPatch)) {
    assert(!visibleKeys.includes(key), `${key} 不该出现在非创始人管理员的配置列表里`)
  }
  // 反向哨兵：过滤只该摘掉打赏这三项。整页都被误挡的话上面三条同样会绿，两者得能分开。
  assert(visibleKeys.includes('IMAGE_BED_URL'), '非创始人管理员应仍能看到其余配置项')

  // 保存：三项逐个探，漏掉任一项的闸都要红。
  for (const [key, value] of Object.entries(donationPatch)) {
    const rejected = await request('PUT', '/api/admin/system/settings', { settings: { [key]: value } }, adminToken, [403])
    // 被拒的保存请求。
    assert(rejected.payload.message.includes('创始人'), `${key} 被拒的理由应是仅限创始人，实际「${rejected.payload.message}」`)
  }

  // 混在合法项里一起提交：整发请求都得挡掉。只筛掉越权的键、把剩下的照写进去，
  // 等于留了一个「顺带改配置」的入口，而返回体里只字不提哪一半没生效。
  await request(
    'PUT',
    '/api/admin/system/settings',
    { settings: { BACKUP_RETENTION: '5', DONATION_ENABLED: 'true' } },
    adminToken,
    [403]
  )
  const untouched = await request('GET', '/api/admin/system', null, founderToken)
  const retention = findSetting(untouched.payload.data.settings.items, 'BACKUP_RETENTION')
  // 混合请求被拒后的保留份数项。
  assert(retention.dbConfigured === false, '被拒的混合请求把同批的 BACKUP_RETENTION 写进了库')

  // 上传接口同一道闸，且要挡在真去传图之前：这里连图片载荷都不给，拿到的仍应是 403 而不是 400。
  const uploadRejected = await request(
    'POST',
    '/api/admin/system/settings/image',
    { key: 'DONATION_ALIPAY_QR' },
    adminToken,
    [403]
  )
  assert(
    uploadRejected.payload.message.includes('创始人'),
    `收款码上传被拒的理由应是仅限创始人，实际「${uploadRejected.payload.message}」`
  )

  // 回收临时管理员：后面的用例不该跑在一个手里还攥着有效令牌的多余管理员之下。
  const revoked = await request('PUT', `/api/admin/users/${adminId}/role`, { role: 'user' }, founderToken)
  assert(revoked.payload.data.role === 'user', '临时管理员未被回收')

  console.log('打赏创始人闸门校验通过：非创始人管理员（带 system.settings）整项看不到 / 保存与上传各得 403 / 混合请求整发被拒')
}

/**
 * 设置按分组鉴权：配置拆成官网 / 邮件 / 安全几页之后，写接口不再只认一个 system.settings。
 *
 * 没有这道闸，「能改官网」就等于「能顺手把接口限流关掉」，按页面分开授权形同虚设。
 * 所以这里把临时管理员的权限收窄成**只有 system.settings**（system.view 由依赖自动补齐），
 * 再逐个分组去写：本组的该通，另外三组的该各得一个 403。
 *
 * 正向那条不能省：整段鉴权若被误写成「凡写必拒」，只断言 403 的用例照样全绿。
 * 同理，混合请求被拒之后还要回查一次库，确认同批的本组项也没被顺带写进去。
 *
 * 账号同 verifyDonationFounderOnly 那条路：临时提成管理员，探完立刻收回。
 */
async function verifySettingGroupPermissions(founderToken, adminId, adminToken) {
  await request('PUT', `/api/admin/users/${adminId}/role`, { role: 'admin' }, founderToken)

  // 收窄成只有一个分组。默认权限里这几项是全的，不收窄就测不出任何差别。
  const narrowed = await request(
    'PUT',
    `/api/admin/users/${adminId}/permissions`,
    { permissions: ['system.view', 'system.settings'] },
    founderToken
  )
  const narrowedKeys = narrowed.payload.data.permissions
  // 收窄后的权限集合。
  assert(narrowedKeys.includes('system.settings'), '收窄后应仍持有 system.settings')
  for (const key of ['site.settings', 'email.settings', 'security.settings']) {
    assert(!narrowedKeys.includes(key), `收窄后不应再持有 ${key}，否则下面探不到分组闸`)
  }

  // 本组（图床归 system.settings）：该通。
  const ownValue = smokeImageBedUrl + '/group-check'
  await request('PUT', '/api/admin/system/settings', { settings: { IMAGE_BED_URL: ownValue } }, adminToken)
  const afterOwn = await request('GET', '/api/admin/system', null, founderToken)
  // 本组写入后的图床项。
  assert(findSetting(afterOwn.payload.data.settings.items, 'IMAGE_BED_URL').value === ownValue, '有 system.settings 却没写进图床项')

  // 其余三组：各得一个 403，且理由要点出是缺分组权限，而不是撞上了创始人那道闸。
  // 两道的文案不同：分组闸是「缺少修改权限：KEY…」，创始人闸是「配置项 KEY 仅限创始人修改」。
  // 不能拿「有没有出现『创始人』三个字」来分辨——分组闸那句里也有「请让创始人到权限管理里补上」。
  for (const [key, value, label] of [
    ['SITE_NAME', 'hijacked', '官网'],
    ['SMTP_HOST', 'smtp.hijack.invalid', '邮件'],
    ['LOGIN_CAPTCHA_ENABLED', 'false', '安全']
  ]) {
    const rejected = await request('PUT', '/api/admin/system/settings', { settings: { [key]: value } }, adminToken, [403])
    // 被拒的跨组保存。
    assert(rejected.payload.message.includes(key), `${label}组的 ${key} 应因缺少分组权限被拒，实际「${rejected.payload.message}」`)
    assert(rejected.payload.message.includes('缺少修改权限'), `${key} 被拒的理由不是分组权限闸，探错了地方：「${rejected.payload.message}」`)
  }

  // 混在一次请求里：整发挡掉，且同批的本组项也不许落库。
  await request(
    'PUT',
    '/api/admin/system/settings',
    { settings: { IMAGE_BED_URL: smokeImageBedUrl + '/should-not-land', SITE_NAME: 'hijacked' } },
    adminToken,
    [403]
  )
  const afterMixed = await request('GET', '/api/admin/system', null, founderToken)
  // 混合请求被拒后的图床项与官网项。
  assert(
    findSetting(afterMixed.payload.data.settings.items, 'IMAGE_BED_URL').value === ownValue,
    '被拒的混合请求把同批的图床项写进了库'
  )
  assert(
    findSetting(afterMixed.payload.data.settings.items, 'SITE_NAME').source !== 'db',
    '被拒的混合请求把官网配置写进了库'
  )

  // 图片上传走同一张分组表：往图床传官网主视觉要的是 site.settings，不是随便哪个能进系统页的人都传得上去。
  const uploadRejected = await request(
    'POST',
    '/api/admin/system/settings/image',
    { key: 'SITE_HERO_IMAGE' },
    adminToken,
    [403]
  )
  assert(uploadRejected.payload.message.includes('缺少修改权限'), `官网主视觉上传被拒的理由应是缺分组权限，实际「${uploadRejected.payload.message}」`)

  // 收尾：还原本组写过的项、恢复默认权限、回收临时管理员。
  await request('PUT', '/api/admin/system/settings', { settings: { IMAGE_BED_URL: null } }, founderToken)
  await request('PUT', `/api/admin/users/${adminId}/permissions`, { permissions: null }, founderToken)
  const revoked = await request('PUT', `/api/admin/users/${adminId}/role`, { role: 'user' }, founderToken)
  assert(revoked.payload.data.role === 'user', '临时管理员未被回收')

  console.log('设置分组鉴权校验通过：只有本组权限时本组可写、另外三组与图片上传各得 403、混合请求整发被拒')
}

/**
 * 带令牌发一个不解析响应体的请求：下载回的是二进制，穿越探测回的可能是反代的 HTML。
 */
async function rawGet(path, token) {
  const headers = {}
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  return await fetch(baseUrl + path, { headers })
}

/** 发一个正文是原始字节的请求：上传还原包走的就是这条路，正文不是 JSON 信封。 */
async function requestRaw(method, path, buffer, token, expectedStatuses = [200]) {
  const headers = { 'Content-Type': 'application/octet-stream' }
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token

  const response = await fetch(baseUrl + path, { method, headers, body: buffer })
  // HTTP 响应。
  const text = await response.text()
  // 响应正文。
  const payload = text ? JSON.parse(text) : null
  // 解析后的信封。
  assert(
    expectedStatuses.includes(response.status),
    method + ' ' + path + ' expected ' + expectedStatuses.join('/') + ' but got ' + response.status + ': ' + text
  )
  return { status: response.status, payload }
}

/**
 * 数据库备份：建 → 列 → 下载 → 删，以及不该放行的那几条。
 *
 * 重点不在「能备份」，而在这几条：下载回来的必须是一个结构正确的完整包（清单在、库在里面
 * 且是真的 SQLite、插件包在列，而不是一个空的 zip）；文件名只认白名单，编码过的 ../
 * 一律当不存在；取走整套数据这个动作必须留痕。冒烟跑完把自己建的那份删掉。
 */
async function verifyBackups(founderToken) {
  await request('GET', '/api/admin/system/backups', null, null, [401])
  await request('POST', '/api/admin/system/backups', null, null, [401])

  // 放一个可辨认的插件包进去，用来验证「包跟着库一起进压缩包」。
  // 没有它的话，这个用例在一个插件包目录本来就空的实例上会全绿地放过漏包。
  const fixtureDir = join(smokeDataDir, 'store-packages', smokePackageCode, '1.0.0')
  mkdirSync(fixtureDir, { recursive: true })
  writeFileSync(join(fixtureDir, 'index.js'), smokePackageBody, 'utf8')

  const listed = await request('GET', '/api/admin/system/backups', null, founderToken)
  const info = listed.payload.data
  // 备份区块的返回体。
  assert(info && typeof info.dir === 'string' && info.dir, '备份信息缺少落盘目录')
  assert(info.retention > 0, `保留份数应为正数，实际 ${info.retention}`)
  assert(info.canDownload === true, '创始人应当可以下载备份')
  assert(info.canRestore === true, '创始人应当可以还原备份')
  assert(info.pendingRestore === null, '刚启动时不该有待生效的还原')
  assert(Array.isArray(info.items), '备份信息缺少 items')

  const created = await request('POST', '/api/admin/system/backups', null, founderToken)
  const file = created.payload.data.created
  // 刚生成的备份文件。
  assert(file && /^toolzen-\d{8}-\d{6}(?:-\d+)?\.zip$/.test(file.name), `备份文件名不符合约定：${file && file.name}`)
  assert(file.kind === 'full', `新建的备份应当是完整包，实际 ${file.kind}`)
  assert(file.sizeBytes > 0, '备份文件大小为 0，说明没真的写出来')
  assert(created.payload.data.items.some((entry) => entry.name === file.name), '新建的备份没有出现在列表里')
  assert(created.payload.data.items.length <= info.retention, `列表长度 ${created.payload.data.items.length} 超过了保留份数 ${info.retention}`)

  const download = await rawGet(`/api/admin/system/backups/${file.name}/download`, founderToken)
  assert(download.ok, `下载备份失败：${download.status}`)
  assert(
    (download.headers.get('content-type') || '').startsWith('application/octet-stream'),
    `备份下载的 Content-Type 应为 application/octet-stream，实际 ${download.headers.get('content-type')}`
  )
  const bytes = Buffer.from(await download.arrayBuffer())
  // 下载到的文件内容。
  assert(bytes.length === file.sizeBytes, `下载到 ${bytes.length} 字节，列表里报的是 ${file.sizeBytes}`)
  assert(bytes.subarray(0, 4).toString('latin1') === 'PK', '下载到的不是一个 zip')

  // 用真的解压器验结构，不靠搜字节：清单、库、插件包三样都要能解出来。
  const zip = await JSZip.loadAsync(bytes)
  const manifest = JSON.parse(await zip.file('manifest.json').async('string'))
  assert(manifest.format === 'toolzen-backup', `清单格式不对：${manifest.format}`)
  assert(manifest.packages.fileCount >= 1, '清单里记的插件包文件数为 0')

  const databaseEntry = zip.file(manifest.database.name)
  // 压缩包里的库条目。
  assert(databaseEntry, `压缩包里没有清单声明的库条目 ${manifest.database.name}`)
  const databaseBytes = await databaseEntry.async('nodebuffer')
  assert(databaseBytes.subarray(0, 15).toString('latin1') === 'SQLite format 3', '压缩包里的库不是 SQLite 文件')

  const fixtureEntry = zip.file(`store-packages/${smokePackageCode}/1.0.0/index.js`)
  // 压缩包里的插件包条目。
  assert(fixtureEntry, '压缩包里没有插件包；只备了库没备包')
  assert((await fixtureEntry.async('string')) === smokePackageBody, '压缩包里的插件包内容对不上')

  // 包内路径必须统一成 / 分隔。Windows 上拼路径会得到反斜杠，带进去的话这套备份
  // 换到 Linux 上解出来的就是一整串名为 `store-packages\foo` 的怪文件。
  const backslashEntries = Object.keys(zip.files).filter((entry) => entry.includes('\\'))
  // 含反斜杠的条目。
  assert(backslashEntries.length === 0, `压缩包内有反斜杠路径：${backslashEntries.join('、')}`)

  // 未登录不能下载，编码过的目录穿越一律 404（既不能读到库外文件，也不能靠报错区分存在与否）。
  assert((await rawGet(`/api/admin/system/backups/${file.name}/download`, null)).status === 401, '未登录竟然能下载备份')
  for (const probe of ['..%2F..%2Fserver%2F.env', '..%5Ctoolzen-smoke.db', 'toolzen-smoke.db', 'not-a-backup.db']) {
    const denied = await rawGet(`/api/admin/system/backups/${probe}/download`, founderToken)
    // 穿越探测的响应。
    assert(denied.status === 404, `备份下载放行了越界文件名 ${probe}：${denied.status}`)
  }

  const removed = await request('DELETE', `/api/admin/system/backups/${file.name}`, null, founderToken)
  assert(!removed.payload.data.items.some((entry) => entry.name === file.name), '删除后备份仍在列表里')
  await request('DELETE', `/api/admin/system/backups/${file.name}`, null, founderToken, [404])

  // 建、下、删三个动作都要在审计流水里留痕。
  const logs = await request('GET', '/api/admin/logs?keyword=db_backup&limit=50', null, founderToken)
  const details = (logs.payload.data.items || []).map((entry) => entry.detail).join('\n')
  // 备份相关的日志明细。
  for (const [action, keyword] of [['创建', '创建数据库备份'], ['下载', '下载数据库备份'], ['删除', '删除数据库备份']]) {
    assert(details.includes(`${keyword} ${file.name}`), `${action}备份没有留下操作日志`)
  }

  console.log('数据库备份校验通过：完整包含清单/库/插件包三样、越界文件名与未登录下载被拒、建下删都留痕')
}

/**
 * 还原：暂存 → 重启 → 真的换掉库与插件包。
 *
 * 这是整条链路上唯一不能靠单点断言糊弄过去的地方——「暂存成功」和「重启后真的换回去了」
 * 是两件事，只测前者的话，把 applyPendingRestore 整个删掉也照样绿。所以这里真的要重启一次
 * 服务端：kill 掉子进程、用同一份环境重新拉起，再看数据是不是回到了备份那一刻。
 *
 * 顺序上排在最后：还原会把库退回备份那一刻，跑在它后面的用例会莫名其妙地失败。
 */
async function verifyRestore(founderToken, adminToken, adminId) {
  // 一、先造出一个「可以辨认的旧状态」并备份：库里的图床地址 + 一个插件包文件。
  const beforeValue = smokeImageBedUrl + '/before-restore'
  await request('PUT', '/api/admin/system/settings', { settings: { IMAGE_BED_URL: beforeValue } }, founderToken)
  const created = await request('POST', '/api/admin/system/backups', null, founderToken)
  const backupName = created.payload.data.created.name
  // 待还原的那份备份。

  // 二、备份之后再做改动：这两个改动就是还原之后必须消失的东西。
  const afterValue = smokeImageBedUrl + '/after-backup'
  await request('PUT', '/api/admin/system/settings', { settings: { IMAGE_BED_URL: afterValue } }, founderToken)
  rmSync(join(smokeDataDir, 'store-packages', smokePackageCode), { recursive: true, force: true })

  // 三、闸门：还原与下载同级，只看创始人。临时管理员即便有 system.backups 也进不来。
  await request('PUT', `/api/admin/users/${adminId}/role`, { role: 'admin' }, founderToken)
  const denied = await request('POST', `/api/admin/system/backups/${backupName}/restore`, null, adminToken, [403])
  // 被拒的还原请求。
  assert(denied.payload.message.includes('创始人'), `还原被拒的理由应是仅限创始人，实际「${denied.payload.message}」`)
  await request('PUT', `/api/admin/users/${adminId}/role`, { role: 'user' }, founderToken)

  // 四、上传一个既不是 zip 也不是库的文件：必须当场拒掉，而不是等下次启动才发现起不来。
  const garbage = await requestRaw('POST', '/api/admin/system/restore/upload', Buffer.from('这不是备份'), founderToken, [400])
  assert(!garbage.payload.data, '垃圾文件竟然被暂存了')

  // 四点五、上传一条**真的**备份包再取消掉。
  // 这条走的是流式写盘（几百 MB 的上传不能先整个收进内存），只测拒绝分支的话，
  // 把 pipeline 那段写坏了也照样绿。取消之后立刻回退到「没有待生效的还原」，
  // 免得影响下面那条「从列表里挑一份」的路。
  const uploadedBytes = readFileSync(join(smokeDataDir, 'backups', backupName))
  // 备份包的实际字节。
  const uploaded = await requestRaw(
    'POST',
    '/api/admin/system/restore/upload?name=' + encodeURIComponent(backupName),
    uploadedBytes,
    founderToken
  )
  assert(uploaded.payload.data.pendingRestore?.sourceName === backupName, '上传的还原包没有被暂存')
  assert(
    uploaded.payload.data.pendingRestore.sizeBytes === uploadedBytes.length,
    `暂存记录的大小与实际不符：${uploaded.payload.data.pendingRestore.sizeBytes} vs ${uploadedBytes.length}`
  )
  const canceled = await request('DELETE', '/api/admin/system/restore', null, founderToken)
  assert(canceled.payload.data.pendingRestore === null, '取消之后仍有待生效的还原')

  // 五、暂存。这一步**不能**动任何数据。
  const staged = await request('POST', `/api/admin/system/backups/${backupName}/restore`, null, founderToken)
  assert(staged.payload.data.pendingRestore?.sourceName === backupName, '暂存后列表里没有待生效的还原')
  const stillNow = await request('GET', '/api/admin/system', null, founderToken)
  // 暂存之后、重启之前的图床地址。
  assert(
    findSetting(stillNow.payload.data.settings.items, 'IMAGE_BED_URL').value === afterValue,
    '暂存阶段就把数据换掉了——这一步只该落到磁盘上'
  )

  // 六、重启。还原在开库之前应用。
  const bootLog = await restartServer()
  assert(bootLog.includes('已应用'), '启动日志里没有还原应用记录')
  assert(bootLog.includes(backupName), '启动日志里的还原记录没有带上包名')

  // 七、库回到了备份那一刻。
  const restored = await request('GET', '/api/admin/system', null, founderToken)
  const restoredValue = findSetting(restored.payload.data.settings.items, 'IMAGE_BED_URL').value
  // 还原之后生效的图床地址。
  assert(restoredValue === beforeValue, `库没被还原：期望 ${beforeValue}，实际 ${restoredValue}`)

  // 八、插件包也回来了：这是「库 + 包一起备一起还」的核心断言。
  const restoredPackage = join(smokeDataDir, 'store-packages', smokePackageCode, '1.0.0', 'index.js')
  // 还原后的插件包文件。
  assert(existsSync(restoredPackage), '插件包没有被还原回来')
  assert(readFileSync(restoredPackage, 'utf8') === smokePackageBody, '还原回来的插件包内容对不上')

  // 九、暂存标记已清掉，且原数据留下了存底。
  const after = await request('GET', '/api/admin/system/backups', null, founderToken)
  assert(after.payload.data.pendingRestore === null, '还原生效后暂存标记还在')
  const rollbackRoot = join(smokeDataDir, 'backups')
  // 存底目录所在的位置。
  const rollbackDirs = readdirSync(rollbackRoot).filter((name) => name.startsWith('pre-restore-'))
  assert(rollbackDirs.length >= 1, '还原没有留下 pre-restore 存底目录，出错了没有后悔药')
  assert(
    existsSync(join(rollbackRoot, rollbackDirs[0], 'database')),
    '存底目录里没有原库文件'
  )

  // 十、这次还原要进审计流水——它是启动期补记的，比普通操作更容易漏。
  const logs = await request('GET', '/api/admin/logs?keyword=db_restore&limit=50', null, founderToken)
  const details = (logs.payload.data.items || []).map((entry) => entry.detail).join('\n')
  // 还原相关的日志明细。
  assert(details.includes(backupName), '还原没有进审计流水')

  console.log('还原校验通过：非创始人被拒、垃圾包被拒、暂存不动数据、重启后库与插件包一起回到备份那一刻且留有存底')
}

/** 认证接口限流：打满单 IP 配额后必须出现 429，防撞库。 */
async function verifyAuthRateLimit() {
  const maxProbes = authRateLimitMax + 1
  // 探测次数上限：主流程已经用掉一部分配额，配额 + 1 次必然越界。
  let probes = 0
  // 实际探测次数。
  let tooManyRequestsAt = 0
  // 首次收到 429 的探测序号，0 表示始终没触发。
  while (probes < maxProbes && !tooManyRequestsAt) {
    probes += 1
    const response = await fetch(baseUrl + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'smoke_rate_probe', password: 'wrong-password' })
    })
    // 单次探测响应。
    if (response.status === 429) {
      tooManyRequestsAt = probes
      assert(response.headers.get('retry-after'), '429 response must carry Retry-After')
    } else {
      assert(response.status === 401, 'unexpected login probe status ' + response.status)
    }
  }
  assert(tooManyRequestsAt, `auth endpoint served ${probes} failed logins without ever returning 429 (limit=${authRateLimitMax})`)
  console.log(`认证限流生效：第 ${tooManyRequestsAt} 次探测返回 429（配额 ${authRateLimitMax}/窗口）`)
}

/**
 * 往冒烟库直接塞若干条操作日志，返回哨兵标记。
 *
 * 刻意绕开 HTTP：要越过 500 条这条线得造出五百多条记录，逐个走接口既慢又会打满限流配额。
 * 服务端以 WAL 打开同一个库文件（busy_timeout 5000），第二条连接写入是允许的。
 * id 交给自增，created_at 按序回溯——同一秒内塞完的话保留期清理与按时间排序都看不出先后。
 */
function seedOperationLogs(count) {
  const marker = 'smoke_bulk_' + Date.now()
  // 哨兵标记：写进 target，好让断言用 keyword 精确捞出这一批。
  const db = new Sqlite(smokeSqliteFile)
  // 第二条连接，只为塞数据，用完即关。
  try {
    db.pragma('busy_timeout = 5000')
    const insert = db.prepare(
      "INSERT INTO operation_logs (user_id, log_type, target, detail, ip, created_at) VALUES (1, 'admin', ?, ?, '127.0.0.1', ?)"
    )
    // 预编译的插入语句。
    const insertMany = db.transaction((total) => {
      for (let index = 0; index < total; index += 1) {
        // 越靠前的序号时间越早，落在库里就是一串连续的历史记录。
        const at = new Date(Date.now() - (total - index) * 1000).toISOString().slice(0, 19).replace('T', ' ')
        // 该行的发生时间。
        insert.run(marker, `第 ${index + 1} 条批量日志`, at)
      }
    })
    insertMany(count)
  } finally {
    db.close()
  }
  return marker
}

/**
 * 审计日志：真分页与登录留痕。
 *
 * 重点探三处过去做不到的事：
 *   - 操作日志不再被「最近 500 条」的快照窗口挡住，offset 能翻到更旧的记录；
 *   - 越过 500 条这条线之后，第 501 条往后仍然查得到，且一次写库往返不会把它们清掉；
 *   - 登录失败留痕，且失败响应对「用户不存在」与「密码错误」保持同一句话（不给撞库者做用户名枚举），
 *     但日志里两者分得开。
 */
async function verifyAuditLogs(founderToken, userA) {
  const failedName = 'smoke_ghost_' + Date.now()
  // 一个必然不存在的用户名，用来探失败留痕。
  const wrongPassword = await request('POST', '/api/auth/login', { username: userA, password: 'definitely-wrong' }, null, [401])
  const ghost = await request('POST', '/api/auth/login', { username: failedName, password: 'whatever' }, null, [401])
  assert(
    wrongPassword.payload.message === ghost.payload.message,
    '密码错误与用户不存在的响应文案必须一致，否则可以枚举用户名'
  )

  const loginLogs = await request('GET', '/api/admin/login-logs?limit=50', null, founderToken)
  // 登录日志首页。
  const items = loginLogs.payload.data.items
  // 当前页的记录。
  assert(Array.isArray(items) && items.length > 0, '登录日志为空：失败与成功都应留痕')
  assert(items.some((item) => item.username === failedName && item.status === 0), '不存在的用户名登录失败未留痕')
  assert(items.some((item) => item.status === 1), '登录成功未留痕')
  assert(items.every((item) => typeof item.ip === 'string'), '登录日志缺少 IP 列')
  assert(loginLogs.payload.data.recentFailures > 0, '近 24 小时失败次数应大于 0')

  const failedOnly = await request('GET', '/api/admin/login-logs?status=0&limit=50', null, founderToken)
  // 只看失败。status=0 是有效值，服务端不能把它当成「不过滤」。
  assert(failedOnly.payload.data.items.length > 0, 'status=0 过滤后不应为空')
  assert(failedOnly.payload.data.items.every((item) => item.status === 0), 'status=0 过滤漏进了成功记录')

  // 操作日志：分页字段齐全，且 offset 能取到与首页不同的记录。
  const firstPage = await request('GET', '/api/admin/logs?limit=5', null, founderToken)
  // 操作日志首页。
  assert(firstPage.payload.data.total >= firstPage.payload.data.items.length, '操作日志 total 小于当前页条数')
  assert(Array.isArray(firstPage.payload.data.types), '操作日志未返回类型清单')
  if (firstPage.payload.data.total > 5) {
    const secondPage = await request('GET', '/api/admin/logs?limit=5&offset=5', null, founderToken)
    // 操作日志第二页。
    const overlap = secondPage.payload.data.items.filter((item) =>
      firstPage.payload.data.items.some((first) => first.id === item.id)
    )
    // 两页重叠的记录。
    assert(!overlap.length, 'offset 分页返回了与首页重复的记录')
  }

  // 500 条这条线：过去 readDatabaseSnapshot 只取最近 500 条进内存，接口就在那个数组上过滤，
  // 第 501 条往后写进了库却查不到。这里造 600 条，直接翻到深处点一条出来。
  const bulkCount = 600
  // 造出来的历史日志条数。
  const marker = seedOperationLogs(bulkCount)
  // 这一批的哨兵标记。
  const bulk = await request('GET', `/api/admin/logs?keyword=${marker}&limit=1`, null, founderToken)
  assert(bulk.payload.data.total === bulkCount, `哨兵批次应有 ${bulkCount} 条，实际 ${bulk.payload.data.total}`)

  const deepOffset = 550
  // 深处的偏移量：越过 500 条那条线。
  const deep = await request(
    'GET',
    `/api/admin/logs?keyword=${marker}&limit=1&offset=${deepOffset}`,
    null,
    founderToken
  )
  // 倒序第 551 条 = 正序第 50 条。
  const expectedDetail = `第 ${bulkCount - deepOffset} 条批量日志`
  // 该位置上应当出现的明细。
  assert(deep.payload.data.items.length === 1, `offset=${deepOffset} 取不到记录：500 条天花板还在`)
  assert(
    deep.payload.data.items[0].detail === expectedDetail,
    `offset=${deepOffset} 应取到「${expectedDetail}」，实际「${deep.payload.data.items[0].detail}」`
  )

  // 再走一次带写库的请求：快照只握着最近 500 条，deleteRemovedRows 若没有 windowLimit 那道保护，
  // 就会把窗口外这 100 条当成「本次请求删掉的行」一起清掉。
  await request('PUT', '/api/admin/system/settings', { settings: { BACKUP_RETENTION: '7' } }, founderToken)
  await request('PUT', '/api/admin/system/settings', { settings: { BACKUP_RETENTION: null } }, founderToken)
  const survived = await request('GET', `/api/admin/logs?keyword=${marker}&limit=1&offset=${deepOffset}`, null, founderToken)
  assert(
    survived.payload.data.total === bulkCount,
    `写库往返后哨兵批次只剩 ${survived.payload.data.total} 条 — 检查 deleteRemovedRows 的 windowLimit 保护`
  )
  assert(survived.payload.data.items[0]?.detail === expectedDetail, '写库往返后窗口外的日志被改写了')

  console.log(
    `审计日志校验通过：登录成败均留痕、失败文案不泄露用户名是否存在、` +
      `操作日志按 offset 真分页（${bulkCount} 条里翻到第 ${deepOffset + 1} 条，且写库往返不清历史）`
  )
}

/**
 * 用户运营：软删除、即时下线、回收站、恢复、批量启停。
 *
 * 「停用即时生效」与「删除即时生效」是这一组的核心：过去两者都要等 7 天期的 token 自然过期。
 * 另一条必须守住的是唯一索引——软删除不释放用户名与邮箱，同名注册要收 409 而不是 500。
 */
async function verifyUserLifecycle(founderToken, suffix) {
  const username = 'smoke_life_' + suffix
  // 生命周期用例专用账号。
  const email = username + '@demo.local'
  // 该账号的邮箱。

  const created = await request(
    'POST',
    '/api/admin/users',
    { username, password: '123456', nickname: 'Life', email, role: 'user' },
    founderToken
  )
  const targetId = created.payload.data.id
  // 该账号的 ID。
  assert(targetId, '后台建号未返回用户 ID')

  const login = await request('POST', '/api/auth/login', { username, password: '123456' })
  const targetToken = login.payload.data.token
  // 该账号的令牌，用来探即时下线。
  assert(targetToken, '新建账号无法登录')
  await request('GET', '/api/user/profile', null, targetToken)

  // 停用：手上那枚未过期的令牌立刻失效，而不是等 7 天。
  await request('PUT', `/api/admin/users/${targetId}/status`, { status: 0 }, founderToken)
  await request('GET', '/api/user/profile', null, targetToken, [401])
  // 停用的账号登录回 403 且明说原因：它是管理员的处置结果，不该伪装成密码错误让人反复重试。
  // 已删除的账号则回 401「用户名或密码错误」，不透露这个名字曾经存在过。
  await request('POST', '/api/auth/login', { username, password: '123456' }, null, [403])
  await request('PUT', `/api/admin/users/${targetId}/status`, { status: 1 }, founderToken)
  const reLogin = await request('POST', '/api/auth/login', { username, password: '123456' })
  const liveToken = reLogin.payload.data.token
  // 恢复启用后的新令牌。

  // 批量启停：创始人与自己会被跳过而不是让整批失败。
  const batch = await request(
    'PUT',
    '/api/admin/users/batch/status',
    { ids: [targetId, 1], status: 0 },
    founderToken
  )
  assert(batch.payload.data.changed.length === 1, '批量禁用应只改动 1 个账号')
  assert(batch.payload.data.skipped.length === 1, '批量禁用应跳过创始人并说明原因')
  await request('PUT', '/api/admin/users/batch/status', { ids: [targetId], status: 1 }, founderToken)
  // ids 为空或 status 越界都要被拒。
  await request('PUT', '/api/admin/users/batch/status', { ids: [], status: 1 }, founderToken, [400])
  await request('PUT', '/api/admin/users/batch/status', { ids: [targetId], status: 2 }, founderToken, [400])

  // 软删除：列表里消失、令牌立即失效、登录不上。
  await request('DELETE', `/api/admin/users/${targetId}`, null, founderToken)
  const afterDelete = await request('GET', '/api/admin/users', null, founderToken)
  assert(!afterDelete.payload.data.some((item) => item.id === targetId), '已删除的账号仍出现在用户列表里')
  await request('GET', '/api/user/profile', null, liveToken, [401])
  await request('POST', '/api/auth/login', { username, password: '123456' }, null, [401])

  // 软删除不释放用户名与邮箱：同名注册/建号要拿到 409，而不是撞库层唯一索引冒出 500。
  const dupName = await request(
    'POST',
    '/api/admin/users',
    { username, password: '123456', role: 'user' },
    founderToken,
    [409]
  )
  assert(/回收站/.test(dupName.payload.message), '同名冲突的提示应指明账号在回收站里')
  await request('POST', '/api/auth/register', { username, password: '123456', email: 'other_' + email }, null, [409])
  await request('POST', '/api/auth/register', { username: username + '_x', password: '123456', email }, null, [409])

  // 回收站：查得到，且带着删除时间。
  const trash = await request('GET', '/api/admin/users/deleted', null, founderToken)
  const trashed = trash.payload.data.items.find((item) => item.id === targetId)
  // 回收站里的那条记录。
  assert(trashed, '回收站里查不到刚删除的账号')
  assert(trashed.deletedAt, '回收站记录缺少删除时间')

  // 恢复：回到列表里，密码照旧能登录。
  await request('POST', `/api/admin/users/${targetId}/restore`, null, founderToken)
  const afterRestore = await request('GET', '/api/admin/users', null, founderToken)
  const restored = afterRestore.payload.data.find((item) => item.id === targetId)
  // 恢复后的账号。
  assert(restored, '恢复后的账号未回到用户列表')
  assert(restored.email === email, '恢复后邮箱丢失')
  await request('POST', '/api/auth/login', { username, password: '123456' })
  // 恢复之后回收站里就不该还有它。
  const trashAfter = await request('GET', '/api/admin/users/deleted', null, founderToken)
  assert(!trashAfter.payload.data.items.some((item) => item.id === targetId), '恢复后账号仍留在回收站')

  // 创始人与自己都删不得。
  await request('DELETE', '/api/admin/users/1', null, founderToken, [400, 403])

  // 彻底删除只对回收站里的账号开放：在册账号直接调要 404。
  await request('DELETE', `/api/admin/users/${targetId}/purge`, null, founderToken, [404])
  await request('DELETE', `/api/admin/users/${targetId}`, null, founderToken)
  await request('DELETE', `/api/admin/users/${targetId}/purge`, null, founderToken)
  const trashFinal = await request('GET', '/api/admin/users/deleted', null, founderToken)
  assert(!trashFinal.payload.data.items.some((item) => item.id === targetId), '彻底删除后回收站里仍有该账号')
  // 名额腾出来了：同名同邮箱可以重新建号。
  const reborn = await request(
    'POST',
    '/api/admin/users',
    { username, password: '123456', email, role: 'user' },
    founderToken
  )
  assert(reborn.payload.data.id !== targetId, '彻底删除后重建的账号复用了旧 ID')
  // 上一行只是必要条件。真正要守住的是：前任的审计轨迹不能落到新账号名下——
  // purge 刻意留着日志，一旦 ID 被回收，操作日志的 LEFT JOIN users 就会把前任做过的事
  // 全部署上新人的名字，而这在界面上完全看不出异常。
  const rebornId = reborn.payload.data.id
  // 重建后的账号 ID。
  const inherited = await request('GET', `/api/admin/logs?userId=${rebornId}&limit=5`, null, founderToken)
  assert(inherited.payload.data.total === 0, '重建的账号继承了已彻底删除账号的操作日志')
  const inheritedLogins = await request(
    'GET',
    `/api/admin/login-logs?userId=${rebornId}&limit=5`,
    null,
    founderToken
  )
  assert(inheritedLogins.payload.data.total === 0, '重建的账号继承了已彻底删除账号的登录日志')

  console.log('用户运营校验通过：停用/删除即时下线、软删除占位报 409、回收站可恢复、彻底删除后 ID 不回收')
}

/** 用户 CSV 导出：内容是 CSV 而不是 JSON 信封，且带 BOM 供 Excel 正确识别中文。 */
async function verifyUserExport(founderToken) {
  const response = await fetch(baseUrl + '/api/admin/users/export', {
    headers: { Authorization: 'Bearer ' + founderToken }
  })
  // 导出响应。
  assert(response.ok, `导出用户 CSV 失败：${response.status}`)
  assert(/text\/csv/.test(response.headers.get('content-type') || ''), '导出响应的 Content-Type 不是 text/csv')
  assert(/attachment/.test(response.headers.get('content-disposition') || ''), '导出响应缺少 attachment 处置头')
  // BOM 只能验字节：Response.text() 按 WHATWG 的 UTF-8 解码算法会把开头那个 BOM 吃掉，
  // 解出来的字符串里永远看不到它——拿 charCodeAt 去判，服务端发没发都是同一个结果。
  const buffer = Buffer.from(await response.arrayBuffer())
  // CSV 原始字节。
  assert(
    buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf,
    'CSV 缺少 BOM，Excel 打开会把中文列显示成乱码'
  )
  const text = buffer.toString('utf8')
  // CSV 正文。
  assert(text.includes('用户名'), 'CSV 缺少表头')
  assert(text.split('\r\n').length > 1, 'CSV 只有表头，没有数据行')
  // 未登录不给导出：这份文件含全部账号的邮箱。
  const anonymous = await fetch(baseUrl + '/api/admin/users/export')
  assert(anonymous.status === 401, '未登录也能导出用户 CSV')
  console.log('用户导出校验通过：CSV 带 BOM 与附件头、未登录被拒')
}

/**
 * 服务端子进程的启动环境。
 *
 * 抽成常量是因为还原用例要重启一次，两次的环境必须一模一样——尤其是 DATA_DIR 与
 * DB_SQLITE_FILE，差一个变量就是在另一套数据上做断言了。
 */
const serverEnv = {
  ...process.env,
  PORT: String(port),
  DB_CONNECT_RETRIES: '3',
  JWT_SECRET: 'smoke_secret',
  DB_SQLITE_FILE: smokeSqliteFile,
  // 备份落在 <DATA_DIR>/backups 下，隔到冒烟目录里，别去动本机开发时留的备份。
  DATA_DIR: smokeDataDir,
  // 显式固定为开发模式，避免外部 shell 的 NODE_ENV 影响断言结果。
  NODE_ENV: 'development',
  // 刻意清空 SMTP：开发模式下服务端会把注册验证码打到控制台，冒烟不给真实邮箱发信。
  SMTP_HOST: '',
  SMTP_USERNAME: '',
  SMTP_USER: '',
  SMTP_PASSWORD: '',
  // 显式钉住：配置写入用例要断言撤销覆盖后回落到环境变量的这个值。
  IMAGE_BED_URL: smokeImageBedUrl,
  // 破窗开关必须确保是关的：打开时库内覆盖全部失效，写入用例会整片红掉。
  SYSTEM_SETTINGS_DISABLED: '',
  // 创始人播种参数必须钉死，不能继承本机的 server/.env.development：
  // 那里的 ADMIN_USERNAME / ADMIN_PASSWORD 是开发者自己的口令，
  // 而 verifyFounderInvariants 是拿 admin / admin123456 去登录的。
  // 留空 ADMIN_PASSWORD 才会走「非生产环境固定弱口令 admin123456」这条分支。
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: '',
  ADMIN_EMAIL: '',
  ADMIN_SEED_ENABLED: 'true',
  CORS_ORIGINS: [allowedOrigin, allowedOriginSecond, allowedOriginSecondWww].join(','),
  // 限流总开关必须确保是关着的（即不禁用限流）：本机的 server/.env.development 常年开着
  // RATE_LIMIT_DISABLED=true 方便压测，而下面的用例要的就是撞到 429，
  // 不显式钉死这一项，限流断言会在开发者机器上静默失效、只在 CI 上红。
  RATE_LIMIT_DISABLED: '',
  RATE_LIMIT_WINDOW_MS: String(rateLimitWindowMs),
  AUTH_RATE_LIMIT_MAX: String(authRateLimitMax),
  API_RATE_LIMIT_MAX: '5000'
}

let child = null
// 当前服务端子进程。还原用例要重启，所以它不能是 run() 里的一个 const。

/** 起一个服务端子进程；输出继续往 serverOutput 里累积，重启之后还查得到上一轮。 */
function startServer() {
  const started = spawn(process.execPath, ['server/dist/main.js'], {
    cwd: process.cwd(),
    env: serverEnv,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 新起的子进程。

  started.stdout.on('data', (chunk) => {
    serverOutput += chunk.toString()
    process.stdout.write('[server] ' + chunk.toString())
  })
  started.stderr.on('data', (chunk) => {
    serverOutput += chunk.toString()
    process.stderr.write('[server] ' + chunk.toString())
  })

  child = started
  return started
}

/** 停掉当前子进程，并等到端口真的不再应答。 */
async function stopServer() {
  const running = child
  // 待停的进程。
  if (!running) return
  child = null

  if (process.platform === 'win32' && running.pid) {
    spawnSync('taskkill', ['/PID', String(running.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    running.kill('SIGKILL')
  }
  // 松掉句柄：不 unref 的话主进程会被这个已经死掉的子进程拖住不退出。
  running.unref()

  // 等它真的走干净再返回。
  //
  // 不等的话，还原用例会在旧进程还攥着库文件句柄时就让它松手去 rename——Windows 上会直接
  // 报 EBUSY，而那个报错看起来像「还原功能坏了」，实际只是进程还没死透。
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(baseUrl + '/api/health/db')
    } catch {
      return
    }
    await delay(125)
  }
}

/**
 * 重启服务并返回**这一次启动**打出来的日志。
 *
 * 返回新增的那一段而不是全量：还原的断言要在启动日志里找「已应用」，
 * 拿全量的话，上一轮跑过的痕迹会让断言永远为真。
 */
async function restartServer() {
  await stopServer()
  const from = serverOutput.length
  // 重启前日志的长度，用来切出这一次启动的输出。
  startServer()
  await waitForServer()
  return serverOutput.slice(from)
}

async function run() {
  await selectPort(port)
  await resetSmokeDatabase()

  startServer()

  try {
    await waitForServer()
    const suffix = String(Date.now())
    // Unique test suffix.
    const userA = 'smoke_a_' + suffix
    // First smoke user.
    const userB = 'smoke_b_' + suffix
    // Second smoke user.
    const emailA = userA + '@demo.local'
    // First smoke email.
    const emailB = userB + '@demo.local'
    // Second smoke email.

    const registerA = await registerWithEmailCode({ username: userA, password: '123456', nickname: 'A', email: emailA, avatar: 'https://example.com/a.png' })
    // 注册阶段不接受自定义头像：留空由客户端渲染默认占位头像。
    assert(!registerA.payload.data.avatar, 'register must not accept a client-supplied avatar')
    const loginTokenA = await request('POST', '/api/auth/login', { username: userA, password: '123456' })
    const tokenA = loginTokenA.payload.data.token
    assert(tokenA, 'login after register A did not return token')
    await request('GET', '/api/user/profile', null, 'invalid.jwt.token', [401])

    const duplicateEmail = await request('POST', '/api/auth/register', { username: userB + '_duplicate', password: '123456', email: emailA }, null, [409])
    assert(duplicateEmail.status === 409, 'duplicate email did not fail')

    const registerB = await registerWithEmailCode({ username: userB, password: '123456', nickname: 'B', email: emailB })
    const loginTokenB = await request('POST', '/api/auth/login', { username: userB, password: '123456' })
    const tokenB = loginTokenB.payload.data.token
    assert(tokenB, 'login after register B did not return token')
    const idA = registerA.payload.data.id
    // 第一个冒烟用户的 ID。
    const idB = registerB.payload.data.id
    // 第二个冒烟用户的 ID。
    assert(idA && idB, '注册响应未返回用户 ID')

    const loginA = await request('POST', '/api/auth/login', { username: userA, password: '123456' })
    assert(loginA.payload.data.token, 'login A did not return token')

    const nextEmailA = userA + '.next@demo.local'
    // Updated first user email.
    const profileA = await request('PUT', '/api/user/profile', { nickname: 'A2', email: nextEmailA, avatar: 'https://example.com/a2.png' }, tokenA)
    assert(profileA.payload.data.email === nextEmailA, 'profile email update failed')
    assert(profileA.payload.data.avatar === 'https://example.com/a2.png', 'profile avatar update failed')

    // 头像地址在没改动时必须逐次稳定。
    // 客户端每次打开个人中心都会重拉一次资料，并靠「头像地址变没变」决定要不要换图；
    // 这里只要有一次抖动（比如给地址加个时间戳），客户端就会判定换了头像并重下重绘。
    const reread1 = await request('GET', '/api/user/profile', null, tokenA)
    // 第一次重读。
    const reread2 = await request('GET', '/api/user/profile', null, tokenA)
    // 第二次重读。
    assert(
      reread1.payload.data.avatar === 'https://example.com/a2.png'
      && reread2.payload.data.avatar === reread1.payload.data.avatar,
      '未改动时头像地址必须逐次一致，实际：' + reread1.payload.data.avatar + ' / ' + reread2.payload.data.avatar
    )
    // 换了头像则必须反映出来，否则客户端永远看不到新头像。
    const changedAvatar = await request('PUT', '/api/user/profile', { avatar: 'https://example.com/a3.png' }, tokenA)
    // 换头像后的资料。
    assert(changedAvatar.payload.data.avatar === 'https://example.com/a3.png', '换头像后地址必须更新')
    await request('PUT', '/api/user/profile', { avatar: 'https://example.com/a2.png' }, tokenA)

    await request('PUT', '/api/user/profile', { nickname: 'A3', email: emailB }, tokenA, [409])

    // 自助改资料的校验口径必须与管理员那条（PUT /api/admin/users/:id）一致：
    // 两条路能写同一批字段，宽的那条就是实际生效的下限。
    await request('PUT', '/api/user/profile', { email: 'not-an-email' }, tokenA, [400])
    await request('PUT', '/api/user/profile', { nickname: 'x'.repeat(51) }, tokenA, [400])
    // 邮箱查重要按归一化后的值比，否则改成大写就能绕过唯一性。
    await request('PUT', '/api/user/profile', { email: emailB.toUpperCase() }, tokenA, [409])
    // 头像可以清空；User.avatar 不接受 null，服务端要把它落成 undefined 而不是原样写进去。
    const clearedAvatar = await request('PUT', '/api/user/profile', { avatar: '' }, tokenA)
    assert(!clearedAvatar.payload.data.avatar, '头像未被清空')
    const restoredAvatar = await request('PUT', '/api/user/profile', { avatar: 'https://example.com/a3.png' }, tokenA)
    assert(restoredAvatar.payload.data.avatar === 'https://example.com/a3.png', '头像未被写回')
    assert(restoredAvatar.payload.data.email === nextEmailA, '只传头像时邮箱被顺带改掉了')

    // 空密码绝不能通过：原来这里会把空串 bcrypt 一遍，账号当场变成谁都登不进去的僵尸号。
    await request('PUT', '/api/user/password', { oldPassword: '123456', newPassword: '' }, tokenA, [400])
    await request('PUT', '/api/user/password', { oldPassword: '123456', newPassword: '123' }, tokenA, [400])
    // 被拒之后原密码必须还能用，说明那几次尝试确实没写库。
    await request('POST', '/api/auth/login', { username: userA, password: '123456' })

    await request('PUT', '/api/user/password', { oldPassword: 'bad', newPassword: 'abcdef' }, tokenA, [400])
    await request('PUT', '/api/user/password', { oldPassword: '123456', newPassword: 'abcdef' }, tokenA)
    await request('POST', '/api/auth/login', { username: userA, password: 'abcdef' })

    const pluginsA = await request('GET', '/api/plugins?keyword=encode', null, tokenA)
    assert(pluginsA.payload.data.some((item) => item.code === 'encoding_assistant'), 'builtin plugin missing')
    const localPluginCode = 'smoke_plugin_' + suffix
    // Local smoke plugin code.
    const localPlugin = await request('POST', '/api/plugins', { name: 'Smoke Plugin', code: localPluginCode, description: 'Smoke plugin', keywords: ['smoke'], pluginType: 'builtin', permissions: ['clipboard:read'] }, tokenA)
    assert(localPlugin.payload.data.pluginType !== 'builtin', 'user-created plugin escalated to builtin')
    const userPluginsA = await request('GET', '/api/user/plugins', null, tokenA)
    assert(userPluginsA.payload.data.some((item) => item.code === localPlugin.payload.data.code), 'local plugin missing for user A')
    const userPluginsB = await request('GET', '/api/user/plugins', null, tokenB)
    assert(!userPluginsB.payload.data.some((item) => item.code === localPlugin.payload.data.code), 'local plugin leaked to user B')
    await request('POST', '/api/plugins/' + localPlugin.payload.data.id + '/settings', { settings: [{ key: 'auto_copy', value: 'true', type: 'boolean' }] }, tokenA)
    await request('POST', '/api/user/plugins/' + localPlugin.payload.data.id + '/disable', null, tokenA)
    await request('POST', '/api/user/plugins/' + localPlugin.payload.data.id + '/enable', null, tokenA)

    const search = await request('GET', '/api/search?keyword=smoke', null, tokenA)
    assert(search.payload.data.length > 0, 'search returned no smoke results')
    const logs = await request('GET', '/api/logs', null, tokenA)
    assert(logs.payload.data.length > 0, 'logs are empty')

    const founderToken = await verifyFounderInvariants(idA, tokenA, idB, tokenB)
    await verifySqliteManagement(founderToken, tokenA)
    await verifySystemInfo(founderToken)
    await verifyMaintenanceSettings(founderToken)
    await verifyDonationSettings(founderToken)
    // 紧跟在打赏用例之后：它会把 B 临时提成管理员再回收，中间不能夹别的用例。
    await verifyDonationFounderOnly(founderToken, idB, tokenB)
    // 同样借用 B：这一组也要临时提权再收回，和上一条不能并行。
    await verifySettingGroupPermissions(founderToken, idB, tokenB)
    await verifyBackups(founderToken)
    await verifyUserLifecycle(founderToken, suffix)
    await verifyUserExport(founderToken)
    // 排在生命周期之后：那一组会制造成功与失败两种登录记录，正好给这里当样本。
    await verifyAuditLogs(founderToken, userA)
    await verifySecurityHeaders()
    await verifyCorsAllowlist()
    // 限流校验会打满认证配额，必须排在所有需要登录的用例之后。
    await verifyAuthRateLimit()
    // 还原要重启服务、并把库退回备份那一刻，必须排在最后：跑在它后面的用例会莫名其妙地失败。
    await verifyRestore(founderToken, tokenB, idB)

    console.log('smoke-server: ok')
  } finally {
    await stopServer()
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})



