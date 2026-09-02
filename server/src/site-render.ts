import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getSettingBoolean, getSettingString } from './settings'

/**
 * 官网 HTML 的服务端注入。
 *
 * 官网是「构建期预渲染 + 响应时注入」：`pnpm site:build` 把 Vue 应用渲染成
 * server/public/site-templates/ 下的静态模板，文案位置留 `__SITE_XXX__` 占位符、
 * `<head>` 里留 `<!--SITE_HEAD-->`、`</body>` 前留 `<!--SITE_STATE-->`；本模块在每个请求里
 * 把占位符换成库里的真值、把 SEO 标签塞进 head、把同一份配置写进 window.__SITE__。
 *
 * 为什么不做运行时 SSR：官网只有三个页面、内容全来自配置，跑一遍 renderToString 换来的
 * 只是把构建期的活儿挪到每个请求上。也不做纯 SPA + JS 改 meta：那样爬虫拿到的首屏是空壳。
 *
 * 为什么不在构建期把文案也定死：文案是后台可改的，定死就得每改一次文案重新构建镜像。
 *
 * 三处联动，加减 SITE_* 键要一起改：
 *   - server/src/settings.ts             —— 配置定义与兜底值
 *   - admin-frontend/src/site/settings.ts —— 前端契约、DEFAULT_SETTINGS、PLACEHOLDER_SETTINGS
 *   - 本文件的 TEXT_PLACEHOLDERS
 */

/** 官网页面。与 admin-frontend/src/site/router.ts 的 PRERENDER_ROUTES 一一对应。 */
export type SitePage = 'home' | 'plugins' | 'download' | 'notFound'

/** 页面到预渲染模板文件名的映射。 */
const TEMPLATE_FILES: Record<SitePage, string> = {
  home: 'index.html',
  plugins: 'plugins.html',
  download: 'download.html',
  notFound: '404.html'
}

/**
 * 允许公开的官网配置键。
 *
 * 这份清单同时是 /api/app/site 的返回字段与 window.__SITE__ 的注入字段——两者必须一致，
 * 否则 vite dev（走接口）和生产（走注入）会拿到不同的配置。清单里只能有展示用文案，
 * 任何密钥类配置进了这里就等于公开。
 */
export const SITE_PUBLIC_KEYS = [
  'SITE_NAME',
  'SITE_HERO_TITLE',
  'SITE_HERO_SUBTITLE',
  'SITE_HERO_NOTE',
  'SITE_PRIMARY_CTA',
  'SITE_PRIMARY_URL',
  'SITE_SECONDARY_CTA',
  'SITE_SECONDARY_URL',
  'SITE_HERO_IMAGE',
  'SITE_HERO_IMAGE_LIGHT',
  'SITE_HERO_IMAGE_DARK',
  'SITE_FEATURE_TITLE',
  'SITE_FEATURE_SUBTITLE',
  'SITE_DOWNLOAD_TITLE',
  'SITE_DOWNLOAD_SUBTITLE',
  'SITE_FOOTER_TEXT'
] as const

/** 内置产品截图。与 admin-frontend/src/site/settings.ts 的 BUILTIN_HERO_IMAGE_* 同值。 */
const BUILTIN_HERO_IMAGE_LIGHT = '/product-light.png'
const BUILTIN_HERO_IMAGE_DARK = '/product-dark.png'

/** 官网公开配置快照。 */
export type SitePublicSettings = Record<(typeof SITE_PUBLIC_KEYS)[number], string>

/** 读一份官网公开配置。在调用点读，后台改完下一个请求就生效。 */
export function readSitePublicSettings(): SitePublicSettings {
  const settings = {} as SitePublicSettings
  // 配置快照。
  for (const key of SITE_PUBLIC_KEYS) settings[key] = getSettingString(key)
  return settings
}

