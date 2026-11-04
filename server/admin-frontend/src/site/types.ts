/**
 * 官网用到的服务端契约类型。
 *
 * 与 src/types.ts 同一口径：手抄服务端形状、把字符串字段收窄成字面量联合，不做跨包 import。
 * 官网只消费公开接口，所以这里只有发布记录与插件目录两种类型。
 */

/** 发布包所属平台。与服务端 VALID_PLATFORMS 一致。 */
export type ReleasePlatform = 'win32' | 'darwin' | 'linux'

/** 发布包所属架构。服务端已把 amd64 / x86_64 / aarch64 归一化到这两个值。 */
export type ReleaseArch = 'x64' | 'arm64'

/**
 * GET /api/app/releases 的单条记录，对应服务端 AppReleaseDescriptor。
 *
 * 只列官网真正读的字段。服务端还会返回 notes / sha256 / status / isLatest / createdAt 等，
 * 官网不展示，不抄进来——抄了就等于承诺维护，而这些字段变了官网并不需要跟着改。
 */
export type AppRelease = {
  id: number
  version: string
  platform: ReleasePlatform
  arch: ReleaseArch
  fileName: string
  sizeBytes: number
  /**
   * 下载地址，**可能为 null**。
   *
   * 历史版本被清理（每个平台架构只保留最近两版）或早期「只登记直链」的老记录，
   * 盘上已经没有文件了。null 的条目必须过滤掉，否则用户点到的是必然 404 的链接。
   */
  downloadUrl: string | null
  publishedAt: string | null
}

/**
 * GET /api/store/plugins 的单条记录，对应服务端 StoreCatalogItem。
 *
 * 官网插件页直接展示官方与社区目录，因此保留功能点和剪贴板规则等公开字段。
 */
export type StorePlugin = {
  id: string
  code: string
  name: string
  description: string
  author: string
  version: string
  category: string
  /** 图标字符（emoji 或符号）。第三方也可能给空串。 */
  icon: string
  /** 随客户端内置。官方那四个为 true，社区插件为 false / 缺省。 */
  builtin?: boolean
  /** 官方出品。 */
  official?: boolean
  /** 平台推荐。 */
  featured?: boolean
  /** 插件运行时。 */
  runtime?: 'vue' | 'builtin'
  /** 功能点及其触发指令。 */
  features?: StoreFeature[]
  /** 剪贴板自动识别规则。 */
  clipboardRules?: StoreClipboardRule[]
  /** 插件包提示。 */
  packageHint?: string
  /** 声明的权限编码，见 docs/plugin-spec.md 的白名单。 */
  permissions?: string[]
}

/** 插件功能点。 */
export type StoreFeature = {
  name: string
  description: string
  code?: string
  cmds?: StoreFeatureCommand[]
}

/** 功能点的触发指令。 */
export type StoreFeatureCommand = string | { type: 'regex'; match: string; flags?: string } | { type: 'over'; minLength?: number; maxLength?: number } | { type: 'img' } | { type: 'file'; /** 可选文件扩展名列表，含点且忽略大小写。 */ extensions?: string[] }

/** 剪贴板自动识别规则。 */
export type StoreClipboardRule = {
  name: string
  pattern: string
  example: string
  action: string
  matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color' | 'image' | 'file'
  /** 文件规则的可选扩展名列表；配置后排除目录。 */
  extensions?: string[]
  regex?: string
  regexFlags?: string
}
