import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 dotenv（pnpm workspace 不会提升到仓库根）。
const dotenv = require('dotenv')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

const smokeSqliteFile = join(process.cwd(), 'data', 'atoolbox-smoke.db')
// SQLite 冒烟库文件，与真实库隔离。

let port = Number(process.env.SMOKE_PORT || 3911)
// Smoke server port（Windows 上 WinNAT 会保留成片端口，运行时自动改选可用的）。
let baseUrl = 'http://127.0.0.1:' + port
// Smoke server base URL.
const timeoutMs = 30000
// Server startup timeout.
const allowedOrigin = 'http://localhost:5173'
// 冒烟测试中配置的唯一跨域白名单来源。
const authRateLimitMax = 20
// 冒烟测试中认证接口的单 IP 配额：要高于主流程用掉的认证请求数，又低到能快速打满。
const rateLimitWindowMs = 600000
// 限流窗口拉长到 10 分钟：每次登录都要全量读库，探测本身耗时可观，
// 用默认的 60 秒窗口会在打满前先跨窗重置，计数清零，断言随机失败。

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
 */
async function verifyCorsAllowlist() {
  const allowed = await fetch(baseUrl + '/api/health/db', { headers: { Origin: allowedOrigin } })
  // 白名单来源的响应。
  assert(allowed.headers.get('access-control-allow-origin') === allowedOrigin, 'allowed origin was not echoed back')

  const blocked = await fetch(baseUrl + '/api/health/db', { headers: { Origin: 'https://evil.example' } })
  // 白名单外来源的响应。
  assert(!blocked.headers.get('access-control-allow-origin'), 'unlisted origin must not receive CORS approval')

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

async function run() {
  await selectPort(port)
  await resetSmokeDatabase()

  const child = spawn(process.execPath, ['server/dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      DB_CONNECT_RETRIES: '3',
      JWT_SECRET: 'smoke_secret',
      DB_SQLITE_FILE: smokeSqliteFile,
      // 显式固定为开发模式，避免外部 shell 的 NODE_ENV 影响断言结果。
      NODE_ENV: 'development',
      // 刻意清空 SMTP：开发模式下服务端会把注册验证码打到控制台，冒烟不给真实邮箱发信。
      SMTP_HOST: '',
      SMTP_USERNAME: '',
      SMTP_USER: '',
      SMTP_PASSWORD: '',
      CORS_ORIGINS: allowedOrigin,
      RATE_LIMIT_WINDOW_MS: String(rateLimitWindowMs),
      AUTH_RATE_LIMIT_MAX: String(authRateLimitMax),
      API_RATE_LIMIT_MAX: '5000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // Server child process.

  child.stdout.on('data', (chunk) => {
    serverOutput += chunk.toString()
    process.stdout.write('[server] ' + chunk.toString())
  })
  child.stderr.on('data', (chunk) => {
    serverOutput += chunk.toString()
    process.stderr.write('[server] ' + chunk.toString())
  })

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

    await registerWithEmailCode({ username: userB, password: '123456', nickname: 'B', email: emailB })
    const loginTokenB = await request('POST', '/api/auth/login', { username: userB, password: '123456' })
    const tokenB = loginTokenB.payload.data.token
    assert(tokenB, 'login after register B did not return token')

    const loginA = await request('POST', '/api/auth/login', { username: userA, password: '123456' })
    assert(loginA.payload.data.token, 'login A did not return token')

    const nextEmailA = userA + '.next@demo.local'
    // Updated first user email.
    const profileA = await request('PUT', '/api/user/profile', { nickname: 'A2', email: nextEmailA, avatar: 'https://example.com/a2.png' }, tokenA)
    assert(profileA.payload.data.email === nextEmailA, 'profile email update failed')
    assert(profileA.payload.data.avatar === 'https://example.com/a2.png', 'profile avatar update failed')

    await request('PUT', '/api/user/profile', { nickname: 'A3', email: emailB }, tokenA, [409])
    await request('PUT', '/api/user/password', { oldPassword: 'bad', newPassword: 'abcdef' }, tokenA, [400])
    await request('PUT', '/api/user/password', { oldPassword: '123456', newPassword: 'abcdef' }, tokenA)
    await request('POST', '/api/auth/login', { username: userA, password: 'abcdef' })

    const createdLink = await request('POST', '/api/quick-links', { title: 'Smoke Link', url: 'https://example.com/smoke', keywords: 'smoke,link', category: 'Test' }, tokenA)
    const linkId = createdLink.payload.data.id
    // Created quick link id.
    const linksA = await request('GET', '/api/quick-links?keyword=smoke', null, tokenA)
    assert(linksA.payload.data.some((item) => item.id === linkId), 'quick link search did not include created link')
    const linksB = await request('GET', '/api/quick-links?keyword=smoke', null, tokenB)
    assert(!linksB.payload.data.some((item) => item.id === linkId), 'quick link leaked to user B')
    await request('POST', '/api/quick-links/' + linkId + '/open', null, tokenA)
    const openedLinks = await request('GET', '/api/quick-links?keyword=smoke', null, tokenA)
    assert(openedLinks.payload.data.find((item) => item.id === linkId).openCount === 1, 'quick link open count failed')

    const createdClipboard = await request('POST', '/api/clipboard', { contentType: 'text', content: 'smoke clipboard text', sourceApp: 'smoke' }, tokenA)
    const clipboardId = createdClipboard.payload.data.id
    // Created clipboard id.
    await request('POST', '/api/clipboard', { contentType: 'text', content: 'password=secret-token', sourceApp: 'smoke' }, tokenA, [400])
    await request('POST', '/api/clipboard/' + clipboardId + '/favorite', null, tokenA)
    const clipboardA = await request('GET', '/api/clipboard?keyword=clipboard', null, tokenA)
    assert(clipboardA.payload.data.some((item) => item.id === clipboardId), 'clipboard search missing item')
    const clipboardB = await request('GET', '/api/clipboard?keyword=clipboard', null, tokenB)
    assert(!clipboardB.payload.data.some((item) => item.id === clipboardId), 'clipboard leaked to user B')

    const command = await request('POST', '/api/commands', { commandName: 'Smoke Command', commandKey: 'smoke', commandType: 'open_url', commandValue: 'https://example.com/cmd' }, tokenA)
    const commandId = command.payload.data.id
    // Created command id.
    await request('POST', '/api/commands/' + commandId + '/run', null, tokenA)
    const commandsA = await request('GET', '/api/commands', null, tokenA)
    assert(commandsA.payload.data.find((item) => item.id === commandId).runCount === 1, 'command run count failed')
    const scriptCommand = await request('POST', '/api/commands', { commandName: 'Script Command', commandKey: 'script', commandType: 'script', commandValue: 'echo unsafe' }, tokenA)
    await request('POST', '/api/commands/' + scriptCommand.payload.data.id + '/run', null, tokenA, [403])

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
    const history = await request('GET', '/api/search-history', null, tokenA)
    assert(history.payload.data.some((item) => item.keyword === 'smoke'), 'search history missing smoke keyword')
    const logs = await request('GET', '/api/logs', null, tokenA)
    assert(logs.payload.data.length > 0, 'logs are empty')

    await verifySecurityHeaders()
    await verifyCorsAllowlist()
    await verifyAuthRateLimit()

    console.log('smoke-server: ok')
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