/**
 * HTML 文本与属性值转义。
 *
 * 引号也转，所以同一个函数能同时用在文本节点和双引号属性里——占位符两种位置都出现
 * （`<h1>__SITE_HERO_TITLE_LEAD__</h1>` 与 `src="__SITE_HERO_IMAGE_LIGHT__"`）。
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 内联 <script> 里的 JSON 字面量。
 *
 * 不能用 escapeHtml：script 内部是 raw text，实体不会被解析，`&quot;` 会原样进 JSON.parse。
 * 真正要防的只有能提前结束脚本的 `</script>`，把 `<` 转成 `<` 一并解决
 * （也顺带处理 `<!--` 这种老式注释序列）。
 */
function escapeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

/**
 * 把首屏主标题按换行拆成「常规行」与「强调行」。
 *
 * **必须与 admin-frontend/src/site/settings.ts 的 splitHeroTitle 完全一致**：服务端按这个
 * 规则算出两个占位符的替换值，浏览器 hydrate 时按同一规则从 window.__SITE__ 的原始值重算。
 * 两边算得不一样，Vue 就会报 hydration mismatch 并整块重画。
 */
function splitHeroTitle(title: string): { lead: string; emphasis: string } {
  const parts = String(title).split(/\r?\n/)
  // 按换行拆开的各段。
  return { lead: parts[0] || '', emphasis: parts.slice(1).join(' ') }
}

/**
 * 后台配的跳转地址归一化。
 *
 * 与 admin-frontend/src/site/links.ts 的 resolveSiteUrl 同一份逻辑：把历史值 '#download'
 * 翻成 '/download'，其余原样。HTML 里注入的是归一化后的值，window.__SITE__ 里注入的是原始值，
 * 浏览器再归一化一次——两边结果相同，所以 hydrate 对得上。
 */
function resolveSiteUrl(url: string, fallback: string): string {
  if (!url) return fallback
  return url === '#download' ? '/download' : url
}

/**
 * 首屏截图的回退链：专用深/浅图 → 通用图 → 内置图。
 *
 * 与 admin-frontend/src/site/components/ProductPreview.vue 的 computed 是同一条链。
 * 那边在浏览器里按 window.__SITE__ 重算，这边算出来的要一模一样。
 */
function resolveHeroImages(settings: SitePublicSettings): { light: string; dark: string } {
  return {
    light: settings.SITE_HERO_IMAGE_LIGHT || settings.SITE_HERO_IMAGE || BUILTIN_HERO_IMAGE_LIGHT,
    dark: settings.SITE_HERO_IMAGE_DARK || settings.SITE_HERO_IMAGE || BUILTIN_HERO_IMAGE_DARK
  }
}

/**
 * 占位符到替换值的映射表。
 *
 * 键就是模板里的字面量。全部走 escapeHtml——文案是后台可填的自由文本，
 * 有人填个 `<` 就能把页面结构撑坏。
 */
function buildReplacements(settings: SitePublicSettings): Record<string, string> {
  const hero = splitHeroTitle(settings.SITE_HERO_TITLE)
  // 拆开的首屏标题。
  const images = resolveHeroImages(settings)
  // 回退后的截图地址。
  return {
    __SITE_NAME__: escapeHtml(settings.SITE_NAME),
    __SITE_HERO_TITLE_LEAD__: escapeHtml(hero.lead),
    __SITE_HERO_TITLE_EM__: escapeHtml(hero.emphasis),
    __SITE_HERO_SUBTITLE__: escapeHtml(settings.SITE_HERO_SUBTITLE),
    __SITE_HERO_NOTE__: escapeHtml(settings.SITE_HERO_NOTE),
    __SITE_PRIMARY_CTA__: escapeHtml(settings.SITE_PRIMARY_CTA),
    __SITE_PRIMARY_URL__: escapeHtml(resolveSiteUrl(settings.SITE_PRIMARY_URL, '/')),
    __SITE_SECONDARY_CTA__: escapeHtml(settings.SITE_SECONDARY_CTA),
    __SITE_SECONDARY_URL__: escapeHtml(resolveSiteUrl(settings.SITE_SECONDARY_URL, '/')),
    __SITE_HERO_IMAGE_LIGHT__: escapeHtml(images.light),
    __SITE_HERO_IMAGE_DARK__: escapeHtml(images.dark),
    __SITE_FEATURE_TITLE__: escapeHtml(settings.SITE_FEATURE_TITLE),
    __SITE_FEATURE_SUBTITLE__: escapeHtml(settings.SITE_FEATURE_SUBTITLE),
    __SITE_DOWNLOAD_TITLE__: escapeHtml(settings.SITE_DOWNLOAD_TITLE),
    __SITE_DOWNLOAD_SUBTITLE__: escapeHtml(settings.SITE_DOWNLOAD_SUBTITLE),
    __SITE_FOOTER_TEXT__: escapeHtml(settings.SITE_FOOTER_TEXT),
    // 年份走注入而不是构建期计算，否则跨年之后线上 HTML 一直是旧年份（见前端 currentYear）。
    __SITE_YEAR__: String(new Date().getFullYear())
  }
}

