/**
 * AI 生视频服务端的端到端校验：真起一个服务端进程，前面挡一个**假上游**。
 *
 * 这条链路与生图最大不同是**异步**（提交拿任务单、轮询等结果、再代理转发成品），
 * 三段任何一段写错都不会在「提交成功」那一步暴露出来，所以这里把三段都跑通：
 * 真提交、真轮询到 completed、真把视频字节拉回来。
 *
 * 另外两条重点：
 *  - **上游地址不外泄**：客户端拿到的是本服务器的代理地址，响应体里搜不到上游主机名；
 *  - **额度按模型扣**：这是「按免费规则做限制」那条要求的落点。
 *
 * 跑法：pnpm run smoke-ai-video-server
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

const smokeDbFile = join(process.cwd(), 'data', 'toolzen-smoke-ai-video.db')
// 校验专用库。
const smokeDataDir = join(process.cwd(), 'data', 'smoke-ai-video')
// 校验专用数据目录（参考图会落在这里）。
const videoApiKey = 'sentinel-video-key-8c21'
// 哨兵密钥：出现在客户端可见处即泄露。
const videoModel = 'agnes-video-2.5-flash'
// 被测的模型名。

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

/** 假视频字节：内容任意，只要能让「原样转发」可验证。 */
const fakeVideoBytes = Buffer.from('FAKE-MP4-BYTES-0123456789', 'utf8')

/**
 * 假上游：按 Agnes Video 2.5 Flash 的形状回包。
 *
 * 只实现这条链路用到的三条：创建任务、查询任务、取视频。
 * 轮询按次数推进状态，好让「排队 → 生成中 → 完成」三态都真的走过一遍。
 */
function startFakeUpstream(port) {
  const received = []
  // 收到的请求快照。
  let pollCount = 0
  // 被轮询了几次。
  let mediaFetches = []
  // 上游来取参考图的记录（验证托管确实是公开可读的）。
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk.toString()
    })
    request.on('end', () => {
      const url = new URL(request.url || '/', `http://127.0.0.1:${port}`)
      // 本次请求的地址。
      received.push({ path: url.pathname, query: url.search, authorization: request.headers.authorization || '', body })

      if (url.pathname === '/v1/videos' && request.method === 'POST') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ id: 'task_abc', video_id: 'video_abc', status: 'pending' }))
        return
      }

      if (url.pathname === '/agnesapi') {
        pollCount += 1
        // 前两次让它在生成中，第三次才完成——这样轮询的推进逻辑才真的被验到。
        const done = pollCount >= 3
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(
          JSON.stringify({
            id: 'task_abc',
            video_id: 'video_abc',
            status: done ? 'completed' : 'processing',
            progress: done ? 100 : 40,
            seconds: '5',
            size: '720P',
            url: done ? `http://127.0.0.1:${port}/generated/video.mp4` : null,
            error: null
          })
        )
        return
      }

      if (url.pathname === '/generated/video.mp4') {
        response.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(fakeVideoBytes.length) })
        response.end(fakeVideoBytes)
        return
      }

      // 参考图：上游按客户端交给它的地址来取图，这里把过程记下来。
      if (url.pathname.startsWith('/media/ai-video-input/')) {
        mediaFetches.push(url.pathname)
        response.writeHead(200, { 'Content-Type': 'image/png' })
        response.end('image-bytes')
        return
      }

      response.writeHead(404).end()
    })
  })
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () =>
      resolve({ server, received, mediaFetches: () => mediaFetches, resetPoll: () => { pollCount = 0 }, getPollCount: () => pollCount })
    )
  )
}

const port = await selectPort(Number(process.env.SMOKE_PORT || 3961))
const baseUrl = 'http://127.0.0.1:' + port
// 被测服务端地址。
const upstreamPort = await selectPort(port + 1)
// 假上游端口。
const upstreamBase = `http://127.0.0.1:${upstreamPort}/v1`

let child = null
let serverOutput = ''

