# AToolBox

个人版桌面效率工具，基于 Electron、Vue3、TypeScript �?Node.js 实现�?
## 核心能力

- 全局快捷键唤起桌面工具窗�?- 全局搜索插件、快捷网页、自定义命令、剪贴板历史和本地应�?- 搜索结果支持完全匹配、前缀匹配、模糊匹配、使用频率和最近时间排�?- 快捷网页增删改查与打开次数统计
- 快捷网页支持图标、排序、收藏、状态和创建时间同步
- 内置 JSON、Base64、URL、时间戳、二维码、文本处理、计算器、取色器插件
- 剪贴板历史监听、分页查询、收藏、复制、删除、清空、敏感内容过滤和自动清理
- 自定义命令管理，支持打开网页、本地路径、应用和文件；脚本命令默认阻止执�?- 本地偏好设置，支持快捷键、主题、剪贴板开关、透明度、开机自启动和自动更新检�?- 本地账户支持注册、登录、退出、昵称修改和密码修改
- 后端账户记录支持状态字段和最后登录时�?- 搜索历史记录、复用和清空，支持设置页开�?- 操作日志记录登录、网页、插件、剪贴板、命令、设置等行为
- 本地应用扫描，支持从主搜索启�?Windows 开始菜单应�?- 本地插件导入，读�?`plugin.json` 插件清单，支持图标、入口、配置项和权限声�?- 插件配置支持按用户保存，并同步写�?`plugin_settings`
- 插件启停状态支持用户维度保存，并同步写�?`user_plugins`
- 数据导出/导入备份
- 后端 MySQL 数据服务，桌面端可配�?API 地址、登录后端并拉取同步数据
- 用户设置支持本地保存，并可通过后端 `user_settings` 同步
- 后端业务数据�?JWT 用户隔离，快捷网页、剪贴板、命令、搜索历史、日志和插件启停均带用户归属

## 本地运行

```bash
npm install
npm run dev
```

## 后端运行

```bash
npm run dev:server
```

默认地址�?
```text
http://localhost:3000
```

数据库配置位�?`server/.env`，当前后端会优先连接 MySQL，连接失败时回落到本�?JSON�?
```text
DB_HOST=10.0.0.1
DB_PORT=3306
DB_USERNAME=root
DB_DATABASE=personal_tools
```

初始化脚本：

```bash
mysql -h 10.0.0.1 -P 3306 -u root -p < scripts/init.sql
```

数据库健康检查：

```text
GET /api/health/db
```

业务接口默认需�?JWT：先调用 `/api/auth/register` �?`/api/auth/login` 获取 token，再通过 `Authorization: Bearer <token>` 访问快捷网页、插件、剪贴板、命令、搜索、搜索历史和日志接口�?
## 桌面端同�?
在桌面端设置页可配置�?
- 后端地址，默�?`http://localhost:3000`
- 后端同步开�?- 后端账号与密�?- 测试后端连接
- 登录后端并保�?token
- 从后端拉取快捷网页、插件、剪贴板、命令、搜索历史和日志到本�?- 保存设置时会在已启用同步并登录后端的情况下推送设置到后端

## 构建

```bash
npm run build
```

## 桌面端打�?
生成 Windows 可运行目录：

```bash
npm run package:dir -w desktop-client
```

生成 Windows zip 分发包：

```bash
npm run package:zip -w desktop-client
```

产物位置�?
```text
desktop-client/release/win-unpacked/AToolBox.exe
desktop-client/release/AToolBox-1.0.0-win.zip
```

NSIS 安装包命令：

```bash
npm run package -w desktop-client
```

该命令需要能访问 GitHub 下载 NSIS 构建工具�?
## Docker

```bash
docker compose up -d
```

Docker Compose 会启�?MySQL 5.7 和后端服务，可按需调整 `docker-compose.yml` 中的数据库账号与端口�?后端容器会通过 `DB_CONNECT_RETRIES` �?`DB_CONNECT_RETRY_DELAY_MS` 等待 MySQL 就绪，避免启动顺序导致回落到 JSON 存储�?