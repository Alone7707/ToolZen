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
  if (result.type === '命令') return 6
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
 */
export function getApplicationItemKey(item: LocalApplication): string {
  const stablePath = item.targetPath || item.path
  // 用于固定和去重的稳定路径。
  return 'app:' + stablePath.trim().toLowerCase()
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
    targetPath: item.targetPath
  }
}
