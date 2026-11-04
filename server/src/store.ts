import express, { Express, NextFunction, Request, RequestHandler, Response } from 'express'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import JSZip from 'jszip'
import type { AdminPermission } from './admin-permissions'
import type { DbClient } from './db'
import { getDb, getStorePackagesDir } from './db'
import { upsert } from './db/sql'

/**
 * 插件商店模块：
 * - 公开目录（官方种子 ∪ 已发布第三方插件）
 * - 第三方开发者提交/上传插件包/送审
 * - 管理员发布/驳回
 * - 插件包静态托管与下载计数
 *
 * 规格详见 docs/plugin-spec.md（v2）。
 */

/** 功能指令（对齐 uTools features[].cmds）：字符串关键字，或 regex / over / img / file 匹配对象。 */
export type StoreFeatureCmd =
  | string
  | { type: 'regex'; match: string; flags?: string }
  | { type: 'over'; minLength?: number; maxLength?: number }
  | { type: 'img' }
  | { type: 'file'; /** 可选扩展名列表，含点且忽略大小写；配置后排除目录。 */ extensions?: string[] }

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
  matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color' | 'image' | 'file'
  /** 文件规则的可选扩展名列表，空数组不匹配文件。 */
  extensions?: string[]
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
  /** 官方标记；是否随客户端内置由 builtin 单独决定。 */
  official?: boolean
  /** 平台推荐：后台人工设置，仅已发布的官方插件可开启。 */
  featured?: boolean
  runtime: 'vue' | 'builtin'
  features: StoreFeatureItem[]
  clipboardRules: StoreClipboardRule[]
  packageHint: string
  /** 远程 ESM 入口（安装后异步组件加载）；可能为相对路径，输出前会补全 origin。 */
  entryUrl?: string
  keywords?: string[]
  permissions?: string[]
  /** 宿主 API 级别下限；0 / 缺省表示插件不挑宿主。 */
  minApiLevel?: number
  /** 硬依赖的宿主能力：老客户端缺任一项时应当拒绝打开这个插件。 */
  requires?: string[]
  /** 可选能力：老客户端缺了就降级，不影响插件加载。 */
  optional?: string[]
  config?: Record<string, string | number | boolean>
  /** 插件主页 / 仓库地址（http(s)）。 */
  homepage?: string
  /** 截图 URL 列表（商店详情轮播）；相对路径输出前补全 origin。 */
  screenshots?: string[]
  /** 版本更新记录（新→旧）。 */
  changelog?: StoreChangelogEntry[]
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
  /**
   * 兼容性标注：**当前请求的这个客户端**能不能跑这个插件。
   *
   * 只在请求带了 `X-ToolZen-Api-Level` 时才出现（老客户端不带，这两种字段就都不存在，
   * 客户端会按「未知 = 不拦」处理）。见 annotateCatalogCompatibility。
   */
  compatible?: boolean
  /** 跑得动它所需的最低宿主 API 级别（供客户端提示「需要 X 级」）。 */
  requiredApiLevel?: number
  /** 缺哪些硬依赖能力（供客户端在详情页说明「缺屏幕采集」）。 */
  missingCapabilities?: string[]
  /** 客户端自报的级别低于要求时为 true：提示「升级客户端即可」。 */
  upgradeRecommended?: boolean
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

/** 认证用户的最小形态（由宿主的 auth 中间件挂到 request.authUser）。 */
type AuthUser = { id: number; role?: string }

/** 宿主注入的依赖。 */
export type StoreModuleOptions = {
  /** 统一成功响应。 */
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  /** JWT 认证中间件（校验通过后在 request 上挂 authUser）。 */
  requireAuthenticatedRequest: RequestHandler
  /** 判断当前请求是否具备指定后台权限。 */
  hasAdminPermission: (request: Request, permission: AdminPermission) => boolean
  /** 服务端口（构造默认 origin 用）。 */
  port: number
}

/** 商店分类的内置四类：建表时灌进去，表被清空时也拿它兜底。 */
export const DEFAULT_STORE_CATEGORIES = ['开发工具', '效率办公', '媒体处理', '系统工具']

/** 分类清单条目。 */
type StoreCategoryRow = { id: number; name: string; sortOrder: number; createdAt: string; updatedAt: string }

/** 分类记录：清单条目加上「当前有几个插件在用」。 */
export type StoreCategoryRecord = StoreCategoryRow & { pluginCount: number }

const storeCategoriesCache = new Map<number, StoreCategoryRow>()
// 分类清单的内存副本：写盘后立即刷新，读取（校验、公开接口、客户端）都走它。

/** 排序后输出分类清单；顺序就是客户端那排 pill 的顺序。 */
function listStoreCategories(): StoreCategoryRow[] {
  return [...storeCategoriesCache.values()].sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
}

/**
 * 每个分类下现存多少个插件。
 *
 * 现算而不是记在清单里：插件随时会上传、删除、改分类，把计数缓存下来就得反过来在每条
 * 插件写路径上通知这边，漏一处就永远差着数（冒烟里就是这么发现删分类时占用数是旧的）。
 */
async function countPluginsByCategory(): Promise<Map<string, number>> {
  const rows = await getDb().query<{ category: string; total: unknown }>('SELECT category, COUNT(*) AS total FROM store_plugins GROUP BY category')
  // 按分类聚合的插件数。
  return new Map(rows.map((row) => [String(row.category), Number(row.total || 0)]))
}

/** 给分类清单补上插件数，供后台列表与删除拦阻使用。 */
async function listStoreCategoriesWithCounts(): Promise<StoreCategoryRecord[]> {
  const counts = await countPluginsByCategory()
  // 各分类的插件数。
  return listStoreCategories().map((row) => ({ ...row, pluginCount: counts.get(row.name) || 0 }))
}

/**
 * 当前生效的商店分类名（按展示顺序）。
 *
 * 后台「插件分类」页维护；客户端与官网的分类筛选、插件包校验读的都是它。
 * 表为空时回落到内置四类：分类为空会让上传直接没法过校验、客户端也少一排筛选，
 * 不该是「把分类删光了」的结果。
 */
export function readStoreCategories(): string[] {
  const names = listStoreCategories().map((item) => item.name)
  return names.length ? names : [...DEFAULT_STORE_CATEGORIES]
}

/** 规范化分类名：去空白、限长；带逗号或斜杠的名字会在别处被当分隔符，直接拒。 */
function normalizeCategoryName(raw: unknown): string {
  const name = readString(raw)
  if (!name) throw new StoreValidationError(['分类名不能为空'])
  if (name.length > 20) throw new StoreValidationError(['分类名最多 20 个字'])
  if (/[,/]/.test(name)) throw new StoreValidationError(['分类名里不能出现逗号或斜杠'])
  return name
}

/** 按 URL 里的 id 找分类；找不到返回 null。 */
function findStoreCategory(rawId: unknown): StoreCategoryRow | null {
  const id = Number(rawId)
  return Number.isInteger(id) ? storeCategoriesCache.get(id) || null : null
}

/**
 * 把分类清单读进内存副本。必须在建表之后、开始服务之前调用。
 */
export async function loadStoreCategories(db: DbClient): Promise<number> {
  const rows = await db.query<{ id: number; name: string; sort_order: number; created_at: unknown; updated_at: unknown }>(
    'SELECT id, name, sort_order, created_at, updated_at FROM store_categories ORDER BY sort_order ASC, id ASC'
  )
  storeCategoriesCache.clear()
  for (const row of rows) {
    storeCategoriesCache.set(Number(row.id), {
      id: Number(row.id),
      name: String(row.name),
      sortOrder: Number(row.sort_order || 0),
      createdAt: toIsoString(row.created_at as Date),
      updatedAt: toIsoString(row.updated_at as Date)
    })
  }
  return storeCategoriesCache.size
}

/**
 * 首次部署灌入内置四类；表里已经有分类就一个字都不动。
 */
export async function seedStoreCategories(db: DbClient): Promise<void> {
  const existing = await db.query<{ total: unknown }>('SELECT COUNT(*) AS total FROM store_categories')
  // 库内已有分类数量。
  if (Number(existing[0]?.total || 0) > 0) {
    await loadStoreCategories(db)
    return
  }
  const now = new Date().toISOString()
  // 当前时间。
  for (const [index, name] of DEFAULT_STORE_CATEGORIES.entries()) {
    await db.exec('INSERT INTO store_categories (name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?)', [name, index, now, now])
  }
  await loadStoreCategories(db)
  console.log(`[store] 商店分类种子：写入内置 ${DEFAULT_STORE_CATEGORIES.length} 类`)
}

/** 允许声明的权限。 */
export const STORE_PERMISSIONS = ['clipboard:read', 'clipboard:write', 'network:fetch', 'file:dialog', 'file:read', 'file:write', 'screen:capture', 'file:read-content', 'lan:discover', 'lan:scan', 'system:shell', 'clipboard:write-files', 'schedule:request', 'feature:dynamic', 'feature:mainpush', 'ai:chat', 'ai:tools', 'ports:read', 'ports:kill', 'input:simulate', 'input:paste', 'db:documents', 'db:attachments'] as const

/**
 * 宿主能力清单（与客户端 `pluginApi.ts` 的 `HOST_CAPABILITY_LEVELS` 对齐）。
 *
 * 能力与权限是两条轴，别混：
 * - `permissions` 管的是**安全**——插件声明「我要读你的剪贴板」，服务端审核、用户知情；
 * - `requires` / `optional` 管的是**兼容**——插件声明「宿主得会屏幕采集」，老客户端据此被拦下或降级。
 *
 * 今天两者名字恰好一一对应，但关系是能力 ⊇ 权限：像 `getStandardPaths` 这种
 * 「不需要授权、但老宿主确实没有」的能力，只登记在能力清单里，不进权限白名单。
 *
 * **只增不删**：删掉一个能力名会让已发布插件瞬间变成非法 manifest。
 */
export const STORE_CAPABILITIES = ['clipboard:read', 'clipboard:write', 'network:fetch', 'file:dialog', 'file:read', 'file:write', 'screen:capture', 'file:read-content', 'lan:discover', 'qrcode:render', 'lan:scan', 'system:shell', 'clipboard:write-files', 'schedule:request', 'feature:dynamic', 'feature:mainpush', 'plugin:ready', 'ai:chat', 'ai:tools', 'ports:read', 'ports:kill', 'input:simulate', 'input:paste', 'db:documents', 'db:attachments'] as const

/**
 * 宿主能力 → 首次出现的 apiLevel（与客户端 `HOST_CAPABILITY_LEVELS` 逐条对齐）。
 *
 * 服务端留一份是为了两件事：上传时校验 `minApiLevel` 与 `requires` 自洽，
 * 以及在后台/商店详情里告诉用户「这个插件要求 X 级客户端」。客户端那一份才是运行时判据。
 */
export const STORE_CAPABILITY_LEVELS: Readonly<Record<string, number>> = {
  'clipboard:read': 1,
  'clipboard:write': 1,
  'network:fetch': 1,
  'file:dialog': 1,
  'file:read': 1,
  'file:write': 1,
  'screen:capture': 2,
  'file:read-content': 3,
  'lan:discover': 3,
  'qrcode:render': 3,
  'lan:scan': 4,
  'system:shell': 5,
  'clipboard:write-files': 5,
  'schedule:request': 6,
  'feature:dynamic': 7,
  'feature:mainpush': 7,
  'plugin:ready': 7,
  'ai:chat': 8,
  'ai:tools': 8,
  'ports:read': 9,
  'ports:kill': 9,
  // level 10：输入模拟。风险最高的一档——`input:simulate` 往当前焦点发按键/鼠标事件，
  // `input:paste` 还会改写剪贴板并把焦点交还给别的程序。两项必须分开，
  // 否则只想「帮我点一下按钮」的插件也会拿到「往任意程序里粘内容」的权力。
  'input:simulate': 10,
  'input:paste': 10,
  // level 11：文档型数据库与附件。`db:documents` 存 JSON 文档（单条 1 MB），
  // `db:attachments` 存二进制（单个 10 MB）。分开是因为后者重得多——
  // 只想记几条配置的插件不该顺带拿到往用户磁盘塞几十兆的能力。
  'db:documents': 11,
  'db:attachments': 11
}

