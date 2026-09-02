/**
 * 官网的展示层格式化。
 *
 * 与 src/format.ts 同一口径（纯函数 + 空值统一占位），但官网用到的只有这几个，
 * 没必要把后台那份 20 多个标签映射整份搬过来。
 */

/** 架构编码到展示名。下载页的架构分组标题用它。 */
export const ARCH_LABELS: Record<string, string> = {
  x64: 'Intel / x64',
  arm64: 'ARM64'
}

/** 架构编码的短展示名，用在「系统识别」卡片那行紧凑文本里。 */
export const ARCH_SHORT_LABELS: Record<string, string> = {
  x64: 'x64',
  arm64: 'ARM64'
}

/**
 * 字节数转可读体积。
 *
 * 用 1024 进制并保留一位小数，与后台 formatBytes 的口径一致——同一个安装包在后台和官网
 * 显示成两个数字会让人以为传错了文件。
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  // 进制单位。
  let value = bytes
  // 当前数值。
  let unit = 0
  // 当前单位下标。
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}
