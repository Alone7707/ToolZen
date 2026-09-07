import { randomBytes, randomInt } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { getSettingBoolean, getSettingNumber } from './settings'

/**
 * 后台登录的滑块拼图验证码：出题、判题、发通行票。
 *
 * 核心是「答案不出服务端」：底图上缺口的横坐标只存在这个模块的内存里，
 * 下发给前端的是两张图（挖了坑的底图 + 抠出来的拼图块）与拼图块的纵坐标——
 * 纵坐标必须给，前端要用它把拼图块摆到与缺口同一行；横坐标一给出去，验证就只剩装饰作用了。
 * 判题通过后签发一次性通行票，登录接口核销它，两步之间不共享任何前端能伪造的状态。
 *
 * 图是自己画的，不引 canvas / sharp / jimp：那三个都是原生模块，
 * 为一张 300×150 的图给 Docker 构建加一条编译链不划算。PNG 编码用 node:zlib
 * 就能写完（真彩 + alpha、逐行 filter 0、不隔行），见下面的 encodePng。
 *
 * 它挡的是「脚本直接刷 /api/admin/auth/login 撞库」这一类，不挡专门做图像匹配的对手——
 * 任何图形验证码都不挡。撞库的另一半防线仍然是 /api/admin/auth 上的限流。
 *
 * 挑战与通行票都存进程内存，与限流计数器同一口径：本服务是单实例部署。
 * 扩到多副本后每个副本各存一份，A 副本出的题 B 副本判不了，那时要换成 Redis。
 */

/** 底图尺寸。宽度按后台登录卡片的内容宽度（372 - 2×24 ≈ 324）取，前端等比缩放后接近 1:1。 */
const IMAGE_WIDTH = 300
const IMAGE_HEIGHT = 150

/** 拼图方块边长与凸起半径。精灵图在方块四周各留一个凸起的余量，所以边长要加两个半径。 */
const PIECE_BODY = 44
const KNOB_RADIUS = 9
const SPRITE_SIZE = PIECE_BODY + KNOB_RADIUS * 2

/** 挑战有效期：够从容拖一次，又不至于让没人用的题在内存里堆着。 */
const CHALLENGE_TTL_MS = 120_000
/** 通行票有效期：拖完还要填账号密码，留足余量。 */
const TICKET_TTL_MS = 180_000
/** 内存里同时存活的挑战 / 通行票上限，超出即按插入顺序丢掉最早的，给内存兜底。 */
const MAX_ENTRIES = 5000

/** 拖动轨迹的最低要求：挡掉不经过界面、直接 POST 一个坐标的脚本。 */
const MIN_TRAIL_POINTS = 3
const MIN_TRAIL_DURATION_MS = 150
const MAX_TRAIL_DURATION_MS = 120_000

/** 一道待判的题。answerX 是缺口左边缘在底图上的横坐标，只存在这里。 */
type Challenge = {
  answerX: number
  expiresAt: number
  ip: string
}

/** 判题通过后签发的一次性通行票。 */
type Ticket = {
  expiresAt: number
  ip: string
}

const challenges = new Map<string, Challenge>()
// 未判定的挑战：题号 → 题面。
const tickets = new Map<string, Ticket>()
// 已通过、待登录接口核销的通行票：票号 → 票面。

/* ------------------------------------------------------------------ *
 * PNG 编码
 * ------------------------------------------------------------------ */

/** 一张 RGBA 位图，data 按 [r,g,b,a] 逐像素平铺。 */
type Canvas = {
  width: number
  height: number
  data: Buffer
}

/** 建一张全透明的位图。 */
function createCanvas(width: number, height: number): Canvas {
  return { width, height, data: Buffer.alloc(width * height * 4) }
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  // CRC32 查表，模块加载时算一次。
  for (let index = 0; index < 256; index += 1) {
    let value = index
    // 当前字节的余数。
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value
  }
  return table
})()

/** PNG 分块校验用的 CRC32。 */
function crc32(buffer: Buffer): number {
  let crc = -1
  // 累积余数。
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ -1) >>> 0
}

/** 组一个 PNG 分块：长度 + 类型 + 数据 + CRC。 */
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  // 数据段长度，不含类型与 CRC。
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  // 参与 CRC 计算的部分：类型 + 数据。
  const checksum = Buffer.alloc(4)
  // 分块校验和。
  checksum.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, checksum])
}

