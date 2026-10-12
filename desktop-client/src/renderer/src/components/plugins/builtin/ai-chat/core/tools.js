// 内置工具:让模型能主动去取外部信息,而不是只会回一句「我看不到链接」。
//
// 为什么放在插件里而不是服务端:这些工具要用的东西(宿主代发的网络通道、文件读取桥、
// 插件自己的存储)都在客户端这一侧,服务端拿不到。模型只负责说「我要调哪个工具、参数是什么」,
// 真正干活的是这里。
//
// 一条工具调用在会话里的形状(挂在 assistant 消息的 toolCalls 上):
//   { id, name, arguments, result?, error?, status: 'running' | 'ok' | 'error' }
// providers.js 在发请求时把它展开成各协议认得的 tool_calls / tool_result 序列。
//
// 每个执行器都返回一句话给模型读,而不是抛异常——工具失败也是信息,
// 让模型知道「这个地址打不开」比让整轮对话崩掉有用得多。

import { requestViaHost } from './providers'
import { loadValue, saveValue, canPersist } from './storage'

/** 抓取网页时的等待上限。 */
const FETCH_TIMEOUT_MS = 20000

/** 单次读取的响应体上限,防止一个大文件把内存和上下文一起撑爆。 */
const FETCH_MAX_BYTES = 2 * 1024 * 1024

/** 回给模型的正文默认长度与上限(字符)。 */
const FETCH_DEFAULT_CHARS = 6000
const FETCH_MAX_CHARS = 20000

/** 一个工具最多跑多久,超时就当作失败回报。 */
const TOOL_TIMEOUT_MS = 30000

/** 搜索结果默认条数与上限。 */
const SEARCH_DEFAULT_RESULTS = 8
const SEARCH_MAX_RESULTS = 20

/** 文档转出的 Markdown 回给模型的长度上限(字符)。 */
const DOCUMENT_MAX_CHARS = 30000

/** 记忆条数与单条长度的上限,防止它被当成日志用。 */
const MEMORY_MAX_ITEMS = 200
const MEMORY_MAX_CHARS = 500

/**
 * 内置工具清单,OpenAI 的 function 格式。
 *
 * 参数 schema 只用 type / description / properties / required / items / enum 这几样:
 * Gemini 的 functionDeclarations 是 OpenAPI 的子集,多写的字段它不认。
 */
export const TOOL_DEFINITIONS = [
  {
    name: 'fetch_url',
    label: '读取网址',
    icon: '🌐',
    description:
      '读取一个网页或文档链接的内容,返回页面标题与正文纯文本。当用户给出 URL、或需要查看某个在线文档/接口返回时使用。' +
      '只支持 http/https;返回的是抽取后的正文,HTML 标签与脚本已被去掉。' +
      '要「搜索」而不是读某个已知地址时,用 web_search。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要读取的完整网址,必须以 http:// 或 https:// 开头' },
        max_chars: {
          type: 'integer',
          description: `正文最多返回多少个字符,默认 ${FETCH_DEFAULT_CHARS},上限 ${FETCH_MAX_CHARS}`
        }
      },
      required: ['url']
    }
  },
  {
    name: 'web_search',
    label: '网页搜索',
    icon: '🔍',
    description:
      '在互联网上搜索,返回若干条结果的标题、网址与摘要。' +
      '当用户问的是「现在/最新」的信息、或你手上没有相应知识、或需要找某个资料的确切出处时使用——' +
      '不要凭记忆编造网址。拿到结果后若要看某条详情,再用 fetch_url 读它。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词,用自然语言或关键词都可以' },
        max_results: {
          type: 'integer',
          description: `返回多少条结果,默认 ${SEARCH_DEFAULT_RESULTS},上限 ${SEARCH_MAX_RESULTS}`
        }
      },
      required: ['query']
    }
  },
  {
    name: 'read_document',
    label: '读取文档',
    icon: '📄',
    description:
      '读取本机的一个文档并转成 Markdown 文本,支持 PDF、Word(docx)、PowerPoint(pptx)、Excel(xlsx/xls/ods)、' +
      'OpenDocument(odt/odp)、EPUB、CSV、RTF 与纯文本类。' +
      '用户给出本地文件路径、或需要分析某个文档内容时使用。**只读,不会改动原文件**。' +
      '(老的 .doc/.ppt 二进制格式不支持,遇到时如实说明并建议另存为新格式。)',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文档的绝对路径,例如 C:\\Users\\me\\报告.pdf 或 /home/me/a.docx' },
        max_chars: {
          type: 'integer',
          description: `最多返回多少个字符,默认 ${DOCUMENT_MAX_CHARS},超长文档会被截断`
        }
      },
      required: ['path']
    }
  },
  {
    name: 'memory',
    label: '记忆',
    icon: '🧠',
    description:
      '跨对话保存与读取稳定的事实、用户偏好与技术决策,例如「用户用 pnpm 而不是 npm」「这个项目部署在阿里云」。' +
      '用户说「记住…」「以后都…」时用 save;回答前若可能有相关约定,用 list 或 recall 先查一遍。' +
      '只存长期有用且不敏感的信息,不要存一次性的临时内容、密码或密钥。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['save', 'list', 'recall', 'forget'],
          description: 'save 保存一条、list 列出全部、recall 按关键词查找、forget 按关键词删除'
        },
        content: { type: 'string', description: 'save 时要记住的内容;尽量写成一句完整、独立的话' },
        keyword: { type: 'string', description: 'recall / forget 时的关键词' }
      },
      required: ['action']
    }
  }
]

