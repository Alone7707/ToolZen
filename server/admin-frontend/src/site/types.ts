/**
 * 官网用到的服务端契约类型。
 *
 * 与 src/types.ts 同一口径：手抄服务端形状、把字符串字段收窄成字面量联合，不做跨包 import。
 * 官网只消费公开接口，所以这里只有发布记录一种类型。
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
