/**
 * AI 生视频（Agnes Video 2.5 Flash 一类的异步视频模型）。
 *
 * 与生图最大的不同是**异步**：提交后拿到的是一张任务单，视频要几十秒到几分钟才算完。
 * 所以这条链路拆成三段，客户端按顺序走：
 *   1. `POST /api/user/ai-chat/videos`        提交任务，拿 videoId
 *   2. `GET  /api/user/ai-chat/videos/:id`     轮询状态，每 1–2 秒一次，直到 completed / failed
 *   3. `GET  /api/user/ai-chat/videos/:id/content`  播放成品（服务端代理转发）
 *
 * **上游地址与密钥不出服务端**，与前两条 AI 链路同一条红线：
 *  - 提交与轮询都由服务端拿着自己的密钥去发，客户端只看到任务状态；
 *  - 成品视频走服务端的代理路由，客户端播放的是本服务器的地址，上游链接一个字节都不下发。
 *
 * 代理那条路由必须是**公开**的——`<video src>` 发不出自定义请求头，带不了票据。
 * 所以它用一次性签名 URL（见 buildContentSignature）：只有服务端在轮询到 completed 时
 * 才把这条 URL 返给客户端，别人拿不到签名就猜不出别人的视频。
 *
 * 参考图另有一步：上游要求「媒体 URL 可由 Agnes AI 服务公开访问」，data URL 不行。
 * 所以客户端先把图上传到这里（`POST /api/user/ai-chat/video-media`），服务端存下来并给一个
 * 公开可读的地址（`GET /media/ai-video-input/:file`），再把那个地址交给上游。
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Express, NextFunction, Request, Response } from 'express'
import { getDataDir } from './db'
import type { DbClient } from './db'
import {
  authenticateSignedRequest,
  currentUsageDate,
  parsePublicModelId,
  readProviders,
  releaseUsage,
  reserveUsage,
  resolveDailyLimit,
  takeMinuteSlot
} from './ai-chat'
import { getSettingNumber, getSettingString } from './settings'

/**
 * 提交任务的超时。
 *
 * 提交本身只是「把任务放到队列里」，正常秒回；给一分钟是留给上游排队慢的情况。
 * 真正的等待发生在后面的轮询里，不占这条连接。
 */
const CREATE_TIMEOUT_MS = 60 * 1000

/** 轮询是轻量 GET，超时给短一点，免得一条卡住的连接把轮询节奏拖垮。 */
const POLL_TIMEOUT_MS = 20 * 1000

/** 代理转发成品视频的等待上限。视频文件比图大，给宽一些。 */
const CONTENT_TIMEOUT_MS = 2 * 60 * 1000

/** 提示词长度上限。 */
const MAX_PROMPT_CHARS = 4000

/**
 * 参考图上限。
 *
 * 五张这个数有两个来源，刚好重合：上游的 Flash 校验项写死 `images length must not exceed 5`，
 * 而它的计费公式里「免费图片张数」也是 5。所以卡在 5 张既是接口能收，也是不产生图片超额费用。
 */
const MAX_REFERENCE_IMAGES = 5

/** 参考音频上限（Flash 规则）。 */
const MAX_REFERENCE_AUDIOS = 3

/** 单条媒体 URL 的长度上限。 */
const MAX_MEDIA_URL_CHARS = 2048

/** 参考图允许的时长（秒），以及默认值。上游收的是字符串。 */
const MIN_SECONDS = 4
const MAX_SECONDS = 12
const DEFAULT_SECONDS = '5'

/** 上游支持的画幅与默认值。 */
const ASPECT_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
const DEFAULT_ASPECT_RATIO = '16:9'

/** Flash 只出 720P；这个值写死，不开放给客户端传。 */
const VIDEO_SIZE = '720P'

/** 生成模式。 */
type VideoMode = 'text' | 'keyframe' | 'reference'

