# 官网（`/`、`/plugins` 与 `/download`）

官网与后台管理前端**同一个包**：`server/admin-frontend/`。两者共用依赖与工具链，只是两份 Vite 配置、两次构建、两个产物目录。

| | 官网 | 后台管理 |
| --- | --- | --- |
| 源码 | `src/site/` | `src/`（其余部分） |
| 入口 HTML | `site.html` | `index.html` |
| Vite 配置 | `vite.site.config.ts` | `vite.config.ts` |
| `base` | `/` | `/admin/` |
| 产物 | `server/public/site/` + `server/public/site-templates/` | `server/public/admin/` |
| 路由模式 | history（`/`、`/plugins`、`/download`） | hash（`/admin/#/...`） |
| 构建命令 | `pnpm site:build` | `pnpm admin:build` |
| 开发命令 | `pnpm site:dev`（:5175） | `pnpm admin:dev`（:5174） |

**为什么不合成一次构建**：一次 Vite 构建只有一个 `base` 和一个 `outDir`。官网在站点根、后台在 `/admin/` 子路径，合并就得改后台的 `base`、产物目录、Express 挂载点和 Dockerfile——为了省一次构建去动一整条已经在跑的链路，不划算。

---

## 1. SEO 方案：构建期预渲染 + 响应时注入

爬虫读的是**首次响应的 HTML**。纯 SPA 交给它的是一个空 `<div id="app">`，等 JS 跑完再改 `document.title` 已经太晚。所以官网走这条路：

```text
构建期（pnpm site:build）
  ① vite build              → server/public/site/          浏览器要的 JS/CSS/图片
  ② vite build --ssr        → admin-frontend/.site-ssr/     只为下一步服务的中间产物
  ③ node scripts/prerender.mjs
       用 ② 渲染 /、/plugins、/download、/404 四个路由
     → server/public/site-templates/{index,plugins,download,404}.html
       文案位置留 __SITE_XXX__ 占位符，head 留 <!--SITE_HEAD-->，body 末尾留 <!--SITE_STATE-->

运行期（每个请求）
  server/src/site-render.ts
       占位符 → 库里的真值（转义后）
       <!--SITE_HEAD-->  → title / description / canonical / robots / OG / Twitter / JSON-LD
       <!--SITE_STATE--> → window.__SITE__ = {...}
  → 浏览器拿到完整 HTML，Vue 再 hydrate 到这份 DOM 上
```

**为什么不做运行时 SSR**：官网只有四个页面、内容基本来自配置或写死，每个请求跑一遍 `renderToString` 只是把构建期的活儿挪到线上。

**为什么文案不在构建期定死**：文案是后台可改的。定死就意味着改一句话要重新构建镜像。

### 三条取值路径

`src/site/settings.ts` 的注释里写得更细，这里是概览：

| 场景 | 文案从哪来 |
| --- | --- |
| 预渲染（构建期，Node 里） | `PLACEHOLDER_SETTINGS` —— 就是那些 `__SITE_XXX__` |
| 生产浏览器 | `window.__SITE__`（Express 注入），hydrate 时与服务端 HTML 逐字对得上 |
| `pnpm site:dev` | 先用 `DEFAULT_SETTINGS` 渲染，再异步 `fetch /api/app/site` 覆盖 |

---

## 2. 改代码时最容易踩的坑：hydrate 必须结构一致

预渲染发生在构建期的 Node 里，那时候**读不到任何真值**——文案是占位符，用户的主题偏好、平台、屏幕宽度都不存在。所以：

> **DOM 结构不能取决于任何「构建期与浏览器里不同」的值。**

结构不一致时 Vue 会报 `Hydration completed but contains mismatches`，并把整块重画——首屏闪一下，SEO 也白做。已经按这条规则处理掉的几处，可以当作模板参考：

