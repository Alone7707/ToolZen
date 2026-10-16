/**
 * AI 翻译平台服务：服务端持有翻译上游的地址与密钥，代已登录用户调用，按天计**翻译自己的**额度。
 *
 * 与 ai-chat.ts 的关系：**票据与每分钟限流这两样机制直接复用那边的助手**
 * （票据只认账号、不认接口，所以两边换来的票是同一批，校验也走同一份代码）。
 * 不同的有两处：
 *  1. 「上游从哪来」——对话读服务商列表，翻译读自己那一组配置（见 settings.ts 的 AI_TRANSLATE_*）；
 *  2. 「额度记在哪」——翻译有自己的 ai_translate_usage 表与 users.ai_translate_daily_limit 字段，
 *     不从插件那档共用额度里扣。翻译会被高频调用，共用的话跑得多就把用户当天**其它插件**的
 *     次数吃掉了，而用户完全看不出是翻译干的。
 *
 * 密钥不出服务端：客户端只会拿到「开没开、今天还剩几次」。
 */
import type { Express, NextFunction, Request, Response } from 'express'
import type { DbClient } from './db'
import { authenticateSignedRequest, currentUsageDate, issueTicket, takeMinuteSlot } from './ai-chat'
import { getSettingBoolean, getSettingNumber, getSettingString } from './settings'

/** 上游请求超时。翻译是长文一次性返回，留够时间；真实上限由客户端的中断兜底。 */
const UPSTREAM_TIMEOUT_MS = 5 * 60 * 1000

/** 一次请求最多带几条消息。翻译只需要「系统提示 + 待译文本」两条，留些余量给将来的多轮改写。 */
const MAX_MESSAGES = 8

/** 单条消息的字符上限。 */
const MAX_MESSAGE_CHARS = 40000

/** 允许透传给上游的采样参数范围，与 ai-chat 的口径一致。 */
const MIN_TEMPERATURE = 0
const MAX_TEMPERATURE = 2

/** AI 翻译接口所需的主服务依赖。 */
export type AiTranslateRouteDependencies = {
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  getDb: () => DbClient
  getAuthenticatedUser: (authorization: string | undefined) => { id: number; username: string } | null
}

/** 翻译额度的今日快照，下发给客户端显示剩余次数。 */
export type AiTranslateQuota = {
  /** 今天的额度上限；负数表示不限量。 */
  dailyLimit: number
  /** 今天已经用掉的次数。 */
  usedToday: number
  /** 还能用几次；不限量时为 0（含义由 unlimited 决定）。 */
  remaining: number
  /** 是否不限量（limit < 0）。 */
  unlimited: boolean
}

/** 下发给客户端的翻译服务状态。**不含地址、密钥与模型名**。 */
export type AiTranslateConfigPayload = {
  enabled: boolean
  /** 不可用时的原因，直接展示给用户。 */
  reason: string
  /** 翻译这一档的今日额度。与 AI 对话、插件 AI 是三笔分开的账。 */
  quota: AiTranslateQuota
  /** 签名票据，之后每次流式请求都要用它签。 */
  ticket: string
  /**
   * 一次性签名密钥。只在换票时下发一次，之后服务端只在内存里留着做校验。
   * 它本身不能调接口——还得配上时间戳、nonce 与请求体摘要签出来的签名。
   */
  signKey: string
  expiresAt: number
}

/** 读账号自己那一层的翻译额度。返回 null 表示这个账号没单独设过。 */
async function readTranslateAccountLimit(db: DbClient, userId: number): Promise<number | null> {
  const rows = await db.query<{ ai_translate_daily_limit: number | null }>(
    'SELECT ai_translate_daily_limit FROM users WHERE id = ?',
    [userId]
  )
  const raw = rows[0] ? rows[0].ai_translate_daily_limit : null
  // 账号自己的翻译额度；没设过是 null。
  return raw === null || raw === undefined ? null : Number(raw)
}

/**
 * 定下这个账号今天能用几次翻译。-1 表示不限量。
 *
 * 账号单独设过就**以它为准**（覆盖全局默认，而不是与全局取严）：
 * 翻译只有两层，管理员在用户管理里显式填的那个数就是他要的次数——想收紧填小、
 * 想放开填大、填 -1 就是不限量。若改成「两层取严」，负数按惯例不参与取严，
 * 于是「-1」与「填得比默认大」这两种永远生效不了，那个设置项就只剩往下压一个用途了。
 */