/** 按名字取工具定义。 */
export function toolByName(name) {
  const key = String(name || '').trim()
  return TOOL_DEFINITIONS.find((item) => item.name === key) || null
}

/** 界面上的短名字;认不出的工具就直接显示原始名。 */
export function toolLabel(name) {
  const found = toolByName(name)
  return found ? found.label : String(name || '工具')
}

/** 界面上的图标。 */
export function toolIcon(name) {
  const found = toolByName(name)
  return found ? found.icon : '🔧'
}

/** 默认开启的工具。 */
export const DEFAULT_ENABLED_TOOLS = TOOL_DEFINITIONS.map((item) => item.name)

/**
 * 组一份发给模型的 tools 参数。
 *
 * 用户关掉某个工具时它就不进清单——模型看不到的东西不会去调,
 * 这比让它调了再回一句「这个工具被关掉了」干净。
 */
export function buildToolSchema(enabled) {
  const list = Array.isArray(enabled) && enabled.length ? enabled : DEFAULT_ENABLED_TOOLS
  return TOOL_DEFINITIONS.filter((item) => list.includes(item.name)).map((item) => ({
    type: 'function',
    function: {
      name: item.name,
      description: item.description,
      parameters: item.parameters
    }
  }))
}

// ---------------- 执行 ----------------

