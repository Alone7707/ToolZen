# 模块覆盖清单

| 模块 | 路径 | 难度 | 命中潜力 | 状态 | 发现数 | 备注 |
| --- | --- | ---: | ---: | --- | ---: | --- |
| 服务入口与认证/业务 API | `server/src/main.ts` | 5 | 5 | 挖掘中 | 0 | Express、JWT、同步接口 |
| 数据库核心 | `server/src/db` | 4 | 5 | 未覆盖 | 0 | schema、SQL、事务、反射 |
| 商店与插件包 | `server/src/store.ts` | 4 | 5 | 挖掘中 | 3 | 已覆盖包内容解码、公开下载计数边界与并发递增；其余上传、审核、发布链待继续 |
| 用户与权限 | `server/src/users.ts`; `server/src/admin-permissions.ts` | 3 | 5 | 未覆盖 | 0 | 管理权限、删除恢复 |
| 审计与日志 | `server/src/audit.ts` | 3 | 4 | 未覆盖 | 0 | 日志、保留策略 |
| 系统设置 | `server/src/settings.ts` | 3 | 4 | 未覆盖 | 0 | 运行配置、公开配置 |
| 邮件验证码 | `server/src/email.ts` | 3 | 5 | 未覆盖 | 0 | 验证码、限流 |
| 备份与调度 | `server/src/backup.ts`; `server/src/scheduler.ts` | 4 | 5 | 未覆盖 | 0 | 文件路径、恢复、定时任务 |
| 版本发布 | `server/src/app-releases.ts` | 4 | 5 | 未覆盖 | 0 | 发布物、latest 一致性 |
| 开发者功能 | `server/src/developer-guide.ts`; `server/src/developer-applications.ts` | 3 | 4 | 未覆盖 | 0 | 申请、指南、权限 |
| SQLite 管理 | `server/src/sqlite-admin.ts` | 4 | 5 | 未覆盖 | 0 | 管理端数据操作 |
| 管理端 API/会话/路由 | `server/admin-frontend/src/api.ts`; `session.ts`; `router.ts` | 3 | 5 | 未覆盖 | 0 | 鉴权、请求、下载 |
| 管理端页面与组件 | `server/admin-frontend/src/views`; `components`; `layout`; `stores` | 4 | 4 | 未覆盖 | 0 | 交互与响应式布局 |
| 桌面主进程核心 | `desktop-client/src/main/index.ts` | 5 | 5 | 挖掘中 | 1 | 已覆盖本地/WebDAV 恢复写入前校验；其余 IPC、文件、同步、更新待继续 |
| 本地应用图标 | `desktop-client/src/main/appIcons.ts` | 3 | 4 | 未覆盖 | 0 | 缓存、PowerShell、并发 |
| 开发插件服务器 | `desktop-client/src/main/devPluginServer.ts` | 2 | 5 | 已覆盖 | 2 | 已覆盖 HTTP 路由、实际路径边界、并发启停与资源回收 |
| WebDAV 备份 | `desktop-client/src/main/webdavBackup.ts` | 3 | 5 | 未覆盖 | 0 | 远端数据与压缩包 |
| Preload IPC 桥 | `desktop-client/src/preload/index.ts` | 3 | 5 | 未覆盖 | 0 | 暴露面与参数传递 |
| 桌面渲染核心 | `desktop-client/src/renderer/src/App.vue`; `main.ts`; `browserMock.ts` | 5 | 5 | 未覆盖 | 0 | 搜索、同步、状态机 |
| 桌面渲染工具 | `desktop-client/src/renderer/src/utils`; `composables` | 3 | 5 | 未覆盖 | 0 | 编码、插件 API、远端插件 |
| 桌面组件 | `desktop-client/src/renderer/src/components` | 4 | 4 | 未覆盖 | 0 | 账户、设置、启动器、插件 |
| 插件样例与模板 | `plugin-example`; `plugins/_template`; `server/public/plugins` | 2 | 4 | 未覆盖 | 0 | 清单、SDK 契约 |
| 迁移、脚本与部署配置 | `server/migrations`; `scripts`; Docker/构建配置 | 3 | 4 | 未覆盖 | 0 | 迁移、冒烟、部署 |