/** 上传的参考图：允许的类型、体积上限与保留时长。 */
const ALLOWED_IMAGE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
}
const MAX_MEDIA_BYTES = 8 * 1024 * 1024
/**
 * 上传的参考图保留多久。
 *
 * 它只在「提交任务 → 上游把图取走」这段时间里有用，正常几分钟就够；
 * 留 6 小时是给排长队的情况兜底。再久就是白占磁盘，所以每次上传顺手扫一遍过期的。
 */
const MEDIA_TTL_MS = 6 * 60 * 60 * 1000

/** 生成中的进度回调节奏提示，交给客户端决定轮询间隔。 */
export const VIDEO_POLL_INTERVAL_MS = 1500

/** 生视频接口所需的主服务依赖。 */
export type AiVideoRouteDependencies = {
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  getDb: () => DbClient
  getAuthenticatedUser: (authorization: string | undefined) => { id: number; username: string } | null
}

/** 服务端交给客户端的任务状态。**不含上游地址**。 */
export type AiVideoTaskView = {
  videoId: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  /** 0–100。 */
  progress: number
  seconds: string
  size: string
  /** 只在 completed 时给：本服务器的代理地址，带一次性签名。 */
  contentUrl: string
  /** 只在 failed 时给。 */
  error: string
}

/** 签名用的密钥：从 JWT_SECRET 派生，用途分开，免得把令牌签名密钥直接用在别处。 */
function getContentSecret(): string {
  const base = String(process.env.JWT_SECRET || '').trim() || 'toolzen-dev-secret'
  return createHmac('sha256', base).update('ai-video-content').digest('hex')
}

/** 内容地址的有效期。够用户看完并另存，又不会让抓到的链接长期有效。 */
const CONTENT_URL_TTL_MS = 6 * 60 * 60 * 1000

/** 给「哪个视频 + 哪个模型 + 什么时候过期」签一个名。 */
function buildContentSignature(videoId: string, model: string, expiresAt: number): string {
  return createHmac('sha256', getContentSecret())
    .update(`${videoId}|${model}|${expiresAt}`)
    .digest('hex')
}

/** 校验内容地址的签名；签名不对或已过期返回 false。 */
function verifyContentSignature(videoId: string, model: string, expiresAt: number, signature: string): boolean {
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false
  const expected = buildContentSignature(videoId, model, expiresAt)
  // 长度不等时 timingSafeEqual 会直接抛，先挡一道。
  if (expected.length !== signature.length) return false
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
}

/**
 * 从服务商地址推出上传接口与轮询接口的前缀。
 *
 * 上游这两条不在同一个前缀下：提交在 `<base>/videos`，轮询在 `<origin>/agnesapi`。
 * 所以这里取 URL 的 origin（丢掉路径里的 /v1），拼出轮询地址。
 * 服务商地址配的是完整基址（如 `https://apihub.agnes-ai.com/v1`），这样推是稳的。
 */
function resolveUpstreamEndpoints(baseUrl: string): { create: string; poll: string } | null {
  try {
    const url = new URL(baseUrl)
    // 服务商基址。
    return {
      create: `${baseUrl.replace(/\/+$/, '')}/videos`,
      poll: `${url.origin}/agnesapi`
    }
  } catch {
    return null
  }
}

/** 按官方状态收敛成四态。认不出来的当处理中，免得一次异常响应就被判死。 */
function normalizeStatus(raw: unknown): AiVideoTaskView['status'] {
  const value = String(raw ?? '').trim().toLowerCase()
  if (value === 'completed' || value === 'succeeded' || value === 'success') return 'completed'
  if (value === 'failed' || value === 'error' || value === 'cancelled' || value === 'canceled') return 'failed'
  if (value === 'pending' || value === 'queued') return 'pending'
  return 'processing'
}

/** 读进度；上游不给就按状态给个粗略值。 */
function normalizeProgress(raw: unknown, status: AiVideoTaskView['status']): number {
  const value = Number(raw)
  if (Number.isFinite(value)) return Math.max(0, Math.min(100, Math.round(value)))
  if (status === 'completed') return 100
  if (status === 'pending') return 0
  return 50
}

