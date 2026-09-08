import { reactive, readonly } from 'vue'

/** 官网文案配置，与服务端公开站点配置接口保持一致。 */
export type SiteSettings = {
  SITE_NAME: string
  SITE_HERO_TITLE: string
  SITE_HERO_SUBTITLE: string
  SITE_HERO_NOTE: string
  SITE_PRIMARY_CTA: string
  SITE_PRIMARY_URL: string
  SITE_SECONDARY_CTA: string
  SITE_SECONDARY_URL: string
  SITE_HERO_IMAGE: string
  SITE_HERO_IMAGE_LIGHT: string
  SITE_HERO_IMAGE_DARK: string
  SITE_FEATURE_TITLE: string
  SITE_FEATURE_SUBTITLE: string
  SITE_DOWNLOAD_TITLE: string
  SITE_DOWNLOAD_SUBTITLE: string
  SITE_FOOTER_TEXT: string
  SITE_PUBLIC_URL: string
  SITE_SEO_TITLE: string
  SITE_SEO_DESCRIPTION: string
  SITE_SEO_KEYWORDS: string
  SITE_SEO_OG_IMAGE: string
  SITE_SEO_INDEXABLE: string
  SITE_DOWNLOAD_SEO_TITLE: string
  SITE_DOWNLOAD_SEO_DESCRIPTION: string
  SITE_PLUGIN_SEO_TITLE: string
  SITE_PLUGIN_SEO_DESCRIPTION: string
}

/** 官网初始配置，接口返回前保证页面具备可展示内容。 */
export const DEFAULT_SETTINGS: SiteSettings = {
  SITE_NAME: 'ToolZen',
  SITE_HERO_TITLE: '把复杂工作，\n变成顺手的一键',
  SITE_HERO_SUBTITLE: '一套轻巧、可扩展的桌面工具箱，让编码、格式转换与日常整理都更快完成。',
  SITE_HERO_NOTE: '为开发者、创作者和效率派打造',
  SITE_PRIMARY_CTA: '立即下载',
  SITE_PRIMARY_URL: '/download',
  SITE_SECONDARY_CTA: '看看插件',
  SITE_SECONDARY_URL: '/plugins',
  SITE_HERO_IMAGE: '',
  SITE_HERO_IMAGE_LIGHT: '',
  SITE_HERO_IMAGE_DARK: '',
  SITE_FEATURE_TITLE: '一个安静但强大的工具工作台',
  SITE_FEATURE_SUBTITLE: '把常用能力收进一个顺手的入口，也给每个团队留出继续扩展的空间。',
  SITE_DOWNLOAD_TITLE: '把下一件事做得更快',
  SITE_DOWNLOAD_SUBTITLE: '下载 ToolZen，打开桌面上的新工作台。',
  SITE_FOOTER_TEXT: '让每一次点击，都更接近完成。',
  SITE_PUBLIC_URL: '',
  SITE_SEO_TITLE: '',
  SITE_SEO_DESCRIPTION: 'ToolZen 是一套轻巧、可扩展的桌面工具箱，把编码解码、哈希计算、格式转换等常用能力收进一个入口，并支持用插件继续扩展。配置与数据默认留在本机。',
  SITE_SEO_KEYWORDS: '桌面工具箱,效率工具,插件扩展,编码解码,哈希计算,格式转换,开发者工具',
  SITE_SEO_OG_IMAGE: '',
  SITE_SEO_INDEXABLE: 'true',
  SITE_DOWNLOAD_SEO_TITLE: '',
  SITE_DOWNLOAD_SEO_DESCRIPTION: '下载 ToolZen 桌面端，支持 Windows、macOS 与 Linux 的 x64 与 ARM64 架构，并内置自动更新。',
  SITE_PLUGIN_SEO_TITLE: '',
  SITE_PLUGIN_SEO_DESCRIPTION: ''
}

/** 内置产品截图，SITE_HERO_IMAGE_* 都留空时使用。 */
export const BUILTIN_HERO_IMAGE_LIGHT = '/product-light.png'
export const BUILTIN_HERO_IMAGE_DARK = '/product-dark.png'

const state = reactive<SiteSettings>({ ...DEFAULT_SETTINGS })
// 当前官网配置。

/** 官网配置单例。 */
export const siteSettings = readonly(state)

/** 用服务端返回的配置覆盖当前值，忽略缺失或非字符串字段。 */
export function applySiteSettings(patch: Partial<SiteSettings> | null | undefined): void {
  if (!patch) return
  for (const key of Object.keys(state) as (keyof SiteSettings)[]) {
    const value = patch[key]
    // 服务端给出的配置值。
    if (typeof value === 'string') state[key] = value
  }
}

/** 把首屏主标题按换行拆成普通文字与强调文字。 */
export function splitHeroTitle(title: string): { lead: string; emphasis: string } {
  const parts = String(title).split(/\r?\n/)
  // 按换行拆开的标题段落。
  return { lead: parts[0] || '', emphasis: parts.slice(1).join(' ') }
}

/** 返回当前年份供页脚展示。 */
export function currentYear(): string {
  return String(new Date().getFullYear())
}