| 位置 | 天真写法为什么不行 | 现在怎么做 |
| --- | --- | --- |
| 主题切换按钮 | 图标随主题变，构建期不知道主题 | 按钮内容为空，图标交给 CSS `::before`（`src/site/style.css:169`） |
| 首屏主标题 | `lead<br><em>emphasis</em>`，标题里没有换行时 `<br>` 该不该出现取决于取值 | 固定渲染 `<span>` + `<em>` 两个 `display: block` 子元素；空的块级元素不产生行盒，没有多余空隙 |
| 后台可配的按钮地址 | 站内路径用 `RouterLink`、外链用 `<a>`——元素类型取决于取值 | 一律 `<a>`，站内跳转靠点击拦截交给 router（`components/SiteLink.vue`） |
| 首屏产品截图 | 深浅两张图，构建期不知道该给哪张 | 首帧用 `<picture>` + `<source media="(prefers-color-scheme: dark)">`（与主题无关，且预加载扫描器直接看见）；`onMounted` 后换成单个 `<img>`，手动切主题才能生效 |
| 页脚年份 | 构建期 `new Date()` 会把年份冻在构建那一年，跨年后与浏览器算出来的不一致 | 走和文案一样的注入路子：`__SITE_YEAR__` |
| 滚动后的粘性导航 | 滚动位置在构建期不存在，照当前位置出 class 首帧就对不上 | 首帧一律按「没滚动」渲染，`onMounted` 之后再按 `window.scrollY` 加 `.nav-stuck`（`components/SiteNav.vue`） |
| 插件页的截图 | 同上，深浅两张图 | 抽成 `components/ThemedShot.vue`，与首屏截图同一套 `<picture>` → `<img>` 的做法 |
| 插件页的第三方插件列表 | 构建期没有数据库，`GET /api/store/plugins` 拉不到东西 | 官方那四个用静态数据（`src/site/plugins.ts`）预渲染进 HTML，第三方走一个初始为空的 `ref`：构建期与浏览器首帧都是空数组，`onMounted` 之后才追加（`views/Plugins.vue`） |

`Download.vue` 的平台识别、安装包列表都在 `onMounted` 之后才填，预渲染出来的是一份「Windows / 等待发布」的骨架——这也是同一条规则的结果。

插件页的正文（官方插件、触发方式、开发流程）**刻意写死在组件里**，不进后台配置：它讲的是产品事实，改这些的前提是代码先改，隔着一张配置表改更容易忘。后台只多两项 SEO，见 §4。

### 加一个新的后台可配文案，要同时改四处

1. `server/src/settings.ts` —— `SETTING_DEFINITIONS` 里加一条 `group: 'site'`
2. `server/src/site-render.ts` —— `SITE_PUBLIC_KEYS`（如果要给前端）与 `buildReplacements()`
3. `server/admin-frontend/src/site/settings.ts` —— `SiteSettings` 类型、`DEFAULT_SETTINGS`、`PLACEHOLDER_SETTINGS`
4. 用到它的组件

`DEFAULT_SETTINGS` 必须逐字对齐服务端的 `fallback`。不一致会造成一个很难查的现象：dev 下看到的是前端那份，生产下看到的是服务端那份，同一份代码两种文案。

---

## 3. 路由与 Express 的分工

```text
GET /               → site-render.ts 注入 index.html 模板
GET /plugins        → 注入 plugins.html 模板
GET /download       → 注入 download.html 模板
GET /robots.txt     → 动态生成（内容取决于「允许搜索引擎收录」开关）
GET /sitemap.xml    → 动态生成
GET /assets/*, /product-*.png, /favicon.png
                    → express.static(public/site)，带 hash 的资源可长缓存
GET /admin, /api/*, /plugins/<code>/<version>/*
                    → 与官网无关，一行没动
其他 GET 路径       → 注入 404.html 模板，HTTP 404
```

三处容易改坏的地方：

- **两条 `express.static` 都带 `index: false`**（`server/src/main.ts:635`）。默认行为下 `express.static` 会自己用 `index.html` 回应 `/`，请求根本到不了注入分支，页面就只剩一堆 `__SITE_XXX__`。
- **`app.get('/plugins')` 必须注册在 `app.use('/plugins', express.static(...))` 之前**（`server/src/main.ts:603`）。`app.use` 是前缀挂载，`/plugins` 连同下面所有路径都归它；`app.get` 只精确匹配 `/plugins` 这一个路径。按这个先后叠起来两件事才同时成立：访问 `/plugins` 出官网插件页，`/plugins/<code>/<version>/index.js` 照旧落到插件包目录。反过来放到 static 后面就得指望 `server/public/plugins/` 里永远不出现 `index.html`——那是运气不是设计。
- **兜底 404 中间件注册在文件最末尾**，紧挨着两个错误处理器。往官网那一段旁边放的话，它会先于后面注册的每一个 `/api` 路由匹配上，整套接口一起变成 HTML 错误页。它也刻意跳过 `/api`、`/plugins`、`/admin` 和非 GET 请求——接口要的是 JSON。

HTML 响应带 `Cache-Control: no-cache`：文案随后台配置变化，缓存住会让改完的文案迟迟不生效。带 hash 的 JS/CSS 不受影响，走 `express.static` 的默认缓存。

---

## 4. 后台可配的 SEO 项

后台「系统设置 → 官网」。留空一律有兜底，不填也能上线。

