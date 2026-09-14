// 通用小工具:ID、时间、裁剪标题、数值收敛。

/** 生成带前缀的唯一 id。 */
export function genId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** 当前时间戳。 */
export function ts() {
  return Date.now()
}

/** 把两个时间补零。 */
function pad(n) {
  return String(n).padStart(2, '0')
}

/** 会话列表展示的轻量时间(今日只显示时刻,否则日期+时刻)。 */
export function formatClock(time) {
  const d = new Date(time || Date.now())
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) return hm
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
}

/** 会话列表按日分组标题:今天 / 昨天 / 更早日期。 */
export function dateGroupLabel(time) {
  const d = new Date(time || Date.now())
  const now = new Date()
  const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000)
  if (diffDays <= 0) return '今天'
  if (diffDays === 1) return '昨天'
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  if (diffDays < 7) return week[d.getDay()]
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

/** 由第一条用户消息生成会话标题,最多约 30 字。 */
export function autoTitle(text) {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim()
  if (!oneLine) return '新对话'
  const cut = 30
  return oneLine.length > cut ? `${oneLine.slice(0, cut)}…` : oneLine
}

/** 把数值收敛到 [min, max] 之间;无效值回退 fallback。 */
export function clampNum(value, min, max, fallback = min) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  if (n < min) return min
  if (n > max) return max
  return n
}

// ---------------- 上下文用量估算 ----------------
// 说明:这里不引入分词器,用启发式估算,仅用于圆环进度的粗略指示。
// 规则:CJK 字符约 1 token/字,其余字符约 4 字符/token。

const CJK_RE = /[㐀-䶿一-鿿぀-ヿ가-힯＀-￯]/

/** 粗略估算一段文本的 token 数。 */
export function estimateTokens(text) {
  const s = String(text || '')
  if (!s) return 0
  let cjk = 0
  for (const ch of s) {
    if (CJK_RE.test(ch)) cjk += 1
  }
  const other = s.length - cjk
  return Math.round(cjk + other / 4)
}

/**
 * 估算模型的上下文窗口大小(token)。优先从模型名里的尺寸后缀推断
 * (如 moonshot-v1-32k / qwen-128k),再按厂商族给默认值;未知则回退 128k。
 */
export function estimateContextLimit(modelId) {
  const id = String(modelId || '').toLowerCase()
  if (!id) return 128000
  const sizeHint = id.match(/(\d+)\s*k\b/)
  if (sizeHint) {
    const n = Number(sizeHint[1]) * 1000
    if (n >= 4000 && n <= 2000000) return n
  }
  if (/gemini/.test(id)) return 1000000
  if (/claude/.test(id)) return 200000
  if (/gpt-4\.1|gpt-5/.test(id)) return 1000000
  if (/o3|o4/.test(id)) return 200000
  if (/gpt-4o|gpt-4-turbo|gpt-4\b|o1/.test(id)) return 128000
  if (/deepseek/.test(id)) return 128000
  if (/kimi|moonshot/.test(id)) return 128000
  if (/glm/.test(id)) return 128000
  if (/qwen/.test(id)) return 128000
  return 128000
}

/** 把 token 数格式化为紧凑文本:980 / 12.3k / 1.0M。 */
export function formatTokens(n) {
  const value = Number(n) || 0
  if (value < 1000) return String(value)
  if (value < 1000000) return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)}k`
  return `${(value / 1000000).toFixed(1)}M`
}
