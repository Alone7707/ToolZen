import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * 官网预渲染。在客户端构建和 SSR 构建都跑完之后执行。
 *
 * 做的事：拿客户端构建产出的 site.html 当外壳（此时里面已经带上了带哈希的 JS / CSS 引用），
 * 用 SSR 产物把每条路由渲染成 HTML 塞进 #app，产出一批**模板**文件。
 *
 * 模板里的文案全是 __SITE_XXX__ 占位符，真值由 Express 在响应时按数据库配置替换。所以：
 *   - 构建期不需要数据库，也不需要把服务端跑起来；
 *   - 后台改一句文案不必重新构建，下一个请求就是新的；
 *   - 模板落在 public/site-templates/ 而不是 public/site/——后者是 Express 的静态资源根，
 *     半成品 HTML 放进去会被直接当静态文件吐出去，爬虫抓到一堆占位符。
 */
const here = dirname(fileURLToPath(import.meta.url))
// 脚本所在目录。
const frontendDir = join(here, '..')
// admin-frontend 包根。
const clientDir = join(frontendDir, '..', 'public', 'site')
// 客户端产物目录，同时是 Express 的官网静态资源根。
const templateDir = join(frontendDir, '..', 'public', 'site-templates')
// 模板输出目录。
const ssrEntry = join(frontendDir, '.site-ssr', 'entry-server.js')
// SSR 产物入口。

const { render, PRERENDER_ROUTES } = await import(pathToFileURL(ssrEntry).href)
// 渲染函数与预渲染清单。清单跟着 SSR 产物出来，脚本不必自己解析 TS。

const shellPath = join(clientDir, 'site.html')
// 客户端产出的外壳。
let shell = await readFile(shellPath, 'utf8')
// 外壳内容。

/**
 * 外壳里少任何一个标记都要立刻失败。
 *
 * 少了 SITE_APP，产出的是一批空页面；少了 SITE_HEAD 或 SITE_STATE，Express 那边替换不上，
 * 页面会没有任何 SEO 头、或者 hydrate 时拿不到配置而整页重画。这些都不会报错，只会静悄悄
 * 地上线一个坏站点，所以在这里挡住。
 */
for (const marker of ['<!--SITE_APP-->', '<!--SITE_HEAD-->', '<!--SITE_STATE-->']) {
  if (!shell.includes(marker)) throw new Error(`site.html 缺少标记 ${marker}，无法预渲染`)
}

/**
 * 删掉只给 vite dev 用的那段 head。
 *
 * 留着会在生产页面里多一个 <title>ToolZen</title>，而浏览器只认第一个 <title>，
 * 服务端算好的 SEO 标题就白写了。
 */
const devHeadPattern = /<!--SITE_DEV_HEAD_START-->[\s\S]*?<!--SITE_DEV_HEAD_END-->/
// dev 专用 head 片段。
if (!devHeadPattern.test(shell)) throw new Error('site.html 缺少 SITE_DEV_HEAD 标记对，无法预渲染')
shell = shell.replace(devHeadPattern, '')

/**
 * 去掉外壳里的注释，只留三个标记。
 *
 * site.html 里那几段注释是写给维护者的，加起来一千多字节，没有理由让每个访客都下一遍。
 *
 * **必须在插入渲染结果之前做**：Vue 的 SSR 输出里带着 `<!--[-->`、`<!---->` 这类锚点注释，
 * hydrate 要靠它们对齐 DOM，一起删掉页面会整棵重画。所以这里只处理 shell，不碰 appHtml。
 */
shell = shell.replace(/<!--(?!SITE_(?:APP|HEAD|STATE)-->)[\s\S]*?-->/g, '')

// 整目录重建，避免删掉某条路由之后旧模板还留在盘上继续被服务。
await rm(templateDir, { recursive: true, force: true })
await mkdir(templateDir, { recursive: true })

for (const route of PRERENDER_ROUTES) {
  const appHtml = await render(route.path)
  // 该路由渲染出的 HTML。
  await writeFile(join(templateDir, route.file), shell.replace('<!--SITE_APP-->', appHtml), 'utf8')
  console.log(`预渲染 ${route.path} -> public/site-templates/${route.file}`)
}

/**
 * 外壳本身不留在静态目录里。
 *
 * 它是个没填内容的半成品，留着就多一个 /site.html 能被公开访问到，还会被搜索引擎当成
 * 一个内容空白的独立页面收录。模板已经产出，外壳没有用处了。
 */
await rm(shellPath, { force: true })
console.log('官网预渲染完成')