/**
 * 把位图编成 PNG 字节。
 *
 * 每行统一用 filter 0（None）：本模块的图是渐变加噪点，换 Paeth 之类的预测器
 * 省不下多少体积，却要多一套逐行选 filter 的逻辑；保持 0 还让冒烟脚本能几行解回像素。
 */
function encodePng(canvas: Canvas): Buffer {
  const stride = canvas.width * 4 + 1
  // 每行字节数：filter 标记 1 字节 + 像素数据。
  const raw = Buffer.alloc(stride * canvas.height)
  // 过滤后的原始扫描线，待 deflate。
  for (let y = 0; y < canvas.height; y += 1) {
    raw[y * stride] = 0
    canvas.data.copy(raw, y * stride + 1, y * canvas.width * 4, (y + 1) * canvas.width * 4)
  }

  const header = Buffer.alloc(13)
  // IHDR 数据段。
  header.writeUInt32BE(canvas.width, 0)
  header.writeUInt32BE(canvas.height, 4)
  header[8] = 8 // 位深
  header[9] = 6 // 颜色类型：真彩 + alpha
  header[10] = 0 // 压缩方法：deflate
  header[11] = 0 // 过滤方法：标准
  header[12] = 0 // 隔行：无

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** 编成可直接塞进 img.src 的 data URL。 */
function toDataUrl(canvas: Canvas): string {
  return 'data:image/png;base64,' + encodePng(canvas).toString('base64')
}

/* ------------------------------------------------------------------ *
 * 底图与拼图块
 * ------------------------------------------------------------------ */

/** 夹到一个合法的颜色分量。 */
function clampByte(value: number): number {
  if (value <= 0) return 0
  if (value >= 255) return 255
  return Math.round(value)
}

/**
 * HSL 转 RGB，h 取 0-360，s / l 取 0-1。
 *
 * 底图配色在 HSL 里挑：直接摇 RGB 有很大概率摇出灰扑扑或过暗的颜色，
 * 而缺口是靠压暗画出来的，底色一暗缺口就看不见了。
 */
function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  // 彩度。
  const sector = ((((hue % 360) + 360) % 360) / 60)
  // 色相所在的 60° 扇区。
  const second = chroma * (1 - Math.abs((sector % 2) - 1))
  // 次分量。
  const match = lightness - chroma / 2
  // 明度补偿。
  const table: [number, number, number][] = [
    [chroma, second, 0],
    [second, chroma, 0],
    [0, chroma, second],
    [0, second, chroma],
    [second, 0, chroma],
    [chroma, 0, second]
  ]
  // 六个扇区各自的分量组合。
  const [red, green, blue] = table[Math.floor(sector) % 6]
  // 未补偿明度的分量。
  return [clampByte((red + match) * 255), clampByte((green + match) * 255), clampByte((blue + match) * 255)]
}

/**
 * 画一张程序化底图：四角渐变 + 若干柔光斑 + 轻噪点。
 *
 * 观感之外还有个硬要求：缺口那一带不能是纯色块，否则拼图块拖到哪儿看着都一样，人也对不准。
 * 渐变加光斑就是为了让每一列的明暗都不同。
 *
 * 这里的随机数用 Math.random 而不是 crypto：它只决定长什么样，猜到了也换不出答案。
 * 答案坐标与题号 / 票号才用 crypto，见 issueSliderCaptcha。
 */
