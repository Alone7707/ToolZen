// 内置工具:让模型能主动去取外部信息,而不是只会回一句「我看不到链接」。
//
// 为什么放在插件里而不是服务端:这些工具要用的东西(宿主代发的网络通道、系统剪贴板、
// 本机时间)都在客户端这一侧,服务端拿不到。模型只负责说「我要调哪个工具、参数是什么」,
// 真正干活的是这里。
//
// 一条工具调用在会话里的形状(挂在 assistant 消息的 toolCalls 上):
//   { id, name, arguments, result?, error?, status: 'running' | 'ok' | 'error' }
// providers.js 在发请求时把它展开成各协议认得的 tool_calls / tool_result 序列。
//
// 每个执行器都返回一句话给模型读,而不是抛异常——工具失败也是信息,
// 让模型知道「这个地址打不开」比让整轮对话崩掉有用得多。

import { requestViaHost } from './providers'

/** 抓取网页时的等待上限。 */
const FETCH_TIMEOUT_MS = 20000

/** 单次读取的响应体上限,防止一个大文件把内存和上下文一起撑爆。 */
const FETCH_MAX_BYTES = 2 * 1024 * 1024

/** 回给模型的正文默认长度与上限(字符)。 */
const FETCH_DEFAULT_CHARS = 6000
const FETCH_MAX_CHARS = 20000

/** 剪贴板回给模型的长度上限。 */
const CLIPBOARD_MAX_CHARS = 20000

