import type {
  DeveloperApplicationContactType,
  DeveloperApplicationStatus,
  FeedbackStatus,
  FeedbackType,
  PluginStatus,
  UserRole
} from './types'

/** 角色的中文名。 */
export const ROLE_LABELS: Record<UserRole, string> = {
  user: '普通用户',
  developer: '插件开发者',
  admin: '管理员',
  founder: '创始人'
}

/** 插件开发者申请状态的中文名。 */
export const DEVELOPER_APPLICATION_STATUS_LABELS: Record<DeveloperApplicationStatus, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回'
}

/** 申请里联系方式类型的中文名。 */
export const CONTACT_TYPE_LABELS: Record<DeveloperApplicationContactType, string> = {
  qq: 'QQ',
  wechat: '微信',
  phone: '手机号'
}

/** 插件状态的中文名。 */
export const STATUS_LABELS: Record<PluginStatus, string> = {
  draft: '草稿',
  submitted: '待审核',
  published: '已发布',
  rejected: '已驳回'
}

/** 意见反馈类型的中文名。与服务端 FEEDBACK_TYPE_LABELS 保持一致。 */
export const FEEDBACK_TYPE_LABELS: Record<FeedbackType, string> = {
  suggestion: '功能建议',
  bug: '问题反馈',
  experience: '体验吐槽',
  other: '其他'
}

/** 意见反馈状态的中文名。与服务端 FEEDBACK_STATUS_LABELS 保持一致。 */
export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  pending: '待处理',
  replied: '已回复',
  resolved: '已解决',
  closed: '已关闭'
}

/**
 * 操作日志类型的中文名。
 *
 * 服务端 appendLog 的 type 是自由字符串，这里只翻译已知的几类，
 * 未知值由 logTypeLabel() 原样透出，不至于因为漏配就显示空白。
 */
export const LOG_TYPE_LABELS: Record<string, string> = {
  auth: '账号',
  plugin: '插件',
  admin: '后台操作',
  developer_guide: '开发指南',
  developer_application: '开发者申请',
  feedback: '意见反馈',
  search: '搜索',
  avatar: '头像'
}

/** 取日志类型的展示名，未知类型原样返回。 */
export function logTypeLabel(type: string): string {
  return LOG_TYPE_LABELS[type] || type || '—'
}

/** 登录结果的展示名。1 成功，0 失败，与服务端 login_logs.status 的取值对应。 */
export function loginStatusLabel(status: number): string {
  return status === 1 ? '成功' : '失败'
}

/**
 * 格式化字节数。
 *
 * 用 1024 进制并标 KB / MB：备份文件的体积是拿来和磁盘余量对照的，
 * 这个场景下没人按 1000 进制算。小于 10 的保留一位小数，再大就取整——
 * 「12.3 MB」和「12 MB」对判断没有区别，位数少反而好扫。
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`

  const units = ['KB', 'MB', 'GB', 'TB']
  // 依次放大的单位。
  let value = bytes / 1024
  // 当前单位下的数值。
  let index = 0
  // 当前单位下标。
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} ${units[index]}`
}

/**
 * 秒数转「x 天 y 小时」。
 *
 * 只保留最大的两档：运行时长与限流窗口都是拿来估量级的，精确到秒反而更难扫。
 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return `${Math.floor(seconds)} 秒`

  const days = Math.floor(seconds / 86400)
  // 天。
  const hours = Math.floor((seconds % 86400) / 3600)
  // 小时。
  const minutes = Math.floor((seconds % 3600) / 60)
  // 分钟。
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分`
}

/**
 * 格式化时间戳。
 *
 * 服务端一律下发 ISO 字符串；解析失败时原样返回，
 * 避免旧数据里的脏值让整行渲染成 "Invalid Date"。
 */
export function formatTime(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  // 解析后的时间。
  if (Number.isNaN(date.getTime())) return value
  const pad = (input: number) => String(input).padStart(2, '0')
  // 补零。
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
