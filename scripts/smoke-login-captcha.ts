import { spawn, spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { consumeCaptchaTicket, issueSliderCaptcha, verifySliderCaptcha } from '../server/src/captcha'

/**
 * 后台登录滑块验证码冒烟：出题 → 判题 → 通行票 → 登录。
 *
 * 判题需要答案，而答案（缺口横坐标）刻意不出服务端，所以这里从下发的底图里**反推**它：
 * 缺口内部被压暗到 26%，在浅色渐变底图上一眼分得开；拼图方块左侧没有凸起，
 * 因此最左那列暗像素必定落在 originX + KNOB_RADIUS 上。反推准了本身就是一条断言——
 * 它说明「拼图块精灵图的原点 == 底图上缺口的左上角」这条约定没走偏，而前端正是按它摆图的，
 * 一旦偏了，真人拖到肉眼完全对齐也会被判错，且没有任何报错能指向真正的原因。
 *
 * 分两段跑：
 * - 第一段在进程内直接调 captcha.ts，探模块自己的规则（一题只判一次、时长与轨迹门槛、票用后即焚）；
 * - 第二段起一个真服务端走 HTTP，探路由接线与登录接口的核销——尤其是「密码填错也照样烧票」，
 *   那正是「拿一张票无限试密码」和「一张票只够一次尝试」的分界。
 *
 * 跑：pnpm smoke:login-captcha
 */

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 dotenv（pnpm workspace 不会提升到仓库根）。
const dotenv = require('dotenv')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

/** 方块左边界在精灵图里的位置，与 captcha.ts 的 KNOB_RADIUS 同值。 */
const KNOB_RADIUS = 9

/** 缺口判定阈值：内部压到 26% 亮度，底图是浅色渐变，90 分得开。 */
const DARK_LUMA = 90

const IP = '10.0.0.7'
// 第一段用的固定来源 IP。题面与通行票都绑它。

const smokeSqliteFile = join(process.cwd(), 'data', 'toolzen-login-captcha-smoke.db')
// SQLite 冒烟库文件，与真实库及其他冒烟库都隔离。
const smokeDataDir = join(process.cwd(), 'data', 'smoke-login-captcha')
// 冒烟专用数据目录。
const founderName = 'smoke_captcha_founder'
// 播种出来的创始人用户名。
const founderPassword = 'founder123456'
// 创始人密码写死：生产模式下留空会随机生成、只打一次日志，冒烟就登不进去了。

let port = Number(process.env.SMOKE_LOGIN_CAPTCHA_PORT || 3957)
// 冒烟服务端口（Windows 上 WinNAT 会保留成片端口，运行时自动改选可用的）。
let baseUrl = 'http://127.0.0.1:' + port
// 冒烟服务基址。
const timeoutMs = 30000
// 服务启动超时。

/** 断言测试条件。 */
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

/* ------------------------------------------------------------------ *
 * PNG 解码与答案反推
 * ------------------------------------------------------------------ */

/**
 * 把 data URL 里的 PNG 解回像素。
 *
 * 只认本模块自己编出来的那一种：真彩 + alpha、8 位、不隔行、逐行 filter 0。
 * 所以每行掐掉头一个字节就是像素，不必实现 Paeth 那几个预测器。顺带把这几项也断言掉：
 * 编码那边换了格式（比如为了省体积改用调色板）就该在这里失败，而不是让反推悄悄算错。
 */
function decodePng(dataUrl: string): { width: number; height: number; pixels: Buffer } {
  const png = Buffer.from(dataUrl.split(',')[1] || '', 'base64')
  // 原始 PNG 字节。
  let offset = 8
  // 当前分块的起始下标，跳过 8 字节签名。
  let width = 0
  let height = 0
  const compressed: Buffer[] = []
  // 各 IDAT 分块的数据段。
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    // 本分块数据段长度。
    const type = png.toString('latin1', offset + 4, offset + 8)
    // 分块类型。
    const data = png.subarray(offset + 8, offset + 8 + length)
    // 分块数据段。
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      assert(data[8] === 8 && data[9] === 6 && data[12] === 0, 'PNG 不是预期的 8 位真彩 + alpha、非隔行')
    }
    if (type === 'IDAT') compressed.push(data)
    offset += 12 + length
  }
  assert(width > 0 && compressed.length > 0, 'PNG 里没有 IHDR 或 IDAT')

  const raw = inflateSync(Buffer.concat(compressed))
  // 解压后的扫描线，每行开头多一个 filter 标记。
  const stride = width * 4 + 1
  // 每行字节数。
  const pixels = Buffer.alloc(width * height * 4)
  // 去掉 filter 标记后的纯像素。
  for (let y = 0; y < height; y += 1) {
    assert(raw[y * stride] === 0, '第 ' + y + ' 行的 filter 不是 0')
    raw.copy(pixels, y * width * 4, y * stride + 1, (y + 1) * stride)
  }
  return { width, height, pixels }
}

