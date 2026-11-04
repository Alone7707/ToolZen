import { protocol } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import JSZip from 'jszip'

export const INSTALLED_PLUGIN_SCHEME = 'toolzen-plugin'
// 已安装插件专用的本地资源协议，不依赖网络或临时端口。
const maximumDownloadBytes = 8 * 1024 * 1024
// 单次插件包下载的体积上限。
const maximumExtractedBytes = 32 * 1024 * 1024
// 解包后全部文件的体积上限。
const maximumFiles = 256
// 一个插件包允许保存的文件数量。
const mimeTypes: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8'
}
// 本地资源的响应类型，确保脚本、样式和图片沿用原来的加载方式。
let assetsRoot = ''
// 当前数据目录下的插件安装根目录。

/** 安装请求与旧安装记录迁移共用的下载信息。 */
export type InstalledPluginSource = { code: string; entryUrl: string; version: string; icon?: string; fallbackIcon?: string }
/** 落盘后返回的稳定入口和图标，同时保留商店入口用于更新与修复。 */
export type InstalledPluginAssets = { entry: string; icon?: string; remoteEntry: string }
/** 本地安装索引用于恢复旧记录，只有全部文件写入成功后才生成。 */
type InstallationIndex = InstalledPluginAssets & { code: string; version: string; files: string[] }

/** 在 Electron 就绪之前声明本地协议，使动态 import 和相对资源请求可正常解析。 */
export function registerInstalledPluginScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: INSTALLED_PLUGIN_SCHEME, privileges: {
    standard: true, secure: true, supportFetchAPI: true, corsEnabled: true
  } }])
}