/** 一个工具最多跑多久,超时就当作失败回报。 */
const TOOL_TIMEOUT_MS = 30000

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
      '只支持 http/https;返回的是抽取后的正文,HTML 标签与脚本已被去掉。',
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
    name: 'get_current_time',
    label: '当前时间',
    icon: '🕒',
    description: '获取当前日期与时间。用户问「今天几号」「现在几点」「距离某天还有多久」时使用,不要凭记忆猜。',
    parameters: {
      type: 'object',
      properties: {
        timezone: {
          type: 'string',
          description: 'IANA 时区名,例如 Asia/Shanghai、UTC、America/New_York。不填用本机时区。'
        }
      },
      required: []
    }
  },
  {
    name: 'calculate',
    label: '计算器',
    icon: '🧮',
    description:
      '精确计算一个数学表达式,支持 + - * / % ^ 与括号,以及 sqrt/abs/round/floor/ceil/min/max/pow/log/ln/exp/sin/cos/tan 等函数和 pi/e 常量。' +
      '涉及多位数的四则运算时用它,不要心算。',
    parameters: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: '要计算的表达式,例如 (1+2.5)*3^2 或 sqrt(144)+log(1000)' }
      },
      required: ['expression']
    }
  },
  {
    name: 'read_clipboard',
    label: '读剪贴板',
    icon: '📋',
    description: '读取用户系统剪贴板里的纯文本。用户说「看看我复制的内容」「分析一下我刚复制的这段」时使用。',
    parameters: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'encode_text',
    label: '编解码',
    icon: '🔤',
    description:
      '对文本做编码或解码,支持 base64 / url / html / unicode 四种。' +
      '遇到一串 Base64、被百分号转义的网址、&amp;#xxx; 形式的 HTML 实体或 \\uXXXX 转义时用它还原,不要自己逐字推。',
    parameters: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: [
            'base64_encode',
            'base64_decode',
            'url_encode',
            'url_decode',
            'html_encode',
            'html_decode',
            'unicode_encode',
            'unicode_decode'
          ],
          description: '做哪一种:base64 / url / html / unicode 各带 _encode 与 _decode 两个方向'
        },
        text: { type: 'string', description: '要处理的原文' }
      },
      required: ['mode', 'text']
    }
  },
  {
    name: 'hash_text',
    label: '哈希',
    icon: '#️⃣',
    description:
      '计算一段文本的哈希值,返回十六进制字符串,支持 md5 / sha1 / sha224 / sha256 / sha384 / sha512。' +
      '比对摘要、校验和时使用,不要凭记忆写出一串哈希。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要计算哈希的原文' },
        algorithm: {
          type: 'string',
          enum: ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512'],
          description: '哈希算法,默认 sha256'
        }
      },
      required: ['text']
    }
  },
  {
    name: 'format_json',
    label: 'JSON 工具',
    icon: '🧩',
    description:
      '校验、格式化或压缩一段 JSON。格式化会按缩进重排并保留字段原有顺序;' +
      '语法出错时会指出出错的行列,便于定位。用户贴来一段接口返回、配置或日志时使用。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'JSON 文本' },
        mode: {
          type: 'string',
          enum: ['format', 'minify', 'validate'],
          description: 'format 缩进美化(默认)、minify 压成一行、validate 只校验不改动'
        },
        indent: { type: 'integer', description: '缩进空格数,默认 2,范围 0-8' }
      },
      required: ['text']
    }
  },
  {
    name: 'convert_timestamp',
    label: '时间戳转换',
    icon: '⏱',
    description:
      '在 Unix 时间戳与日期时间之间互转。给数字会按秒或毫秒自动识别并换算成日期,同时给出 UTC 与本机时间;' +
      '给日期时间字符串则反过来算出时间戳。用户问「这个时间戳是什么时候」「某时刻的时间戳是多少」时使用。',
    parameters: {
      type: 'object',
      properties: {
        value: {
          type: 'string',
          description: '时间戳(如 1700000000 或 1700000000000)或日期时间字符串(如 2024-01-01 08:00:00)'
        },
        timezone: {
          type: 'string',
          description: '按哪个时区解释与输出,IANA 名,如 Asia/Shanghai;不填用本机时区'
        }
      },
      required: ['value']
    }
  },
  {
    name: 'generate_uuid',
    label: '随机标识',
    icon: '🎲',
    description:
      '生成 UUID(v4)或指定长度的随机字符串。需要造测试数据、占位 ID、随机串时使用——' +
      '不要凭想象编一个,那样既不唯一也不随机。',
    parameters: {
      type: 'object',
      properties: {
        count: { type: 'integer', description: '生成几个,默认 1,上限 50' },
        kind: {
          type: 'string',
          enum: ['uuid', 'hex', 'alnum'],
          description: 'uuid 为标准 UUID v4(默认);hex 为十六进制随机串;alnum 为字母数字随机串'
        },
        length: { type: 'integer', description: 'kind 为 hex / alnum 时的长度,默认 32,范围 4-256' }
      },
      required: []
    }
  },
  {
    name: 'text_lines',
    label: '行处理',
    icon: '📑',
    description:
      '按行处理文本:去重、排序、去空行、修剪首尾空白、倒序、加行号,并给出字符/单词/行数统计。' +
      '清理清单、日志、导出的列表时使用。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要处理的文本' },
        operations: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['trim', 'dedupe', 'sort', 'sort-desc', 'remove-empty', 'reverse', 'number']
          },
          description:
            '按给定顺序依次执行:trim 去每行首尾空白、dedupe 去重(保留首次出现)、sort 升序、sort-desc 降序、' +
            'remove-empty 去掉空行、reverse 倒序、number 加行号'
        }
      },
      required: ['text']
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

