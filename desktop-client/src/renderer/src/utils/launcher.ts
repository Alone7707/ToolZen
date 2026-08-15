import type { EncodingOperation, EncodingOperationDefinition, LauncherContextItem, SearchResult } from '../types/ui'

const launcherTones = ['mint', 'coral', 'sky', 'violet', 'amber', 'slate', 'lime', 'rose'] as const
// 启动项色调池。

/**
 * 根据标题生成单字图标。
 */
export function getLauncherIcon(title: string): string {
  const trimmedTitle = title.trim()
  // 去除空白后的标题。
  return trimmedTitle.slice(0, 1).toUpperCase() || 'A'
}

/**
 * 根据索引取启动项色调 class。
 */
export function getLauncherTone(index: number): string {
  return launcherTones[index % launcherTones.length]
}

/**
 * 是否为编码助手相关启动项。
 */
export function isEncodingLauncherItem(itemKey: string): boolean {
  return itemKey.startsWith('encoding:')
}

/**
 * 标准化搜索结果标题。
 */
export function normalizeResultTitle(title: string): string {
  return title.trim().toLowerCase()
}

/**
 * 获取搜索结果去重优先级（越小越优先保留）。
 */
export function getSearchResultPriority(result: SearchResult): number {
  if (result.type === '应用' && result.icon) return 0
  if (result.type === '应用') return 1
  if (result.type === '快捷解码') return 2
  if (result.type === '插件指令') return 2
  if (result.type === '快捷指令') return 2
  if (result.type === '编码助手') return 3
  if (result.type === '插件') return 4
  if (result.type === '网页') return 5
  return 7
}

/**
 * 搜索结果去重并按优先级排序。
 */
export function dedupeSearchResults(results: SearchResult[]): SearchResult[] {
  const resultMap = new Map<string, SearchResult>()
  // 按标题去重后的搜索结果。
  for (const result of results) {
    const resultKey = normalizeResultTitle(result.title)
    // 搜索结果去重键。
    const currentResult = resultMap.get(resultKey)
    // 已存在的搜索结果。
    if (!currentResult || getSearchResultPriority(result) < getSearchResultPriority(currentResult)) {
      resultMap.set(resultKey, result)
    }
  }
  return Array.from(resultMap.values()).sort((left, right) => getSearchResultPriority(left) - getSearchResultPriority(right))
}

/**
 * 常见顶级域名白名单：仅用于判断不带协议的裸域名。
 * 刻意不收录 md / json / html / sh / txt 等文件扩展名，避免 readme.md、package.json 被当成网址。
 */
const commonTopLevelDomains = new Set([
  'com', 'cn', 'net', 'org', 'io', 'dev', 'app', 'co', 'me', 'ai',
  'xyz', 'top', 'info', 'biz', 'tv', 'cc', 'edu', 'gov', 'int', 'mil',
  'site', 'online', 'tech', 'store', 'shop', 'vip', 'ltd', 'group', 'work', 'fun',
  'link', 'live', 'space', 'website', 'wiki', 'blog', 'design', 'cloud', 'email', 'news',
  'pro', 'run', 'team', 'today', 'world', 'zone', 'art', 'games', 'media', 'social',
  'uk', 'us', 'jp', 'kr', 'de', 'fr', 'ru', 'in', 'au', 'ca',
  'br', 'it', 'es', 'nl', 'se', 'no', 'fi', 'pl', 'tr', 'hk',
  'tw', 'sg', 'my', 'th', 'vn', 'id', 'ph', 'eu', 'ie', 'ch'
])

/**
 * 校验并规范化补全协议后的网址，非 http(s) 或主机名为空时返回 null。
 */
function normalizeWebUrl(candidate: string): string | null {
  try {
    const parsed = new URL(candidate)
    // 解析后的网址。
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.hostname ? parsed.toString() : null
  } catch {
    return null
  }
}

/**
 * 识别输入文本是否为可打开的网址，返回补全协议后的完整地址，不是网址则返回 null。
 * 显式 http(s):// 与 www. 前缀直接放行；裸域名要求后缀命中常见顶级域，
 * 以免 readme.md、package.json 这类文件名被误判成网址。
 */
