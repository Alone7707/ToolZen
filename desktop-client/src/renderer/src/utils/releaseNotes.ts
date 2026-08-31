/**
 * 把 Release 正文里的 Markdown 拍平成纯文本。
 *
 * 更新确认框走的是 ConfirmDialog 的 description，模板里就是 `{{ description }}` 一个插值、
 * 靠 CSS 的 white-space: pre-wrap 直出，Markdown 语法在那里不会被渲染、只会原样露出来：
 * `### 修复` 变成一行带井号的字，CI 生成的 `<!-- auto-release-notes -->` 标记也照抄给用户看。
 * 所以拍平这一步放在渲染层，而不是让 CI 少写点 Markdown——GitHub Release 页面那边要的正是 Markdown。
 */

const HTTP_LINK = /^https?:\/\//i
// 链接是否是能复制出去用的 http(s) 地址。

/**
 * 去掉行内 Markdown 记号，只留可读文字。
 */
function stripInlineMarkup(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    // 图片只留替代文字：纯文本框里放不下图。
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_match, label: string, href: string) => {
      const trimmedHref = href.trim()
      // 链接目标。
      if (!label.trim()) return trimmedHref
      return HTTP_LINK.test(trimmedHref) ? `${label}（${trimmedHref}）` : label
    })
    // 链接保留地址而不是只留文字：点不动但能选中复制，比让人知道有链接却找不到好。
    // 只留 http(s)：#anchor、相对路径这类在客户端里没有落脚点，写出来纯属噪音。
    .replace(/`{1,3}([^`]+)`{1,3}/g, '$1')
    // 代码记号去掉，里面的字留下。
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?=[^*\w]|$)/g, '$1$2')
    // 单星号强调只在两侧不贴着单词时才拆，免得动到 a*b 这种写法。
    // 故意不碰下划线强调：snake_case 的标识符在提交说明里比 _强调_ 常见得多。
    .trimEnd()
}

/**
 * 把 Markdown 正文拍平成纯文本；空正文返回空串，由调用方决定占位文案。
 */
export function formatReleaseNotesForPlainText(markdown: string): string {
  const withoutComments = String(markdown || '').replace(/<!--[\s\S]*?-->/g, '')
  // 先摘掉 HTML 注释：CI 生成的正文首行有个 <!-- auto-release-notes --> 标记，
  // 那是给工作流看的「这份正文可以覆盖」凭据，不该出现在用户眼前。
  const lines: string[] = []
  // 拍平后的各行。
  for (const rawLine of withoutComments.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '')
    // 去掉行尾空白后的原始行。
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      lines.push('')
      continue
    }
    // 分隔线在纯文本里画不出来，换成一个空行——正文与末尾那行构建来源之间的间隔照样在。
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line)
    // 各级标题。
    if (heading) {
      const title = stripInlineMarkup(heading[1]).trim()
      // 标题文字。
      if (title) lines.push(`【${title}】`)
      continue
    }
    // 纯文本里标题和正文没有字号差别，套上方头括号才看得出这是一段的开头。
    const quote = /^\s*>\s?(.*)$/.exec(line)
    // 引用行。
    if (quote) {
      lines.push(stripInlineMarkup(quote[1]))
      continue
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line)
    // 无序列表项，第一组是缩进。
    if (bullet) {
      lines.push(`${bullet[1]}· ${stripInlineMarkup(bullet[2])}`)
      continue
    }
    // 列表符号统一成中点，缩进原样保留，嵌套层级不丢。有序列表的编号本身有含义，不动。
    lines.push(stripInlineMarkup(line))
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // 摘注释、去分隔线都会留下连续空行，压成一个空行。
}