/** get_current_time 的实现。 */
function runCurrentTime(args) {
  const timezone = String(args.timezone || '').trim()
  const now = new Date()
  const local = {
    iso: now.toISOString(),
    date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
    time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`,
    weekday: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()],
    offsetMinutes: -now.getTimezoneOffset()
  }
  const lines = [
    `本机时间:${local.date} ${local.time} ${local.weekday}(UTC${local.offsetMinutes >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(local.offsetMinutes) / 60)).padStart(2, '0')}:${String(Math.abs(local.offsetMinutes) % 60).padStart(2, '0')})`,
    `UTC 时间:${local.iso}`
  ]
  if (timezone) {
    try {
      const formatted = new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone,
        dateStyle: 'full',
        timeStyle: 'medium'
      }).format(now)
      lines.push(`${timezone} 时间:${formatted}`)
    } catch {
      lines.push(`时区「${timezone}」无法识别,只给出上面两条。`)
    }
  }
  return { ok: true, text: lines.join('\n') }
}

// ---------------- 表达式求值(计算器) ----------------
// 自己写一遍而不是用 eval:模型给的表达式直接 eval 等于把执行权交出去,
// 而且 Function 构造在不少环境里会被 CSP 拦掉。

const CALC_FUNCTIONS = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  trunc: Math.trunc,
  sign: Math.sign,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log10,
  log2: Math.log2,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  hypot: Math.hypot
}

const CALC_CONSTANTS = { pi: Math.PI, e: Math.E }

/** 把表达式切成记号。 */
function tokenizeExpression(source) {
  const tokens = []
  let index = 0
  const text = String(source || '')
  while (index < text.length) {
    const char = text[index]
    if (/\s/.test(char)) {
      index += 1
      continue
    }
    if (/[0-9.]/.test(char)) {
      let literal = ''
      while (index < text.length && /[0-9._]/.test(text[index])) {
        literal += text[index]
        index += 1
      }
      // 科学计数法:1e3 / 2.5E-2
      if (index < text.length && /[eE]/.test(text[index]) && /[0-9+\-]/.test(text[index + 1] || '')) {
        literal += text[index]
        index += 1
        if (/[+\-]/.test(text[index] || '')) {
          literal += text[index]
          index += 1
        }
        while (index < text.length && /[0-9]/.test(text[index])) {
          literal += text[index]
          index += 1
        }
      }
      const value = Number(literal.replace(/_/g, ''))
      if (!Number.isFinite(value)) throw new Error(`无法识别的数字「${literal}」`)
      tokens.push({ type: 'number', value })
      continue
    }
    if (/[a-zA-Z_]/.test(char)) {
      let name = ''
      while (index < text.length && /[a-zA-Z0-9_]/.test(text[index])) {
        name += text[index]
        index += 1
      }
      tokens.push({ type: 'name', value: name.toLowerCase() })
      continue
    }
    if ('+-*/%^(),'.includes(char)) {
      tokens.push({ type: 'op', value: char })
      index += 1
      continue
    }
    throw new Error(`表达式里有不认识的字符「${char}」`)
  }
  return tokens
}

/** 递归下降求值:expr → term → unary → power → primary。 */
function evaluateTokens(tokens) {
  let position = 0
  const peek = () => tokens[position] || null
  const eat = (value) => {
    const token = peek()
    if (!token || token.value !== value) throw new Error(`表达式在「${value}」处不完整`)
    position += 1
    return token
  }

  function parseExpression() {
    let left = parseTerm()
    for (;;) {
      const token = peek()
      if (!token || (token.value !== '+' && token.value !== '-')) return left
      position += 1
      const right = parseTerm()
      left = token.value === '+' ? left + right : left - right
    }
  }

  function parseTerm() {
    let left = parseUnary()
    for (;;) {
      const token = peek()
      if (!token || (token.value !== '*' && token.value !== '/' && token.value !== '%')) return left
      position += 1
      const right = parseUnary()
      if (token.value === '*') left *= right
      else if (token.value === '/') left /= right
      else left %= right
    }
  }

  function parseUnary() {
    const token = peek()
    if (token && token.type === 'op' && (token.value === '-' || token.value === '+')) {
      position += 1
      const value = parseUnary()
      return token.value === '-' ? -value : value
    }
    return parsePower()
  }

  function parsePower() {
    const base = parsePrimary()
    const token = peek()
    if (token && token.value === '^') {
      position += 1
      // 右结合,且指数允许再带一元负号:2^-1
      return Math.pow(base, parseUnary())
    }
    return base
  }

  function parsePrimary() {
    const token = peek()
    if (!token) throw new Error('表达式不完整')
    if (token.type === 'number') {
      position += 1
      return token.value
    }
    if (token.value === '(') {
      position += 1
      const value = parseExpression()
      eat(')')
      return value
    }
    if (token.type === 'name') {
      position += 1
      const name = token.value
      if (peek() && peek().value === '(') {
        position += 1
        const callArgs = []
        if (peek() && peek().value !== ')') {
          callArgs.push(parseExpression())
          while (peek() && peek().value === ',') {
            position += 1
            callArgs.push(parseExpression())
          }
        }
        eat(')')
        const fn = CALC_FUNCTIONS[name]
        if (!fn) throw new Error(`不支持的函数「${name}」`)
        return fn(...callArgs)
      }
      if (name in CALC_CONSTANTS) return CALC_CONSTANTS[name]
      throw new Error(`不认识的名称「${name}」`)
    }
    throw new Error(`表达式在「${token.value}」处不完整`)
  }

  const result = parseExpression()
  if (position !== tokens.length) throw new Error('表达式里有无法解析的多余内容')
  return result
}

/** calculate 的实现。 */
function runCalculate(args) {
  const expression = String(args.expression || '').trim()
  if (!expression) return { ok: false, text: '没有给出要计算的表达式。' }
  if (expression.length > 500) return { ok: false, text: '表达式过长。' }
  try {
    const value = evaluateTokens(tokenizeExpression(expression))
    if (!Number.isFinite(value)) {
      return { ok: false, text: `「${expression}」算不出有限结果(除以零或溢出)。` }
    }
    // 浮点误差很常见(0.1+0.2),按有效数字收一下再回报。
    const pretty = Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(12)))
    return { ok: true, text: `${expression} = ${pretty}` }
  } catch (error) {
    return { ok: false, text: `计算失败:${error && error.message ? error.message : String(error)}` }
  }
}

/** read_clipboard 的实现。 */
async function runReadClipboard(_args, _signal, context) {
  const api = context && context.api
  if (!api || typeof api.readClipboardText !== 'function') {
    return { ok: false, text: '当前环境读不到系统剪贴板。' }
  }
  try {
    const text = String((await api.readClipboardText()) || '')
    if (!text.trim()) return { ok: false, text: '剪贴板里没有文本内容(可能是空的,或只有图片/文件)。' }
    const clipped = text.length > CLIPBOARD_MAX_CHARS
    return {
      ok: true,
      text: clipped
        ? `${text.slice(0, CLIPBOARD_MAX_CHARS)}\n\n[内容过长,已截断到 ${CLIPBOARD_MAX_CHARS} 字符]`
        : text
    }
  } catch (error) {
    return { ok: false, text: `读取剪贴板失败:${error && error.message ? error.message : String(error)}` }
  }
}

// ---------------- 编解码 ----------------

/** 文本回给模型的长度上限,防止一份大文件把上下文挤爆。 */
const TRANSFORM_MAX_CHARS = 20000

/** 截断一段要回给模型的文本,并在尾部如实说明。 */
function clipForModel(text, limit = TRANSFORM_MAX_CHARS) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n\n[内容过长,已截断到 ${limit} 字符]`
}

