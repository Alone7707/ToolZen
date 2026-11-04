/** 文件候选过滤所需的本地元数据。 */
export type PluginFileMetadata = { exists: boolean; isDirectory: boolean; extension: string }

/** 规范化可选扩展名列表；配置无效时返回空列表，避免退化为匹配所有文件。 */
export function normalizePluginFileExtensions(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return []
  const extensions = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => /^\.[^.\s/\\:*?"<>|\u0000-\u001f]+$/.test(item))
  // 带前导点且可用作文件扩展名的规范化条目。
  return [...new Set(extensions)]
}

/** 按扩展名过滤文件路径；未配置时保持原行为，配置后仅接收存在的非目录文件。 */
export function filterPluginFiles(paths: string[], value: unknown, metadata: ReadonlyMap<string, PluginFileMetadata>): string[] {
  const extensions = normalizePluginFileExtensions(value)
  // 未配置与显式空列表保持不同语义。
  if (extensions === undefined) return [...paths]
  if (!extensions.length) return []
  return paths.filter((path) => {
    const file = metadata.get(path)
    // 主进程读取的真实文件类型与扩展名。
    return Boolean(file?.exists && !file.isDirectory && extensions.includes(file.extension.toLowerCase()))
  })
}
