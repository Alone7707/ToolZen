import type { Express, NextFunction, Request, Response } from 'express'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DbClient, DbConnection } from './db'
import { getDataDir } from './db'
import { buildInsert } from './db/sql'
import {
  GithubReleaseError,
  fetchGithubRelease,
  openGithubAsset,
  parseAssetDigest,
  requireGithubReleaseConfig,
  type GithubRelease,
  type GithubReleaseAsset,
  type GithubReleaseConfig
} from './github-releases'
import { getSettingNumber, getSettingString } from './settings'

/** 安装包来源：本地上传，或从私有仓库 Release 导入。 */
type AppReleaseSource = 'local' | 'github'

/** 应用版本数据库记录。 */
type AppReleaseRow = {
  id: number
  version: string
  notes: string
  platform: string
  arch: string
  file_name: string
  file_path: string
  size_bytes: number
  sha256: string | null
  source: AppReleaseSource | null
  github_repo: string | null
  github_asset_id: number | null
  status: 'draft' | 'published'
  is_latest: number
  created_by: number | null
  published_at: string | null
  created_at: string
  updated_at: string
}

/** 可返回给管理端或桌面端的应用版本信息。 */
export type AppReleaseDescriptor = {
  id: number
  version: string
  notes: string
  platform: string
  arch: string
  fileName: string
  sizeBytes: number
  sha256: string
  source: AppReleaseSource
  status: 'draft' | 'published'
  isLatest: boolean
  downloadUrl: string | null
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

/** 注册版本路由所需的主服务依赖。 */
type AppReleaseRouteDependencies = {
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  requireReleaseAdmin: (request: Request, response: Response) => { id: number } | null
  getDb: () => DbClient
}

/** 带 HTTP 状态码的发布请求错误。 */
class AppReleaseRequestError extends Error {
  status: number

  /** 创建可直接返回给接口调用者的业务错误。 */
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const VALID_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/
// 后台允许发布的语义化版本格式。
const VALID_PLATFORMS = new Set(['win32', 'darwin', 'linux'])
// Electron 支持的发布平台。
const RELEASE_ARCHITECTURE_ALIASES: Record<string, string> = {
  x64: 'x64',
  x86_64: 'x64',
  amd64: 'x64',
  arm64: 'arm64',
  aarch64: 'arm64'
}
// 外部常见架构名称到客户端标准架构编码的映射。
const RELEASE_PLATFORM_BY_EXTENSION: Record<string, string> = {
  '.exe': 'win32',
  '.dmg': 'darwin',
  '.pkg': 'darwin',
  '.appimage': 'linux',
  '.deb': 'linux'
}
// 安装包扩展名对应的运行平台。
const RELEASE_FILE_PATTERN = /(?:^|[-_\s])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)[-_\s](x64|x86_64|amd64|arm64|aarch64)$/i
// 从不含扩展名的安装包文件名末尾提取语义版本号与处理器架构别名。
const MAX_RELEASE_SIZE_BYTES = 2 * 1024 * 1024 * 1024
// 单个安装包最大 2GB，流式计数避免绕过 Content-Length。
const MAX_RELEASE_NOTES_LENGTH = 4000
// 从 Release 正文抄过来的更新说明上限，客户端更新弹窗读的就是这一段。
const RETAINED_RELEASE_PACKAGE_COUNT = 2
// 每个平台与架构保留安装包的版本数。留两个而不是一个：新版出问题时上一版还能设回最新版让用户退回去。
const IMPORT_TEMPORARY_PREFIX = '.import-'
// 导入过程中临时文件的前缀，与 <id> 数字目录、.deleting- 隔离目录都不会撞。
const IMPORT_TEMPORARY_MAX_AGE_MS = 6 * 60 * 60 * 1000
// 临时文件被当成崩溃残留的年龄门槛，定得比任何一次正常下载都长，免得误删并发导入正在写的那个。

/** 规范化并校验应用版本号。 */
function normalizeVersion(raw: unknown): string {
  const version = String(raw || '').trim()
  // 去除首尾空白后的版本号。
  if (!VALID_VERSION.test(version)) {
    throw new AppReleaseRequestError(400, '版本号必须使用 x.y.z 或 x.y.z-prerelease 格式')
  }
  return version
}

/** 规范化并校验目标平台。 */
function normalizePlatform(raw: unknown): string {
  const platform = String(raw || '').trim().toLowerCase()
  // 规范化后的平台编码。
  if (!VALID_PLATFORMS.has(platform)) {
    throw new AppReleaseRequestError(400, '平台必须是 win32、darwin 或 linux')
  }
  return platform
}

/** 规范化并校验目标架构。 */
function normalizeArchitecture(raw: unknown): string {
  const architectureName = String(raw || '').trim().toLowerCase()
  // 外部传入的原始架构名称。
  const arch = RELEASE_ARCHITECTURE_ALIASES[architectureName]
  // 规范化后的客户端架构编码。
  if (!arch) {
    throw new AppReleaseRequestError(400, '架构必须是 x64、x86_64、amd64、arm64 或 aarch64')
  }
  return arch
}

/** 取文件扩展名并统一为小写。 */
function getFileExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.')
  // 最后一个扩展名分隔符位置。
  return dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : ''
}

