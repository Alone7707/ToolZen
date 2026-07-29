import express, { Express, Request, RequestHandler, Response } from 'express'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, normalize, sep } from 'node:path'

/**
 * 插件商店模块：
 * - 公开目录（官方种子 ∪ 已发布第三方插件）
 * - 第三方开发者提交/上传插件包/送审
 * - 管理员发布/驳回
 * - 插件包静态托管与下载计数
 *
 * 规格详见 docs/plugin-spec.md（v2）。
 */

/** 功能指令（对齐 uTools features[].cmds）：字符串关键字，或 regex / over / img 匹配对象。 */
export type StoreFeatureCmd =
  | string
  | { type: 'regex'; match: string; flags?: string }
  | { type: 'over'; minLength?: number; maxLength?: number }
  | { type: 'img' }

/** 商店插件功能点（cmds 声明该功能如何被主搜索触发）。 */
export type StoreFeatureItem = { name: string; description: string; code?: string; cmds?: StoreFeatureCmd[] }

/** 版本更新记录条目（商店详情“更新日志”展示）。 */
export type StoreChangelogEntry = { version: string; date?: string; notes: string }

/** 商店剪贴板识别规则。 */
export type StoreClipboardRule = {
  name: string
  pattern: string
  example: string
  action: string
  matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color' | 'image'
  regex?: string
  regexFlags?: string
}

/** 商店目录条目（对客户端公开的形态）。 */
export type StoreCatalogItem = {
  id: string
  name: string
  code: string
  description: string
  author: string
  version: string
  category: string
  downloads: string
  icon: string
  tone: string
  tags: string[]
  builtin?: boolean
  /** 官方插件：客户端默认安装，商店内不提供安装/卸载操作，仅可查看详情。 */
  official?: boolean
  runtime: 'vue' | 'builtin'
  features: StoreFeatureItem[]
  clipboardRules: StoreClipboardRule[]
  packageHint: string
  /** 远程 ESM 入口（安装后异步组件加载）；可能为相对路径，输出前会补全 origin。 */
  entryUrl?: string
  keywords?: string[]
  permissions?: string[]
  config?: Record<string, string | number | boolean>
  /** 插件主页 / 仓库地址（http(s)）。 */
  homepage?: string
  /** 截图 URL 列表（商店详情轮播）；相对路径输出前补全 origin。 */
  screenshots?: string[]
  /** 版本更新记录（新→旧）。 */
  changelog?: StoreChangelogEntry[]
  /** 支持的平台：win32 / darwin / linux（空表示全平台）。 */
  platform?: string[]
  /** 平均评分（0-5，一位小数）。 */
  rating?: number
  /** 评分人数。 */
  ratingCount?: number
  /** 数值下载量（downloads 为展示字符串）。 */
  downloadCount?: number
  /** 最近更新时间（ISO）。 */
  updatedAt?: string
  /** 首次发布时间（ISO）。 */
  publishedAt?: string
}

/** 开发者提交的商店插件记录（服务端内部形态）。 */
export type DevStorePluginRecord = StoreCatalogItem & {
  /** 最新版本的生命周期状态。 */
  status: 'draft' | 'submitted' | 'published' | 'rejected'
  authorUserId: number
  createdAt: string
  updatedAt: string
  /** 已发布到目录的版本；与 version 不同表示存在待审核的新版本。 */
  publishedVersion?: string
  /** 已发布版本对应的入口（相对路径）。 */
  publishedEntryUrl?: string
  /** 驳回原因。 */
  reviewNote?: string
}

/** 上传包内的单个文件。 */
type StorePackageFile = {
  path: string
  content: string
  encoding?: 'utf8' | 'base64'
}

/** 认证用户的最小形态（由宿主的 auth 中间件挂到 request.authUser）。 */
type AuthUser = { id: number }

/** 宿主注入的依赖。 */
export type StoreModuleOptions = {
  /** 统一成功响应。 */
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  /** JWT 认证中间件（校验通过后在 request 上挂 authUser）。 */
  requireAuthenticatedRequest: RequestHandler
  /** 服务端口（构造默认 origin 用）。 */
  port: number
}

/** 商店类目（客户端侧栏保持一致）。 */
export const STORE_CATEGORIES = ['开发工具', '效率办公', '媒体处理', '系统工具'] as const

/** 允许声明的权限。 */
export const STORE_PERMISSIONS = ['clipboard:read', 'clipboard:write', 'network:fetch'] as const

/** 支持声明的平台。 */
export const STORE_PLATFORMS = ['win32', 'darwin', 'linux'] as const

/** 商店排序方式。 */
export const STORE_SORTS = ['recommended', 'newest', 'hottest'] as const

/** 截图数量上限。 */
const SCREENSHOT_MAX_ITEMS = 6
/** 更新日志条目上限。 */
const CHANGELOG_MAX_ITEMS = 30

/** 剪贴板规则允许的匹配类型。 */
const CLIPBOARD_MATCH_TYPES = ['json', 'regex', 'url', 'timestamp', 'color', 'image'] as const

/** 插件包文件扩展名白名单。 */
const PACKAGE_FILE_EXTENSIONS = ['.js', '.mjs', '.json', '.css', '.md', '.svg', '.txt', '.png', '.jpg', '.jpeg', '.webp', '.gif'] as const

/** 单文件大小上限（解码后）。 */
const PACKAGE_FILE_MAX_BYTES = 512 * 1024
/** 包总大小上限（解码后）。 */
const PACKAGE_TOTAL_MAX_BYTES = 2 * 1024 * 1024
/** 包内文件数量上限。 */
const PACKAGE_MAX_FILES = 20
/** 包内路径深度上限。 */
const PACKAGE_MAX_DEPTH = 3

const storePluginsPath = join(process.cwd(), 'data', 'store-plugins.json')
// 开发者商店插件目录（draft / submitted / published / rejected）。
const storePackagesDir = join(process.cwd(), 'data', 'store-packages')
// 上传插件包落盘目录：<code>/<version>/**。
const storeAdminUserIds = String(process.env.STORE_ADMIN_USER_IDS || '')
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((item) => Number.isFinite(item) && item > 0)
// 可发布商店插件的管理员用户 ID 列表。
const isProductionEnvironment = process.env.NODE_ENV === 'production'
// 生产环境标记：决定未配置管理员时是拒绝（生产）还是放开（开发）。

if (isProductionEnvironment && !storeAdminUserIds.length) {
  console.warn('[store] 未配置 STORE_ADMIN_USER_IDS，生产环境下商店发布/审核接口将全部拒绝。')
}

/**
 * 读取开发者商店目录文件。
 */
function readDevStorePlugins(): DevStorePluginRecord[] {
  try {
    if (!existsSync(storePluginsPath)) return []
    const parsed = JSON.parse(readFileSync(storePluginsPath, 'utf8')) as { plugins?: DevStorePluginRecord[] } | DevStorePluginRecord[]
    // 原始文件内容。
    const list = Array.isArray(parsed) ? parsed : (parsed.plugins || [])
    // 插件列表。
    return list.filter((item) => item && typeof item === 'object' && item.code)
  } catch {
    return []
  }
}