/**
 * URL 编码。
 *
 * 用 encodeURIComponent 而不是 encodeURI:这里处理的是一段「值」,分隔符该一并转义;
 * 空格转成 %20 而不是 +,因为 + 只在表单编码里代表空格,放在路径或查询值里是字面量加号,
 * 还原时容易出错。
 */
function urlEncode(text) {
  return encodeURIComponent(String(text ?? ''))
}

/** URL 解码;非法百分号序列会抛错,交给调用方报给模型。 */
function urlDecode(text) {
  return decodeURIComponent(String(text ?? ''))
}

/** HTML 实体编码:只转义会改变结构的五个字符,其余原样保留。 */
const ESCAPES_FOR_HTML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function htmlEncode(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ESCAPES_FOR_HTML[c])
}

/** HTML 实体解码,复用抓网页那套(支持命名实体与数字实体)。 */
function htmlDecode(text) {
  return decodeEntities(text)
}

/** 把非 ASCII 字符转成 \uXXXX;ASCII 原样保留。 */
function unicodeEncode(text) {
  let out = ''
  for (const char of String(text ?? '')) {
    const code = char.codePointAt(0)
    if (code < 0x80) {
      out += char
    } else if (code > 0xffff) {
      // 辅助平面要写成代理对,单个 \u{...} 不是所有语言都认。
      const high = Math.floor((code - 0x10000) / 0x400) + 0xd800
      const low = ((code - 0x10000) % 0x400) + 0xdc00
      out += `\\u${high.toString(16).padStart(4, '0')}\\u${low.toString(16).padStart(4, '0')}`
    } else {
      out += `\\u${code.toString(16).padStart(4, '0')}`
    }
  }
  return out
}