/**
 * 站点根地址，无尾斜杠。
 *
 * canonical / og:url / sitemap 都要绝对地址。优先用后台填的 SITE_PUBLIC_URL：请求头推导
 * 在反代没透传 Host 或存在多个域名时会推错，而 canonical 指错域名会把权重送给别人。
 * 没填才按请求推导——裸机自建、内网试跑这类场景不该被迫先去填一个地址。
 *
 * request.protocol 认 X-Forwarded-Proto，前提是 trust proxy 打开了（见 applyTrustProxy）。
 */
export function resolveSiteOrigin(request: { protocol: string; get(name: string): string | undefined }): string {
  const configured = getSettingString('SITE_PUBLIC_URL')
  // 后台填的公开地址。
  if (configured) return configured.replace(/\/+$/, '')
  const host = request.get('host') || 'localhost'
  // 请求里的 Host。
  return `${request.protocol}://${host}`
}

/** 把可能是相对路径的地址补成绝对地址。已经是绝对地址（含协议相对）的原样返回。 */
function absoluteUrl(origin: string, value: string): string {
  if (!value) return ''
  if (/^https?:\/\//i.test(value) || value.startsWith('//')) return value
  return origin + (value.startsWith('/') ? value : '/' + value)
}

/** 页面的规范路径。noindex 的 404 也给一个，只是不会输出 canonical。 */
const PAGE_PATHS: Record<SitePage, string> = {
  home: '/',
  plugins: '/plugins',
  download: '/download',
  notFound: '/404'
}

/** 页面的 title / description / 社交分享图，按「后台专门填的 SEO 文案 → 页面主文案」的顺序取。 */
function resolveMeta(page: SitePage, settings: SitePublicSettings, origin: string): {
  title: string
  description: string
  image: string
} {
  const hero = splitHeroTitle(settings.SITE_HERO_TITLE)
  // 拆开的首屏标题，拼兜底 title 用。
  const brand = settings.SITE_NAME || 'ToolZen'
  // 品牌名。
  const ogImage = getSettingString('SITE_SEO_OG_IMAGE') || resolveHeroImages(settings).light
  // 分享图：没单独配就用首屏浅色截图。

  if (page === 'download') {
    return {
      title: getSettingString('SITE_DOWNLOAD_SEO_TITLE') || `下载 ${brand} - Windows / macOS / Linux`,
      description: getSettingString('SITE_DOWNLOAD_SEO_DESCRIPTION') || settings.SITE_DOWNLOAD_SUBTITLE,
      image: absoluteUrl(origin, ogImage)
    }
  }
  if (page === 'plugins') {
    return {
      title: getSettingString('SITE_PLUGIN_SEO_TITLE') || `${brand} 插件 - 官方插件与插件开发`,
      // 兜底描述写死在这里而不是回落到某条正文配置：插件页的正文是写死在
      // admin-frontend/src/site/views/Plugins.vue 里的，没有对应的后台文案可借。
      description:
        getSettingString('SITE_PLUGIN_SEO_DESCRIPTION') ||
        `${brand} 的四个官方插件（编解码、JSON、取色、悬浮图片）、插件的四种唤起方式与剪贴板自动识别规则，以及用 Vue 3 写一个插件并上架到插件商店的完整流程。`,
      image: absoluteUrl(origin, ogImage)
    }
  }
  if (page === 'notFound') {
    return {
      title: `页面不存在 - ${brand}`,
      description: '',
      image: absoluteUrl(origin, ogImage)
    }
  }
  return {
    title: getSettingString('SITE_SEO_TITLE') || `${brand} - ${hero.lead}${hero.emphasis}`,
    description: getSettingString('SITE_SEO_DESCRIPTION') || settings.SITE_HERO_SUBTITLE,
    image: absoluteUrl(origin, ogImage)
  }
}

/**
 * 结构化数据（JSON-LD）。
 *
 * 用 JSON-LD 而不是 microdata：它是一整块独立的 script，与 DOM 结构无关，
 * 所以既不影响 hydrate，也不用在 Vue 模板里到处挂 itemprop。
 */
function buildStructuredData(page: SitePage, settings: SitePublicSettings, origin: string, meta: { title: string; description: string; image: string }): unknown[] {
  const brand = settings.SITE_NAME || 'ToolZen'
  // 品牌名。
  const application = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: brand,
    description: meta.description,
    url: origin + '/',
    image: meta.image,
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Windows, macOS, Linux',
    // 免费软件要显式声明 price 0，缺了这块 Google 不会把它当作可安装应用来富展示。
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
    downloadUrl: origin + '/download'
  }
  // 应用本体。
  if (page === 'download' || page === 'plugins') {
    const leaf = page === 'download' ? { name: '下载', path: '/download' } : { name: '插件', path: '/plugins' }
    // 面包屑末级。两页同构，只差这一项。
    return [
      application,
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '首页', item: origin + '/' },
          { '@type': 'ListItem', position: 2, name: leaf.name, item: origin + leaf.path }
        ]
      }
    ]
  }
  return [
    application,
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: brand,
      url: origin + '/',
      inLanguage: 'zh-CN'
    }
  ]
}