/** 从数据文件所在目录建立本地安装目录，并注册只读资源响应。 */
export function initializeInstalledPluginAssets(dataPath: string): void {
  assetsRoot = resolve(dirname(dataPath), 'installed-plugins')
  protocol.handle(INSTALLED_PLUGIN_SCHEME, (request) => {
    const file = resolveInstalledPluginFile(request.url)
    // 通过路径与真实目录边界检查的目标文件。
    if (!file || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 404 })
    try {
      const body = readFileSync(file)
      // 本地完整文件内容。
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers: {
        'Content-Type': mimeTypes[extname(file).toLowerCase()] || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache'
      } })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

/** 将插件编码转换为固定目录标识，避免编码成为任意磁盘路径。 */
function pluginDirectoryKey(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

/** 规范包内相对路径，拒绝绝对路径、目录穿越和 Windows 特殊路径。 */
function normalizePackagePath(value: string): string {
  const normalized = String(value || '').replace(/\\/g, '/')
  // 使用统一分隔符的包内路径。
  const parts = normalized.split('/').filter((part) => part !== '.')
  // 去掉当前目录标识后的路径片段。
  if (!normalized || parts.length > 12 || parts.some((part) => !part || part === '..' || /[:\x00-\x1f]/.test(part)
    || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('插件包包含非法路径：' + value)
  }
  return parts.join('/')
}

/** 解析本地协议地址，只允许访问安装目录内的普通文件。 */
export function resolveInstalledPluginFile(value: string): string | null {
  if (!assetsRoot) return null
  try {
    const url = new URL(value)
    // 待解析的本地资源地址。
    if (url.protocol !== `${INSTALLED_PLUGIN_SCHEME}:` || !/^[a-f0-9]{64}$/.test(url.hostname)
      || url.username || url.password || url.port) return null
    const path = normalizePackagePath(decodeURIComponent(url.pathname.slice(1)))
    // 解码并检查后的安装目录内相对路径。
    const target = resolve(assetsRoot, url.hostname, path)
    // 资源文件的绝对路径。
    if (!target.startsWith(assetsRoot + sep) || !existsSync(target) || !statSync(target).isFile()) return null
    const realRoot = realpathSync(join(assetsRoot, url.hostname))
    // 解析链接后的当前插件目录，禁止通过链接访问其他插件或安装目录外的文件。
    const realTarget = realpathSync(target)
    // 解析链接后的资源文件路径。
    return realRoot.startsWith(realpathSync(assetsRoot) + sep) && realTarget.startsWith(realRoot + sep) ? target : null
  } catch {
    return null
  }
}

/** 判断插件是否已经具有可用的本地入口。 */
export function hasInstalledPluginAssets(code: string, entry?: string): boolean {
  try {
    const url = new URL(String(entry || ''))
    // 已安装插件的入口地址。
    return url.hostname === pluginDirectoryKey(code) && Boolean(resolveInstalledPluginFile(url.href))
  } catch {
    return false
  }
}

/** 根据原始入口与版本恢复已经保存过的完整安装，兼容旧记录或数据恢复。 */
export function findInstalledPluginAssets(source: InstalledPluginSource): InstalledPluginAssets | null {
  const directory = join(assetsRoot, pluginDirectoryKey(source.code))
  // 目标插件的安装目录。
  if (!assetsRoot || !existsSync(directory)) return null
  for (const item of readdirSync(directory, { withFileTypes: true })) { // 逐个查找完整安装索引。
    if (!item.isDirectory() || item.name.startsWith('.')) continue
    try {
      const index = JSON.parse(readFileSync(join(directory, item.name, '.toolzen-install.json'), 'utf8')) as InstallationIndex
      // 已完成安装的索引。
      if (index.code === source.code && index.version === source.version && index.remoteEntry === source.entryUrl
        && hasInstalledPluginAssets(source.code, index.entry)
        && index.files.every((file) => existsSync(join(directory, item.name, normalizePackagePath(file))))) {
        return { entry: index.entry, icon: index.icon, remoteEntry: index.remoteEntry }
      }
    } catch {
      // 半成品或损坏的索引不参与恢复。
    }
  }
  return null
}

/** 带超时和流式体积限制下载文件；缺失资源可以由调用方选择兼容路径。 */
async function downloadFile(url: string, allowMissing = false): Promise<{ data: Buffer; contentType: string } | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
  // 本次资源请求的响应。
  if (allowMissing && response.status === 404) {
    await response.body?.cancel()
    return null
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`插件资源下载失败（${response.status}）：${url}`)
  }
  const reader = response.body?.getReader()
  // 下载流读取器。
  if (!reader) throw new Error('插件资源为空：' + url)
  const chunks: Buffer[] = []
  // 已接收的数据块。
  let received = 0
  // 已接收的总字节数。
  try {
    while (true) {
      const chunk = await reader.read()
      // 当前下载数据块。
      if (chunk.done) break
      received += chunk.value.byteLength
      if (received > maximumDownloadBytes) throw new Error('插件资源超过下载大小限制')
      chunks.push(Buffer.from(chunk.value))
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return { data: Buffer.concat(chunks), contentType: response.headers.get('content-type') || '' }
}

/** 解开完整插件包，同时限制解压体积、重复文件与链接路径。 */
async function unpackFiles(data: Buffer): Promise<Map<string, Buffer>> {
  const zip = await JSZip.loadAsync(data)
  // 下载得到的插件压缩包。
  const files = new Map<string, Buffer>()
  // 解压后的包内文件。
  const names = new Set<string>()
  // 大小写不敏感的文件名集合，防止 Windows 下互相覆盖。
  let total = 0
  // 累计解压体积。
  for (const item of Object.values(zip.files)) { // 逐项解压普通文件。
    if (item.dir) continue
    const original = (item as JSZip.JSZipObject & { unsafeOriginalName?: string; _data?: { uncompressedSize?: number } })
    // JSZip 保存的原始路径与解压大小声明。
    const path = normalizePackagePath(original.unsafeOriginalName || item.name)
    // 经检查的包内文件路径。
    if (names.has(path.toLowerCase()) || files.size >= maximumFiles
      || (Number(item.unixPermissions) & 0o170000) === 0o120000
      || Number(original._data?.uncompressedSize || 0) > maximumExtractedBytes - total) {
      throw new Error('插件包包含重复路径、链接或超过安装大小限制')
    }
    const body = await item.async('nodebuffer')
    // 当前文件解压后的内容。
    total += body.length
    if (total > maximumExtractedBytes) throw new Error('插件包超过安装大小限制')
    files.set(path, body)
    names.add(path.toLowerCase())
  }
  return files
}

/** 兼容旧服务端与自托管插件，下载清单列出的文件及脚本、样式中的静态相对依赖。 */
async function downloadLooseFiles(base: URL, entry: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  // 下载后的文件集合。
  const manifest = await downloadFile(new URL('manifest.json', base).href, true)
  // 自托管清单；历史自托管入口可能没有清单。
  const pending = new Set<string>([entry])
  // 仍需下载的包内文件。
  if (manifest) {
    files.set('manifest.json', manifest.data)
    const declared = JSON.parse(manifest.data.toString('utf8')) as { files?: string[]; icon?: string }
    // 清单声明的完整资源列表与包内图标。
    for (const file of declared.files || []) pending.add(normalizePackagePath(file)) // 纳入明确声明的资源。
    if (declared.icon && !/^(?:https?:|data:)/i.test(declared.icon) && extname(declared.icon)) pending.add(normalizePackagePath(declared.icon))
  }
  let total = manifest?.data.length || 0
  // 已下载的全部资源体积。
  for (const path of pending) { // 新发现的依赖继续加入集合并在同一轮下载。
    if (files.has(path)) continue
    if (files.size >= maximumFiles) throw new Error('插件资源文件数量超过限制')
    const downloaded = await downloadFile(new URL(path.split('/').map(encodeURIComponent).join('/'), base).href)
    // 当前包内资源的下载结果。
    if (!downloaded) throw new Error('插件资源缺失：' + path)
    total += downloaded.data.length
    if (total > maximumExtractedBytes) throw new Error('插件资源超过安装大小限制')
    files.set(path, downloaded.data)
    if (!/\.(?:js|mjs|css)$/i.test(path)) continue
    const source = downloaded.data.toString('utf8')
    // 需要提取静态依赖的脚本或样式内容。
    const references = /["'`]((?:\.{1,2}\/)[^"'`\s]+)["'`]|\burl\(\s*([^\s"'()]+)\s*\)/g
    // 相对模块、资源字符串与 CSS url 引用。
    for (const match of source.matchAll(references)) { // 收集可落盘的静态依赖。
      const reference = match[1] || match[2]
      // 当前匹配到的资源地址。
      const url = new URL(reference, new URL(path, base))
      // 以当前文件位置解析的完整资源地址。
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || !mimeTypes[extname(url.pathname)]) continue
      pending.add(normalizePackagePath(decodeURIComponent(url.pathname.slice(base.pathname.length))))
    }
  }
  return files
}

/** 下载插件图标，优先利用包内图片，并把外链图标转换为本地文件。 */
async function downloadIcon(source: InstalledPluginSource, files: Map<string, Buffer>, base: URL, manifestIcon?: string): Promise<string | undefined> {
  const icon = String(source.icon || manifestIcon || '').trim()
  // 商店图标优先，其次使用包内清单图标。
  if (!icon || /^(?:data:image\/|toolzen-plugin:\/\/)/i.test(icon) || (!/^(?:https?:|\/)/i.test(icon) && !extname(icon))) return icon || undefined
  const bundledIcon = manifestIcon && !/^(?:https?:|data:|\/)/i.test(manifestIcon) && files.has(manifestIcon) ? manifestIcon : undefined
  // 可以在外链失效时使用的包内图片。
  const url = new URL(icon, base)
  // 图标下载地址。
  const relative = url.origin === base.origin && url.pathname.startsWith(base.pathname)
    ? decodeURIComponent(url.pathname.slice(base.pathname.length)) : ''
  // 图标若位于当前包内，可直接使用已经下载的文件。
  if (files.has(relative)) return relative
  try {
    const downloaded = await downloadFile(url.href)
    // 外链图标的内容与类型。
    if (!downloaded || !/^image\//i.test(downloaded.contentType)) throw new Error('插件图标不是有效的图片')
    const extension = Object.keys(mimeTypes).find((key) => mimeTypes[key] === downloaded.contentType.split(';')[0]) || extname(url.pathname) || '.png'
    // 根据响应类型选择图片扩展名。
    const path = `.toolzen-icon${extension}`
    // 下载图标的包内保存位置。
    files.set(path, downloaded.data)
    return path
  } catch (error) {
    if (bundledIcon) return bundledIcon
    if (source.fallbackIcon && !/^https?:/i.test(source.fallbackIcon)) return source.fallbackIcon
    throw error
  }
}

/** 将单独刷新的商店图标缓存到插件目录，图标刷新后也可断网显示。 */
export async function cacheInstalledPluginIcon(code: string, icon: string): Promise<string> {
  if (!/^https?:\/\//i.test(icon)) return icon
  if (!assetsRoot) throw new Error('本地插件安装目录尚未就绪')
  const downloaded = await downloadFile(icon)
  // 需要单独保存的远程图标。
  if (!downloaded || !/^image\//i.test(downloaded.contentType)) throw new Error('插件图标不是有效的图片')
  const key = pluginDirectoryKey(code)
  // 该插件的固定资源目录。
  const extension = Object.keys(mimeTypes).find((item) => mimeTypes[item] === downloaded.contentType.split(';')[0]) || '.png'
  // 与图片响应类型一致的扩展名。
  const name = createHash('sha256').update(downloaded.data).digest('hex') + extension
  // 按图标内容生成的稳定文件名。
  const directory = join(assetsRoot, key, 'icons')
  // 该插件单独刷新的图标目录。
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, name), downloaded.data)
  return `${INSTALLED_PLUGIN_SCHEME}://${key}/icons/${name}`
}

/** 全量下载到临时目录并原子发布；任一资源失败均不替换原有插件。 */
export async function downloadInstalledPluginAssets(source: InstalledPluginSource): Promise<InstalledPluginAssets> {
  if (!assetsRoot) throw new Error('本地插件安装目录尚未就绪')
  const remote = new URL(source.entryUrl)
  // 原始商店入口地址。
  if (!/^https?:$/.test(remote.protocol)) throw new Error('插件下载入口必须为 http(s) 地址')
  const hosted = remote.pathname.match(/^(.*\/store-packages\/[^/]+\/[^/]+\/)(.+)$/)
  // 商店托管包的版本根目录与入口相对路径。
  const base = new URL(hosted ? hosted[1] : './', remote)
  // 插件包的资源根地址。
  const entry = normalizePackagePath(decodeURIComponent(hosted ? hosted[2] : remote.pathname.slice(base.pathname.length)))
  // 下载并保存的插件入口路径。
  const archive = await downloadFile(new URL('package.zip', base).href, true)
  // 完整包下载；旧服务端缺少该接口时兼容散文件资源。
  const files = archive ? await unpackFiles(archive.data) : await downloadLooseFiles(base, entry)
  // 全部插件资源。
  const manifest = files.has('manifest.json')
    ? JSON.parse(files.get('manifest.json')!.toString('utf8')) as { code?: string; version?: string; entry?: string; icon?: string }
    : null
  // 包内身份信息，用于拒绝错误编码或版本的下载内容。
  if ((manifest && (manifest.code !== source.code || manifest.version !== source.version)) || !files.has(entry)) {
    throw new Error('下载的插件包与安装版本不一致或缺少入口文件')
  }
  const icon = await downloadIcon(source, files, base, manifest?.icon)
  // 已落入资源集合的图片路径或字符图标。
  const key = pluginDirectoryKey(source.code)
  // 该插件的固定目录标识。
  const revision = randomUUID()
  // 本次安装的独立目录，保留正在使用的旧版本。
  const parent = join(assetsRoot, key)
  // 该插件各次完整安装的共同父目录。
  const staging = join(parent, `.install-${revision}`)
  // 未完成安装的临时目录。
  const destination = join(parent, revision)
  // 全部资源完成后发布的目录。
  const prefix = `${INSTALLED_PLUGIN_SCHEME}://${key}/${revision}/`
  // 不受联网状态与客户端重启影响的本地资源地址前缀。
  const assets: InstalledPluginAssets = { entry: prefix + entry.split('/').map(encodeURIComponent).join('/'), remoteEntry: source.entryUrl,
    icon: icon && files.has(icon) ? prefix + icon.split('/').map(encodeURIComponent).join('/') : icon }
  // 可直接写入安装记录的本地入口与图标。
  mkdirSync(staging, { recursive: true })
  try {
    for (const [path, data] of files) { // 将资源保存到新安装目录。
      const target = join(staging, normalizePackagePath(path))
      // 当前资源的完整保存位置。
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, data)
    }
    writeFileSync(join(staging, '.toolzen-install.json'), JSON.stringify({ ...assets, code: source.code, version: source.version, files: [...files.keys()] }))
    renameSync(staging, destination)
    return assets
  } catch (error) {
    // staging 由固定根目录和本次 UUID 拼接，删除前仍确认它位于插件安装目录内。
    if (resolve(staging).startsWith(resolve(parent) + sep)) rmSync(staging, { recursive: true, force: true })
    throw error
  }
}

/** 卸载时删除该插件保存的全部版本，目标必须位于固定安装根目录内。 */
export function removeInstalledPluginAssets(code: string): void {
  if (!assetsRoot) return
  const directory = resolve(assetsRoot, pluginDirectoryKey(code))
  // 由插件编码摘要生成的卸载目录。
  if (directory.startsWith(assetsRoot + sep)) rmSync(directory, { recursive: true, force: true })
}