/**
 * 写入开发者商店目录文件。
 */
function writeDevStorePlugins(plugins: DevStorePluginRecord[]): void {
  mkdirSync(dirname(storePluginsPath), { recursive: true })
  writeFileSync(storePluginsPath, JSON.stringify({ plugins }, null, 2), 'utf8')
}

/**
 * 是否为商店管理员。
 * 商店发布的插件会被其他用户的客户端当作远程 ESM 加载执行，等同于下发代码，
 * 因此生产环境必须显式配置 STORE_ADMIN_USER_IDS；未配置时一律拒绝，绝不放开给任意登录用户。
 */
function isStoreAdmin(user: AuthUser): boolean {
  if (storeAdminUserIds.includes(user.id)) return true
  // 仅本地开发便利：未配置管理员且非生产环境时，允许任意已登录用户发布。
  return storeAdminUserIds.length === 0 && !isProductionEnvironment
}

/**
 * 从请求解析当前认证用户（由 requireAuthenticatedRequest 挂载）。
 */
function getAuthUser(request: Request): AuthUser | null {
  const user = (request as Request & { authUser?: AuthUser }).authUser
  return user && Number.isFinite(user.id) ? user : null
}

/**
 * 请求的绝对 origin（用于把相对 entryUrl 补全为可 import 的绝对地址）。
 */
function requestOrigin(request: Request, port: number): string {
  const protocol = request.protocol || 'http'
  const host = request.get('host') || `localhost:${port}`
  return `${protocol}://${host}`
}

/**
 * 相对 entryUrl 补全为绝对地址；已是 http(s) 则原样返回。
 */