/**
 * 生成整块 <head> 补充标签。
 *
 * 预渲染模板的 head 里除了 charset / viewport / theme-color 就只有一个 `<!--SITE_HEAD-->`，
 * 所有随配置变化的东西都在这里生成——包括 title。构建期不留 title，是为了不出现
 * 「爬虫先读到占位 title」的窗口。
 */
function buildHead(page: SitePage, settings: SitePublicSettings, origin: string): string {
  const meta = resolveMeta(page, settings, origin)
  // 本页 SEO 文案。
  const indexable = getSettingBoolean('SITE_SEO_INDEXABLE') && page !== 'notFound'
  // 是否允许收录。404 永不收录。
  const canonical = origin + PAGE_PATHS[page]
  // 规范地址。
  const keywords = getSettingString('SITE_SEO_KEYWORDS')
  // 关键词。
  const brand = settings.SITE_NAME || 'ToolZen'
  // 品牌名。

  const tags: string[] = [`<title>${escapeHtml(meta.title)}</title>`]
  // 待输出的标签。
  if (meta.description) tags.push(`<meta name="description" content="${escapeHtml(meta.description)}" />`)
  if (keywords) tags.push(`<meta name="keywords" content="${escapeHtml(keywords)}" />`)
  // robots 只在不收录时输出：默认行为就是 index, follow，写上去是噪音。
  if (!indexable) tags.push('<meta name="robots" content="noindex, nofollow" />')
  // 404 不给 canonical：任何错误路径都指向 /404 会让爬虫以为它们是同一个页面的别名。
  if (page !== 'notFound') tags.push(`<link rel="canonical" href="${escapeHtml(canonical)}" />`)

  tags.push(
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${escapeHtml(brand)}" />`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(meta.image)}" />`,
    '<meta property="og:locale" content="zh_CN" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(meta.image)}" />`
  )

  if (page !== 'notFound') {
    const graph = buildStructuredData(page, settings, origin, meta)
    // 结构化数据。
    tags.push(`<script type="application/ld+json">${escapeJson(graph)}</script>`)
  }

  return tags.join('\n    ')
}