async function resolveTranslateLimit(db: DbClient, userId: number): Promise<number> {
  const accountLimit = await readTranslateAccountLimit(db, userId)
  // 账号那一层的设定；null 表示没单独设过。
  if (accountLimit !== null) return accountLimit < 0 ? -1 : Math.trunc(accountLimit)
  return getSettingNumber('AI_TRANSLATE_DAILY_FREE_LIMIT')
}

/**
 * 占用一次翻译额度；额度用完返回 false。
 *
 * 与插件那档同一手法：先 INSERT ... DO NOTHING 保证今天有行，再用带 `count < ?` 条件的
 * 原子 UPDATE 占位，并发的多个请求不会一起挤过限流线。
 */
async function reserveTranslateUsage(db: DbClient, userId: number, date: string, limit: number, ip: string): Promise<boolean> {
  await db.exec(
    `INSERT INTO ai_translate_usage (user_id, usage_date, count, last_ip)
     VALUES (?, ?, 0, ?)
     ON CONFLICT(user_id, usage_date) DO NOTHING`,
    [userId, date, ip]
  )
  if (limit < 0) {
    await db.exec(
      'UPDATE ai_translate_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ?',
      [ip, userId, date]
    )
    return true
  }
  const result = await db.exec(
    'UPDATE ai_translate_usage SET count = count + 1, last_ip = ? WHERE user_id = ? AND usage_date = ? AND count < ?',
    [ip, userId, date, limit]
  )
  return Number(result.affectedRows || 0) > 0
}

/** 上游调用失败时把占用的翻译额度退回去，避免用户为一次失败请求买单。 */
async function releaseTranslateUsage(db: DbClient, userId: number, date: string): Promise<void> {
  await db.exec(
    'UPDATE ai_translate_usage SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END WHERE user_id = ? AND usage_date = ?',
    [userId, date]
  )
}

/** 读翻译额度今天的快照，供 config 下发给客户端显示剩余次数。 */
async function readTranslateQuota(db: DbClient, userId: number, date: string): Promise<AiTranslateQuota> {
  const rows = await db.query<{ count: number }>(
    'SELECT count FROM ai_translate_usage WHERE user_id = ? AND usage_date = ?',
    [userId, date]
  )
  const used = rows[0] ? Number(rows[0].count) : 0
  // 今天已用次数。
  const limit = await resolveTranslateLimit(db, userId)
  // 今天这一档的上限。
  return {
    dailyLimit: limit,
    usedToday: used,
    unlimited: limit < 0,
    remaining: limit < 0 ? 0 : Math.max(0, limit - used)
  }
}

/** 收窄后的消息。 */
type NormalizedMessage = { role: 'system' | 'user' | 'assistant'; content: string }

/**
 * 校验客户端提交的消息数组。
 *
 * 与对话那边不同，这里**不接受** tool 角色与多模态内容：翻译只要纯文本，
 * 收窄成最小形状，能少一个可被滥用的入口是一个。
 */
function normalizeMessages(raw: unknown): NormalizedMessage[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) return null
  const normalized: NormalizedMessage[] = []
  // 收窄结果。
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const role = String((item as { role?: unknown }).role || '')
    // 这一条的角色。
    const content = (item as { content?: unknown }).content
    if (role !== 'user' && role !== 'assistant' && role !== 'system') return null
    if (typeof content !== 'string') return null
    if (!content.length || content.length > MAX_MESSAGE_CHARS) return null
    normalized.push({ role, content })
  }
  return normalized
}

/** 读取温度；不合法就返回 null（调用方不传这一项，交给上游默认）。 */
function readTemperature(raw: unknown): number | null {
  const value = Number(raw)
  if (!Number.isFinite(value) || value < MIN_TEMPERATURE || value > MAX_TEMPERATURE) return null
  return value
}

/**
 * 读取输出长度上限；不合法返回 null。
 *
 * 长文译成另一种语言时字符数会涨，客户端按原文长度估一个上限传上来，避免被上游默认值截断。
 * 不在这里另设天花板：真要挡住滥用，该挡的是消息内容长度（见 MAX_MESSAGE_CHARS）。
 */
function readMaxTokens(raw: unknown): number | null {
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return null
  return Math.floor(value)
}