/** 生成一个工具调用 id;各家网关都接受这种形如 call_xxx 的字符串。 */
export function newToolCallId() {
  return `call_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** 给工具加一层超时,避免某个地址一直不响应把整轮对话挂住。 */
function withTimeout(promise, ms, message) {
  let timer = null
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer)
    }),
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    })
  ])
}

/**
 * 解析工具参数。
 *
 * 模型给的 arguments 是 JSON 字符串,但它经常在流式拼接里留下一个残缺的尾巴
 * (被 max_tokens 截断时尤其常见),所以解析失败不能直接崩,要回一句能读懂的话。
 */
export function parseToolArguments(raw) {
  const text = String(raw || '').trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw new Error(`工具参数不是合法的 JSON:${text.slice(0, 200)}`)
  }
}

/** 从 content-type 里取出主类型。 */
function mainType(contentType) {
  return String(contentType || '').split(';')[0].trim().toLowerCase()
}

/** 常见 HTML 实体的解码。 */
function decodeEntities(text) {
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    copy: '©',
    reg: '®',
    trade: '™',
    hellip: '…',
    mdash: '—',
    ndash: '–',
    laquo: '«',
    raquo: '»',
    ldquo: '“',
    rdquo: '”',
    lsquo: '‘',
    rsquo: '’',
    middot: '·',
    bull: '•',
    times: '×',
    divide: '÷',
    deg: '°',
    yen: '¥',
    euro: '€',
    pound: '£',
    sect: '§',
    para: '¶'
  }
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return match
        }
      }
      return match
    }
    const value = named[body.toLowerCase()]
    return value === undefined ? match : value
  })
}

/**
 * 把一段 HTML 抽成可读正文。
 *
 * 刻意不引入解析库:插件的产物要尽量小,而这里需要的只是「把标签去掉、把块级元素换成换行、
 * 把链接地址留下来」这几件事,正则够用。抽不干净的部分顶多是多几个空格,
 * 比多打一个几百 KB 的依赖划算。
 */
export function htmlToText(html) {
  let text = String(html || '')
  // 注释与整块脚本/样式:内容对阅读没有意义,留着只会挤占上下文。
  text = text.replace(/<!--[\s\S]*?-->/g, ' ')
  text = text.replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
  // 链接:正文里保留地址,否则「点这里」这类文字摘出来等于没说。
  text = text.replace(
    /<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi,
    (_match, doubleQuoted, singleQuoted, inner) => {
      const href = String(doubleQuoted || singleQuoted || '').trim()
      const label = String(inner).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      if (!href || /^javascript:/i.test(href)) return label ? ` ${label} ` : ' '
      if (!label) return ` ${href} `
      if (label === href) return ` ${label} `
      return ` ${label} (${href}) `
    }
  )
  // 块级元素换算行:不换的话整页会挤成一大段,模型很难看出结构。
  text = text.replace(/<\s*br\s*\/?\s*>/gi, '\n')
  text = text.replace(/<\s*(h[1-6])\b[^>]*>/gi, '\n\n')
  text = text.replace(/<\s*li\b[^>]*>/gi, '\n- ')
  text = text.replace(
    /<\s*\/?\s*(p|div|section|article|header|footer|nav|aside|main|li|ul|ol|tr|td|th|table|blockquote|pre|figure|figcaption|form|dl|dt|dd|h[1-6])\b[^>]*>/gi,
    '\n'
  )
  // 剩下的标签一律去掉。
  text = text.replace(/<[^>]*>/g, ' ')
  text = decodeEntities(text)
  // 空白收敛:HTML 里大量缩进与换行到这里都成了噪音。
  text = text.replace(/\u00a0/g, ' ')
  text = text.replace(/[ \t\f\v]+/g, ' ')
  text = text.replace(/ *\n */g, '\n')
  text = text.replace(/\n{3,}/g, '\n\n')
  return text.trim()
}

/** 从 HTML 里取标题与 meta 描述。 */
function htmlMeta(html) {
  const source = String(html || '')
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(source)
  const title = titleMatch ? htmlToText(titleMatch[1]).slice(0, 200) : ''
  const descMatch =
    /<meta\b[^>]*name\s*=\s*(?:"description"|'description')[^>]*content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(source) ||
    /<meta\b[^>]*content\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*name\s*=\s*(?:"description"|'description')/i.exec(source)
  const description = descMatch ? decodeEntities(descMatch[1] || descMatch[2] || '').trim().slice(0, 300) : ''
  return { title, description }
}

/** 带字节上限地读完整段响应体。 */
async function readCapped(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const raw = await response.text()
    return { text: raw.slice(0, maxBytes), truncated: raw.length > maxBytes }
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let text = ''
  let bytes = 0
  let truncated = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value ? value.byteLength : 0
    text += decoder.decode(value, { stream: true })
    if (bytes >= maxBytes) {
      truncated = true
      try {
        await reader.cancel()
      } catch {
        /* 取消失败不影响已读到的内容 */
      }
      break
    }
  }
  text += decoder.decode()
  return { text, truncated }
}

/**
 * fetch_url 的实现。
 *
 * 三种响应分别处理:HTML 抽正文、JSON 原样(模型读 JSON 比读被抽过的强)、其余按文本截断。
 * 二进制(图片 / PDF)只回报类型和大小——把二进制塞给模型没有任何意义。
 */
async function runFetchUrl(args, signal) {
  const url = String(args.url || '').trim()
  if (!url) return { ok: false, text: '没有给出要读取的网址。' }
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, text: `只支持 http/https 地址,收到的是「${url.slice(0, 100)}」。` }
  }
  const requested = Number(args.max_chars)
  const limit = Number.isFinite(requested) && requested > 0
    ? Math.min(Math.floor(requested), FETCH_MAX_CHARS)
    : FETCH_DEFAULT_CHARS

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  // 外部传进来的中止(用户点了停止)也要能掐断这次抓取。
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer)
      return { ok: false, text: '抓取已取消。' }
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    const response = await requestViaHost(url, {
      method: 'GET',
      headers: {
        // 不带这个头,不少站点会回 403 或者一份给爬虫看的空壳。
        Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      signal: controller.signal
    })
    const contentType = mainType(response.headers.get('content-type'))
    const finalUrl = response.url || url
    if (!response.ok) {
      return { ok: false, text: `读取失败:服务器返回 HTTP ${response.status}${response.statusText ? ' ' + response.statusText : ''}(${finalUrl})` }
    }
    if (/^(image|audio|video|font)\//.test(contentType) || /pdf|octet-stream|zip|compressed/.test(contentType)) {
      const size = Number(response.headers.get('content-length')) || 0
      return {
        ok: false,
        text: `这个地址返回的是 ${contentType || '二进制'} 内容${size ? `(${Math.round(size / 1024)}KB)` : ''},不是可读文本,无法抽取正文。`
      }
    }

    const { text: raw, truncated: rawTruncated } = await readCapped(response, FETCH_MAX_BYTES)
    const isHtml = contentType.includes('html') || (!contentType && /^\s*<(!doctype|html)/i.test(raw))

    let body = ''
    let title = ''
    if (isHtml) {
      const meta = htmlMeta(raw)
      title = meta.title
      body = htmlToText(raw)
      if (meta.description && !body.startsWith(meta.description)) body = `${meta.description}\n\n${body}`
    } else {
      body = raw.trim()
    }

    if (!body) {
      return { ok: false, text: `页面取回来了(${finalUrl}),但抽取后没有任何文字内容——可能是纯前端渲染的页面,正文要等 JS 执行完才出现。` }
    }

    const clipped = body.length > limit
    const content = clipped ? body.slice(0, limit) : body
    const head = [
      `来源:${finalUrl}`,
      title ? `标题:${title}` : '',
      contentType ? `类型:${contentType}` : ''
    ].filter(Boolean).join('\n')
    const tail = clipped || rawTruncated ? `\n\n[内容过长,已截断到 ${content.length} 字符]` : ''
    return { ok: true, text: `${head}\n\n${content}${tail}` }
  } catch (error) {
    if (error && error.name === 'AbortError') return { ok: false, text: '抓取超时或被取消。' }
    const message = error && error.message ? error.message : String(error)
    return { ok: false, text: `抓取失败:${message}` }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

// ---------------- 网页搜索 ----------------

/**
 * 把 DuckDuckGo 的跳转链接还原成真实地址。
 *
 * 结果页里的 href 都是 `//duckduckgo.com/l/?uddg=<编码后的真实地址>&rut=...` 这种形式,
 * 直接把它交给模型等于给了个还得再跳一次的中间地址。uddg 参数就是真实地址,
 * 解一次 URL 编码即可;解不出来(比如是站内广告位)就原样返回。
 */
function unwrapDuckDuckGoLink(href) {
  const raw = String(href || '').trim()
  if (!raw) return ''
  // 协议相对地址补上 https。
  const absolute = raw.startsWith('//') ? `https:${raw}` : raw
  try {
    const parsed = new URL(absolute)
    const target = parsed.searchParams.get('uddg')
    if (target) return target
  } catch {
    /* 不是合法 URL,原样交回去 */
  }
  return absolute
}

/** 从一段 HTML 里取某个 class 的第一个匹配内容。 */
function firstMatch(html, regex) {
  const match = regex.exec(html)
  return match ? match[1] : ''
}

/**
 * 解析 DuckDuckGo 的 HTML 结果页。
 *
 * 结构是稳定的三段:每条结果一个 <div class="result">,里面 result__a 是标题链接、
 * result__snippet 是摘要。这里按结果块切分后再取,避免跨结果串味。
 * 页面改版时这里会取不到东西——那时如实回报「没有解析到结果」,而不是编几条出来。
 */
export function parseDuckDuckGoResults(html, limit) {
  const source = String(html || '')
  const results = []
  // 按 result__a 出现的位置切块:每块从当前标题起、到下一个标题前为止。
  const titleRe = /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi
  const blocks = []
  let match
  while ((match = titleRe.exec(source)) !== null) {
    blocks.push({ href: match[1], titleHtml: match[2], start: match.index })
  }
  for (let i = 0; i < blocks.length && results.length < limit; i += 1) {
    const block = blocks[i]
    const end = i + 1 < blocks.length ? blocks[i + 1].start : source.length
    const segment = source.slice(block.start, end)
    const snippet = firstMatch(segment, /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
    const url = unwrapDuckDuckGoLink(decodeEntities(block.href))
    const title = htmlToText(decodeEntities(block.titleHtml)).replace(/\s+/g, ' ').trim()
    if (!title && !url) continue
    results.push({
      title: title || '(无标题)',
      url,
      snippet: htmlToText(decodeEntities(snippet)).replace(/\s+/g, ' ').trim()
    })
  }
  return results
}

/** web_search 的实现:抓 DuckDuckGo 的结果页。 */
async function runWebSearch(args, signal) {
  const query = String(args.query || '').trim()
  if (!query) return { ok: false, text: '没有给出搜索关键词。' }
  const requested = Number(args.max_results)
  const limit = Number.isFinite(requested) && requested > 0
    ? Math.min(Math.floor(requested), SEARCH_MAX_RESULTS)
    : SEARCH_DEFAULT_RESULTS

  const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer)
      return { ok: false, text: '搜索已取消。' }
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    const response = await requestViaHost(endpoint, {
      method: 'GET',
      headers: {
        // 不带 UA 会被直接回一个空壳页;Accept-Language 影响结果语言。
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
      },
      signal: controller.signal
    })
    if (!response.ok) {
      return { ok: false, text: `搜索失败:服务返回 HTTP ${response.status}。可以改用 fetch_url 直接读已知网址。` }
    }
    const { text: html } = await readCapped(response, FETCH_MAX_BYTES)
    const results = parseDuckDuckGoResults(html, limit)
    if (!results.length) {
      return {
        ok: false,
        text:
          '搜索没有返回可解析的结果。可能是关键词太生僻、触发了搜索服务的频率限制,或结果页结构变了。' +
          '可以换个说法再搜,或直接用 fetch_url 读已知网址。'
      }
    }
    const lines = results.map((item, index) => {
      const head = `${index + 1}. ${item.title}`
      const url = `   ${item.url}`
      const snippet = item.snippet ? `   ${item.snippet}` : ''
      return [head, url, snippet].filter(Boolean).join('\n')
    })
    return {
      ok: true,
      text: `搜索「${query}」得到 ${results.length} 条结果:\n\n${lines.join('\n\n')}\n\n要看某条的正文,用 fetch_url 读它的网址。`
    }
  } catch (error) {
    if (error && error.name === 'AbortError') return { ok: false, text: '搜索超时或被取消。' }
    const message = error && error.message ? error.message : String(error)
    return { ok: false, text: `搜索失败:${message}` }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

// ---------------- 文档转 Markdown ----------------

/** 按扩展名判断文档类型;认不出时按二进制处理。 */
function documentKind(path) {
  const name = String(path || '').toLowerCase()
  const match = /\.([a-z0-9]+)$/.exec(name)
  const ext = match ? match[1] : ''
  if (ext === 'pdf') return 'pdf'
  if (ext === 'docx') return 'docx'
  if (ext === 'xlsx' || ext === 'xls' || ext === 'ods') return 'sheet'
  if (ext === 'pptx') return 'pptx'
  if (ext === 'odp') return 'slides'
  if (ext === 'csv' || ext === 'tsv') return 'csv'
  if (ext === 'rtf') return 'rtf'
  if (ext === 'epub') return 'epub'
  if (ext === 'odt') return 'odt'
  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || ext === 'json' || ext === 'log') return 'text'
  return ''
}

/** 把字节读成一个 UTF-8 字符串。 */
function bytesToText(buffer) {
  return new TextDecoder('utf-8').decode(new Uint8Array(buffer))
}

/**
 * 从宿主桥里取「读文件内容」与「登记授权」两个方法。
 *
 * 内置插件拿到的是原始的 window.toolzen（扁平方法 fileGrant / readFileContent），
 * 远程插件拿到的是 pluginApi 封装过的 api.file.grant / api.file.read（嵌套对象）。
 * 这个插件两种形态都可能跑（同一份代码既作内置、也能被当远程插件加载），所以两处都要认。
 */
function resolveFileBridge(api) {
  if (!api) return null
  const grant = typeof api.fileGrant === 'function'
    ? (paths) => api.fileGrant(paths)
    : api.file && typeof api.file.grant === 'function'
      ? (paths) => api.file.grant(paths)
      : null
  const read = typeof api.readFileContent === 'function'
    ? (request) => api.readFileContent(request)
    : api.file && typeof api.file.read === 'function'
      ? (request) => api.file.read(request)
      : null
  if (!read) return null
  return { grant, read }
}

/**
 * 完整读一个文件。
 *
 * 单次读取有上限,所以按 size/eof 循环读满。返回拼好的 ArrayBuffer——
 * PDF 这类解析器要整份字节,不能只给一段。
 */
async function readWholeFile(bridge, path) {
  const chunks = []
  let offset = 0
  let size = 0
  for (;;) {
    const chunk = await bridge.read({ path, offset, length: 8 * 1024 * 1024 })
    if (!chunk || !chunk.ok) {
      return { ok: false, message: (chunk && chunk.message) || '读取失败', code: chunk && chunk.code }
    }
    if (typeof chunk.size === 'number') size = chunk.size
    const data = chunk.data
    if (data && data.byteLength) {
      chunks.push(new Uint8Array(data))
      offset += data.byteLength
    }
    if (chunk.eof) break
    // 没到末尾又没读到字节:防死循环。
    if (!data || !data.byteLength) break
  }
  const total = chunks.reduce((sum, item) => sum + item.byteLength, 0)
  const merged = new Uint8Array(total)
  let cursor = 0
  for (const item of chunks) {
    merged.set(item, cursor)
    cursor += item.byteLength
  }
  return { ok: true, buffer: merged.buffer, size: size || total }
}

/**
 * PDF → 文本。逐页抽取,页间用标题隔开,便于模型定位。
 *
 * worker 必须在解析之前指好:pdfjs 默认会去猜一个 worker 地址,猜不到就抛
 * 「No GlobalWorkerOptions.workerSrc specified」。这里用 `?url` 让打包器把 worker 文件
 * 一并产出并给出真实地址——比手写路径可靠,换打包布局也不会失效。
 */
let pdfWorkerReady = null
async function ensurePdfWorker(pdfjs) {
  if (pdfWorkerReady) return pdfWorkerReady
  pdfWorkerReady = (async () => {
    try {
      const workerUrl = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    } catch {
      // 拿不到 worker 就退回在主线程里跑:慢一些,但能用。
      pdfjs.GlobalWorkerOptions.workerSrc = ''
    }
  })()
  return pdfWorkerReady
}

async function documentFromPdf(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  await ensurePdfWorker(pdfjs)
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    // 文档是用户本机的文件,不是远程内容;关掉 eval 相关的动态求值更稳妥。
    isEvalSupported: false
  }).promise
  const parts = []
  for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
    const page = await doc.getPage(pageNo)
    const content = await page.getTextContent()
    // 按 item 的 Y 坐标分行:不分组的话整页会挤成一行,表格与列表全糊在一起。
    const rows = []
    let currentY = null
    let currentLine = []
    for (const item of content.items) {
      if (!item || typeof item.str !== 'string') continue
      const y = item.transform ? Math.round(item.transform[5]) : null
      if (currentY === null || y === null || Math.abs(y - currentY) <= 2) {
        currentLine.push(item.str)
        if (y !== null) currentY = y
      } else {
        rows.push(currentLine.join(''))
        currentLine = [item.str]
        currentY = y
      }
    }
    if (currentLine.length) rows.push(currentLine.join(''))
    const text = rows.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    parts.push(`## 第 ${pageNo} 页\n\n${text || '(本页没有可抽取的文字)'}`)
  }
  return { text: parts.join('\n\n'), meta: `${doc.numPages} 页` }
}