/** 还原 \uXXXX(含代理对)。 */
function unicodeDecode(text) {
  return String(text ?? '')
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : _m
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/** base64 编码:先按 UTF-8 转字节再编码,否则中文会直接抛错。 */
function base64Encode(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** base64 解码:解出来按 UTF-8 解释,中文才不会变成乱码。 */
function base64Decode(text) {
  const cleaned = String(text ?? '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(cleaned)
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return new TextDecoder('utf-8').decode(bytes)
}

/** encode_text 的实现。 */
function runEncodeText(args) {
  const mode = String(args.mode || '').trim().toLowerCase()
  const text = String(args.text ?? '')
  if (!text) return { ok: false, text: '没有给出要处理的文本。' }
  const handlers = {
    base64_encode: base64Encode,
    base64_decode: base64Decode,
    url_encode: urlEncode,
    url_decode: urlDecode,
    html_encode: htmlEncode,
    html_decode: htmlDecode,
    unicode_encode: unicodeEncode,
    unicode_decode: unicodeDecode
  }
  const handler = handlers[mode]
  if (!handler) {
    return { ok: false, text: `不支持的编码方式「${mode}」,可选:${Object.keys(handlers).join(' / ')}。` }
  }
  try {
    const result = handler(text)
    return { ok: true, text: clipForModel(result) }
  } catch (error) {
    // 解码失败通常就是输入不是合法的编码串,如实说一句比抛栈有用。
    return { ok: false, text: `${mode} 处理失败:${error && error.message ? error.message : String(error)}` }
  }
}

// ---------------- 哈希 ----------------

/** hash_text 的实现。走宿主的 node:crypto,渲染层拿不到同步的哈希。 */
async function runHashText(args, _signal, context) {
  const text = String(args.text ?? '')
  if (!text) return { ok: false, text: '没有给出要计算哈希的文本。' }
  const algorithm = String(args.algorithm || 'sha256').trim().toLowerCase()
  const supported = ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512']
  if (!supported.includes(algorithm)) {
    return { ok: false, text: `不支持的哈希算法「${algorithm}」,可选:${supported.join(' / ')}。` }
  }
  const api = context && context.api
  const bridge = api && typeof api.hashText === 'function' ? api : (typeof window !== 'undefined' ? window.toolzen : null)
  if (!bridge || typeof bridge.hashText !== 'function') {
    return { ok: false, text: '当前环境拿不到哈希能力。' }
  }
  try {
    const digest = String((await bridge.hashText({ algorithm, text })) || '')
    if (!digest) return { ok: false, text: '哈希计算没有返回结果。' }
    return { ok: true, text: `${algorithm}(${text.length} 字符) = ${digest}` }
  } catch (error) {
    return { ok: false, text: `哈希计算失败:${error && error.message ? error.message : String(error)}` }
  }
}

// ---------------- JSON ----------------

/** 把 JSON.parse 的位置换算成行列,便于用户定位。 */
function jsonErrorPosition(text, error) {
  const message = String((error && error.message) || '')
  // 各家引擎的说法不一,但基本都带 "position N"。
  const match = /position\s+(\d+)/i.exec(message)
  if (!match) return ''
  const offset = Number(match[1])
  if (!Number.isFinite(offset) || offset < 0) return ''
  const before = text.slice(0, offset)
  const line = before.split('\n').length
  const column = offset - before.lastIndexOf('\n')
  return `(第 ${line} 行第 ${column} 列)`
}

/** format_json 的实现。 */
function runFormatJson(args) {
  const text = String(args.text ?? '')
  if (!text.trim()) return { ok: false, text: '没有给出 JSON 文本。' }
  const mode = String(args.mode || 'format').trim().toLowerCase()
  const requested = Number(args.indent)
  const indent = Number.isFinite(requested) ? Math.min(Math.max(Math.floor(requested), 0), 8) : 2

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const where = jsonErrorPosition(text, error)
    return { ok: false, text: `JSON 解析失败${where}:${error && error.message ? error.message : String(error)}` }
  }

  if (mode === 'validate') {
    const kind = Array.isArray(parsed) ? `数组,${parsed.length} 项` : parsed === null ? 'null' : typeof parsed === 'object' ? `对象,${Object.keys(parsed).length} 个字段` : typeof parsed
    return { ok: true, text: `JSON 合法:顶层是${kind}。` }
  }
  const output = mode === 'minify' ? JSON.stringify(parsed) : JSON.stringify(parsed, null, indent)
  return { ok: true, text: clipForModel(output) }
}

// ---------------- 时间戳 ----------------

/** 把 Date 按指定时区格式化成可读串;时区非法时回退本机。 */
function formatInZone(date, timezone) {
  if (timezone) {
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone,
        dateStyle: 'full',
        timeStyle: 'medium'
      }).format(date)
    } catch {
      /* 时区名不合法,走下面的本机格式 */
    }
  }
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** convert_timestamp 的实现。 */
function runConvertTimestamp(args) {
  const raw = String(args.value ?? '').trim()
  if (!raw) return { ok: false, text: '没有给出要转换的时间戳或日期时间。' }
  const timezone = String(args.timezone || '').trim()

  // 纯数字(可带正负号)按时间戳处理:10 位附近当秒,13 位附近当毫秒。
  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    const numeric = Number(raw)
    if (!Number.isFinite(numeric)) return { ok: false, text: `「${raw}」不是有效数字。` }
    // 秒级时间戳约 1e9,毫秒级约 1e12;取中间量级判断,并允许小数秒。
    const milliseconds = Math.abs(numeric) >= 1e11 ? numeric : numeric * 1000
    const date = new Date(milliseconds)
    if (Number.isNaN(date.getTime())) return { ok: false, text: `时间戳「${raw}」超出可表示范围。` }
    const unit = Math.abs(numeric) >= 1e11 ? '毫秒' : '秒'
    return {
      ok: true,
      text: [
        `输入:${raw}(${unit}级)`,
        `UTC:${date.toISOString()}`,
        `本机:${formatInZone(date, '')}`,
        timezone ? `${timezone}:${formatInZone(date, timezone)}` : ''
      ].filter(Boolean).join('\n')
    }
  }

  // 非纯数字:当日期时间字符串解析。
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, text: `无法把「${raw}」解析成日期时间。可用形如 2024-01-01 08:00:00 或 2024-01-01T08:00:00Z 的写法。` }
  }
  return {
    ok: true,
    text: [
      `输入:${raw}`,
      `UTC:${parsed.toISOString()}`,
      `秒级时间戳:${Math.floor(parsed.getTime() / 1000)}`,
      `毫秒级时间戳:${parsed.getTime()}`,
      timezone ? `${timezone}:${formatInZone(parsed, timezone)}` : ''
    ].filter(Boolean).join('\n')
  }
}