/** 从安装包文件名识别并校验版本号、运行平台与处理器架构。 */
function detectReleaseMetadata(raw: unknown): { fileName: string; version: string; platform: string; arch: string } {
  const fileName = String(raw || '').trim()
  // 浏览器提供的原始文件名。
  if (!fileName || fileName.length > 255 || /[\u0000-\u001f<>:"/\\|?*]/.test(fileName)) {
    throw new AppReleaseRequestError(400, '安装包文件名无效')
  }
  const extension = getFileExtension(fileName)
  // 安装包扩展名。
  const platform = RELEASE_PLATFORM_BY_EXTENSION[extension]
  // 根据扩展名识别出的运行平台。
  if (!platform) throw new AppReleaseRequestError(400, '无法识别安装包平台，仅支持 EXE、DMG、PKG、AppImage 和 DEB')
  const baseName = fileName.slice(0, fileName.length - extension.length)
  // 去掉扩展名后的安装包文件名。
  const metadataMatch = baseName.match(RELEASE_FILE_PATTERN)
  // 文件名末尾的语义版本号与处理器架构匹配结果。
  if (!metadataMatch) {
    throw new AppReleaseRequestError(400, '无法识别版本号或架构，安装包文件名必须包含版本号及 x64/x86_64/arm64/aarch64 架构名称')
  }
  const version = normalizeVersion(metadataMatch[1])
  // 文件名中识别并校验后的语义版本号。
  const arch = normalizeArchitecture(metadataMatch[2])
  // 文件名中识别并校验后的处理器架构。
  return { fileName, version, platform: normalizePlatform(platform), arch }
}

/** 将语义化版本拆成可比较的核心数字与预发布标识。 */
function parseSemanticVersion(version: string): { core: number[]; prerelease: string[] } {
  const [coreText, prereleaseText = ''] = version.split('-', 2)
  // 核心版本与预发布版本原文。
  return {
    core: coreText.split('.').map((item) => Number(item)),
    prerelease: prereleaseText ? prereleaseText.split('.') : []
  }
}

/** 按语义化版本规则比较两个版本，左侧较新时返回正数。 */
function compareSemanticVersions(left: string, right: string): number {
  const leftVersion = parseSemanticVersion(left)
  // 左侧结构化版本。
  const rightVersion = parseSemanticVersion(right)
  // 右侧结构化版本。
  for (let index = 0; index < 3; index += 1) {
    const difference = leftVersion.core[index] - rightVersion.core[index]
    // 当前核心版本段差值。
    if (difference) return difference
  }
  if (!leftVersion.prerelease.length && !rightVersion.prerelease.length) return 0
  if (!leftVersion.prerelease.length) return 1
  if (!rightVersion.prerelease.length) return -1
  const length = Math.max(leftVersion.prerelease.length, rightVersion.prerelease.length)
  // 需要比较的预发布标识段数。
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftVersion.prerelease[index]
    // 左侧当前预发布标识。
    const rightPart = rightVersion.prerelease[index]
    // 右侧当前预发布标识。
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue
    const leftNumeric = /^\d+$/.test(leftPart)
    // 左侧标识是否为纯数字。
    const rightNumeric = /^\d+$/.test(rightPart)
    // 右侧标识是否为纯数字。
    if (leftNumeric && rightNumeric) return Number(leftPart) - Number(rightPart)
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    return leftPart.localeCompare(rightPart)
  }
  return 0
}

/** 获取应用安装包存储根目录。 */
function getReleaseRoot(): string {
  return join(getDataDir(), 'app-releases')
}

/** 将数据库相对路径解析为受控的安装包绝对路径。 */
function resolveReleasePath(relativePath: string): string {
  const root = resolve(getReleaseRoot())
  // 安装包根目录绝对路径。
  const target = resolve(root, relativePath)
  // 待访问文件绝对路径。
  const nestedPath = relative(root, target)
  // 文件相对安装包根目录的路径。
  if (!nestedPath || nestedPath.startsWith('..') || isAbsolute(nestedPath)) {
    throw new AppReleaseRequestError(400, '安装包路径无效')
  }
  return target
}

/**
 * 拼出一条发布记录在数据目录内的安装包相对路径。
 *
 * 一条记录的安装包固定住在自己的 `<id>/` 目录里：删除记录时是把整个目录隔离后删掉的
 * （DELETE /api/admin/app-releases/:id），换个布局那边就找不着了。
 */
function buildReleasePackagePath(releaseId: number, extension: string): string {
  return `${releaseId}/package${extension}`
}

