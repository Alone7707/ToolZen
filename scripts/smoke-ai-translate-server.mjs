/**
 * AI 翻译服务端的端到端校验：真起一个服务端进程，前面挡一个**假上游**。
 *
 * 验的是这个功能最要紧的一条：**密钥与地址只在服务端**。
 * 所以这里不满足于「接口能返回」，而是逐个字面量去搜——
 * 配置响应里搜不到密钥与上游地址，流式响应里也搜不到，而上游那一侧**确实收到了**那把密钥。
 * 假上游把收到的 Authorization 记下来，正是为了这条对称断言：客户端拿不到，上游拿得到。
 *
 * 附带把签名链路整条走通（票据 → 签名 → 校验 → 转发），
 * 它是这次新写的代码里最容易写错的一段：签名算法与客户端必须逐字节一致。
 *
 * 跑法：pnpm run smoke:ai-translate-server
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

const smokeDbFile = join(process.cwd(), 'data', 'toolzen-smoke-ai-translate.db')
// 校验专用库，与真实库、其它冒烟库都隔开。
const smokeDataDir = join(process.cwd(), 'data', 'smoke-ai-translate')
// 校验专用数据目录。
const translateApiKey = 'sentinel-secret-must-not-leak-9f3a'
// 哨兵密钥：它出现在任何客户端可见的地方都算泄露。字面量必须足够独特，才好全量搜索；
// 注意别和下面的模型名共用前缀，否则「搜密钥片段」会命中模型名，变成一条假的泄露告警。
const translateModel = 'smoke-translate-model'
// 由后台配置决定的模型名；客户端不能指定它，只能从配置里读到。

/** 断言。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 探测端口能否绑定。 */
async function canListen(candidate) {
  return new Promise((resolve) => {
    const tester = createServer()
    tester.once('error', () => resolve(false))
    tester.once('listening', () => tester.close(() => resolve(true)))
    tester.listen(candidate)
  })
}

/** 从首选端口起向上找一个可用端口。 */
async function selectPort(preferred) {
  for (let candidate = preferred; candidate < preferred + 200; candidate += 1) {
    if (await canListen(candidate)) return candidate
  }
  throw new Error('找不到可用端口')
}

/** 假上游：按 OpenAI 兼容的 SSE 形状回一段固定译文，并记下收到的请求头。 */
function startFakeUpstream(port) {
  const received = []
  // 收到的请求快照。
  let failWithModelError = false
  // 置真时下一次请求回一个**带模型名**的错误：用来验服务端会把它遮蔽掉。
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk.toString()
    })
    request.on('end', () => {
      received.push({ url: request.url, authorization: request.headers.authorization || '', body })
      if (failWithModelError) {
        // 上游的报错最爱带上模型名，这正是需要遮蔽的形状。
        response.writeHead(400, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ error: { message: `The model \`${translateModel}\` does not exist` } }))
        return
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      // 分三块吐，好验证服务端是逐块转发而不是攒完再发。
      for (const piece of ['假', '译', '文']) {
        response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n')
      }
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () =>
      resolve({ server, received, setModelError: (value) => { failWithModelError = value } })
    )
  )
}

const port = await selectPort(Number(process.env.SMOKE_PORT || 3981))
const baseUrl = 'http://127.0.0.1:' + port
// 被测服务端地址。
const upstreamPort = await selectPort(port + 1)
// 假上游端口。
const upstreamBase = `http://127.0.0.1:${upstreamPort}/api/paas/v4`

let child = null
let serverOutput = ''

async function request(method, path, body, token, expectedStatuses = [200], extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders }
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(baseUrl + path, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body)
  })
  const text = await response.text()
  // 响应正文。
  assert(
    expectedStatuses.includes(response.status),
    `${method} ${path} 期望 ${expectedStatuses.join('/')}，实际 ${response.status}：${text.slice(0, 300)}`
  )
  return { status: response.status, text, payload: text ? JSON.parse(text) : null }
}

