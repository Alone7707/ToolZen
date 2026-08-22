import { Readable } from 'node:stream'
import { getSettingString } from './settings'

/**
 * 私有仓库 Release 读取。
 *
 * 只负责跟 GitHub 说话，不碰数据库、不碰 Express。
 *
 * 存在的理由：私有仓库的 Release 资产必须带令牌才能下载（匿名访问 browser_download_url 直接
 * 404），而令牌绝不能塞进分发出去的客户端——asar 里的字符串是可以直接 grep 出来的，一枚能读
 * 私有仓库的令牌等于把源码一起公开了。所以令牌由服务器代持：服务器拿它换一个几分钟有效的
 * 签名 URL，再把客户端 302 过去。
 */

/** 带 HTTP 状态码的 GitHub 访问错误，消息可直接展示给管理员。 */
export class GithubReleaseError extends Error {
  status: number

  /** 创建可直接返回给接口调用者的 GitHub 访问错误。 */
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Release 里的一个资产。 */
export type GithubReleaseAsset = {
  id: number
  name: string
  sizeBytes: number
  contentType: string
  /** GitHub 给出的 `sha256:<hex>` 摘要，字段缺失时为空串。 */
  digest: string
  updatedAt: string
}

/** 一个 Release 的元数据。 */
export type GithubRelease = {
  tag: string
  name: string
  body: string
  prerelease: boolean
  draft: boolean
  publishedAt: string
  assets: GithubReleaseAsset[]
}

/** GitHub 访问配置。 */
export type GithubReleaseConfig = {
  repo: string
  token: string
  apiBaseUrl: string
}

/** 取到的资产入口：要么是一条可直接交给客户端的签名 URL，要么是一段字节流。 */
export type GithubAssetHandle =
  | { kind: 'url'; url: string }
  | { kind: 'body'; body: Readable; sizeBytes: number; contentType: string }

const METADATA_TIMEOUT_MS = 10000
// 元数据请求超时。GitHub 正常几百毫秒返回，10 秒够宽松了。
const ASSET_TIMEOUT_MS = 30 * 60 * 1000
// 字节流整体上限。几百兆的安装包在慢网络上可能要好几分钟，但不能没有上限。
const VALID_REPO = /^[\w.-]+\/[\w.-]+$/
// owner/repo 形式，顺带挡住把路径穿越塞进 URL 的写法。
const VALID_TAG = /^[\w.+-]{1,120}$/
// Release 标签允许的字符。

/**
 * 读取 GitHub 访问配置。
 *
 * 必须在**调用点**读：settings 那套是库优先、环境变量回落，模块顶层求值会让后台改完不生效。
 */
export function getGithubReleaseConfig(): GithubReleaseConfig {
  return {
    repo: getSettingString('GITHUB_RELEASE_REPO'),
    token: getSettingString('GITHUB_RELEASE_TOKEN'),
    apiBaseUrl: (getSettingString('GITHUB_API_BASE_URL') || 'https://api.github.com').replace(/\/+$/, '')
  }
}

/** 取配置并确认可用，缺配置时报出该去后台填哪一项。 */
export function requireGithubReleaseConfig(): GithubReleaseConfig {
  const config = getGithubReleaseConfig()
  // 当前 GitHub 访问配置。
  if (!config.repo) throw new GithubReleaseError(400, '尚未配置 GitHub 发布仓库，请先在「系统设置 → 应用发布」里填写 owner/repo')
  if (!VALID_REPO.test(config.repo)) throw new GithubReleaseError(400, `GitHub 发布仓库格式不对（${config.repo}），应为 owner/repo`)
  if (!config.token) throw new GithubReleaseError(400, '尚未配置 GitHub 访问令牌，私有仓库的安装包没有令牌取不到')
  return config
}

/** 组装一次 GitHub API 请求的请求头。 */
function buildHeaders(config: GithubReleaseConfig, accept: string): Record<string, string> {
  return {
    Accept: accept,
    Authorization: `Bearer ${config.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    // GitHub 对没有 User-Agent 的请求直接回 403。
    'User-Agent': 'AToolBox-Server'
  }
}

/** 把网络层异常翻译成能照着排查的中文错误。 */
function translateTransportFailure(error: unknown, config: GithubReleaseConfig): GithubReleaseError {
  const reason = error instanceof Error ? error.message : String(error)
  // 底层报错原文。
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new GithubReleaseError(504, `访问 GitHub 超时（${config.apiBaseUrl}），请检查服务器出网`)
  }
  return new GithubReleaseError(502, `连不上 GitHub（${config.apiBaseUrl}）：${reason}。请检查服务器出网，或把「GitHub API 地址」指向可用的反向代理`)
}

/** 把 GitHub 的失败响应翻译成能照着排查的中文错误。 */
async function translateFailureResponse(response: Response, config: GithubReleaseConfig, subject: string): Promise<GithubReleaseError> {
  const remaining = response.headers.get('x-ratelimit-remaining')
  // 剩余的 API 调用次数。
  const detail = await response.text().then(
    (text) => {
      try {
        const parsed = JSON.parse(text) as { message?: unknown }
        // GitHub 的 JSON 错误体。
        return String(parsed?.message || '').trim()
      } catch {
        return ''
      }
    },
    () => ''
  )
  // GitHub 给出的错误说明。
  const suffix = detail ? `：${detail}` : ''
  // 附在中文说明后面的原文。

  if ((response.status === 403 || response.status === 429) && remaining === '0') {
    return new GithubReleaseError(429, `GitHub API 调用次数已用尽，请稍后再试${suffix}`)
  }
  if (response.status === 401 || response.status === 403) {
    return new GithubReleaseError(400, `GitHub 拒绝了访问（HTTP ${response.status}）：令牌无效、已过期，或没有 ${config.repo} 的读取权限${suffix}`)
  }
  if (response.status === 404) {
    // 私有仓库在令牌权限不足时也会回 404 而不是 403，这一条必须说清两种可能。
    return new GithubReleaseError(404, `GitHub 上找不到${subject}，请确认 ${config.repo} 与标签填写正确，且令牌有该仓库的读取权限${suffix}`)
  }
  if (response.status >= 500) {
    return new GithubReleaseError(502, `GitHub 暂时不可用（HTTP ${response.status}）${suffix}`)
  }
  return new GithubReleaseError(400, `GitHub 返回了意外结果（HTTP ${response.status}）${suffix}`)
}

/** 发一次 GitHub API 请求，网络异常也翻译成可读错误。 */
async function requestGithub(url: string, config: GithubReleaseConfig, options: { accept: string; redirect?: RequestRedirect; timeoutMs: number }): Promise<Response> {
  try {
    return await fetch(url, {
      headers: buildHeaders(config, options.accept),
      redirect: options.redirect || 'follow',
      signal: AbortSignal.timeout(options.timeoutMs)
    })
  } catch (error) {
    throw translateTransportFailure(error, config)
  }
}

/** 把 GitHub 返回的资产 JSON 规范成内部结构。 */
function describeAsset(raw: unknown): GithubReleaseAsset | null {
  if (!raw || typeof raw !== 'object') return null
  const asset = raw as Record<string, unknown>
  // 资产原始字段。
  const id = Number(asset.id || 0)
  // 资产 ID。
  const name = String(asset.name || '').trim()
  // 资产文件名。
  if (!Number.isInteger(id) || id <= 0 || !name) return null
  return {
    id,
    name,
    sizeBytes: Number(asset.size || 0),
    contentType: String(asset.content_type || 'application/octet-stream'),
    digest: String(asset.digest || '').trim(),
    updatedAt: String(asset.updated_at || asset.created_at || '')
  }
}

/**
 * 读取一个 Release 的元数据与资产列表。
 *
 * 不传标签时取仓库的最新正式 Release（GitHub 的 /releases/latest 会跳过草稿与预发布）。
 */
export async function fetchGithubRelease(tag: string, config: GithubReleaseConfig): Promise<GithubRelease> {
  const trimmedTag = tag.trim()
  // 请求的 Release 标签。
  if (trimmedTag && !VALID_TAG.test(trimmedTag)) {
    throw new GithubReleaseError(400, `Release 标签含有不支持的字符（${trimmedTag}）`)
  }
  const path = trimmedTag ? `releases/tags/${encodeURIComponent(trimmedTag)}` : 'releases/latest'
  // 元数据接口路径。
  const subject = trimmedTag ? `标签 ${trimmedTag} 对应的 Release` : '最新的 Release'
  // 出错时用于说明「找不到什么」的主语。
  const response = await requestGithub(`${config.apiBaseUrl}/repos/${config.repo}/${path}`, config, {
    accept: 'application/vnd.github+json',
    timeoutMs: METADATA_TIMEOUT_MS
  })
  // Release 元数据响应。
  if (!response.ok) throw await translateFailureResponse(response, config, subject)

  const payload = await response.json().catch(() => null) as Record<string, unknown> | null
  // 解析后的 Release JSON。
  if (!payload || typeof payload !== 'object') throw new GithubReleaseError(502, 'GitHub 返回了无法解析的 Release 数据')
  const assets = Array.isArray(payload.assets) ? payload.assets.map(describeAsset).filter((item): item is GithubReleaseAsset => Boolean(item)) : []
  // Release 上挂着的全部资产。
  return {
    tag: String(payload.tag_name || trimmedTag || ''),
    name: String(payload.name || ''),
    body: String(payload.body || ''),
    prerelease: Boolean(payload.prerelease),
    draft: Boolean(payload.draft),
    publishedAt: String(payload.published_at || payload.created_at || ''),
    assets
  }
}

/**
 * 打开一个 Release 资产。
 *
 * `follow` 为假（默认）时手动处理重定向，把 302 的目标原样交出去——这既是「不落盘」的关键
 * （字节流由 GitHub CDN 直接发给客户端），也顺手验证了令牌确实能取到这个资产。
 *
 * 手动处理而不是让 fetch 自己跟：签名 URL 那头不需要也不接受 Authorization 头，让 fetch
 * 跟过去就等于把令牌多送去一个主机一次（虽然 fetch 规范会在跨源时把它摘掉，但既然目标就是
 * 那条 URL 本身，跟过去只是白下载一遍）。
 *
 * `follow` 为真时跟到底并返回字节流，用于服务器转发模式和导入时算哈希。
 */
export async function openGithubAsset(assetId: number, config: GithubReleaseConfig, options?: { follow?: boolean }): Promise<GithubAssetHandle> {
  if (!Number.isInteger(assetId) || assetId <= 0) throw new GithubReleaseError(400, 'GitHub 资产 ID 无效')
  const follow = Boolean(options?.follow)
  // 是否直接跟到字节流。
  const response = await requestGithub(`${config.apiBaseUrl}/repos/${config.repo}/releases/assets/${assetId}`, config, {
    accept: 'application/octet-stream',
    redirect: follow ? 'follow' : 'manual',
    timeoutMs: ASSET_TIMEOUT_MS
  })
  // 资产下载响应。

  if (!follow && response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location') || ''
    // GitHub 给出的短期签名下载地址。
    await response.body?.cancel().catch(() => undefined)
    if (!/^https?:\/\//i.test(location)) {
      throw new GithubReleaseError(502, 'GitHub 没有返回可用的安装包下载地址')
    }
    return { kind: 'url', url: location }
  }

  if (!response.ok) throw await translateFailureResponse(response, config, `资产 ${assetId}`)
  if (!response.body) throw new GithubReleaseError(502, 'GitHub 返回的安装包内容为空')
  return {
    kind: 'body',
    // undici 的 web 流转成 Node 流，好接进 pipeline 与哈希计算。
    body: Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
    sizeBytes: Number(response.headers.get('content-length') || 0),
    contentType: response.headers.get('content-type') || 'application/octet-stream'
  }
}

/** 从资产元数据里解析出可信的 SHA-256，格式不符时返回空串。 */
export function parseAssetDigest(digest: string): string {
  const match = /^sha256:([a-f0-9]{64})$/i.exec(digest.trim())
  // `sha256:<hex>` 匹配结果。
  return match ? match[1].toLowerCase() : ''
}
