import type { Request } from 'express'
import { getSettingBoolean, getSettingString } from './settings'

/** 返回官网使用的规范根地址。 */
function resolveSiteOrigin(request: Pick<Request, 'protocol' | 'get'>): string {
  const configured = getSettingString('SITE_PUBLIC_URL').replace(/\/+$/, '')
  // 后台配置的官网公开地址。
  if (configured) return configured
  const host = request.get('host') || 'localhost'
  // 当前请求主机。
  return `${request.protocol}://${host}`
}

/** 生成搜索引擎爬取规则。 */
export function buildRobotsTxt(request: Pick<Request, 'protocol' | 'get'>): string {
  const origin = resolveSiteOrigin(request)
  // 官网根地址。
  if (!getSettingBoolean('SITE_SEO_INDEXABLE')) return 'User-agent: *\nDisallow: /\n'
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /api/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    ''
  ].join('\n')
}

/** 生成官网公开页面站点地图。 */
export function buildSitemapXml(request: Pick<Request, 'protocol' | 'get'>): string {
  const origin = resolveSiteOrigin(request)
  // 官网根地址。
  const paths = ['/', '/plugins', '/download']
  // 可收录页面路径。
  const body = paths.map((path, index) => {
    const priority = index === 0 ? '1.0' : '0.8'
    // 页面优先级。
    return `  <url>\n    <loc>${escapeXml(origin + path)}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>${priority}</priority>\n  </url>`
  }).join('\n')
  // 站点地图条目。
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`
}

/** 转义 XML 文本中的保留字符。 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}
