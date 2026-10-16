/**
 * AI 翻译的调用层：请求经宿主主进程签名转发到 ToolZen 服务端，由服务端拿着它自己那一份
 * 上游地址与密钥去调模型。
 *
 * 与这个插件早先的独立版本的根本区别：**客户端不认识上游是谁**。这里没有 baseUrl、没有 apiKey，
 * 也没有「用哪个模型」——只有一个「把系统提示与原文交出去、把译文收回来」的通道。
 * 抓包能看到的只有 ToolZen 服务端的地址。
 */

/** 单次请求的输出 token 上限。 */
const MAX_OUTPUT_TOKENS = 32768

/**
 * 翻译是确定性任务，温度固定在这一档，不给用户调。
 * 调高只会让同一段原文在不同时间译出不同的词。
 */
export const TRANSLATE_TEMPERATURE = 0.3

/** 构造用户主动取消的错误。 */
export function createAbortError(): Error {
  const error = new Error('已取消本次翻译')
  error.name = 'AbortError'
  return error
}

/** 判断错误是否来自用户取消。 */
export function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError'
}

/** 默认系统提示词，约束模型只输出译文并保留原文格式。 */
/**
 * 默认系统提示词，约束模型只输出译文并保留原文格式。
 *
 * 第 2 条是专门为「模型自作主张」写的：原文经常是残缺的句子、单个词或半截命令
 * （`Command failed with exit code` 这种），模型会误判成用户漏发了内容，
 * 于是补一句「请提供完整错误信息」、或者加个省略号表示省略——译文里就凭空多了原文没有的东西。
 * 所以这里把「残缺就照残缺翻译、不许补全、不许追问」写成硬规则。
 */
function defaultSystemPrompt({ targetPrompt, sourcePrompt }: { targetPrompt: string; sourcePrompt: string }): string {
  const sourceLine = sourcePrompt
    ? `源语言是${sourcePrompt}，请以此为准确认。`
    : '源语言由你自行判断。'
  return [
    `你是一个专业翻译引擎，把用户提供的文本翻译成${targetPrompt}。${sourceLine}`,
    '',
    '规则：',
    '1. 只输出译文本身，不要任何解释、说明、标题、引号或前后缀。',
    '2. 原文可能不完整——残缺的句子、单个词、半截命令都算。照它翻译：译文同样残缺即可。不要补全句意，不要加原文没有的省略号、括号说明或补充文字，不要追问缺少什么，不要提供建议、帮助或后续步骤。',
    '3. 不要增删原文内容，忠实于原文的语气与含义。',
    '4. 完整保留原文的段落划分、换行、缩进、列表符号与 Markdown 标记。',
    '5. 代码块、行内代码、变量名、函数名、文件路径、URL、邮箱地址保持原样不翻译。',
    '6. 占位符（如 {name}、%s、%d、{{var}}、<tag>）保持原样不翻译。',
    '7. 数字、单位、专有名词与产品名保持准确，技术术语使用业界通用译法。',
    '8. 如果原文已经是目标语言，原样返回原文。'
  ].join('\n')
}

/**
 * 生成系统提示词。
 *
 * 提示词由插件内置、用户不能改：翻译质量靠它稳定，开放编辑只会让同一份译文因人而异，
 * 而「换个说法」的需求用目标语言选择就够了。
 */
export function buildSystemPrompt({ targetPrompt, sourcePrompt }: { targetPrompt: string; sourcePrompt: string }): string {
  return defaultSystemPrompt({ targetPrompt, sourcePrompt })
}

/** 按原文长度估算输出上限，避免长文被截断、短文浪费配额。 */
export function estimateMaxTokens(text: string): number {
  const length = String(text ?? '').length
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(512, length * 2 + 512))
}

/** 服务端下发的翻译服务状态。 */
export type TranslateStatus = {
  enabled: boolean
  reason: string
  /** 翻译这一档的今日额度。与 AI 对话、插件 AI 是三笔分开的账。 */
  quota?: { dailyLimit: number; usedToday: number; remaining: number; unlimited: boolean }
  loggedIn: boolean
}

/** 读取翻译服务状态。 */
export async function readTranslateStatus(): Promise<TranslateStatus> {
  const host = typeof window !== 'undefined' ? window.toolzen : null
  // 宿主桥。
  if (!host || typeof host.getTranslateConfig !== 'function') {
    return { enabled: false, reason: '当前环境不支持 AI 翻译，请在 ToolZen 客户端内使用', loggedIn: false }
  }
  return await host.getTranslateConfig()
}

/** 一次翻译的结果。 */
export type TranslateResult = { text: string }

/** 翻译参数。 */
export type TranslateOptions = {
  /** 系统提示词。 */
  systemPrompt: string
  /** 待翻译的原文。 */
  text: string
  /** 收到增量时回调，第二个参数是累积到目前的全文。 */
  onDelta?: (piece: string, full: string) => void
  /** 取消信号。 */
  signal?: AbortSignal
}

