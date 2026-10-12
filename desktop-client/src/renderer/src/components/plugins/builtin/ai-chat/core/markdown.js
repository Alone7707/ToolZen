// 轻量安全的 Markdown 渲染。
//
// 顺序:先整体 HTML 转义,再把“代码块 / 行内代码”替换为占位符保护起来,然后做块级与行内
// 解析,最后还原占位符。因为所有用户可见文本在进入时就已转义,且只允许本文件生成的标签,
// 即使模型输出的内容包含 <script> 或属性注入也不会执行(XSS 安全)。

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c])
}

// 代码块右上角那颗复制按钮的图标,与消息级复制按钮同一个图形,读起来才是同一件事。
const COPY_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>'

// 占位符用两个控制字符区分:代码块(整体保护)与行内代码。
const BLOCK_MARK = String.fromCharCode(1)
const INLINE_MARK = String.fromCharCode(2)
const ALL_MARKS = String.fromCharCode(1) + String.fromCharCode(2)
const PLACEHOLDER_RE = new RegExp(`[${ALL_MARKS}](\\d+)[${ALL_MARKS}]`, 'g')
const CODE_LINE_RE = new RegExp(`^[${BLOCK_MARK}](\\d+)[${BLOCK_MARK}]$`)

/** 行内格式:粗体 / 斜体 / 删除线 / 安全链接。占位符(控制字符)不受影响。 */
function inline(value) {
  let s = String(value)
  s = s
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(
      /\[([^\]\n]*)\]\(((?:https?:\/\/)[^)\s]+)\)/g,
      (_match, title, url) =>
        `<a class="tz-md-link" href="${url}" target="_blank" rel="noopener noreferrer">${title}</a>`
    )
  return s
}

// ---------------- 表格 ----------------
// GFM 表格:表头行 + 分隔行(| --- | :-: |)+ 若干数据行。
//
// 注意这里处理的是**已经整体 HTML 转义过**的文本(见 renderMarkdown 第一步),所以
// 单元格里的 & 已经是 &amp;、| 仍是字面量竖线。解析时不用再考虑注入。

/** 一行是不是表格的分隔行,如 | --- | :---: | ---: |。 */
function isTableDelimiter(line) {
  const cells = splitTableRow(line)
  if (!cells.length) return false
  // 每个单元格必须是 :?-{1,}:? 的形状(GFM 允许一个以上的短横)。
  return cells.every((cell) => /^:?-+:?$/.test(cell.trim()))
}

/**
 * 把一行表格按未转义的竖线切开。
 *
 * 行首行尾那个可选的竖线要丢掉,否则会切出两个空单元格——模型两种写法都会用
 * (| a | b | 和 a | b)。
 */
function splitTableRow(line) {
  let text = String(line).trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|')) text = text.slice(0, -1)
  return text.split('|').map((cell) => cell.trim())
}

/** 从分隔行里读出每列的对齐方式:left / center / right / 空。 */
function tableAlignments(delimiterLine) {
  return splitTableRow(delimiterLine).map((cell) => {
    const value = cell.trim()
    const left = value.startsWith(':')
    const right = value.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return ''
  })
}

/**
 * 试着从 lines[start] 起解析一张表。
 *
 * 返回 null 表示这里不是表格(那就交回给普通的逐行解析)。判据很硬:第一行必须含竖线、
 * 第二行必须是分隔行——只靠「有竖线」会把正文里随手打的 a | b 也吃成表格。
 */
function parseTable(lines, start) {
  const headerLine = lines[start]
  const delimiterLine = lines[start + 1]
  if (headerLine === undefined || delimiterLine === undefined) return null
  if (!headerLine.includes('|') || !isTableDelimiter(delimiterLine)) return null

  const headers = splitTableRow(headerLine)
  const aligns = tableAlignments(delimiterLine)
  // 以表头列数为准:分隔行列数对不上时按表头截断/补齐(GFM 也是这么办的)。
  const columnCount = headers.length
  if (!columnCount) return null

  const rows = []
  let i = start + 2
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim() || !line.includes('|')) break
    rows.push(splitTableRow(line))
    i += 1
  }

  return { headers, aligns, rows, columnCount, next: i }
}

/** 把一张表渲染成 <table>。单元格内容仍走行内格式(粗体 / 链接 / 行内代码)。 */
function renderTable(table) {
  const { headers, aligns, rows, columnCount } = table
  const alignAttr = (index) => {
    const align = aligns[index]
    return align ? ` style="text-align:${align}"` : ''
  }
  const head = headers
    .map((cell, index) => `<th${alignAttr(index)}>${inline(cell)}</th>`)
    .join('')
  const body = rows
    .map((row) => {
      // 行里的列数与表头不一致时补齐,免得表格塌掉。
      const cells = []
      for (let index = 0; index < columnCount; index += 1) {
        cells.push(`<td${alignAttr(index)}>${inline(row[index] === undefined ? '' : row[index])}</td>`)
      }
      return `<tr>${cells.join('')}</tr>`
    })
    .join('')
  return (
    '<div class="tz-md-table-wrap"><table class="tz-md-table">' +
    `<thead><tr>${head}</tr></thead>` +
    (body ? `<tbody>${body}</tbody>` : '') +
    '</table></div>'
  )
}

/**
 * 把模型输出的 Markdown 安全渲染为 HTML 片段(用于 v-html)。
 * 不支持的能力(嵌套列表/数学公式等)会以文本形式保留,不会损坏内容。
 */