function drawBackground(): Canvas {
  const canvas = createCanvas(IMAGE_WIDTH, IMAGE_HEIGHT)
  const baseHue = Math.random() * 360
  // 本张图的基准色相。
  const corners = [0, 1, 2, 3].map((index) =>
    hslToRgb(baseHue + index * 24 + Math.random() * 20 - 10, 0.4 + Math.random() * 0.24, 0.58 + Math.random() * 0.16)
  )
  // 四角颜色，顺序为左上、右上、左下、右下。

  for (let y = 0; y < IMAGE_HEIGHT; y += 1) {
    const fy = y / (IMAGE_HEIGHT - 1)
    // 纵向插值系数。
    for (let x = 0; x < IMAGE_WIDTH; x += 1) {
      const fx = x / (IMAGE_WIDTH - 1)
      // 横向插值系数。
      const index = (y * IMAGE_WIDTH + x) * 4
      // 当前像素在 data 中的下标。
      for (let channel = 0; channel < 3; channel += 1) {
        const top = corners[0][channel] + (corners[1][channel] - corners[0][channel]) * fx
        // 上边缘插值结果。
        const bottom = corners[2][channel] + (corners[3][channel] - corners[2][channel]) * fx
        // 下边缘插值结果。
        canvas.data[index + channel] = clampByte(top + (bottom - top) * fy)
      }
      canvas.data[index + 3] = 255
    }
  }

  const blobs = 3 + Math.floor(Math.random() * 3)
  // 柔光斑数量。
  for (let blob = 0; blob < blobs; blob += 1) {
    const centerX = Math.random() * IMAGE_WIDTH
    // 光斑圆心横坐标。
    const centerY = Math.random() * IMAGE_HEIGHT
    // 光斑圆心纵坐标。
    const radius = 28 + Math.random() * 46
    // 光斑半径。
    const color = hslToRgb(baseHue + Math.random() * 120 - 60, 0.5, Math.random() < 0.5 ? 0.82 : 0.42)
    // 光斑颜色。一半偏亮一半偏暗，避免整张图整体往一个方向跑。
    const peak = 0.18 + Math.random() * 0.16
    // 圆心处的混合强度。
    const minX = Math.max(0, Math.floor(centerX - radius))
    const maxX = Math.min(IMAGE_WIDTH - 1, Math.ceil(centerX + radius))
    const minY = Math.max(0, Math.floor(centerY - radius))
    const maxY = Math.min(IMAGE_HEIGHT - 1, Math.ceil(centerY + radius))
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const distance = Math.hypot(x - centerX, y - centerY)
        // 到圆心的距离。
        if (distance >= radius) continue
        const falloff = 1 - distance / radius
        // 边缘衰减系数，平方后过渡更柔和。
        const alpha = peak * falloff * falloff
        // 本像素的混合强度。
        const index = (y * IMAGE_WIDTH + x) * 4
        for (let channel = 0; channel < 3; channel += 1) {
          canvas.data[index + channel] = clampByte(
            canvas.data[index + channel] * (1 - alpha) + color[channel] * alpha
          )
        }
      }
    }
  }

  for (let index = 0; index < canvas.data.length; index += 4) {
    const noise = Math.random() * 10 - 5
    // 本像素的噪点偏移。三通道共用，只动明度不动色相。
    canvas.data[index] = clampByte(canvas.data[index] + noise)
    canvas.data[index + 1] = clampByte(canvas.data[index + 1] + noise)
    canvas.data[index + 2] = clampByte(canvas.data[index + 2] + noise)
  }

  return canvas
}

/** 拼图块上边与右边的形状：凸起或凹槽。每题随机，缺口轮廓因此不是固定一张模板。 */
type PieceShape = {
  top: 'bump' | 'socket'
  right: 'bump' | 'socket'
}

/** 判断精灵图坐标系里的一个点是否落在拼图块内。 */
function isInsidePiece(shape: PieceShape, x: number, y: number): boolean {
  const left = KNOB_RADIUS
  // 方块左边界在精灵图中的位置。
  const top = KNOB_RADIUS
  // 方块上边界在精灵图中的位置。
  const right = left + PIECE_BODY
  const bottom = top + PIECE_BODY

  let inside = x >= left && x < right && y >= top && y < bottom
  // 先看方块本体。

  const inTopKnob = Math.hypot(x - (left + PIECE_BODY / 2), y - top) < KNOB_RADIUS
  // 是否落在上边那个圆内。
  inside = shape.top === 'bump' ? inside || inTopKnob : inside && !inTopKnob

  const inRightKnob = Math.hypot(x - right, y - (top + PIECE_BODY / 2)) < KNOB_RADIUS
  // 是否落在右边那个圆内。
  inside = shape.right === 'bump' ? inside || inRightKnob : inside && !inRightKnob

  return inside
}

/** 3×3 超采样求一个像素被拼图块覆盖的比例，用来做抗锯齿。 */
function pieceCoverage(shape: PieceShape, x: number, y: number): number {
  let hits = 0
  // 命中的采样点数。
  for (let sampleY = 0; sampleY < 3; sampleY += 1) {
    for (let sampleX = 0; sampleX < 3; sampleX += 1) {
      if (isInsidePiece(shape, x + (sampleX + 0.5) / 3, y + (sampleY + 0.5) / 3)) hits += 1
    }
  }
  return hits / 9
}

/**
 * 从底图抠出拼图块，并就地在底图上留下缺口。
 *
 * 底图是传引用改的：抠图与挖坑读的是同一批像素，分两趟做就得先复制一份底图，没必要。
 * 调用方拿到的 background 已经是挖好坑的那张。
 */