/** 从挖了坑的底图里反推缺口的横坐标。 */
function findNotchX(background: string): number {
  const { width, height, pixels } = decodePng(background)
  // 解出来的底图像素。
  let minX = width
  // 最左那列暗像素。
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < minX; x += 1) {
      const index = (y * width + x) * 4
      // 当前像素下标。
      const luma = pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114
      // 亮度。
      if (luma < DARK_LUMA) {
        minX = x
        break
      }
    }
  }
  assert(minX < width, '底图上找不到缺口：要么没挖坑，要么底色太暗盖住了')
  return minX - KNOB_RADIUS
}

/* ------------------------------------------------------------------ *
 * 第一段：模块层
 * ------------------------------------------------------------------ */

/** 出一题并连带反推出答案。 */
function issueWithAnswer(): { id: string; answerX: number } {
  const challenge = issueSliderCaptcha(IP)
  // 题面。
  return { id: challenge.id, answerX: findNotchX(challenge.background) }
}

function checkModule(): void {
  // ---- 题面：该给的给全，答案一个字都不给 ----
  const first = issueSliderCaptcha(IP)
  // 第一道题。
  assert(first.id && first.background.startsWith('data:image/png;base64,'), '题面缺 id 或底图')
  assert(first.piece.startsWith('data:image/png;base64,'), '题面缺拼图块')
  assert(first.width === 300 && first.height === 150 && first.pieceSize === 62, '题面尺寸与约定不符')
  assert(first.pieceY >= 0 && first.pieceY + first.pieceSize <= first.height, '拼图块纵坐标超出底图')
  assert(first.expiresIn > 0, '题面没给有效期')
  assert(!JSON.stringify(first).includes('answer'), '题面里出现了 answer 字样，答案可能泄漏')

  const answerX = findNotchX(first.background)
  // 反推出的缺口横坐标。
  assert(answerX >= 0 && answerX + first.pieceSize <= first.width, '反推出的缺口位置不在图内：' + answerX)

  // ---- 判题：拖对了就发票，同一题不能判第二次 ----
  const passed = verifySliderCaptcha({ id: first.id, x: answerX, duration: 620, points: 24 }, IP)
  // 拖到位的判题结果。反推准了才过得去，等于同时验了精灵图原点这条约定。
  assert(passed.ok, '拖到位却没通过：' + (passed.ok ? '' : passed.message))
  assert(passed.token.length >= 32 && passed.expiresIn > 0, '签出来的通行票不合格')

  const replayed = verifySliderCaptcha({ id: first.id, x: answerX, duration: 620, points: 24 }, IP)
  // 拿同一题号再判一次。留着的话同一张图能按容差步长扫一遍，二十来次必中。
  assert(!replayed.ok, '同一道题被判了第二次')

  // ---- 判题该拒的几种 ----
  const off = issueWithAnswer()
  assert(!verifySliderCaptcha({ id: off.id, x: off.answerX + 40, duration: 620, points: 24 }, IP).ok, '偏 40px 竟然通过')

  const tooFast = issueWithAnswer()
  assert(!verifySliderCaptcha({ id: tooFast.id, x: tooFast.answerX, duration: 40, points: 24 }, IP).ok, '40ms 拖完竟然通过')

  const noTrail = issueWithAnswer()
  assert(!verifySliderCaptcha({ id: noTrail.id, x: noTrail.answerX, duration: 620, points: 1 }, IP).ok, '只有一个轨迹点竟然通过')

  const notNumber = issueWithAnswer()
  assert(!verifySliderCaptcha({ id: notNumber.id, x: 'abc', duration: 620, points: 24 }, IP).ok, '非数字落点竟然通过')

  const otherIp = issueWithAnswer()
  assert(!verifySliderCaptcha({ id: otherIp.id, x: otherIp.answerX, duration: 620, points: 24 }, '10.0.0.8').ok, '换个 IP 判题竟然通过')

  assert(!verifySliderCaptcha({ id: 'not-a-real-id', x: 100, duration: 620, points: 24 }, IP).ok, '不存在的题号竟然通过')

  // ---- 通行票：用后即焚，且绑 IP ----
  const forConsume = issueWithAnswer()
  const consumable = verifySliderCaptcha({ id: forConsume.id, x: forConsume.answerX, duration: 500, points: 18 }, IP)
  assert(consumable.ok, '拿票失败：' + (consumable.ok ? '' : consumable.message))
  assert(consumeCaptchaTicket(consumable.token, IP) === null, '新票核销不掉')
  assert(consumeCaptchaTicket(consumable.token, IP) !== null, '同一张票核销了两次——密码就能无限试了')
  assert(consumeCaptchaTicket(undefined, IP) !== null, '空票竟然核销通过')
  assert(consumeCaptchaTicket('deadbeef', IP) !== null, '伪造的票竟然核销通过')

  const forOtherIp = issueWithAnswer()
  const movable = verifySliderCaptcha({ id: forOtherIp.id, x: forOtherIp.answerX, duration: 500, points: 18 }, IP)
  assert(movable.ok, '拿票失败：' + (movable.ok ? '' : movable.message))
  assert(consumeCaptchaTicket(movable.token, '10.0.0.9') !== null, '票换个 IP 也能核销')

  // ---- 出题的随机性：位置散开、不贴边、几乎不重样 ----
  const seen = new Set<string>()
  // 出现过的「纵坐标:横坐标」组合。
  let minAnswer = Number.POSITIVE_INFINITY
  let maxAnswer = -1
  for (let index = 0; index < 40; index += 1) {
    const round = issueSliderCaptcha(IP)
    // 本轮题面。
    const x = findNotchX(round.background)
    // 本轮答案。
    assert(x >= 0 && x + round.pieceSize <= round.width, '第 ' + index + ' 题的缺口贴出图外：' + x)
    minAnswer = Math.min(minAnswer, x)
    maxAnswer = Math.max(maxAnswer, x)
    seen.add(round.pieceY + ':' + x)
    // 判掉，不然 40 道题会一直挂在内存里等超时。
    verifySliderCaptcha({ id: round.id, x, duration: 500, points: 12 }, IP)
  }
  assert(maxAnswer - minAnswer > 60, '40 题的缺口横坐标只散在 ' + minAnswer + '~' + maxAnswer + '，随机性不够')
  assert(minAnswer >= 60, '缺口离左边太近（' + minAnswer + '），拼图块起始位置会压在缺口上')
  assert(seen.size >= 38, '40 题里只有 ' + seen.size + ' 种不同的缺口位置')

  console.log('  模块层 ok：题面不含答案、一题只判一次、时长与轨迹门槛、票用后即焚且绑 IP、40 题不重样')
}