/**
 * 拼出上游的对话补全地址。
 *
 * 容忍管理员把整条路径粘进来（`…/v4/chat/completions`）：那种写法照原样用，
 * 再补一次会得到 `/chat/completions/chat/completions`，回一个让人摸不着头脑的 404。
 */
function buildEndpoint(baseUrl: string): string {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (!base) return ''
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`
}

/**
 * 把 HTTP 状态码转成一句用户能看懂的话。
 *
 * 详情里的模型名要遮蔽：模型由后台决定，用户不该知道用的是哪个。
 * 上游的报错偏偏最爱带上它（`The model xxx does not exist`），不处理就白藏了。
 */
function describeUpstreamError(status: number, detail: string, model: string): string {
  const masked = maskModelName(detail, model).slice(0, 300)
  // 遮蔽并截断后的详情。
  const suffix = masked ? `：${masked}` : ''
  if (status === 401 || status === 403) return `翻译服务密钥无效或无权访问该模型${suffix}`
  if (status === 404) return `翻译服务地址或模型不存在${suffix}`
  if (status === 429) return `翻译服务触发限流，请稍后重试${suffix}`
  if (status >= 500) return `翻译服务暂时不可用（HTTP ${status}）${suffix}`
  return `翻译请求失败（HTTP ${status}）${suffix}`
}

/** 把文本里出现的模型名换成一个不含信息的说法。 */
function maskModelName(text: string, model: string): string {
  if (!text || !model) return text
  return text.split(model).join('当前模型')
}

export function registerAiTranslateRoutes(app: Express, dependencies: AiTranslateRouteDependencies): void {
  const { ok, getDb, getAuthenticatedUser } = dependencies

  /**
   * 翻译服务状态与票据。
   *
   * 与对话那条 config 分开：翻译有自己的开关（AI_TRANSLATE_ENABLED），
   * 「对话关了但翻译开着」是合法状态，反之亦然。
   */
  app.get('/api/user/ai-translate/config', async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = getAuthenticatedUser(request.headers.authorization)
      // 当前登录用户。
      if (!user) {
        response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
        return
      }

      const db = getDb()
      // 当前数据库客户端。
      const enabled = getSettingBoolean('AI_TRANSLATE_ENABLED')
      // 翻译服务开关。
      const baseUrl = getSettingString('AI_TRANSLATE_BASE_URL').trim()
      // 上游地址。
      const apiKey = getSettingString('AI_TRANSLATE_API_KEY').trim()
      // 上游密钥。
      // 模型名刻意不读也不下发：用户不该知道用的是哪个模型，抓包也拿不到。

      const quota = await readTranslateQuota(db, user.id, currentUsageDate())
      // 翻译这一档的今日额度。
      const payload: AiTranslateConfigPayload = {
        enabled: false,
        reason: '',
        quota,
        ticket: '',
        signKey: '',
        expiresAt: 0
      }

      if (!enabled) {
        payload.reason = '管理员尚未开启 AI 翻译'
      } else if (!baseUrl || !apiKey) {
        payload.reason = '管理员还没填翻译服务的地址或密钥'
      }

      if (!payload.reason) {
        const issued = issueTicket(user.id, Date.now())
        // 新签发的票据。
        payload.enabled = true
        payload.ticket = issued.value
        payload.signKey = issued.ticket.signKey
        payload.expiresAt = issued.ticket.expiresAt
      }

      response.json(ok(payload))
    } catch (error) {
      next(error)
    }
  })

  /**
   * 流式翻译。
   *
   * 上游地址与密钥在这一层才取出来——客户端从头到尾都碰不到它们，
   * 抓包只能看到本服务器的地址。
   */
  app.post('/api/user/ai-translate/stream', async (request: Request, response: Response, next: NextFunction) => {
    const ticket = authenticateSignedRequest(request, response)
    // 通过签名校验的票据；失败时响应已经写好。
    if (!ticket) return

    const baseUrl = getSettingString('AI_TRANSLATE_BASE_URL').trim()
    // 上游地址基址。
    const apiKey = getSettingString('AI_TRANSLATE_API_KEY').trim()
    // 上游密钥。
    const model = getSettingString('AI_TRANSLATE_MODEL').trim() || 'glm-4.7-flash'
    // 上游模型名。
    const endpoint = buildEndpoint(baseUrl)
    // 上游对话补全地址。
    if (!getSettingBoolean('AI_TRANSLATE_ENABLED') || !endpoint || !apiKey) {
      response.status(503).json({ code: 503, message: 'AI 翻译服务未配置或已停用', data: null })
      return
    }

    const body = (request.body || {}) as Record<string, unknown>
    // 请求体。
    const messages = normalizeMessages(body.messages)
    // 收窄后的消息数组。
    if (!messages) {
      response.status(400).json({ code: 400, message: '翻译内容不合法', data: null })
      return
    }

    const rateLimit = getSettingNumber('AI_CHAT_RATE_LIMIT_PER_MINUTE')
    // 每分钟请求上限：与对话共用同一个限流窗口，翻译刷得再快也超不过它。
    if (!takeMinuteSlot(ticket.userId, rateLimit)) {
      response.status(429).json({ code: 429, message: '请求过于频繁，请稍后再试', data: null })
      return
    }

    const db = getDb()
    // 当前数据库客户端。
    const date = currentUsageDate()
    // 今天的用量日期。
    const limit = await resolveTranslateLimit(db, ticket.userId)
    // 这个账号今天这一档的翻译上限（账号单独设过就以它为准）；负数表示不限量。
    const ip = (Array.isArray(request.ips) && request.ips.length ? request.ips.join(', ') : request.ip || 'unknown').slice(0, 512)
    // 经过代理解析后的来源地址链。

    if (!(await reserveTranslateUsage(db, ticket.userId, date, limit, ip))) {
      // 说明扣的是翻译额度、且不影响另两档——否则用户会以为对话或其它插件的次数没了。
      response.status(429).json({
        code: 429,
        message: `今日翻译次数已用完（${limit} 次），明天恢复；AI 对话与其它插件的额度不受影响`,
        data: null
      })
      return
    }

    const temperature = readTemperature(body.temperature)
    // 采样温度；不合法就不传，交给上游默认。
    const maxTokens = readMaxTokens(body.maxTokens)
    // 输出长度上限；同上。
    const abortController = new AbortController()
    // 上游请求的中断控制器。
    const timeoutTimer = setTimeout(() => abortController.abort(), UPSTREAM_TIMEOUT_MS)
    // 上游超时定时器。
    let reserved = true
    // 是否已经占用了额度，用于失败时回滚。
    const onClientClose = (): void => abortController.abort()
    // 客户端断开（用户点了停止、窗口关了）时立刻放弃上游请求。
    response.on('close', onClientClose)

    try {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          ...(temperature === null ? {} : { temperature }),
          ...(maxTokens === null ? {} : { max_tokens: maxTokens })
        }),
        signal: abortController.signal
      })

      if (!upstream.ok || !upstream.body) {
        const detail = await upstream.text().catch(() => '')
        // 上游给的错误正文。
        await releaseTranslateUsage(db, ticket.userId, date)
        reserved = false
        response.status(502).json({ code: 502, message: describeUpstreamError(upstream.status, detail, model), data: null })
        return
      }

      response.status(200)
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      response.setHeader('Cache-Control', 'no-cache, no-transform')
      response.setHeader('Connection', 'keep-alive')
      // 反代（nginx 之类）默认会缓冲响应，不关掉的话逐字输出会被攒成一坨再吐出来。
      response.setHeader('X-Accel-Buffering', 'no')
      response.flushHeaders()

      const upstreamBody = upstream.body
      // 上游响应体；显式判空是因为 TS 不会把上面的非空收窄带过 for await。
      for await (const chunk of upstreamBody) {
        response.write(chunk)
      }
      response.end()
    } catch (error) {
      // 用户主动停止不算失败：上游请求已经中断，这一轮不该把额度扣掉。
      const aborted = abortController.signal.aborted || (error instanceof Error && error.name === 'AbortError')
      if (reserved && !response.headersSent) {
        await releaseTranslateUsage(db, ticket.userId, date)
        response.status(aborted ? 499 : 502).json({
          code: aborted ? 499 : 502,
          message: aborted ? '请求已取消' : '翻译服务连接失败',
          data: null
        })
        return
      }
      if (aborted) {
        if (!response.writableEnded) response.end()
        return
      }
      next(error)
    } finally {
      clearTimeout(timeoutTimer)
      response.off('close', onClientClose)
    }
  })
}
