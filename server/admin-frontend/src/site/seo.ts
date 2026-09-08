import { BUILTIN_HERO_IMAGE_LIGHT, siteSettings, splitHeroTitle } from './settings'

/** 官网页面元信息。 */
type SiteMeta = {
  title: string
  description: string
  image: string
  canonicalPath: string | null
}

/** 官网 SEO 管理的结构化数据脚本 id。 */
const STRUCTURED_DATA_ID = 'toolzen-site-structured-data'
// 统一管理脚本节点，路由切换时先移除旧数据。

/** 判断路径是否属于后台。 */
function isAdminPath(path: string): boolean {
  return path === '/admin' || path.startsWith('/admin/')
}

/** 归一化官网路由路径，去掉末尾斜杠但保留根路径。 */
function normalizeSitePath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

/** 返回当前官网页面对应的 SEO 文案。 */
function resolveSiteMeta(path: string): SiteMeta {
  const brand = siteSettings.SITE_NAME || 'ToolZen'
  // 当前品牌名。
  const hero = splitHeroTitle(siteSettings.SITE_HERO_TITLE)
  // 首屏标题拆分结果。
  const defaultImage = siteSettings.SITE_HERO_IMAGE_LIGHT || siteSettings.SITE_HERO_IMAGE || BUILTIN_HERO_IMAGE_LIGHT
  // 官网默认分享图。
  if (path === '/') {
    return {
      title: siteSettings.SITE_SEO_TITLE || `${brand} - ${hero.lead}${hero.emphasis}`,
      description: siteSettings.SITE_SEO_DESCRIPTION || siteSettings.SITE_HERO_SUBTITLE,
      image: siteSettings.SITE_SEO_OG_IMAGE || defaultImage,
      canonicalPath: '/'
    }
  }
  if (path === '/download') {
    return {
      title: siteSettings.SITE_DOWNLOAD_SEO_TITLE || `下载 ${brand} - Windows / macOS / Linux`,
      description: siteSettings.SITE_DOWNLOAD_SEO_DESCRIPTION || siteSettings.SITE_DOWNLOAD_SUBTITLE,
      image: siteSettings.SITE_SEO_OG_IMAGE || defaultImage,
      canonicalPath: '/download'
    }
  }
  if (path === '/plugins') {
    return {
      title: siteSettings.SITE_PLUGIN_SEO_TITLE || `${brand} 插件 - 官方插件与插件开发`,
      description: siteSettings.SITE_PLUGIN_SEO_DESCRIPTION || `${brand} 的官方插件、插件唤起方式与剪贴板自动识别规则，以及用 Vue 3 写一个插件并上架到插件商店的完整流程。`,
      image: siteSettings.SITE_SEO_OG_IMAGE || defaultImage,
      canonicalPath: '/plugins'
    }
  }
  return {
    title: `页面不存在 - ${brand}`,
    description: '',
    image: siteSettings.SITE_SEO_OG_IMAGE || defaultImage,
    canonicalPath: null
  }
}

/** 将站点相对地址转换为绝对地址。 */
function resolveAbsoluteUrl(origin: string, value: string): string {
  if (!value) return ''
  if (/^(?:https?:)?\/\//i.test(value)) return value
  return origin + (value.startsWith('/') ? value : '/' + value)
}

/** 更新或移除一个 meta 标签。 */
function updateMeta(attribute: 'name' | 'property', key: string, content: string): void {
  const meta = Array.from(document.head.querySelectorAll('meta')).find((item) => item.getAttribute(attribute) === key)
  // 当前目标标签。
  if (!content) {
    meta?.remove()
    return
  }
  const target = meta || document.createElement('meta')
  // 待写入的标签。
  if (!meta) {
    target.setAttribute(attribute, key)
    document.head.append(target)
  }
  target.setAttribute('content', content)
}

/** 更新官网 canonical 链接。 */
function updateCanonical(href: string): void {
  const link = document.head.querySelector('link[rel="canonical"]')
  // 当前 canonical 标签。
  if (!href) {
    link?.remove()
    return
  }
  const target = link || document.createElement('link')
  // 待写入的链接。
  if (!link) {
    target.setAttribute('rel', 'canonical')
    document.head.append(target)
  }
  target.setAttribute('href', href)
}

/** 生成官网结构化数据。 */
function buildStructuredData(path: string, meta: SiteMeta, origin: string): unknown[] {
  const application = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: siteSettings.SITE_NAME || 'ToolZen',
    description: meta.description,
    url: origin + '/',
    image: resolveAbsoluteUrl(origin, meta.image),
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Windows, macOS, Linux',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
    downloadUrl: origin + '/download'
  }
  // 应用结构化数据。
  if (path === '/' ) {
    return [application, { '@context': 'https://schema.org', '@type': 'WebSite', name: siteSettings.SITE_NAME || 'ToolZen', url: origin + '/', inLanguage: 'zh-CN' }]
  }
  const leaf = path === '/download' ? { name: '下载', path: '/download' } : { name: '插件', path: '/plugins' }
  // 当前页面的面包屑末级。
  return [application, {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: '首页', item: origin + '/' },
      { '@type': 'ListItem', position: 2, name: leaf.name, item: origin + leaf.path }
    ]
  }]
}

/** 更新官网页面标题、分享信息、canonical 与结构化数据。 */
export function syncSiteSeo(path: string): void {
  if (isAdminPath(path)) return
  const normalizedPath = normalizeSitePath(path)
  // 归一化后的官网路径。
  const meta = resolveSiteMeta(normalizedPath)
  // 当前页面元信息。
  const configuredOrigin = siteSettings.SITE_PUBLIC_URL.replace(/\/+$/, '')
  // 后台配置的官网公开地址。
  const origin = configuredOrigin || window.location.origin
  // 当前官网根地址。
  const canonical = meta.canonicalPath ? origin + meta.canonicalPath : ''
  // 当前页面规范地址。
  const indexable = siteSettings.SITE_SEO_INDEXABLE.toLowerCase() === 'true' && Boolean(meta.canonicalPath)
  // 是否允许搜索引擎收录。
  document.title = meta.title
  updateMeta('name', 'description', meta.description)
  updateMeta('name', 'keywords', siteSettings.SITE_SEO_KEYWORDS)
  updateMeta('name', 'robots', indexable ? '' : 'noindex, nofollow')
  updateMeta('property', 'og:type', 'website')
  updateMeta('property', 'og:site_name', siteSettings.SITE_NAME || 'ToolZen')
  updateMeta('property', 'og:title', meta.title)
  updateMeta('property', 'og:description', meta.description)
  updateMeta('property', 'og:url', canonical || origin + window.location.pathname)
  updateMeta('property', 'og:image', resolveAbsoluteUrl(origin, meta.image))
  updateMeta('property', 'og:locale', 'zh_CN')
  updateMeta('name', 'twitter:card', 'summary_large_image')
  updateMeta('name', 'twitter:title', meta.title)
  updateMeta('name', 'twitter:description', meta.description)
  updateMeta('name', 'twitter:image', resolveAbsoluteUrl(origin, meta.image))
  updateCanonical(canonical)

  const previous = document.head.querySelector(`script#${STRUCTURED_DATA_ID}`)
  // 上一次生成的结构化数据。
  if (previous) previous.remove()
  if (meta.canonicalPath) {
    const script = document.createElement('script')
    // 当前结构化数据脚本。
    script.id = STRUCTURED_DATA_ID
    script.type = 'application/ld+json'
    script.textContent = JSON.stringify(buildStructuredData(normalizedPath, meta, origin))
    document.head.append(script)
  }
}
