# Bug Hunter 准备记录

- 项目：AToolBox，Electron + Vue 3 + TypeScript 桌面客户端、Express + SQLite 服务端、Vue 管理端、插件运行时。
- 入口：`desktop-client/src/main/index.ts`、`desktop-client/src/renderer/src/main.ts`、`server/src/main.ts`、`server/admin-frontend/src/main.ts`。
- 构建：pnpm workspace；根命令提供 build、typecheck 及各模块 smoke 脚本。
- 测试类型：白盒调用链审计、现有自动化冒烟、服务/API 黑盒、Web UI 黑盒。
- 工具分工：TypeScript/代码索引负责静态与调用链；pnpm/smoke 脚本负责动态行为；Vitest 用于新增聚焦回归；Playwright 用于 UI。
- 工具状态：pnpm、Node.js、TypeScript、项目依赖均已就绪；根 typecheck 已通过。
- 基础设施限制：技能包和仓库均未提供 `verify_life.py`、`launch_bug_hunter.py`、`module_coverage.py`、`tools_kb.py`、`prep_validate.py`，因此不能执行寿命及外部门禁命令，也不会伪造结算结果。
