# 官网与后台前端

官网和后台共用 `server/admin-frontend/` 这一套 Vue 3 SPA，通过一次 Vite 构建生成同一份前端产物。

| 路径 | 用途 | 数据来源 |
| --- | --- | --- |
| `/` | 官网首页 | `/api/app/site` |
| `/plugins` | 官网插件页 | `/api/store/plugins` |
| `/download` | 官网下载页 | `/api/app/releases` |
| `/admin` | 后台管理 | `/api/admin/*` |

路由使用 history 模式，官网与后台只通过路径前缀区分。前端默认请求同源 `/api`；前后端分开部署时，在构建环境设置 `VITE_API_BASE_URL`，后台和官网会共用该 API 地址。

## 构建与部署

```text
server/admin-frontend/src/       Vue 页面、路由与 API 客户端
server/admin-frontend/src/site/  官网页面与组件
server/admin-frontend/index.html 统一入口
server/admin-frontend/dist/      一次构建的前端产物
server/src/                      API 服务与数据库能力
```

前端开发和构建命令：

```bash
pnpm admin:dev
pnpm admin:build
```

根目录 `pnpm site:dev` 与 `pnpm site:build` 保留为兼容别名，实际调用统一前端的 `dev` 和 `build`。

API Docker 镜像只编译 `server/src`，不复制或构建 `server/admin-frontend`，也不托管页面。镜像提供 `/api/*`、`/store-packages/*` 和应用安装包下载接口；SQLite、插件包、备份及安装包保存在 `DATA_DIR`，由 `docker-compose.yml` 挂载 `./data` 持久化。

## 配置与接口

官网启动时调用 `GET /api/app/site` 读取公开站点配置。公开键集中定义在 `server/src/settings.ts` 的 `SITE_PUBLIC_KEYS`，后台修改后刷新页面即可生效；密钥和后台配置不会进入公开响应。

SEO 文件接口为 `GET /api/app/robots.txt` 与 `GET /api/app/sitemap.xml`，用于由前端站点反向代理提供根路径文件。

站点标题、description、Open Graph、Twitter 卡片、canonical 和 JSON-LD 由统一 SPA 根据当前路由更新。`/robots.txt` 与 `/sitemap.xml` 由 API 动态生成，反向代理需将它们转发到 `/api/app/robots.txt` 和 `/api/app/sitemap.xml`。

官网插件页调用 `GET /api/store/plugins`，官方插件和已发布社区插件都来自服务端目录，功能点、触发指令、权限和剪贴板规则由接口字段驱动。官网不再维护官方插件的静态副本。

官网下载安装包时，`/api/app/releases` 返回的相对下载地址会由前端解析为 API 地址，适用于前后端分离部署。

## 样式隔离

官网样式通过 `.site` 作用域加载，官网主题变量挂在 `.site`，后台主题变量仍挂在 `html`。两个主题使用独立的本地存储键：`toolzen_site_theme` 和 `toolzen_admin_theme`。