/**
 * 注入 window.__SITE__ 的内联脚本。
 *
 * 注入**原始配置**而不是 HTML 里那份归一化后的值：前端组件按原始值重新推导
 * （拆标题、归一化地址、截图回退），推导规则两边一致，所以结果与 HTML 逐字相同。
 * 给成算完的值反而要求前端再写一套「已经算过了」的分支。
 *
 * 位置在 </body> 前、入口 bundle 之后。看着像是晚了，其实不然：type="module" 等同 defer，
 * 而这段是同步脚本，一定先执行。
 */
function buildStateScript(settings: SitePublicSettings): string {
  return `<script>window.__SITE__=${escapeJson(settings)}</script>`
}

/**
 * 找到预渲染模板文件。
 *
 * 两条路径与 /admin、/plugins 的两条 static 同理：裸机可能从仓库根启动（cwd 相对），
 * Docker 里 __dirname 是 /app/dist。都找不到就返回 null，由调用方给「尚未构建」提示。
 */
function templatePath(file: string): string | null {
  const fromCwd = join(process.cwd(), 'server/public/site-templates', file)
  // 裸机从仓库根启动时的路径。
  if (existsSync(fromCwd)) return fromCwd
  const fromDist = join(__dirname, '../public/site-templates', file)
  // 相对编译产物的路径。
  if (existsSync(fromDist)) return fromDist
  return null
}

/**
 * 渲染一个官网页面。模板缺失时返回 null。
 *
 * 每次请求重读模板文件：模板是 5KB 上下的构建产物，一次读盘的代价可以忽略，
 * 换来的是重新执行 site:build 之后不必重启服务。真要缓存也应该等有了压测依据再说。
 */
export function renderSitePage(page: SitePage, origin: string): string | null {
  const path = templatePath(TEMPLATE_FILES[page])
  // 模板文件路径。
  if (!path) return null

  const settings = readSitePublicSettings()
  // 官网配置快照。
  const replacements = buildReplacements(settings)
  // 占位符替换表。

  return (
    readFileSync(path, 'utf8')
      /*
       * 一次正则扫完，而不是逐个 replaceAll。
       *
       * 逐个替换的问题是替换进去的文案会被后续的替换再扫一遍——后台文案里恰好出现
       * 「__SITE_NAME__」这种字符串时就会二次替换。单次扫描天然没有这个问题。
       * 认不出的占位符原样留着：与其静默变成空白，不如让它显眼地留在页面上。
       */
      .replace(/__SITE_[A-Z0-9_]+__/g, (token) => replacements[token] ?? token)
      // 用函数形式给替换值，否则文案里的 $& / $1 会被当成引用。
      .replace('<!--SITE_HEAD-->', () => buildHead(page, settings, origin))
      .replace('<!--SITE_STATE-->', () => buildStateScript(settings))
  )
}

/** 官网是否已构建。用于启动期与请求兜底的「尚未构建」提示。 */
export function isSiteBuilt(): boolean {
  return templatePath(TEMPLATE_FILES.home) !== null
}

/**
 * robots.txt。
 *
 * 关掉收录时全站 Disallow——预发布环境必须这么做，否则测试站会和正式站抢排名。
 * /admin 与 /api 永远不让爬：后台是登录墙后的页面，接口被爬只会白耗资源。
 */
export function buildRobotsTxt(origin: string): string {
  if (!getSettingBoolean('SITE_SEO_INDEXABLE')) {
    return 'User-agent: *\nDisallow: /\n'
  }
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

/**
 * sitemap.xml。
 *
 * 首页、插件页、下载页三条——404 不进。新增可收录页面时要回来补一条，
 * 这里没法从 PAGE_PATHS 直接推：那份映射里含着不该被收录的 404。不写 lastmod：
 * 内容随后台配置变化，服务端没有可信的「上次修改时间」，填个假的比不填更糟。
 */
export function buildSitemapXml(origin: string): string {
  const urls = [
    { loc: origin + '/', priority: '1.0' },
    { loc: origin + '/plugins', priority: '0.8' },
    { loc: origin + '/download', priority: '0.8' }
  ]
  // 可收录页面。
  const body = urls
    .map((item) => `  <url>\n    <loc>${escapeHtml(item.loc)}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>${item.priority}</priority>\n  </url>`)
    .join('\n')
  // 各条记录。
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`
}