/**
 * 解析服务端转发过来的原始 SSE 文本，把增量喂给 onDelta，返回尚未成行的残余。
 *
 * 上游是 OpenAI 兼容协议，译文在 `choices[0].delta.content` 里；reasoning_content 一律丢掉——
 * 译文里不该混进思考过程。字节可能切在半行上，所以残余要留给下一次调用接着拼。
 */
function consumeSseText(buffer: string, piece: string, onDelta: (text: string) => void): string {
  const merged = buffer + piece
  // 拼接后待解析的文本。
  const lines = merged.split('\n')
  // 按行切开。
  const rest = lines.pop() ?? ''
  // 最后一行可能还没收全，留到下次。

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) continue
    const payload = trimmed.slice(5).trim()
    // data: 后面的正文。
    if (!payload || payload === '[DONE]') continue
    let chunk: { choices?: Array<{ delta?: { content?: unknown } }> }
    try {
      chunk = JSON.parse(payload)
    } catch {
      // 上游偶尔会发非 JSON 的心跳，跳过即可。
      continue
    }
    const delta = chunk?.choices?.[0]?.delta?.content
    if (typeof delta === 'string' && delta) onDelta(delta)
  }

  return rest
}

/**
 * 发起一次翻译。
 *
 * 全程只与宿主主进程打交道：订阅三条事件、发起流、按请求 id 认领分块。
 * 请求 id 还没回来时分块可能先到（IPC 返回与流式推送是两条独立路径），
 * 所以先到的分块要缓存下来，等 id 到手再按 id 挑出来——直接丢掉会吞掉开头的几个字。
 */
export async function translate(options: TranslateOptions): Promise<TranslateResult> {
  const host = typeof window !== 'undefined' ? window.toolzen : null
  // 宿主桥。
  if (!host || typeof host.startTranslateStream !== 'function') {
    throw new Error('当前环境不支持 AI 翻译，请在 ToolZen 客户端内使用')
  }

  const disposers: Array<() => void> = []
  // 三个订阅的取消函数，结算时统一调用。
  /** 已经废弃的流 id：用户点了停止或又发了一次，它们的迟到事件一律丢掉。 */
  const abandoned = new Set<string>()
  let activeId = ''
  // 本次请求的 id；id 到手前为空。
  let text = ''
  // 累积的译文。
  let buffer = ''
  // SSE 解析残余。
  let pendingChunks: Array<{ requestId: string; chunk: string }> = []
  // id 到手前先到的分块。
  let settled = false
  // 是否已结算，防止 done 与 error 同时到达时重复结算。

  return await new Promise<TranslateResult>((resolve, reject) => {
    const cleanup = (): void => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          /* 取消订阅失败不影响结果 */
        }
      }
    }
    const settle = (run: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      run()
    }
    /** 这一条事件是不是本次请求的。 */
    const isMine = (requestId: string): boolean => {
      if (abandoned.has(requestId)) return false
      // id 还没到手时无从判断，交给调用点按「先缓存再挑选」处理。
      return !activeId || requestId === activeId
    }
    /**
     * 追加一段增量。
     *
     * **累积后 trim 再回报**：模型常在正文前先吐几个换行，原样显示会让译文区顶上多出几行空白。
     * 在累积处就 trim（而不是只在结束时清一次），流式过程中也就不会先空出那几行。
     */
    const appendPiece = (piece: string): void => {
      text += piece
      options.onDelta?.(piece, text.trim())
    }

    disposers.push(
      host.onTranslateChunk((payload) => {
        if (!isMine(payload.requestId)) return
        if (!activeId) {
          // id 还没回来，先存着。
          pendingChunks.push(payload)
          return
        }
        buffer = consumeSseText(buffer, payload.chunk, appendPiece)
      })
    )
    disposers.push(
      host.onTranslateDone((payload) => {
        if (!isMine(payload.requestId)) return
        if (payload.aborted) {
          settle(() => reject(createAbortError()))
          return
        }
        settle(() => resolve({ text: text.trim() }))
      })
    )
    disposers.push(
      host.onTranslateError((payload) => {
        if (!isMine(payload.requestId)) return
        settle(() => reject(new Error(payload.message || '翻译失败')))
      })
    )

    options.signal?.addEventListener(
      'abort',
      () => {
        if (activeId) {
          abandoned.add(activeId)
          void host.abortTranslateStream(activeId)
        }
        settle(() => reject(createAbortError()))
      },
      { once: true }
    )

    void host
      .startTranslateStream({
        messages: [
          { role: 'system', content: options.systemPrompt },
          { role: 'user', content: options.text }
        ],
        temperature: TRANSLATE_TEMPERATURE,
        maxTokens: estimateMaxTokens(options.text)
      })
      .then((requestId) => {
        if (settled) return
        activeId = requestId
        // id 到手，把先前缓存的分块按 id 挑出来补上。
        const buffered = pendingChunks
        pendingChunks = []
        for (const payload of buffered) {
          if (payload.requestId !== requestId) continue
          buffer = consumeSseText(buffer, payload.chunk, appendPiece)
        }
      })
      .catch((error) => {
        settle(() => reject(error instanceof Error ? error : new Error('翻译请求失败')))
      })
  })
}