export function renderMarkdown(source) {
  if (!source) return ''
  const text = escapeHtml(source)
  const stored = []

  // 1) 代码块(``` 或 ~~~)整体取出 → 占位
  let body = text.replace(
    /^((?:`{3,}|~{3,}))[ \t]*([^\n]*)\n([\s\S]*?)\n[ \t]*\1[ \t]*$/gm,
    (_match, _fence, lang, code) => {
      const safeLang = String(lang || '')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 24)
      // 去掉首尾空行:模型常在围栏内侧留一行空,渲染出来就是顶上多一条空白。
      const trimmed = String(code).replace(/^\s*\n/, '').replace(/\s+$/, '')
      // 外层套一个定位容器,复制按钮才有个角可钉。按钮不带内容,点击时从兄弟 code 读文本,
      // 免得把代码再转义一遍塞进 data 属性。
      stored.push(
        '<div class="tz-md-codeblock">' +
          `<pre class="tz-md-code"><code${safeLang ? ` class="tz-md-lang-${safeLang}"` : ''}>${trimmed}</code></pre>` +
          `<button type="button" class="tz-md-copy" title="复制代码" aria-label="复制代码">${COPY_ICON}</button>` +
          '</div>'
      )
      return BLOCK_MARK + String(stored.length - 1) + BLOCK_MARK
    }
  )

  // 2) 行内代码 `…` → 占位
  body = body.replace(/`([^`\n]+)`/g, (_match, code) => {
    stored.push(`<code class="tz-md-inline">${code}</code>`)
    return INLINE_MARK + String(stored.length - 1) + INLINE_MARK
  })

  // 3) 逐行块级解析
  const blocks = []
  const lines = body.split('\n')
  const push = (block) => blocks.push(block)

  let paragraph = []
  let list = null

  const flushParagraph = () => {
    if (paragraph.length) {
      push({ type: 'p', html: paragraph.join('<br>') })
      paragraph = []
    }
  }
  const flushList = () => {
    if (list) {
      push(list)
      list = null
    }
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    // 代码块整行
    const codeToken = line.match(CODE_LINE_RE)
    if (codeToken) {
      flushParagraph()
      flushList()
      push({ type: 'code', html: stored[Number(codeToken[1])] })
      i += 1
      continue
    }

    const trimmed = line.trim()
    if (!trimmed) {
      flushParagraph()
      flushList()
      i += 1
      continue
    }

    // 标题
    const heading = line.match(/^ {0,3}(#{1,6})[ \t]+(.*)$/)
    if (heading) {
      flushParagraph()
      flushList()
      const content = heading[2].replace(/[ \t]+#+[ \t]*$/, '')
      push({ type: 'heading', level: heading[1].length, html: inline(content) })
      i += 1
      continue
    }

    // 表格:必须在段落与列表之前判,否则表头那行会先被当成普通文字收进段落。
    // (分割线那条不冲突:它的正则要求整行只有短横,而分隔行含竖线。)
    const table = parseTable(lines, i)
    if (table) {
      flushParagraph()
      flushList()
      push({ type: 'table', html: renderTable(table) })
      i = table.next
      continue
    }

    // 分割线
    if (/^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/.test(line)) {
      flushParagraph()
      flushList()
      push({ type: 'hr', html: '' })
      i += 1
      continue
    }

    // 引用(连续引用行合并为一块)
    if (/^ {0,3}&gt; ?/.test(line)) {
      flushParagraph()
      flushList()
      const quoteLines = []
      while (i < lines.length && /^ {0,3}&gt; ?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}&gt; ?/, ''))
        i += 1
      }
      push({ type: 'quote', html: inline(quoteLines.join('<br>')) })
      continue
    }

    // 列表
    let m = line.match(/^ {0,3}([-*+])\s+(.*)$/)
    let ordered = false
    if (!m) {
      m = line.match(/^ {0,3}(\d+)[.)]\s+(.*)$/)
      ordered = Boolean(m)
    }
    if (m) {
      flushParagraph()
      const kind = ordered ? 'ol' : 'ul'
      if (!list || list.tag !== kind) {
        flushList()
        list = { type: 'list', tag: kind, items: [] }
      }
      list.items.push(inline(m[2]))
      i += 1
      continue
    }

    // 普通行 → 段落(保留单个换行)
    flushList()
    paragraph.push(inline(trimmed))
    i += 1
  }
  flushParagraph()
  flushList()

  // 4) 组装
  let html = ''
  for (const block of blocks) {
    if (block.type === 'code') {
      html += block.html
    } else if (block.type === 'table') {
      html += block.html
    } else if (block.type === 'hr') {
      html += '<hr class="tz-md-hr">'
    } else if (block.type === 'heading') {
      const level = Math.min(block.level, 6)
      html += `<h${level} class="tz-md-h tz-md-h${level}">${block.html}</h${level}>`
    } else if (block.type === 'quote') {
      html += `<blockquote class="tz-md-quote">${block.html}</blockquote>`
    } else if (block.type === 'list') {
      const tag = block.tag
      html += `<${tag} class="tz-md-list">${block.items.map((item) => `<li>${item}</li>`).join('')}</${tag}>`
    } else {
      html += `<p class="tz-md-p">${block.html}</p>`
    }
  }

  // 5) 还原占位符
  html = html.replace(PLACEHOLDER_RE, (_m, index) => stored[Number(index)] ?? '')

  return html
}