export function detectWebUrl(word: string): string | null {
  const trimmed = word.trim()
  // 去空白后的输入。网址不含空白字符，含空白直接排除。
  if (!trimmed || /\s/.test(trimmed)) return null
  if (/^https?:\/\//i.test(trimmed)) return normalizeWebUrl(trimmed)
  // 本机开发地址没有点号，命中不了顶级域白名单，单独放行。
  if (/^localhost(:\d+)?([/?#]|$)/i.test(trimmed)) return normalizeWebUrl('http://' + trimmed)
  // file: / javascript: / data: 等其他协议一律不识别，也挡掉 C:\path 这类本地路径。
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null
  if (/^www\./i.test(trimmed)) return normalizeWebUrl('https://' + trimmed)
  const domain = trimmed.split(/[/?#]/)[0].split(':')[0]
  // 去掉路径、查询、哈希与端口后的域名。
  const topLevelDomain = domain.split('.').pop()?.toLowerCase() || ''
  // 域名的顶级后缀。
  if (!domain.includes('.') || !commonTopLevelDomains.has(topLevelDomain)) return null
  return normalizeWebUrl('https://' + trimmed)
}

/**
 * 判断文本是否命中关键词。
 */
export function matchKeyword(values: Array<string | number | boolean | undefined | null>, word: string): boolean {
  const normalizedWord = word.trim().toLowerCase()
  // 标准化关键词。
  if (!normalizedWord) return true
  return values.some((value) => String(value ?? '').toLowerCase().includes(normalizedWord))
}

/**
 * 按关键词过滤列表。
 */
export function filterByKeyword<T>(items: T[], words: string[], getValues: (item: T) => Array<string | number | boolean | undefined | null>): T[] {
  const keyword = words.map((item) => item.trim()).filter(Boolean).join(' ')
  // 合并后的关键词。
  if (!keyword) return items
  return items.filter((item) => matchKeyword(getValues(item), keyword))
}

/**
 * 判断是否为合法编码操作。
 */
export function isEncodingOperation(value: string, operations: EncodingOperationDefinition[]): value is EncodingOperation {
  return operations.some((item) => item.code === value)
}

/**
 * 获取编码操作定义。
 */
export function getEncodingOperationDefinition(operation: EncodingOperation, operations: EncodingOperationDefinition[]): EncodingOperationDefinition {
  return operations.find((item) => item.code === operation) || operations[0]
}

/**
 * 生成本机应用 itemKey。
 *
 * 必须带上快捷方式参数：便笺与 OneNote、PyDoc 与 Python 这类入口共用同一个宿主
 * 程序，只按目标路径算键会让它们在最近使用与固定列表里互相覆盖。
 */
export function getApplicationItemKey(item: LocalApplication): string {
  const stablePath = item.launchCommand
    ? [item.launchCommand, ...(item.launchArgs || [])].join('|')
    : item.targetPath || item.path
  // 用于固定和去重的稳定路径；带参数的系统入口按命令与参数区分。
  const shortcutArgs = (item.shortcutArgs || '').trim().toLowerCase()
  // 快捷方式登记的启动参数。
  return 'app:' + stablePath.trim().toLowerCase() + (shortcutArgs ? '|' + shortcutArgs : '')
}

/**
 * 从 itemKey 解析数字 ID。
 */
export function getNumericIdFromItemKey(itemKey: string, prefix: string): number {
  const rawId = itemKey.replace(prefix + ':', '')
  // 原始 ID 文本。
  const parsed = Number(rawId)
  // 解析结果。
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 构建本机应用上下文项骨架（动作由调用方注入）。
 */
export function buildApplicationContextBase(item: LocalApplication): Omit<LauncherContextItem, 'action'> {
  return {
    itemKey: getApplicationItemKey(item),
    itemType: 'app',
    title: item.name,
    description: item.path,
    iconUrl: item.icon,
    applicationPath: item.path,
    targetPath: item.targetPath,
    applicationLaunchCommand: item.launchCommand,
    applicationLaunchArgs: item.launchArgs
  }
}