async function request(method, path, body, token, expectedStatuses = [200]) {
  const headers = { 'Content-Type': 'application/json' }
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(baseUrl + path, { method, headers, body: body == null ? undefined : JSON.stringify(body) })
  const text = await response.text()
  // 响应正文。
  assert(expectedStatuses.includes(response.status), `${method} ${path} 期望 ${expectedStatuses.join('/')}，实际 ${response.status}：${text.slice(0, 300)}`)
  return { status: response.status, text, payload: text ? JSON.parse(text) : null }
}

async function waitForServer() {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(baseUrl + '/api/health/db')
      if (response.ok) return
    } catch {
      /* 还没起来 */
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
      JWT_SECRET: 'smoke_video_secret',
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
      LOGIN_CAPTCHA_ENABLED: 'false',
      // 平台 AI 服务默认是关的；这条链路的配置接口在关掉时不下发票据。
      AI_CHAT_ENABLED: 'true',
      // 官网公开地址钉死：参考图托管返回的地址要拿它拼，这里断言的就是拼出来的形状。
      SITE_PUBLIC_URL: 'https://toolzen.test'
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

/** 走完整注册流程（冒烟环境没配 SMTP，验证码打到子进程输出里）。 */
async function registerWithEmailCode(payload) {
  const marker = payload.email + ' -> '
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

/** 按客户端主进程那套算法签名一次 POST。 */
function signRequest(signKey, payload) {
  const body = JSON.stringify(payload)
  const timestamp = String(Date.now())
  const nonce = randomUUID()
  const bodyHash = createHash('sha256').update(body).digest('hex')
  const signature = createHmac('sha256', signKey).update(`${timestamp}.${nonce}.${bodyHash}`).digest('hex')
  return { body, headers: { 'x-ai-timestamp': timestamp, 'x-ai-nonce': nonce, 'x-ai-body-hash': bodyHash, 'x-ai-signature': signature } }
}

/** 带签名发一次请求，返回原始响应。 */
async function signedPost(path, ticket, signKey, payload, expectedStatuses = [200]) {
  const signed = signRequest(signKey, payload)
  const response = await fetch(baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...signed.headers, 'x-ai-ticket': ticket },
    body: signed.body
  })
  const text = await response.text()
  assert(expectedStatuses.includes(response.status), `POST ${path} 期望 ${expectedStatuses.join('/')}，实际 ${response.status}：${text.slice(0, 300)}`)
  return { status: response.status, text, payload: text ? JSON.parse(text) : null }
}

/** 取票据与签名密钥。 */
async function issueTicket(token) {
  const response = await request('GET', '/api/user/ai-chat/config', null, token)
  const config = response.payload.data
  // 平台配置。
  assert(config.enabled, '平台 AI 服务应当是开启的：' + JSON.stringify(config))
  const videoModelId = config.models.find((item) => item.kind === 'video')?.id
  // 清单里那个视频模型。
  assert(videoModelId, '模型清单里应当有一个生视频模型，实际 ' + JSON.stringify(config.models.map((m) => ({ id: m.id, kind: m.kind }))))
  return { ticket: config.ticket, signKey: config.signKey, videoModelId }
}