/** 清掉之前崩溃留下的导入临时文件，避免根目录里的孤儿越积越多。 */
function sweepStaleImportTemporaries(): void {
  const root = getReleaseRoot()
  // 安装包存储根目录。
  if (!existsSync(root)) return
  const now = Date.now()
  // 判定残留年龄用的当前时间。
  for (const entry of readdirSync(root)) {
    if (!entry.startsWith(IMPORT_TEMPORARY_PREFIX)) continue
    try {
      const target = resolveReleasePath(entry)
      // 临时文件绝对路径。
      if (now - statSync(target).mtimeMs < IMPORT_TEMPORARY_MAX_AGE_MS) continue
      rmSync(target, { force: true })
    } catch (error) {
      console.warn('[app-release] 导入临时文件清理失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }
}

/** 取记录的安装包来源，老库补列前的记录按本地上传算。 */
function getReleaseSource(row: AppReleaseRow): AppReleaseSource {
  return row.source === 'github' ? 'github' : 'local'
}

/**
 * 该记录是否已经具备可下载的安装包。
 *
 * 只看盘上有没有东西。从 GitHub 导入的记录现在也是真下载到本地的，`github_asset_id` 退化成出身
 * 标记，不再代表「可下载」——被清理过的历史版本和早先只登记直链的老记录都靠这一条判出来。
 */
function hasDownloadablePackage(row: AppReleaseRow): boolean {
  return Boolean(row.file_path)
}

/** 把数据库记录转换为稳定的接口字段命名。 */
function describeRelease(row: AppReleaseRow): AppReleaseDescriptor {
  return {
    id: Number(row.id),
    version: row.version,
    notes: row.notes || '',
    platform: row.platform,
    arch: row.arch,
    fileName: row.file_name,
    sizeBytes: Number(row.size_bytes || 0),
    sha256: row.sha256 || '',
    source: getReleaseSource(row),
    status: row.status,
    isLatest: Boolean(row.is_latest),
    // 盘上没有安装包就别对外宣称一个点下去必然 404 的地址：被清理掉的历史版本与只登记过直链的
    // 老记录都属于这一类，后台列表照此把复制链接的按钮禁掉。
    downloadUrl: row.status === 'published' && hasDownloadablePackage(row) ? `/api/app/releases/${row.id}/download` : null,
    publishedAt: row.published_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/**
 * 读取「最低支持门槛」并算出请求方客户端是否需要升级。
 *
 * 门槛有两项，取严（任一不满足就要升级）：
 * - `minSupportedApiLevel`：宿主能力级别，与插件规格 §5.1 的 apiLevel 同一套编号；
 * - `minSupportedVersion`：客户端版本号。
 *
 * 客户端可以把这两项留空（老客户端不知道要报），此时**一律判为「不需要升级」**——
 * 这是我们唯一能选的方向：把「没说」当成「太旧」会把所有还没升级的用户一次性弹窗，
 * 而那正是我们想引导、而不是想惩罚的一群人。
 */
function describeSupportThresholds(request: Request): {
  minSupportedApiLevel: number
  minSupportedVersion: string
  clientApiLevel: number | null
  clientVersion: string
  upgradeRequired: boolean
  upgradeReason: string
} {
  const minSupportedApiLevel = getSettingNumber('MIN_SUPPORTED_API_LEVEL')
  // 后台配置的最低能力级别（0 = 不设门槛）。
  const minSupportedVersion = getSettingString('MIN_SUPPORTED_VERSION')
  // 后台配置的最低版本号（空 = 不设门槛）。
  const rawApiLevel = String(request.headers['x-toolzen-api-level'] || '').trim()
  // 客户端自报的能力级别。
  const parsedApiLevel = Number(rawApiLevel)
  // 解析后的级别。
  const clientApiLevel = Number.isInteger(parsedApiLevel) && parsedApiLevel > 0 ? parsedApiLevel : null
  const clientVersion = String(request.headers['x-toolzen-app-version'] || '').trim()
  // 客户端自报的版本号。

  let upgradeReason = ''
  // 需要升级的原因（空串表示不需要）。
  if (clientApiLevel != null && minSupportedApiLevel > 0 && clientApiLevel < minSupportedApiLevel) {
    upgradeReason = `当前客户端能力级别为 ${clientApiLevel}，已低于最低要求的 ${minSupportedApiLevel}`
  } else if (clientVersion && minSupportedVersion && compareSemanticVersions(clientVersion, minSupportedVersion) < 0) {
    upgradeReason = `当前版本 ${clientVersion} 低于最低要求的 ${minSupportedVersion}`
  }

  return {
    minSupportedApiLevel,
    minSupportedVersion,
    clientApiLevel,
    clientVersion,
    upgradeRequired: Boolean(upgradeReason),
    upgradeReason
  }
}

/** 查询指定 ID 的应用版本记录。 */
async function findRelease(db: DbConnection, id: number): Promise<AppReleaseRow | null> {  const rows = await db.query<AppReleaseRow>('SELECT * FROM app_releases WHERE id = ? LIMIT 1', [id])
  // 命中的版本记录。
  return rows[0] || null
}

/** 为历史发布记录补齐每个平台与架构的显式最新版本，并建立唯一约束。 */
export async function ensureAppReleaseLatestSelections(db: DbClient): Promise<void> {
  const rows = await db.query<AppReleaseRow>('SELECT * FROM app_releases')
  // 数据库内全部应用版本记录。
  const groups = new Map<string, AppReleaseRow[]>()
  // 按平台与架构归组的已发布记录。
  for (const row of rows) {
    if (row.status !== 'published') continue
    const targetKey = `${row.platform}\u0000${row.arch}`
    // 平台与架构组合键。
    const group = groups.get(targetKey) || []
    // 当前目标已有的发布记录。
    group.push(row)
    groups.set(targetKey, group)
  }

  const desiredLatestIds = new Set<number>()
  // 兼容迁移完成后应保留最新标记的记录 ID。
  for (const group of groups.values()) {
    const explicitlySelected = group.filter((row) => Boolean(row.is_latest))
    // 已经由管理员明确选中的记录。
    const candidates = explicitlySelected.length ? explicitlySelected : group
    // 有显式选择时只在显式记录内收敛，否则按版本号自动选一条。
    const selected = candidates.reduce((latest, candidate) => (
      compareSemanticVersions(candidate.version, latest.version) > 0 ? candidate : latest
    ))
    // 当前目标最终保留的最新版本记录。
    desiredLatestIds.add(selected.id)
  }

  await db.transaction(async (connection) => {
    for (const row of rows) {
      const shouldBeLatest = desiredLatestIds.has(row.id)
      // 当前记录迁移后是否应标记为最新版本。
      if (!shouldBeLatest && Boolean(row.is_latest)) {
        await connection.exec('UPDATE app_releases SET is_latest = 0 WHERE id = ?', [row.id])
      }
    }
    for (const row of rows) {
      const shouldBeLatest = desiredLatestIds.has(row.id)
      // 当前记录是否需要在清理旧标记后设为最新版本。
      if (shouldBeLatest && !Boolean(row.is_latest)) {
        await connection.exec('UPDATE app_releases SET is_latest = 1 WHERE id = ?', [row.id])
      }
    }
  })
  await db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS app_releases_uk_latest_target ON app_releases (platform, arch) WHERE is_latest = 1'
  )
}

/** 写入一次应用版本发布审计日志。 */
async function appendReleaseAudit(db: DbConnection, request: Request, userId: number, target: string, detail: string): Promise<void> {
  const ip = request.ips.length ? request.ips.join(', ') : request.ip || request.socket.remoteAddress || ''
  // 当前发布请求的来源 IP 链。
  const statement = buildInsert('operation_logs', {
    user_id: userId,
    log_type: 'admin',
    target,
    detail,
    ip
  })
  // 审计日志插入语句。
  await db.exec(statement.sql, statement.params)
}

/** 向响应写入发布业务错误，并返回是否已处理。 */
function respondWithReleaseError(response: Response, error: unknown): boolean {
  // GitHub 访问失败也是业务错误：令牌配错、标签写错都该回一句能照着改的中文，而不是 500。
  if (!(error instanceof AppReleaseRequestError) && !(error instanceof GithubReleaseError)) return false
  // 转发安装包时字节已经开始发了，这时候再写状态码只会撞 ERR_HTTP_HEADERS_SENT，只能记一笔。
  if (response.headersSent) {
    console.warn('[app-release] 响应已开始发送，无法回写错误：' + error.message)
    response.destroy()
    return true
  }
  response.status(error.status).json({ code: error.status, message: error.message, data: null })
  return true
}

/** 一个 GitHub 资产在后台列表里的可导入判定结果。 */
type GithubAssetDescriptor = {
  id: number
  name: string
  sizeBytes: number
  updatedAt: string
  importable: boolean
  version: string
  platform: string
  arch: string
  /** 不可导入的原因，可导入时为空串。 */
  reason: string
}

/** 把 Release 正文裁成可以写进更新说明的长度。 */
function truncateReleaseNotes(body: string): string {
  const notes = String(body || '').replace(/\r\n/g, '\n').trim()
  // 规范换行后的 Release 正文。
  if (notes.length <= MAX_RELEASE_NOTES_LENGTH) return notes
  return `${notes.slice(0, MAX_RELEASE_NOTES_LENGTH)}\n……（更新说明过长已截断，完整内容见 GitHub Release）`
}

/**
 * 判断一个资产能不能导入。
 *
 * 识别不出来只是「这个文件不是安装包」，不是错误：Release 上除了六个装包还挂着
 * install-unsigned-macos.sh 之类的辅助文件，遇到它们应该在列表里置灰，而不是让整个列表报错。
 */
function inspectGithubAsset(asset: GithubReleaseAsset): GithubAssetDescriptor {
  const base: GithubAssetDescriptor = {
    id: asset.id,
    name: asset.name,
    sizeBytes: asset.sizeBytes,
    updatedAt: asset.updatedAt,
    importable: false,
    version: '',
    platform: '',
    arch: '',
    reason: ''
  }
  // 未识别时的资产描述。
  try {
    const metadata = detectReleaseMetadata(asset.name)
    // 从资产文件名识别出的发布元数据。
    return { ...base, importable: true, version: metadata.version, platform: metadata.platform, arch: metadata.arch }
  } catch (error) {
    return { ...base, reason: error instanceof AppReleaseRequestError ? error.message : '无法识别为安装包' }
  }
}

/** 组装后台「从 GitHub 导入」需要的 Release 概要。 */
function describeGithubRelease(release: GithubRelease, repo: string): {
  repo: string
  tag: string
  name: string
  notes: string
  prerelease: boolean
  draft: boolean
  publishedAt: string
  assets: GithubAssetDescriptor[]
} {
  return {
    repo,
    tag: release.tag,
    name: release.name,
    notes: truncateReleaseNotes(release.body),
    // 预发布与草稿标记要如实带到界面上：CI 的自测构建也挂在 Release 上，别把它当正式版推给用户。
    prerelease: release.prerelease,
    draft: release.draft,
    publishedAt: release.publishedAt,
    assets: release.assets.map(inspectGithubAsset)
  }
}

/**
 * 把一个 GitHub 资产下载到服务器本地的临时文件，并算出真实字节数与 SHA-256。
 *
 * 客户端会硬校验这两个值（desktop-client/src/main/index.ts 的 performApplicationUpdate），
 * 记错一位就等于这条更新永远装不上，所以只认自己算出来的哈希。GitHub 元数据里的 `digest` 从
 * 「哈希来源」降级成交叉校验：对得上说明这趟下载完整，对不上就是路上坏了，宁可报错让人重导。
 *
 * 先写临时文件而不是直接写 <id>/package<ext>：新记录的 ID 要等插库之后才知道。临时文件放在安装包
 * 根目录下面而不是系统临时目录，因为最后那一步 renameSync 要求同一个文件系统。
 */
async function downloadGithubAsset(
  asset: GithubReleaseAsset,
  config: GithubReleaseConfig,
  temporaryPath: string
): Promise<{ sha256: string; sizeBytes: number; digestMatched: boolean }> {
  // 元数据里的大小不足以采信，但先挡一道，免得几百兆下完了才发现超限。
  if (asset.sizeBytes > MAX_RELEASE_SIZE_BYTES) throw new AppReleaseRequestError(413, '安装包不能超过 2GB')
  const declaredHash = parseAssetDigest(asset.digest)
  // GitHub 元数据里给出的 SHA-256，字段缺失时为空串。
  const handle = await openGithubAsset(asset.id, config)
  // 资产字节流。
  const digest = createHash('sha256')
  // 下载内容的 SHA-256 计算器。
  let sizeBytes = 0
  // 实际写入的字节数。
  const verifier = new Transform({
    transform: (chunk: Buffer, _encoding, callback) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      // 当前流数据块。
      sizeBytes += buffer.length
      if (sizeBytes > MAX_RELEASE_SIZE_BYTES) {
        callback(new AppReleaseRequestError(413, '安装包不能超过 2GB'))
        return
      }
      digest.update(buffer)
      callback(null, buffer)
    }
  })
  // 同步计数与计算哈希的透传流，与本地上传那条路用的是同一套写法。
  try {
    await pipeline(handle.body, verifier, createWriteStream(temporaryPath, { flags: 'wx' }))
  } catch (error) {
    handle.body.destroy()
    if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC') {
      throw new AppReleaseRequestError(507, '服务器磁盘空间不足，无法保存安装包')
    }
    throw error
  }
  if (!sizeBytes) throw new AppReleaseRequestError(502, 'GitHub 返回的安装包内容为空')
  const sha256 = digest.digest('hex')
  // 下载到本地的安装包 SHA-256。
  if (declaredHash && declaredHash !== sha256) {
    throw new AppReleaseRequestError(502, '下载到的安装包与 GitHub 记录的摘要不一致，可能传输中损坏，请重新导入')
  }
  return { sha256, sizeBytes, digestMatched: Boolean(declaredHash) }
}

/** 一条被清理掉安装包的历史记录。 */
type PrunedRelease = { id: number; version: string }

/**
 * 清掉同平台架构下过旧版本的安装包，只保留最近几个版本。
 *
 * 一个版本铺四个平台就是八百多兆，不清的话磁盘随版本线性长。记录本身留着（谁在什么时候发过哪一版
 * 是有用的历史），只是 `file_path` 清空、盘上的字节删掉，对外表现为「这一版没有安装包可下」。
 *
 * 三条豁免：刚导入的这条（补导一个旧版本时它自己就排在保留窗口之外）、当前的最新版、本来就没有
 * 安装包的。
 *
 * 顺序是先改库再删文件，跟导入时「提交事务之后再动磁盘」正好相反，这是故意的：那边怕事务回滚后把
 * 还在用的包删了，这里事务已经提交、这些字节是主动退役的。删文件失败只是漏点磁盘，记录已经诚实地
 * 说自己没有安装包了；反过来先删文件再改库，中途失败会留下一条点下载就 404 的记录。
 */
async function pruneOutdatedReleasePackages(db: DbClient, platform: string, arch: string, importedReleaseId: number): Promise<PrunedRelease[]> {
  const rows = await db.query<AppReleaseRow>('SELECT * FROM app_releases WHERE platform = ? AND arch = ?', [platform, arch])
  // 同平台与架构的全部发布记录。
  const ordered = [...rows].sort((left, right) => compareSemanticVersions(right.version, left.version))
  // 按版本号从新到旧排列，与删除记录时自动接任最新版用的是同一套比较。
  const pruned: PrunedRelease[] = []
  // 本次真正清掉安装包的记录。
  for (const row of ordered.slice(RETAINED_RELEASE_PACKAGE_COUNT)) {
    if (Number(row.id) === importedReleaseId || row.is_latest || !row.file_path) continue
    await db.exec("UPDATE app_releases SET file_path = '' WHERE id = ?", [row.id])
    try {
      rmSync(resolveReleasePath(String(row.id)), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch (error) {
      console.warn(`[app-release] 旧安装包目录清理失败（记录 ${row.id}）：` + (error instanceof Error ? error.message : String(error)))
    }
    pruned.push({ id: Number(row.id), version: row.version })
  }
  return pruned
}

/** 注册应用版本管理、查询与下载路由。 */
export function registerAppReleaseRoutes(app: Express, dependencies: AppReleaseRouteDependencies): void {
  const { ok, requireReleaseAdmin, getDb } = dependencies
  // 主服务提供的响应、鉴权与数据库入口。

  /** 管理员读取最近的应用版本记录。 */
  app.get('/api/admin/app-releases', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    try {
      const rows = await getDb().query<AppReleaseRow>('SELECT * FROM app_releases ORDER BY COALESCE(published_at, created_at) DESC, id DESC LIMIT 50')
      // 最近 50 条发布记录。
      response.json(ok(rows.map(describeRelease)))
    } catch (error) {
      next(error)
    }
  })

  /** 管理员批量删除所有非最新版本的发布记录及服务器安装包。 */
  app.post('/api/admin/app-releases/prune', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    try {
      const db = getDb()
      // 当前数据库客户端。
      const pruned = await db.transaction(async (connection) => {
        const rows = await connection.query<AppReleaseRow>('SELECT * FROM app_releases WHERE is_latest = 0')
        // 所有未被标记为对应平台架构最新版本的发布记录与草稿。
        const removed = await connection.exec('DELETE FROM app_releases WHERE is_latest = 0')
        // 批量删除结果。
        if (removed.affectedRows !== rows.length) {
          throw new AppReleaseRequestError(409, '应用版本记录已发生变化，请刷新后重试')
        }
        if (rows.length) {
          await appendReleaseAudit(
            connection,
            request,
            admin.id,
            'app_release:prune',
            `清除非最新应用版本 ${rows.length} 个：${rows.map((row) => `${row.version}（${row.platform}/${row.arch}）`).join('、')}`
          )
        }
        return rows
      })
      // 数据库提交后再清理磁盘，避免事务失败时误删仍有效的安装包。
      for (const row of pruned) {
        try {
          rmSync(resolveReleasePath(String(row.id)), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        } catch (error) {
          console.warn(`[app-release] 非最新版本安装包清理失败（记录 ${row.id}）：` + (error instanceof Error ? error.message : String(error)))
        }
      }
      response.json(ok({
        count: pruned.length,
        releases: pruned.map((row) => ({ id: Number(row.id), version: row.version, platform: row.platform, arch: row.arch }))
      }, pruned.length ? `已清除 ${pruned.length} 个非最新版本` : '没有需要清除的非最新版本'))
    } catch (error) {
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /**
   * 管理员列出某个 GitHub Release 上的资产。
   *
   * 注册在 `/:id` 那批之前：路由按注册顺序匹配，以后要是加了 `GET /api/admin/app-releases/:id`，
   * `github` 会被它当成一个 ID 吃掉。
   */
  app.get('/api/admin/app-releases/github/assets', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    try {
      const config = requireGithubReleaseConfig()
      // 当前 GitHub 访问配置。
      const release = await fetchGithubRelease(String(request.query.tag || ''), config)
      // 目标 Release 的元数据与资产列表。
      response.json(ok(describeGithubRelease(release, config.repo)))
    } catch (error) {
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /**
   * 管理员把一个 GitHub Release 资产导入成发布记录。
   *
   * 一次只导一个资产：与后台现有的逐个上传队列同一个节奏，前端能逐项显示进度，一个资产失败也不会
   * 把整批拖下水。
   *
   * 安装包会真的下载到服务器磁盘上（data/app-releases/<id>/package<ext>），客户端之后从本服务器取
   * 字节。原先只登记 asset id、让客户端 302 去 GitHub 换签名 URL 的做法在国内实测只有几十 KB/s，
   * 而服务器连 GitHub 是快的——把慢的那一段收归服务器走一次，用户那边就都是直连本机了。
   *
   * 代价是这个请求会一直挂到下载完（一个几百兆的包几十秒到几分钟），所以前端不能设超时。
   */
  app.post('/api/admin/app-releases/github/import', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    let temporaryPath = ''
    // 下载中的临时文件路径，失败时清理。
    try {
      const body = request.body || {}
      // 导入请求体。
      const assetId = Number(body.assetId)
      // 待导入的 GitHub 资产 ID。
      if (!Number.isInteger(assetId) || assetId <= 0) throw new AppReleaseRequestError(400, 'GitHub 资产 ID 无效')
      const config = requireGithubReleaseConfig()
      // 当前 GitHub 访问配置。
      const release = await fetchGithubRelease(String(body.tag || ''), config)
      // 目标 Release。
      const asset = release.assets.find((item) => item.id === assetId)
      // 待导入的资产。
      if (!asset) {
        throw new AppReleaseRequestError(404, `Release ${release.tag || '(最新)'} 上找不到该资产，它可能已经被替换，请重新拉取资产列表`)
      }
      const { fileName, version, platform, arch } = detectReleaseMetadata(asset.name)
      // 从资产文件名识别出的可信发布元数据。
      const notes = truncateReleaseNotes(release.body)
      // 从 Release 正文抄来的更新说明，客户端更新弹窗直接就有内容了。
      const extension = getFileExtension(fileName)
      // 安装包扩展名。
      sweepStaleImportTemporaries()
      mkdirSync(getReleaseRoot(), { recursive: true })
      temporaryPath = resolveReleasePath(`${IMPORT_TEMPORARY_PREFIX}${randomUUID()}.download`)
      const downloaded = await downloadGithubAsset(asset, config, temporaryPath)
      // 下载到本地的安装包字节数与哈希。

      const db = getDb()
      // 当前数据库客户端。
      const existingRows = await db.query<AppReleaseRow>(
        'SELECT * FROM app_releases WHERE version = ? AND platform = ? AND arch = ? LIMIT 1',
        [version, platform, arch]
      )
      // 相同版本与目标的既有记录。CI 的 --clobber 会原地换掉同名资产，重复导入必须是幂等的。
      const existing = existingRows[0] || null
      // 可复用的发布记录。
      const publishedAt = new Date().toISOString()
      // 本次导入的发布时间。

      const releaseId = await db.transaction(async (connection) => {
        await connection.exec(
          'UPDATE app_releases SET is_latest = 0 WHERE platform = ? AND arch = ? AND is_latest <> 0',
          [platform, arch]
        )
        if (existing) {
          const updated = await connection.exec(
            "UPDATE app_releases SET notes = ?, file_name = ?, file_path = ?, size_bytes = ?, sha256 = ?, source = 'github', github_repo = ?, github_asset_id = ?, status = 'published', is_latest = 1, created_by = ?, published_at = ? WHERE id = ?",
            [notes, fileName, buildReleasePackagePath(existing.id, extension), downloaded.sizeBytes, downloaded.sha256, config.repo, asset.id, admin.id, publishedAt, existing.id]
          )
          // 既有记录改写结果。
          if (updated.affectedRows !== 1) throw new AppReleaseRequestError(409, '应用版本记录已发生变化，请刷新后重试')
          return existing.id
        }
        const statement = buildInsert('app_releases', {
          version,
          notes,
          platform,
          arch,
          file_name: fileName,
          // 落盘路径要等自增 ID 出来才拼得全，同事务里紧接着补一句 UPDATE。
          file_path: '',
          size_bytes: downloaded.sizeBytes,
          sha256: downloaded.sha256,
          source: 'github',
          github_repo: config.repo,
          github_asset_id: asset.id,
          status: 'published',
          is_latest: 1,
          created_by: admin.id,
          published_at: publishedAt
        })
        // 新发布记录插入语句。
        const inserted = await connection.exec(statement.sql, statement.params)
        // 插入结果。
        const insertedId = Number(inserted.insertId)
        // 新记录的自增 ID。
        if (!Number.isInteger(insertedId) || insertedId <= 0) throw new Error('GitHub 版本导入后没有拿到记录 ID')
        await connection.exec('UPDATE app_releases SET file_path = ? WHERE id = ?', [buildReleasePackagePath(insertedId, extension), insertedId])
        return insertedId
      })
      // 本次导入落库的版本记录 ID。

      // 事务提交之后再动磁盘：先动文件万一事务回滚，就把还在用的安装包删掉了。
      const releaseDirectory = resolveReleasePath(String(releaseId))
      // 本条记录专属的安装包目录。
      mkdirSync(releaseDirectory, { recursive: true })
      // 目录里的旧内容整个清掉，而不是只删同名文件：扩展名换了（.exe 改 .msi）会留下一个再没人指向
      // 的孤儿，而这个目录本来就只归这条记录用。
      for (const entry of readdirSync(releaseDirectory)) {
        rmSync(join(releaseDirectory, entry), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      }
      renameSync(temporaryPath, resolveReleasePath(buildReleasePackagePath(releaseId, extension)))
      temporaryPath = ''

      const pruned = await pruneOutdatedReleasePackages(db, platform, arch, releaseId)
      // 本次导入顺带清掉安装包的历史版本。

      const imported = await findRelease(db, releaseId)
      // 导入完成后的版本记录。
      if (!imported) throw new Error('GitHub 版本导入后无法读取')
      const digestDetail = downloaded.digestMatched ? '摘要与 GitHub 记录一致' : 'GitHub 未提供摘要'
      // 审计日志里的摘要校验说明。
      const prunedDetail = pruned.length ? `，顺带清理了旧版本 ${pruned.map((item) => item.version).join('、')} 的安装包` : ''
      // 审计日志里的旧安装包清理说明。
      try {
        await appendReleaseAudit(
          db,
          request,
          admin.id,
          `app_release:${imported.version}`,
          `从 GitHub 导入应用版本 ${imported.version}（${imported.platform}/${imported.arch}，${imported.file_name}，${config.repo} 资产 ${asset.id}，已下载到服务器 ${downloaded.sizeBytes} 字节，${digestDetail}）${prunedDetail}`
        )
      } catch (auditError) {
        console.warn('[app-release] 导入成功，但审计日志写入失败：' + (auditError instanceof Error ? auditError.message : String(auditError)))
      }
      response.json(ok(
        { ...describeRelease(imported), digestMatched: downloaded.digestMatched, prunedReleases: pruned, tag: release.tag, prerelease: release.prerelease },
        `应用版本 ${imported.version} 已下载到服务器`
      ))
    } catch (error) {
      if (temporaryPath && existsSync(temporaryPath)) rmSync(temporaryPath, { force: true })
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /** 管理员创建或恢复一个待上传安装包的版本草稿。 */
  app.post('/api/admin/app-releases', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    try {
      const body = request.body || {}
      // 版本元数据请求体。
      const metadata = detectReleaseMetadata(body.fileName)
      // 从原始安装包文件名识别出的可信发布元数据。
      const { version, platform, arch, fileName } = metadata
      // 用于创建发布记录的版本号、平台、架构与原始文件名。
      const notes = ''
      // 新发布流程不再采集更新内容，保留空值兼容历史数据结构。
      const db = getDb()
      // 当前数据库客户端。
      const existingRows = await db.query<AppReleaseRow>('SELECT * FROM app_releases WHERE version = ? AND platform = ? AND arch = ? LIMIT 1', [version, platform, arch])
      // 相同版本与目标的既有记录。
      const existing = existingRows[0]
      // 可复用的草稿记录。
      if (existing?.status === 'published') {
        throw new AppReleaseRequestError(409, `${version} 的 ${platform}/${arch} 安装包已经发布`)
      }

      let releaseId = existing?.id || 0
      // 本次草稿的版本记录 ID。
      if (existing) {
        // 顺手把 GitHub 来源字段清掉：草稿要走的是本地上传那条路，留着旧的 asset id
        // 会让上传完成后的下载请求跑去 GitHub 找一个早就不对应的资产。
        await db.exec(
          "UPDATE app_releases SET notes = ?, file_name = ?, file_path = '', size_bytes = 0, sha256 = NULL, source = 'local', github_repo = '', github_asset_id = NULL, status = 'draft', is_latest = 0, created_by = ?, published_at = NULL WHERE id = ?",
          [notes, fileName, admin.id, existing.id]
        )
      } else {
        const statement = buildInsert('app_releases', {
          version,
          notes,
          platform,
          arch,
          file_name: fileName,
          file_path: '',
          size_bytes: 0,
          sha256: null,
          status: 'draft',
          is_latest: 0,
          created_by: admin.id,
          published_at: null
        })
        // 新草稿插入语句。
        const inserted = await db.exec(statement.sql, statement.params)
        // 草稿插入结果。
        releaseId = inserted.insertId
      }

      const created = await findRelease(db, releaseId)
      // 创建或更新后的草稿。
      if (!created) throw new Error('版本草稿创建后无法读取')
      response.status(201).json(ok({ ...describeRelease(created), uploadUrl: `/api/admin/app-releases/${releaseId}/package` }, '版本草稿已创建'))
    } catch (error) {
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /** 管理员以原始二进制流上传安装包，完成后校验并发布版本。 */
  app.put('/api/admin/app-releases/:id/package', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    let temporaryPath = ''
    // 上传中的临时文件路径，失败时清理。
    try {
      if (!request.is('application/octet-stream')) {
        throw new AppReleaseRequestError(415, '安装包上传必须使用 application/octet-stream')
      }
      const releaseId = Number(request.params.id)
      // URL 中的版本记录 ID。
      if (!Number.isInteger(releaseId) || releaseId <= 0) throw new AppReleaseRequestError(400, '版本记录 ID 无效')
      const declaredSize = Number(request.headers['content-length'] || 0)
      // 请求头声明的文件大小。
      if (declaredSize > MAX_RELEASE_SIZE_BYTES) throw new AppReleaseRequestError(413, '安装包不能超过 2GB')
      const db = getDb()
      // 当前数据库客户端。
      const release = await findRelease(db, releaseId)
      // 待接收安装包的版本草稿。
      if (!release) throw new AppReleaseRequestError(404, '版本草稿不存在')
      if (release.status !== 'draft') throw new AppReleaseRequestError(409, '该版本已经发布')

      const extension = getFileExtension(release.file_name)
      // 安装包扩展名。
      const relativePath = buildReleasePackagePath(releaseId, extension)
      // 数据目录内稳定的安装包相对路径。
      const finalPath = resolveReleasePath(relativePath)
      // 安装包最终绝对路径。
      mkdirSync(resolveReleasePath(String(releaseId)), { recursive: true })
      temporaryPath = `${finalPath}.${randomUUID()}.upload`
      const digest = createHash('sha256')
      // 上传内容的 SHA-256 计算器。
      let sizeBytes = 0
      // 实际接收的字节数。
      const verifier = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          // 当前流数据块。
          sizeBytes += buffer.length
          if (sizeBytes > MAX_RELEASE_SIZE_BYTES) {
            callback(new AppReleaseRequestError(413, '安装包不能超过 2GB'))
            return
          }
          digest.update(buffer)
          callback(null, buffer)
        }
      })
      // 同步计数与计算哈希的透传流。
      await pipeline(request, verifier, createWriteStream(temporaryPath, { flags: 'wx' }))
      if (!sizeBytes) throw new AppReleaseRequestError(400, '安装包内容为空')
      if (declaredSize && declaredSize !== sizeBytes) throw new AppReleaseRequestError(400, '安装包上传不完整，请重新上传')
      const sha256 = digest.digest('hex')
      // 完整安装包 SHA-256。
      if (existsSync(finalPath)) rmSync(finalPath, { force: true })
      renameSync(temporaryPath, finalPath)
      temporaryPath = ''
      const publishedAt = new Date().toISOString()
      // 本次版本发布时间。
      await db.transaction(async (connection) => {
        await connection.exec(
          'UPDATE app_releases SET is_latest = 0 WHERE platform = ? AND arch = ? AND is_latest <> 0',
          [release.platform, release.arch]
        )
        const result = await connection.exec(
          "UPDATE app_releases SET file_path = ?, size_bytes = ?, sha256 = ?, status = 'published', is_latest = 1, published_at = ? WHERE id = ? AND status = 'draft'",
          [relativePath, sizeBytes, sha256, publishedAt, releaseId]
        )
        // 发布状态与最新标记写入结果。
        if (result.affectedRows !== 1) throw new AppReleaseRequestError(409, '版本草稿已发生变化，请重新发布')
      })
      const published = await findRelease(db, releaseId)
      // 发布完成后的版本记录。
      if (!published || published.status !== 'published') throw new Error('版本发布状态写入失败')
      try {
        await appendReleaseAudit(db, request, admin.id, `app_release:${published.version}`, `发布应用版本 ${published.version}（${published.platform}/${published.arch}，${published.file_name}）`)
      } catch (auditError) {
        console.warn('[app-release] 发布成功，但审计日志写入失败：' + (auditError instanceof Error ? auditError.message : String(auditError)))
      }
      response.json(ok(describeRelease(published), `应用版本 ${published.version} 已发布`))
    } catch (error) {
      if (temporaryPath && existsSync(temporaryPath)) rmSync(temporaryPath, { force: true })
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /** 管理员将指定已发布记录设为对应平台与架构的最新版本。 */
  app.put('/api/admin/app-releases/:id/latest', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    try {
      const releaseId = Number(request.params.id)
      // URL 中的版本记录 ID。
      if (!Number.isInteger(releaseId) || releaseId <= 0) throw new AppReleaseRequestError(400, '版本记录 ID 无效')
      const db = getDb()
      // 当前数据库客户端。
      const selected = await db.transaction(async (connection) => {
        const release = await findRelease(connection, releaseId)
        // 待设置为最新版本的发布记录。
        if (!release) throw new AppReleaseRequestError(404, '应用版本记录不存在')
        if (release.status !== 'published' || !hasDownloadablePackage(release)) {
          throw new AppReleaseRequestError(409, '只有安装包已经在服务器上的发布记录可以设为最新版本')
        }
        await connection.exec(
          'UPDATE app_releases SET is_latest = 0 WHERE platform = ? AND arch = ? AND is_latest <> 0',
          [release.platform, release.arch]
        )
        const result = await connection.exec('UPDATE app_releases SET is_latest = 1 WHERE id = ?', [release.id])
        // 最新版本标记写入结果。
        if (result.affectedRows !== 1) throw new AppReleaseRequestError(409, '应用版本记录已发生变化，请刷新后重试')
        await appendReleaseAudit(
          connection,
          request,
          admin.id,
          `app_release:${release.version}`,
          `设置应用版本 ${release.version}（${release.platform}/${release.arch}）为最新版本`
        )
        return release
      })
      // 已被选为最新版本的记录。
      const latest = await findRelease(db, selected.id)
      // 更新标记后的最新版本记录。
      if (!latest) throw new Error('最新版本设置后无法读取')
      response.json(ok(describeRelease(latest), `应用版本 ${latest.version} 已设为最新版本`))
    } catch (error) {
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /** 管理员删除应用版本记录及其关联的安装包目录。 */
  app.delete('/api/admin/app-releases/:id', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    let quarantinedDirectory = ''
    // 删除事务提交前暂存安装包的隔离目录。
    let releaseDirectory = ''
    // 当前版本关联的安装包目录。
    let deletionCommitted = false
    // 数据库删除事务是否已经提交。
    try {
      const releaseId = Number(request.params.id)
      // URL 中的版本记录 ID。
      if (!Number.isInteger(releaseId) || releaseId <= 0) throw new AppReleaseRequestError(400, '版本记录 ID 无效')
      const db = getDb()
      // 当前数据库客户端。
      const release = await findRelease(db, releaseId)
      // 待删除的应用版本记录。
      if (!release) throw new AppReleaseRequestError(404, '应用版本记录不存在')

      releaseDirectory = resolveReleasePath(String(releaseId))
      quarantinedDirectory = resolveReleasePath(`.deleting-${releaseId}-${randomUUID()}`)
      if (existsSync(releaseDirectory)) renameSync(releaseDirectory, quarantinedDirectory)

      const deletedRelease = await db.transaction(async (connection) => {
        const current = await findRelease(connection, releaseId)
        // 事务内重新读取的待删除记录。
        if (!current) throw new AppReleaseRequestError(404, '应用版本记录不存在')
        const removed = await connection.exec('DELETE FROM app_releases WHERE id = ?', [releaseId])
        // 数据库删除结果。
        if (removed.affectedRows !== 1) throw new AppReleaseRequestError(409, '应用版本记录已发生变化，请刷新后重试')
        let replacement: AppReleaseRow | null = null
        // 删除当前最新版本时自动接任的发布记录。
        if (current.is_latest) {
          const candidates = await connection.query<AppReleaseRow>(
            "SELECT * FROM app_releases WHERE platform = ? AND arch = ? AND status = 'published'",
            [current.platform, current.arch]
          )
          // 同平台与架构剩余的已发布记录。
          candidates.sort((left, right) => compareSemanticVersions(right.version, left.version))
          replacement = candidates[0] || null
          if (replacement) {
            await connection.exec('UPDATE app_releases SET is_latest = 1 WHERE id = ?', [replacement.id])
          }
        }
        const replacementDetail = replacement ? `，最新版本自动切换为 ${replacement.version}` : ''
        // 删除审计日志中的最新版本接任说明。
        await appendReleaseAudit(
          connection,
          request,
          admin.id,
          `app_release:${current.version}`,
          `删除应用版本 ${current.version}（${current.platform}/${current.arch}，${current.file_name}）${replacementDetail}`
        )
        return current
      })
      // 实际从数据库删除的版本记录。
      deletionCommitted = true
      if (existsSync(quarantinedDirectory)) {
        rmSync(quarantinedDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      }

      response.json(ok(describeRelease(deletedRelease), `应用版本 ${deletedRelease.version} 及安装包已删除`))
    } catch (error) {
      if (!deletionCommitted && quarantinedDirectory && releaseDirectory && existsSync(quarantinedDirectory) && !existsSync(releaseDirectory)) {
        try {
          renameSync(quarantinedDirectory, releaseDirectory)
        } catch (restoreError) {
          console.error('[app-release] 删除失败后恢复安装包目录失败：' + (restoreError instanceof Error ? restoreError.message : String(restoreError)))
        }
      }
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /** 官网读取三个平台与两种架构的最新可下载版本目录。 */
  app.get('/api/app/releases', async (_request, response, next: NextFunction) => {
    try {
      const rows = await getDb().query<AppReleaseRow>(
        "SELECT * FROM app_releases WHERE status = 'published' AND is_latest = 1 ORDER BY platform, arch"
      )
      // 每个平台与架构各自选中的最新发布记录。
      response.json(ok(rows.map(describeRelease)))
    } catch (error) {
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /**
   * 桌面客户端读取指定平台和架构中由管理员设置的最新版本。
   *
   * 除版本本身，还**追加**两个「最低支持门槛」字段（后台可配，见 settings.ts 的 MIN_SUPPORTED_*）：
   * 客户端据此判断自己是不是已经旧到必须升级。
   *
   * 注意这里是「追加」而不是"包一层"：响应体仍然是一份 AppReleaseInfo（`version` / `downloadUrl` /
   * `notes` 等都在顶层原处）加上几个新字段。**更新通道是最不能弄坏的地方**——它正是把用户从旧版本
   * 拉上来的那条路，一旦改坏了，我们连修复都送不出去。所以只增不改，老客户端读到的字段一个不少。
   *
   * 没有已发布版本时仍然回 null（与改动前一致）：此时用户没有可升的目标，
   * 报「必须升级」只会把人指向死路。
   */
  app.get('/api/app/releases/latest', async (request, response, next: NextFunction) => {
    try {
      const platform = normalizePlatform(request.query.platform)
      // 客户端运行平台。
      const arch = normalizeArchitecture(request.query.arch)
      // 客户端处理器架构。
      const rows = await getDb().query<AppReleaseRow>(
        "SELECT * FROM app_releases WHERE platform = ? AND arch = ? AND status = 'published' AND is_latest = 1 LIMIT 1",
        [platform, arch]
      )
      // 当前目标由管理员设置的最新版本。
      const release = rows[0] ? describeRelease(rows[0]) : null
      // 待下发的版本描述。
      response.json(ok(release ? { ...release, ...describeSupportThresholds(request) } : null))
    } catch (error) {
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })

  /** 下载一个已经发布的应用安装包。 */
  app.get('/api/app/releases/:id/download', async (request, response, next: NextFunction) => {
    try {
      const releaseId = Number(request.params.id)
      // URL 中的版本记录 ID。
      if (!Number.isInteger(releaseId) || releaseId <= 0) throw new AppReleaseRequestError(400, '版本记录 ID 无效')
      const release = await findRelease(getDb(), releaseId)
      // 待下载的应用版本。
      if (!release || release.status !== 'published') throw new AppReleaseRequestError(404, '应用版本不存在')
      // 早先「只登记直链、不落盘」那批记录的兜底提示。它们的字节从来没到过服务器，只能重新导入一次。
      if (!hasDownloadablePackage(release) && getReleaseSource(release) === 'github') {
        throw new AppReleaseRequestError(409, '该版本是旧版直链记录，服务器上没有安装包，请在后台重新从 GitHub 导入后再下载')
      }
      if (!hasDownloadablePackage(release)) throw new AppReleaseRequestError(404, '应用版本不存在')

      const filePath = resolveReleasePath(release.file_path)
      // 安装包绝对路径。
      if (!existsSync(filePath)) throw new AppReleaseRequestError(404, '安装包文件不存在')
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      response.download(filePath, release.file_name)
    } catch (error) {
      if (!respondWithReleaseError(response, error)) next(error)
    }
  })
}
