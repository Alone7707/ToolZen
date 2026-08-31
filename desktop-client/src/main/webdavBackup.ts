import JSZip from 'jszip'
import { createClient, type FileStat, type WebDAVClient } from 'webdav'

export type WebDavConnectionSettings = {
  url: string
  username: string
  password: string
  remotePath: string
}

export type WebDavBackupManifest = {
  format: 'toolzen-webdav-backup' | 'atoolbox-webdav-backup'
  version: 1
  appVersion: string
  createdAt: string
  dataFile: 'toolzen-data.json' | 'atoolbox-data.json'
}

export type WebDavBackupResult = {
  fileName: string
  remotePath: string
  size: number
  createdAt: string
}

export type WebDavBackupFile = {
  fileName: string
  remotePath: string
  size: number
  lastModified: string
}

type WebDavRequestError = Error & {
  status?: number
  response?: { status?: number }
}

/**
 * 规范化 WebDAV 服务地址。
 */
export function normalizeWebDavUrl(url: string): string {
  const normalizedUrl = url.trim().replace(/\/+$/, '')
  // 去除尾部斜杠后的 WebDAV 地址。
  if (!/^https?:\/\//i.test(normalizedUrl)) throw new Error('WebDAV 地址必须以 http:// 或 https:// 开头')
  return normalizedUrl
}

/**
 * 规范化 WebDAV 远程备份目录。
 */
export function normalizeWebDavRemotePath(remotePath: string): string {
  const pathSegments = remotePath.trim().split('/').filter((segment) => segment && segment !== '.' && segment !== '..')
  // 过滤后的远程目录片段。
  return '/' + (pathSegments.length > 0 ? pathSegments.join('/') : 'ToolZen/backups')
}

/**
 * 规范化 WebDAV 远程文件路径。
 */
function normalizeWebDavFilePath(filePath: string): string {
  const pathSegments = filePath.trim().split('/').filter((segment) => segment && segment !== '.' && segment !== '..')
  // 过滤后的远程文件路径片段。
  if (pathSegments.length === 0) throw new Error('WebDAV 备份文件路径不能为空')
  return '/' + pathSegments.join('/')
}

/**
 * 创建已配置认证信息的 WebDAV 客户端。
 */
function createWebDavClient(settings: WebDavConnectionSettings): WebDAVClient {
  return createClient(normalizeWebDavUrl(settings.url), {
    username: settings.username.trim(),
    password: settings.password
  })
}

/**
 * 读取 WebDAV 请求错误中的 HTTP 状态码。
 */
function getWebDavErrorStatus(error: unknown): number | undefined {
  const requestError = error as WebDavRequestError
  // WebDAV 请求错误。
  return requestError?.status ?? requestError?.response?.status
}

/**
 * 将 WebDAV HTTP 错误转换为可理解的连接提示。
 */
function createWebDavOperationError(error: unknown, operation: string): Error {
  const status = getWebDavErrorStatus(error)
  // WebDAV HTTP 状态码。
  if (status === 401) return new Error('WebDAV 认证失败，请检查用户名、密码或应用专用密码')
  if (status === 403) return new Error(`WebDAV 没有${operation}权限，请检查账号权限和远程目录`)
  if (status === 404) return new Error('WebDAV 地址或远程路径不存在，请填写完整的 WebDAV 服务地址')
  if (status === 405) return new Error(`WebDAV 服务拒绝${operation}请求（405），请确认填写的是 WebDAV 接口地址而不是网页或分享地址，并确认服务端允许 MKCOL、PUT 方法`)
  if (status === 409) return new Error('WebDAV 无法创建远程目录，请检查上级目录是否存在或是否允许创建目录')
  if (status === 507) return new Error('WebDAV 存储空间不足')
  const message = error instanceof Error ? error.message : String(error)
  // 原始 WebDAV 错误信息。
  return new Error(`WebDAV ${operation}失败：${message}`)
}

/**
 * 确保 WebDAV 远程备份目录存在。
 */
async function ensureWebDavRemoteDirectory(client: WebDAVClient, remotePath: string): Promise<void> {
  const normalizedRemotePath = normalizeWebDavRemotePath(remotePath)
  // 规范化后的远程备份目录。
  const pathSegments = normalizedRemotePath.split('/').filter(Boolean)
  // 远程备份目录片段。
  let currentPath = ''
  // 当前正在确认的远程目录路径。
  for (const pathSegment of pathSegments) {
    currentPath += '/' + pathSegment
    try {
      await client.createDirectory(currentPath)
    } catch (error) {
      const status = getWebDavErrorStatus(error)
      // 创建当前目录的 HTTP 状态码。
      if (status !== 405) throw createWebDavOperationError(error, '创建目录')
    }
  }
}

/**
 * 生成 WebDAV 备份压缩包。
 */
export async function createWebDavBackupArchive(data: unknown, appVersion: string, createdAt = new Date().toISOString()): Promise<Buffer> {
  const zipArchive = new JSZip()
  // WebDAV 备份压缩包实例。
  const manifest: WebDavBackupManifest = { format: 'toolzen-webdav-backup', version: 1, appVersion, createdAt, dataFile: 'toolzen-data.json' }
  // WebDAV 备份清单。
  zipArchive.file('manifest.json', JSON.stringify(manifest, null, 2))
  zipArchive.file(manifest.dataFile, JSON.stringify(data, null, 2))
  return zipArchive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } })
}