/** docx → Markdown。mammoth 直接产出 Markdown,省一层转换。 */
async function documentFromDocx(buffer) {
  const mammoth = await import('mammoth')
  const result = await mammoth.convertToMarkdown({ arrayBuffer: buffer })
  return { text: String(result.value || ''), meta: '' }
}

/** 表格(xlsx/xls/ods/csv)→ Markdown 表格。 */
async function documentFromSheet(buffer, kind, path) {
  const XLSX = await import('xlsx')
  const data = new Uint8Array(buffer)
  // CSV 走 read 更省事;二进制表格走 read(array)。
  const book = kind === 'csv'
    ? XLSX.read(bytesToText(buffer), { type: 'string' })
    : XLSX.read(data, { type: 'array' })
  const parts = []
  const names = book.SheetNames || []
  for (const name of names) {
    const sheet = book.Sheets[name]
    if (!sheet) continue
    // 转成 Markdown 表格;空表就跳过,免得刷一屏表头。
    const markdown = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false })
    if (!markdown.length) continue
    const rows = markdown.slice(0, 200).map((row) => (Array.isArray(row) ? row : []))
    const header = rows[0].map((cell) => String(cell === undefined || cell === null ? '' : cell))
    const body = rows.slice(1)
    const lines = [
      `### ${name}`,
      '',
      `| ${header.map((cell) => cell.replace(/\|/g, '\\|') || ' ').join(' | ')} |`,
      `| ${header.map(() => '---').join(' | ')} |`
    ]
    for (const row of body) {
      const cells = header.map((_h, index) => {
        const value = row[index]
        return String(value === undefined || value === null ? '' : value).replace(/\|/g, '\\|').replace(/\n/g, ' ')
      })
      lines.push(`| ${cells.join(' | ')} |`)
    }
    if (markdown.length > 200) lines.push('', `(本表共 ${markdown.length} 行,只列出前 200 行)`)
    parts.push(lines.join('\n'))
  }
  return { text: parts.join('\n\n'), meta: `${names.length} 个工作表` }
}

