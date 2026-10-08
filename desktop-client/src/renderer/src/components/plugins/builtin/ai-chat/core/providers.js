// 网络层:把归一化消息翻译成三家(三类)协议的请求,并处理流式 SSE / 非流式 JSON。
//
// 归一化消息形如 { role: 'user' | 'assistant', content: string }。
// 请求优先走宿主代发(宿主能力 network:fetch):插件跑在渲染层,直接 fetch 受同源策略约束,
// 自建网关/中转站大多不返回 CORS 头,会直接报「获取失败:Failed to fetch」。
// 宿主没给这个能力时(浏览器预览、老版本宿主)退回浏览器 fetch,这时才需要目标服务商允许跨域:
//   OpenAI / Gemini 原生支持浏览器跨域;
//   Anthropic 需附带 anthropic-dangerous-direct-browser-access: true 请求头。

import { consumePendingHandoff, registerActiveStream, releaseActiveStream, createHandoffError } from '../../../../../utils/streamHandoff'
// 跨窗口的流交接：分离独立窗口时，正在跑的那条流要跟着走，不能停在分离那一刻。

/**
 * 宿主代发的网络请求。
 *
 * 插件在渲染进程里跑,直连会被同源策略挡住;宿主提供了 network:fetch(请求由主进程发出,
 * 不受 CORS 限制)。由插件入口在挂载时通过 setHostFetch 注入,没注入时退回浏览器 fetch。
 */
let hostFetchImpl = null

/** 注入宿主的网络实现;传空表示退回浏览器 fetch。 */
export function setHostFetch(impl) {
  hostFetchImpl = typeof impl === 'function' ? impl : null
}

/** 发一次请求:优先走宿主,没有则退回浏览器 fetch。 */
function request(input, init) {
  return hostFetchImpl ? hostFetchImpl(input, init) : fetch(input, init)
}

/**
 * 供内置工具复用的网络通道。
 *
 * 内置工具(core/tools.js)抓网页时也要走这条路:插件在渲染层直连会被同源策略挡住,
 * 而它需要的那份实现就在本模块里(setHostFetch 注入),所以从这里开一个口子,
 * 而不是让工具自己去 window.toolzen 上再拼一遍。
 */
export function requestViaHost(input, init) {
  return request(input, init)
}

export class AIError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AIError'
  }
}

function isAbortError(error) {
  return error && (error.name === 'AbortError' || error.name === 'AbortController')
}

/** 去掉尾斜杠,并把裸域名补上 https。 */
function normalizeBase(base) {
  let url = String(base || '').trim().replace(/\/+$/, '')
  if (!url) return ''
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  return url
}

/** 拼接 OpenAI 兼容端点(容忍用户已带完整路径)。 */
function openaiEndpoint(base) {
  const b = normalizeBase(base)
  return /\/chat\/completions$/i.test(b) ? b : `${b}/chat/completions`
}

/** 拼接 Anthropic Messages 端点(容忍已带 /v1/messages 或 /v1)。 */
function anthropicEndpoint(base) {
  const b = normalizeBase(base)
  if (/\/v1\/messages$/i.test(b)) return b
  if (/\/v1$/i.test(b)) return `${b}/messages`
  return `${b}/v1/messages`
}

/** 拼接 Gemini 端点;stream 决定走流式 generateContent。 */
function geminiEndpoint(base, model, stream) {
  const b = normalizeBase(base)
  const enc = encodeURIComponent(String(model || '').trim())
  const method = stream ? 'streamGenerateContent' : 'generateContent'
  const query = stream ? '?alt=sse' : ''
  return `${b}/models/${enc}:${method}${query}`
}

/** OpenAI 兼容的模型列表端点:去掉 /chat/completions 后拼 /models。 */
function openaiModelsEndpoint(base) {
  const b = normalizeBase(base).replace(/\/chat\/completions$/i, '')
  return `${b}/models`
}

/** Anthropic 模型列表端点:落到 /v1/models。 */
function anthropicModelsEndpoint(base) {
  let b = normalizeBase(base)
  if (/\/v1\/messages$/i.test(b)) b = b.replace(/\/messages$/i, '')
  else if (!/\/v1$/i.test(b)) b = `${b}/v1`
  return `${b}/models`
}

/** Gemini 模型列表端点。 */
function geminiModelsEndpoint(base) {
  return `${normalizeBase(base)}/models`
}

/** 校验并读取配置,返回用户可读的错误。 */
export function validateProvider(provider, modelId) {
  // 平台内置服务商没有本地可校验的东西：地址与密钥都在服务端，请求由宿主的常驻进程签名转发。
  if (provider.kind === 'platform') {
    return modelId ? null : '平台服务商还没有可用模型，请到设置里重新获取'
  }
  const base = normalizeBase(provider.baseUrl)
  if (!base) return '请填写 Base URL 服务地址'
  if (!provider.kind) return '请选择接口协议'
  if (provider.kind === 'anthropic' || provider.kind === 'gemini') {
    if (!apiKeysOf(provider).length) return '该接口需要填写 API Key'
  }
  if (!modelId) return '该服务商还没有可用模型'
  return null
}

/**
 * 清洗从表单/粘贴来的密钥。
 *
 * trim() 只能去掉常规空白，去不掉零宽空格(U+200B)、零宽连接符、BOM 这类不可见字符——
 * 它们会被原样当成密钥字节发出去，网关只会回 invalid API key，而界面上「前 6 位…后 4 位」
 * 看起来完全正常，极难排查。密钥里本就不该有空白，这里一律去掉。
 */
function cleanKey(value) {
  return String(value || '').replace(/[\s\u200b-\u200f\ufeff]/g, '')
}

/**
 * 取一个服务商的密钥清单。
 *
 * provider.apiKeys 是清单；老数据只有单个 apiKey 时兜底成 [apiKey]。
 * 清洗（去空白与零宽字符）与去重都在这里做，后面按顺序轮询。
 */
