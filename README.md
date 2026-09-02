# ToolZen

ToolZen 是基于 Electron、Vue 3、TypeScript、Node.js 和 SQLite 构建的桌面效率工具，提供本地应用搜索、快捷入口、插件商店、独立插件窗口、数据同步和后台管理能力。

## 项目结构

```text
desktop-client/       Electron 桌面客户端
server/               Express 服务端与管理后台
plugin-template/      Vue 3 空白插件模板
plugin-api-example/   ToolZen 插件 API 示例
docs/                 项目内开发与部署文档
scripts/              构建、发布与维护脚本
```

## 本地开发

```bash
pnpm install
pnpm dev
pnpm dev:server
pnpm admin:dev
pnpm site:dev
```

服务端默认地址：`http://localhost:3000`。桌面端开发环境默认连接 `http://localhost:4392`，可通过 `TOOLZEN_API_BASE_URL` 覆盖。

服务端同时对外提供官网（`/`、`/download`）与后台管理（`/admin`）。官网与后台是同一个包的两次构建，SEO 走「构建期预渲染 + 响应时注入」，改动前先看 [docs/site.md](docs/site.md)。

## 数据库

服务端使用 SQLite，默认数据库为 `<DATA_DIR>/toolzen.db`。

```text
DB_SQLITE_FILE=
DATA_DIR=
```

## 构建

```bash
pnpm build
pnpm package
```

`pnpm build` 包含桌面端、服务端、后台管理前端与官网四部分。只部署服务端时按 [docs/server-deployment.md](docs/server-deployment.md) §4.1 分步构建即可。

桌面端安装包名称：

```text
ToolZen-Setup-<version>-<arch>.exe
ToolZen-<version>-<arch>.dmg
ToolZen-<version>-<arch>.AppImage
```

## Docker

```bash
docker compose up -d
```

`./data` 目录保存数据库、插件包和备份，部署时必须持久化。

## 插件开发

插件使用 Vue 3 + Vite 开发，构建后的 `dist` 目录用于客户端调试和开发者后台上传。

开发文档：[https://docs.toolzen.top/](https://docs.toolzen.top/)