function cutPiece(background: Canvas, shape: PieceShape, originX: number, originY: number): Canvas {
  const piece = createCanvas(SPRITE_SIZE, SPRITE_SIZE)
  // 拼图块精灵图。
  for (let dy = 0; dy < SPRITE_SIZE; dy += 1) {
    for (let dx = 0; dx < SPRITE_SIZE; dx += 1) {
      const coverage = pieceCoverage(shape, dx, dy)
      // 本像素被拼图块覆盖的比例。
      if (coverage <= 0) continue

      const backgroundIndex = ((originY + dy) * background.width + (originX + dx)) * 4
      // 对应的底图像素下标。
      const pieceIndex = (dy * SPRITE_SIZE + dx) * 4
      // 精灵图像素下标。
      const isEdge = coverage < 1
      // 抗锯齿产生的边缘像素。两张图都在这里描边，缺口与拼图块才有立体感。

      for (let channel = 0; channel < 3; channel += 1) {
        const source = background.data[backgroundIndex + channel]
        // 底图原色。
        piece.data[pieceIndex + channel] = isEdge ? clampByte(source * 0.55 + 255 * 0.45) : source
        const target = isEdge ? source * 0.5 + 255 * 0.5 : source * 0.26
        // 缺口目标色：内部压暗到 26%，边缘提亮成描边。
        background.data[backgroundIndex + channel] = clampByte(source + (target - source) * coverage)
      }
      piece.data[pieceIndex + 3] = Math.round(coverage * 255)
    }
  }
  return piece
}

/* ------------------------------------------------------------------ *
 * 出题、判题、核销
 * ------------------------------------------------------------------ */

/** 下发给前端的题面。刻意不含 answerX。 */
export type SliderCaptchaChallenge = {
  id: string
  /** 挖了缺口的底图，data URL。 */
  background: string
  /** 抠出来的拼图块，data URL，带 alpha。 */
  piece: string
  width: number
  height: number
  /** 拼图块精灵图的边长，前端按它算滑动上限。 */
  pieceSize: number
  /** 拼图块的纵坐标，前端按它把拼图块摆到与缺口同一行。 */
  pieceY: number
  /** 题面有效秒数，前端用来做过期提示。 */
  expiresIn: number
}

/** 判题入参。x 是拼图块左边缘在**底图像素坐标系**里的位置，前端负责按缩放比折算。 */
export type SliderVerifyInput = {
  id?: unknown
  x?: unknown
  duration?: unknown
  points?: unknown
}

/** 判题结果。 */
export type SliderVerifyResult =
  | { ok: true; token: string; expiresIn: number }
  | { ok: false; message: string }

/** 后台登录是否开启滑块验证码。在调用点读，后台改完立刻生效。 */
export function isLoginCaptchaEnabled(): boolean {
  return getSettingBoolean('LOGIN_CAPTCHA_ENABLED')
}

/** 允许的对齐误差（像素）。 */
function getTolerance(): number {
  return getSettingNumber('LOGIN_CAPTCHA_TOLERANCE')
}

/**
 * 归一化来源地址。
 *
 * 请求作用域里的 ip 是「代理链 + 直连地址」拼成的列表，取第一段即可：
 * 出题与登录是两次请求，整条链偶有出入时不该把人挡在门外，而第一段（最外层来源）是稳的。
 */
function normalizeIp(value: string): string {
  return String(value || '').split(',')[0].trim().toLowerCase()
}

/** 超出上限时丢掉最早插入的若干条。Map 按插入序迭代，过期时间又随插入递增，删最早插入的即删最先过期的。 */
function trim(store: Map<string, { expiresAt: number }>): void {
  if (store.size <= MAX_ENTRIES) return
  let excess = store.size - MAX_ENTRIES
  // 待删条数。
  for (const key of store.keys()) {
    store.delete(key)
    excess -= 1
    if (excess <= 0) break
  }
}

/** 清掉过期条目，并在异常膨胀时按插入顺序截断。 */
function sweep(): void {
  const now = Date.now()
  // 当前时间。
  for (const [key, value] of challenges) {
    if (value.expiresAt <= now) challenges.delete(key)
  }
  for (const [key, value] of tickets) {
    if (value.expiresAt <= now) tickets.delete(key)
  }
  trim(challenges)
  trim(tickets)
}