export function apiKeysOf(provider) {
  const raw = Array.isArray(provider && provider.apiKeys) ? provider.apiKeys : []
  const keys = []
  const seen = new Set()
  for (const item of raw) {
    const key = cleanKey(item)
    if (!key || seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  if (keys.length) return keys
  const single = cleanKey(provider && provider.apiKey)
  return single ? [single] : []
}

/** 组出 request 需要的 headers,合并用户自定义请求头。 */
function buildHeaders(provider, headers) {
  const extra = provider.headers || []
  const result = { ...headers }
  for (const item of extra) {
    const key = String(item.key || '').trim()
    const value = String(item.value || '').trim()
    if (key) result[key] = value
  }
  return result
}

/**
 * 构造某协议对应的 body / endpoint / headers,返回 fetch 参数。
 * normalized messages 已由调用方裁剪好,系统提示词单独传。
 *
 * tools 是 OpenAI 格式的工具清单(见 core/tools.js 的 buildToolSchema);传空数组等于不要工具,
 * 各协议那一支就完全不写相关字段——有的网关对空数组也会报参数错误。
 */
function buildRequest(provider, opts) {
  const kind = provider.kind
  const model = String(opts.modelId || '').trim()
  const { systemPrompt, messages, temperature, maxTokens, reasoningEffort } = opts
  const stream = Boolean(opts.stream)
  const tools = Array.isArray(opts.tools) ? opts.tools : []
  // 这次请求要带给模型的工具清单。
  // 这次请求用哪把密钥：多密钥轮询时由调用方指定，否则用清单第一把。
  const key = opts.keyOverride ? cleanKey(opts.keyOverride) : apiKeysOf(provider)[0] || ''
  const system = String(systemPrompt || '').trim()
  // OpenAI 兼容的推理强度(low / medium / high),仅对 OpenAI 格式请求生效
  const effort = ['low', 'medium', 'high'].includes(reasoningEffort) ? reasoningEffort : null

  if (kind === 'anthropic') {
    const body = {
      model,
      max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : 4096,
      stream,
      messages: toAnthropicMessages(messages)
    }
    if (system) body.system = system
    if (Number.isFinite(temperature)) body.temperature = temperature
    if (tools.length) body.tools = tools.map(toAnthropicTool)
    const headers = buildHeaders(provider, {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    })
    if (key) headers['x-api-key'] = key
    return { url: anthropicEndpoint(provider.baseUrl), headers, body }
  }

  if (kind === 'gemini') {
    const contents = []
    for (const m of messages) {
      const text = textWithFiles(m)
      const images = imagesOf(m)
      // 工具结果要单独走 functionResponse,不能拼进正文——拼进去 Gemini 就认不出这是工具返回。
      if (m.role === 'tool') {
        contents.push({
          role: 'user',
          parts: [{
            functionResponse: {
              name: String(m.toolName || ''),
              response: { result: String(m.content || '') }
            }
          }]
        })
        continue
      }
      const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : []
      if (m.role === 'assistant' && toolCalls.length) {
        const parts = []
        if (text) parts.push({ text })
        for (const call of toolCalls) {
          parts.push({ functionCall: { name: String(call.name || ''), args: safeParseJson(call.arguments) } })
        }
        if (parts.length) contents.push({ role: 'model', parts })
        continue
      }
      if (!text && !images.length) continue
      const parts = []
      if (text) parts.push({ text })
      for (const img of images) {
        const parsed = splitDataUrl(img.dataUrl)
        if (parsed) parts.push({ inline_data: { mime_type: parsed.mime, data: parsed.data } })
      }
      contents.push({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts
      })
    }
    const body = { contents }
    if (system) body.systemInstruction = { parts: [{ text: system }] }
    if (tools.length) {
      body.tools = [{ functionDeclarations: tools.map(toGeminiTool) }]
    }
    const generationConfig = {}
    if (Number.isFinite(temperature)) generationConfig.temperature = temperature
    if (Number.isFinite(maxTokens) && maxTokens > 0) generationConfig.maxOutputTokens = Math.floor(maxTokens)
    if (Object.keys(generationConfig).length) body.generationConfig = generationConfig
    const headers = buildHeaders(provider, { 'content-type': 'application/json' })
    if (key) headers['x-goog-api-key'] = key
    return { url: geminiEndpoint(provider.baseUrl, model, stream), headers, body }
  }

  // 默认:OpenAI 兼容
  const msgs = []
  if (system) msgs.push({ role: 'system', content: system })
  for (const m of messages) {
    // 工具结果:单独一条 role=tool 的消息,并用 tool_call_id 认回是哪次调用。
    if (m.role === 'tool') {
      msgs.push({
        role: 'tool',
        tool_call_id: String(m.toolCallId || ''),
        content: String(m.content || '')
      })
      continue
    }
    const text = textWithFiles(m)
    const images = imagesOf(m)
    const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : []
    // 带工具调用的助手消息:正文可以为空,但 tool_calls 必须在,否则后面那条 tool 消息没有归属。
    if (m.role === 'assistant' && toolCalls.length) {
      const parts = []
      if (text) parts.push({ type: 'text', text })
      for (const img of images) parts.push({ type: 'image_url', image_url: { url: img.dataUrl } })
      msgs.push({
        role: 'assistant',
        content: parts.length ? parts : (text || null),
        tool_calls: toolCalls.map((call) => ({
          id: String(call.id || ''),
          type: 'function',
          function: { name: String(call.name || ''), arguments: String(call.arguments || '{}') }
        }))
      })
      continue
    }
    if (!text && !images.length) continue
    const role = m.role === 'assistant' ? 'assistant' : 'user'
    if (!images.length) {
      msgs.push({ role, content: text })
      continue
    }
    // 图片消息用多模态数组形式
    const parts = []
    if (text) parts.push({ type: 'text', text })
    for (const img of images) {
      parts.push({ type: 'image_url', image_url: { url: img.dataUrl } })
    }
    msgs.push({ role, content: parts })
  }
  const body = { model, messages: msgs, stream }
  if (Number.isFinite(temperature)) body.temperature = temperature
  if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.floor(maxTokens)
  if (effort) body.reasoning_effort = effort
  if (tools.length) body.tools = tools
  const headers = buildHeaders(provider, { 'content-type': 'application/json' })
  if (key) headers.Authorization = `Bearer ${key}`
  return { url: openaiEndpoint(provider.baseUrl), headers, body }
}

/** 解析模型给的 JSON 参数;坏数据当空对象,不让一次畸形调用把整轮请求打挂。 */
function safeParseJson(value) {
  try {
    const parsed = JSON.parse(String(value || '{}'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** OpenAI 的工具定义 → Anthropic 的 input_schema 形态。 */
function toAnthropicTool(tool) {
  const fn = tool && tool.function ? tool.function : {}
  return {
    name: String(fn.name || ''),
    description: String(fn.description || ''),
    input_schema: fn.parameters || { type: 'object', properties: {} }
  }
}

/** OpenAI 的工具定义 → Gemini 的 functionDeclarations 形态(字段名是 parameters)。 */
function toGeminiTool(tool) {
  const fn = tool && tool.function ? tool.function : {}
  return {
    name: String(fn.name || ''),
    description: String(fn.description || ''),
    parameters: fn.parameters || { type: 'object', properties: {} }
  }
}

/** 把文本类附件(代码/文本文件)拼进消息正文。 */
function textWithFiles(message) {
  const base = String(message.content || '').trim()
  const files = (message.attachments || []).filter((a) => a && a.kind === 'text' && a.text)
  if (!files.length) return base
  const blocks = files.map((f) => `[附件:${f.name}]\n\`\`\`\n${f.text}\n\`\`\``)
  return [base, ...blocks].filter(Boolean).join('\n\n')
}

/** 取出消息里的图片附件。 */
function imagesOf(message) {
  return (message.attachments || []).filter((a) => a && a.kind === 'image' && a.dataUrl)
}

/** 从 data URL 里取出 mime 与 base64 内容。 */
function splitDataUrl(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.*)$/)
  if (!m) return null
  return { mime: m[1], data: m[2] }
}

/**
 * Anthropic 要求 user/assistant 严格交替且以 user 开头,这里做收敛。
 *
 * 工具调用要转成它那套 content block:助手侧是 tool_use 块,结果侧是 user 消息里的
 * tool_result 块(Anthropic 没有独立的 tool 角色,工具结果属于 user 轮次)。
 */
function toAnthropicMessages(messages) {
  const out = []
  for (const m of messages) {
    // 工具结果:作为 user 消息里的 tool_result 块,用 tool_use_id 认回是哪次调用。
    if (m.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: String(m.toolCallId || ''),
        content: String(m.content || '')
      }
      const last = out[out.length - 1]
      if (last && last.role === 'user' && last.__toolResults) last.content.push(block)
      else out.push({ role: 'user', content: [block], __toolResults: true })
      continue
    }

    const text = textWithFiles(m)
    const images = imagesOf(m)
    const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : []
    if (m.role === 'assistant' && toolCalls.length) {
      const parts = []
      if (text) parts.push({ type: 'text', text })
      for (const call of toolCalls) {
        parts.push({
          type: 'tool_use',
          id: String(call.id || ''),
          name: String(call.name || ''),
          input: safeParseJson(call.arguments)
        })
      }
      if (parts.length) out.push({ role: 'assistant', content: parts })
      continue
    }

    if (!text && !images.length) continue
    const parts = []
    if (text) parts.push({ type: 'text', text })
    for (const img of images) {
      const parsed = splitDataUrl(img.dataUrl)
      if (parsed) {
        parts.push({ type: 'image', source: { type: 'base64', media_type: parsed.mime, data: parsed.data } })
      }
    }
    const role = m.role === 'assistant' ? 'assistant' : 'user'
    const last = out[out.length - 1]
    // 工具结果那一条之后紧跟的用户文本要并进同一条 user 消息:Anthropic 不接受连续两条 user。
    if (last && last.role === role) {
      // 合并到上一条:相邻的文本片段拼成一个 part,图片各自独立
      delete last.__toolResults
      for (const part of parts) {
        const prev = last.content[last.content.length - 1]
        if (part.type === 'text' && prev && prev.type === 'text') prev.text += `\n${part.text}`
        else last.content.push(part)
      }
    } else {
      out.push({ role, content: parts })
    }
  }
  while (out.length && out[0].role !== 'user') out.shift()
  for (const message of out) delete message.__toolResults
  return out
}

/** 从 SSE 事件块里取出 data 行内容;没有 data 返回 null。 */
function extractData(block) {
  const parts = []
  for (const rawLine of block.split('\n')) {
    const m = rawLine.match(/^data\s*:\s?(.*)$/)
    if (m) parts.push(m[1])
  }
  return parts.length ? parts.join('\n') : null
}

function errorMessageOf(payload, fallback) {
  if (!payload) return fallback
  if (typeof payload === 'string') return payload || fallback
  if (payload.error) return errorMessageOf(payload.error, fallback)
  if (payload.message) return payload.message || fallback
  return fallback
}

/** 从非 2xx 响应体里尽量提取错误文本。 */
async function readHttpError(response) {
  let message = `请求失败(HTTP ${response.status})`
  try {
    const raw = await response.text()
    if (raw) {
      try {
        message = errorMessageOf(JSON.parse(raw), message)
      } catch {
        message = raw.slice(0, 300) || message
      }
    }
  } catch {
    /* 读不到正文就保留默认信息 */
  }
  return message
}

/**
 * 工具调用累加器。
 *
 * 三家协议把一次工具调用拆成好几个增量推来(OpenAI 分片拼 arguments、Anthropic 先给
 * content_block_start 再逐段给 partial_json、Gemini 直接给整个 args),形状各不相同。
 * 与其在每个分支里各写一套拼接,不如都收敛到这张按序号索引的表上,
 * 流结束时一次交给上层——上层只关心「模型要调哪几个工具、参数是什么」。
 */
function createToolAccumulator() {
  const byIndex = new Map()
  let order = 0
  return {
    /** 按序号取(没有就建)一条调用记录。 */
    entry(index, seed) {
      const key = Number.isFinite(index) ? Number(index) : order++
      let item = byIndex.get(key)
      if (!item) {
        item = { id: '', name: '', arguments: '', argsObject: null }
        byIndex.set(key, item)
      }
      if (seed) {
        if (seed.id && !item.id) item.id = seed.id
        if (seed.name && !item.name) item.name = seed.name
      }
      return item
    },
    /** 追加一段 arguments 文本(OpenAI / Anthropic 的分片都走这里)。 */
    appendArguments(index, chunk) {
      if (!chunk) return
      this.entry(index).arguments += String(chunk)
    },
    /** 记下一份完整的 args 对象(Gemini 直接给对象)。 */
    setArgsObject(index, args) {
      if (!args || typeof args !== 'object') return
      const item = this.entry(index)
      item.argsObject = { ...(item.argsObject || {}), ...args }
    },
    /**
     * 直接收下一次完整的调用(名字 + args 对象)。
     *
     * Gemini 与「非流式整包 JSON」这两条路都是一次给全,没有分片可拼,
     * 所以给一个不需要调用方关心序号的入口。
     */
    push(name, id, args) {
      const index = order++
      const item = this.entry(index, { id, name })
      if (args && typeof args === 'object') item.argsObject = { ...args }
    },
    /** 取出全部调用;参数统一成字符串,后面那条 tool 消息要原样回给上游。 */
    drain() {
      const list = [...byIndex.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([, item]) => ({
          id: item.id || '',
          name: item.name || '',
          arguments: item.arguments || (item.argsObject ? JSON.stringify(item.argsObject) : '{}')
        }))
        .filter((item) => item.name)
      byIndex.clear()
      order = 0
      return list
    },
    get size() {
      return byIndex.size
    }
  }
}

/** 从非流式 JSON 里取出工具调用(三家协议各自的形状)。 */
function extractFinalToolCalls(json, kind) {
  if (!json) return []
  if (kind === 'anthropic') {
    if (!Array.isArray(json.content)) return []
    return json.content
      .filter((part) => part && part.type === 'tool_use')
      .map((part) => ({
        id: String(part.id || ''),
        name: String(part.name || ''),
        arguments: JSON.stringify(part.input && typeof part.input === 'object' ? part.input : {})
      }))
  }
  if (kind === 'gemini') {
    const candidates = json.candidates || []
    const parts = (candidates[0] && candidates[0].content && candidates[0].content.parts) || []
    return parts
      .filter((part) => part && part.functionCall)
      .map((part) => ({
        id: String(part.functionCall.id || ''),
        name: String(part.functionCall.name || ''),
        arguments: JSON.stringify(part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {})
      }))
  }
  const message = json.choices && json.choices[0] && json.choices[0].message
  const calls = message && Array.isArray(message.tool_calls) ? message.tool_calls : []
  return calls
    .map((call) => ({
      id: String((call && call.id) || ''),
      name: String((call && call.function && call.function.name) || ''),
      arguments: String((call && call.function && call.function.arguments) || '{}')
    }))
    .filter((call) => call.name)
}

/**
 * 读取 SSE 响应流,逐段回调:
 *   handlers.onDelta(text)     —— 正式回答的增量
 *   handlers.onReasoning(text) —— 思考过程增量(推理模型,可能没有)
 *   handlers.onToolCalls(list) —— 本轮要求调用的工具(流结束时一次性交付)
 * 返回 false 代表“不是事件流,已经用 text 方式消费完”。
 */
async function readStream(response, opts) {
  const { kind } = opts
  const handlers = {
    onDelta: opts.onDelta || (() => {}),
    onReasoning: opts.onReasoning || null,
    onFinish: opts.onFinish || null,
    tools: opts.tools || null
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase()

  if (contentType.includes('text/event-stream') || !response.body) {
    if (!response.body) return false
    const reader = response.body.getReader()
    const cancel = () => reader.cancel().catch(() => {})
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let done = false
    try {
      while (!done) {
        const { value } = await reader.read()
        if (!value) break
        buffer += decoder.decode(value, { stream: true }).replace(/\r/g, '')
        let idx
        while (!done && (idx = buffer.indexOf('\n\n')) !== -1) {
          const eventBlock = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          done = consumeEventData(eventBlock, kind, handlers)
        }
      }
      if (!done && buffer.trim()) done = consumeEventData(buffer, kind, handlers)
    } catch (error) {
      cancel()
      throw error
    }
    if (done) cancel()
    return true
  }

  // 非事件流:整包 JSON(有些网关忽略 stream)
  const raw = await response.text()
  const trimmed = raw.trim()
  if (trimmed.startsWith('data:')) {
    // 少了 content-type 但仍返回 SSE
    for (const eventBlock of trimmed.split(/\n\n+/)) {
      if (consumeEventData(eventBlock, kind, handlers)) return true
    }
    return true
  }
  if (!trimmed) return true
  let json
  try {
    json = JSON.parse(trimmed)
  } catch {
    throw new AIError('返回内容无法解析:' + trimmed.slice(0, 200))
  }
  const reasoning = extractFinalReasoning(json, kind)
  if (reasoning && handlers.onReasoning) handlers.onReasoning(reasoning)
  const text = extractFinalText(json, kind)
  if (text) handlers.onDelta(text)
  const calls = extractFinalToolCalls(json, kind)
  if (calls.length && handlers.tools) {
    for (const call of calls) {
      handlers.tools.push(call.name, call.id, safeParseJson(call.arguments))
    }
  }
  if (handlers.onFinish) {
    const reason =
      kind === 'anthropic'
        ? json.stop_reason
        : kind === 'gemini'
          ? json.candidates && json.candidates[0] && json.candidates[0].finishReason
          : json.choices && json.choices[0] && json.choices[0].finish_reason
    if (reason) handlers.onFinish(reason)
  }
  return true
}

/** 处理单个 SSE 事件;返回 true 表示需要停止。 */
function consumeEventData(eventBlock, kind, handlers) {
  const onDelta = handlers.onDelta
  const onReasoning = handlers.onReasoning
  const onFinish = handlers.onFinish
  const tools = handlers.tools
  const data = extractData(eventBlock)
  if (data == null) return false
  const trimmed = data.trim()
  if (!trimmed) return false

  if (kind === 'anthropic') {
    let json
    try {
      json = JSON.parse(trimmed)
    } catch {
      return false
    }
    if (json.type === 'error') {
      throw new AIError(errorMessageOf(json.error, 'Anthropic 返回了错误'))
    }
    // 工具调用先来一个 content_block_start 声明名字与 id,参数随后逐段推来。
    if (json.type === 'content_block_start' && json.content_block && json.content_block.type === 'tool_use' && tools) {
      tools.entry(json.index, { id: json.content_block.id, name: json.content_block.name })
      // 有些实现把完整参数直接放在 input 里,一并收下(后面还有分片就继续追加)。
      const preset = json.content_block.input
      if (preset && typeof preset === 'object' && Object.keys(preset).length) {
        tools.appendArguments(json.index, JSON.stringify(preset))
      }
    }
    // message_delta 里带 stop_reason(max_tokens / end_turn / tool_use 等)
    if (json.type === 'message_delta' && json.delta && json.delta.stop_reason && onFinish) {
      onFinish(json.delta.stop_reason)
    }
    if (json.type === 'content_block_delta' && json.delta) {
      if (json.delta.type === 'text_delta' && json.delta.text) onDelta(json.delta.text)
      // 扩展思考:thinking_delta 为思考过程增量
      else if (json.delta.type === 'thinking_delta' && json.delta.thinking && onReasoning) {
        onReasoning(json.delta.thinking)
      }
      // 工具参数分片。
      else if (json.delta.type === 'input_json_delta' && tools) {
        tools.appendArguments(json.index, json.delta.partial_json)
      }
    }
    if (json.type === 'message_stop') return true
    return false
  }

  if (kind === 'gemini') {
    let json
    try {
      json = JSON.parse(trimmed)
    } catch {
      return false
    }
    if (json.error) throw new AIError(errorMessageOf(json.error, 'Gemini 返回了错误'))
    const candidates = json.candidates || []
    const candidate = candidates[0]
    if (candidate && candidate.finishReason && onFinish) onFinish(candidate.finishReason)
    const parts = candidate && candidate.content && candidate.content.parts
    if (parts) {
      for (const part of parts) {
        if (!part) continue
        // functionCall 是完整的调用(名字 + args 对象),不像另外两家要拼分片。
        if (part.functionCall && tools) {
          tools.push(part.functionCall.name, part.functionCall.id, part.functionCall.args)
          continue
        }
        if (!part.text) continue
        // part.thought = true 表示这是思考内容
        if (part.thought && onReasoning) onReasoning(part.text)
        else onDelta(part.text)
      }
    }
    return false
  }

  // openai 兼容
  if (trimmed === '[DONE]') return true
  let json
  try {
    json = JSON.parse(trimmed)
  } catch {
    return false
  }
  if (json.error) throw new AIError(errorMessageOf(json.error, '服务商返回了错误'))
  const choice = json.choices && json.choices[0]
  if (choice && choice.finish_reason && onFinish) onFinish(choice.finish_reason)
  const delta = choice && choice.delta
  if (delta) {
    if (delta.content) onDelta(delta.content)
    // reasoning_content / reasoning:DeepSeek、商汤、SiliconFlow 等网关的思考字段
    const reasoning = delta.reasoning_content || delta.reasoning
    if (typeof reasoning === 'string' && reasoning && onReasoning) onReasoning(reasoning)
    // 工具调用:首片带 id 与函数名,后续片只带 arguments 的增量。
    if (Array.isArray(delta.tool_calls) && tools) {
      for (const call of delta.tool_calls) {
        if (!call) continue
        tools.entry(call.index, {
          id: call.id,
          name: call.function && call.function.name
        })
        if (call.function && call.function.arguments) {
          tools.appendArguments(call.index, call.function.arguments)
        }
      }
    }
  }
  return false
}

/** 从非流式 JSON 中提取思考内容(没有则返回空字符串)。 */
function extractFinalReasoning(json, kind) {
  if (!json) return ''
  if (kind === 'anthropic') {
    if (!Array.isArray(json.content)) return ''
    return json.content
      .filter((part) => part && part.type === 'thinking' && part.thinking)
      .map((part) => part.thinking)
      .join('')
  }
  if (kind === 'gemini') {
    const candidates = json.candidates || []
    const parts = candidates[0] && candidates[0].content && candidates[0].content.parts
    if (!parts) return ''
    return parts.filter((p) => p && p.thought && p.text).map((p) => p.text).join('')
  }
  const message = json.choices && json.choices[0] && json.choices[0].message
  if (!message) return ''
  const value = message.reasoning_content || message.reasoning
  return typeof value === 'string' ? value : ''
}

/** 从非流式 JSON 中提取最终文本。 */
function extractFinalText(json, kind) {
  if (!json) return ''
  if (kind === 'anthropic') {
    if (json.content) {
      return json.content
        .filter((part) => part && part.type === 'text' && part.text)
        .map((part) => part.text)
        .join('')
    }
    return ''
  }
  if (kind === 'gemini') {
    const candidates = json.candidates || []
    const parts = candidates[0] && candidates[0].content && candidates[0].content.parts
    if (!parts) return ''
    return parts.map((p) => (p && p.text ? p.text : '')).join('')
  }
  const choice = json.choices && json.choices[0]
  const content = choice && choice.message && choice.message.content
  return typeof content === 'string' ? content : ''
}

/** 从失败响应体里提取可读文本(兼容 {error:{message}} / {message} / 纯文本)。 */
function extractResponseMessage(raw, status) {
  if (!raw) return `请求失败(HTTP ${status})`
  try {
    const json = JSON.parse(raw)
    const error = json && json.error
    const msg = typeof error === 'string' ? error : error && (error.message || error.type)
    if (typeof msg === 'string' && msg) return msg
    if (typeof json.message === 'string' && json.message) return json.message
  } catch {
    /* 不是 JSON */
  }
  return raw.slice(0, 300) || `请求失败(HTTP ${status})`
}

/**
 * 发起一次对话 POST,并对“参数不被该模型支持”做自适应重试:
 * 有的推理型模型只允许 temperature=1(如部分网关的 kimi-k3 / o 系列),带 0.x 会报
 * “Temperature invalid, only 1 is allowed”;还有的模型不接受 max_tokens。遇到此类
 * 参数类报错时,依次按 去掉 temperature → temperature=1 → 再去掉 max_tokens 的组合
 * 重试,直到成功或所有组合都失败。
 * 返回 { built, resp }(resp.ok 恒为 true;失败已在此抛出 AIError)。
 */
async function requestChat(provider, opts) {
  // 按“最容易不被支持”到“最保守”排列的重试组合:{ r 推理强度 / t 温度 / m 最大 token }
  // 推理强度最先去掉(非推理模型不认识它),再处理温度,再处理 max_tokens。
  const combos = []
  const seen = new Set()
  const addCombo = (r, t, m) => {
    const sig = `${r === undefined ? 'u' : r}|${t === undefined ? 'u' : t}|${m === undefined ? 'u' : m}`
    if (seen.has(sig)) return
    seen.add(sig)
    combos.push({ r, t, m })
  }
  const t0 = opts.temperature
  const m0 = opts.maxTokens
  const r0 = opts.reasoningEffort
  addCombo(r0, t0, m0) // 1) 原始参数
  addCombo(undefined, t0, m0) // 2) 去掉推理强度
  addCombo(undefined, undefined, m0) // 3) 再去掉温度
  addCombo(undefined, 1, m0) // 4) 温度 = 1
  addCombo(undefined, undefined, undefined) // 5) 去掉 max_tokens
  addCombo(undefined, 1, undefined)
  addCombo(r0, undefined, m0)
  addCombo(r0, 1, m0)
  addCombo(r0, undefined, undefined)
  addCombo(r0, 1, undefined)

  const tried = new Set()
  let last = null
  const PARAM_ERROR_RE = /temperature|reasoning\s*_?effort|max[_\s-]?token|unsupported|parameter|only 1 is allowed/i

  // 这个服务商配的密钥清单：一个 key 不行就换下一个（限流 / 失效 / 服务端故障）。
  const keys = apiKeysOf(provider)

  for (const combo of combos) {
    const comboKey = `${combo.r === undefined ? 'u' : combo.r}|${combo.t === undefined ? 'u' : combo.t}|${combo.m === undefined ? 'u' : combo.m}`
    if (tried.has(comboKey)) continue
    tried.add(comboKey)

    for (const candidate of keys) {
      const built = buildRequest(provider, {
        ...opts,
        reasoningEffort: combo.r,
        temperature: combo.t,
        maxTokens: combo.m,
        keyOverride: candidate
      })
      let resp
      try {
        resp = await request(built.url, {
          method: 'POST',
          headers: built.headers,
          body: JSON.stringify(built.body),
          signal: opts.signal
        })
      } catch (error) {
        if (isAbortError(error)) throw error
        const netError = new AIError(
          `网络请求失败:${error && error.message ? error.message : error}(POST ${built.url})`
        )
        netError.network = true
        // 网络不通：换参数组合或换 key 都没有意义，直接抛出。
        throw netError
      }
      if (resp.ok) return { built, resp }

      const raw = await resp.text().catch(() => '')
      const detail = extractResponseMessage(raw, resp.status)
      last = { detail, status: resp.status, url: built.url }

      // 参数类报错：换参数组合重试（密钥没问题，不必换 key）。
      if (PARAM_ERROR_RE.test(detail)) break
      // 其余（限流 / 鉴权失效 / 服务端故障）：还有别的 key 就换下一个继续试。
      const retryable = RETRYABLE_STATUS.has(resp.status) || resp.status === 401 || resp.status === 403
      if (retryable) {
        if (keys.length > 1 && candidate !== keys[keys.length - 1]) continue
        // 所有 key 都试过了（或本来就只有一把）：立刻抛出，不要再落到外层去换参数组合——
        // 那会把同一个限流错误放大成「key 数 × 参数组合数」次请求。
        throw httpError(detail, resp.status, built.url, opts.modelId)
      }
      throw httpError(detail, resp.status, built.url, opts.modelId)
    }
  }

  throw httpError(last.detail, last.status, last.url, opts.modelId)
}

/** 可自动重试的 HTTP 状态(限流/服务端临时故障等)。 */
const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529])

/** 组装带状态码的错误对象,便于上层判断是否值得重试。 */
function httpError(detail, status, url, modelId) {
  const error = new AIError(
    `${detail}(HTTP ${status} · POST ${url}${modelId ? ` · model=${modelId}` : ''})`
  )
  error.status = status
  return error
}

/** 判断一个错误是否值得自动重试(网络错误 / 限流 / 5xx;参数、鉴权、404 等不重试)。 */
function isRetryable(error) {
  if (!error || error.__noRetry) return false
  if (error.network) return true
  return Boolean(error.status && RETRYABLE_STATUS.has(error.status))
}

/** 判断异常是否像“网络层失败”(流式读取中断等)。 */
function looksLikeNetworkError(error) {
  const message = String((error && error.message) || '')
  return /network|failed to fetch|load failed|connection|socket|ECONN|ERR_|terminated|aborted/i.test(message)
}

/** 带退避的自动重试(默认最多重试 3 次,即最多请求 4 次)。 */
async function withRetry(run, options = {}) {
  const MAX_RETRIES = options.maxRetries === undefined ? 3 : options.maxRetries
  const { signal, onRetry } = options
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run(attempt)
    } catch (error) {
      if (isAbortError(error)) throw error
      if (attempt >= MAX_RETRIES || !isRetryable(error)) throw error
      if (signal && signal.aborted) throw error
      if (typeof onRetry === 'function') {
        try {
          onRetry(attempt + 1, MAX_RETRIES, error)
        } catch {
          /* 忽略回调异常 */
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt)))
    }
  }
}

