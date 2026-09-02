import { reactive, readonly } from 'vue'

/**
 * 官网文案配置：与服务端 SETTING_DEFINITIONS 里 group 为 'site' 的那批键一一对应。
 *
 * 这份类型是**手抄**的服务端契约，与 src/types.ts 抄 server/src 的做法同一口径
 * （全仓库不做跨包 import）。服务端加减 SITE_* 键时，这里、PLACEHOLDER_SETTINGS
 * 以及 server/src/site-render.ts 的 TEXT_PLACEHOLDERS 三处要一起改。
 *
 * 值从哪来，分三条路：
 *   1. 预渲染（SSR）阶段 —— 用 PLACEHOLDER_SETTINGS 里的占位符，等 Express 在响应时替换成库里的真值；
 *   2. 生产浏览器 —— Express 已经把真值注入到 window.__SITE__，hydrate 时直接读，与服务端 HTML 对得上；
 *   3. vite dev —— 没有 Express 注入，先用 DEFAULT_SETTINGS 渲染，再异步 fetch /api/app/site 覆盖。
 */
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
}

/**
 * 兜底文案，逐字对齐 server/src/settings.ts 里同名键的 fallback。
 *
 * 不一致会造成一个很难查的现象：dev 下看到的是这里的值，生产下看到的是服务端的值，
 * 同一份代码两种文案。改任何一条都要去服务端核对。
 */
export const DEFAULT_SETTINGS: SiteSettings = {
  SITE_NAME: 'ToolZen',
  SITE_HERO_TITLE: '把复杂工作，\n变成顺手的一键',
  SITE_HERO_SUBTITLE: '一套轻巧、可扩展的桌面工具箱，让编码、格式转换与日常整理都更快完成。',
  SITE_HERO_NOTE: '为开发者、创作者和效率派打造',
  SITE_PRIMARY_CTA: '立即下载',
  SITE_PRIMARY_URL: '/download',
  SITE_SECONDARY_CTA: '看看插件',
  SITE_SECONDARY_URL: '#features',
  SITE_HERO_IMAGE: '',
  SITE_HERO_IMAGE_LIGHT: '',
  SITE_HERO_IMAGE_DARK: '',
  SITE_FEATURE_TITLE: '一个安静但强大的工具工作台',
  SITE_FEATURE_SUBTITLE: '把常用能力收进一个顺手的入口，也给每个团队留出继续扩展的空间。',
  SITE_DOWNLOAD_TITLE: '把下一件事做得更快',
  SITE_DOWNLOAD_SUBTITLE: '下载 ToolZen，打开桌面上的新工作台。',
  SITE_FOOTER_TEXT: '让每一次点击，都更接近完成。'
}

/**
 * 预渲染阶段填进 HTML 的占位符，由 Express 在响应时替换成库里的真值。
 *
 * 占位符必须满足两个条件，否则替换会失效或产生错位：
 *   - 不含任何会被 HTML 转义的字符（& < > " '）。带了就会在 renderToString 之后变成实体，
 *     服务端拿字面量再也匹配不上；
 *   - 彼此不能互为前缀。所以统一用 __KEY__ 这种两端封口的形式，而不是 __KEY。
 *
 * SITE_HERO_TITLE 刻意塞了一个换行：首屏标题按换行拆成「常规行 + 强调行」两段渲染
 * （见 splitHeroTitle），拆完正好得到两个独立占位符，组件里不必为 SSR 写特例分支。
 */
export const PLACEHOLDER_SETTINGS: SiteSettings = {
  SITE_NAME: '__SITE_NAME__',
  SITE_HERO_TITLE: '__SITE_HERO_TITLE_LEAD__\n__SITE_HERO_TITLE_EM__',
  SITE_HERO_SUBTITLE: '__SITE_HERO_SUBTITLE__',
  SITE_HERO_NOTE: '__SITE_HERO_NOTE__',
  SITE_PRIMARY_CTA: '__SITE_PRIMARY_CTA__',
  SITE_PRIMARY_URL: '__SITE_PRIMARY_URL__',
  SITE_SECONDARY_CTA: '__SITE_SECONDARY_CTA__',
  SITE_SECONDARY_URL: '__SITE_SECONDARY_URL__',
  SITE_HERO_IMAGE: '',
  SITE_HERO_IMAGE_LIGHT: '__SITE_HERO_IMAGE_LIGHT__',
  SITE_HERO_IMAGE_DARK: '__SITE_HERO_IMAGE_DARK__',
  SITE_FEATURE_TITLE: '__SITE_FEATURE_TITLE__',
  SITE_FEATURE_SUBTITLE: '__SITE_FEATURE_SUBTITLE__',
  SITE_DOWNLOAD_TITLE: '__SITE_DOWNLOAD_TITLE__',
  SITE_DOWNLOAD_SUBTITLE: '__SITE_DOWNLOAD_SUBTITLE__',
  SITE_FOOTER_TEXT: '__SITE_FOOTER_TEXT__'
}