/* ------------------------------------------------------------------ *
 * 第二段：HTTP 层
 * ------------------------------------------------------------------ */

/** 探测端口能否真正绑定：Windows 上 WinNAT 保留区间会直接 EACCES。 */
async function canListen(candidate: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = createServer()
    // 探测用的临时服务。
    tester.once('error', () => resolve(false))
    tester.once('listening', () => tester.close(() => resolve(true)))
    tester.listen(candidate)
  })
}

/** 从首选端口起向上找一个可用端口，并同步更新 baseUrl。 */
async function selectPort(preferred: number): Promise<void> {
  for (let candidate = preferred; candidate < preferred + 200; candidate += 1) {
    if (await canListen(candidate)) {
      port = candidate
      baseUrl = 'http://127.0.0.1:' + port
      if (candidate !== preferred) console.log('端口 ' + preferred + ' 不可绑定，改用 ' + candidate)
      return
    }
  }
  throw new Error(preferred + ' 起连续 200 个端口都不可用')
}

type ApiResponse = { status: number; payload: { code: number; message: string; data: any } }

async function request(
  method: string,
  path: string,
  body?: unknown,
  token?: string | null,
  expectedStatuses: number[] = [200]
): Promise<ApiResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(baseUrl + path, { method, headers, body: body == null ? undefined : JSON.stringify(body) })
  // HTTP 响应。
  const text = await response.text()
  // 响应正文。
  assert(
    expectedStatuses.includes(response.status),
    method + ' ' + path + ' expected ' + expectedStatuses.join('/') + ' but got ' + response.status + ': ' + text
  )
  return { status: response.status, payload: text ? JSON.parse(text) : null }
}

