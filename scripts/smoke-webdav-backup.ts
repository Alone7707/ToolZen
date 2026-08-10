import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import JSZip from 'jszip'
import { downloadWebDavBackup, listWebDavBackups, testWebDavConnection, uploadWebDavBackup, type WebDavConnectionSettings } from '../desktop-client/src/main/webdavBackup'

const username = 'webdav-user'
// 模拟 WebDAV 用户名。
const password = 'webdav-pass'
// 模拟 WebDAV 密码。
const expectedAuthorization = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
// 模拟 WebDAV Basic Auth 请求头。
const directories = new Set<string>(['/'])
// 模拟 WebDAV 目录集合。
const files = new Map<string, Buffer>()
// 模拟 WebDAV 文件集合。
let propFindRequestCount = 0
// 模拟服务收到的 PROPFIND 请求次数。

/**
 * 断言测试条件。
 */
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/**
 * 标准化模拟 WebDAV 请求路径。
 */
function normalizePath(url = '/'): string {
  const pathname = decodeURIComponent(new URL(url, 'http://127.0.0.1').pathname).replace(/\/+$/, '')
  // 去除尾部斜杠后的请求路径。
  return pathname || '/'
}

/**
 * 获取远程路径的父目录。
 */
function getParentPath(path: string): string {
  const segments = path.split('/').filter(Boolean)
  // 远程路径片段。
  segments.pop()
  return '/' + segments.join('/') || '/'
}

/**
 * 读取完整请求体。
 */
async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  // 请求体数据块。
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return Buffer.concat(chunks)
}

/**
 * 生成 WebDAV PROPFIND 多状态响应。
 */