async function waitForServer() {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(baseUrl + '/api/health/db')
      if (response.ok) return
    } catch {
      /* 还没起来，继续等 */
    }
    await delay(400)
  }
  throw new Error('服务端没能在 30 秒内就绪')
}

function startServer() {
  child = spawn(process.execPath, ['server/dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      DB_CONNECT_RETRIES: '3',
      JWT_SECRET: 'smoke_secret',
      DB_SQLITE_FILE: smokeDbFile,
      DATA_DIR: smokeDataDir,
      NODE_ENV: 'development',
      SMTP_HOST: '',
      SMTP_USERNAME: '',
      SMTP_USER: '',
      SMTP_PASSWORD: '',
      RATE_LIMIT_DISABLED: '',
      API_RATE_LIMIT_MAX: '5000',
      ADMIN_SEED_ENABLED: 'true',
      ADMIN_PASSWORD: '',
      // 后台登录的滑块验证码默认是开的；本用例要登后台读配置项，与验证码本身无关，显式关掉。
      LOGIN_CAPTCHA_ENABLED: 'false',
      // 这一组就是被测的配置：地址指向假上游，密钥用哨兵值。
      AI_TRANSLATE_ENABLED: 'true',
      AI_TRANSLATE_BASE_URL: upstreamBase,
      AI_TRANSLATE_API_KEY: translateApiKey,
      AI_TRANSLATE_MODEL: translateModel
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', (chunk) => {
    serverOutput += chunk.toString()
    process.stdout.write('[server] ' + chunk.toString())
  })
  child.stderr.on('data', (chunk) => {
    serverOutput += chunk.toString()
    process.stderr.write('[server] ' + chunk.toString())
  })
}

async function stopServer() {
  const running = child
  if (!running) return
  child = null
  if (process.platform === 'win32' && running.pid) {
    spawnSync('taskkill', ['/PID', String(running.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    running.kill('SIGKILL')
  }
  running.unref()
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(baseUrl + '/api/health/db')
    } catch {
      return
    }
    await delay(125)
  }
}

/** 走完整注册流程：冒烟环境没配 SMTP，验证码会打到子进程输出里。 */
async function registerWithEmailCode(payload) {
  const marker = payload.email + ' -> '
  // 日志里验证码的前缀。
  await request('POST', '/api/auth/email-code', { email: payload.email })
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const index = serverOutput.lastIndexOf(marker)
    const matched = index >= 0 ? serverOutput.slice(index + marker.length).match(/^\d{6}/) : null
    if (matched) return await request('POST', '/api/auth/register', { ...payload, emailCode: matched[0] })
    await delay(100)
  }
  throw new Error('没能从服务端日志里取到 ' + payload.email + ' 的注册验证码')
}

/** 按客户端主进程那套算法签名一次请求。 */
function signRequest(signKey, payload) {
  const body = JSON.stringify(payload)
  // 请求体（必须是紧凑 JSON，两端摘要才对得上）。
  const timestamp = String(Date.now())
  // 请求时间戳。
  const nonce = randomUUID()
  // 一次性请求标识。
  const bodyHash = createHash('sha256').update(body).digest('hex')
  // 请求体摘要。
  const signature = createHmac('sha256', signKey).update(`${timestamp}.${nonce}.${bodyHash}`).digest('hex')
  // 请求签名。
  return {
    body,
    headers: {
      'x-ai-ticket': '',
      // 票据由调用方补上。
      'x-ai-timestamp': timestamp,
      'x-ai-nonce': nonce,
      'x-ai-body-hash': bodyHash,
      'x-ai-signature': signature
    }
  }
}