/**
 * 服务端已知的最高宿主 API 级别。
 *
 * 只是个上界哨兵，用来挡住明显写错的数字（比如填了 1000）。真正的「够不够」由客户端判定，
 * 服务端不替客户端做决定——因为服务端先于客户端部署，把上限卡死会让「先发插件、后发客户端」
 * 的窗口期无法操作。
 */
export const STORE_MAX_API_LEVEL = 1000

/** requires / optional 数组的项数上限。 */
const REQUIRES_MAX_ITEMS = 12

/** permissions 数组的项数上限。跟权限白名单长度是两回事，别再拿 STORE_PERMISSIONS.length 当上限。 */
const PERMISSIONS_MAX_ITEMS = 12

/** 商店排序方式。 */
export const STORE_SORTS = ['recommended', 'newest', 'hottest'] as const

/** 截图数量上限。 */
const SCREENSHOT_MAX_ITEMS = 6
/** 更新日志条目上限。 */
const CHANGELOG_MAX_ITEMS = 30

/** 剪贴板规则允许的匹配类型。 */
const CLIPBOARD_MATCH_TYPES = ['json', 'regex', 'url', 'timestamp', 'color', 'image', 'file'] as const

/** 插件包文件扩展名白名单。 */
const PACKAGE_FILE_EXTENSIONS = ['.js', '.mjs', '.json', '.css', '.md', '.svg', '.txt', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico'] as const

/** 没声明或声明了取不到的图标时的兜底字符图标。 */
const DEFAULT_PLUGIN_ICON = '◆'

/** 单文件大小上限（解码后）。 */
const PACKAGE_FILE_MAX_BYTES = 512 * 1024
/** 包总大小上限（解码后）。 */
const PACKAGE_TOTAL_MAX_BYTES = 2 * 1024 * 1024
/** 包内文件数量上限。 */
const PACKAGE_MAX_FILES = 20
/** 包内路径深度上限。 */
const PACKAGE_MAX_DEPTH = 3
/** 插件包 zip 请求体上限。包内文件仍按上面几条限制，这里只兜住上传体积。 */
const PACKAGE_ZIP_MAX_BYTES = 8 * 1024 * 1024
/** 允许承载插件包 zip 的 Content-Type。 */
const PACKAGE_ZIP_CONTENT_TYPES = ['application/zip', 'application/octet-stream']

// 上传插件包落盘目录：<code>/<version>/**，位置见 db/index.ts 的 getStorePackagesDir。

/**
 * 稳定图标文件名：放在 `<code>/` 下，与版本目录同级。
 *
 * 存在的理由：图标原本被解析成 `/store-packages/<code>/<version>/xxx.png`，
 * 而清理旧版本会把整个版本目录删掉——客户端本地存的图标地址随即 404，
 * 启动器磁贴上就是一张裂图。放在版本目录**外面**，清理（只删版本目录）碰不到它。
 */
const STABLE_PLUGIN_ICON_FILENAME = 'icon.png'

/**
 * 把即将发布的这一版的包内图标复制到稳定位置，返回稳定地址。
 *
 * 只处理「包内相对路径被解析成版本静态路径」这一种情形：外链、站内绝对路径、
 * 字符图标（🎨 这种）都不该也不能复制，一律返回空串让调用方保持原值。
 *
 * 导出是为了让烟测直接跑真实实现（scripts/smoke-plugin-update.ts），
 * 而不是在测试里复刻一份逻辑——复刻品改错了两边都对不上。
 */
export function publishStablePluginIcon(code: string, version: string, iconField: string): string {
  const value = String(iconField || '').trim()
  // 版本静态路径的前缀；对不上说明这个图标不是包内文件。
  const versionPrefix = `/store-packages/${code}/${version}/`
  if (!value.startsWith(versionPrefix)) return ''
  const relative = value.slice(versionPrefix.length)
  // 包内相对路径只允许往下走，不允许借 .. 跳出版本目录。
  if (!relative || relative.includes('..')) return ''
  const source = join(getStorePackagesDir(), code, version, relative)
  if (!existsSync(source)) return ''
  try {
    copyFileSync(source, join(getStorePackagesDir(), code, STABLE_PLUGIN_ICON_FILENAME))
    return `/store-packages/${code}/${STABLE_PLUGIN_ICON_FILENAME}`
  } catch (error) {
    // 复制失败只是回到「图标会随版本清理失效」的老行为，不该让发布失败。
    console.warn(`[store] 稳定图标写入失败（${code}@${version}）：` + (error instanceof Error ? error.message : String(error)))
    return ''
  }
}

/**
 * 每个插件保留的版本目录数（含当前发布版）。
 *
 * 留两个而不是一个，与 app-releases 的 RETAINED_RELEASE_PACKAGE_COUNT 同一个理由，
 * 但这里的必要性更强：**客户端本地记录里存的是他安装那一刻的入口 URL**。
 * 只留当前版的话，任何还没走到「打开时自动更新」那一步的用户，一点插件就是
 * `Failed to fetch dynamically imported module`——网络没问题、插件也没坏，
 * 只是那个版本的文件已经不在了。
 *
 * 留上一版能兜住：客户端自动更新失败（离线、服务端抖动）时，旧入口仍然可加载。
 */
const RETAINED_PLUGIN_PACKAGE_VERSIONS = 2

/**
 * 清理某个插件下过旧的版本目录，只保留最近几版。
 *
 * 为什么不按「库里记着的历史版本」删、而是扫目录：`store_plugins` 只有一行，
 * 记的是当前版本，历史版本号根本没入库。盘上有什么就只能扫什么。
 *
 * 两个必须守住的前提：
 *   - **绝不碰当前发布版**：它是商店对外给出的入口，删了等于把插件下架
 *   - **保留窗口按版本号排序**，不是按目录的修改时间：重新上传同一个旧版本会刷新 mtime，
 *     按时间排会把它当成「新的」而挤掉真正的新版
 *
 * 排序用 semver 比较（1.10.0 > 1.9.0）。这里的版本号已在入库时校验过三段式，
 * 所以按数字段比就够了；遇到解析不出的目录名（手工放进来的杂物）排在最后，优先被清理。
 *
 * 导出理由同 publishStablePluginIcon：让烟测跑真实实现。
 */
export function prunePluginPackageVersions(code: string, keepVersions: string[]): string[] {
  const codeDir = join(getStorePackagesDir(), code)
  if (!existsSync(codeDir)) return []
  let entries: string[] = []
  try {
    entries = readdirSync(codeDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    console.warn(`[store] 读取插件版本目录失败（${code}）：` + (error instanceof Error ? error.message : String(error)))
    return []
  }
  // 保留集合：当前发布版无条件保留，再按版本号从新到旧补足盘上 N 个。
  //
  // 窗口只数**盘上真实存在**的版本，且已发布版若在盘上就占用一个名额
  //（「保留当前版 + 上一版」= 盘上留两个）。这里有个曾经写错的地方：
  // 若拿 keep.size 当计数，库里有而盘上没有的版本号会白占一个名额，
  // 于是「盘上只剩 2.0.5 与 2.0.4」时会删掉 2.0.4——正好把用户打挂。
  const keep = new Set(keepVersions.map((version) => String(version || '').trim()).filter(Boolean))
  const ordered = [...entries].sort((left, right) => comparePluginVersionStrings(right, left))
  // 从新到旧排列。
  let retainedFromDisk = 0
  for (const version of ordered) {
    if (retainedFromDisk >= RETAINED_PLUGIN_PACKAGE_VERSIONS) break
    keep.add(version)
    retainedFromDisk += 1
  }
  // 窗口之外的删掉。
  const pruned: string[] = []
  for (const version of entries) {
    if (keep.has(version)) continue
    try {
      rmSync(join(codeDir, version), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      pruned.push(version)
    } catch (error) {
      // 删不掉只是漏点磁盘，不能因此让发布失败——包已经发出去了。
      console.warn(`[store] 旧版本目录清理失败（${code}@${version}）：` + (error instanceof Error ? error.message : String(error)))
    }
  }
  return pruned
}

/** 按数字段比较两个插件版本号，左侧较新返回正数。解析不出的排最后。 */
function comparePluginVersionStrings(left: string, right: string): number {
  const parse = (value: string): number[] | null => {
    const parts = String(value || '').trim().replace(/^v/i, '').split(/[-+]/)[0].split('.')
    const numbers = parts.map((part) => Number.parseInt(part, 10))
    // 有一段解析不出就不是合法版本号，交给调用方排到最后。
    return numbers.every((item) => Number.isFinite(item)) ? numbers : null
  }
  const a = parse(left)
  const b = parse(right)
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0)
    if (difference) return difference
  }
  return 0
}

/**
 * 从数据库读取开发者商店插件列表。
 */
async function readDevStorePlugins(): Promise<DevStorePluginRecord[]> {
  try {
    const rows = await getDb().query<any>('SELECT * FROM store_plugins ORDER BY created_at DESC')
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      code: row.code,
      description: row.description || '',
      author: row.author || '',
      version: row.version,
      category: row.category,
      downloads: row.downloads || '0',
      icon: row.icon || DEFAULT_PLUGIN_ICON,
      tone: row.tone || 'slate',
      tags: parseJsonValue<string[]>(row.tags, []),
      builtin: Boolean(row.builtin),
      official: Boolean(row.official),
      featured: Boolean(row.featured),
      runtime: row.runtime as 'vue' | 'builtin',
      features: parseJsonValue<StoreFeatureItem[]>(row.features, []),
      clipboardRules: parseJsonValue<StoreClipboardRule[]>(row.clipboard_rules, []),
      packageHint: row.package_hint || '',
      entryUrl: row.entry_url || undefined,
      keywords: parseJsonValue<string[]>(row.keywords, []),
      permissions: parseJsonValue<string[]>(row.permissions, []),
      minApiLevel: row.min_api_level ? Number(row.min_api_level) : undefined,
      requires: parseJsonValue<string[]>(row.requires_caps, []),
      optional: parseJsonValue<string[]>(row.optional_caps, []),
      config: parseJsonValue<Record<string, string | number | boolean>>(row.config, {}),
      homepage: row.homepage || undefined,
      screenshots: parseJsonValue<string[]>(row.screenshots, []),
      changelog: parseJsonValue<StoreChangelogEntry[]>(row.changelog, []),
      rating: row.rating ? Number(row.rating) : undefined,
      ratingCount: row.rating_count || 0,
      downloadCount: row.download_count || 0,
      updatedAt: toIsoString(row.updated_at),
      publishedAt: row.published_at ? toIsoString(row.published_at) : undefined,
      status: row.status as 'draft' | 'submitted' | 'published' | 'rejected',
      authorUserId: row.author_user_id ? Number(row.author_user_id) : 0,
      createdAt: toIsoString(row.created_at),
      publishedVersion: row.published_version || undefined,
      publishedEntryUrl: row.published_entry_url || undefined,
      reviewNote: row.review_note || undefined
    }))
  } catch (error) {
    console.error('[store] 读取商店插件失败:', error)
    return []
  }
}

/**
 * 写入单个开发者商店插件到数据库。
 */