function createMultiStatusXml(path: string, depth: string | undefined): string {
  const childPaths = depth === '1'
    ? [...directories, ...files.keys()].filter((candidate) => candidate !== path && getParentPath(candidate) === path)
    : []
  // 深度查询包含的直接子路径。
  const responsePaths = [path, ...childPaths]
  // WebDAV 多状态响应路径。
  const responses = responsePaths.map((responsePath) => {
    const isDirectory = directories.has(responsePath)
    // 当前响应路径是否为目录。
    const contentLength = files.get(responsePath)?.length || 0
    // 当前文件长度。
    const href = encodeURI(responsePath === '/' ? '/' : responsePath + (isDirectory ? '/' : ''))
    // WebDAV 响应资源地址。
    return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${isDirectory ? '<d:collection/>' : ''}</d:resourcetype><d:getcontentlength>${contentLength}</d:getcontentlength><d:getlastmodified>${new Date(0).toUTCString()}</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
  }).join('')
  // WebDAV 多状态资源节点。
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses}</d:multistatus>`
}

/**
 * 处理模拟 WebDAV 请求。
 */
async function handleWebDavRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.headers.authorization !== expectedAuthorization) {
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="AToolBox Smoke"' })
    response.end()
    return
  }
  const path = normalizePath(request.url)
  // 当前 WebDAV 请求路径。
  if (request.method === 'OPTIONS') {
    response.writeHead(200, { DAV: '1, 2', Allow: 'OPTIONS, PROPFIND, MKCOL, PUT, GET, HEAD' })
    response.end()
    return
  }
  if (request.method === 'PROPFIND') {
    propFindRequestCount += 1
    if (!directories.has(path) && !files.has(path)) {
      response.writeHead(404)
      response.end()
      return
    }
    response.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' })
    response.end(createMultiStatusXml(path, request.headers.depth))
    return
  }
  if (request.method === 'MKCOL') {
    if (directories.has(path)) {
      response.writeHead(405)
      response.end()
      return
    }
    if (!directories.has(getParentPath(path))) {
      response.writeHead(409)
      response.end()
      return
    }
    directories.add(path)
    response.writeHead(201)
    response.end()
    return
  }
  if (request.method === 'PUT') {
    if (!directories.has(getParentPath(path))) {
      response.writeHead(409)
      response.end()
      return
    }
    files.set(path, await readRequestBody(request))
    response.writeHead(201)
    response.end()
    return
  }
  if (request.method === 'GET' && files.has(path)) {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream' })
    response.end(files.get(path))
    return
  }
  if (request.method === 'DELETE' && files.has(path)) {
    files.delete(path)
    response.writeHead(204)
    response.end()
    return
  }
  response.writeHead(405)
  response.end()
}

/**
 * 运行 WebDAV ZIP 备份集成测试。
 */
async function run(): Promise<void> {
  const server = createServer((request, response) => void handleWebDavRequest(request, response).catch((error) => {
    response.writeHead(500)
    response.end(error instanceof Error ? error.message : String(error))
  }))
  // 模拟 WebDAV HTTP 服务。
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  // 模拟 WebDAV 服务监听地址。
  assert(address && typeof address !== 'string', 'mock WebDAV server did not start')
  const settings: WebDavConnectionSettings = { url: `http://127.0.0.1:${address.port}`, username, password, remotePath: '/AToolBox/backups' }
  // WebDAV 测试连接配置。
  const backupData = { plugins: [{ id: 1, code: 'smoke', name: 'Smoke' }], settings: { webdavPassword: '', serverToken: '' } }
  // 待备份的测试数据（快捷网页已下线，改用 plugins 字段做备份还原探针）。
  try {
    const connectionResult = await testWebDavConnection(settings)
    // WebDAV 连接测试结果。
    assert(connectionResult.connected, 'WebDAV connection test failed')
    assert(directories.has('/AToolBox/backups'), 'WebDAV backup directory was not created recursively')
    assert(propFindRequestCount === 0, 'WebDAV connection test still depends on PROPFIND directory listing')
    assert(!files.has('/AToolBox/backups/.atoolbox-connection-test.tmp'), 'WebDAV connection test file was not cleaned up')
    const backupResult = await uploadWebDavBackup(settings, backupData, '1.0.0-smoke', '2026-07-14T00:00:00.000Z')
    // WebDAV ZIP 上传结果。
    assert(backupResult.fileName.endsWith('.zip'), 'WebDAV backup file is not a ZIP archive')
    const remoteBackups = await listWebDavBackups(settings)
    // WebDAV 远程 ZIP 备份列表。
    assert(remoteBackups.length === 1 && remoteBackups[0].remotePath === backupResult.remotePath, 'uploaded ZIP backup is missing from the WebDAV restore list')
    const downloadedBackupData = await downloadWebDavBackup(settings, backupResult.remotePath) as typeof backupData
    // 从 WebDAV ZIP 备份还原的数据。
    assert(downloadedBackupData.plugins[0].code === 'smoke', 'downloaded WebDAV ZIP backup data is incomplete')
    const uploadedArchive = files.get(backupResult.remotePath)
    // WebDAV 收到的 ZIP 文件。
    assert(uploadedArchive && uploadedArchive.subarray(0, 2).toString() === 'PK', 'uploaded WebDAV backup is not a valid ZIP payload')
    const zipArchive = await JSZip.loadAsync(uploadedArchive)
    // 解析后的 WebDAV ZIP 备份。
    const manifest = JSON.parse(await zipArchive.file('manifest.json')!.async('string'))
    // ZIP 备份清单。
    const restoredData = JSON.parse(await zipArchive.file('atoolbox-data.json')!.async('string'))
    // ZIP 中的应用数据。
    assert(manifest.format === 'atoolbox-webdav-backup' && manifest.version === 1, 'WebDAV backup manifest is invalid')
    assert(restoredData.plugins[0].code === 'smoke', 'WebDAV backup data is incomplete')
    assert(restoredData.settings.webdavPassword === '' && restoredData.settings.serverToken === '', 'WebDAV backup contains authentication secrets')
    let invalidPasswordRejected = false
    // 错误密码是否被 WebDAV 服务拒绝。
    try {
      await testWebDavConnection({ ...settings, password: 'wrong-password' })
    } catch {
      invalidPasswordRejected = true
    }
    assert(invalidPasswordRejected, 'WebDAV accepted an invalid password')
    console.log('smoke-webdav-backup:ok')
  } finally {
    await new Promise<void>((resolvePromise, rejectPromise) => server.close((error) => error ? rejectPromise(error) : resolvePromise()))
  }
}

void run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
