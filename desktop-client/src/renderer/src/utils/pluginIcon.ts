/**
 * 插件图标统一渲染（图标 + 底色一体）：
 * - 内置插件：直接用它自己的那张图（见 BUILTIN_PLUGIN_ICONS）
 * - 字符 / emoji 图标：连同 tone 渐变底色一起烘焙成 SVG data URL
 * - 图片图标（data: / http(s) / file:）：原样使用，透明底，不再叠加任何底色
 *
 * 商店卡片与启动器磁贴共用本模块，保证两处图标与底色逐像素一致。
 */
import aiChatIcon from '../assets/plugin-icons/ai-chat.png'
import encodingAssistantIcon from '../assets/plugin-icons/encoding-assistant.png'
import jsonToolboxIcon from '../assets/plugin-icons/json-toolbox.png'
import colorPickerIcon from '../assets/plugin-icons/color-picker.png'
import floatImageIcon from '../assets/plugin-icons/float-image.png'

/**
 * 内置插件的图标，按插件 code 索引。
 *
 * 官方那几张图是设计好的整图（自带圆角底色），不是字符图标，也不该走 tone 渐变烘焙，
 * 所以在这里按 code 直接顶掉——比塞进 manifest 强：内置插件是随客户端走的，
 * 图跟着打进渲染层产物，离线也在；换成外链则会因为断网变成裂图。
 *
 * 图在 assets/plugin-icons 下，256×256（最大显示到 60px，够 3 倍屏）。
 * 换图直接替换那几个 png，不用动代码。
 */
const BUILTIN_PLUGIN_ICONS: Record<string, string> = {
  ai_chat: aiChatIcon,
  encoding_assistant: encodingAssistantIcon,
  json_toolbox: jsonToolboxIcon,
  color_picker: colorPickerIcon,
  float_image: floatImageIcon
}

/** tone → 渐变起止色（商店与磁贴唯一色板）。 */
const TONE_GRADIENTS: Record<string, [string, string]> = {
  mint: ['#6f8cff', '#4f6ef5'],
  coral: ['#ff6a5f', '#ff9a60'],
  sky: ['#5b8dff', '#7aa8ff'],
  violet: ['#7e7dff', '#b184ff'],
  amber: ['#ffaf33', '#ff7a18'],
  slate: ['#6b7785', '#4b5563'],
  lime: ['#7bcf4a', '#3f9f3a'],
  rose: ['#f472b6', '#e11d48']
}

/** 未知 tone 的回退色。 */
const FALLBACK_TONE = 'slate'

/**
 * 官方设计图标：字符标识 → 手绘 SVG 图形（白色描边，96×96 画布）。
 * 不依赖系统字体渲染，保证任意平台观感一致；底色由 tone 渐变一体烘焙。
 */
const DESIGNED_GLYPHS: Record<string, string> = {
  // JSON：一对大括号包裹三个数据点。
  '{}': [
    '<g fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">',
    '<path d="M32 24c-7 0-7 5-7 12 0 7-3 10-7 12 4 2 7 5 7 12 0 7 0 12 7 12"/>',
    '<path d="M64 24c7 0 7 5 7 12 0 7 3 10 7 12-4 2-7 5-7 12 0 7 0 12-7 12"/>',
    '</g>',
    '<g fill="#ffffff"><circle cx="40" cy="48" r="3.6"/><circle cx="48" cy="48" r="3.6"/><circle cx="56" cy="48" r="3.6"/></g>'
  ].join(''),
  // 编码助手：尖括号包裹斜杠的代码标记。
  '<>': [
    '<g fill="none" stroke="#ffffff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">',
    '<path d="M38 32 22 48l16 16"/>',
    '<path d="M58 32l16 16-16 16"/>',
    '<path d="M53 26 43 70"/>',
    '</g>'
  ].join('')
}

/**
 * 是否为图片型图标（自带底色/透明，不再烘焙渐变）。
 */
export function isImageIconSource(icon?: string): boolean {
  return /^(data:image\/|https?:\/\/|file:\/\/)/i.test(String(icon || '').trim())
}

/**
 * XML 文本转义。
 */
function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * 把字符/emoji 图标与 tone 渐变底色烘焙为 SVG data URL。
 * 96×96 画布、圆角 24（等比于 48px 显示时的 12px 圆角）。
 * 命中官方设计图标时用手绘图形，否则回落到字符渲染。
 */