async function waitForServer(): Promise<void> {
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

/** 走完出题 + 判题，拿一张真通行票。 */
async function fetchTicket(): Promise<string> {
  const issued = await request('GET', '/api/admin/auth/captcha')
  // 题面响应。
  const challenge = issued.payload.data
  assert(challenge.enabled === true, '验证码没开着，拿不到题')
  const verified = await request('POST', '/api/admin/auth/captcha/verify', {
    id: challenge.id,
    x: findNotchX(challenge.background),
    duration: 640,
    points: 26
  })
  // 判题响应。
  assert(verified.payload.data.token, '判题通过却没给通行票')
  return verified.payload.data.token as string
}

async function checkHttp(): Promise<void> {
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
      ADMIN_EMAIL: 'smoke_captcha_founder@example.com',
      API_RATE_LIMIT_MAX: '5000',
      // 一次登录尝试要走出题 + 判题 + 登录三个请求，全算在这条配额里，冒烟要放宽。
      AUTH_RATE_LIMIT_MAX: '500',
      LOGIN_CAPTCHA_ENABLED: 'true',
      LOGIN_CAPTCHA_TOLERANCE: '6'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 冒烟服务子进程。

  child.stdout?.on('data', (chunk) => process.stdout.write('[server] ' + chunk.toString()))
  child.stderr?.on('data', (chunk) => process.stderr.write('[server] ' + chunk.toString()))

  try {
    await waitForServer()

    // ---- 出题接口：下发的字段与模块层一致，答案仍然不出服务端 ----
    const issued = await request('GET', '/api/admin/auth/captcha')
    const challenge = issued.payload.data
    assert(challenge.enabled === true, '默认应当开着验证码')
    assert(challenge.id && challenge.background && challenge.piece, '出题接口没给齐 id 与两张图')
    assert(typeof challenge.pieceY === 'number' && challenge.pieceSize === 62, '出题接口没给拼图块的纵坐标或边长')
    assert(!JSON.stringify(challenge).toLowerCase().includes('answer'), '出题接口的响应里出现了 answer 字样')

    // ---- 判题接口：拖歪了拿不到票 ----
    await request(
      'POST',
      '/api/admin/auth/captcha/verify',
      { id: challenge.id, x: findNotchX(challenge.background) + 40, duration: 640, points: 26 },
      null,
      [400]
    )

    // ---- 登录接口：没票、假票都进不来 ----
    const noTicket = await request('POST', '/api/admin/auth/login', { username: founderName, password: founderPassword }, null, [400])
    assert(noTicket.payload.message.includes('滑块'), '没带票时的提示不是滑块验证：' + noTicket.payload.message)
    await request(
      'POST',
      '/api/admin/auth/login',
      { username: founderName, password: founderPassword, captchaToken: 'deadbeefdeadbeefdeadbeefdeadbeef' },
      null,
      [400]
    )

    // ---- 一张票只够一次尝试：密码填错也照样烧掉 ----
    const burned = await fetchTicket()
    // 拿来试错密码的票。
    await request('POST', '/api/admin/auth/login', { username: founderName, password: 'wrong-password', captchaToken: burned }, null, [401])
    const reused = await request(
      'POST',
      '/api/admin/auth/login',
      { username: founderName, password: founderPassword, captchaToken: burned },
      null,
      [400]
    )
    assert(reused.payload.message.includes('滑块'), '票在密码填错后没被烧掉——拿一张票就能无限试密码了')

    // ---- 正经登录：新票 + 对的密码 ----
    const login = await request('POST', '/api/admin/auth/login', {
      username: founderName,
      password: founderPassword,
      captchaToken: await fetchTicket()
    })
    const founderToken = login.payload.data.token
    // 创始人后台令牌。
    assert(founderToken, '带着有效通行票也登不进后台')
    assert(login.payload.data.userInfo.isFounder, '登进来的不是创始人')

    // ---- 登录日志记到了「票没核销掉」这一类失败 ----
    const logs = await request('GET', '/api/admin/login-logs?limit=50', null, founderToken)
    const reasons = (logs.payload.data.items as { reason: string }[]).map((item) => item.reason)
    assert(reasons.some((reason) => reason.includes('滑块')), '通行票校验失败没有记进登录日志：' + reasons.join(' / '))

    // ---- 后台关掉开关：立刻生效，不用重启 ----
    await request('PUT', '/api/admin/system/settings', { settings: { LOGIN_CAPTCHA_ENABLED: 'false' } }, founderToken)
    const disabled = await request('GET', '/api/admin/auth/captcha')
    assert(disabled.payload.data.enabled === false, '关掉后出题接口仍在出题')
    assert(!disabled.payload.data.background, '关掉后出题接口还在下发底图')
    await request('POST', '/api/admin/auth/login', { username: founderName, password: founderPassword })

    // ---- 再打开：又开始要票 ----
    await request('PUT', '/api/admin/system/settings', { settings: { LOGIN_CAPTCHA_ENABLED: 'true' } }, founderToken)
    await request('POST', '/api/admin/auth/login', { username: founderName, password: founderPassword }, null, [400])

    console.log('  HTTP 层 ok：三步流程走通、票在密码填错后即焚、失败记进登录日志、后台开关立刻生效')
  } finally {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
    child.unref()
  }
}

async function run(): Promise<void> {
  checkModule()
  await checkHttp()
  console.log('smoke-login-captcha:ok')
}

void run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