async function writeDevStorePlugin(plugin: DevStorePluginRecord): Promise<void> {
  const db = getDb()
  // 当前数据库客户端。
  const data = {
    id: plugin.id,
    name: plugin.name,
    code: plugin.code,
    description: plugin.description,
    author: plugin.author,
    author_user_id: plugin.authorUserId || null,
    version: plugin.version,
    published_version: plugin.publishedVersion || null,
    category: plugin.category,
    downloads: plugin.downloads,
    download_count: plugin.downloadCount || 0,
    icon: plugin.icon,
    tone: plugin.tone,
    tags: JSON.stringify(plugin.tags),
    keywords: JSON.stringify(plugin.keywords),
    builtin: plugin.builtin ? 1 : 0,
    official: plugin.official ? 1 : 0,
    featured: plugin.featured ? 1 : 0,
    runtime: plugin.runtime,
    package_hint: plugin.packageHint,
    entry_url: plugin.entryUrl || null,
    published_entry_url: plugin.publishedEntryUrl || null,
    homepage: plugin.homepage || null,
    screenshots: JSON.stringify(plugin.screenshots || []),
    features: JSON.stringify(plugin.features),
    clipboard_rules: JSON.stringify(plugin.clipboardRules),
    permissions: JSON.stringify(plugin.permissions || []),
    min_api_level: plugin.minApiLevel || 0,
    requires_caps: JSON.stringify(plugin.requires || []),
    optional_caps: JSON.stringify(plugin.optional || []),
    config: JSON.stringify(plugin.config || {}),
    changelog: JSON.stringify(plugin.changelog || []),
    rating: plugin.rating || null,
    rating_count: plugin.ratingCount || 0,
    status: plugin.status,
    review_note: plugin.reviewNote || null,
    published_at: toDbDateTime(plugin.publishedAt),
    created_at: toDbDateTime(plugin.createdAt) || new Date(),
    updated_at: toDbDateTime(plugin.updatedAt) || new Date()
  }
  await upsert(db, 'store_plugins', data, {
    conflicts: [['id'], ['code']],
    update: [
      'name',
      'description',
      'author',
      'author_user_id',
      'version',
      'published_version',
      'category',
      'downloads',
      'download_count',
      'icon',
      'tone',
      'tags',
      'keywords',
      'builtin',
      'official',
      'featured',
      'runtime',
      'package_hint',
      'entry_url',
      'published_entry_url',
      'homepage',
      'screenshots',
      'features',
      'clipboard_rules',
      'permissions',
      'min_api_level',
      'requires_caps',
      'optional_caps',
      'config',
      'changelog',
      'rating',
      'rating_count',
      'status',
      'review_note',
      'published_at'
    ]
  })
}

/**
 * 删除开发者商店插件。
 */
async function deleteDevStorePlugin(code: string): Promise<void> {
  await getDb().exec('DELETE FROM store_plugins WHERE code = ?', [code])
}

/** 辅助函数：解析 JSON 字段，解析失败返回默认值。 */
function parseJsonValue<T>(value: string | null | undefined, defaultValue: T): T {
  if (!value) return defaultValue
  try {
    return JSON.parse(value) as T
  } catch {
    return defaultValue
  }
}

/** 辅助函数：将 Date 或 datetime 字符串转为 ISO 字符串。 */
function toIsoString(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString()
  if (typeof value === 'string') return new Date(value).toISOString()
  return value.toISOString()
}

/**
 * 辅助函数：把时间值归一成 Date 交给驱动写入。
 * 驱动会统一序列化成 ISO-8601 字符串（见 db/sqlite-client.ts 的 toBindValue），
 * 空值与非法日期一律返回 null，避免写入 Invalid Date。
 */