/** 纯文本类:直接读,不做转换。 */
function documentFromText(buffer) {
  return { text: bytesToText(buffer), meta: '' }
}

// ---- zip 容器类(pptx / odt / odp / epub)----
//
// 这几种格式本质上都是 zip 里装若干 XML,只有取文本这件事要做,
// 没必要为它们各引一个解析库——项目里本来就有 jszip。

/** 从一段 XML 里取所有 <tag> 的纯文本。 */
function xmlTexts(xml, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi')
  const out = []
  let match
  while ((match = re.exec(xml)) !== null) out.push(match[1])
  return out
}

/** XML 片段 → 纯文本:去标签、解实体、收敛空白。 */
function xmlToPlain(fragment) {
  return decodeEntities(String(fragment || '').replace(/<[^>]*>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .trim()
}

/** 顺序读 zip 里的一批条目,返回能读到的文本。 */
async function readZipEntries(zip, names) {
  const out = []
  for (const name of names) {
    const entry = zip.file(name)
    if (!entry) continue
    try {
      out.push({ name, text: await entry.async('string') })
    } catch {
      /* 单个条目读不动就跳过,别让整份文档失败 */
    }
  }
  return out
}

/**
 * 载入 jszip 并打开一份 zip。
 *
 * jszip 是 CJS 包，`module.exports` 直接就是构造函数，**没有 .default**；
 * 但打包器在处理 ESM 互操作时可能把 default 指向它、也可能不指。两种都认，
 * 否则会拿到 undefined 再报一句莫名其妙的 "reading 'loadAsync'"。
 */
async function openZip(buffer) {
  const mod = await import('jszip')
  const JSZip = mod && typeof mod.default === 'function' ? mod.default : (typeof mod === 'function' ? mod : mod && mod.JSZip)
  if (typeof JSZip !== 'function') throw new Error('zip 解析器不可用')
  return JSZip.loadAsync(new Uint8Array(buffer))
}

/** pptx → Markdown：按幻灯片顺序取每页的文字。 */
async function documentFromPptx(buffer) {
  const zip = await openZip(buffer)
  // 幻灯片文件名形如 ppt/slides/slide1.xml,按数字排序才是真实页序
  // (字典序会把 slide10 排到 slide2 前面)。
  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(/(\d+)/.exec(a)?.[1] || 0)
      const nb = Number(/(\d+)/.exec(b)?.[1] || 0)
      return na - nb
    })
  if (!slideNames.length) return { text: '', meta: '' }
  const entries = await readZipEntries(zip, slideNames)
  const parts = entries.map((entry, index) => {
    const texts = xmlTexts(entry.text, 'a:t').map(xmlToPlain).filter(Boolean)
    return `## 第 ${index + 1} 页\n\n${texts.join('\n') || '(本页没有文字)'}`
  })
  return { text: parts.join('\n\n'), meta: `${slideNames.length} 页` }
}