/** 内置产品截图，SITE_HERO_IMAGE_* 都留空时用它们。放在 site-public/ 下，构建时拷到站点根。 */
export const BUILTIN_HERO_IMAGE_LIGHT = '/product-light.png'
export const BUILTIN_HERO_IMAGE_DARK = '/product-dark.png'

declare global {
  interface Window {
    /** Express 注入的官网配置。只有生产环境有，dev 下是 undefined。 */
    __SITE__?: Partial<SiteSettings>
  }
}

/**
 * 挑选初始配置。三条路的判定顺序就是 SiteSettings 注释里那三条。
 *
 * import.meta.env.SSR 在预渲染时为 true。这里不能改成判断 typeof window，
 * 因为预渲染跑在 Node 里、window 确实不存在，但两者语义不同：将来若引入 SSR 时的
 * 真值渲染，判 SSR 仍然对，判 window 就错了。
 */
function initialSettings(): SiteSettings {
  if (import.meta.env.SSR) return { ...PLACEHOLDER_SETTINGS }
  return { ...DEFAULT_SETTINGS, ...(window.__SITE__ || {}) }
}

const state = reactive<SiteSettings>(initialSettings())
// 当前官网配置。

/**
 * 官网配置单例。与 admin 侧的 stores/*.ts 同一套做法（reactive + readonly，不引 pinia）。
 *
 * 预渲染时这个模块级单例会被三个路由共用，但 SSR 阶段的值恒为占位符、没有任何写入，
 * 所以不存在渲染之间串状态的问题。将来若要在 SSR 阶段写入真值，必须改成每次渲染新建实例。
 */
export const siteSettings = readonly(state)

/**
 * 用服务端返回的配置覆盖当前值。
 *
 * **空字符串也照抄**，不是「空值保留兜底」。服务端才是权威：它返回空串意味着库里确实存了空串，
 * 这时候前端擅自换回 DEFAULT_SETTINGS，就会和服务端注进 HTML 的空值对不上——hydrate 直接报错。
 * 兜底值的作用只有一个：vite dev 下接口还没回来时先有东西可渲染。
 *
 * 只跳过类型不对的字段，防的是接口字段缺失或返回了 null。
 */
export function applySiteSettings(patch: Partial<SiteSettings> | null | undefined): void {
  if (!patch) return
  for (const key of Object.keys(state) as (keyof SiteSettings)[]) {
    const value = patch[key]
    // 服务端给的值。
    if (typeof value === 'string') state[key] = value
  }
}

/**
 * 把首屏主标题按换行拆成「常规行」与「强调行」。
 *
 * 拆分规则必须与 server/src/site-render.ts 的 splitHeroTitle 完全一致：服务端按这个规则
 * 生成 __SITE_HERO_TITLE_LEAD__ / __SITE_HERO_TITLE_EM__ 两个占位符的替换值，客户端按同一
 * 规则从 window.__SITE__ 的原始值推导。两边推导不一致，hydrate 就会报 mismatch。
 */
export function splitHeroTitle(title: string): { lead: string; emphasis: string } {
  const parts = String(title).split(/\r?\n/)
  // 按换行拆开的各段。
  return { lead: parts[0] || '', emphasis: parts.slice(1).join(' ') }
}

/**
 * 页脚版权年份的占位符。
 *
 * 年份不是后台配置项，但也不能直接在组件里 new Date()：预渲染是构建期跑的，跨年之后线上
 * HTML 里就一直是旧年份，爬虫看到的也是旧的，而浏览器 hydrate 时算出新年份，两边对不上。
 * 所以走和文案一样的路子——构建期填占位符，Express 在响应时替换成服务器当前年份，
 * 与浏览器算出来的值天然一致。
 */
export const YEAR_PLACEHOLDER = '__SITE_YEAR__'

/** 页脚年份。预渲染出占位符，浏览器里算真实年份。 */
export function currentYear(): string {
  if (import.meta.env.SSR) return YEAR_PLACEHOLDER
  return String(new Date().getFullYear())
}