async function run() {
  for (const suffix of ['', '-wal', '-shm']) rmSync(smokeDbFile + suffix, { force: true })
  rmSync(smokeDataDir, { recursive: true, force: true })

  const upstream = await startFakeUpstream(upstreamPort)
  startServer()

  try {
    await waitForServer()

    // ---- 1. 未登录 ----
    await request('POST', '/api/user/ai-chat/videos', { prompt: 'x' }, null, [401])
    await request('POST', '/api/user/ai-chat/video-media', { dataUrl: 'data:image/png;base64,AAAA' }, null, [401])
    console.log('✓ 未登录被拒')

    // ---- 2. 建号，后台配一个生视频服务商 ----
    const username = 'smoke_video_' + Date.now()
    await registerWithEmailCode({ username, password: '123456', nickname: '生视频冒烟', email: username + '@example.com' })
    const login = await request('POST', '/api/auth/login', { username, password: '123456' })
    const token = login.payload.data.token
    const adminLogin = await request('POST', '/api/admin/auth/login', { username: 'admin', password: 'admin123456' })
    const adminToken = adminLogin.payload.data.token
    // 创始人后台令牌。
    assert(adminToken, '创始人后台登录没有返回令牌')

    const created = await request(
      'POST',
      '/api/admin/ai-chat/providers',
      {
        name: '生视频冒烟上游',
        baseUrl: upstreamBase,
        apiKeys: [videoApiKey],
        models: [
          { id: videoModel, label: '生视频冒烟模型', kind: 'video' },
          { id: 'smoke-chat-model', label: '对话冒烟模型', kind: 'chat' }
        ],
        enabled: true
      },
      adminToken,
      [201]
    )
    // 新增服务商返回 201（创建）。
    assert(created.payload.data.id, '新增服务商没有返回 id')
    console.log('✓ 后台配好了生视频服务商与模型')

    // 用途要能原样存下来——存成对话模型的话插件里根本不会出现生视频入口。
    const listed = await request('GET', '/api/admin/ai-chat/providers', null, adminToken)
    const storedModels = (listed.payload.data.items || listed.payload.data || [])[0].models
    // 落库的模型清单。
    const storedVideo = storedModels.find((item) => item.id === videoModel)
    assert(storedVideo && storedVideo.kind === 'video', '生视频的用途没落库，实际 ' + JSON.stringify(storedModels))

    const { ticket, signKey, videoModelId } = await issueTicket(token)
    console.log('✓ 拿到了票据与视频模型标识：', videoModelId)

    // ---- 3. 拿对话模型去生视频：必须被拒（kind 是这条链路的分流依据） ----
    const chatModelId = (await request('GET', '/api/user/ai-chat/config', null, token)).payload.data.models.find((m) => m.kind === 'chat').id
    await signedPost(`/api/user/ai-chat/videos`, ticket, signKey, { model: chatModelId, prompt: '用对话模型生视频' }, [400])
    console.log('✓ 用对话模型调生视频被拒')

    // ---- 4. 参考图上传与公开托管 ----
    const pngDataUrl = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64')
    const uploaded = await request('POST', '/api/user/ai-chat/video-media', { dataUrl: pngDataUrl }, token)
    const mediaUrl = uploaded.payload.data.url
    // 托管后的地址。
    console.log('参考图托管地址：', mediaUrl)
    assert(mediaUrl.startsWith('https://toolzen.test/media/ai-video-input/'), '托管地址应当用后台配的公开地址拼，实际 ' + mediaUrl)
    // 该地址必须是**公开可读**的：上游服务没有我们的登录态。
    const mediaPath = new URL(mediaUrl).pathname
    const publicRead = await fetch(baseUrl + mediaPath)
    assert(publicRead.status === 200, '参考图应当公开可读（上游要来取），实际 ' + publicRead.status)
    assert(publicRead.headers.get('x-content-type-options') === 'nosniff', '参考图响应应当带上 nosniff')
    console.log('✓ 参考图上传成功且公开可读')

    // 路径穿越与非法后缀一律 404。
    for (const bad of ['../../../etc/passwd', 'abc.png', 'x'.repeat(32) + '.svg']) {
      const response = await fetch(baseUrl + '/media/ai-video-input/' + encodeURIComponent(bad))
      assert(response.status === 404, `非法文件名「${bad}」应当 404，实际 ${response.status}`)
    }
    // 非图片类型要被拒。
    await request('POST', '/api/user/ai-chat/video-media', { dataUrl: 'data:text/html;base64,PGI+' }, token, [400])
    console.log('✓ 参考图的非法文件名与类型都被拒')

    // ---- 5. 模式与素材的搭配校验 ----
    const base = { model: videoModelId, prompt: '一只猫在月光下散步' }
    await signedPost('/api/user/ai-chat/videos', ticket, signKey, { ...base, mode: 'text', images: [mediaUrl] }, [400])
    await signedPost('/api/user/ai-chat/videos', ticket, signKey, { ...base, mode: 'keyframe' }, [400])
    await signedPost('/api/user/ai-chat/videos', ticket, signKey, { ...base, mode: 'reference' }, [400])
    await signedPost('/api/user/ai-chat/videos', ticket, signKey, { ...base, mode: 'reference', images: Array(6).fill(mediaUrl) }, [400])
    console.log('✓ 模式与素材不匹配、以及参考图超过 5 张都被拒')

    // ---- 6. 正常提交一个任务 ----
    const taskCreated = await signedPost('/api/user/ai-chat/videos', ticket, signKey, {
      ...base,
      mode: 'reference',
      seconds: 6,
      aspectRatio: '9:16',
      images: [mediaUrl]
    })
    const videoId = taskCreated.payload.data.videoId
    // 服务端给的任务标识。
    console.log('任务已创建：', JSON.stringify(taskCreated.payload.data))
    assert(videoId === 'video_abc', '应当从上游响应里取出 video_id，实际 ' + videoId)
    // 响应里不能出现上游主机名——客户端只该看到本服务器。
    assert(taskCreated.text.indexOf(`127.0.0.1:${upstreamPort}`) < 0, '提交响应里泄露了上游地址')

    // 上游收到的请求体要带上刚配的模型与参数。
    const createCall = upstream.received.find((item) => item.path === '/v1/videos')
    // 上游收到的创建请求。
    const createBody = JSON.parse(createCall.body)
    assert(createCall.authorization === 'Bearer ' + videoApiKey, '上游应当收到用后台密钥签的 Authorization，实际 ' + createCall.authorization)
    assert(createBody.model === videoModel, '上游应当收到后台配的模型名，实际 ' + createBody.model)
    assert(createBody.size === '720P', 'Flash 的 size 必须是 720P，实际 ' + createBody.size)
    assert(createBody.seconds === '6', '时长应当以字符串下发，实际 ' + JSON.stringify(createBody.seconds))
    assert(createBody.aspect_ratio === '9:16', '画幅应当原样透传，实际 ' + createBody.aspect_ratio)
    assert(createBody.n === 1, 'n 固定为 1，实际 ' + createBody.n)
    assert(Array.isArray(createBody.images) && createBody.images.length === 1, '参考图应当原样转给上游')
    console.log('✓ 提交参数正确，且上游收到了密钥与后台模型')

    // ---- 7. 轮询：先 processing，再到 completed ----
    const first = await signedPost(`/api/user/ai-chat/videos/${videoId}`, ticket, signKey, { model: videoModelId })
    console.log('第一次轮询：', JSON.stringify(first.payload.data))
    assert(first.payload.data.status === 'processing', '第一次轮询应当是 processing，实际 ' + first.payload.data.status)
    assert(first.payload.data.contentUrl === '', '未完成时不该给内容地址')
    assert(first.text.indexOf(`127.0.0.1:${upstreamPort}`) < 0, '轮询响应里泄露了上游地址')

    await signedPost(`/api/user/ai-chat/videos/${videoId}`, ticket, signKey, { model: videoModelId })
    const third = await signedPost(`/api/user/ai-chat/videos/${videoId}`, ticket, signKey, { model: videoModelId })
    const view = third.payload.data
    // 完成时的任务视图。
    console.log('完成时：', JSON.stringify({ status: view.status, progress: view.progress, hasUrl: Boolean(view.contentUrl) }))
    assert(view.status === 'completed', '第三次轮询应当完成，实际 ' + view.status)
    assert(view.progress === 100, '完成时进度应当是 100，实际 ' + view.progress)
    assert(view.contentUrl.indexOf('/api/user/ai-chat/videos/') === 0, '内容地址应当是本服务器的相对路径，实际 ' + view.contentUrl)
    assert(view.contentUrl.indexOf('sig=') > 0, '内容地址应当带签名')
    console.log('✓ 轮询走完 pending → processing → completed，且只给代理地址')

    // ---- 8. 代理转发：字节原样回来，上游地址不外泄 ----
    const content = await fetch(baseUrl + view.contentUrl)
    const bytes = Buffer.from(await content.arrayBuffer())
    // 转发回来的字节。
    assert(content.status === 200, '取视频应当成功，实际 ' + content.status)
    assert(bytes.equals(fakeVideoBytes), '转发回来的字节应当与上游一致')
    assert(content.headers.get('content-type') === 'video/mp4', '内容类型应当是 video/mp4，实际 ' + content.headers.get('content-type'))
    console.log('✓ 视频字节原样转发，上游链接未下发')

    // 签名缺失或被改过一律 403。
    const noSig = await fetch(baseUrl + `/api/user/ai-chat/videos/${videoId}/content?model=${encodeURIComponent(videoModelId)}`)
    assert(noSig.status === 403, '没有签名应当 403，实际 ' + noSig.status)
    const tampered = await fetch(baseUrl + view.contentUrl.replace('sig=', 'sig=deadbeef'))
    assert(tampered.status === 403, '签名被改应当 403，实际 ' + tampered.status)
    console.log('✓ 代理地址的签名校验有效')

    // ---- 9. 额度按模型扣，且不影响对话模型 ----
    const afterOne = await request('GET', '/api/user/ai-chat/config', null, token)
    const videoStat = afterOne.payload.data.models.find((item) => item.kind === 'video')
    // 视频模型今天的用量。
    console.log('视频模型额度：', JSON.stringify(videoStat))
    assert(videoStat.usedToday === 1, '成功提交应当扣一次额度，实际 ' + videoStat.usedToday)
    const chatStat = afterOne.payload.data.models.find((item) => item.kind === 'chat')
    assert(chatStat.usedToday === 0, '生视频不该占用对话模型的额度，实际 ' + chatStat.usedToday)
    console.log('✓ 额度按模型扣，对话模型未被占用')

    // ---- 10. 用满之后被 429 挡下 ----
    // 把这个模型的额度调成 1（已经用掉 1 次），下一次就该被挡。
    const targetUser = await request('GET', '/api/admin/users', null, adminToken)
    const userId = (Array.isArray(targetUser.payload.data) ? targetUser.payload.data : targetUser.payload.data.items).find((item) => item.username === username).id
    await request('PUT', `/api/admin/ai-chat/users/${userId}/limits`, { items: [{ id: videoModelId, limit: 1 }] }, adminToken)
    const exhausted = await signedPost('/api/user/ai-chat/videos', ticket, signKey, { ...base, mode: 'text' }, [429])
    console.log('额度用尽：', JSON.stringify(exhausted.text.slice(0, 130)))
    assert(exhausted.text.indexOf('今日免费次数已用完') >= 0, '超额应当明说次数用完，实际 ' + exhausted.text)
    console.log('✓ 额度用尽被 429 挡下')

    // ---- 11. 上游故障时把额度退回去 ----
    await request('PUT', `/api/admin/ai-chat/users/${userId}/limits`, { items: [{ id: videoModelId, limit: 10 }] }, adminToken)
    upstream.server.close()
    const failed = await signedPost('/api/user/ai-chat/videos', ticket, signKey, { ...base, mode: 'text' }, [502])
    assert(failed.text.indexOf(videoApiKey) < 0, '失败响应里泄露了上游密钥')
    const afterFail = await request('GET', '/api/user/ai-chat/config', null, token)
    const videoAfterFail = afterFail.payload.data.models.find((item) => item.kind === 'video')
    // 失败之后这个模型的用量。
    console.log('上游故障后额度：', JSON.stringify({ usedToday: videoAfterFail.usedToday }))
    assert(videoAfterFail.usedToday === 1, '上游连不上时应当把刚占的额度退回去（仍为 1），实际 ' + videoAfterFail.usedToday)
    console.log('✓ 上游故障返回 502，且额度已退回')

    console.log('\nsmoke-ai-video-server: ok')
  } finally {
    await stopServer()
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