/**
 * 发起一次对话请求并流式回调文本增量。
 * options: { provider, modelId, systemPrompt, messages, temperature, maxTokens,
 *            reasoningEffort, signal, onDelta, onReasoning, onRetry, maxRetries,
 *            tools, onToolCalls }
 *
 * tools 是 OpenAI 格式的工具清单(见 core/tools.js 的 buildToolSchema);给了它才在请求里带上
 * 工具,流结束时把模型要求调用的工具一次性交给 onToolCalls(没有调用就不回调)。工具的执行与
 * 结果回填由调用方(store)负责——这一层只管协议。
 *
 * 自动重试:网络错误 / 限流(429)/ 5xx 会默认重试 3 次(退避 0.4s → 0.8s → 1.6s);
 * 一旦已经输出过内容(思考或正文)就不再重试,避免重复输出;参数/鉴权/模型不存在不重试。
 */
export async function streamChat(options) {
  const { provider, onDelta, onReasoning, onFinish, signal } = options
  const invalid = validateProvider(provider, options.modelId)
  if (invalid) throw new AIError(invalid)

  // 平台服务商走宿主桥，不在这里 fetch：签名与密钥都留在宿主主进程，插件的代码碰不到。
  if (provider.kind === 'platform') return streamViaPlatform(options)

  let emitted = false
  const handlers = {
    onDelta: (text) => {
      emitted = true
      if (onDelta) onDelta(text)
    },
    onReasoning: onReasoning
      ? (text) => {
          emitted = true
          onReasoning(text)
        }
      : null,
    onFinish
  }
  const tools = createToolAccumulator()
  // 本轮流式推来的工具调用分片。

  await withRetry(
    async () => {
      try {
        const { resp } = await requestChat(provider, { ...options, stream: true })
        await readStream(resp, { kind: provider.kind, ...handlers, tools })
      } catch (error) {
        // 流中途断开且尚未输出内容 → 标记为可重试;已输出内容则不再重试
        if (emitted) error.__noRetry = true
        else if (looksLikeNetworkError(error)) error.network = true
        throw error
      }
    },
    { signal, onRetry: options.onRetry, maxRetries: options.maxRetries }
  )

  // 重试可能把上一次那半截分片留在累加器里，所以只在整条流真正跑完之后才交付。
  const calls = tools.drain()
  if (calls.length && typeof options.onToolCalls === 'function') options.onToolCalls(calls)
}