function toDbDateTime(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * 是否为系统创始人。
 *
 * 全库唯一（users 上有 role = 'founder' 的部分唯一索引兜底），权限是管理员的超集：
 * 除管理员的全部能力外，还独占「授予 / 回收管理员」，且自身不可被改角色或禁用。
 */
export function isStoreFounder(user: AuthUser): boolean {
  return String(user.role || '') === 'founder'
}

/**
 * 是否可以授予 / 回收管理员角色。
 *
 * 刻意比 isStoreAdmin 严一档：普通管理员之间能互相授予的话，「创始人唯一且最高」
 * 就名存实亡——任何管理员都能自己拉一个同级出来。
 *
 * 创始人是唯一入口，也就没有界面上的恢复通道了：这个账号丢失时只能进服务器直接改库
 * （UPDATE users SET role = 'founder' WHERE id = ?）。这是刻意的取舍——权限来源只有
 * 库内 role 一处，读代码时不必再去对照环境变量。
 */
export function canManageAdmins(user: AuthUser): boolean {
  return isStoreFounder(user)
}

/**
 * 是否为商店管理员。
 * 商店发布的插件会被其他用户的客户端当作远程 ESM 加载执行，等同于下发代码，
 * 因此这道闸门必须 fail-closed：生产环境没有任何管理员来源时一律拒绝。
 *
 * 两个来源：
 * - `users.role === 'founder'`：系统创始人，管理员权限的超集，见 isStoreFounder。
 *   由启动期的 seedFounderUser 播种，是首个管理员的来源，解决引导问题。
 * - `users.role === 'admin'`：日常管理员，由创始人授予 / 回收。
 */
export function isStoreAdmin(user: AuthUser): boolean {
  return isStoreFounder(user) || String(user.role || '') === 'admin'
}

/**
 * 是否具备插件开发者权限（可创建草稿、上传包、送审）。
 *
 * 上传本身还不会下发给别人（要管理员 publish 才进公开目录），所以这道闸门比
 * isStoreAdmin 松一档：管理员天然包含开发者权限，普通用户需要被显式授予 developer。
 */
export function isStoreDeveloper(user: AuthUser): boolean {
  if (isStoreAdmin(user)) return true
  return String(user.role || '') === 'developer'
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

/**
 * 图标地址补全：只有真的是地址（外链 / 站内路径 / data:）才补 origin，字符图标原样返回。
 *
 * 不能直接套 resolveMediaUrl：字符图标「🎨」会被它当成站内相对路径，拼成 http://host/🎨，
 * 客户端拿到这个地址就渲染成裂图了。
 */
function resolveIconUrl(value: string | undefined, origin: string): string {
  const trimmed = String(value || '').trim()
  // 插件声明的图标。
  if (!trimmed) return DEFAULT_PLUGIN_ICON
  if (!/^(https?:\/\/|\/|data:)/i.test(trimmed)) return trimmed
  return resolveMediaUrl(trimmed, origin) || DEFAULT_PLUGIN_ICON
}



/**
 * 是否是图片路径（图标的三种写法里占两种）：包内相对路径，或已经补全过的站内绝对路径。
 *
 * 两种都要认：上传时先把包内相对路径补成 `/store-packages/...`，紧接着 normalizeDevStorePayload
 * 会拿补全后的记录再跑一遍 manifest 校验——只认相对路径的话，刚补好的图标会被自己拦下。
 *
 * 都要求带图片扩展名：字符图标最多 8 个字符，一个「字母 + 点 + 扩展名」形状的字符图标没有意义，
 * 判成路径不会有歧义；反过来也正好把 `/` 这种光杆斜杠挡在外面。
 */
function isIconImagePath(value: string): boolean {
  if (!value || value.includes('://') || value.includes('..')) return false
  return /^\/?[A-Za-z0-9_\-][A-Za-z0-9_\-/.]*\.(png|jpe?g|webp|gif|svg|ico)$/i.test(value)
}

/**
 * 图标落成最终地址。
 *
 * 三种写法各有去向：外链与站内绝对路径原样留着；包内相对路径补成版本静态路径；
 * 字符图标（🎨 这种）原样返回，绝不能当路径拼——它是要渲染成字的，不是地址。
 * 声明了包内路径但文件没打进去时退回默认字符，比留个裂图好，作者也一眼看得出漏包了。
 */
function resolvePackageIcon(icon: string, uploadedPaths: Set<string>, versionBase: string): string {
  const value = String(icon || '').trim().replace(/^\.\//, '')
  // 归一化后的写法。
  if (!value) return DEFAULT_PLUGIN_ICON
  if (/^https?:\/\//i.test(value) || value.startsWith('/')) return value
  if (!isIconImagePath(value)) return value
  return uploadedPaths.has(value) ? versionBase + value : DEFAULT_PLUGIN_ICON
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
  /** 宿主 API 级别下限；0 表示插件没声明（按「不挑宿主」处理）。 */
  minApiLevel: number
  /** 硬依赖能力：缺任一项，客户端就不该打开这个插件。 */
  requires: string[]
  /** 可选能力：缺了插件自己降级，不影响加载。 */
  optional: string[]
  features: StoreFeatureItem[]
  clipboardRules: StoreClipboardRule[]
  config: Record<string, string | number | boolean>
  homepage: string
  screenshots: string[]
  changelog: StoreChangelogEntry[]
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

  const categories = readStoreCategories()
  // 当前生效的商店分类（后台可配）。
  const category = readString(manifest.category, categories[0])
  if (!categories.includes(category)) {
    issues.push('category 须为：' + categories.join(' / '))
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

  const icon = readString(manifest.icon, DEFAULT_PLUGIN_ICON)
  if (!isIconImagePath(icon) && (/^https?:\/\//i.test(icon) ? icon.length > 300 : icon.length > 8)) {
    issues.push('icon 须为不超过 8 字符的字符图标、不超过 300 字符的 http(s) 图片地址，或包内图片的相对路径（如 icon.png）')
  }

  const permissions = readStringList(manifest.permissions, 'permissions', PERMISSIONS_MAX_ITEMS, 40)
  for (const permission of permissions) {
    if (!(STORE_PERMISSIONS as readonly string[]).includes(permission)) {
      issues.push(`未知权限 "${permission}"，可选：${STORE_PERMISSIONS.join(' / ')}`)
    }
  }

  // ---- 兼容性声明（minApiLevel / requires / optional）----
  // 这三项是可选的：老插件一个字不改照样通过校验，等价于「不挑宿主」。
  const rawMinApiLevel = manifest.minApiLevel
  // 未收窄的级别声明。
  let minApiLevel = 0
  if (rawMinApiLevel != null && rawMinApiLevel !== '') {
    // 只认数字与纯数字字符串。不能直接 Number() 了事：Number(true) === 1、Number([]) === 0，
    // 布尔或数组会被悄悄当成合法级别收下。
    const isNumeric = typeof rawMinApiLevel === 'number'
      || (typeof rawMinApiLevel === 'string' && /^\d+$/.test(rawMinApiLevel.trim()))
    // 形态上是不是数字。
    const parsed = isNumeric ? Number(rawMinApiLevel) : Number.NaN
    // 解析出的数字。
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
      issues.push('minApiLevel 须为不小于 1 的整数（不声明表示不挑宿主）')
    } else if (parsed > STORE_MAX_API_LEVEL) {
      issues.push(`minApiLevel 不得超过 ${STORE_MAX_API_LEVEL}`)
    } else {
      // 0 是「不挑宿主」的内部表示，必须收下：上传流程会把本函数的产物再喂回来一次
      // （见上传处理器里的 normalizeDevStorePayload 调用），校验器对自己的输出不幂等的话，
      // 第一次合法上传就会在第二次校验时被自己拒掉。
      minApiLevel = parsed
    }
  }

  const readCapabilityList = (value: unknown, field: string): string[] => {
    const list = readStringList(value, field, REQUIRES_MAX_ITEMS, 40)
    for (const name of list) {
      if (!(STORE_CAPABILITIES as readonly string[]).includes(name)) {
        issues.push(`${field} 里的未知能力 "${name}"，可选：${STORE_CAPABILITIES.join(' / ')}`)
      }
    }
    return list
  }
  const requires = readCapabilityList(manifest.requires, 'requires')
  const optional = readCapabilityList(manifest.optional, 'optional')

  // 同一个能力不能既硬依赖又可选——那是自相矛盾的声明。与其让运行期去猜作者意图，不如上传时就打回。
  for (const name of requires) {
    if (optional.includes(name)) issues.push(`能力 "${name}" 不能同时出现在 requires 和 optional 里`)
  }

  // requires 隐含的级别：取各能力首次出现级别的最大值。
  const impliedApiLevel = requires.reduce((highest, name) => Math.max(highest, STORE_CAPABILITY_LEVELS[name] || 0), 0)
  // 声明了 minApiLevel 却又低于 requires 隐含级别，说明作者算错了。运行期两者取严，
  // 这里提前打回是为了避免「商店按 1 级展示、客户端按 2 级拦截」这种前后不一致。
  if (minApiLevel > 0 && impliedApiLevel > minApiLevel) {
    issues.push(`minApiLevel=${minApiLevel} 低于 requires 隐含的级别 ${impliedApiLevel}，请改为 ${impliedApiLevel} 或更高（或删掉 minApiLevel 由宿主推导）`)
  }

  const featuresRaw = manifest.features
  const features: StoreFeatureItem[] = []
  /** 校验可选文件扩展名列表，规范为小写并去重，保留未配置与空数组的区别。 */
  const readFileExtensions = (value: unknown, field: string): string[] | undefined => {
    if (value === undefined) return undefined
    if (!Array.isArray(value)) {
      issues.push(`${field} 须为字符串数组，如 [".md"]`)
      return []
    }
    const extensions: string[] = []
    // 校验通过的扩展名列表。
    for (const item of value) { // 逐项校验真实扩展名，禁止路径与通配符。
      if (typeof item !== 'string' || !/^\.[^.\s/\\:*?"<>|\u0000-\u001f]+$/.test(item.trim())) {
        issues.push(`${field} 每项须为带前导点的扩展名，如 ".md"，不能包含路径或通配符`)
        continue
      }
      extensions.push(item.trim().toLowerCase())
    }
    return [...new Set(extensions)]
  }
  // 文件指令与剪贴板文件规则共用的字段校验器。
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
      if (cmdType === 'file') {
        // file 指令：剪贴板里是文件时把路径交给这个功能（进入动作 type 为 file）。
        const extensions = readFileExtensions(shape.extensions, `${featureLabel}.cmds file.extensions`)
        // 上传和再次规范化时均保留的扩展名配置。
        cmds.push({ type: 'file', ...(extensions !== undefined ? { extensions } : {}) })
        continue
      }
      issues.push(`${featureLabel}.cmds 指令 type 须为 regex / over / img / file，或直接使用字符串关键字`)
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
          ...(matchType === 'file' && rule.extensions !== undefined
            ? { extensions: readFileExtensions(rule.extensions, 'clipboardRules[].extensions') } : {}),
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
  return { code, name, version, description, author, entry, runtime: 'vue', category, keywords, tags, icon, permissions, minApiLevel, requires, optional, features, clipboardRules, config, homepage, screenshots, changelog }
}

/**
 * 校验包内文件（路径安全、扩展名白名单、大小限制），返回通过校验的文件。
 */
function validatePackageEntries(entries: Array<{ path: string; data: Buffer }>): Array<{ path: string; data: Buffer }> {
  const issues: string[] = []
  // 校验问题。
  if (!entries.length) throw new StoreValidationError(['包内没有文件'])
  if (entries.length > PACKAGE_MAX_FILES) issues.push(`包内文件最多 ${PACKAGE_MAX_FILES} 个`)
  const seen = new Set<string>()
  // 已出现路径（查重）。
  const files: Array<{ path: string; data: Buffer }> = []
  let totalBytes = 0
  // 文件总字节数。
  for (const entry of entries.slice(0, PACKAGE_MAX_FILES)) {
    const filePath = entry.path.replace(/^\.\//, '')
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
    if (entry.data.byteLength > PACKAGE_FILE_MAX_BYTES) {
      issues.push(`单文件超过 ${Math.floor(PACKAGE_FILE_MAX_BYTES / 1024)} KB：${filePath}`)
      continue
    }
    totalBytes += entry.data.byteLength
    files.push({ path: filePath, data: entry.data })
  }
  if (totalBytes > PACKAGE_TOTAL_MAX_BYTES) issues.push(`包总大小超过 ${Math.floor(PACKAGE_TOTAL_MAX_BYTES / 1024)} KB`)
  if (issues.length) throw new StoreValidationError(issues)
  return files
}

/** 打包工具带出来的目录说明文件，不属于插件包。 */
function isNoisyZipEntry(name: string): boolean {
  const normalized = name.replace(/\\/g, '/')
  // 统一斜杠后的条目名。
  if (normalized.startsWith('__MACOSX/')) return true
  return normalized.split('/').some((segment) => segment === '.DS_Store' || segment.startsWith('._'))
}

/**
 * 找出被打包工具多套的一层目录名，没有返回空串。
 *
 * 右键「压缩 dist 文件夹」压出来的包里路径是 dist/**，而商店要的是包根直接放 manifest.json。
 * 只在根下没有 manifest.json、且所有条目都落在同一个合法顶层目录里时才认这一层。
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

/**
 * 解出单个 zip 条目。
 * 边解边计数：超过单文件上限立刻收手，免得高压缩比的包解出一个吃光内存的大文件。
 */
function readZipEntry(entry: JSZip.JSZipObject, filePath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    // 已解出的数据块。
    let size = 0
    // 已解出的字节数。
    const stream = entry.nodeStream()
    // 该条目的解压流。
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > PACKAGE_FILE_MAX_BYTES) {
        stream.pause()
        reject(new StoreValidationError([`单文件超过 ${Math.floor(PACKAGE_FILE_MAX_BYTES / 1024)} KB：${filePath}`]))
        return
      }
      chunks.push(chunk)
    })
    stream.on('error', () => reject(new StoreValidationError([`包内文件无法解压：${filePath}`])))
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.resume()
  })
}

/**
 * 读取上传的插件包 zip，返回校验通过的包内文件。
 */
async function readPackageZip(buffer: Buffer): Promise<Array<{ path: string; data: Buffer }>> {
  if (!buffer.length) throw new StoreValidationError(['插件包内容为空'])
  let archive: JSZip
  // 解开的压缩包。
  try {
    archive = await JSZip.loadAsync(buffer)
  } catch {
    throw new StoreValidationError(['不是合法的 zip 包'])
  }
  const entries = Object.values(archive.files).filter((entry) => !entry.dir && !isNoisyZipEntry(entry.name))
  // 包内实体文件（目录与打包工具自带的说明文件不算）。
  if (!entries.length) throw new StoreValidationError(['包内没有文件'])
  const paths = entries.map((entry) => entry.name.replace(/\\/g, '/').replace(/^\.\//, ''))
  // 归一化后的条目路径。
  const prefix = resolveZipRootPrefix(paths)
  // 需要剥掉的一层多余目录。
  const files: Array<{ path: string; data: Buffer }> = []
  // 解出的包内文件。
  let totalBytes = 0
  // 已解出的总字节数。
  for (const [index, entry] of entries.entries()) {
    if (totalBytes > PACKAGE_TOTAL_MAX_BYTES) break
    const filePath = prefix && paths[index].startsWith(prefix) ? paths[index].slice(prefix.length) : paths[index]
    // 剥掉多余目录后的包内相对路径。
    const data = await readZipEntry(entry, filePath)
    totalBytes += data.byteLength
    files.push({ path: filePath, data })
  }
  return validatePackageEntries(files)
}

/**
 * zip 包体解析中间件。
 *
 * 只在 Content-Type 是 zip / octet-stream 时按原始二进制收，其余（旧的 JSON 散文件协议）原样放过。
 * 超限在这里就地回 413，不落到兜底 500。
 */
function packageZipBodyParser(): RequestHandler {
  const parser = express.raw({ type: PACKAGE_ZIP_CONTENT_TYPES, limit: PACKAGE_ZIP_MAX_BYTES })
  // 原始二进制包体解析器。
  return (request, response, next) => {
    parser(request, response, (error?: unknown) => {
      if (!error) {
        next()
        return
      }
      const tooLarge = typeof error === 'object' && error !== null && (error as { type?: string }).type === 'entity.too.large'
      // 是否撞上了包体上限。
      response.status(tooLarge ? 413 : 400).json({
        code: tooLarge ? 413 : 400,
        message: tooLarge ? `插件包不能超过 ${Math.floor(PACKAGE_ZIP_MAX_BYTES / 1024 / 1024)} MB` : '插件包上传失败',
        data: null
      })
    })
  }
}

/** 读布尔开关：1 / true / yes 视为真。 */
function readFlag(value: unknown): boolean {
  return ['1', 'true', 'yes'].includes(readString(value).toLowerCase())
}

/** 读可缺省的布尔开关：没传返回 undefined，交给调用方决定沿用还是覆盖。 */
function readOptionalFlag(value: unknown): boolean | undefined {
  const text = readString(value).toLowerCase()
  // 去掉空白后的开关文本。
  return text ? ['1', 'true', 'yes'].includes(text) : undefined
}

/**
 * 官方商店种子目录；内置插件不提供 entryUrl，远程插件入口由开发者记录提供。
 */
function getStoreCatalogSeed(): StoreCatalogItem[] {
  return [
    {
      id: 'store-encoding',
      name: '编码助手',
      code: 'encoding_assistant',
      description: 'Base64 / URL / Unicode / Hash 等常用编解码与转换工具合集。唤出时可按剪贴板内容自动匹配解码类操作。',
      author: 'ToolZen Official',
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
      name: 'JSON',
      code: 'json_toolbox',
      description: '官方内置插件：支持 JSON 美化、压缩、校验及 URL Params 转换。',
      author: 'ToolZen Official',
      version: '1.1.0',
      category: '开发工具',
      downloads: '内置',
      icon: '{}',
      tone: 'violet',
      tags: ['JSON', 'URL Params', '官方'],
      builtin: true,
      official: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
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
      name: '取色面板',
      code: 'color_picker',
      description: '官方内置插件：一键全屏取色并复制 HEX 色值，可设置全局取色快捷键。',
      author: 'ToolZen Official',
      version: '1.2.0',
      category: '开发工具',
      downloads: '内置',
      icon: '🎨',
      tone: 'rose',
      tags: ['取色', '官方'],
      builtin: true,
      official: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
      keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '拾色', '面板'],
      permissions: ['clipboard:write'],
      features: [
        { name: '取色面板', description: '一键全屏取色，查看最近取色并复制色值', code: 'main' },
        { name: '全屏取色', description: '打开插件直接开始屏幕取色，可取任意窗口颜色', code: 'pick_color', cmds: ['取色', 'color', 'cp'] },
        { name: '取色快捷键', description: '在面板里录制一个全局快捷键，任意应用中按下即取色并复制' },
        { name: '自动复制', description: '取色完成自动复制 HEX 到剪贴板' }
      ],
      clipboardRules: []
    },
    {
      id: 'store-float-image',
      name: '悬浮图片',
      code: 'float_image',
      description: '官方内置插件：把剪贴板或粘贴的图片悬浮在屏幕最上层，可拖动、滚轮缩放，Esc 关闭。',
      author: 'ToolZen Official',
      version: '1.0.0',
      category: '效率办公',
      downloads: '内置',
      icon: '🖼️',
      tone: 'amber',
      tags: ['贴图', '官方'],
      builtin: true,
      official: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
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
    },
    {
      id: 'store-ai-chat',
      name: 'AI 对话',
      code: 'ai_chat',
      // 这一条同时承担了「把旧的远程版收编成内置版」：商店里原本有一条同 code 的远程插件记录，
      // 种子按 code 命中它并把 builtin / runtime / entryUrl 一并改写，旧包从此不再对外分发。
      description: '官方内置插件：多服务商、多模型的 AI 对话助手。登录后可直接用平台内置服务（每日有免费次数），也可以添加自己的服务商与密钥。',
      author: 'ToolZen Official',
      version: '1.0.0',
      category: '效率办公',
      downloads: '内置',
      icon: '💬',
      tone: 'violet',
      tags: ['AI', '对话', '官方'],
      builtin: true,
      official: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
      keywords: ['ai', 'chat', '对话', '聊天', '问答', 'gpt', 'claude', 'gemini', 'deepseek', 'kimi', '大模型', '助手'],
      permissions: ['network:fetch', 'clipboard:write'],
      features: [
        { name: 'AI 对话', description: '与平台内置模型或自备服务商的模型对话', code: 'main', cmds: ['AI对话', 'AI助手', 'AI聊天', 'AI chat', '对话', 'chat'] },
        { name: '流式回答', description: '回答逐字返回，生成过程中可随时停止' },
        { name: '多会话管理', description: '会话独立保存，可随时切换、重命名与删除' },
        { name: '图片与文件', description: '可粘贴图片、附带文本文件一起提问' },
        { name: '多服务商', description: '支持 OpenAI、Anthropic、Gemini 及各类 OpenAI 兼容网关' }
      ],
      clipboardRules: []
    },
    {
      id: 'store-ai-translate',
      name: 'AI翻译',
      code: 'ai_translate',
      description: '流式 AI 翻译，支持多目标语言、自动识别源语言与格式保留。模型与密钥由后台统一配置，客户端不接触。',
      author: 'ToolZen Official',
      version: '1.0.0',
      category: '效率办公',
      downloads: '内置',
      icon: 'A文',
      tone: 'mint',
      tags: ['AI', '翻译', '官方'],
      builtin: true,
      official: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
      keywords: ['translate', '翻译', 'ai翻译', '英文翻译', '中译英', 'fy'],
      permissions: ['clipboard:read', 'clipboard:write'],
      features: [
        { name: 'AI翻译', description: '流式翻译文本，保留原文的 Markdown 与占位符格式', code: 'main', cmds: ['翻译', 'fy', 'translate', 'ai翻译'] },
        { name: '多目标语言', description: '支持简体、繁体、英、日、韩、法、德、西、俄、葡十种目标语言' },
        { name: '自动识别源语言', description: '默认自动判断源语言，也可以手动指定' }
      ],
      clipboardRules: [
        {
          name: '外文文本',
          pattern: '不含中日韩字符、且含字母的文本（纯数字不算）',
          example: 'Command failed with exit code',
          action: '调用 AI翻译',
          matchType: 'regex',
          regex: '^(?![\\[{<])(?!https?:\\/\\/)[^\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]*[A-Za-z\\u00c0-\\u024f\\u0370-\\u03ff\\u0400-\\u04ff][^\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]*$'
        }
      ]
    }
  ]
}

/**
 * 官方种子入库：以代码内的种子为准，缺失则新增、已存在则回写元数据。
 * 官方插件直接以 published 落库，使其在公开目录可见。
 * 保留库内真实数据：下载量计数与首次入库/发布时间不被种子覆盖。
 * updatedAt 仅在元数据真正变化时才推进，避免每次重启都把插件顶到“最新”。
 * 单个插件写入失败只跳过自己并告警，不影响其余插件与服务启动。
 */
export async function seedOfficialStorePlugins(db: DbClient): Promise<void> {
  const cleanupResult = await db.exec(
    "UPDATE store_plugins SET featured = 0 WHERE featured <> 0 AND (COALESCE(official, 0) = 0 OR published_version IS NULL OR TRIM(published_version) = '')"
  )
  // 清除旧版本允许写入的非官方或未发布推荐标记。
  if (cleanupResult.affectedRows > 0) {
    console.log(`[store] 平台推荐历史数据：清理 ${cleanupResult.affectedRows} 个无效标记`)
  }
  const rows = await db.query<{ code: string }>('SELECT * FROM store_plugins')
  // 库内已有记录（整行：用于比对元数据是否变化）。
  const existing = new Map(rows.map((row) => [row.code, row as Record<string, unknown>]))
  const now = new Date().toISOString()
  // 当前时间。
  let inserted = 0
  // 本次新增数量。
  let refreshed = 0
  // 本次回写数量。
  let failed = 0
  // 本次失败数量。
  for (const item of getStoreCatalogSeed()) {
    const previous = existing.get(item.code)
    // 库内旧记录（不存在表示首次入库）。
    const downloadCount = Number(previous?.download_count || 0)
    // 已累积的真实下载量。
    const featured = Boolean(previous?.featured)
    // 库内的平台推荐标记。与下载量同理：这一列归后台运营，种子里没有它的意见，
    // 不带上就等于每次改动种子元数据都把运营设的推荐状态悄悄抹掉。
    // isOfficialSeedChanged 也刻意不比对它，免得回写与运营设置来回打架。
    const changed = !previous || isOfficialSeedChanged(item, previous)
    // 元数据是否与库内不同。
    if (!changed) continue
    try {
      await writeDevStorePlugin({
        ...item,
        downloadCount,
        featured,
        downloads: downloadCount > 0 ? String(downloadCount) : item.downloads,
        status: 'published',
        authorUserId: 0,
        createdAt: previous ? toIsoString(previous.created_at as Date) : now,
        updatedAt: now,
        publishedAt: previous?.published_at ? toIsoString(previous.published_at as Date) : now,
        publishedVersion: item.version,
        publishedEntryUrl: item.entryUrl
      })
      if (previous) refreshed += 1
      else inserted += 1
    } catch (error) {
      failed += 1
      console.error(`[store] 官方插件 ${item.code} 写入失败：`, error)
    }
  }
  if (inserted || refreshed || failed) {
    console.log(`[store] 官方插件种子：新增 ${inserted} 个，回写 ${refreshed} 个` + (failed ? `，失败 ${failed} 个` : ''))
  }
}

/**
 * 官方种子与库内记录是否存在元数据差异（只比对种子负责的字段，忽略下载量等运行时数据）。
 */
function isOfficialSeedChanged(item: StoreCatalogItem, row: Record<string, unknown>): boolean {
  const sameList = (value: unknown[], raw: unknown): boolean =>
    JSON.stringify(value) === JSON.stringify(parseJsonValue<unknown[]>(raw as string, []))
  // JSON 数组列比对（tags / features / 截图等结构化字段）。
  return !(
    row.name === item.name &&
    row.description === item.description &&
    row.author === item.author &&
    row.version === item.version &&
    row.published_version === item.version &&
    row.category === item.category &&
    row.icon === item.icon &&
    row.tone === item.tone &&
    row.runtime === item.runtime &&
    row.package_hint === item.packageHint &&
    (row.entry_url || undefined) === item.entryUrl &&
    (row.published_entry_url || undefined) === item.entryUrl &&
    (row.homepage || undefined) === item.homepage &&
    Number(row.official || 0) === (item.official ? 1 : 0) &&
    Number(row.builtin || 0) === (item.builtin ? 1 : 0) &&
    row.status === 'published' &&
    row.rating === null &&
    Number(row.rating_count || 0) === 0 &&
    sameList(item.tags, row.tags) &&
    sameList(item.keywords || [], row.keywords) &&
    sameList(item.permissions || [], row.permissions) &&
    // 兼容性声明也算目录内容：改了 requires 而不同步，商店详情会与实际拦截口径不一致。
    Number(item.minApiLevel || 0) === Number(row.min_api_level || 0) &&
    sameList(item.requires || [], row.requires_caps) &&
    sameList(item.optional || [], row.optional_caps) &&
    sameList(item.features, row.features) &&
    sameList(item.clipboardRules, row.clipboard_rules) &&
    sameList(item.screenshots || [], row.screenshots) &&
    sameList(item.changelog || [], row.changelog)
  )
}


/**
 * 开发者记录转公开目录项：仅暴露已发布版本；未发布返回 null。
 */
function toPublicCatalogItem(record: DevStorePluginRecord, origin: string): StoreCatalogItem | null {
  if (!record.publishedVersion || record.status === 'rejected') return null
  const { status: _s, authorUserId: _a, createdAt: _c, reviewNote: _r, publishedVersion, publishedEntryUrl, ...catalog } = record
  // 去除内部字段后的目录项。
  const downloadCount = record.downloadCount || 0
  // 数值下载量。
  return {
    ...catalog,
    version: publishedVersion,
    icon: resolveIconUrl(catalog.icon, origin),
    entryUrl: record.builtin ? undefined : resolveEntryUrl(publishedEntryUrl || record.entryUrl, origin),
    screenshots: resolveMediaList(record.screenshots, origin),
    // 下载量为 0 时保留展示文案（官方 / 内置），避免官方插件显示成 "0"。
    downloads: downloadCount > 0 ? String(downloadCount) : record.downloads || '0',
    downloadCount,
    updatedAt: record.updatedAt,
    publishedAt: record.publishedAt || record.updatedAt
  }
}

/**
 * 公开目录：全部来自 store_plugins 表（官方插件由 seedOfficialStorePlugins 落库），entryUrl 已补全 origin。
 */
async function getMergedStoreCatalog(request: Request, port: number): Promise<StoreCatalogItem[]> {
  const origin = requestOrigin(request, port)
  // 请求源。
  const map = new Map<string, StoreCatalogItem>()
  // code → 目录项。
  const devPlugins = await readDevStorePlugins()
  for (const record of devPlugins) {
    const item = toPublicCatalogItem(record, origin)
    // 公开目录项。
    if (item) map.set(item.code, item)
  }
  return Array.from(map.values())
}

/**
 * 读取请求方客户端自报的 apiLevel。
 *
 * 返回 null 表示「客户端没说」——这涵盖两种情况：老客户端（这套头还不存在），
 * 以及非客户端调用（官网、后台、curl）。
 *
 * **null 必须按「不拦」处理**：老客户端不发这个头，若当成「什么都不支持」，
 * 那么所有没升级的用户会看到整个商店都标着「需升级客户端」——比不加这个机制糟得多。
 * 宁可漏标（用户点进去、打开时才被客户端的运行时闸门拦住并给出提示），不可误标。
 */
function readClientApiLevel(request: Request): number | null {
  const raw = String(request.headers['x-toolzen-api-level'] || '').trim()
  // 客户端自报的级别头。
  if (!raw) return null
  const parsed = Number(raw)
  // 解析结果。
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

/**
 * 给目录项补上「这个客户端能不能跑」的标注。
 *
 * 判定口径与客户端 `evaluatePluginCompatibility` 完全一致（minApiLevel 与 requires 隐含级别取严），
 * 所以商店卡片上的结论与真正打开插件时的结论不会打架。
 *
 * 客户端没报级别时**不做任何标注**（字段全部缺席），客户端按「未知 = 不拦」处理。
 */
function annotateCatalogCompatibility(item: StoreCatalogItem, clientApiLevel: number | null): StoreCatalogItem {
  if (clientApiLevel == null) return item
  const minApiLevel = Number(item.minApiLevel) > 0 ? Math.floor(Number(item.minApiLevel)) : 0
  // 插件声明的级别下限。
  const requires = Array.isArray(item.requires) ? item.requires : []
  // 硬依赖能力清单。
  // requires 隐含的级别：取各能力首次出现级别的最大值。
  const implied = requires.reduce((highest, name) => Math.max(highest, STORE_CAPABILITY_LEVELS[name] || 0), 0)
  const requiredApiLevel = Math.max(minApiLevel, implied)
  // 本客户端缺哪些硬依赖能力。级别表里没有的能力（未来新增）一律算缺——
  // 与客户端判定一致：宁可说「你缺」也不要放行一个注定跑不动的插件。
  const missingCapabilities = requires.filter((name) => {
    const level = STORE_CAPABILITY_LEVELS[name]
    // 该能力的首次出现级别。
    return typeof level !== 'number' || clientApiLevel < level
  })
  const compatible = clientApiLevel >= requiredApiLevel && missingCapabilities.length === 0
  return {
    ...item,
    compatible,
    requiredApiLevel,
    missingCapabilities,
    // 「升级客户端就能用」与「这插件本身有问题」是两种提示，这里给出前者的判据。
    upgradeRecommended: !compatible && clientApiLevel < requiredApiLevel
  }
}

/** 给整份目录补兼容标注（客户端没报级别时原样返回）。 */
function annotateCatalog(catalog: StoreCatalogItem[], clientApiLevel: number | null): StoreCatalogItem[] {
  if (clientApiLevel == null) return catalog
  return catalog.map((item) => annotateCatalogCompatibility(item, clientApiLevel))
}

/**
 * 商店目录排序：recommended（平台推荐 → 官方 → 评分/下载量）/ newest（更新时间）/ hottest（下载量）。
 *
 * 官方权重认的是 `official` / `builtin` 两个真列，**不看作者名**。
 * 早先这里写的是 `/official/i.test(item.author)`：于是任何第三方只要把作者名填成
 * «Xxx Official» 就白捡一档排序加权，而库里那个由种子与后台维护的 official 列反倒没人读。
 * 平台推荐排在普通官方插件之前，由后台运营决定首屏展示优先级。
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
  const featuredScore = (item: StoreCatalogItem): number => (item.featured ? 1 : 0)
  // 平台推荐权重。
  const officialScore = (item: StoreCatalogItem): number => (item.official || item.builtin ? 1 : 0)
  // 官方优先权重。
  return list.sort((a, b) => {
    if (featuredScore(a) !== featuredScore(b)) return featuredScore(b) - featuredScore(a)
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
    minApiLevel: body.minApiLevel ?? existing?.minApiLevel,
    requires: body.requires ?? existing?.requires,
    optional: body.optional ?? existing?.optional,
    features: body.features ?? existing?.features,
    clipboardRules: body.clipboardRules ?? existing?.clipboardRules,
    config: body.config ?? existing?.config,
    homepage: body.homepage ?? existing?.homepage,
    screenshots: body.screenshots ?? existing?.screenshots,
    changelog: body.changelog ?? existing?.changelog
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
    // 兼容性声明直接取 manifest 的值（与 permissions 同一口径）：进本函数之前，
    // 调用方已经做过「body 有就用 body、没有才继承 existing」的合并，这里再回落一次不但多余，
    // 还会让「manifest 里删掉 requires」无法生效——旧值会被悄悄捡回来。
    minApiLevel: manifest.minApiLevel > 0 ? manifest.minApiLevel : undefined,
    requires: manifest.requires.length ? manifest.requires : undefined,
    optional: manifest.optional.length ? manifest.optional : undefined,
    config: Object.keys(manifest.config).length ? manifest.config : existing?.config,
    homepage: manifest.homepage || existing?.homepage,
    screenshots: manifest.screenshots.length ? manifest.screenshots : existing?.screenshots,
    changelog: manifest.changelog.length ? manifest.changelog : existing?.changelog,
    rating: existing?.rating,
    ratingCount: existing?.ratingCount,
    // 平台推荐与官方标记只透传旧值，刻意不从 body 里读：这个函数处理的是开发者自己提交的
    // 元数据，让提交方能给自己挂推荐或官方标就等于把运营决定权交给了被运营的人。
    // 两者只能由 PUT /api/dev/plugins/:code/curation 改。
    featured: existing?.featured,
    official: existing?.official,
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

/** 原子递增公开第三方插件的下载量；未公开、内置或不存在的编码返回 null。 */
async function incrementPublicDownloadCount(code: string): Promise<number | null> {
  const db = getDb()
  // 当前 SQLite 数据库客户端。
  const result = await db.exec(
    `UPDATE store_plugins
     SET download_count = COALESCE(download_count, 0) + 1,
         downloads = CAST(COALESCE(download_count, 0) + 1 AS TEXT)
     WHERE code = ? AND COALESCE(builtin, 0) = 0 AND published_version IS NOT NULL AND TRIM(published_version) <> ''`,
    [code]
  )
  // 原子更新结果。
  if (Number(result.affectedRows || 0) !== 1) return null
  const rows = await db.query<{ download_count: number | null }>(
    'SELECT download_count FROM store_plugins WHERE code = ? LIMIT 1',
    [code]
  )
  // 更新后的下载量。
  return rows.length ? Number(rows[0].download_count || 0) : null
}

/** 查找记录并校验作者权限，管理他人记录必须由调用方显式放行。 */
async function findOwnedRecord(
  code: string,
  user: AuthUser,
  canManageOthers = false
): Promise<{ all: DevStorePluginRecord[]; record: DevStorePluginRecord }> {
  const all = await readDevStorePlugins()
  // 全部记录。
  const record = all.find((item) => item.code === code)
  // 目标记录。
  if (!record) throw new StoreValidationError(['未找到该开发者插件'])
  if (record.authorUserId !== user.id && !canManageOthers) throw new StoreValidationError(['无权操作该插件'])
  return { all, record }
}

/**
 * 注册插件商店相关路由与静态资源。
 */
export function registerStoreRoutes(app: Express, options: StoreModuleOptions): void {
  const { ok, requireAuthenticatedRequest, hasAdminPermission, port } = options
  // 宿主依赖。数据库连接统一走 getDb()，不再由宿主注入。

  /** 下载指定版本的完整插件包，兼容已经解包保存的历史发布版本。 */
  app.get('/store-packages/:code/:version/package.zip', async (request, response) => {
    try {
      const code = String(request.params.code || '')
      // 目标插件编码。
      const version = String(request.params.version || '')
      // 需要下载的明确版本。
      if (!/^[a-zA-Z0-9_-]+$/.test(code) || !/^\d+\.\d+\.\d+$/.test(version)) {
        response.status(404).end()
        return
      }
      const packagesRoot = resolve(getStorePackagesDir())
      // 商店插件的固定保存根目录。
      const directory = resolve(packagesRoot, code, version)
      // 当前版本的包目录。
      if (!directory.startsWith(packagesRoot + sep) || !existsSync(join(directory, 'manifest.json'))
        || !realpathSync(directory).startsWith(realpathSync(packagesRoot) + sep)) {
        response.status(404).end()
        return
      }
      const zip = new JSZip()
      // 本次下载的完整版本压缩包。
      let fileCount = 0
      // 纳入压缩包的文件数量。
      let totalBytes = 0
      // 纳入压缩包的全部文件体积。
      /** 递归收集版本目录内的普通文件，拒绝链接越界和超出包大小的资源。 */
      function collectFiles(current: string, prefix = ''): void {
        for (const item of readdirSync(current, { withFileTypes: true })) { // 保留包内完整目录结构。
          const target = join(current, item.name)
          // 当前资源的磁盘路径。
          const path = prefix + item.name
          // 当前资源在压缩包中的相对路径。
          if (item.isSymbolicLink() || !realpathSync(target).startsWith(realpathSync(directory) + sep)) throw new Error('插件包包含非法链接')
          if (item.isDirectory()) {
            collectFiles(target, path + '/')
          } else if (item.isFile()) {
            fileCount += 1
            totalBytes += statSync(target).size
            if (fileCount > PACKAGE_MAX_FILES || totalBytes > PACKAGE_TOTAL_MAX_BYTES) throw new Error('插件包超过下载大小限制')
            zip.file(path, readFileSync(target))
          }
        }
      }
      collectFiles(directory)
      const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
      // 保留入口、动态模块、样式及图片的完整插件包。
      response.setHeader('Content-Type', 'application/zip')
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      response.send(archive)
    } catch (error) {
      sendStoreError(response, error, '下载插件包失败')
    }
  })

  /** 上传插件包静态托管（.js/.mjs 显式按 ES 模块 MIME 下发）。 */
  app.use('/store-packages', express.static(getStorePackagesDir(), {
    setHeaders: (response, filePath) => {
      const extension = extname(filePath).toLowerCase()
      // 文件扩展名。
      if (extension === '.js' || extension === '.mjs') {
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      }
    }
  }))

  /**
   * 商店分类（公开）。
   *
   * 客户端与官网的分类筛选 pill 都按这份清单渲染，后台改了立刻生效，不用发客户端版本。
   * 插件包校验用的也是同一份，所以「界面上点得到」和「上传得过」永远是同一批分类。
   */
  app.get('/api/store/categories', (_request, response) => {
    response.json(ok({ categories: readStoreCategories() }))
  })

  /** 商店目录列表（公开，无需登录）：官方种子 ∪ 已发布第三方插件。 */
  app.get('/api/store/plugins', async (request, response) => {
    try {
      const keyword = String(request.query.keyword || '').trim().toLowerCase()
      // 搜索词。
      const category = String(request.query.category || '').trim()
      // 分类过滤。
      const sort = String(request.query.sort || 'recommended').trim()
      // 排序方式。
      let items = await getMergedStoreCatalog(request, port)
      // 合并后的目录。
      if (category && category !== '全部' && category !== '已安装') {
        items = items.filter((item) => item.category === category)
      }
      if (keyword) {
        items = items.filter((item) => [item.name, item.description, item.author, item.code, item.packageHint, ...(item.tags || []), ...(item.keywords || [])].join(' ').toLowerCase().includes(keyword))
      }
      // 先过滤再标注：标注是逐项做的，放在过滤之后可以少算一些。
      response.json(ok(annotateCatalog(sortStoreCatalog(items, sort), readClientApiLevel(request))))
    } catch (error) {
      sendStoreError(response, error, '获取商店目录失败')
    }
  })

  /** 商店插件详情（公开）。 */
  app.get('/api/store/plugins/:code', async (request, response) => {
    try {
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const items = await getMergedStoreCatalog(request, port)
      const item = items.find((entry) => entry.code === code)
      // 目录项。
      if (!item) {
        response.status(404).json({ code: 404, message: 'Store plugin not found', data: null })
        return
      }
      // 详情页与列表页用同一套标注，避免卡片说能用、详情页说不能用。
      response.json(ok(annotateCatalogCompatibility(item, readClientApiLevel(request))))
    } catch (error) {
      sendStoreError(response, error, '获取插件详情失败')
    }
  })

  /** 下载计数上报（公开；种子插件为 no-op）。 */
  app.post('/api/store/plugins/:code/download', async (request, response) => {
    try {
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const downloadCount = await incrementPublicDownloadCount(code)
      // 原子更新后的公开下载量；null 表示该编码不可公开计数。
      if (downloadCount !== null) {
        response.json(ok({ code, downloadCount }))
        return
      }
      response.json(ok({ code, downloadCount: null }))
    } catch (error) {
      sendStoreError(response, error, '更新下载计数失败')
    }
  })

  /** 开发者：列出自己提交的插件（管理员可见全部）。 */
  app.get('/api/dev/plugins', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!isStoreDeveloper(user)) {
        response.status(403).json({ code: 403, message: '需要插件开发者权限，请先向管理员申请', data: null })
        return
      }
      const all = await readDevStorePlugins()
      const canViewAll = hasAdminPermission(request, 'plugins.view')
      // 是否可以查看全部插件。
      const plugins = all.filter((item) => item.authorUserId === user.id || canViewAll)
      // 本人或管理员可见列表。
      // 图标要按请求源补全：库里存的是站内相对路径（/store-packages/...），后台页面拿它当 src 时
      // 会以「后台前端自己的域名」去解析，取回来的是页面 HTML 而不是图片，于是显示成裂图。
      // 公开目录（toPublicCatalogItem）一直是补全过的，后台这条路径漏了，这里补齐。
      const origin = requestOrigin(request, port)
      // 当前请求源。
      response.json(ok(plugins.map((item) => ({ ...item, icon: resolveIconUrl(item.icon, origin) }))))
    } catch (error) {
      sendStoreError(response, error, '获取开发者插件列表失败')
    }
  })

  /**
   * 管理员 / 创始人：待审核插件（客户端商店的「审核专区」用）。
   *
   * 与公开目录的区别：这里返回的是**待审版本**本身（status 为 submitted 的记录，
   * entryUrl 指向刚上传、还没发布的那份包），管理员装上就能先跑一遍看内容；
   * 公开目录只暴露已发布版本（toPublicCatalogItem 开头那句 publishedVersion 判断）。
   *
   * 闸门与后台审核页一致：要 plugins.view。非管理员一律 403，不泄露待审内容。
   * 图标按请求源补全（同 /api/dev/plugins：库里存的是站内相对路径，不补全会裂图）。
   */
  app.get('/api/admin/store/review-plugins', requireAuthenticatedRequest, async (request, response) => {
    try {
      if (!hasAdminPermission(request, 'plugins.view')) {
        response.status(403).json({ code: 403, message: '需要插件审核权限', data: null })
        return
      }
      const all = await readDevStorePlugins()
      // 待审记录：状态为 submitted，且确实有可加载的入口。
      const pending = all.filter((item) => item.status === 'submitted' && !item.builtin && item.entryUrl)
      const origin = requestOrigin(request, port)
      // 当前请求源。
      response.json(
        ok(
          pending.map((item) => ({
            ...item,
            icon: resolveIconUrl(item.icon, origin),
            // 待审版本的入口：客户端装上先跑这一份，而不是已发布的旧版本。
            entryUrl: resolveEntryUrl(item.entryUrl, origin),
            screenshots: resolveMediaList(item.screenshots, origin)
          }))
        )
      )
    } catch (error) {
      sendStoreError(response, error, '获取待审核插件失败')
    }
  })

  /** 开发者：创建或更新插件元数据（draft）。 */
  app.post('/api/dev/plugins', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!isStoreDeveloper(user)) {
        response.status(403).json({ code: 403, message: '需要插件开发者权限，请先向管理员申请', data: null })
        return
      }
      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
      // 请求体。
      const all = await readDevStorePlugins()
      // 全部开发者插件。
      const codeHint = readString(body.code)
      // 待写入 code。
      const owned = all.find((item) => item.code === codeHint)
      // 任意作者同 code。
      if (owned && owned.authorUserId !== user.id) {
        response.status(409).json({ code: 409, message: '插件 code 已被占用', data: null })
        return
      }
      if (owned?.builtin) throw new StoreValidationError(['内置插件元数据随客户端版本维护，不能改为远程插件'])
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
      await writeDevStorePlugin(next)
      response.json(ok(next, owned ? '插件已更新' : '插件已创建为 draft'))
    } catch (error) {
      sendStoreError(response, error, '提交失败')
    }
  })

  /**
   * 上传插件包（manifest + 文件）并写盘。
   * 开发者上传后回到 draft 待审；管理员携带 officialUpload 时作为官方远程插件直接发布。
   *
   * 包体两种收法：`application/zip` 直接收整个插件包（后台、一键上传脚本走这条），
   * 官方上传那两个开关走 query；`application/json` 是旧的散文件协议，仍然兼容。
   */
  app.post('/api/dev/plugins/:code/package', requireAuthenticatedRequest, packageZipBodyParser(), async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      const officialUpload = readFlag(request.query.officialUpload)
      // 是否由管理员上传并直接发布官方远程插件。
      if (officialUpload ? !hasAdminPermission(request, 'plugins.official') : !isStoreDeveloper(user)) {
        response.status(403).json({
          code: 403,
          message: officialUpload ? '需要商店管理员权限才能上传官方插件' : '需要插件开发者权限，请先向管理员申请',
          data: null
        })
        return
      }
      if (!Buffer.isBuffer(request.body)) {
        throw new StoreValidationError(['插件包必须以 zip 上传：Content-Type 用 application/zip，请求体是 zip 文件的原始字节'])
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const files = await readPackageZip(request.body)
      // 校验通过的包文件。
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
      const all = await readDevStorePlugins()
      // 全部记录。
      const existing = all.find((item) => item.code === code)
      // 已有记录。
      if (existing && existing.authorUserId !== user.id && !officialUpload) {
        response.status(409).json({ code: 409, message: '插件 code 已被占用', data: null })
        return
      }
      if (existing?.builtin) throw new StoreValidationError(['内置插件随客户端交付，不能上传远程插件包'])
      if (officialUpload && existing && existing.authorUserId !== 0) {
        response.status(409).json({ code: 409, message: '插件 code 已被第三方插件占用，不能改为官方插件', data: null })
        return
      }
      if (!officialUpload && existing?.authorUserId === 0) {
        response.status(409).json({ code: 409, message: '官方插件编码只能通过后台官方插件入口更新', data: null })
        return
      }
      if (existing?.publishedVersion === manifest.version) {
        throw new StoreValidationError([`版本 ${manifest.version} 已发布，内容不可覆盖，请在 manifest 中递增 version`])
      }
      const versionDir = join(getStorePackagesDir(), code, manifest.version)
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
      const resolvedIcon = resolvePackageIcon(manifest.icon, uploadedPaths, versionBase)
      // 图标：包内图片补成版本静态路径，其余原样。
      //
      // 官方上传会立即发布，所以这一刻就把图标换成稳定地址：留在版本路径上的话，
      // 下次发布新版本清理旧目录时，客户端本地存的这个地址就 404 了（启动器上是一张裂图）。
      // 开发者上传先停在 draft，稳定化推迟到管理员发布的那个时点（见 publish 路由）。
      const uploadStableIcon = officialUpload ? publishStablePluginIcon(code, manifest.version, resolvedIcon) : ''
      const now = new Date().toISOString()
      // 当前时间。
      const packageHint = officialUpload ? '官方托管远程 Vue 插件' : existing?.packageHint || '第三方远程 Vue ESM · 商店托管'
      // 商店中展示的插件包来源说明。
      const catalog = normalizeDevStorePayload({ ...manifest, icon: uploadStableIcon || resolvedIcon, entryUrl, screenshots: resolvedScreenshots, packageHint } as unknown as Record<string, unknown>, existing)
      // 由 manifest 驱动的目录字段。
      const featuredFlag = readOptionalFlag(request.query.featured)
      // 本次上传携带的推荐开关；未传时为 undefined，官方插件沿用已有运营配置。
      const officialFeatured = officialUpload
        ? (featuredFlag === undefined ? Boolean(existing?.featured) : featuredFlag)
        : Boolean(catalog.featured)
      // 官方上传可原子设置推荐状态；未传时继承已有官方插件的运营配置。
      const next: DevStorePluginRecord = {
        ...catalog,
        author: officialUpload ? 'ToolZen Official' : catalog.author,
        builtin: false,
        official: officialUpload ? true : catalog.official,
        featured: officialFeatured,
        runtime: 'vue',
        status: officialUpload ? 'published' : 'draft',
        authorUserId: officialUpload ? 0 : existing?.authorUserId || user.id,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        publishedAt: officialUpload ? existing?.publishedAt || now : catalog.publishedAt,
        publishedVersion: officialUpload ? manifest.version : catalog.publishedVersion,
        publishedEntryUrl: officialUpload ? entryUrl : catalog.publishedEntryUrl,
        reviewNote: undefined
      }
      // 官方上传立即进入公开目录；开发者新版本回到 draft，旧发布版本继续可见。
      await writeDevStorePlugin(next)
      response.json(ok(
        next,
        officialUpload
          ? `已上传并发布官方插件 ${code}@${manifest.version}（${files.length} 个文件）`
          : `已上传 ${code}@${manifest.version}（${files.length} 个文件），当前为 draft，提交审核后由管理员发布`
      ))
    } catch (error) {
      sendStoreError(response, error, '上传插件包失败')
    }
  })

  /** 开发者：提交审核（draft → submitted）。 */
  app.post('/api/dev/plugins/:code/submit', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!isStoreDeveloper(user)) {
        response.status(403).json({ code: 403, message: '需要插件开发者权限，请先向管理员申请', data: null })
        return
      }
      const { record } = await findOwnedRecord(String(request.params.code || '').trim(), user)
      // 目标记录。
      if (record.builtin) throw new StoreValidationError(['内置插件不参与远程插件审核'])
      if (!record.entryUrl) throw new StoreValidationError(['尚未上传插件包或登记 entryUrl，无法提交审核'])
      const next: DevStorePluginRecord = { ...record, status: 'submitted', reviewNote: undefined, updatedAt: new Date().toISOString() }
      // 送审后的记录。
      await writeDevStorePlugin(next)
      response.json(ok(next, '已提交审核，等待管理员发布'))
    } catch (error) {
      sendStoreError(response, error, '提交审核失败')
    }
  })

  /** 管理员：发布当前版本（→ published，写入 publishedVersion/publishedEntryUrl）。 */
  app.post('/api/dev/plugins/:code/publish', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!hasAdminPermission(request, 'plugins.publish')) {
        response.status(403).json({ code: 403, message: '缺少插件发布权限', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const all = await readDevStorePlugins()
      // 全部记录。
      const record = all.find((item) => item.code === code)
      // 目标记录。
      if (!record) {
        response.status(404).json({ code: 404, message: '未找到该开发者插件', data: null })
        return
      }
      if (record.builtin) throw new StoreValidationError(['内置插件随客户端版本发布，无需重新发布'])
      if (!record.entryUrl) throw new StoreValidationError(['该插件尚未上传包或登记 entryUrl，无法发布'])
      // 图标换成稳定地址：原本它指向 <code>/<version>/xxx.png，而这个版本目录会在
      // 后续发布新版本时被清理掉。客户端把图标地址存在本地，清理后那个地址就是 404，
      // 启动器磁贴上直接是一张裂图。复制到版本目录外（清理只删版本目录，碰不到它）。
      const stableIcon = publishStablePluginIcon(code, record.version, record.icon)
      const next: DevStorePluginRecord = {
        ...record,
        icon: stableIcon || record.icon,
        status: 'published',
        publishedVersion: record.version,
        publishedEntryUrl: record.entryUrl,
        publishedAt: record.publishedAt || new Date().toISOString(),
        reviewNote: undefined,
        updatedAt: new Date().toISOString()
      }
      // 发布后记录。
      await writeDevStorePlugin(next)
      // 发布成功之后再清旧版本目录，顺序不能反：
      // 先删文件后写库的话，中途失败会留下「库里指向新版、盘上新版文件没写全」的状态，
      // 而那时旧版本已经被删掉了，两边都不可用。现在这样最坏只是漏清一次磁盘。
      const prunedVersions = prunePluginPackageVersions(code, [record.version])
      const prunedHint = prunedVersions.length ? `，已清理旧版本 ${prunedVersions.join('、')}` : ''
      response.json(ok(next, `已发布 ${code}@${record.version} 到商店${prunedHint}`))
    } catch (error) {
      sendStoreError(response, error, '发布失败')
    }
  })

  /** 管理员：驳回（→ rejected，附原因；同时将插件从商城下架）。 */
  app.post('/api/dev/plugins/:code/reject', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!hasAdminPermission(request, 'plugins.review')) {
        response.status(403).json({ code: 403, message: '缺少插件审核权限', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const all = await readDevStorePlugins()
      // 全部记录。
      const record = all.find((item) => item.code === code)
      // 目标记录。
      if (!record) {
        response.status(404).json({ code: 404, message: '未找到该开发者插件', data: null })
        return
      }
      if (record.builtin) throw new StoreValidationError(['内置插件不参与远程插件审核'])
      const reason = readString((request.body as Record<string, unknown> | undefined)?.reason).slice(0, 300)
      // 驳回原因。
      const next: DevStorePluginRecord = {
        ...record,
        status: 'rejected',
        publishedVersion: undefined,
        publishedEntryUrl: undefined,
        // 驳回后撤掉平台推荐，避免已下架插件继续占用推荐位置。
        featured: false,
        reviewNote: reason || '未通过审核',
        updatedAt: new Date().toISOString()
      }
      // 驳回并下架后的记录。
      await writeDevStorePlugin(next)
      response.json(ok(next, '已驳回'))
    } catch (error) {
      sendStoreError(response, error, '驳回失败')
    }
  })

  /**
   * 管理员：下架已发布的插件。
   *
   * 实现就是清空 publishedVersion / publishedEntryUrl——toPublicCatalogItem 开头那句
   * `if (!record.publishedVersion) return null` 会让它立刻从 /api/store/plugins 消失。
   * 刻意复用这个现成机制，而不是新加一个 'unpublished' 状态：客户端认的是目录里有没有它，
   * 加状态枚举等于要求已经装在用户机器上的旧版客户端认识一个它没见过的值。
   *
   * 已经装了这个插件的用户不受影响：客户端装完是本地记录，不会因为目录里少了一项就卸载。
   * status 回 draft 而不是 rejected：作者改一版重新送审就能再上架，rejected 是审核结论，
   * 下架是运营动作，两者混在一起会让作者以为自己的插件出了合规问题。
   */
  app.post('/api/dev/plugins/:code/unpublish', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!hasAdminPermission(request, 'plugins.publish')) {
        response.status(403).json({ code: 403, message: '缺少插件上下架权限', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const all = await readDevStorePlugins()
      // 全部记录。
      const record = all.find((item) => item.code === code)
      // 目标记录。
      if (!record) {
        response.status(404).json({ code: 404, message: '未找到该开发者插件', data: null })
        return
      }
      if (record.builtin) throw new StoreValidationError(['内置插件随客户端交付，不能从商店单独下架'])
      if (!record.publishedVersion) throw new StoreValidationError(['该插件当前不在商店里，无需下架'])

      const reason = readString((request.body as Record<string, unknown> | undefined)?.reason).slice(0, 300)
      // 下架原因。
      const next: DevStorePluginRecord = {
        ...record,
        status: 'draft',
        publishedVersion: undefined,
        publishedEntryUrl: undefined,
        // 下架的同时撤掉平台推荐：不在商店里的插件不能继续占用推荐位置，
        // 重新发布后如需推荐，由运营再次开启。
        featured: false,
        reviewNote: reason || '已由管理员下架',
        updatedAt: new Date().toISOString()
      }
      // 下架后记录。
      await writeDevStorePlugin(next)
      response.json(ok(next, `已将 ${code} 从商店下架`))
    } catch (error) {
      sendStoreError(response, error, '下架失败')
    }
  })

  /**
   * 管理员：编辑运营属性（分类 / 平台推荐 / 官方标记）。
   *
   * 与 POST /api/dev/plugins 分开：那条路是作者改自己的元数据，这三项则是平台对插件的定位，
   * 不能由被运营的一方自己填（见 normalizeDevStorePayload 里的说明）。
   * 三个字段都可选，只改传上来的那些。
   */
  app.put('/api/dev/plugins/:code/curation', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!hasAdminPermission(request, 'plugins.operate')) {
        response.status(403).json({ code: 403, message: '缺少插件运营权限', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const all = await readDevStorePlugins()
      // 全部记录。
      const record = all.find((item) => item.code === code)
      // 目标记录。
      if (!record) {
        response.status(404).json({ code: 404, message: '未找到该开发者插件', data: null })
        return
      }

      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
      // 请求体。
      const next: DevStorePluginRecord = { ...record, updatedAt: new Date().toISOString() }
      // 改动后的记录。

      if (body.category !== undefined) {
        const category = readString(body.category)
        // 目标分类。
        const categories = readStoreCategories()
        // 当前生效的商店分类。
        // 只收后台配过的分类：客户端与官网的筛选 pill 是按这份清单渲染的，
        // 写进一个清单外的分类，插件会落到一个用户点不到的格子里。
        if (!categories.includes(category)) {
          throw new StoreValidationError([`category 必须是以下之一：${categories.join('、')}`])
        }
        next.category = category
      }
      if (record.builtin) next.official = true
      else if (body.official !== undefined) next.official = Boolean(body.official)
      if (body.featured !== undefined) next.featured = Boolean(body.featured)
      if (next.featured && !next.official) {
        throw new StoreValidationError(['只有官方插件可以加入平台推荐'])
      }
      if (next.featured && !next.publishedVersion) {
        throw new StoreValidationError(['插件发布后才能加入平台推荐'])
      }

      await writeDevStorePlugin(next)
      response.json(ok(next, '已更新运营属性'))
    } catch (error) {
      sendStoreError(response, error, '更新运营属性失败')
    }
  })

  /** 开发者/管理员：删除插件记录与已上传包（同时从目录移除）。 */
  app.delete('/api/dev/plugins/:code', requireAuthenticatedRequest, async (request, response) => {
    try {
      const user = getAuthUser(request)
      // 当前用户。
      if (!user) {
        response.status(401).json({ code: 401, message: 'Unauthorized', data: null })
        return
      }
      if (!isStoreDeveloper(user)) {
        response.status(403).json({ code: 403, message: '需要插件开发者权限，请先向管理员申请', data: null })
        return
      }
      const code = String(request.params.code || '').trim()
      // 插件编码。
      const canDeleteOthers = hasAdminPermission(request, 'plugins.delete')
      // 是否可以删除其他作者的插件。
      const { record } = await findOwnedRecord(code, user, canDeleteOthers)
      // 目标记录。
      if (record.builtin) throw new StoreValidationError(['内置插件随客户端交付，不能从后台删除'])
      await deleteDevStorePlugin(code)
      rmSync(join(getStorePackagesDir(), code), { recursive: true, force: true })
      response.json(ok(record, '已删除插件及其包文件'))
    } catch (error) {
      sendStoreError(response, error, '删除失败')
    }
  })

  /** 管理员：分类清单（含每个分类下现存插件数）。 */
  app.get('/api/admin/plugin-categories', requireAuthenticatedRequest, async (request, response) => {
    try {
      if (!hasAdminPermission(request, 'plugins.view')) {
        response.status(403).json({ code: 403, message: '缺少插件查看权限', data: null })
        return
      }
      response.json(ok(await listStoreCategoriesWithCounts()))
    } catch (error) {
      sendStoreError(response, error, '读取分类失败')
    }
  })

  /** 管理员：新增分类。排到末尾，需要换位时再调下面的移动接口。 */
  app.post('/api/admin/plugin-categories', requireAuthenticatedRequest, async (request, response) => {
    try {
      if (!hasAdminPermission(request, 'plugins.operate')) {
        response.status(403).json({ code: 403, message: '缺少插件运营权限', data: null })
        return
      }
      const name = normalizeCategoryName((request.body as Record<string, unknown>)?.name)
      // 规范化后的分类名。
      const duplicated = listStoreCategories().find((item) => item.name === name)
      // 同名分类。
      if (duplicated) throw new StoreValidationError(['分类「' + name + '」已经存在'])
      const db = getDb()
      const nextOrder = listStoreCategories().reduce((max, item) => Math.max(max, item.sortOrder + 1), 0)
      // 排到现有分类之后。
      const now = new Date().toISOString()
      // 当前时间。
      await db.exec('INSERT INTO store_categories (name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?)', [name, nextOrder, now, now])
      await loadStoreCategories(db)
      response.json(ok(await listStoreCategoriesWithCounts(), '已新增分类「' + name + '」'))
    } catch (error) {
      sendStoreError(response, error, '新增分类失败')
    }
  })

  /**
   * 管理员：改名。
   *
   * 只改这份清单，不动已经在用旧名字的插件——改名是个批量写，静默改掉别人的分类不合适。
   * 接口把「还有几个插件用着旧名字」一并回给前端，页面据此提示要不要去插件列表逐个改。
   */
  app.put('/api/admin/plugin-categories/:id', requireAuthenticatedRequest, async (request, response) => {
    try {
      if (!hasAdminPermission(request, 'plugins.operate')) {
        response.status(403).json({ code: 403, message: '缺少插件运营权限', data: null })
        return
      }
      const record = findStoreCategory(request.params.id)
      // 目标分类。
      if (!record) {
        response.status(404).json({ code: 404, message: '分类不存在', data: null })
        return
      }
      const name = normalizeCategoryName((request.body as Record<string, unknown>)?.name)
      // 规范化后的分类名。
      const duplicated = listStoreCategories().find((item) => item.name === name && item.id !== record.id)
      // 同名的另一个分类。
      if (duplicated) throw new StoreValidationError(['分类「' + name + '」已经存在'])
      const previousName = record.name
      // 改名前的名字。
      const stalePlugins = previousName === name ? 0 : ((await countPluginsByCategory()).get(previousName) || 0)
      // 用着旧名字的插件数量（改名后它们会落到清单外）；没改名就不算。
      const db = getDb()
      await db.exec('UPDATE store_categories SET name = ?, updated_at = ? WHERE id = ?', [name, new Date().toISOString(), record.id])
      await loadStoreCategories(db)
      response.json(ok(
        { categories: await listStoreCategoriesWithCounts(), previousName, stalePlugins },
        stalePlugins > 0
          ? `已改名为「${name}」，另有 ${stalePlugins} 个插件仍写着旧分类「${previousName}」，可在插件列表里逐个改`
          : `已改名为「${name}」`
      ))
    } catch (error) {
      sendStoreError(response, error, '修改分类失败')
    }
  })

  /**
   * 管理员：与前一个/后一个分类换位。
   *
   * 顺序就是客户端那排 pill 的顺序，所以只提供「上下移一位」这一个动作：
   * 列表页的 ↑↓ 按钮直接对应它，不必让运营去填排序值。
   */
  app.post('/api/admin/plugin-categories/:id/move', requireAuthenticatedRequest, async (request, response) => {
    try {
      if (!hasAdminPermission(request, 'plugins.operate')) {
        response.status(403).json({ code: 403, message: '缺少插件运营权限', data: null })
        return
      }
      const record = findStoreCategory(request.params.id)
      // 目标分类。
      if (!record) {
        response.status(404).json({ code: 404, message: '分类不存在', data: null })
        return
      }
      const direction = String((request.body as Record<string, unknown>)?.direction || '').trim()
      // 移动方向。
      if (direction !== 'up' && direction !== 'down') throw new StoreValidationError(['direction 只支持 up / down'])
      const ordered = listStoreCategories()
      // 当前顺序。
      const index = ordered.findIndex((item) => item.id === record.id)
      // 目标分类的下标。
      const swapWith = ordered[direction === 'up' ? index - 1 : index + 1]
      // 要换位的邻居。
      if (swapWith) {
        const db = getDb()
        const now = new Date().toISOString()
        // 当前时间。
        // 两步都写同一个 sort_order 会撞唯一索引（没有那个索引，但语义上也不该有并存的两步），
        // 所以先把邻居挪到一个临时值上再落位。
        await db.exec('UPDATE store_categories SET sort_order = ?, updated_at = ? WHERE id = ?', [record.sortOrder, now, swapWith.id])
        await db.exec('UPDATE store_categories SET sort_order = ?, updated_at = ? WHERE id = ?', [swapWith.sortOrder, now, record.id])
        await loadStoreCategories(db)
      }
      response.json(ok(await listStoreCategoriesWithCounts(), swapWith ? '顺序已调整' : '已经在边界上'))
    } catch (error) {
      sendStoreError(response, error, '调整顺序失败')
    }
  })

  /**
   * 管理员：删除分类。
   *
   * 还有插件在用就先拦住，把数量回给前端让运营确认；force=true 才真的删。
   * 删掉只是从清单里去掉，那些插件保留自己的分类文字，在「所有分类」下仍然看得到。
   */
  app.delete('/api/admin/plugin-categories/:id', requireAuthenticatedRequest, async (request, response) => {
    try {
      if (!hasAdminPermission(request, 'plugins.operate')) {
        response.status(403).json({ code: 403, message: '缺少插件运营权限', data: null })
        return
      }
      const record = findStoreCategory(request.params.id)
      // 目标分类。
      if (!record) {
        response.status(404).json({ code: 404, message: '分类不存在', data: null })
        return
      }
      const force = String(request.query.force || '') === '1'
      // 是否确认连正在使用的分类一起删。
      const inUse = (await countPluginsByCategory()).get(record.name) || 0
      // 当前有多少插件写着这个名字。
      if (!force && inUse > 0) {
        response.status(409).json({
          code: 409,
          message: `还有 ${inUse} 个插件在用「${record.name}」，确认删除请再点一次`,
          data: { pluginCount: inUse, name: record.name }
        })
        return
      }
      const db = getDb()
      await db.exec('DELETE FROM store_categories WHERE id = ?', [record.id])
      await loadStoreCategories(db)
      response.json(ok(await listStoreCategoriesWithCounts(), '已删除分类「' + record.name + '」'))
    } catch (error) {
      sendStoreError(response, error, '删除分类失败')
    }
  })
}