export function buildBakedIconDataUrl(icon: string, tone?: string): string {
  const [fromColor, toColor] = TONE_GRADIENTS[String(tone || '').trim()] || TONE_GRADIENTS[FALLBACK_TONE]
  // 渐变起止色。
  const key = String(icon || '').trim()
  // 图标标识。
  const designed = DESIGNED_GLYPHS[key]
  // 官方设计图形。
  const glyphs = Array.from(key).slice(0, 2)
  // 参与绘制的字符（最多 2 个）。
  const glyph = escapeXmlText(glyphs.join(''))
  // 转义后的图标字符。
  const fontSize = glyphs.length > 1 ? 40 : 50
  // 多字符图标适当缩小，避免溢出圆角。
  const content = designed
    || `<text x="48" y="50" font-family="'Segoe UI Emoji','Apple Color Emoji','Noto Color Emoji','Segoe UI',Arial,sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff" text-anchor="middle" dominant-baseline="central">${glyph}</text>`
  // 图标主体。
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${fromColor}"/><stop offset="1" stop-color="${toColor}"/></linearGradient></defs><rect width="96" height="96" rx="24" fill="url(#g)"/>${content}</svg>`
  // 圆角渐变底 + 图标主体。
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

/**
 * 解析插件图标为最终图片地址：
 * 内置插件按 code 取自带的那张图；图片图标透明底原样返回；
 * 字符图标烘焙底色；无图标时用名称首字符烘焙。
 *
 * code 是可选的：只有内置插件需要它，其余调用点传不传都一样。
 */
export function resolvePluginIconSource(icon?: string, tone?: string, fallbackTitle = '', code = ''): string {
  const builtin = BUILTIN_PLUGIN_ICONS[String(code || '').trim()]
  // 内置插件自带的整图。
  if (builtin) return builtin
  const trimmed = String(icon || '').trim()
  // 插件声明的图标。
  if (isImageIconSource(trimmed)) return trimmed
  if (trimmed) return buildBakedIconDataUrl(trimmed, tone)
  const letter = String(fallbackTitle || '').trim().slice(0, 1).toUpperCase() || 'A'
  // 名称首字符回退。
  return buildBakedIconDataUrl(letter, tone)
}

/**
 * 图片图标加载失败时的兜底：换成按名称首字符烘焙的图标。
 *
 * 为什么必须有这一层：插件图标存的是「**安装那一刻的版本静态路径**」
 *（`/store-packages/<code>/<version>/icon.png`），而服务端只保留最近几版，
 * 旧版本目录一被清理，那个地址就是 404，浏览器默认渲染成一张裂图。
 *
 * 启动器磁贴在你打开插件**之前**就要显示，所以这里必须能自愈——
 * 用户对着裂图没有任何自救手段：他既不知道原因，也没有入口去修。
 * 插件入口失效有「打开时切最新版」兜底，图标这条路没有那次机会。
 *
 * 只换一次：`dataset.iconFallback` 挡住重复触发，避免 fallback 本身也失败时无限递归。
 */
export function applyPluginIconFallback(event: Event, title: string, tone?: string): void {
  const target = event.target as HTMLImageElement | null
  if (!target || target.dataset.iconFallback === '1') return
  target.dataset.iconFallback = '1'
  const letter = String(title || '').trim().slice(0, 1).toUpperCase() || 'A'
  target.src = buildBakedIconDataUrl(letter, tone)
}

/**
 * 解析插件图标为「可以交给主进程当窗口（任务栏）图标」的绝对地址。
 *
 * 与界面那两处不同：
 * - 主进程只认位图（nativeImage 解不了 SVG），字符图标与 emoji 烘焙出来的那张 SVG 在这里
 *   直接判掉，返回空串让窗口继续用 ToolZen 图标——字符图标本来也谈不上是 logo；
 * - 内置插件的图是渲染层的打包产物，这里拿到的是 `/assets/…` 这种根相对地址，主进程按它读不到
 *   任何东西，必须先转成绝对地址：开发期是 Vite 的 http 地址、打包后是 asar 里的 file:// 地址，
 *   主进程两条路都能自己取回来。
 */
export function resolvePluginIconWindowSource(icon?: string, tone?: string, fallbackTitle = '', code = ''): string {
  const source = resolvePluginIconSource(icon, tone, fallbackTitle, code)
  // 与界面完全一致的那张图。
  if (!source || /^data:image\/svg\+xml/i.test(source)) return ''
  try {
    return new URL(source, document.baseURI).href
  } catch {
    return ''
  }
}