// ---------------- 随机标识 ----------------

/** 取一个密码学安全的随机源;拿不到就退回 Math.random(仅用于造测试数据)。 */
function randomBytes(length) {
  const bytes = new Uint8Array(length)
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes)
    return bytes
  }
  for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  return bytes
}

/** 生成一个 UUID v4。 */
function uuidV4() {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
  const bytes = randomBytes(16)
  // 版本位与变体位按 RFC 4122 打上。
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const RANDOM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

/** generate_uuid 的实现。 */
function runGenerateUuid(args) {
  const requestedCount = Number(args.count)
  const count = Number.isFinite(requestedCount) ? Math.min(Math.max(Math.floor(requestedCount), 1), 50) : 1
  const kind = String(args.kind || 'uuid').trim().toLowerCase()
  const requestedLength = Number(args.length)
  const length = Number.isFinite(requestedLength) ? Math.min(Math.max(Math.floor(requestedLength), 4), 256) : 32

  const make = () => {
    if (kind === 'uuid') return uuidV4()
    if (kind === 'hex') {
      return Array.from(randomBytes(Math.ceil(length / 2)), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, length)
    }
    if (kind === 'alnum') {
      const bytes = randomBytes(length)
      // 取模会带来极轻微的偏置;这里只用于造测试数据,不追求均匀性。
      return Array.from(bytes, (b) => RANDOM_ALPHABET[b % RANDOM_ALPHABET.length]).join('')
    }
    return ''
  }

  if (!make()) {
    return { ok: false, text: `不支持的类型「${kind}」,可选:uuid / hex / alnum。` }
  }
  const list = Array.from({ length: count }, make)
  return { ok: true, text: list.join('\n') }
}

// ---------------- 行处理 ----------------

/** text_lines 的实现。 */
function runTextLines(args) {
  const text = String(args.text ?? '')
  if (!text) return { ok: false, text: '没有给出要处理的文本。' }
  const operations = Array.isArray(args.operations) ? args.operations.map((item) => String(item || '').trim()) : []
  const supported = ['trim', 'dedupe', 'sort', 'sort-desc', 'remove-empty', 'reverse', 'number']

  let lines = text.split(/\r?\n/)
  const applied = []
  // 加行号是最后一道「装饰」,统计词数时要把编号前缀摘掉,否则 1. 2. 会被当成词。
  let numbering = false
  for (const operation of operations) {
    if (!supported.includes(operation)) {
      return { ok: false, text: `不支持的操作「${operation}」,可选:${supported.join(' / ')}。` }
    }
    if (operation === 'trim') lines = lines.map((line) => line.trim())
    else if (operation === 'remove-empty') lines = lines.filter((line) => line.trim() !== '')
    else if (operation === 'dedupe') lines = Array.from(new Set(lines))
    else if (operation === 'sort') lines = [...lines].sort((a, b) => a.localeCompare(b, 'zh'))
    else if (operation === 'sort-desc') lines = [...lines].sort((a, b) => b.localeCompare(a, 'zh'))
    else if (operation === 'reverse') lines = [...lines].reverse()
    else if (operation === 'number') {
      const width = String(lines.length).length
      lines = lines.map((line, index) => `${String(index + 1).padStart(width, ' ')}. ${line}`)
      numbering = true
    }
    applied.push(operation)
  }

  const joined = lines.join('\n')
  // 统计口径:行数与字符数按最终结果(用户看到的就是这个),词数按去掉行号前缀的内容。
  const counted = numbering ? lines.map((line) => line.replace(/^\s*\d+\.\s?/, '')) : lines
  const nonEmpty = counted.filter((line) => line.trim() !== '')
  const words = nonEmpty.reduce((total, line) => total + line.split(/\s+/).filter(Boolean).length, 0)
  const stats = `共 ${lines.length} 行(${nonEmpty.length} 行非空)· ${joined.length} 字符 · ${words} 个词`
  const head = applied.length ? `已执行:${applied.join(' → ')}\n${stats}` : stats
  return { ok: true, text: `${head}\n\n${clipForModel(joined)}` }
}

const EXECUTORS = {
  fetch_url: runFetchUrl,
  get_current_time: runCurrentTime,
  calculate: runCalculate,
  read_clipboard: runReadClipboard,
  encode_text: runEncodeText,
  hash_text: runHashText,
  format_json: runFormatJson,
  convert_timestamp: runConvertTimestamp,
  generate_uuid: runGenerateUuid,
  text_lines: runTextLines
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
    return await withTimeout(Promise.resolve(run), TOOL_TIMEOUT_MS, `工具「${toolLabel(name)}」执行超时`)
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
  if (name === 'get_current_time') return String(params.timezone || '本机时区')
  if (name === 'calculate') return String(params.expression || '')
  if (name === 'read_clipboard') return '系统剪贴板'
  if (name === 'encode_text') return `${String(params.mode || '')} · ${previewText(params.text)}`
  if (name === 'hash_text') return `${String(params.algorithm || 'sha256')} · ${previewText(params.text)}`
  if (name === 'format_json') return `${String(params.mode || 'format')} · ${previewText(params.text)}`
  if (name === 'convert_timestamp') return String(params.value || '')
  if (name === 'generate_uuid') {
    const kind = String(params.kind || 'uuid')
    const count = Number(params.count)
    return Number.isFinite(count) && count > 1 ? `${kind} × ${count}` : kind
  }
  if (name === 'text_lines') {
    const ops = Array.isArray(params.operations) ? params.operations.join(' → ') : ''
    return ops || previewText(params.text)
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