/** 把陆续推来的 SSE 文本块按空行分帧，逐帧交给三协议解析器。 */
function createSseConsumer(kind, handlers) {
  let buffer = ''
  // 还没凑齐一帧的残留文本。
  let finished = false
  // 是否已经收到终止事件。
  return {
    push(text) {
      if (finished) return
      buffer += String(text || '').replace(/\r/g, '')
      let index = buffer.indexOf('\n\n')
      while (index !== -1) {
        const block = buffer.slice(0, index)
        // 本帧的完整事件文本。
        buffer = buffer.slice(index + 2)
        if (consumeEventData(block, kind, handlers)) {
          finished = true
          return
        }
        index = buffer.indexOf('\n\n')
      }
    }
  }
}

/**
 * 平台内置服务商的流式对话：请求交给宿主主进程，由它签名后经 ToolZen 服务端转发。
 *
 * 这里做两件事：把消息整理成服务端认得的形状，以及把推回来的 SSE 文本块解成增量。
 * 回包是服务端原样转发的上游 SSE，所以解析复用直连时那套 consumeEventData——
 * 后台把上游从 OpenAI 换成 Anthropic 或 Gemini，这个文件不用改。
 *
 * 刻意不套 withRetry：平台请求失败的原因多半是额度用完、未登录或上游报错，
 * 都不是重试能解决的，重试只会让用户等更久；网络类失败让用户自己点重发更直观。
 */
