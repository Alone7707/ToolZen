import { formatDuration } from './format'
import type { SettingItem } from './types'

/**
 * 配置项的展示与编辑态判定。
 *
 * 单独成一个模块是因为这几个判定有两个使用方：System.vue 要靠它算「哪些改动过、要提交什么」，
 * SettingFields.vue 要靠它决定每一行怎么渲染。放在任一方内部，另一方就只能复制一遍。
 *
 * 编辑态一律按字符串存（与服务端一致），省掉「数字输入框给了 null 该存什么」这类
 * 只在类型转换处才出现的边界。
 */

/** 来源标签的文案与配色。 */
export const SOURCE_LABELS: Record<string, { text: string; color: string }> = {
  db: { text: '后台配置', color: 'blue' },
  env: { text: '环境变量', color: 'green' },
  default: { text: '默认值', color: 'default' }
}

/** 取某项的来源标签。 */
export function sourceLabel(item: SettingItem): { text: string; color: string } {
  return SOURCE_LABELS[item.source] || SOURCE_LABELS.default
}

/**
 * 「恢复」按钮的文案。
 *
 * 删掉后台覆盖之后到底落到哪一层，取决于环境变量里配没配——没配的话落到默认值，
 * 对密钥项来说就是清空。文案必须说清楚，否则按下去的人不知道自己按掉了什么。
 */
export function revertLabel(item: SettingItem): string {
  return item.envConfigured ? '恢复为环境变量' : '清除后台配置'
}

/**
 * 该项是否被改动过。
 *
 * 密钥项的空输入是「保持不变」而不是「清空」：服务端从不回原值，输入框天生就是空的，
 * 拿这个空串去提交会把已配好的密码直接抹掉。要清除密钥得走「恢复为环境变量」。
 */
export function isSettingDirty(item: SettingItem, draft: Record<string, string>): boolean {
  const value = draft[item.key] ?? ''
  // 当前编辑值。
  if (item.secret) return value.length > 0
  return value !== item.value
}

/** 数值项的换算注解：60000 毫秒、600 秒、720 小时这类值光看数字不好判断量级。 */
export function settingValueNote(item: SettingItem, draft: Record<string, string>): string {
  const value = Number(draft[item.key] ?? item.value)
  // 当前编辑值。

  // 0 在下面这三项上是有含义的（关闭 / 永久），得先说清楚，
  // 否则会被后面那句 value <= 0 一起吞掉，界面上只剩一个孤零零的 0。
  if (value === 0) {
    if (item.key === 'BACKUP_SCHEDULE_HOURS') return '关闭自动备份'
    if (item.key === 'LOGIN_LOG_RETENTION_DAYS' || item.key === 'OPERATION_LOG_RETENTION_DAYS') return '永久保留'
  }
  if (!Number.isFinite(value) || value <= 0) return ''

  if (item.key === 'RATE_LIMIT_WINDOW_MS') return `约 ${formatDuration(value / 1000)}`
  if (item.key === 'EMAIL_CODE_TTL_SECONDS' || item.key === 'EMAIL_CODE_RESEND_SECONDS') {
    return `约 ${formatDuration(value)}`
  }
  if (item.key === 'BACKUP_SCHEDULE_HOURS') return `每 ${formatDuration(value * 3600)} 一次`
  return ''
}