/** odt / odp → Markdown：OpenDocument 的正文都在 content.xml 里。 */
async function documentFromOpenDocument(buffer, kind) {
  const zip = await openZip(buffer)
  const entry = zip.file('content.xml')
  if (!entry) return { text: '', meta: '' }
  const xml = await entry.async('string')
  // 段落与标题:odt 用 text:p / text:h,odp 用 draw:page 分页。
  if (kind === 'slides') {
    const pages = xmlTexts(xml, 'draw:page')
    const parts = pages.map((page, index) => {
      const texts = xmlTexts(page, 'text:p').map(xmlToPlain).filter(Boolean)
      return `## 第 ${index + 1} 页\n\n${texts.join('\n') || '(本页没有文字)'}`
    })
    return { text: parts.join('\n\n'), meta: `${pages.length} 页` }
  }
  const blocks = []
  // 标题单独成行,正文按段落。按出现顺序拼,不排序,保留原文结构。
  const re = /<(text:h|text:p)\b[^>]*>([\s\S]*?)<\/\1>/gi
  let match
  while ((match = re.exec(xml)) !== null) {
    const text = xmlToPlain(match[2])
    if (!text) continue
    blocks.push(match[1].toLowerCase() === 'text:h' ? `## ${text}` : text)
  }
  return { text: blocks.join('\n\n'), meta: '' }
}

/** epub → Markdown：按 spine 顺序取各章 HTML,转成纯文本。 */
async function documentFromEpub(buffer) {
  const zip = await openZip(buffer)
  // 优先按 OPF 里的 spine 顺序排;取不到就退回文件名排序。
  const opfName = Object.keys(zip.files).find((name) => /\.opf$/i.test(name))
  let order = []
  if (opfName) {
    const opfEntry = zip.file(opfName)
    if (opfEntry) {
      const opf = await opfEntry.async('string')
      const base = opfName.includes('/') ? opfName.slice(0, opfName.lastIndexOf('/') + 1) : ''
      order = xmlTexts(opf, 'itemref')
        .map((frag) => /idref\s*=\s*"([^"]+)"/i.exec(frag)?.[1] || '')
        .filter(Boolean)
    }
  }
  const htmlNames = Object.keys(zip.files)
    .filter((name) => /\.(x?html?|htm)$/i.test(name))
    .sort()
  // spine 只给了 id,还要从 manifest 找出对应的 href;这里做个简化映射:
  // 有 spine 就尽量按它排,没有就按文件名顺序。
  const manifest = {}
  if (opfName) {
    const opfEntry = zip.file(opfName)
    if (opfEntry) {
      const opf = await opfEntry.async('string')
      const base = opfName.includes('/') ? opfName.slice(0, opfName.lastIndexOf('/') + 1) : ''
      for (const item of xmlTexts(opf, 'item')) {
        const id = /id\s*=\s*"([^"]+)"/i.exec(item)?.[1]
        const href = /href\s*=\s*"([^"]+)"/i.exec(item)?.[1]
        if (id && href) manifest[id] = base + href
      }
    }
  }
  const ordered = order.map((id) => manifest[id]).filter((name) => name && zip.file(name))
  const targets = ordered.length ? ordered : htmlNames
  const entries = await readZipEntries(zip, targets)
  const parts = []
  for (const entry of entries) {
    const text = htmlToText(entry.text)
    if (text) parts.push(text)
  }
  return { text: parts.join('\n\n'), meta: `${parts.length} 章` }
}

