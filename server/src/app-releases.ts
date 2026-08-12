import type { Express, NextFunction, Request, Response } from 'express'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DbClient } from './db'
import { getDataDir } from './db'
import { buildInsert } from './db/sql'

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
  status: 'draft' | 'published'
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
  status: 'draft' | 'published'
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
const VALID_ARCHITECTURES = new Set(['x64', 'arm64'])
// 当前打包配置支持的处理器架构。
const INSTALLER_EXTENSIONS: Record<string, Set<string>> = {
  win32: new Set(['.exe']),
  darwin: new Set(['.dmg', '.pkg']),
  linux: new Set(['.appimage', '.deb'])
}
// 各平台允许上传的安装包扩展名。
const MAX_RELEASE_SIZE_BYTES = 2 * 1024 * 1024 * 1024
// 单个安装包最大 2GB，流式计数避免绕过 Content-Length。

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
  const arch = String(raw || '').trim().toLowerCase()
  // 规范化后的架构编码。
  if (!VALID_ARCHITECTURES.has(arch)) {
    throw new AppReleaseRequestError(400, '架构必须是 x64 或 arm64')
  }
  return arch
}

/** 取文件扩展名并统一为小写。 */
function getFileExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.')
  // 最后一个扩展名分隔符位置。
  return dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : ''
}

/** 校验安装包文件名与平台扩展名。 */
function normalizeFileName(raw: unknown, platform: string): string {
  const fileName = String(raw || '').trim()
  // 浏览器提供的原始文件名。
  if (!fileName || fileName.length > 255 || /[\u0000-\u001f<>:"/\\|?*]/.test(fileName)) {
    throw new AppReleaseRequestError(400, '安装包文件名无效')
  }
  const extension = getFileExtension(fileName)
  // 安装包扩展名。
  if (!INSTALLER_EXTENSIONS[platform]?.has(extension)) {
    const allowed = Array.from(INSTALLER_EXTENSIONS[platform] || []).join('、')
    // 当前平台允许的扩展名提示。
    throw new AppReleaseRequestError(400, `${platform} 安装包仅支持 ${allowed}`)
  }
  return fileName
}

/** 规范化更新内容并限制数据库记录长度。 */
function normalizeNotes(raw: unknown): string {
  const notes = String(raw || '').trim()
  // 去除首尾空白后的更新内容。
  if (!notes) throw new AppReleaseRequestError(400, '请填写更新内容')
  if (notes.length > 20000) throw new AppReleaseRequestError(400, '更新内容不能超过 20000 个字符')
  return notes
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
    status: row.status,
    downloadUrl: row.status === 'published' ? `/api/app/releases/${row.id}/download` : null,
    publishedAt: row.published_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/** 查询指定 ID 的应用版本记录。 */
async function findRelease(db: DbClient, id: number): Promise<AppReleaseRow | null> {
  const rows = await db.query<AppReleaseRow>('SELECT * FROM app_releases WHERE id = ? LIMIT 1', [id])
  // 命中的版本记录。
  return rows[0] || null
}

/** 写入一次应用版本发布审计日志。 */
async function appendReleaseAudit(db: DbClient, request: Request, userId: number, target: string, detail: string): Promise<void> {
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
  if (!(error instanceof AppReleaseRequestError)) return false
  response.status(error.status).json({ code: error.status, message: error.message, data: null })
  return true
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

  /** 管理员创建或恢复一个待上传安装包的版本草稿。 */
  app.post('/api/admin/app-releases', async (request, response, next: NextFunction) => {
    const admin = requireReleaseAdmin(request, response)
    // 当前具备应用版本发布权限的管理员。
    if (!admin) return
    try {
      const body = request.body || {}
      // 版本元数据请求体。
      const version = normalizeVersion(body.version)
      // 应用版本号。
      const notes = normalizeNotes(body.notes)
      // 更新内容。
      const platform = normalizePlatform(body.platform)
      // 目标平台。
      const arch = normalizeArchitecture(body.arch)
      // 目标架构。
      const fileName = normalizeFileName(body.fileName, platform)
      // 原始安装包文件名。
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
        await db.exec(
          "UPDATE app_releases SET notes = ?, file_name = ?, file_path = '', size_bytes = 0, sha256 = NULL, status = 'draft', created_by = ?, published_at = NULL WHERE id = ?",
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
      const relativePath = `${releaseId}/package${extension}`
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
      await db.exec(
        "UPDATE app_releases SET file_path = ?, size_bytes = ?, sha256 = ?, status = 'published', published_at = ? WHERE id = ? AND status = 'draft'",
        [relativePath, sizeBytes, sha256, publishedAt, releaseId]
      )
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

  /** 桌面客户端读取指定平台和架构的最高已发布版本。 */
  app.get('/api/app/releases/latest', async (request, response, next: NextFunction) => {
    try {
      const platform = normalizePlatform(request.query.platform)
      // 客户端运行平台。
      const arch = normalizeArchitecture(request.query.arch)
      // 客户端处理器架构。
      const rows = await getDb().query<AppReleaseRow>(
        "SELECT * FROM app_releases WHERE platform = ? AND arch = ? AND status = 'published'",
        [platform, arch]
      )
      // 当前目标全部已发布版本。
      rows.sort((left, right) => compareSemanticVersions(right.version, left.version))
      response.json(ok(rows[0] ? describeRelease(rows[0]) : null))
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
      if (!release || release.status !== 'published' || !release.file_path) {
        throw new AppReleaseRequestError(404, '应用版本不存在')
      }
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
