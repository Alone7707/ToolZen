# ToolZen 全量插件 API 示例

该目录只用于演示 ToolZen 向第三方插件公开的能力，不包含文本编辑器、统计工具或其他业务功能。

开发文档中的“Electron Bridge 完整清单”包含账号、更新、商店、开发者专区、内部窗口等宿主内部通道；第三方插件模板只覆盖通过 `api` prop 稳定公开的能力，不直接调用 `window.toolzen`。

## 文件

```text
plugin-api-example/
  package.json
  vite.config.js
  manifest.json
  src/
    App.vue
    main.js
  dist/
    manifest.json
    index.js
  README.md
```

- `src/App.vue`：按文档分类展示全部运行时 API，每个能力都有独立调用入口和返回结果。
- `manifest.json`：演示权限、`features[].cmds`、`clipboardRules` 和进入动作。

## 调试

先执行 `pnpm install`，再执行 `pnpm dev` 持续构建。在客户端打开“开发者专区”，选择 `dist` 目录。修改源码后点击“重新加载”，再打开插件即可看到变化。

后台上传时同样选择 `dist` 目录。构建产物不能使用 Node.js、`require`、`fs` 或 Electron 内部 IPC，Vue 运行时仍由宿主提供。

## 能力清单

### 事件

- `getEnterAction`
- `onPluginEnter`
- `onPluginOut`
- `onPluginDetach`
- `onThemeChange`
- `onWindowShow`
- `onWindowHide`

### 窗口

- `hideMainWindow`
- `showMainWindow`
- `outPlugin`
- `detachWindow`
- `setExpendHeight`
- `isDetachedWindow`
- `getWindowType`
- `redirect`
- `setSubtitle`
- `setDetachPayload`
- `isDarkColors`

### 剪贴板

- `copyText`
- `readClipboardText`
- `readClipboardImage`
- `clearClipboard`
- `copyClipboardImage`
- `copyFile`（需要 `clipboard:write-files`）

### 输入与动态指令

- `initialText`
- `enterAction`
- `features[].cmds`：字符串、`regex`、`over`、`img`
- `clipboardRules`：`json`、`regex`、`url`、`timestamp`、`color`、`image`
- `setFeature` / `getFeatures` / `removeFeature`（需要 `feature:dynamic`）

### 系统

- `toast`
- `showNotification`
- `showOpenDialog`
- `showSaveDialog`
- `shellBeep`
- `shellOpenExternal`
- `getAppName`
- `getAppVersion`
- `getPlatform`
- `isDev`
- `isMacOS`
- `isWindows`
- `isLinux`

### 系统外壳（需要 `system:shell`）

- `shellOpenPath`
- `shellTrashItem`
- `getFileIcon`

### 设备与目录（不需要权限）

- `getNativeId`
- `getPluginLocalDataPath`
- `getPluginTempPath`
- `getStandardPaths`

### 能力协商

- `getApiLevel`
- `hasCapability`
- `getCapabilities`

### 网络与二维码

- `network.fetch`（需要 `network:fetch`）
- `renderQrCode`
- `getLocalAddresses`

### 局域网

- `lan.advertise` / `lan.discover` / `lan.stop`（需要 `lan:discover`）
- `lan.getInterfaces` / `lan.scan` / `lan.cancelScan`（需要 `lan:scan`）

### 屏幕

- `screenColorPick`
- `getPrimaryDisplay`
- `getAllDisplays`
- `getCursorScreenPoint`
- `getDisplayNearestPoint`
- `getDisplayMatching`
- `screenToDipPoint`
- `dipToScreenPoint`
- `screenToDipRect`
- `dipToScreenRect`

### 屏幕采集与悬浮窗（需要 `screen:capture`）

- `desktopCapturer.getSources`
- `capture.getStream`
- `systemPreferences.getMediaAccessStatus`
- `overlay.selectRegion`
- `floatWindow.open` / `close` / `resize`
- `postFloatMessage` / `onFloatMessage`

### 插件身份

- `pluginCode`
- `getPluginInfo`
- `getPluginConfig`
- `getWindowType`
- `isWindowActive`

### 文件

- `readClipboardFiles`
- `getPathForFile`
- `file.scan`
- `file.exists`
- `file.grant`
- `file.rename`
- `file.reveal`
- `file.read`（需要 `file:read-content`）
- `file.write`（需要 `file:write`）

第三方插件不开放用户账号、令牌或个人资料读取能力。

### 数据存储

- `db.get`
- `db.put`
- `db.remove`
- `dbStorage.getItem`
- `dbStorage.setItem`
- `dbStorage.removeItem`

### 定时任务（需要 `schedule:request`）

- `requestSchedule`
- `getSchedules`
- `removeSchedule`
- `onScheduleTrigger`

### 搜索框集成

- `onMainPush`（需要 `feature:mainpush`，且功能上声明 `mainPush: true`）
- `onPluginReady`（不需要权限）

### AI 能力

- `allAiModels`（不需要权限）
- `ai`（需要 `ai:chat`）
- `registerTool`（需要 `ai:tools`）

### 端口与进程

- `ports.list`（需要 `ports:read`）
- `ports.kill`（需要 `ports:kill`；**破坏性**，`confirmed: true` 才执行）

## 权限

模板声明了全部 17 项权限——它要演示每一项能力，缺一项那个按钮就只会拿到空值。

| 权限 | 用于 |
| --- | --- |
| `clipboard:read` / `clipboard:write` / `clipboard:write-files` | 剪贴板读写（文本 / 图片 / 文件） |
| `file:dialog` | 系统文件对话框 |
| `file:read` / `file:read-content` / `file:write` | 文件信息 / 内容 / 写入 |
| `network:fetch` | 宿主代发网络请求 |
| `lan:discover` / `lan:scan` | 局域网发现 / 网段扫描 |
| `screen:capture` | 屏幕采集、区域选区、置顶悬浮窗 |
| `system:shell` | 打开路径、移入回收站、取文件图标 |
| `schedule:request` | 定时任务 |
| `feature:dynamic` / `feature:mainpush` | 动态搜索入口 / 搜索框推送 |
| `ai:chat` / `ai:tools` | 调用平台 AI / 注册 AI 工具 |
| `ports:read` / `ports:kill` | 枚举监听端口 / 结束占用端口的进程 |

`renderQrCode`、`getLocalAddresses`、`getNativeId`、插件目录、`holdSessionReset`、`onPluginReady`
**不需要权限**，但仍登记在能力清单里（便于老客户端被 `requires` 拦下）。

## 验证

```bash
npx tsx scripts/verify-plugin-api-example.ts
```

它会：校验 manifest → 起本地托管服务取回入口 → 按宿主的方式加载模块 → SSR 渲染两条路径
（`api=null` 与 `api` 齐全）→ 检查顶栏契约 → **逐个调用全部示例**（确保没有哪个按钮点下去会崩）
→ 反向检查有没有漏掉某个 API。

完整说明：[ToolZen 插件开发文档](https://docs.toolzen.top/)
