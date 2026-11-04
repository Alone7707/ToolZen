import { filterPluginFiles, type PluginFileMetadata } from '../../../shared/pluginFileRules'

/** 判断插件是否声明文件指令或文件剪贴板规则。 */
export function hasPluginFileRules(plugin: PluginRecord): boolean {
  return (plugin.clipboardRules || []).some((rule) => rule.matchType === 'file')
    || (plugin.features || []).some((feature) => (feature.cmds || []).some((cmd) => typeof cmd === 'object' && cmd !== null && cmd.type === 'file'))
}

/** 为首个命中的文件功能生成进入动作；同功能的多个指令合并匹配，未命中功能时再匹配剪贴板规则。 */
export function getPluginFileEnterAction(plugin: PluginRecord, paths: string[], metadata: ReadonlyMap<string, PluginFileMetadata>): PluginEnterAction | null {
  for (const feature of plugin.features || []) { // 按清单顺序选择可处理当前文件的功能。
    const fileCmds = (feature.cmds || []).filter((cmd): cmd is Extract<PluginFeatureCmd, { type: 'file' }> => typeof cmd === 'object' && cmd !== null && cmd.type === 'file')
    // 当前功能声明的文件指令。
    if (!fileCmds.length) continue
    const matchedPaths = new Set(fileCmds.flatMap((cmd) => filterPluginFiles(paths, cmd.extensions, metadata)))
    // 同一功能各条指令接收的文件集合。
    const files = paths.filter((path) => matchedPaths.has(path))
    // 保持复制顺序的匹配文件列表。
    if (files.length) return { code: feature.code || 'clipboard', type: 'file', payload: files.join('\n'), files }
  }
  const fileRules = (plugin.clipboardRules || []).filter((rule) => rule.matchType === 'file')
  // 通过通用 clipboard 入口接收文件的规则。
  const matchedPaths = new Set(fileRules.flatMap((rule) => filterPluginFiles(paths, rule.extensions, metadata)))
  // 剪贴板规则命中的文件集合。
  const files = paths.filter((path) => matchedPaths.has(path))
  // 通用入口接收的匹配文件，payload 使用同一份列表。
  return files.length ? { code: 'clipboard', type: 'file', payload: files.join('\n'), files } : null
}