/**
 * 解压并校验 ToolZen WebDAV ZIP 备份。
 */
export async function readWebDavBackupArchive(archive: Buffer): Promise<unknown> {
  let zipArchive: JSZip
  // 解析后的 ZIP 压缩包。
  try {
    zipArchive = await JSZip.loadAsync(archive)
  } catch {
    throw new Error('备份文件不是有效的 ZIP 压缩包')
  }
  const manifestEntry = zipArchive.file('manifest.json')
  // ZIP 中的备份清单文件。
  if (!manifestEntry) throw new Error('ZIP 备份缺少 manifest.json')
  let manifest: Partial<WebDavBackupManifest>
  // 解析后的备份清单。
  try {
    manifest = JSON.parse(await manifestEntry.async('string')) as Partial<WebDavBackupManifest>
  } catch {
    throw new Error('ZIP 备份清单格式无效')
  }
  const supportedFormat = manifest.format === 'toolzen-webdav-backup' || manifest.format === 'atoolbox-webdav-backup'
  // 当前或旧版 WebDAV 备份格式。
  const supportedDataFile = manifest.dataFile === 'toolzen-data.json' || manifest.dataFile === 'atoolbox-data.json'
  // 当前或旧版 WebDAV 数据文件名。
  if (!supportedFormat || manifest.version !== 1 || !supportedDataFile) throw new Error('ZIP 备份格式或版本不受支持')
  const dataFile = manifest.dataFile as WebDavBackupManifest['dataFile']
  // 已通过格式校验的应用数据文件名。
  const dataEntry = zipArchive.file(dataFile)
  // ZIP 中的应用数据文件。
  if (!dataEntry) throw new Error('ZIP 备份缺少应用数据文件')
  try {
    return JSON.parse(await dataEntry.async('string')) as unknown
  } catch {
    throw new Error('ZIP 备份中的应用数据格式无效')
  }
}

/**
 * 将 WebDAV 文件内容转换为 Node.js Buffer。
 */
function toBackupBuffer(fileContents: unknown): Buffer {
  if (Buffer.isBuffer(fileContents)) return fileContents
  if (fileContents instanceof Uint8Array) return Buffer.from(fileContents)
  if (fileContents instanceof ArrayBuffer) return Buffer.from(fileContents)
  if (typeof fileContents === 'string') return Buffer.from(fileContents, 'binary')
  throw new Error('WebDAV 返回了无法识别的备份文件内容')
}

/**
 * 列出 WebDAV 远程目录中的 ToolZen ZIP 备份。
 */
export async function listWebDavBackups(settings: WebDavConnectionSettings): Promise<WebDavBackupFile[]> {
  const client = createWebDavClient(settings)
  // WebDAV 客户端。
  const remoteDirectory = normalizeWebDavRemotePath(settings.remotePath)
  // WebDAV 远程备份目录。
  let directoryContents: FileStat[]
  // WebDAV 远程目录内容。
  try {
    directoryContents = await client.getDirectoryContents(remoteDirectory)
  } catch (error) {
    throw createWebDavOperationError(error, '读取备份列表')
  }
  return directoryContents
    .filter((item) => item.type === 'file' && /^(?:ToolZen|AToolBox)-backup-.*\.zip$/i.test(item.basename))
    .map((item) => ({ fileName: item.basename, remotePath: normalizeWebDavFilePath(item.filename), size: Number(item.size) || 0, lastModified: item.lastmod || '' }))
    .sort((leftItem, rightItem) => Date.parse(rightItem.lastModified) - Date.parse(leftItem.lastModified) || rightItem.fileName.localeCompare(leftItem.fileName))
}