/** 从上游任务响应里取出视频地址。 */
function extractVideoUrl(payload: unknown): string {
  const container = payload as { url?: unknown; video_url?: unknown; data?: { url?: unknown } } | null
  const candidates = [container?.url, container?.video_url, container?.data?.url]
  // 上游可能把地址放在顶层或 data 里，逐个试。
  for (const candidate of candidates) {
    const value = String(candidate ?? '').trim()
    if (/^https?:\/\//i.test(value)) return value
  }
  return ''
}

/** 收窄时长：只接受 4–12 的整数，其余回默认值。 */
function normalizeSeconds(raw: unknown): string {
  const value = Number(raw)
  if (!Number.isFinite(value)) return DEFAULT_SECONDS
  const rounded = Math.round(value)
  if (rounded < MIN_SECONDS || rounded > MAX_SECONDS) return DEFAULT_SECONDS
  return String(rounded)
}

/** 收窄画幅：不在清单里就回默认值。 */
function normalizeAspectRatio(raw: unknown): string {
  const value = String(raw ?? '').trim()
  return ASPECT_RATIOS.includes(value) ? value : DEFAULT_ASPECT_RATIO
}

/** 收窄一组媒体 URL。 */
function normalizeMediaList(raw: unknown, max: number): string[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) return null
  if (raw.length > max) return null
  const result: string[] = []
  // 收窄后的地址。
  for (const item of raw) {
    const value = String(item ?? '').trim()
    if (!value || value.length > MAX_MEDIA_URL_CHARS) return null
    if (!/^https?:\/\//i.test(value)) return null
    result.push(value)
  }
  return result
}

/** 收窄单条媒体 URL；空值返回空串。 */
function normalizeMediaUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return ''
  const value = String(raw).trim()
  if (!value || value.length > MAX_MEDIA_URL_CHARS || !/^https?:\/\//i.test(value)) return null
  return value
}

/**
 * 校验模式与媒体的搭配。
 *
 * 上游对不同模式收哪些字段有硬性规定（text 不许带任何媒体、keyframe 必须给首或尾帧、
 * reference 至少要有一类参考）——在本地先挡一道，用户拿到的是一句看得懂的话，
 * 而不是上游回的一串字段名。
 */
function validateModeMedia(
  mode: VideoMode,
  media: { firstFrame: string; lastFrame: string; images: string[]; audios: string[] }
): string {
  const hasKeyframe = Boolean(media.firstFrame || media.lastFrame)
  const hasReference = Boolean(media.images.length || media.audios.length)
  const hasAnyMedia = hasKeyframe || hasReference

  if (mode === 'text') {
    return hasAnyMedia ? '文生视频模式下不能带首尾帧或参考素材' : ''
  }
  if (mode === 'keyframe') {
    if (!hasKeyframe) return '首尾帧模式需要至少提供一张首帧或尾帧'
    if (hasReference) return '首尾帧模式下不能带参考图片或音频'
    return ''
  }
  if (!hasReference) return '参考模式下需要至少上传一张参考图或一段参考音频'
  if (hasKeyframe) return '参考模式下不能带首尾帧'
  return ''
}

/** 参考图目录：与库文件同在 DATA_DIR 下（Docker 只挂了这一个卷）。 */
function getVideoInputDir(): string {
  return join(getDataDir(), 'ai-video-input')
}

/**
 * 清掉过期的参考图。
 *
 * 每次上传顺手扫一遍，不另起定时器：这个目录平时很小（几张图），扫一次是毫秒级的事，
 * 而多一个常驻定时器就多一处要跟着 DATA_DIR 与进程生命周期走的东西。
 */
function sweepVideoInput(now: number): void {
  const dir = getVideoInputDir()
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const filePath = join(dir, name)
    // 待检查的文件。
    try {
      if (now - statSync(filePath).mtimeMs > MEDIA_TTL_MS) unlinkSync(filePath)
    } catch {
      // 别的进程正在删同一个文件时忽略即可。
    }
  }
}

