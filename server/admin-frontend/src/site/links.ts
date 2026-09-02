/**
 * 后台配的跳转地址归一化。
 *
 * 只做一件事：把历史值 '#download' 翻成 '/download'。下载页从首页的锚点区块独立成一个路由
 * 之前，后台里存的就是 '#download'；老库里的这条值不翻译的话，点了停在原地。
 * 与改造前 index.html 内联脚本里那行三元表达式是同一个行为。
 *
 * 除此之外一律原样返回：站内路径、锚点、外部完整链接都可能出现在这个配置项里。
 */
export function resolveSiteUrl(url: string, fallback: string): string {
  if (!url) return fallback
  return url === '#download' ? '/download' : url
}