/**
 * 下载并解析指定的 WebDAV ZIP 备份。
 */
export async function downloadWebDavBackup(settings: WebDavConnectionSettings, remoteFilePath: string): Promise<unknown> {
  const client = createWebDavClient(settings)
  // WebDAV 客户端。
  const remoteDirectory = normalizeWebDavRemotePath(settings.remotePath)
  // WebDAV 远程备份目录。
  const normalizedFilePath = normalizeWebDavFilePath(remoteFilePath)
  // 规范化后的远程备份文件路径。
  if (!normalizedFilePath.startsWith(remoteDirectory + '/') || !normalizedFilePath.toLowerCase().endsWith('.zip')) throw new Error('只能还原当前 WebDAV 备份目录中的 ZIP 文件')
  let fileContents: unknown
  // 下载后的 WebDAV 文件内容。
  try {
    fileContents = await client.getFileContents(normalizedFilePath, { format: 'binary' })
  } catch (error) {
    throw createWebDavOperationError(error, '下载备份')
  }
  return readWebDavBackupArchive(toBackupBuffer(fileContents))
}

/**
 * 测试 WebDAV 连接并确保备份目录可访问。
 */
export async function testWebDavConnection(settings: WebDavConnectionSettings): Promise<{ connected: true; remotePath: string }> {
  const client = createWebDavClient(settings)
  // WebDAV 客户端。
  const remotePath = normalizeWebDavRemotePath(settings.remotePath)
  // 规范化后的远程备份目录。
  await ensureWebDavRemoteDirectory(client, remotePath)
  const testFilePath = `${remotePath}/.toolzen-connection-test.tmp`
  // 用于验证远程目录写入权限的临时文件路径。
  try {
    const uploaded = await client.putFileContents(testFilePath, Buffer.from('ToolZen WebDAV connection test', 'utf8'), { overwrite: true })
    // WebDAV 测试文件是否上传成功。
    if (!uploaded) throw new Error('服务器未确认测试文件写入成功')
  } catch (error) {
    throw createWebDavOperationError(error, '写入测试文件')
  }
  try {
    await client.deleteFile(testFilePath)
  } catch {
    // 部分只写 WebDAV 服务不允许删除，连接测试仍以备份写入能力为准。
  }
  return { connected: true, remotePath }
}

/**
 * 将应用数据压缩并上传到 WebDAV。
 */
export async function uploadWebDavBackup(settings: WebDavConnectionSettings, data: unknown, appVersion: string, createdAt = new Date().toISOString()): Promise<WebDavBackupResult> {
  const client = createWebDavClient(settings)
  // WebDAV 客户端。
  const remoteDirectory = normalizeWebDavRemotePath(settings.remotePath)
  // WebDAV 远程备份目录。
  await ensureWebDavRemoteDirectory(client, remoteDirectory)
  const archive = await createWebDavBackupArchive(data, appVersion, createdAt)
  // 待上传的 ZIP 备份数据。
  const timestamp = createdAt.replace(/[:.]/g, '-').replace('T', '_').replace('Z', '')
  // 适用于文件名的备份时间戳。
  const fileName = `ToolZen-backup-${timestamp}.zip`
  // WebDAV 备份文件名。
  const remoteFilePath = `${remoteDirectory}/${fileName}`
  // WebDAV 备份完整路径。
  let uploaded = false
  // WebDAV 文件是否上传成功。
  try {
    uploaded = await client.putFileContents(remoteFilePath, archive, { overwrite: true })
  } catch (error) {
    throw createWebDavOperationError(error, '上传备份')
  }
  if (!uploaded) throw new Error('WebDAV 备份上传失败：服务器未确认文件写入成功')
  return { fileName, remotePath: remoteFilePath, size: archive.length, createdAt }
}