/** 出一道新题，并把答案留在服务端。 */
export function issueSliderCaptcha(ip: string): SliderCaptchaChallenge {
  sweep()

  const shape: PieceShape = {
    top: randomInt(2) === 0 ? 'bump' : 'socket',
    right: randomInt(2) === 0 ? 'bump' : 'socket'
  }
  // 本题的拼图轮廓。
  const answerX = randomInt(SPRITE_SIZE + 16, IMAGE_WIDTH - SPRITE_SIZE - 8 + 1)
  // 缺口横坐标。左边留出拼图块的起始位置，右边留一点余量，免得贴边。
  const pieceY = randomInt(8, IMAGE_HEIGHT - SPRITE_SIZE - 8 + 1)
  // 缺口纵坐标。

  const background = drawBackground()
  // 底图，随后会就地挖坑。
  const piece = cutPiece(background, shape, answerX, pieceY)
  // 抠出来的拼图块。
  const id = randomBytes(16).toString('hex')
  // 题号。

  challenges.set(id, { answerX, expiresAt: Date.now() + CHALLENGE_TTL_MS, ip: normalizeIp(ip) })

  return {
    id,
    background: toDataUrl(background),
    piece: toDataUrl(piece),
    width: IMAGE_WIDTH,
    height: IMAGE_HEIGHT,
    pieceSize: SPRITE_SIZE,
    pieceY,
    expiresIn: Math.floor(CHALLENGE_TTL_MS / 1000)
  }
}

/**
 * 判一道题，通过则签发一次性通行票。
 *
 * 一道题只判一次：进来先摘掉，无论对错。留着的话同一张图可以按容差步长扫一遍，
 * 二十来次必中，验证码就只是多点几下的事。判错要换图，代价落在攻击方身上——
 * 每次重试都得重新出题，而出题走的是限流管着的那条路。
 */
export function verifySliderCaptcha(input: SliderVerifyInput, ip: string): SliderVerifyResult {
  sweep()

  const id = typeof input.id === 'string' ? input.id : ''
  // 题号。
  const challenge = id ? challenges.get(id) : undefined
  // 对应的题面。
  if (challenge) challenges.delete(id)
  if (!challenge) return { ok: false, message: '验证已失效，请重新拖动' }
  if (challenge.expiresAt <= Date.now()) return { ok: false, message: '验证已超时，请重新拖动' }
  if (challenge.ip !== normalizeIp(ip)) return { ok: false, message: '验证来源已变化，请重新拖动' }

  const x = Number(input.x)
  // 提交的拼图块横坐标。
  const duration = Number(input.duration)
  // 拖动耗时（毫秒）。
  const points = Number(input.points)
  // 拖动轨迹的采样点数。
  if (!Number.isFinite(x)) return { ok: false, message: '验证参数不合法' }
  if (!Number.isFinite(duration) || duration < MIN_TRAIL_DURATION_MS || duration > MAX_TRAIL_DURATION_MS) {
    return { ok: false, message: '验证未通过，请重新拖动' }
  }
  if (!Number.isFinite(points) || points < MIN_TRAIL_POINTS) {
    return { ok: false, message: '验证未通过，请重新拖动' }
  }
  if (Math.abs(x - challenge.answerX) > getTolerance()) {
    return { ok: false, message: '拼图没对上，请重新拖动' }
  }

  const token = randomBytes(24).toString('hex')
  // 通行票。
  tickets.set(token, { expiresAt: Date.now() + TICKET_TTL_MS, ip: normalizeIp(ip) })
  return { ok: true, token, expiresIn: Math.floor(TICKET_TTL_MS / 1000) }
}

/**
 * 核销一张通行票：通过返回 null，不通过返回给用户看的提示语。
 *
 * 用后即焚，所以一张票只能换一次登录尝试。密码填错要重新拖——这正是要的效果，
 * 否则拿一张票就能在它的有效期里无限试密码，验证码等于没加。
 */
export function consumeCaptchaTicket(token: unknown, ip: string): string | null {
  sweep()

  const key = typeof token === 'string' ? token : ''
  // 提交的通行票。
  const ticket = key ? tickets.get(key) : undefined
  // 对应的票面。
  if (ticket) tickets.delete(key)
  if (!ticket) return '请先完成滑块验证'
  if (ticket.expiresAt <= Date.now()) return '滑块验证已过期，请重新验证'
  if (ticket.ip !== normalizeIp(ip)) return '滑块验证来源已变化，请重新验证'
  return null
}