/** 文件名只允许「十六进制 token + 白名单扩展名」，把路径穿越挡在拼接之前。 */
function isSafeMediaName(name: string): boolean {
  return /^[0-9a-f]{32}\.(png|jpg|webp)$/.test(name)
}

/** 解析 data URL，取出 MIME 与字节。 */
function parseImageDataUrl(raw: unknown): { mime: string; bytes: Buffer } | null {
  const value = String(raw ?? '')
  const matched = /^data:([a-z0-9/+.-]+);base64,(.+)$/i.exec(value)
  // data URL 的两段：MIME 与 base64 正文。
  if (!matched) return null
  const mime = matched[1].toLowerCase()
  if (!ALLOWED_IMAGE_MIME[mime]) return null
  let bytes: Buffer
  try {
    bytes = Buffer.from(matched[2], 'base64')
  } catch {
    return null
  }
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) return null
  return { mime, bytes }
}

export function registerAiVideoRoutes(app: Express, dependencies: AiVideoRouteDependencies): void {
  const { ok, getDb, getAuthenticatedUser } = dependencies

  /**
   * 上传一张参考图，换回一个上游能公开取到的地址。
   *
   * 走的是已登录用户的普通令牌（不是签名票据）：这一步只往本地磁盘写文件，
   * 不碰上游、不占 AI 额度，没必要为它多签一次名。
   */
  app.post('/api/user/ai-chat/video-media', async (request: Request, response: Response) => {
    const user = getAuthenticatedUser(request.headers.authorization)
    // 当前登录用户。
    if (!user) {
      response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
      return
    }

    const parsed = parseImageDataUrl((request.body || {}).dataUrl)
    // 解析出的图片。
    if (!parsed) {
      response.status(400).json({ code: 400, message: '只接受 PNG / JPEG / WebP 图片，且单张不超过 8MB', data: null })
      return
    }

    const now = Date.now()
    sweepVideoInput(now)
    const dir = getVideoInputDir()
    mkdirSync(dir, { recursive: true })
    const fileName = `${randomBytes(16).toString('hex')}.${ALLOWED_IMAGE_MIME[parsed.mime]}`
    // 随机文件名：它同时是公开读取的凭据，不能猜得出来。
    writeFileSync(join(dir, fileName), parsed.bytes)

    response.json(ok({ url: `${resolvePublicOrigin(request)}/media/ai-video-input/${fileName}` }))
  })

  /**
   * 公开读取参考图。**故意不鉴权**：上游服务要来取这张图，它没有我们的登录态。
   * 安全性靠文件名里的 128 位随机串——猜不出来就取不到。
   */
  app.get('/media/ai-video-input/:file', (request: Request, response: Response) => {
    const fileName = String(request.params.file || '')
    // 文件名参数。
    if (!isSafeMediaName(fileName)) {
      response.status(404).end()
      return
    }
    const filePath = join(getVideoInputDir(), fileName)
    // 目标文件绝对路径。
    if (!existsSync(filePath)) {
      response.status(404).end()
      return
    }
    // 显式声明类型并禁掉嗅探：这个目录里的内容会被浏览器直接打开，
    // 不能让一个后缀没对上内容的文件被当成 HTML 执行。
    const ext = fileName.split('.').pop() as keyof typeof ALLOWED_IMAGE_MIME | undefined
    // 扩展名。
    const mime = Object.entries(ALLOWED_IMAGE_MIME).find(([, suffix]) => suffix === ext)?.[0] || 'application/octet-stream'
    response.setHeader('Content-Type', mime)
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, max-age=600')
    response.sendFile(filePath)
  })

  /** 提交一个生视频任务。 */
  app.post('/api/user/ai-chat/videos', async (request: Request, response: Response, next: NextFunction) => {
    const ticket = authenticateSignedRequest(request, response)
    // 通过签名校验的票据；失败时响应已经写好。
    if (!ticket) return

    const body = (request.body || {}) as Record<string, unknown>
    // 请求体。
    const parsedModel = parsePublicModelId(String(body.model || ''))
    // 解析出的服务商与上游模型名。
    if (!parsedModel) {
      response.status(400).json({ code: 400, message: '请求的模型不在可选清单内', data: null })
      return
    }

    const prompt = String(body.prompt || '').trim().slice(0, MAX_PROMPT_CHARS)
    // 提示词。
    if (!prompt) {
      response.status(400).json({ code: 400, message: '请填写提示词', data: null })
      return
    }

    const mode = String(body.mode || 'text').trim() as VideoMode
    // 生成模式。
    if (mode !== 'text' && mode !== 'keyframe' && mode !== 'reference') {
      response.status(400).json({ code: 400, message: '生成模式不合法', data: null })
      return
    }

    const firstFrame = normalizeMediaUrl(body.firstFrame)
    const lastFrame = normalizeMediaUrl(body.lastFrame)
    const images = normalizeMediaList(body.images, MAX_REFERENCE_IMAGES)
    const audios = normalizeMediaList(body.audios, MAX_REFERENCE_AUDIOS)
    // 各类媒体素材。
    if (firstFrame === null || lastFrame === null || images === null || audios === null) {
      response.status(400).json({ code: 400, message: `参考图片最多 ${MAX_REFERENCE_IMAGES} 张、参考音频最多 ${MAX_REFERENCE_AUDIOS} 段，且都必须是 http(s) 地址`, data: null })
      return
    }

    const modeError = validateModeMedia(mode, { firstFrame, lastFrame, images, audios })
    // 模式与媒体的搭配错误。
    if (modeError) {
      response.status(400).json({ code: 400, message: modeError, data: null })
      return
    }

    const db = getDb()
    // 当前数据库客户端。
    const provider = (await readProviders(db, true)).find((item) => item.id === parsedModel.providerId)
    // 这个模型属于哪家服务商。
    const modelConfig = provider ? provider.models.find((item) => item.id === parsedModel.modelId) : null
    // 清单里对应的那一项。
    if (!provider || !provider.baseUrl || !provider.apiKey || !modelConfig || modelConfig.kind !== 'video') {
      response.status(400).json({ code: 400, message: '请求的模型不是可用的生视频模型', data: null })
      return
    }

    const endpoints = resolveUpstreamEndpoints(provider.baseUrl)
    // 上游的提交与轮询地址。
    if (!endpoints) {
      response.status(400).json({ code: 400, message: '服务商地址不合法', data: null })
      return
    }

    const rateLimit = getSettingNumber('AI_CHAT_RATE_LIMIT_PER_MINUTE')
    // 每分钟请求上限。
    if (!takeMinuteSlot(ticket.userId, rateLimit)) {
      response.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试', data: null })
      return
    }

    const date = currentUsageDate()
    // 今天的用量日期。
    const dailyLimit = await resolveDailyLimit(db, ticket.userId, provider.id, parsedModel.modelId, modelConfig)
    // 这个账号在这个视频模型上的可用次数；负数表示不限量。
    const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, 512)
    // 经过代理解析后的来源地址链。
    if (!(await reserveUsage(db, ticket.userId, date, provider.id, parsedModel.modelId, dailyLimit, ip))) {
      response.status(429).json({
        code: 429,
        message: `「${modelConfig.label}」今日免费次数已用完（${dailyLimit} 次），可以换个模型，或明天再试`,
        data: null
      })
      return
    }

    const upstreamBody: Record<string, unknown> = {
      model: parsedModel.modelId,
      prompt,
      mode,
      seconds: normalizeSeconds(body.seconds),
      size: VIDEO_SIZE,
      aspect_ratio: normalizeAspectRatio(body.aspectRatio),
      n: 1
    }
    // 发给上游的请求体。
    if (mode === 'keyframe') {
      if (firstFrame) upstreamBody.first_frame = firstFrame
      if (lastFrame) upstreamBody.last_frame = lastFrame
    }
    if (mode === 'reference') {
      if (images.length) upstreamBody.images = images
      if (audios.length) upstreamBody.audios = audios
    }

    const controller = new AbortController()
    // 上游请求的中断控制器。
    const timer = setTimeout(() => controller.abort(), CREATE_TIMEOUT_MS)
    // 提交超时定时器。
    try {
      // 与另外两条链路一样逐个密钥试：某个 key 被限流 / 失效就换下一个。
      let upstream: Awaited<ReturnType<typeof fetch>> | null = null
      let lastStatus = 0
      let lastDetail = ''
      for (const candidate of provider.apiKeys) {
        const attempt = await fetch(endpoints.create, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${candidate}`
          },
          body: JSON.stringify(upstreamBody),
          signal: controller.signal
        })
        if (attempt.ok) {
          upstream = attempt
          break
        }
        lastStatus = attempt.status
        lastDetail = await attempt.text().catch(() => '')
        if (controller.signal.aborted) break
      }

      if (!upstream) {
        await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
        response.status(502).json({
          code: 502,
          message: `上游服务返回异常（HTTP ${lastStatus}）${lastDetail ? '：' + lastDetail.slice(0, 300) : ''}`,
          data: null
        })
        return
      }

      const payload = (await upstream.json().catch(() => null)) as Record<string, unknown> | null
      // 上游响应体。
      const videoId = String(payload?.video_id || payload?.id || payload?.task_id || '').trim()
      // 任务标识：上游三个字段里哪一个有值就用哪一个。
      if (!videoId) {
        await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
        response.status(502).json({ code: 502, message: '上游没有返回任务标识', data: null })
        return
      }

      response.json(ok({ videoId, status: normalizeStatus(payload?.status), seconds: String(upstreamBody.seconds), size: VIDEO_SIZE }))
    } catch (error) {
      await releaseUsage(db, ticket.userId, date, provider.id, parsedModel.modelId)
      response.status(502).json({
        code: 502,
        message: `提交生视频任务失败：${error instanceof Error ? error.message : String(error)}`,
        data: null
      })
    } finally {
      clearTimeout(timer)
    }
  })

  /**
   * 轮询一个生视频任务。
   *
   * 用 POST 而不是 GET：签名覆盖「时间戳 + nonce + 请求体摘要」，而 GET 没有请求体时
   * express.json 给的是 `{}`，摘要该按空串还是按 `{}` 算就成了一个只有读源码才知道的隐约定。
   * 统一走带 body 的 POST，两边算的是同一份东西。
   */
  app.post('/api/user/ai-chat/videos/:videoId', async (request: Request, response: Response) => {
    const ticket = authenticateSignedRequest(request, response)
    // 通过签名校验的票据。
    if (!ticket) return

    const videoId = String(request.params.videoId || '').trim().slice(0, 200)
    // 任务标识。
    const model = String((request.body || {}).model || '')
    // 这次任务用的模型（轮询地址要带上它）。
    const parsedModel = parsePublicModelId(model)
    if (!videoId || !parsedModel) {
      response.status(400).json({ code: 400, message: '任务参数不合法', data: null })
      return
    }

    const db = getDb()
    // 当前数据库客户端。
    const provider = (await readProviders(db, true)).find((item) => item.id === parsedModel.providerId)
    // 这个模型属于哪家服务商。
    const modelConfig = provider ? provider.models.find((item) => item.id === parsedModel.modelId) : null
    // 清单里对应的那一项。
    if (!provider || !provider.baseUrl || !provider.apiKey || !modelConfig || modelConfig.kind !== 'video') {
      response.status(400).json({ code: 400, message: '请求的模型不是可用的生视频模型', data: null })
      return
    }

    const endpoints = resolveUpstreamEndpoints(provider.baseUrl)
    // 上游地址。
    if (!endpoints) {
      response.status(400).json({ code: 400, message: '服务商地址不合法', data: null })
      return
    }

    const controller = new AbortController()
    // 上游请求的中断控制器。
    const timer = setTimeout(() => controller.abort(), POLL_TIMEOUT_MS)
    // 轮询超时定时器。
    try {
      const query = new URLSearchParams({ video_id: videoId, model_name: parsedModel.modelId })
      // 轮询参数：带上 model_name 才在 keyframe / reference 模式下有效。
      const upstream = await fetch(`${endpoints.poll}?${query.toString()}`, {
        headers: { Authorization: `Bearer ${provider.apiKey}` },
        signal: controller.signal
      })
      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => '')
        response.status(502).json({
          code: 502,
          message: `查询任务失败（HTTP ${upstream.status}）${detail ? '：' + detail.slice(0, 300) : ''}`,
          data: null
        })
        return
      }

      const payload = (await upstream.json().catch(() => null)) as Record<string, unknown> | null
      // 上游任务状态。
      const status = normalizeStatus(payload?.status)
      // 收敛后的状态。
      const view: AiVideoTaskView = {
        videoId,
        status,
        progress: normalizeProgress(payload?.progress, status),
        seconds: String(payload?.seconds || DEFAULT_SECONDS),
        size: String(payload?.size || VIDEO_SIZE),
        contentUrl: '',
        error: status === 'failed' ? String((payload?.error as { message?: unknown } | null)?.message || '生成失败') : ''
      }
      // 给客户端的视图。
      // 完成时才给内容地址，并且当场签一次名：地址只在服务端生成，
      // 别人猜不到别人的 videoId 对应哪个签名。
      if (status === 'completed') {
        const expiresAt = Date.now() + CONTENT_URL_TTL_MS
        // 这条地址的过期时刻。
        const signature = buildContentSignature(videoId, model, expiresAt)
        // 一次性签名。
        const contentQuery = new URLSearchParams({ model, exp: String(expiresAt), sig: signature })
        view.contentUrl = `/api/user/ai-chat/videos/${encodeURIComponent(videoId)}/content?${contentQuery.toString()}`
      }

      response.json(ok(view))
    } catch (error) {
      response.status(502).json({
        code: 502,
        message: `查询任务失败：${error instanceof Error ? error.message : String(error)}`,
        data: null
      })
    } finally {
      clearTimeout(timer)
    }
  })

  /**
   * 代理转发成品视频。
   *
   * **公开路由**（不做票据校验）：`<video src>` 带不了自定义请求头。安全性靠 query 里的
   * 一次性签名（见 buildContentSignature），签名由服务端在轮询到 completed 时签发。
   *
   * 上游地址在这条路由里现查现用：先按 videoId 向上游要一次当前地址，再把字节转给客户端。
   * 这样一来上游链接既不下发给客户端，也不必落在库里——它本来就带过期时间，存下来也没意义。
   */
  app.get('/api/user/ai-chat/videos/:videoId/content', async (request: Request, response: Response) => {
    const videoId = String(request.params.videoId || '').trim().slice(0, 200)
    // 任务标识。
    const model = String(request.query.model || '')
    // 任务用的模型。
    const expiresAt = Number(request.query.exp)
    // 签名过期时刻。
    const signature = String(request.query.sig || '')
    // 签名。
    if (!videoId || !model || !verifyContentSignature(videoId, model, expiresAt, signature)) {
      response.status(403).json({ code: 403, message: '视频地址无效或已过期', data: null })
      return
    }

    const parsedModel = parsePublicModelId(model)
    // 解析出的服务商与上游模型名。
    if (!parsedModel) {
      response.status(400).json({ code: 400, message: '任务参数不合法', data: null })
      return
    }

    const db = getDb()
    // 当前数据库客户端。
    const provider = (await readProviders(db, true)).find((item) => item.id === parsedModel.providerId)
    // 这个模型属于哪家服务商。
    if (!provider || !provider.baseUrl || !provider.apiKey) {
      response.status(400).json({ code: 400, message: '请求的模型不可用', data: null })
      return
    }
    const endpoints = resolveUpstreamEndpoints(provider.baseUrl)
    // 上游地址。
    if (!endpoints) {
      response.status(400).json({ code: 400, message: '服务商地址不合法', data: null })
      return
    }

    const controller = new AbortController()
    // 上游请求的中断控制器。
    const timer = setTimeout(() => controller.abort(), CONTENT_TIMEOUT_MS)
    // 超时定时器。
    // 客户端断开（关掉播放器）时立刻放弃上游请求。
    const onClientClose = (): void => controller.abort()
    response.on('close', onClientClose)

    try {
      const query = new URLSearchParams({ video_id: videoId, model_name: parsedModel.modelId })
      // 查询参数。
      const statusResponse = await fetch(`${endpoints.poll}?${query.toString()}`, {
        headers: { Authorization: `Bearer ${provider.apiKey}` },
        signal: controller.signal
      })
      if (!statusResponse.ok) {
        response.status(502).json({ code: 502, message: '取视频地址失败', data: null })
        return
      }
      const source = extractVideoUrl(await statusResponse.json().catch(() => null))
      // 上游给的视频地址。
      if (!source) {
        response.status(404).json({ code: 404, message: '视频还没生成好，或上游没有提供地址', data: null })
        return
      }

      // 转发客户端的 Range 请求头：播放器拖动进度条时要靠它。
      const range = String(request.headers.range || '')
      // 客户端的字节范围请求。
      const videoResponse = await fetch(source, {
        headers: range ? { Range: range } : {},
        signal: controller.signal
      })
      if (!videoResponse.ok && videoResponse.status !== 206) {
        response.status(502).json({ code: 502, message: '取视频内容失败', data: null })
        return
      }

      response.status(videoResponse.status)
      // 原样透传上游的内容类型、长度与范围信息，播放器才能正常拖动。
      for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const value = videoResponse.headers.get(header)
        if (value) response.setHeader(header, value)
      }
      if (!videoResponse.headers.get('content-type')) response.setHeader('Content-Type', 'video/mp4')
      response.setHeader('Cache-Control', 'private, max-age=3600')

      const body = videoResponse.body
      // 上游响应体。
      if (!body) {
        response.status(502).json({ code: 502, message: '上游没有返回视频内容', data: null })
        return
      }
      // 直接流转发，不整段读进内存：视频可能几十兆，落内存会在并发时顶爆。
      await new Promise<void>((done, fail) => {
        Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
          .on('error', fail)
          .on('end', done)
          .pipe(response)
      })
    } catch (error) {
      if (controller.signal.aborted) {
        if (!response.writableEnded) response.end()
        return
      }
      if (!response.headersSent) {
        response.status(502).json({ code: 502, message: `转发视频失败：${error instanceof Error ? error.message : String(error)}`, data: null })
      } else if (!response.writableEnded) {
        response.end()
      }
    } finally {
      clearTimeout(timer)
      response.off('close', onClientClose)
    }
  })
}

/** 推导服务对外的根地址：优先用后台配的公开地址，没配就按请求的 Host 推。 */
function resolvePublicOrigin(request: Request): string {
  const configured = getSettingString('SITE_PUBLIC_URL').replace(/\/+$/, '')
  // 后台配置的公开地址。
  if (configured) return configured
  const host = request.get('host') || 'localhost'
  // 当前请求主机。
  return `${request.protocol}://${host}`
}

/** 参考图目录的绝对路径；导出给测试与运维查目录用。 */
export function getVideoInputAbsoluteDir(): string {
  return resolve(getVideoInputDir())
}