/** 带签名发一次翻译请求，返回原始响应。 */
async function signedTranslateRequest(ticket, signKey, payload, expectedStatuses = [200]) {
  const signed = signRequest(signKey, payload)
  const response = await fetch(baseUrl + '/api/user/ai-translate/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...signed.headers, 'x-ai-ticket': ticket },
    body: signed.body
  })
  // 原始响应，调用方要看流式正文。
  const text = await response.text()
  // 响应正文。
  assert(
    expectedStatuses.includes(response.status),
    `翻译流期望 ${expectedStatuses.join('/')}，实际 ${response.status}：${text.slice(0, 300)}`
  )
  return { status: response.status, text }
}

async function run() {
  // 干净的库与数据目录。
  for (const suffix of ['', '-wal', '-shm']) rmSync(smokeDbFile + suffix, { force: true })
  rmSync(smokeDataDir, { recursive: true, force: true })

  const upstream = await startFakeUpstream(upstreamPort)
  // 假上游及其收到的请求清单。
  startServer()

  try {
    await waitForServer()

    // ---- 1. 未登录：配置接口拒绝 ----
    await request('GET', '/api/user/ai-translate/config', null, null, [401])
    console.log('✓ 未登录读配置被拒')

    // ---- 2. 注册一个普通账号（注册不返回令牌，登录另取） ----
    const username = 'smoke_translate_' + Date.now()
    await registerWithEmailCode({ username, password: '123456', nickname: '翻译冒烟', email: username + '@example.com' })
    const login = await request('POST', '/api/auth/login', { username, password: '123456' })
    const token = login.payload.data.token
    // 登录令牌。
    assert(token, '登录没有返回令牌')
    console.log('✓ 注册并登录成功')

    // ---- 3. 配置接口：给模型与额度，不给地址与密钥 ----
    const configResponse = await request('GET', '/api/user/ai-translate/config', null, token)
    const config = configResponse.payload.data
    console.log('配置响应：', JSON.stringify(config))
    assert(config.enabled === true, '翻译服务应当是开启的，实际 ' + JSON.stringify(config))
    assert(config.quota && typeof config.quota.remaining === 'number', '应当下发翻译额度快照')
    assert(config.ticket && config.signKey && config.expiresAt > Date.now(), '应当下发票据与签名密钥')
    // 最关键的一组：客户端可见的响应里不能出现上游地址、密钥，**也不能出现模型名**——
    // 用的是哪个模型属于服务端内部决定，用户不该知道，抓包也不该抓到。
    assert(configResponse.text.indexOf(translateApiKey) < 0, '配置响应里泄露了上游密钥')
    assert(configResponse.text.indexOf(upstreamBase) < 0, '配置响应里泄露了上游地址')
    assert(configResponse.text.indexOf(translateApiKey.slice(0, 16)) < 0, '配置响应里泄露了密钥片段')
    assert(config.model === undefined, '配置响应里不该有模型名字段，实际 ' + JSON.stringify(config.model))
    assert(configResponse.text.indexOf(translateModel) < 0, '配置响应里泄露了模型名')
    // 下发的键就是这些，多一个都要问一句「为什么客户端需要它」。
    assert(
      JSON.stringify(Object.keys(config).sort()) === JSON.stringify(['enabled', 'expiresAt', 'quota', 'reason', 'signKey', 'ticket']),
      '配置响应的字段集合变了，请确认新字段不泄露上游信息：' + JSON.stringify(Object.keys(config))
    )
    console.log('✓ 配置里没有上游地址、密钥与模型名，只有开关、额度与票据')

    // ---- 4. 无签名 / 错签名：一律拒 ----
    await fetch(baseUrl + '/api/user/ai-translate/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] })
    }).then((response) => assert(response.status === 401, '无签名应当 401，实际 ' + response.status))
    console.log('✓ 无签名请求被拒')

    // 只篡改签名，摘要与正文保持一致：摘要不符会先被 400 拦下，那样就验不到签名这一层了。
    const tamperBody = JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] })
    // 篡改用例的请求体。
    const tampered = await fetch(baseUrl + '/api/user/ai-translate/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ai-ticket': config.ticket,
        'x-ai-timestamp': String(Date.now()),
        'x-ai-nonce': randomUUID(),
        'x-ai-body-hash': createHash('sha256').update(tamperBody).digest('hex'),
        'x-ai-signature': 'deadbeef'
      },
      body: tamperBody
    })
    assert(tampered.status === 401, '错签名应当 401，实际 ' + tampered.status)
    console.log('✓ 错签名请求被拒')

    // 摘要不符单独验一次：它是签名之外的另一道闸，改动正文必须被拦。
    const wrongHash = await fetch(baseUrl + '/api/user/ai-translate/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ai-ticket': config.ticket,
        'x-ai-timestamp': String(Date.now()),
        'x-ai-nonce': randomUUID(),
        'x-ai-body-hash': createHash('sha256').update('{}').digest('hex'),
        'x-ai-signature': 'deadbeef'
      },
      body: tamperBody
    })
    assert(wrongHash.status === 400, '请求体摘要不符应当 400，实际 ' + wrongHash.status)
    console.log('✓ 请求体摘要不符被拒')

    // ---- 5. 消息不合法：签名字都对也不放过 ----
    await signedTranslateRequest(config.ticket, config.signKey, { messages: [] }, [400])
    await signedTranslateRequest(config.ticket, config.signKey, { messages: [{ role: 'tool', content: 'x' }] }, [400])
    console.log('✓ 空消息与 tool 角色被拒')

    // ---- 6. 正常翻译：正文是上游 SSE 原样透传，且不带任何服务端配置 ----
    const before = config.quota.remaining
    // 请求前的翻译额度。
    const streamed = await signedTranslateRequest(config.ticket, config.signKey, {
      messages: [
        { role: 'system', content: '你是翻译引擎' },
        { role: 'user', content: 'hello' }
      ],
      temperature: 0.3,
      maxTokens: 1024
    })
    console.log('流式响应：', JSON.stringify(streamed.text))
    // 三个字是分三块推来的，所以要逐块验；它们并没有连成「译文」这个子串。
    assert(
      ['假', '译', '文'].every((piece) => streamed.text.indexOf(piece) >= 0),
      '应当把上游的分块原样转发回来，实际 ' + JSON.stringify(streamed.text)
    )
    assert(streamed.text.indexOf('data: [DONE]') >= 0, '透传应当包含上游的结束标记')
    assert(streamed.text.indexOf(translateApiKey) < 0, '流式响应里泄露了上游密钥')

    // 上游那一侧确实收到了密钥与后台配的模型——与上一条对称：客户端看不到，上游看得到。
    assert(upstream.received.length === 1, '假上游应当收到恰好一次请求，实际 ' + upstream.received.length)
    const seen = upstream.received[0]
    console.log('上游收到：', JSON.stringify({ url: seen.url, model: JSON.parse(seen.body).model }))
    assert(seen.authorization === 'Bearer ' + translateApiKey, '上游应当收到用后台密钥签的 Authorization，实际 ' + JSON.stringify(seen.authorization))
    assert(seen.url === '/api/paas/v4/chat/completions', '服务端应当把 /chat/completions 补在基址后面，实际 ' + JSON.stringify(seen.url))
    const upstreamBody = JSON.parse(seen.body)
    // 上游收到的请求体。
    assert(upstreamBody.model === translateModel, '上游应当收到后台配置的模型名，实际 ' + JSON.stringify(upstreamBody.model))
    assert(upstreamBody.stream === true, '上游请求应当是流式的')
    assert(upstreamBody.messages.length === 2 && upstreamBody.messages[0].role === 'system', '系统提示词应当原样转给上游')
    assert(upstreamBody.temperature === 0.3 && upstreamBody.max_tokens === 1024, '采样参数应当透传')
    console.log('✓ 原文经服务端转发到上游，密钥与模型都来自服务端配置')

    // ---- 7. 额度扣减：只扣翻译这一档 ----
    const afterConfig = await request('GET', '/api/user/ai-translate/config', null, token)
    const after = afterConfig.payload.data.quota.remaining
    console.log('额度：', JSON.stringify({ before, after }))
    assert(after === before - 1, `成功翻译应当扣一次翻译额度（${before} → ${after}）`)
    // 翻译扣次数**不该动插件那一档**：两笔账分开，翻译跑得多不能把其它插件的次数吃掉。
    // 插件额度只在 /api/user/ai-chat/config 里下发（客户端走 ai:plugin-models），这里查它。
    const chatConfig = await request('GET', '/api/user/ai-chat/config', null, token)
    const pluginQuota = chatConfig.payload.data.pluginQuota
    // 插件那一档的今日额度。
    console.log('插件额度：', JSON.stringify(pluginQuota))
    assert(pluginQuota && pluginQuota.usedToday === 0, '翻译不该占用插件额度，实际 ' + JSON.stringify(pluginQuota))
    console.log('✓ 成功翻译只扣翻译额度，插件额度不受影响')

    // ---- 8. 上游报错里的模型名必须被遮蔽 ----
    // 上游最常把模型名写进错误详情（`The model xxx does not exist`），不遮蔽就白藏了。
    upstream.setModelError(true)
    const modelError = await signedTranslateRequest(config.ticket, config.signKey, {
      messages: [{ role: 'user', content: 'hello again' }]
    }, [502])
    console.log('上游报错：', JSON.stringify(modelError.text))
    assert(modelError.text.indexOf(translateModel) < 0, '错误详情里泄露了模型名：' + modelError.text)
    assert(modelError.text.indexOf('当前模型') >= 0, '模型名应当被替换成「当前模型」：' + modelError.text)
    console.log('✓ 上游报错里的模型名已遮蔽')

    // ---- 9. 上游故障：报错并且把额度退回去 ----
    upstream.server.close()
    const upstreamDown = await signedTranslateRequest(config.ticket, config.signKey, {
      messages: [{ role: 'user', content: 'hello once more' }]
    }, [502])
    assert(upstreamDown.text.indexOf(translateApiKey) < 0, '失败响应里泄露了上游密钥')
    const afterFailure = await request('GET', '/api/user/ai-translate/config', null, token)
    console.log('故障后额度：', JSON.stringify(afterFailure.payload.data.quota))
    assert(
      afterFailure.payload.data.quota.remaining === after,
      '上游失败不该扣额度（应当退回），实际 ' + JSON.stringify(afterFailure.payload.data.quota)
    )
    console.log('✓ 上游故障返回 502，且额度已退回')

    // ---- 10. 后台配置页拿得到这一组设置，且密钥项被脱敏 ----
    const adminLogin = await request('POST', '/api/admin/auth/login', { username: 'admin', password: 'admin123456' })
    const adminToken = adminLogin.payload.data.token
    // 创始人后台令牌。
    assert(adminToken, '创始人后台登录没有返回令牌')
    const systemResponse = await request('GET', '/api/admin/system', null, adminToken)
    const items = systemResponse.payload.data.settings.items
    // 全部配置项。
    const translateItems = items.filter((item) => item.group === 'aiTranslate')
    console.log('后台翻译设置：', JSON.stringify(translateItems.map((item) => ({ key: item.key, secret: Boolean(item.secret) }))))
    assert(
      ['AI_TRANSLATE_ENABLED', 'AI_TRANSLATE_BASE_URL', 'AI_TRANSLATE_API_KEY', 'AI_TRANSLATE_MODEL', 'AI_TRANSLATE_DAILY_FREE_LIMIT'].every((key) =>
        translateItems.some((item) => item.key === key)
      ),
      '后台设置里缺少翻译这一组，实际 ' + JSON.stringify(translateItems.map((item) => item.key))
    )
    const keyItem = translateItems.find((item) => item.key === 'AI_TRANSLATE_API_KEY')
    // 密钥那一项。
    assert(keyItem.secret === true, '翻译密钥项必须标成密钥（页面上掩码显示）')
    assert(keyItem.founderOnly === true, '翻译密钥项应当只对创始人可见')
    // 后台是全量明文，但脱敏的口径是「密钥项的值按环境变量来源说明回」——这里只断言它没把哨兵原值吐出来。
    assert(systemResponse.text.indexOf(translateApiKey) < 0, '后台配置接口回吐了密钥原值')
    console.log('✓ 后台能看到翻译这一组设置，密钥项已脱敏')

    // ---- 11. 按账号设置翻译次数（这次要加的核心能力） ----
    // 第 9 节把假上游关掉了，这一段要真的翻成功，所以先把它起回来（同一个端口，旧监听已释放）。
    const revived = await startFakeUpstream(upstreamPort)
    upstream.server = revived.server
    upstream.setModelError = revived.setModelError
    upstream.setModelError(false)
    // 上限按「当前已用 + 1」现算，而不是写死一个数：前面的用例里失败的那几次都把额度退回了，
    // 已用次数取决于它们各自成功与否，写死会让这条断言随别处改动飘。
    // 不传 page/pageSize 时，这个接口返回的是裸数组而不是 { items }（见 toPagedResponse）。
    const listUsers = async () => {
      const response = await request('GET', '/api/admin/users', null, adminToken)
      return Array.isArray(response.payload.data) ? response.payload.data : response.payload.data.items || []
    }
    const targetUser = await listUsers()
    // 后台用户列表。
    const userId = targetUser.find((item) => item.username === username)?.id
    // 刚注册那个账号的 ID。
    assert(userId, '后台用户列表里找不到刚注册的账号：' + JSON.stringify(targetUser.map((item) => item.username)))

    const beforeLimit = await request('GET', '/api/user/ai-translate/config', null, token)
    const usedBefore = beforeLimit.payload.data.quota.usedToday
    // 设限之前已经用掉的次数。
    const limit = usedBefore + 1
    // 只留一次余量。
    await request('PUT', '/api/admin/users/' + userId, { aiTranslateDailyLimit: limit }, adminToken)
    console.log(`✓ 后台给该账号设了 ${limit} 次/天（此前已用 ${usedBefore} 次）`)

    // 回读确认设置落库了（而不是「接口收下了但没存」）。
    const savedUser = (await listUsers()).find((item) => item.username === username)
    assert(savedUser.aiTranslateDailyLimit === limit, '账号上的翻译次数没落到库里，实际 ' + JSON.stringify(savedUser.aiTranslateDailyLimit))

    // 配置接口要按账号那一层算：上限 = 刚设的值，剩余 = 1。
    const limitedConfig = await request('GET', '/api/user/ai-translate/config', null, token)
    console.log('按账号设限后：', JSON.stringify(limitedConfig.payload.data.quota))
    assert(limitedConfig.payload.data.quota.dailyLimit === limit, '额度上限应当按账号那一层算，实际 ' + JSON.stringify(limitedConfig.payload.data.quota))
    assert(limitedConfig.payload.data.quota.remaining === 1, '只留一次余量时应当还剩 1 次，实际 ' + JSON.stringify(limitedConfig.payload.data.quota))

    // 用掉最后一次：这一次应当成功。
    const lastAllowed = await signedTranslateRequest(limitedConfig.payload.data.ticket, limitedConfig.payload.data.signKey, {
      messages: [{ role: 'user', content: 'last allowed call' }]
    })
    assert(lastAllowed.text.indexOf('假') >= 0, '额度内的最后一次应当放行')

    // 再来一次就该被挡下了。
    const exhausted = await signedTranslateRequest(limitedConfig.payload.data.ticket, limitedConfig.payload.data.signKey, {
      messages: [{ role: 'user', content: 'over the limit' }]
    }, [429])
    console.log('额度用尽：', JSON.stringify(exhausted.text.slice(0, 130)))
    assert(exhausted.text.indexOf('翻译次数已用完') >= 0, '超额时应当明说翻译次数用完，实际 ' + exhausted.text)
    // 文案必须点明不影响另两档，否则用户会以为对话或其它插件的次数也没了。
    assert(exhausted.text.indexOf('不受影响') >= 0, '超额文案应当说明另两档额度不受影响，实际 ' + exhausted.text)

    // 同一时刻插件额度仍然没被动过——证明翻译那几次都记在翻译自己的账上。
    const chatConfigAfter = await request('GET', '/api/user/ai-chat/config', null, token)
    assert(
      chatConfigAfter.payload.data.pluginQuota.usedToday === 0,
      '翻译用满都不该动插件额度，实际 ' + JSON.stringify(chatConfigAfter.payload.data.pluginQuota)
    )
    console.log('✓ 超额被 429 挡下，且插件额度始终未被占用')

    // 设成 -1 后立刻放行（不限量），证明这一层是「每次现读」而不是启动时缓存。
    await request('PUT', '/api/admin/users/' + userId, { aiTranslateDailyLimit: -1 }, adminToken)
    const unlimitedConfig = await request('GET', '/api/user/ai-translate/config', null, token)
    assert(unlimitedConfig.payload.data.quota.unlimited === true, '-1 应当表示不限量（账号层覆盖全局，而不是被全局收紧），实际 ' + JSON.stringify(unlimitedConfig.payload.data.quota))
    const unlimitedCall = await signedTranslateRequest(unlimitedConfig.payload.data.ticket, unlimitedConfig.payload.data.signKey, {
      messages: [{ role: 'user', content: 'unlimited now' }]
    })
    assert(unlimitedCall.text.indexOf('假') >= 0, '设为不限量后应当放行')
    console.log('✓ 改成 -1 后立刻不限量')

    // 账号层要能**放开**，不只是收紧：设成比全局默认（50）更大的数就该按大的来。
    await request('PUT', '/api/admin/users/' + userId, { aiTranslateDailyLimit: 200 }, adminToken)
    const raisedConfig = await request('GET', '/api/user/ai-translate/config', null, token)
    console.log('设成 200（大于全局 50）：', JSON.stringify(raisedConfig.payload.data.quota))
    assert(raisedConfig.payload.data.quota.dailyLimit === 200, '账号设得比全局大时应当按账号的来（覆盖而非取严），实际 ' + JSON.stringify(raisedConfig.payload.data.quota))
    console.log('✓ 账号层能放开到比全局默认更大的次数')

    // 传 null 是「清掉单独设定、交回全局默认」——与 0（一次都不给）是两码事。
    await request('PUT', '/api/admin/users/' + userId, { aiTranslateDailyLimit: null }, adminToken)
    const backToGlobal = await request('GET', '/api/user/ai-translate/config', null, token)
    console.log('清掉单独设定：', JSON.stringify(backToGlobal.payload.data.quota))
    assert(backToGlobal.payload.data.quota.dailyLimit === 50, '清掉后应当回落到全局默认 50，实际 ' + JSON.stringify(backToGlobal.payload.data.quota))
    console.log('✓ 清掉单独设定后回落全局默认')

    // 非法值要被挡下，且不能悄悄写进库。
    const badLimit = await request('PUT', '/api/admin/users/' + userId, { aiTranslateDailyLimit: -5 }, adminToken, [400])
    assert(badLimit.payload.message.indexOf('翻译每日次数') >= 0, '非法值应当点名是哪个字段，实际 ' + badLimit.payload.message)
    console.log('✓ 非法次数被拒')

    console.log('\nsmoke-ai-translate-server: ok')
  } finally {
    await stopServer()
    // 假上游可能已经被第 9 节关过、又被第 11 节起回来；这里再关一次（已关的会抛，忽略即可）。
    try {
      upstream.server.close()
    } catch {
      /* 已经关掉了 */
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error(error)
    await stopServer()
    process.exit(1)
  })