| 键 | 作用 | 留空时 |
| --- | --- | --- |
| `SITE_PUBLIC_URL` | canonical / OG / sitemap 用的绝对地址 | 按请求的 `Host` 头推导 |
| `SITE_SEO_TITLE` | 首页 `<title>` | `品牌名 - 首屏主标题` |
| `SITE_SEO_DESCRIPTION` | 首页描述 | 内置一段（默认值非空；手动清空后才回落到首屏副标题） |
| `SITE_SEO_KEYWORDS` | `<meta name="keywords">` | 内置一串 |
| `SITE_SEO_OG_IMAGE` | 社交分享大图，建议 1200×630 | 首屏浅色产品截图 |
| `SITE_SEO_INDEXABLE` | 关掉则全站 `noindex` + `robots.txt` 全站 `Disallow` | 开 |
| `SITE_DOWNLOAD_SEO_TITLE` | 下载页 `<title>` | `下载 品牌名 - Windows / macOS / Linux` |
| `SITE_DOWNLOAD_SEO_DESCRIPTION` | 下载页描述 | 内置一段（同上，清空后才回落到下载区副标题） |
| `SITE_PLUGIN_SEO_TITLE` | 插件页 `<title>` | `品牌名 插件 - 官方插件与插件开发` |
| `SITE_PLUGIN_SEO_DESCRIPTION` | 插件页描述 | 内置一段（插件页正文写死，没有对应文案可回落，兜底文本在 `site-render.ts` 的 `resolveMeta` 里） |

上表 10 项加上首屏、功能区、下载区、页脚那 16 项文案，就是 `SETTING_DEFINITIONS` 里 `group: 'site'` 的全部 26 条。前 16 项（`SITE_PUBLIC_KEYS`）会随 HTML 一起发给浏览器，后 10 项只在服务端拼 `<head>` 时用——**别把任何密钥类配置加进 `SITE_PUBLIC_KEYS`**，那等于公开。

**`SITE_PUBLIC_URL` 正式站建议填死。** 按 `Host` 推导要求反代把 `Host` 与 `X-Forwarded-Proto` 都透传过来（见部署文档 §7 的 Nginx 配置），没透传就会推出一个 `http://内网地址` 的 canonical——等于把搜索权重指给一个打不开的地址。

**预发布环境务必关掉 `SITE_SEO_INDEXABLE`**，否则测试站会和正式站抢同一批关键词的排名。

结构化数据（JSON-LD）不走配置：首页输出 `SoftwareApplication` + `WebSite`，插件页与下载页输出 `SoftwareApplication` + `BreadcrumbList`（面包屑第二级分别是「插件」和「下载」），内容从上表那些值里拼。

`sitemap.xml` 收首页、插件页、下载页三条，404 不进。**新增可收录页面时要回来给 `buildSitemapXml` 补一条**——那份清单没法从 `PAGE_PATHS` 直接推，因为里面含着不该被收录的 404。

---

## 5. 本地开发

```bash
pnpm dev:server     # 先起服务端（:4392），官网的 /api/app/site 要它
pnpm site:dev       # 官网 dev server，:5175，接口代理到 4392
```

`pnpm site:dev` 与生产的差别只有两点，都是刻意的：

- 走 `createApp` 而不是 `createSSRApp`，因为 dev 下的 HTML 里没有预渲染内容可 hydrate；
- 没有 Express 注入，所以先用 `DEFAULT_SETTINGS` 渲染再 fetch 覆盖。

**dev 下看不出 hydrate 问题。** 改过官网组件之后，要验证的是构建后的产物：

```bash
pnpm site:build
pnpm --filter server build && cd server && npm start
# 打开 http://localhost:4392/，DevTools 控制台不该有
# "Hydration completed but contains mismatches"
```

`site.html` 里 `<!--SITE_DEV_HEAD_START-->` 到 `<!--SITE_DEV_HEAD_END-->` 之间的内容只服务于 dev（现在只有一个 `<title>`，不然 dev 的标签页上只剩一串地址）。`scripts/prerender.mjs` 会把这一整段连注释一起删掉——两个 `<title>` 浏览器只认第一个，留着就等于把服务端算好的 SEO 标题废掉。

---

## 6. 部署

Docker 与裸机的构建步骤见部署文档 §3.6 与 §4.1。要点只有一条：**官网是独立的一次构建**，`pnpm build` 已经串进去了，但单独只跑 `pnpm admin:build` 是不够的。漏跑时启动日志会提示：

```text
[site] 官网前端尚未构建，/、/plugins 与 /download 会返回 503；执行 pnpm site:build
```

产物目录 `server/public/site/`、`server/public/site-templates/` 和中间产物 `server/admin-frontend/.site-ssr/` 都在 `.gitignore` 与 `server/.dockerignore` 里——镜像内重新构建，不从宿主机搬运。