function resolveEntryUrl(entryUrl: string | undefined, origin: string): string | undefined {
  const value = String(entryUrl || '').trim()
  if (!value) return undefined
  if (/^https?:\/\//i.test(value)) return value
  return origin + (value.startsWith('/') ? value : '/' + value)
}

/**
 * 媒体（截图/图标）地址补全：data: 与 http(s) 原样返回，其余按站内相对路径补全 origin。
 */
function resolveMediaUrl(value: string | undefined, origin: string): string | undefined {
  const trimmed = String(value || '').trim()
  if (!trimmed) return undefined
  if (/^data:/i.test(trimmed) || /^https?:\/\//i.test(trimmed)) return trimmed
  return origin + (trimmed.startsWith('/') ? trimmed : '/' + trimmed)
}

/** 补全一组媒体地址并过滤空值。 */
function resolveMediaList(list: string[] | undefined, origin: string): string[] {
  return (list || []).map((url) => resolveMediaUrl(url, origin)).filter(Boolean) as string[]
}

/** tone → 主色（截图占位图与卡片一致）。 */
const TONE_HEX: Record<string, string> = {
  sky: '#38bdf8',
  violet: '#8b5cf6',
  rose: '#fb7185',
  amber: '#f59e0b',
  emerald: '#10b981',
  cyan: '#22d3ee',
  slate: '#64748b'
}

/**
 * 生成插件截图占位图（内联 SVG data URL），官方种子用；第三方可在 manifest 提供真实截图 URL。
 */
function shot(tone: string, title: string, caption: string): string {
  const accent = TONE_HEX[tone] || TONE_HEX.slate
  // 截图主色。
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><rect width="480" height="300" fill="#0f172a"/><rect x="24" y="24" width="432" height="252" rx="14" fill="#f8fafc"/><rect x="24" y="24" width="432" height="46" rx="14" fill="${accent}"/><rect x="24" y="56" width="432" height="14" fill="${accent}"/><circle cx="48" cy="47" r="6" fill="#ffffff" opacity="0.85"/><circle cx="70" cy="47" r="6" fill="#ffffff" opacity="0.6"/><circle cx="92" cy="47" r="6" fill="#ffffff" opacity="0.4"/><text x="240" y="53" font-family="Segoe UI,Arial" font-size="18" font-weight="700" fill="#ffffff" text-anchor="middle">${title}</text><rect x="48" y="98" width="384" height="20" rx="6" fill="#e2e8f0"/><rect x="48" y="132" width="300" height="16" rx="6" fill="#eef2f7"/><rect x="48" y="160" width="340" height="16" rx="6" fill="#eef2f7"/><rect x="48" y="188" width="220" height="16" rx="6" fill="#eef2f7"/><rect x="48" y="230" width="128" height="30" rx="8" fill="${accent}"/><text x="240" y="285" font-family="Segoe UI,Arial" font-size="13" fill="#94a3b8" text-anchor="middle">${caption}</text></svg>`
  // 占位截图 SVG。
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

/** 校验错误（聚合多条信息，返回 400）。 */
export class StoreValidationError extends Error {
  constructor(public issues: string[]) {
    super(issues.join('；'))
    this.name = 'StoreValidationError'
  }
}

/**
 * 读取字符串字段并限长。
 */
function readString(value: unknown, fallback = ''): string {
  return (value == null ? fallback : String(value)).trim()
}

/**
 * 校验并规范化 manifest（三方插件规格 v2 的唯一事实来源）。
 * 校验失败抛出 StoreValidationError。
 */
export function validateStoreManifest(raw: unknown): {
  code: string
  name: string
  version: string
  description: string
  author: string
  entry: string
  runtime: 'vue'
  category: string
  keywords: string[]
  tags: string[]
  icon: string
  permissions: string[]
  features: StoreFeatureItem[]
  clipboardRules: StoreClipboardRule[]
  config: Record<string, string | number | boolean>
  homepage: string
  screenshots: string[]
  changelog: StoreChangelogEntry[]
  platform: string[]
} {
  const issues: string[] = []
  // 校验问题列表。
  const manifest = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  // manifest 对象。

  const code = readString(manifest.code)
  if (!/^[a-z][a-z0-9_]{1,49}$/.test(code)) issues.push('code 须为 2-50 位 snake_case 小写（字母开头），如 color_picker')

  const name = readString(manifest.name)
  if (!name || name.length > 50) issues.push('name 必填且不超过 50 字符')

  const version = readString(manifest.version)
  if (!/^\d+\.\d+\.\d+$/.test(version)) issues.push('version 须为 semver 三段式，如 1.0.0')

  const description = readString(manifest.description)
  if (!description || description.length > 500) issues.push('description 必填且不超过 500 字符')

  const author = readString(manifest.author)
  if (!author || author.length > 50) issues.push('author 必填且不超过 50 字符')

  const entry = readString(manifest.entry, 'index.js').replace(/^\.\//, '')
  if (!/^[A-Za-z0-9_\-][A-Za-z0-9_\-/.]*\.(js|mjs)$/.test(entry) || entry.includes('..')) {
    issues.push('entry 须为包内相对路径的 .js/.mjs 文件，如 index.js')
  }

  const runtime = readString(manifest.runtime, 'vue')
  if (runtime !== 'vue') issues.push('runtime 当前仅支持 "vue"')

  const category = readString(manifest.category, STORE_CATEGORIES[0])
  if (!(STORE_CATEGORIES as readonly string[]).includes(category)) {
    issues.push('category 须为：' + STORE_CATEGORIES.join(' / '))
  }

  const readStringList = (value: unknown, field: string, maxItems: number, maxLength: number): string[] => {
    if (value == null) return []
    if (!Array.isArray(value)) {
      issues.push(`${field} 须为字符串数组`)
      return []
    }
    const list = value.map((item) => readString(item)).filter(Boolean)
    if (list.length > maxItems) issues.push(`${field} 最多 ${maxItems} 项`)
    if (list.some((item) => item.length > maxLength)) issues.push(`${field} 单项不超过 ${maxLength} 字符`)
    return list.slice(0, maxItems)
  }

  const keywords = readStringList(manifest.keywords, 'keywords', 10, 30)
  const tags = readStringList(manifest.tags, 'tags', 10, 30)

  const icon = readString(manifest.icon, '◆')
  if (/^https?:\/\//i.test(icon) ? icon.length > 300 : icon.length > 8) {
    issues.push('icon 须为不超过 8 字符的字符图标，或不超过 300 字符的 http(s) URL')
  }

  const permissions = readStringList(manifest.permissions, 'permissions', STORE_PERMISSIONS.length, 40)
  for (const permission of permissions) {
    if (!(STORE_PERMISSIONS as readonly string[]).includes(permission)) {
      issues.push(`未知权限 "${permission}"，可选：${STORE_PERMISSIONS.join(' / ')}`)
    }
  }

  const featuresRaw = manifest.features
  const features: StoreFeatureItem[] = []
  /** 校验并规范化单个功能的 cmds 列表。 */
  const readFeatureCmds = (value: unknown, featureLabel: string): StoreFeatureCmd[] | undefined => {
    if (value == null) return undefined
    if (!Array.isArray(value)) {
      issues.push(`${featureLabel}.cmds 须为数组（字符串关键字或 { type } 对象）`)
      return undefined
    }
    if (value.length > 12) issues.push(`${featureLabel}.cmds 最多 12 条`)
    const cmds: StoreFeatureCmd[] = []
    for (const cmd of value.slice(0, 12)) {
      if (typeof cmd === 'string') {
        const text = cmd.trim()
        // 关键字指令。
        if (!text || text.length > 30) {
          issues.push(`${featureLabel}.cmds 关键字须为 1-30 字符`)
          continue
        }
        cmds.push(text)
        continue
      }
      const shape = (cmd && typeof cmd === 'object' ? cmd : {}) as Record<string, unknown>
      // 对象指令。
      const cmdType = readString(shape.type)
      if (cmdType === 'regex') {
        const match = readString(shape.match)
        // 正则指令内容。
        if (!match || match.length > 300) {
          issues.push(`${featureLabel}.cmds regex 指令的 match 必填且不超过 300 字符`)
          continue
        }
        const flags = readString(shape.flags) || undefined
        try {
          void new RegExp(match, flags || 'i')
        } catch {
          issues.push(`${featureLabel}.cmds 正则无法编译：${match}`)
          continue
        }
        cmds.push({ type: 'regex', match, flags })
        continue
      }
      if (cmdType === 'over') {
        const minLength = Number(shape.minLength)
        const maxLength = Number(shape.maxLength)
        cmds.push({
          type: 'over',
          minLength: Number.isFinite(minLength) && minLength > 0 ? Math.floor(minLength) : undefined,
          maxLength: Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : undefined
        })
        continue
      }
      if (cmdType === 'img') {
        cmds.push({ type: 'img' })
        continue
      }
      issues.push(`${featureLabel}.cmds 指令 type 须为 regex / over / img，或直接使用字符串关键字`)
    }
    return cmds.length ? cmds : undefined
  }
  if (featuresRaw != null) {
    if (!Array.isArray(featuresRaw)) {
      issues.push('features 须为 { name, description, code?, cmds? } 数组')
    } else {
      if (featuresRaw.length > 12) issues.push('features 最多 12 项')
      for (const [featureIndex, item] of featuresRaw.slice(0, 12).entries()) {
        const featureName = readString((item as Record<string, unknown>)?.name)
        const featureDescription = readString((item as Record<string, unknown>)?.description)
        if (!featureName || featureName.length > 30) issues.push('features[].name 必填且不超过 30 字符')
        if (featureDescription.length > 100) issues.push('features[].description 不超过 100 字符')
        const featureCode = readString((item as Record<string, unknown>)?.code)
        // 功能编码（onPluginEnter 回传，可省略）。
        if (featureCode && !/^[a-z][a-z0-9_\-]{0,29}$/i.test(featureCode)) {
          issues.push('features[].code 须为 1-30 位字母开头的字母/数字/_/-')
        }
        const cmds = readFeatureCmds((item as Record<string, unknown>)?.cmds, `features[${featureIndex}]`)
        // 功能触发指令。
        features.push({ name: featureName || '功能', description: featureDescription, code: featureCode || undefined, cmds })
      }
    }
  }

  const rulesRaw = manifest.clipboardRules
  const clipboardRules: StoreClipboardRule[] = []
  if (rulesRaw != null) {
    if (!Array.isArray(rulesRaw)) {
      issues.push('clipboardRules 须为数组（无规则可省略或传 []）')
    } else {
      if (rulesRaw.length > 8) issues.push('clipboardRules 最多 8 条')
      for (const item of rulesRaw.slice(0, 8)) {
        const rule = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        const matchType = rule.matchType == null ? undefined : readString(rule.matchType)
        if (matchType && !(CLIPBOARD_MATCH_TYPES as readonly string[]).includes(matchType)) {
          issues.push(`clipboardRules[].matchType 须为：${CLIPBOARD_MATCH_TYPES.join(' / ')}`)
        }
        const regex = rule.regex == null ? undefined : String(rule.regex)
        const regexFlags = rule.regexFlags == null ? undefined : String(rule.regexFlags)
        if (matchType === 'regex') {
          if (!regex || regex.length > 300) {
            issues.push('matchType=regex 时 regex 必填且不超过 300 字符')
          } else {
            try {
              void new RegExp(regex, regexFlags || 'i')
            } catch {
              issues.push(`clipboardRules 正则无法编译：${regex}`)
            }
          }
        }
        clipboardRules.push({
          name: readString(rule.name, '规则').slice(0, 30),
          pattern: readString(rule.pattern).slice(0, 200),
          example: readString(rule.example).slice(0, 200),
          action: readString(rule.action).slice(0, 200),
          matchType: matchType as StoreClipboardRule['matchType'],
          regex,
          regexFlags
        })
      }
    }
  }

  const configRaw = manifest.config
  const config: Record<string, string | number | boolean> = {}
  if (configRaw != null) {
    if (typeof configRaw !== 'object' || Array.isArray(configRaw)) {
      issues.push('config 须为键值对象，值为 string/number/boolean')
    } else {
      const entries = Object.entries(configRaw as Record<string, unknown>)
      if (entries.length > 20) issues.push('config 最多 20 个键')
      for (const [key, value] of entries.slice(0, 20)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          config[key] = value
        } else {
          issues.push(`config.${key} 的值须为 string/number/boolean`)
        }
      }
    }
  }

  const homepage = readString(manifest.homepage)
  if (homepage && (!/^https?:\/\//i.test(homepage) || homepage.length > 300)) {
    issues.push('homepage 须为 http(s) 地址且不超过 300 字符')
  }

  const platform = readStringList(manifest.platform, 'platform', STORE_PLATFORMS.length, 10)
  for (const item of platform) {
    if (!(STORE_PLATFORMS as readonly string[]).includes(item)) {
      issues.push(`未知平台 "${item}"，可选：${STORE_PLATFORMS.join(' / ')}`)
    }
  }

  const screenshotsRaw = manifest.screenshots
  const screenshots: string[] = []
  if (screenshotsRaw != null) {
    if (!Array.isArray(screenshotsRaw)) {
      issues.push('screenshots 须为字符串 URL 数组')
    } else {
      if (screenshotsRaw.length > SCREENSHOT_MAX_ITEMS) issues.push(`screenshots 最多 ${SCREENSHOT_MAX_ITEMS} 张`)
      for (const item of screenshotsRaw.slice(0, SCREENSHOT_MAX_ITEMS)) {
        const url = readString(item)
        // 单张截图 URL。
        if (!url) continue
        const relativeOk = /^[A-Za-z0-9_\-][A-Za-z0-9_\-/.]*$/.test(url) && !url.includes('..')
        // 包内相对图片路径（上传时补全站内地址）。
        if (!/^https?:\/\//i.test(url) && !url.startsWith('/') && !relativeOk) {
          issues.push('screenshots 项须为 http(s) 地址、以 / 开头的站内路径，或包内相对图片路径')
          continue
        }
        if (url.length > 500) {
          issues.push('screenshots 单项 URL 不超过 500 字符')
          continue
        }
        screenshots.push(url)
      }
    }
  }

  const changelogRaw = manifest.changelog
  const changelog: StoreChangelogEntry[] = []
  if (changelogRaw != null) {
    if (!Array.isArray(changelogRaw)) {
      issues.push('changelog 须为 { version, date?, notes } 数组')
    } else {
      if (changelogRaw.length > CHANGELOG_MAX_ITEMS) issues.push(`changelog 最多 ${CHANGELOG_MAX_ITEMS} 条`)
      for (const item of changelogRaw.slice(0, CHANGELOG_MAX_ITEMS)) {
        const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        // 单条更新记录。
        const entryVersion = readString(entry.version)
        const notes = readString(entry.notes)
        if (!/^\d+\.\d+\.\d+$/.test(entryVersion)) {
          issues.push('changelog[].version 须为 semver 三段式')
          continue
        }
        if (notes.length > 500) {
          issues.push('changelog[].notes 不超过 500 字符')
          continue
        }
        changelog.push({ version: entryVersion, date: readString(entry.date).slice(0, 30) || undefined, notes })
      }
    }
  }

  if (issues.length) throw new StoreValidationError(issues)
  return { code, name, version, description, author, entry, runtime: 'vue', category, keywords, tags, icon, permissions, features, clipboardRules, config, homepage, screenshots, changelog, platform }
}

/**
 * 校验包内文件列表（路径安全、扩展名白名单、大小限制），返回解码后的文件。
 */
function validatePackageFiles(raw: unknown): Array<{ path: string; data: Buffer }> {
  const issues: string[] = []
  // 校验问题。
  if (!Array.isArray(raw) || raw.length === 0) throw new StoreValidationError(['files 须为非空数组'])
  if (raw.length > PACKAGE_MAX_FILES) issues.push(`包内文件最多 ${PACKAGE_MAX_FILES} 个`)
  const seen = new Set<string>()
  // 已出现路径（查重）。
  const files: Array<{ path: string; data: Buffer }> = []
  let totalBytes = 0
  // 解码后总字节数。
  for (const item of (raw as StorePackageFile[]).slice(0, PACKAGE_MAX_FILES)) {
    const filePath = readString(item?.path).replace(/^\.\//, '')
    // 包内相对路径。
    if (!/^[A-Za-z0-9_\-][A-Za-z0-9_\-/.]*$/.test(filePath) || filePath.includes('..') || filePath.startsWith('/')) {
      issues.push(`非法文件路径：${filePath || '(空)'}`)
      continue
    }
    if (filePath.split('/').length > PACKAGE_MAX_DEPTH) {
      issues.push(`路径层级超限（最多 ${PACKAGE_MAX_DEPTH} 层）：${filePath}`)
      continue
    }
    const extension = extname(filePath).toLowerCase()
    // 扩展名。
    if (!(PACKAGE_FILE_EXTENSIONS as readonly string[]).includes(extension)) {
      issues.push(`不允许的文件类型 ${extension || '(无扩展名)'}：${filePath}（白名单：${PACKAGE_FILE_EXTENSIONS.join(' ')}）`)
      continue
    }
    if (seen.has(filePath)) {
      issues.push(`重复文件路径：${filePath}`)
      continue
    }
    seen.add(filePath)
    if (typeof item?.content !== 'string') {
      issues.push(`文件内容缺失：${filePath}`)
      continue
    }
    const encoding = item.encoding === 'base64' ? 'base64' : 'utf8'
    // 内容编码。
    const data = Buffer.from(item.content, encoding)
    // 解码后内容。
    if (data.byteLength > PACKAGE_FILE_MAX_BYTES) {
      issues.push(`单文件超过 ${Math.floor(PACKAGE_FILE_MAX_BYTES / 1024)} KB：${filePath}`)
      continue
    }
    totalBytes += data.byteLength
    files.push({ path: filePath, data })
  }
  if (totalBytes > PACKAGE_TOTAL_MAX_BYTES) issues.push(`包总大小超过 ${Math.floor(PACKAGE_TOTAL_MAX_BYTES / 1024)} KB`)
  if (issues.length) throw new StoreValidationError(issues)
  return files
}

/**
 * 官方商店种子目录（entryUrl 为相对路径，输出时补全 origin）。
 */
function getStoreCatalogSeed(): StoreCatalogItem[] {
  return [
    {
      id: 'store-encoding',
      homepage: 'https://github.com/atoolbox/plugins',
      platform: ['win32', 'darwin', 'linux'],
      rating: 4.8,
      ratingCount: 326,
      downloadCount: 0,
      publishedAt: '2024-11-01T08:00:00.000Z',
      updatedAt: '2025-05-12T08:00:00.000Z',
      screenshots: [shot('sky', '编码助手', 'Base64 / URL / Unicode / Hash'), shot('sky', '进制转换', '二进制 / 八进制 / 十六进制')],
      changelog: [{ version: '1.0.0', date: '2024-11-01', notes: '首个版本：编解码与转换工具合集。' }],
      name: '编码助手',
      code: 'encoding_assistant',
      description: 'Base64 / URL / Unicode / Hash 等常用编解码与转换工具合集。唤出时可按剪贴板内容自动匹配解码类操作。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '开发工具',
      downloads: '内置',
      icon: '<>',
      tone: 'sky',
      tags: ['开发', '编码', '官方'],
      builtin: true,
      official: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
      keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'],
      features: [
        { name: '日期时间转换', description: '秒/毫秒时间戳与日期时间互转' },
        { name: 'UUID / GUID 生成', description: '一键生成标准唯一标识' },
        { name: 'Hash 摘要', description: 'MD5 / SHA1 / SHA224 / SHA256 / SHA384 / SHA512' },
        { name: 'Base64 编解码', description: 'UTF-8 文本与 Base64 互转' },
        { name: 'URL 编解码', description: 'URI 组件编码与还原' },
        { name: 'Unicode 编解码', description: '\\uXXXX 转义与还原' },
        { name: '进制转换', description: '二进制 / 八进制 / 十进制 / 十六进制' },
        { name: 'HTML 实体编解码', description: '常见实体与文本互转' }
      ],
      clipboardRules: [
        { name: 'Unicode 转义', pattern: '包含 \\uXXXX 形式的转义序列', example: '\\u4e2d\\u6587', action: '填入搜索框，提示 Unicode 解码' },
        { name: 'HTML 实体', pattern: '包含 &#...; 或 &amp; / &lt; / &gt; 等实体', example: '&lt;div&gt;hello&lt;/div&gt;', action: '填入搜索框，提示 HTML 实体解码' },
        { name: 'URL 编码', pattern: '包含 %XX 百分号编码', example: '%E4%B8%AD%E6%96%87', action: '填入搜索框，提示 URL 解码' },
        { name: 'Base64', pattern: '长度 ≥ 8 且为 4 的倍数的 Base64 文本', example: 'aGVsbG8=', action: '填入搜索框，提示 Base64 解码' }
      ]
    },
    {
      id: 'store-json',
      homepage: 'https://github.com/atoolbox/plugins',
      platform: ['win32', 'darwin', 'linux'],
      rating: 4.9,
      ratingCount: 512,
      downloadCount: 1840,
      publishedAt: '2024-12-05T08:00:00.000Z',
      updatedAt: '2025-06-20T08:00:00.000Z',
      screenshots: [shot('violet', 'JSON 美化', '缩进格式化 / 压缩'), shot('violet', 'URL Params', '参数串转 JSON')],
      changelog: [
        { version: '1.1.0', date: '2025-06-20', notes: '新增 URL Params 转 JSON，支持重复参数数组。' },
        { version: '1.0.0', date: '2024-12-05', notes: '首个版本：JSON 美化 / 压缩 / 校验。' }
      ],
      name: 'JSON',
      code: 'json_toolbox',
      description: '官方远程 Vue 插件：支持 JSON 美化、压缩、校验及 URL Params 转换。',
      author: 'AToolBox Official',
      version: '1.1.0',
      category: '开发工具',
      downloads: '官方',
      icon: '{}',
      tone: 'violet',
      tags: ['JSON', 'URL Params', '官方'],
      official: true,
      runtime: 'vue',
      packageHint: '官方远程 Vue ESM · 异步组件安装',
      entryUrl: '/plugins/demo-json-toolbox/index.js',
      keywords: ['json', 'format', 'pretty', 'compress', 'url params', 'query string', 'JSON', '参数转换'],
      permissions: ['clipboard:write'],
      features: [
        { name: '粘贴自动格式化', description: '粘贴到输入框时自动美化后填入' },
        { name: 'JSON 美化', description: '缩进格式化，便于阅读', code: 'json_pretty', cmds: ['json', 'pretty', '格式化'] },
        { name: 'JSON 压缩', description: '去除空白，减小体积', code: 'json_minify', cmds: ['minify', '压缩'] },
        { name: '语法校验', description: '显示解析错误信息' },
        { name: 'URL Params 转 JSON', description: '支持完整 URL、查询串与重复参数数组', code: 'url_params', cmds: ['urlparams', '参数转换'] }
      ],
      clipboardRules: [
        {
          name: 'JSON 对象/数组',
          pattern: '以 { 或 [ 开头，且可被 JSON.parse 解析',
          example: '{"id":1,"name":"demo"}',
          action: '唤出后填入搜索并提示打开 JSON',
          matchType: 'json'
        },
        {
          name: 'URL Params',
          pattern: '完整 URL 查询参数，或 key=value&key2=value2 参数串',
          example: 'https://example.com?id=1&tag=a&tag=b',
          action: '唤出后填入并提示打开 JSON 转换',
          matchType: 'regex',
          regex: '^(?:https?:\\/\\/[^\\s]+\\?[^\\s#]+(?:#[^\\s]*)?|\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*)$',
          regexFlags: 'i'
        }
      ]
    },
    {
      id: 'store-color-picker',
      homepage: 'https://github.com/atoolbox/plugins',
      platform: ['win32', 'darwin', 'linux'],
      rating: 4.7,
      ratingCount: 288,
      downloadCount: 1520,
      publishedAt: '2025-01-10T08:00:00.000Z',
      updatedAt: '2025-06-01T08:00:00.000Z',
      screenshots: [shot('rose', '全屏取色', '可取任意窗口颜色'), shot('rose', '自动复制', '取色完成复制 HEX')],
      changelog: [
        { version: '1.1.0', date: '2025-06-01', notes: '取色完成自动复制 HEX 到剪贴板。' },
        { version: '1.0.0', date: '2025-01-10', notes: '首个版本：打开即全屏取色。' }
      ],
      name: '取色器',
      code: 'color_picker',
      description: '官方远程 Vue 插件：打开即全屏取色，取色完成自动复制 HEX 色值。',
      author: 'AToolBox Official',
      version: '1.1.0',
      category: '开发工具',
      downloads: '官方',
      icon: '🎨',
      tone: 'rose',
      tags: ['取色', '官方'],
      official: true,
      runtime: 'vue',
      packageHint: '官方远程 Vue ESM · 异步组件安装',
      entryUrl: '/plugins/demo-color-picker/index.js',
      keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '拾色'],
      permissions: ['clipboard:write'],
      features: [
        { name: '全屏取色', description: '打开插件直接开始屏幕取色，可取任意窗口颜色', code: 'pick_color', cmds: ['取色', 'color', 'cp'] },
        { name: '自动复制', description: '取色完成自动复制 HEX 到剪贴板' }
      ],
      clipboardRules: []
    },
    {
      id: 'store-float-image',
      homepage: 'https://github.com/atoolbox/plugins',
      platform: ['win32', 'darwin'],
      rating: 4.6,
      ratingCount: 174,
      downloadCount: 980,
      publishedAt: '2025-02-14T08:00:00.000Z',
      updatedAt: '2025-04-18T08:00:00.000Z',
      screenshots: [shot('amber', '悬浮贴图', '图片置顶显示'), shot('amber', '拖动缩放', '滚轮缩放 / Esc 关闭')],
      changelog: [{ version: '1.0.0', date: '2025-02-14', notes: '首个版本：剪贴板图片悬浮贴图。' }],
      name: '悬浮图片',
      code: 'float_image',
      description: '官方远程 Vue 插件：把剪贴板或粘贴的图片悬浮在屏幕最上层，可拖动、滚轮缩放，Esc 关闭。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '效率办公',
      downloads: '官方',
      icon: '🖼️',
      tone: 'amber',
      tags: ['贴图', '官方'],
      official: true,
      runtime: 'vue',
      packageHint: '官方远程 Vue ESM · 异步组件安装',
      entryUrl: '/plugins/demo-float-image/index.js',
      keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'],
      permissions: ['clipboard:read'],
      features: [
        { name: '置顶悬浮', description: '图片悬浮在所有窗口之上，不被遮挡', code: 'pin_image', cmds: ['贴图', 'pin', { type: 'img' }] },
        { name: '拖动缩放', description: '鼠标拖动移动位置，滚轮或 +/- 键缩放' },
        { name: '剪贴板识别', description: '唤出主窗口自动识别剪贴板图片，或直接粘贴到输入框' },
        { name: 'Esc 关闭', description: '焦点在悬浮图片上按 Esc 即可关闭' }
      ],
      clipboardRules: [
        {
          name: '剪贴板图片',
          pattern: '剪贴板中的图片内容（截图 / 复制的图片）',
          example: '截图后唤出主窗口',
          action: '悬浮显示图片',
          matchType: 'image'
        }
      ]
    }
  ]
}

/**
 * 开发者记录转公开目录项：仅暴露已发布版本；未发布返回 null。
 */
function toPublicCatalogItem(record: DevStorePluginRecord, origin: string): StoreCatalogItem | null {
  if (!record.publishedVersion) return null
  const { status: _s, authorUserId: _a, createdAt: _c, reviewNote: _r, publishedVersion, publishedEntryUrl, ...catalog } = record
  // 去除内部字段后的目录项。
  return {
    ...catalog,
    version: publishedVersion,
    entryUrl: resolveEntryUrl(publishedEntryUrl || record.entryUrl, origin),
    screenshots: resolveMediaList(record.screenshots, origin),
    downloads: String(record.downloadCount || 0),
    downloadCount: record.downloadCount || 0,
    updatedAt: record.updatedAt,
    publishedAt: record.publishedAt || record.updatedAt
  }
}

/**
 * 合并官方种子与已发布开发者插件（同 code 以 published 覆盖种子），entryUrl 已补全 origin。
 */
function getMergedStoreCatalog(request: Request, port: number): StoreCatalogItem[] {
  const origin = requestOrigin(request, port)
  // 请求源。
  const map = new Map<string, StoreCatalogItem>()
  // code → 目录项。
  for (const item of getStoreCatalogSeed()) {
    map.set(item.code, {
      ...item,
      entryUrl: resolveEntryUrl(item.entryUrl, origin),
      screenshots: resolveMediaList(item.screenshots, origin)
    })
  }
  for (const record of readDevStorePlugins()) {
    const item = toPublicCatalogItem(record, origin)
    // 公开目录项。
    if (item) map.set(item.code, item)
  }
  return Array.from(map.values())
}

/**
 * 商店目录排序：recommended（官方优先 + 评分/下载量）/ newest（更新时间）/ hottest（下载量）。
 */
function sortStoreCatalog(items: StoreCatalogItem[], sort: string): StoreCatalogItem[] {
  const list = [...items]
  // 排序副本。
  if (sort === 'newest') {
    return list.sort((a, b) => String(b.updatedAt || b.publishedAt || '').localeCompare(String(a.updatedAt || a.publishedAt || '')))
  }
  if (sort === 'hottest') {
    return list.sort((a, b) => (b.downloadCount || 0) - (a.downloadCount || 0))
  }
  const officialScore = (item: StoreCatalogItem): number => (item.builtin || /official/i.test(item.author) ? 1 : 0)
  // 官方优先权重。
  return list.sort((a, b) => {
    if (officialScore(a) !== officialScore(b)) return officialScore(b) - officialScore(a)
    return (b.rating || 0) * 1000 + (b.downloadCount || 0) - ((a.rating || 0) * 1000 + (a.downloadCount || 0))
  })
}

/**
 * 规范化开发者提交的商店插件元数据载荷（POST /api/dev/plugins）。
 * 与 validateStoreManifest 共用字段规则；entryUrl 允许外链 http(s) 或站内相对路径。
 */
function normalizeDevStorePayload(body: Record<string, unknown>, existing?: DevStorePluginRecord): Omit<DevStorePluginRecord, 'status' | 'authorUserId' | 'createdAt' | 'updatedAt'> {
  const manifest = validateStoreManifest({
    code: body.code ?? existing?.code,
    name: body.name ?? existing?.name,
    version: body.version ?? existing?.version ?? '1.0.0',
    description: body.description ?? existing?.description,
    author: body.author ?? existing?.author,
    entry: 'index.js',
    runtime: 'vue',
    category: body.category ?? existing?.category,
    keywords: body.keywords ?? existing?.keywords,
    tags: body.tags ?? existing?.tags,
    icon: body.icon ?? existing?.icon,
    permissions: body.permissions ?? existing?.permissions,
    features: body.features ?? existing?.features,
    clipboardRules: body.clipboardRules ?? existing?.clipboardRules,
    config: body.config ?? existing?.config,
    homepage: body.homepage ?? existing?.homepage,
    screenshots: body.screenshots ?? existing?.screenshots,
    changelog: body.changelog ?? existing?.changelog,
    platform: body.platform ?? existing?.platform
  })
  // 复用 manifest 校验的公共字段。
  let entryUrl = readString(body.entryUrl ?? existing?.entryUrl)
  // 远程入口（可为空，待上传包后回填）。
  if (entryUrl && !/^https?:\/\//i.test(entryUrl) && !entryUrl.startsWith('/')) {
    throw new StoreValidationError(['entryUrl 须为 http(s) 地址或以 / 开头的站内路径'])
  }
  return {
    id: existing?.id || `dev-${manifest.code}`,
    name: manifest.name,
    code: manifest.code,
    description: manifest.description,
    author: manifest.author,
    version: manifest.version,
    category: manifest.category,
    downloads: String(existing?.downloadCount || 0),
    icon: manifest.icon,
    tone: readString(body.tone ?? existing?.tone, 'slate').slice(0, 20),
    tags: manifest.tags,
    runtime: 'vue',
    features: manifest.features,
    clipboardRules: manifest.clipboardRules,
    packageHint: readString(body.packageHint ?? existing?.packageHint, '第三方远程 Vue ESM').slice(0, 100),
    entryUrl: entryUrl || undefined,
    keywords: manifest.keywords.length ? manifest.keywords : [manifest.code],
    permissions: manifest.permissions,
    config: Object.keys(manifest.config).length ? manifest.config : existing?.config,
    homepage: manifest.homepage || existing?.homepage,
    screenshots: manifest.screenshots.length ? manifest.screenshots : existing?.screenshots,
    changelog: manifest.changelog.length ? manifest.changelog : existing?.changelog,
    platform: manifest.platform.length ? manifest.platform : existing?.platform,
    rating: existing?.rating,
    ratingCount: existing?.ratingCount,
    publishedAt: existing?.publishedAt,
    publishedVersion: existing?.publishedVersion,
    publishedEntryUrl: existing?.publishedEntryUrl,
    downloadCount: existing?.downloadCount || 0
  }
}

/**
 * 统一错误响应。
 */
function sendStoreError(response: Response, error: unknown, fallback: string): void {
  const status = error instanceof StoreValidationError ? 400 : 500
  // HTTP 状态。
  const message = error instanceof Error ? error.message : fallback
  response.status(status).json({ code: status, message, data: error instanceof StoreValidationError ? error.issues : null })
}

/**
 * 查找记录并校验操作权限（作者本人或管理员）。
 */
function findOwnedRecord(code: string, user: AuthUser): { all: DevStorePluginRecord[]; record: DevStorePluginRecord } {
  const all = readDevStorePlugins()
  // 全部记录。
  const record = all.find((item) => item.code === code)
  // 目标记录。
  if (!record) throw new StoreValidationError(['未找到该开发者插件'])
  if (record.authorUserId !== user.id && !isStoreAdmin(user)) throw new StoreValidationError(['无权操作该插件'])
  return { all, record }
}

/**
 * 注册插件商店相关路由与静态资源。
 */
export function registerStoreRoutes(app: Express, options: StoreModuleOptions): void {
  const { ok, requireAuthenticatedRequest, port } = options
  // 宿主依赖。

  /** 上传插件包静态托管（.js/.mjs 显式按 ES 模块 MIME 下发）。 */
  app.use('/store-packages', express.static(storePackagesDir, {
    setHeaders: (response, filePath) => {
      const extension = extname(filePath).toLowerCase()
      // 文件扩展名。
      if (extension === '.js' || extension === '.mjs') {
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      }
    }
  }))

  /** 商店目录列表（公开，无需登录）：官方种子 ∪ 已发布第三方插件。 */
  app.get('/api/store/plugins', (request, response) => {
    const keyword = String(request.query.keyword || '').trim().toLowerCase()
    // 搜索词。
    const category = String(request.query.category || '').trim()
    // 分类过滤。
    const sort = String(request.query.sort || 'recommended').trim()
    // 排序方式。
    let items = getMergedStoreCatalog(request, port)
    // 合并后的目录。
    if (category && category !== '全部' && category !== '已安装') {
      items = items.filter((item) => item.category === category)
    }
    if (keyword) {
      items = items.filter((item) => [item.name, item.description, item.author, item.code, item.packageHint, ...(item.tags || []), ...(item.keywords || [])].join(' ').toLowerCase().includes(keyword))
    }
    response.json(ok(sortStoreCatalog(items, sort)))
  })

  /** 商店插件详情（公开）。 */
  app.get('/api/store/plugins/:code', (request, response) => {
    const code = String(request.params.code || '').trim()
    // 插件编码。
    const item = getMergedStoreCatalog(request, port).find((entry) => entry.code === code)
    // 目录项。
    if (!item) {
      response.status(404).json({ code: 404, message: 'Store plugin not found', data: null })
      return
    }
    response.json(ok(item))
  })

  /** 下载计数上报（公开；种子插件为 no-op）。 */
  app.post('/api/store/plugins/:code/download', (request, response) => {
    const code = String(request.params.code || '').trim()
    // 插件编码。
    const all = readDevStorePlugins()
    // 全部记录。
    const record = all.find((item) => item.code === code)
    // 目标记录。
    if (record) {
      record.downloadCount = (record.downloadCount || 0) + 1
      record.downloads = String(record.downloadCount)
      writeDevStorePlugins(all)
      response.json(ok({ code, downloadCount: record.downloadCount }))
      return
    }
    response.json(ok({ code, downloadCount: null }))
  })

  /** 开发者：列出自己提交的插件（管理员可见全部）。 */
  app.get('/api/dev/plugins', requireAuthenticatedRequest, (request, response) => {
    const user = getAuthUser(request)
    // 当前用户。
    if (!user) {
      response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
      return
    }
    const plugins = readDevStorePlugins().filter((item) => item.authorUserId === user.id || isStoreAdmin(user))
    // 本人或管理员可见列表。
    response.json(ok(plugins))
  })

  /** 开发者：创建或更新插件元数据（draft）。 */
  app.post('/api/dev/plugins', requireAuthenticatedRequest, (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
      // 请求体。
      const all = readDevStorePlugins()
      // 全部开发者插件。
      const codeHint = readString(body.code)
      // 待写入 code。
      const owned = all.find((item) => item.code === codeHint)
      // 任意作者同 code。
      if (owned && owned.authorUserId !== user.id && !isStoreAdmin(user)) {
        response.status(409).json({ code: 409, message: '插件 code 已被占用', data: null })
        return
      }
      const catalog = normalizeDevStorePayload(body, owned)
      // 规范化目录字段。
      const now = new Date().toISOString()
      // 当前时间。
      const next: DevStorePluginRecord = {
        ...catalog,
        status: owned?.status === 'published' ? 'published' : 'draft',
        authorUserId: owned?.authorUserId || user.id,
        createdAt: owned?.createdAt || now,
        updatedAt: now
      }
      // 写入记录。
      writeDevStorePlugins([...all.filter((item) => item.code !== next.code), next])
      response.json(ok(next, owned ? '插件已更新' : '插件已创建为 draft'))
    } catch (error) {
      sendStoreError(response, error, '提交失败')
    }
  })

  /** 开发者：上传插件包（manifest + 文件），写盘并回填 entryUrl；新版本回到 draft 待审。 */
  app.post('/api/dev/plugins/:code/package', requireAuthenticatedRequest, (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
      // 请求体。
      const files = validatePackageFiles(body.files)
      // 解码后的包文件。
      const manifestFile = files.find((file) => file.path === 'manifest.json')
      // 包内 manifest。
      if (!manifestFile) throw new StoreValidationError(['包内必须包含 manifest.json'])
      let manifestRaw: unknown
      try {
        manifestRaw = JSON.parse(manifestFile.data.toString('utf8'))
      } catch {
        throw new StoreValidationError(['manifest.json 不是合法 JSON'])
      }
      const manifest = validateStoreManifest(manifestRaw)
      // 校验后的 manifest。
      if (manifest.code !== code) throw new StoreValidationError([`manifest.code (${manifest.code}) 与 URL 中的 code (${code}) 不一致`])
      if (!files.some((file) => file.path === manifest.entry)) {
        throw new StoreValidationError([`包内缺少入口文件 ${manifest.entry}`])
      }
      const all = readDevStorePlugins()
      // 全部记录。
      const existing = all.find((item) => item.code === code)
      // 已有记录。
      if (existing && existing.authorUserId !== user.id && !isStoreAdmin(user)) {
        response.status(409).json({ code: 409, message: '插件 code 已被占用', data: null })
        return
      }
      if (existing?.publishedVersion === manifest.version) {
        throw new StoreValidationError([`版本 ${manifest.version} 已发布，内容不可覆盖，请在 manifest 中递增 version`])
      }
      const versionDir = join(storePackagesDir, code, manifest.version)
      // 版本落盘目录。
      const normalizedVersionDir = normalize(versionDir) + sep
      // 越界检查基准。
      rmSync(versionDir, { recursive: true, force: true })
      for (const file of files) {
        const target = normalize(join(versionDir, file.path))
        // 目标绝对路径。
        if (!target.startsWith(normalizedVersionDir)) throw new StoreValidationError([`非法文件路径：${file.path}`])
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, file.data)
      }
      const entryUrl = `/store-packages/${code}/${manifest.version}/${manifest.entry}`
      // 站内入口相对路径。
      const versionBase = `/store-packages/${code}/${manifest.version}/`
      // 版本静态基路径。
      const uploadedPaths = new Set(files.map((file) => file.path))
      // 包内文件路径集合。
      const resolvedScreenshots = manifest.screenshots
        .map((shotPath) => (/^https?:\/\//i.test(shotPath) || shotPath.startsWith('/') ? shotPath : uploadedPaths.has(shotPath) ? versionBase + shotPath : ''))
        .filter(Boolean)
      // 包内相对截图补全为站内绝对路径（不存在的相对图片丢弃）。
      const now = new Date().toISOString()
      // 当前时间。
      const catalog = normalizeDevStorePayload({ ...manifest, entryUrl, screenshots: resolvedScreenshots, packageHint: existing?.packageHint || '第三方远程 Vue ESM · 商店托管' } as unknown as Record<string, unknown>, existing)
      // 由 manifest 驱动的目录字段。
      const next: DevStorePluginRecord = {
        ...catalog,
        status: 'draft',
        authorUserId: existing?.authorUserId || user.id,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        reviewNote: undefined
      }
      // 新版本回到 draft；已发布版本(publishedVersion)继续在目录可见。
      writeDevStorePlugins([...all.filter((item) => item.code !== code), next])
      response.json(ok(next, `已上传 ${code}@${manifest.version}（${files.length} 个文件），当前为 draft，提交审核后由管理员发布`))
    } catch (error) {
      sendStoreError(response, error, '上传插件包失败')
    }
  })

  /** 开发者：提交审核（draft → submitted）。 */
  app.post('/api/dev/plugins/:code/submit', requireAuthenticatedRequest, (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      const { all, record } = findOwnedRecord(String(request.params.code || '').trim(), user)
      // 目标记录。
      if (!record.entryUrl) throw new StoreValidationError(['尚未上传插件包或登记 entryUrl，无法提交审核'])
      const next: DevStorePluginRecord = { ...record, status: 'submitted', reviewNote: undefined, updatedAt: new Date().toISOString() }
      // 送审后的记录。
      writeDevStorePlugins(all.map((item) => (item.code === record.code ? next : item)))
      response.json(ok(next, '已提交审核，等待管理员发布'))
    } catch (error) {
      sendStoreError(response, error, '提交审核失败')
    }
  })

  /** 管理员：发布当前版本（→ published，写入 publishedVersion/publishedEntryUrl）。 */
  app.post('/api/dev/plugins/:code/publish', requireAuthenticatedRequest, (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!isStoreAdmin(user)) {
        response.status(403).json({ code: 403, message: '需要商店管理员权限（配置 STORE_ADMIN_USER_IDS）', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const all = readDevStorePlugins()
      // 全部记录。
      const record = all.find((item) => item.code === code)
      // 目标记录。
      if (!record) {
        response.status(404).json({ code: 404, message: '未找到该开发者插件', data: null })
        return
      }
      if (!record.entryUrl) throw new StoreValidationError(['该插件尚未上传包或登记 entryUrl，无法发布'])
      const next: DevStorePluginRecord = {
        ...record,
        status: 'published',
        publishedVersion: record.version,
        publishedEntryUrl: record.entryUrl,
        publishedAt: record.publishedAt || new Date().toISOString(),
        reviewNote: undefined,
        updatedAt: new Date().toISOString()
      }
      // 发布后记录。
      writeDevStorePlugins(all.map((item) => (item.code === code ? next : item)))
      response.json(ok(next, `已发布 ${code}@${record.version} 到商店`))
    } catch (error) {
      sendStoreError(response, error, '发布失败')
    }
  })

  /** 管理员：驳回（→ rejected，附原因；已发布的旧版本继续在目录可见）。 */
  app.post('/api/dev/plugins/:code/reject', requireAuthenticatedRequest, (request, response) => {
    const user = getAuthUser(request)
    // 当前用户。
    if (!user) {
      response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
      return
    }
    if (!isStoreAdmin(user)) {
      response.status(403).json({ code: 403, message: '需要商店管理员权限（配置 STORE_ADMIN_USER_IDS）', data: null })
      return
    }
    const code = String(request.params.code || '').trim()
    // 插件编码。
    const all = readDevStorePlugins()
    // 全部记录。
    const record = all.find((item) => item.code === code)
    // 目标记录。
    if (!record) {
      response.status(404).json({ code: 404, message: '未找到该开发者插件', data: null })
      return
    }
    const reason = readString((request.body as Record<string, unknown> | undefined)?.reason).slice(0, 300)
    // 驳回原因。
    const next: DevStorePluginRecord = { ...record, status: 'rejected', reviewNote: reason || '未通过审核', updatedAt: new Date().toISOString() }
    // 驳回后记录。
    writeDevStorePlugins(all.map((item) => (item.code === code ? next : item)))
    response.json(ok(next, '已驳回'))
  })

  /** 开发者/管理员：删除插件记录与已上传包（同时从目录移除）。 */
  app.delete('/api/dev/plugins/:code', requireAuthenticatedRequest, (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const { all, record } = findOwnedRecord(code, user)
      // 目标记录。
      writeDevStorePlugins(all.filter((item) => item.code !== code))
      rmSync(join(storePackagesDir, code), { recursive: true, force: true })
      response.json(ok(record, '已删除插件及其包文件'))
    } catch (error) {
      sendStoreError(response, error, '删除失败')
    }
  })
}