async function streamViaPlatform(options) {
  const api = typeof window !== 'undefined' ? window.toolzen : null
  // 宿主桥。
  if (!api || typeof api.startAiChat !== 'function') throw new AIError('当前环境不支持平台 AI 服务')

  // 复用 OpenAI 分支的消息归一：文本附件拼接、图片转多模态数组都在那里做完了。
  const built = buildRequest({ ...options.provider, kind: 'openai' }, { ...options, stream: true, reasoningEffort: null })
  const payload = { model: built.body.model, messages: built.body.messages, temperature: built.body.temperature }
  // 发给服务端的请求体，只带接口会透传的字段。
  // 工具清单也要一起带过去：服务端原样转给上游，工具的执行仍然发生在客户端这一侧。
  if (Array.isArray(built.body.tools) && built.body.tools.length) payload.tools = built.body.tools

  let emitted = false
  // 是否已经输出过内容，用于决定失败时能否重试。
  const tools = createToolAccumulator()
  // 本轮的流式工具调用分片。
  const consumer = createSseConsumer('openai', {
    onDelta: (text) => {
      emitted = true
      if (options.onDelta) options.onDelta(text)
    },
    onReasoning: options.onReasoning
      ? (text) => {
          emitted = true
          options.onReasoning(text)
        }
      : null,
    onFinish: options.onFinish,
    tools
  })

  // 分离过来的窗口带的是「原来那条流的 id」：不重新发一次请求，改成挂回那条流。
  const handoff = consumePendingHandoff('ai')
  let requestId = handoff ? handoff.id : ''
  // 本次请求 id，主进程按它把分块认回这条流；挂回时提前就有，普通情况等 startAiChat 回来。

  await new Promise((resolve, reject) => {
    let settled = false
    // 是否已结算，防止 done 与 error 同时到达时重复结算。
    const cleanups = []
    // 本次注册的取消订阅函数。
    const settle = (run) => {
      if (settled) return
      settled = true
      for (const dispose of cleanups.splice(0)) {
        try {
          dispose()
        } catch {
          /* 取消订阅失败不影响结果 */
        }
      }
      run()
    }
    /** 与直连时的 AbortError 同名，上层据此显示「已停止」而不是报错。 */
    const abortError = () => {
      const error = new Error('已停止生成')
      error.name = 'AbortError'
      return error
    }

    /*
     * 监听必须在「起流」之前挂上，而且要在知道 requestId 之前就挂上。
     *
     * 挂回一条已经在跑的流时，主进程在 attach 返回之前就把这条流已经推过的分块整段重放回来了；
     * 等拿到 id 再去挂监听，重放的那一段早就过去了——独立窗口会只看到后半句。
     * 所以这里靠 requestId 做「先挂监听、后认领」：requestId 还是空串时到的分块会被丢掉，
     * 而挂回这条路 requestId 在挂监听之前就已经填好了。
     */
    cleanups.push(api.onAiChatChunk((message) => {
      if (!message || !requestId || message.requestId !== requestId) return
      try {
        consumer.push(message.chunk)
      } catch (error) {
        settle(() => reject(error))
      }
    }))
    cleanups.push(api.onAiChatDone((message) => {
      if (!message || !requestId || message.requestId !== requestId) return
      if (message.aborted) {
        settle(() => reject(abortError()))
        return
      }
      settle(() => resolve())
    }))
    cleanups.push(api.onAiChatError((message) => {
      if (!message || !requestId || message.requestId !== requestId) return
      const error = new AIError(message.message || '平台 AI 服务调用失败')
      // 已经吐过内容就不能重试，否则用户会看到重复的半句话。
      if (emitted) error.__noRetry = true
      settle(() => reject(error))
    }))

    const signal = options.signal
    if (signal) {
      const onAbort = () => {
        if (requestId) api.abortAiChat(requestId)
        settle(() => reject(abortError()))
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      cleanups.push(() => signal.removeEventListener('abort', onAbort))
    }

    // 到这里才真正起流：挂回走 attach（不重新请求），否则按老路子起一条新的。
    const start = handoff
      ? Promise.resolve(api.attachPluginStream({ id: handoff.id })).then((result) => {
          if (!result || result.ok !== true) throw new AIError('原来那条回答已经结束，无法接续')
          return handoff.id
        })
      : Promise.resolve(api.startAiChat(payload)).then((id) => String(id || ''))
    start.then((id) => {
      requestId = id
      // 本次流的 id；普通请求到这一步才认领，之后的增量才算数。
      if (!id) {
        settle(() => reject(new AIError('宿主没有返回请求 id')))
        return
      }
      // 登记给交接用：分离时老窗口靠它把「正在读哪条流」交出去，并就地收手而不中止上游。
      registerActiveStream({
        kind: 'ai',
        id,
        detach: () => settle(() => reject(createHandoffError()))
      })
      cleanups.push(() => releaseActiveStream(id))
    }, (error) => {
      settle(() => reject(error instanceof AIError ? error : new AIError(error && error.message ? error.message : '平台 AI 服务调用失败')))
    })
  })

  // 与直连那条路一致：流跑完之后才交付工具调用，避免半截分片被当成完整参数。
  const calls = tools.drain()
  if (calls.length && typeof options.onToolCalls === 'function') options.onToolCalls(calls)
}

/** 非流式小请求,用于“测试连接”。返回模型回答文本。 */
export async function testProvider(provider, modelId, options = {}) {  const invalid = validateProvider(provider, modelId)
  if (invalid) throw new AIError(invalid)

  return withRetry(
    async () => {
      const { resp } = await requestChat(provider, {
        modelId,
        systemPrompt: '',
        messages: [{ role: 'user', content: 'ping:请只回复 OK' }],
        temperature: 0,
        maxTokens: 32,
        stream: false
      })

      const text = await resp.text()
      const trimmed = text.trim()
      let json = null
      try {
        json = JSON.parse(trimmed)
      } catch {
        /* 不是 JSON */
      }
      if (json && json.error) throw new AIError(errorMessageOf(json.error, '服务商返回了错误'))
      const finalText = json ? extractFinalText(json, provider.kind) : trimmed
      if (!finalText) return '(空回复)'
      return finalText.length > 80 ? `${finalText.slice(0, 80)}…` : finalText
    },
    { onRetry: options.onRetry, maxRetries: options.maxRetries }
  )
}

// 明显的非“文本对话”模型关键词(嵌入 / 语音 / 图像 / 审核 / 旧补全等),获取列表时剔除。
const NON_CHAT_MODEL_RE =
  /(^|[-_.])(embedding|embeddings|whisper|tts|speech|dall-e|dall_e|image|images|imagegen|audio|moderation|rerank|realtime|search)([-_.]|$)|(babbage-002|davinci-002|davinci-003|text-curie-001|text-ada-001|instruct)$/i

function isProbablyChatModel(id) {
  return !NON_CHAT_MODEL_RE.test(id)
}

function uniqueModels(items) {
  const seen = new Set()
  const out = []
  for (const item of items) {
    const id = String(item.id || '').trim()
    if (!id) continue
    if (seen.has(id)) continue
    seen.add(id)
    const entry = { id, label: String(item.label || '').trim() || id }
    // 网关返回的能力元数据(各家字段不同,由 metadataOf 归一化)原样保留
    if (item.vision === true || item.vision === false) entry.vision = item.vision
    if (item.reasoning === true || item.reasoning === false) entry.reasoning = item.reasoning
    if (Number.isFinite(item.contextLength) && item.contextLength > 0) {
      entry.contextLength = item.contextLength
    }
    if (Number.isFinite(item.maxOutput) && item.maxOutput > 0) entry.maxOutput = item.maxOutput
    out.push(entry)
  }
  return out
}

/** 取第一个有效布尔值。 */
function firstBoolean(values) {
  for (const v of values) {
    if (v === true || v === false) return v
  }
  return undefined
}

/** 取第一个有效正数。 */
function firstNumber(values) {
  for (const v of values) {
    const n = Number(v)
    if (Number.isFinite(n) && n > 0) return n
  }
  return undefined
}

/**
 * 从 /models 的单条记录里提取能力元数据。
 * 各家网关字段命名不一,这里按可靠性从高到低依次兼容:
 *   视觉:vision / supports_vision / capabilities.vision → providers[].vision
 *        → input_modalities / architecture.input_modalities 含 image
 *        → architecture.modality / modalities → description 关键词
 *   长度:context_length / max_context_length / context_window / max_input_tokens /
 *        top_provider.context_length / Gemini inputTokenLimit
 *   推理:reasoning / providers[].reasoning / supported_features|parameters 含 reason
 * 返回空对象表示该网关没有提供能力信息(此时由名称规则兜底)。
 */
function metadataOf(m) {
  const meta = {}
  if (!m || typeof m !== 'object') return meta

  // ---- 视觉 ----
  const explicitVision = firstBoolean([
    m.vision,
    m.supports_vision,
    m.capabilities && m.capabilities.vision,
    m.features && m.features.vision
  ])
  const providerFlags = Array.isArray(m.providers)
    ? m.providers.map((p) => (p ? p.vision : undefined)).filter((v) => v === true || v === false)
    : []
  const providerVision = providerFlags.length ? providerFlags.some(Boolean) : undefined

  const modalityParts = []
  const arch = m.architecture
  if (arch && typeof arch === 'object') {
    if (Array.isArray(arch.input_modalities)) modalityParts.push(...arch.input_modalities)
    if (typeof arch.modality === 'string') modalityParts.push(arch.modality)
  }
  if (Array.isArray(m.input_modalities)) modalityParts.push(...m.input_modalities)
  if (Array.isArray(m.modalities)) modalityParts.push(...m.modalities)
  if (typeof m.modality === 'string') modalityParts.push(m.modality)
  const modalityText = modalityParts.map((x) => String(x)).join(',').toLowerCase()

  if (explicitVision !== undefined) meta.vision = explicitVision
  else if (providerVision !== undefined) meta.vision = providerVision
  else if (modalityText) meta.vision = modalityText.includes('image')
  else {
    // 描述兜底(弱信号,仅在前述字段都缺失时使用)
    const description = String(m.description || '').toLowerCase()
    if (/multimodal|vision|image input|image understanding|视觉|图像理解/.test(description)) {
      meta.vision = true
    }
  }

  // ---- 上下文长度 / 最大输出 ----
  const contextLength = firstNumber([
    m.context_length,
    m.max_context_length,
    m.context_window,
    m.contextWindow,
    m.max_input_tokens,
    m.inputTokenLimit,
    m.top_provider && m.top_provider.context_length,
    m.limits && m.limits.context
  ])
  if (contextLength) meta.contextLength = contextLength
  const maxOutput = firstNumber([
    m.max_output_length,
    m.outputTokenLimit,
    m.max_output_tokens,
    m.top_provider && m.top_provider.max_completion_tokens
  ])
  if (maxOutput) meta.maxOutput = maxOutput

  // ---- 推理能力 ----
  const explicitReasoning = firstBoolean([
    m.reasoning,
    m.supports_reasoning,
    m.capabilities && m.capabilities.reasoning
  ])
  const providerReasoning = Array.isArray(m.providers) && m.providers.some((p) => p && p.reasoning === true)
    ? true
    : undefined
  const featureList = []
    .concat(m.supported_features || [])
    .concat(m.supported_parameters || [])
    .concat(m.supported_sampling_parameters || [])
    .map((x) => String(x))
  if (explicitReasoning !== undefined) meta.reasoning = explicitReasoning
  else if (providerReasoning !== undefined) meta.reasoning = providerReasoning
  else if (featureList.some((f) => /reason/i.test(f))) meta.reasoning = true

  return meta
}

/** 拉取服务商支持的模型列表(用于设置页“一键获取”)。
 * 返回 [{ id, label }]。各协议对应:
 *   openai     GET {base}/models           (OpenAI / DeepSeek / Kimi / 智谱 / 通义等兼容接口)
 *   anthropic  GET {base}/v1/models
 *   gemini     GET {base}/models           (x-goog-api-key)
 * 若网关不支持该接口会抛错,可提示用户手动维护。
 */
export async function listProviderModels(provider) {
  const kind = provider.kind
  const base = normalizeBase(provider.baseUrl)
  if (!base) throw new AIError('请先填写 Base URL 服务地址')
  // 密钥清单：一个不行就换下一个（限流 / 失效 / 服务端故障）。
  const keys = apiKeysOf(provider)
  if (!keys.length && (kind === 'anthropic' || kind === 'gemini')) throw new AIError('获取模型需要填写 API Key')
  // 没有密钥也允许试一次：有些自建网关不需要鉴权。
  const candidates = keys.length ? keys : ['']

  /** 按协议组出这次请求的地址与请求头。 */
  const buildModelsRequest = (key) => {
    if (kind === 'anthropic') {
      return {
        url: anthropicModelsEndpoint(base),
        headers: {
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
          ...(key ? { 'x-api-key': key } : {})
        }
      }
    }
    if (kind === 'gemini') return { url: geminiModelsEndpoint(base), headers: { 'x-goog-api-key': key } }
    return { url: openaiModelsEndpoint(base), headers: key ? { Authorization: `Bearer ${key}` } : {} }
  }

  /** 失败时把「实际用的地址 / 协议 / 鉴权头 / 密钥面貌」拼成一句话，便于对照排查。 */
  const describeFailure = (key, url, headers, status) => {
    const weirdKeyChars = [...key].filter((ch) => {
      const code = ch.codePointAt(0) || 0
      return code < 0x21 || code > 0x7e
    }).length
    // 指纹：长度相同、首尾相同、中间差一位的密钥，只看首尾永远分辨不出来；指纹能。
    let fingerprint = 0x811c9dc5
    for (let index = 0; index < key.length; index += 1) {
      fingerprint ^= key.charCodeAt(index)
      fingerprint = Math.imul(fingerprint, 0x01000193) >>> 0
    }
    const keyShape = key
      ? `密钥长度 ${key.length}、指纹 ${fingerprint.toString(16).padStart(8, '0')}${weirdKeyChars ? `、含 ${weirdKeyChars} 个不可见字符` : ''}`
      : '密钥为空'
    const authEntries = Object.entries(headers).filter(([name]) => /authorization|api-key/i.test(name))
    const authHint = authEntries.length
      ? authEntries
          .map(([name, value]) => {
            const text = String(value || '')
            const bearer = /^bearer\s+/i.test(text) ? text.slice(0, 7) : ''
            const secret = bearer ? text.slice(7) : text
            return `${name}: ${bearer}${secret ? `${secret.slice(0, 6)}…${secret.slice(-4)}` : '（空）'}`
          })
          .join('；')
      : '未带鉴权头'
    return { authHint, keyShape, suffix: `用 ${url} 以 ${kind} 协议请求返回 ${status}；${authHint}；${keyShape}` }
  }

  let response = null
  let lastFailure = null
  for (const candidate of candidates) {
    const { url, headers } = buildModelsRequest(candidate)
    const attempt = await request(url, { method: 'GET', headers })
    if (attempt.ok) {
      response = attempt
      break
    }
    const detail = await readHttpError(attempt)
    const described = describeFailure(candidate, url, headers, attempt.status)
    // 限流 / 鉴权失效 / 服务端故障：换下一个密钥再试；
    // 其余（地址不对、模型接口不存在）换 key 也没用，直接报。
    const retryable = attempt.status === 401 || attempt.status === 403 || attempt.status === 429 || attempt.status >= 500
    if (candidates.length > 1 && retryable) {
      lastFailure = { detail, described }
      continue
    }
    throw new AIError(`${detail}(${described.suffix}；请确认地址、密钥与协议来自同一个服务，也可直接手动维护模型)`)
  }

  if (!response) {
    // 所有密钥都失败：回报最后一个的错误，并说明试了几个。
    throw new AIError(
      `${lastFailure.detail}(${lastFailure.described.suffix}；已试过 ${candidates.length} 个密钥；请确认地址、密钥与协议来自同一个服务，也可直接手动维护模型)`
    )
  }

  let json = null
  const raw = await response.text()
  if (raw.trim()) {
    try {
      json = JSON.parse(raw.trim())
    } catch {
      throw new AIError('返回内容不是有效的 JSON,无法解析模型列表')
    }
  }
  if (json && json.error) throw new AIError(errorMessageOf(json.error, '服务商返回了错误'))

  const items = []
  if (kind === 'gemini') {
    const list = (json && json.models) || []
    for (const m of list) {
      const name = String(m.name || '')
      const id = name.replace(/^models\//, '')
      if (!id) continue
      const methods = m.supportedGenerationMethods || []
      if (Array.isArray(methods) && !methods.includes('generateContent')) continue
      items.push({ id, label: m.displayName || id, ...metadataOf(m) })
    }
  } else if (kind === 'anthropic') {
    const list = (json && json.data) || []
    for (const m of list) {
      items.push({ id: m.id, label: m.display_name || m.id })
    }
  } else {
    const list = (json && json.data) || []
    for (const m of list) {
      items.push({ id: m.id, label: String(m.name || m.id), ...metadataOf(m) })
    }
  }

  const result = uniqueModels(items).filter((m) => isProbablyChatModel(m.id))
  if (!result.length) {
    throw new AIError('没有解析到可用模型,请确认该服务商接口返回的字段,或手动添加模型')
  }
  return result
}

export { isAbortError, normalizeBase }
