import JSZip from 'jszip'

/**
 * 插件包 zip 的读取：给上传弹窗做摘要预览（插件编码 / 名称 / 版本 / 文件数）。
 *
 * 只负责「让管理员在点上传之前看清选的是哪个包」，包内文件的合法性一律以服务端为准。
 * 唯一要和服务端对齐的是多余顶层目录的剥法——两边不一致的话，预览说没问题、服务端却报错。
 */

/** 打包工具带出来的目录说明文件，服务端也不把它们算进包内。 */
function isNoisyZipEntry(name: string): boolean {
  const normalized = name.replace(/\\/g, '/')
  // 统一斜杠后的条目名。
  if (normalized.startsWith('__MACOSX/')) return true
  return normalized.split('/').some((segment) => segment === '.DS_Store' || segment.startsWith('._'))
}

/**
 * 找出被打包工具多套的一层目录名，没有返回空串。
 * 与 server/src/store.ts 的 resolveZipRootPrefix 同一套规则。
 */
function resolveZipRootPrefix(paths: string[]): string {
  if (paths.includes('manifest.json')) return ''
  const tops = new Set(paths.map((path) => path.split('/')[0]))
  // 全部条目的顶层目录名。
  if (tops.size !== 1) return ''
  const [only] = [...tops]
  if (!/^[A-Za-z0-9_\-][A-Za-z0-9_\-.]*$/.test(only)) return ''
  return paths.includes(only + '/manifest.json') ? only + '/' : ''
}

/** 上传弹窗要展示的包摘要。 */
export type PluginZipPreview = {
  /** 包内 manifest.json 的关键字段。 */
  manifest: { code: string; name: string; version: string; description: string }
  /** 包内实体文件数量（不含目录与打包工具自带的说明文件）。 */
  fileCount: number
}

/**
 * 读取所选的插件包 zip，返回摘要；不是 zip、缺 manifest.json 或字段不全时抛出可读错误。
 */
export async function readPluginZipPreview(file: File): Promise<PluginZipPreview> {
  if (!/\.zip$/i.test(file.name)) throw new Error('请选择 zip 包（.zip）')
  let archive: JSZip
  // 解开的压缩包。
  try {
    archive = await JSZip.loadAsync(await file.arrayBuffer())
  } catch {
    throw new Error('不是合法的 zip 包')
  }
  const entries = Object.values(archive.files).filter((entry) => !entry.dir && !isNoisyZipEntry(entry.name))
  // 包内实体文件。
  if (!entries.length) throw new Error('包内没有文件')
  const paths = entries.map((entry) => entry.name.replace(/\\/g, '/').replace(/^\.\//, ''))
  // 归一化后的条目路径。
  const prefix = resolveZipRootPrefix(paths)
  // 需要剥掉的一层多余目录。
  const manifestEntry = entries.find((_entry, index) => (prefix && paths[index].startsWith(prefix) ? paths[index].slice(prefix.length) : paths[index]) === 'manifest.json')
  // 包根的 manifest.json。
  if (!manifestEntry) throw new Error('包内根目录必须包含 manifest.json')
  let raw: Record<string, unknown>
  // 解析后的清单原始对象。
  try {
    raw = JSON.parse(await manifestEntry.async('string')) as Record<string, unknown>
  } catch {
    throw new Error('manifest.json 不是合法 JSON')
  }
  const code = String(raw.code || '').trim()
  // 插件编码。
  const name = String(raw.name || '').trim()
  // 插件名称。
  const version = String(raw.version || '').trim()
  // 插件版本。
  const description = String(raw.description || '').trim()
  // 插件简介。
  if (!code || !name || !version) throw new Error('manifest.json 必须包含 code、name、version')
  return { manifest: { code, name, version, description }, fileCount: entries.length }
}