/** RTF:剥掉控制字与分组,留下可读文字。 */
function documentFromRtf(buffer) {
  const raw = bytesToText(buffer)
  let text = raw
    // 十六进制转义 \'xx 按字节还原(这里按 latin1 近似,够读)。
    .replace(/\\'([0-9a-fA-F]{2})/g, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    // 分组与控制字。
    .replace(/\\[a-zA-Z]+-?\d* ?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\\\*/g, ' ')
  text = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return { text, meta: '' }
}

/** read_document 的实现。 */
async function runReadDocument(args, signal, context) {
  const path = String(args.path || '').trim()
  if (!path) return { ok: false, text: '没有给出文档路径。' }
  const api = context && context.api
  const bridge = resolveFileBridge(api)
  if (!bridge) {
    return { ok: false, text: '当前环境读不了本机文件。' }
  }
  const kind = documentKind(path)
  if (!kind) {
    return {
      ok: false,
      text: `认不出「${path}」的格式。已支持:PDF、docx、pptx、xlsx/xls/ods、odt、odp、epub、rtf、csv、txt/md/json。`
    }
  }
  if (signal && signal.aborted) return { ok: false, text: '已取消。' }

  // 先登记授权:读取只认「用户交出来过的路径」,这一步就是把它交出来。
  try {
    if (bridge.grant) await bridge.grant([path])
  } catch {
    /* grant 失败就让下面的 read 去报 not-granted,那里的错误信息更准 */
  }

  let read
  try {
    read = await readWholeFile(bridge, path)
  } catch (error) {
    return { ok: false, text: `读取失败:${error && error.message ? error.message : String(error)}` }
  }
  if (!read.ok) {
    const hint = read.code === 'not-granted' ? '(该路径不在授权范围内)' : ''
    return { ok: false, text: `读取失败:${read.message}${hint}` }
  }
  if (!read.size) return { ok: false, text: '这个文件是空的。' }

  let converted
  try {
    if (kind === 'pdf') converted = await documentFromPdf(read.buffer)
    else if (kind === 'docx') converted = await documentFromDocx(read.buffer)
    else if (kind === 'sheet' || kind === 'csv') converted = await documentFromSheet(read.buffer, kind, path)
    else if (kind === 'text') converted = documentFromText(read.buffer)
    else if (kind === 'rtf') converted = documentFromRtf(read.buffer)
    else if (kind === 'pptx') converted = await documentFromPptx(read.buffer)
    else if (kind === 'odt' || kind === 'slides') converted = await documentFromOpenDocument(read.buffer, kind)
    else if (kind === 'epub') converted = await documentFromEpub(read.buffer)
    else {
      return {
        ok: false,
        text: `暂不支持解析 ${kind} 格式(${path})。已支持:PDF、docx、pptx、xlsx/xls/ods、odt、odp、epub、csv、rtf、txt/md/json。`
      }
    }
  } catch (error) {
    return {
      ok: false,
      text: `解析失败:${error && error.message ? error.message : String(error)}。文件可能已损坏,或用了这个解析器不支持的变体。`
    }
  }

  const text = String((converted && converted.text) || '').trim()
  if (!text) {
    return { ok: false, text: `文件读出来了(${Math.round(read.size / 1024)}KB),但里面没有可抽取的文字——可能是扫描件或纯图片。` }
  }
  const requested = Number(args.max_chars)
  const limit = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : DOCUMENT_MAX_CHARS
  const clipped = text.length > limit
  const head = [
    `文件:${path}`,
    `大小:${Math.round(read.size / 1024)}KB`,
    converted.meta ? `概况:${converted.meta}` : ''
  ].filter(Boolean).join('\n')
  const tail = clipped ? `\n\n[内容过长,已截断到 ${limit} 字符]` : ''
  return { ok: true, text: `${head}\n\n${clipFor(text, limit)}${tail}` }
}

/** 按上限裁剪一段文本。 */
function clipFor(text, limit) {
  const value = String(text || '')
  return value.length > limit ? value.slice(0, limit) : value
}

// ---------------- 记忆 ----------------

/** 记忆的存储键。走 storage.js 那一层,后端由它按宿主能力选。 */
const MEMORY_KEY = 'chat_memory_v1'

/** 读全部记忆。读坏了就当没有,不要因为一条脏数据让工具整个不可用。 */
function readMemory() {
  try {
    const raw = loadValue(MEMORY_KEY, null)
    const list = Array.isArray(raw) ? raw : []
    return list.filter((item) => item && typeof item.content === 'string')
  } catch {
    return []
  }
}

/** 写回全部记忆。 */
function writeMemory(list) {
  try {
    return Boolean(saveValue(MEMORY_KEY, list))
  } catch {
    return false
  }
}

/** 记忆条目的展示行。 */
function formatMemoryItem(item, index) {
  const when = item.savedAt ? ` (${String(item.savedAt).slice(0, 10)})` : ''
  return `${index + 1}. ${item.content}${when}`
}

/** memory 的实现。 */
function runMemory(args) {
  const action = String(args.action || '').trim().toLowerCase()
  const list = readMemory()
  // 能不能写问 storage 那一层:它选中了后端才写得进去(浏览器预览退 localStorage 也算能写)。
  const canWrite = canPersist()

  if (action === 'save') {
    const content = String(args.content || '').trim()
    if (!content) return { ok: false, text: '没有给出要记住的内容。' }
    if (!canWrite) return { ok: false, text: '当前环境存不了记忆。' }
    if (content.length > MEMORY_MAX_CHARS) {
      return { ok: false, text: `这条太长(${content.length} 字),请压缩到 ${MEMORY_MAX_CHARS} 字以内再存。` }
    }
    // 同一条内容不重复存;已存在就只刷新时间。
    const existing = list.find((item) => item.content === content)
    if (existing) {
      existing.savedAt = new Date().toISOString()
      writeMemory(list)
      return { ok: true, text: `这条已经记过了,共 ${list.length} 条。` }
    }
    if (list.length >= MEMORY_MAX_ITEMS) {
      return { ok: false, text: `记忆已经有 ${list.length} 条,到上限了。先用 forget 删掉不再适用的再存。` }
    }
    list.push({ content, savedAt: new Date().toISOString() })
    if (!writeMemory(list)) return { ok: false, text: '写入记忆失败。' }
    return { ok: true, text: `已记住(共 ${list.length} 条):${content}` }
  }

  if (action === 'list') {
    if (!list.length) return { ok: true, text: '目前没有存过任何记忆。' }
    return { ok: true, text: `共 ${list.length} 条记忆:\n\n${list.map(formatMemoryItem).join('\n')}` }
  }

  if (action === 'recall') {
    const keyword = String(args.keyword || '').trim().toLowerCase()
    if (!keyword) return { ok: false, text: 'recall 需要给出 keyword。' }
    const hits = list.filter((item) => item.content.toLowerCase().includes(keyword))
    if (!hits.length) return { ok: true, text: `没有和「${keyword}」相关的记忆。` }
    return { ok: true, text: `找到 ${hits.length} 条和「${keyword}」相关的记忆:\n\n${hits.map(formatMemoryItem).join('\n')}` }
  }

  if (action === 'forget') {
    const keyword = String(args.keyword || '').trim().toLowerCase()
    if (!keyword) return { ok: false, text: 'forget 需要给出 keyword。' }
    if (!canWrite) return { ok: false, text: '当前环境改不了记忆。' }
    const kept = list.filter((item) => !item.content.toLowerCase().includes(keyword))
    const removed = list.length - kept.length
    if (!removed) return { ok: true, text: `没有和「${keyword}」相关的记忆,什么都没删。` }
    if (!writeMemory(kept)) return { ok: false, text: '删除记忆失败。' }
    return { ok: true, text: `删掉了 ${removed} 条和「${keyword}」相关的记忆,还剩 ${kept.length} 条。` }
  }

  return { ok: false, text: `不支持的 action「${action}」,可选:save / list / recall / forget。` }
}

const EXECUTORS = {
  fetch_url: runFetchUrl,
  web_search: runWebSearch,
  read_document: runReadDocument,
  memory: runMemory
}

/**
 * 执行一次工具调用。
 *
 * 任何失败都收成 { ok: false, text } 交回给模型,不往外抛:
 * 工具挂了只该让模型换条路,不该把整轮对话打断。
 *
 * @param name 工具名
 * @param args 已解析的参数对象
 * @param options { signal, api }
 */
export async function executeTool(name, args, options = {}) {
  const executor = EXECUTORS[String(name || '').trim()]
  if (!executor) {
    return { ok: false, text: `没有名为「${name}」的工具。` }
  }
  try {
    const run = executor(args || {}, options.signal, options)
    // 带超时跑:执行器内部各自也有超时,这里是兜底。
    // 文档解析要读整份文件再转换,比别的工具慢,给它更长的窗口。
    const timeout = name === 'read_document' ? TOOL_TIMEOUT_MS * 3 : TOOL_TIMEOUT_MS
    return await withTimeout(Promise.resolve(run), timeout, `工具「${toolLabel(name)}」执行超时`)
  } catch (error) {
    if (error && error.name === 'AbortError') return { ok: false, text: '已取消。' }
    return { ok: false, text: `工具执行出错:${error && error.message ? error.message : String(error)}` }
  }
}

/**
 * 把一次调用压成界面上那一行副标题,例如「读取网址 · https://docs.toolzen.top/…」。
 *
 * 只在界面上用,不发给模型。
 */
export function describeToolCall(name, args) {
  const params = args && typeof args === 'object' ? args : {}
  if (name === 'fetch_url') return String(params.url || '')
  if (name === 'web_search') return String(params.query || '')
  if (name === 'read_document') return String(params.path || '')
  if (name === 'memory') {
    const action = String(params.action || '')
    const detail = params.content || params.keyword || ''
    return detail ? `${action} · ${previewText(detail)}` : action
  }
  const first = Object.values(params)[0]
  return first === undefined ? '' : String(first)
}

/** 副标题里露一小截正文,让用户知道模型把什么喂进了工具;太长就截断。 */
function previewText(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}
