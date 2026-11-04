# ToolZen 第三方插件开发指南

面向插件开发者的完整开发文档：从环境准备、目录结构、manifest 逐字段说明，到本地调试与上架发布。

字段校验规则、上传限制、审核基线等**硬性规格**以 [Plugin Spec v2](./plugin-spec.md) 为准（服务端 `server/src/store.ts` 的 `validateStoreManifest` 是校验的唯一事实来源）；本文侧重"怎么做"。

---

## 1. 插件是什么、怎么被加载

ToolZen 第三方插件源码使用 Vue 3 + Vite 开发，交付形态是一个**远程 Vue ESM 组件包**：

- 源码可正常使用 `.vue` 和 `.js` 文件，构建产物不打包 Vue，运行时从宿主 `window.Vue` 取；
- 用户在商店安装时只保存元数据和入口地址 `entryUrl`，**不下载代码**；
- 用户首次打开插件时，宿主用 `import(entryUrl?v=<version>)` 动态加载入口模块，取 `default` 导出的组件，以 `defineAsyncComponent` 挂载到插件工作区（加载超时 20 秒，同 `entryUrl + version` 只加载一次）；
- 插件与宿主运行在**同一渲染进程**（无 iframe 沙箱），因此可以使用浏览器标准能力与宿主暴露的少量 API，但没有 Node / Electron 主进程能力。

```text
商店安装                    首次打开
────────                   ────────
保存元数据 + entryUrl  →   import(entryUrl?v=version)
                           ↓ mod.default（Vue 组件）
                           defineAsyncComponent 挂载
                           props: { config, initialText }
```

加载实现见 `desktop-client/src/renderer/src/utils/remotePlugins.ts`，宿主容器见 `RemotePluginHost.vue`。

---

## 2. 环境准备

```bash
# 仓库根目录
pnpm install

# 终端 1：启动后端 API（商店接口，默认 3000 端口）
pnpm dev:server

# 终端 2：启动桌面端（Electron dev）
pnpm dev
```

本地插件由桌面端开发者专区提供临时静态服务，客户端会为选中的 `dist` 目录生成入口地址；后端 API 不负责托管本地插件目录。

---

## 3. 快速开始（5 分钟跑通）

```bash
# 1. 从模板生成插件工程（默认输出到 server/public/plugins/demo-my-tool/）
node scripts/create-plugin.mjs my_tool --name "我的工具"

# 2. 在生成的工程内安装依赖并持续构建
cd server/public/plugins/demo-my-tool
pnpm install
pnpm dev

# 3. 在桌面端开发者专区选择 dist 目录并打开调试
```

> `create-plugin.mjs` 参数：`node scripts/create-plugin.mjs <code> [--name "显示名"] [--out 输出目录]`。`code` 必须是 snake_case 小写字母开头。

---

## 4. 插件包目录结构

推荐使用 Vue 3 + Vite 开发，源码工程与上传包分离：

```text
my_plugin/
├── package.json
├── vite.config.js
├── manifest.json        # 插件元数据与商店展示信息（见 §5）
├── src/
│   ├── App.vue          # Vue SFC 根组件
│   ├── main.js          # 源码入口
│   └── components/      # 可继续拆分 .vue / .js 文件
└── dist/                # 客户端调试选择此目录；上架时把 dist 打成 zip 上传
    ├── manifest.json    # 【必需】构建时复制
    ├── index.js         # 【必需】自包含 ESM 入口
    └── README.md        # 【可选】说明文档
```

各文件职责：

| 文件 | 必需 | 职责 |
|------|------|------|
| `src/App.vue` | ✅ | 使用 template、script、style 编写界面与业务逻辑 |
| `src/main.js` | ✅ | 默认导出根组件，供 Vite 构建 |
| `dist/manifest.json` | ✅ | 商店目录展示、安装元数据、权限声明、剪贴板规则的唯一来源；`code` 必须与后台登记一致 |
| `dist/index.js` | ✅ | 构建后的 ESM 入口；`export default` Vue 组件；入口文件必须真实存在于包内 |
| `src/**/*.vue`、`src/**/*.js` | — | 源码可按正常 Vue 工程拆分；Vite 会合并为上传产物 |
| `.svg/.md/.txt/.json` | — | 静态资源与文档 |

**上传硬限制**（服务端强制，超出直接 400；下表是对**解包后**的插件包而言）：

| 限制项 | 值 |
|--------|-----|
| 文件数量 | ≤ 20 个 |
| 单文件 | ≤ 512 KB |
| 包总大小 | ≤ 2 MB |
| 目录深度 | ≤ 3 层 |
| 扩展名白名单 | `.js` `.mjs` `.json` `.css` `.md` `.svg` `.txt` `.png` `.jpg` `.jpeg` `.webp` `.gif` |
| 路径字符 | 仅 `A-Z a-z 0-9 _ - . /`；禁止 `..`、绝对路径、重复路径 |
| 上传 zip | ≤ 8 MB（请求体上限，与上面几条独立） |

上传成功后的服务端托管形态（**每个版本一个不可变目录**）：

```text
server: data/store-packages/<code>/<version>/**
entryUrl: /store-packages/<code>/<version>/<entry>
```

---

## 5. manifest.json 详解

完整校验规则见 [Plugin Spec v2 §2](./plugin-spec.md)。带注释的完整示例：

```jsonc
{
  // 全商店唯一标识，先到先得；2-50 位 snake_case，小写字母开头
  "code": "word_counter",
  // 商店与启动器里的显示名，1-50 字符
  "name": "字数统计",
  // semver 三段式。发布版本内容不可变，任何代码改动都必须递增它
  "version": "1.0.0",
  // 1-500 字符；会展示在商店卡片与详情页
  "description": "统计文本字数、词数与行数",
  // 1-50 字符
  "author": "someone@example.com",
  // 包内相对路径的 .js/.mjs 入口，必须存在于包内；默认 index.js
  "entry": "index.js",
  // 当前固定 "vue"
  "runtime": "vue",
  // 商店分类：取后台「插件分类」页维护的清单（默认开发工具 / 效率办公 / 媒体处理 / 系统工具）
  "category": "效率办公",
  // 主搜索匹配词，≤10 项、单项 ≤30 字符；建议中英文都放
  "keywords": ["count", "word", "字数"],
  // 商店展示标签，≤10 项
  "tags": ["文本", "社区"],
  // ≤8 字符的字符/emoji，或 ≤300 字符的 http(s) 图片 URL
  "icon": "🔢",
  // 权限声明制，白名单：clipboard:read / clipboard:write / network:fetch / file:dialog / file:read / file:write / screen:capture
  "permissions": ["clipboard:write"],
  // 【可选】兼容性声明：老客户端靠它决定「拦下」还是「降级」，见 §8。
  // 不写 = 不挑宿主（存量插件都属此类，改动前发的插件不受影响）。
  // 能用降级解决的一律写 optional，只有「旧客户端上整个插件都没意义」才写 requires。
  "minApiLevel": 1,
  "requires": [],
  "optional": [],
  // 商店详情页功能点列表，≤12 项；cmds 让功能可被主搜索直接触发（见 §9）
  "features": [
    { "name": "字数统计", "description": "字符 / 词 / 行三维统计", "code": "count", "cmds": ["count", "字数"] }
  ],
  // 剪贴板快捷识别规则（见 §9），没有就写 []
  "clipboardRules": [],
  // 用户可覆盖的默认配置，≤20 键，值仅 string/number/boolean
  "config": { "trimWhitespace": true },
  // 【可选】插件主页 / 仓库地址（商店详情页"主页"链接）
  "homepage": "https://github.com/example/word-counter",
  // 【可选】商店详情截图，≤6 张；可写包内相对路径（上传后自动补全为托管地址）或外链 http(s)
  "screenshots": ["assets/shot-1.png"],
  // 【可选】更新记录（新→旧，≤30 条），商店详情页"更新记录"展示
  "changelog": [
    { "version": "1.0.0", "date": "2025-07-01", "notes": "首个版本" }
  ]
}
```

注意：

- `code` 决定安装、更新、卸载的身份识别，发布后**不可更改**；
- `version` 是客户端缓存指纹（`entryUrl?v=<version>`），改了代码不改版本 → 已安装用户永远拿到旧代码；
- `permissions` 声明会展示给用户，声明白名单外的权限会被 400 拒绝；未声明的能力后续版本会在运行时逐步强制拦截；
- `minApiLevel` / `requires` / `optional` 是可选的**兼容性声明**，与权限是两条独立的轴（权限管安全、能力管兼容），详见 §8。不声明等价于「不挑宿主」；
- `requires` 里写了 `screen:capture` 这类能力时，`minApiLevel` 要么不写（宿主按能力推导），要么写 ≥ 它隐含的级别，否则上传会被打回；
- 评分、下载量、更新时间等商店统计由服务端维护，不在 manifest 声明；
- `screenshots` 建议 480×300 以上、8:5 比例；包内相对路径的图片必须真实存在于上传包中，否则会被丢弃。

---

## 6. 编写插件组件

### 6.1 最小骨架

```vue
<script setup>
import { ref } from 'vue'

const props = defineProps({
  /** Manifest 配置与用户覆盖配置。 */
  config: { type: Object, default: () => ({}) },
  /** 打开插件时宿主带入的文本。 */
  initialText: { type: String, default: '' },
  /** 本次进入动作。 */
  enterAction: { type: Object, default: null },
  /** 宿主公开插件 API。 */
  api: { type: Object, default: null }
})
// 宿主传入的插件运行参数。
const text = ref(props.initialText)
// 当前展示文本。
</script>

<template>
  <main class="plugin-my-plugin">{{ text || 'Hello ToolZen plugin' }}</main>
</template>
```

要点：

1. 源码可正常 `import { ref, computed } from 'vue'`；模板的 Vite 配置会映射到宿主 `window.Vue`，构建产物不重复打包 Vue。
2. `src/main.js` 必须 `export default App`；构建产物导出别的形态会加载失败并向用户展示错误。
3. 可以使用 Vue SFC 的 `<template>`、`<script setup>` 和 `<style>`，也可拆分多个 `.vue` 与 `.js` 文件。
4. 样式类名使用 `plugin-` 前缀，禁止修改宿主全局样式。
5. **没有** Node / Electron API（无 `require`、无 `fs`、无 ipcRenderer 直连），只有浏览器环境 + §7 的宿主能力。

### 6.2 生命周期与关闭

- 插件打开 = 组件挂载；用户按 Esc / 切换视图 = 组件卸载。请在 `onUnmounted` 清理定时器、事件监听。
- 插件可以**主动关闭自己的工作区**：向 window 派发 Escape 键事件（宿主全局监听）：

```js
window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
```

官方取色器（无界面插件，打开即执行、完成即关闭）就是这样收尾的。

### 6.3 initialText 与 config

- `initialText`：来自剪贴板快捷识别或搜索框的文本。建议 `watch` 它，宿主可能在插件已打开时更新该值。
- `config`：manifest 的 `config` 默认值 + 用户在插件设置里的覆盖值。只读使用；持久化修改由宿主的插件配置界面完成。

---

## 7. 可用的宿主能力

### 7.1 宿主 api 对象（推荐，对齐 uTools window.utools）

宿主会把一个按插件隔离的 API 对象通过 **`api` prop** 传入组件（浏览器直开预览等场景可能为 `null`，使用前判空）：

```js
setup(props) {
  const copy = async (text) => {
    if (props.api) return props.api.copyText(text)      // 走主进程，失焦可用
    return navigator.clipboard.writeText(text)          // 预览环境兜底
  }
  props.api?.onPluginEnter((action) => {
    // action = { code: featureCode, type: 'text'|'regex'|'over'|'img'|'file'|'open', payload, files? }
  })
}
```

| 方法 | uTools 对应 | 说明 |
|------|-------------|------|
| `api.copyText(text)` | `utools.copyText` | 复制文本（需声明 `clipboard:write`） |
| `api.toast(message, durationMs?)` | — | 在主应用当前窗口显示短暂 Toast，默认 3000ms |
| `api.showNotification(body, title?)` | `utools.showNotification` | 系统通知 |
| `api.hideMainWindow()` | `utools.hideMainWindow` | 最小化主窗口 |
| `api.outPlugin()` | `utools.outPlugin` | 主窗体内返回搜索页；独立窗口内关闭当前窗口 |
| `api.setSubtitle(text)` | — | 写宿主标题栏上的副标题（当前功能名），≤ 40 字 |
| `api.setDetachPayload(fn)` | — | 注册「双击标题栏分离时带走什么」，传 `null` 取消 |
| `api.detachWindow(options?)` | — | 分离为可缩放、失焦不隐藏的独立插件窗口，返回是否成功 |
| `api.isDetachedWindow()` | — | 当前插件实例是否已位于独立窗口 |
| `api.redirect(code, payload?)` | `utools.redirect` | 跳转到其他插件并携带文本 |
| `api.getEnterAction()` | — | 当前进入动作 |
| `api.onPluginEnter(cb)` / `api.onPluginOut(cb)` | `utools.onPluginEnter/Out` | 进入/退出回调，返回取消函数 |
| `api.db.get/put/remove(key)` | `utools.db` | 按插件隔离的 JSON 键值持久化 |
| `api.dbStorage.getItem/setItem/removeItem` | `utools.dbStorage` | 按插件隔离的字符串存储 |
| `api.screenColorPick()` | `utools.screenColorPick` | 全屏取色，`{ hex }` 或 null |
| `api.shellOpenExternal(url)` | `utools.shellOpenExternal` | 系统浏览器打开链接 |
| `api.showOpenDialog(options?)` / `api.showSaveDialog(options?)` | `utools.showOpenDialog` / `utools.showSaveDialog` | 系统文件对话框；需 `file:dialog` |
| `api.shellBeep()` | `utools.shellBeep` | 播放系统提示音 |
| `api.getPrimaryDisplay()` / `api.getAllDisplays()` | `utools.getPrimaryDisplay` / `utools.getAllDisplays` | 读取显示器布局 |
| `api.getCursorScreenPoint()` / `api.getDisplayNearestPoint()` / `api.getDisplayMatching()` | 对应 uTools 屏幕 API | 读取鼠标坐标与目标显示器 |
| `api.screenToDipPoint()` / `api.dipToScreenPoint()` / `api.screenToDipRect()` / `api.dipToScreenRect()` | 对应 uTools 屏幕 API | 屏幕像素与 DIP 坐标换算 |
| `api.isDarkColors()` | `utools.isDarkColors` | 是否深色主题 |
| `api.setExpendHeight(height, options?)` | `utools.setExpendHeight` | 调整主窗口内容高度；`options.minimumHeight` 抬升窗口最小高度，`animate`/`durationMs` 控制过渡 |
| `api.readClipboardFiles()` | `utools.getCopyedFiles` | 剪贴板里的文件绝对路径；需 `clipboard:read` |
| `api.getPathForFile(file)` | `utools.getPathForFile` | 把拖进来的 `File` 反查成本地路径（拿不到返回 `''`） |
| `api.file.scan(paths, options?)` | — | 读文件元数据（名称/主名/扩展名/大小/时间/是否目录），结果是 `{ ok, entries, errors, truncated }`；传目录会展开一级子项，`recursive` 再往下钻；需 `file:read` |
| `api.file.exists(paths)` | — | 批量判断路径是否存在，`exists` 与入参按下标一一对应；需 `file:read` |
| `api.file.reveal(path)` | `utools.shellShowItemInFolder` | 在文件管理器里定位路径；需 `file:read` |
| `api.file.grant(paths)` | — | 把路径登记进本次会话的授权范围，返回 `{ ok, granted, rejected }`；需 `file:write` |
| `api.file.rename({ items, dryRun?, onConflict?, continueOnError? })` | — | 批量重命名，逐项返回 `results`（`ok`/`code`）与 `items`（`status`/`reason`）；需 `file:write` |
| `api.network.fetch(input, init?)` | — | 宿主主进程代发的网络请求，不受同源策略限制，返回真正的 `Response`（含 body 流）；需 `network:fetch`，用法见 §7.3 |
| `api.file.write({ path, name?, data, mimeType? })` | — | 把二进制内容写入磁盘，返回 `{ ok, path }`（`path` 是**真实落盘路径**，可直接喂给 `api.file.reveal`）；需 `file:write`，且路径必须是本次会话里用户交出来的（`showSaveDialog` 选中 / 剪贴板文件 / 拖放登记 / 事先 `grant`），否则回 `{ ok: false, code: 'not-granted' }`；单次上限 512MB |
| `api.desktopCapturer.getSources(options?)` | — | 枚举可录制的屏幕与窗口（标题 / 缩略图 / 应用图标）；需 `screen:capture`。`thumbnailSize` 给 `{width:0,height:0}` 表示不要缩略图，枚举更快 |
| `api.capture.getStream({ sourceId, audio?, fps? })` | — | 按源取流，返回 `MediaStream`；需 `screen:capture`。**必须在用户手势里调用**（规范要求 transient user activation，且文档要处于聚焦状态）。`audio.speaker` 请求系统声音 |
| `api.systemPreferences.getMediaAccessStatus(type)` | — | 查 `'screen'` / `'microphone'` / `'camera'` 的系统级权限状态，用于给出「去系统设置授权」这种可操作提示；需 `screen:capture` |
| `api.overlay.selectRegion()` | — | 在**真实桌面**上开一层透明置顶覆盖层让用户框选，返回 DIP 屏幕坐标矩形（取消为 `null`）；需 `screen:capture` |
| `api.floatWindow.open({ width, height, excludeFromCapture?, showInactive?, persistPosition? })` | — | 在**所有应用之上**开一个小窗并加载插件自己的产物；需 `screen:capture`。同一插件只留一个，重复调用会把它拎到前面 |
| `api.floatWindow.close()` | — | 关闭悬浮窗；需 `screen:capture`。**停止任务时必须真的调到**，否则屏幕上会永久留一条浮着的窗口 |
| `api.floatWindow.resize({ width, height })` | — | 按内容重新量一次尺寸，只改尺寸不动位置；需 `screen:capture` |
| `api.floatWindow.beginDrag/updateDrag/endDrag()` | — | 拖动悬浮窗的三个信令；位移由宿主按屏幕坐标算（多屏混合 DPI 下渲染层算不准）；需 `screen:capture` |
| `api.postFloatMessage(payload)` / `api.onFloatMessage(cb)` | — | 插件两个窗口之间的消息通道；方向由宿主按发送者身份判定；需 `screen:capture` |
| `api.getWindowType()` | — | `'main'` / `'detach'` / `'float'`；悬浮窗里靠它认出自己那一侧；**不需要权限** |
| `api.holdSessionReset(held)` | — | 阻止主窗口隐藏后的会话重置：主窗口收起 30 秒后插件页默认会被卸载，后台任务会断。开始任务 hold、结束 release；窗口关闭时宿主自动释放；**不需要权限** |
| `api.hideMainWindowKeepAlive(hold?)` | — | 「收起窗口但别卸载我」一次搞定（等价 `holdSessionReset(true)` + `hideMainWindow()`）；**不需要权限** |

### 7.1.1 屏幕采集（`screen:capture`）

录屏 / 截屏类插件需要的整块能力，一个权限全包：

```js
// 1) 枚举（窗口录制的前提：渲染层永远枚举不到采集源）
const sources = await api.desktopCapturer.getSources({ thumbnailSize: { width: 320, height: 200 } })
const target = sources.find((s) => s.kind === 'window')

// 2) 取流 —— 必须写在用户点击的回调里
button.onclick = async () => {
  const stream = await api.capture.getStream({
    sourceId: target.id,
    audio: { speaker: true },   // 系统声音（Windows 可靠）
    fps: 30
  })
  const recorder = new MediaRecorder(stream)
  // ...
}

// 3) 录制期间别让宿主把插件页重置掉
await api.holdSessionReset(true)
// ... 录制结束 ...
await api.holdSessionReset(false)

// 或者一次搞定「收起窗口 + 别卸载我」：
api.hideMainWindowKeepAlive()
```

几个容易踩的点：

- **取流必须在用户手势里**。`getDisplayMedia` 要求 transient user activation 且文档处于聚焦状态；放在定时器或 `await` 之后再调会被拒。
- **系统声音看平台**。Windows 可靠；macOS 需要 14.2+ 且宿主 `Info.plist` 带 `NSAudioCaptureUsageDescription`（缺了会**静默**给一条永远没有数据的音轨）；Linux 不支持。拿不到音轨时宿主会在控制台留一条警告——结合 `api.systemPreferences.getMediaAccessStatus('screen')` 判断是不是被系统拒了。
- **`getSources` 的缩略图是 base64**。只枚举不显示时传 `{ width: 0, height: 0 }`，明显更快、IPC 也更小。
- **`overlay.selectRegion()` 返回的是 DIP 屏幕坐标**，配合 `api.screen.getDisplayMatching(rect)` 换算到采集流内的位置。
- **写文件要先拿路径**。`api.file.write` 只肯写用户交出来的路径：先 `api.showSaveDialog()` 拿到路径（宿主会自动登记授权），再写。这样保存后能拿到真实路径并 `api.file.reveal(path)` 定位。

### 7.2 浏览器标准能力

插件与宿主同渲染进程，除 `api` 外也可使用（其余 `window.toolzen` 上的方法属宿主内部实现，随时可能变化，不要依赖）：

| 能力 | 用法 | 对应权限声明 |
|------|------|--------------|
| 全屏取色 | `new window.EyeDropper().open()`（标准 EyeDropper API） | — |
| 哈希计算 | `await window.toolzen.hashText({ algorithm: 'md5'\|'sha1'\|'sha256'…, text })` | — |

说明：

- **网络请求**：普通 `fetch` 只在目标服务返回 CORS 头时可用；自建网关、多数模型接口不返回，请改用 `api.network.fetch`（见 §7.3）。
- **剪贴板**：优先 `api.copyText` 而不是 `navigator.clipboard.writeText`——后者在应用窗口隐藏/失焦时会失败（浏览器安全策略）。
- **取色**：桌面端已把 `window.EyeDropper` 替换为全屏实现（原生 Electron 只能取本窗口内像素），按标准 API 调用即可取全屏任意位置颜色；取消时抛 `AbortError`。
- **Toast 与通知**：`api.toast()` 显示 ToolZen 主应用的站内全局提示，不需要权限；`api.showNotification()` 发送 Electron 系统通知，浏览器预览环境降级为 Web Notification（需用户授权）。
- **独立窗口**：`await api.detachWindow({ title, featureCode, initialText, width, height })`；插件身份和入口由宿主从安装记录绑定，同一功能重复调用只聚焦已有窗口。独立窗口内调用 `api.outPlugin()` 会关闭当前窗口。一般不用自己调——用户双击宿主标题栏就能分离，只要用 `api.setDetachPayload(() => ({ initialText: 当前内容 }))` 告诉宿主要带走什么。
- **标题栏**：插件在主窗体里运行时，顶部 48px 的标题栏由宿主渲染（图标 / 插件名 / 功能副标题 / 返回启动器 / 按住拖窗口 / 双击分离），和主窗体同底色。插件**不要**自绘标题栏、不要摆「返回启动器」/「分离为独立窗口」按钮，也**不要**声明 `-webkit-app-region: drag`（该区域在 Windows 上被系统当成原生标题栏，按下后鼠标消息不再进 DOM，里面的按钮、划选、双击全部失效）。插件能定制的只有 `api.setSubtitle(功能名)` 与 `api.setDetachPayload(fn)` 两项，示例见 `plugin-api-example/src/App.vue` 的 `onMounted`。
- **分离时正在进行的请求**：独立窗口是全新的渲染进程，插件里的模块状态与 `AbortController` 都带不过去；但请求本身由宿主主进程持有，分离时会把「正在读哪条流」一并交给新窗口（宿主自己处理，插件无需调用任何 API）。插件要做的只有一件事：**在新窗口挂载后照常重新发起同一条请求**——宿主认得出这是接续，不会再向服务商发第二次，`Response` 会把整条流从头重放，解析逻辑不必为接续做特殊处理（但也别把已解析出的内容再拼一次）。不重新发起也不会坏，只是独立窗口里停在分离那一刻。

### 7.3 网络请求（`api.network.fetch`，宿主主进程代发）

插件跑在宿主渲染进程里（没有 iframe 沙箱），插件里的浏览器 `fetch` 受同源策略约束：目标服务不返回 CORS 头就会直接失败，报 `Failed to fetch`——用户的自建模型网关、多数中转 API 都不返回 CORS 头。声明 `network:fetch` 后改用 `api.network.fetch`，请求由**宿主主进程**发出，不受 CORS 限制；响应体边收边推，流式对话（SSE）的逐字输出与直连时完全一样。

先在 manifest 里声明权限：

```jsonc
// manifest.json
{ "permissions": ["network:fetch"] }
```

用法与浏览器 `fetch` 同名同形：

```js
const resp = await api.network.fetch('https://example.com/v1/chat/completions', {
  method: 'POST',
  headers: [['Authorization', 'Bearer sk-xxx'], ['Content-Type', 'application/json']],
  body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: '你好' }], stream: true })
})
if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${await resp.text()}`)
const reader = resp.body.getReader()      // 与直连一样，可以边收边读
```

要点：

- **必须先声明 `network:fetch`**：没声明的插件调用它会直接抛 `TypeError`（消息里点明缺哪个权限），宿主不会真的替它发请求；
- 只接受 `http:` / `https:`，`file:` 与自定义 scheme 会被拒；请求不带宿主自己的 cookie，上游 `set-cookie` 也不透传；
- 请求头按 `[名, 值]` 成对传，同名头逐条原样传、不会被合并覆盖；普通对象或 `Headers` 也收；
- 请求体**只支持字符串**：`FormData` / `Blob` 等会被拒绝并抛 `TypeError`，请自己序列化（如 `JSON.stringify`）；
- 返回的是真正的 `Response`：`status` / `statusText` / `ok` / `headers` / `body` 流都在，`resp.text()` / `resp.json()` 照常用；`204` / `205` / `304` 这类没有正文的响应，`resp.body` 为 `null`，别直接 `.getReader()`；
- 失败怎么分辨：中断（`init.signal` 触发，或用户点停止）以 `AbortError` 收尾（`error.name === 'AbortError'`），其余失败抛 `TypeError` 并带一个 `code` 字段（`ENOTFOUND`、`ETIMEDOUT`、`ECONNREFUSED`、`ABORT_ERR`、`EINVALID_HEADER` 等），按 `code` 给提示比读 message 稳；其中 `EINVALID_HEADER` 是请求头的值不合法（比如从剪贴板粘贴密钥时带进了换行），请求被拒绝、没有发出——宿主不会为了发出去而悄悄丢掉某个头；
- 等待响应头有超时（默认 2 分钟、上限 10 分钟）；响应体本身不设时限，靠中断结束；单次响应体上限 256 MB，超出以 `EFBIG` 收尾；
- **预览模式不可用**：浏览器直开预览（没有主进程）时 `api.network.fetch` 会以 `NOT_SUPPORTED` 失败（抛出的 `TypeError` 带该 `code`），预览时请退回浏览器 `fetch` 或给假数据；
- **兼容旧宿主**：早期版本没有这个能力，插件应能退回浏览器 `fetch`——仓库内置的 AI 对话插件就是注入 `setHostFetch(...)`，没注入时用全局 `fetch`（见 `desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/providers.js`）。

---

## 8. 兼容性：怎么处理"用户还在旧版本客户端"

这是三方插件最容易踩的坑：**你的插件代码可以随时更新（远程 ESM，改完发布即生效），但插件能调用的宿主能力长在客户端里，加一样新能力就必须发一版客户端。** 而总有一部分用户停在旧版本没更新。

你写的插件在他们机器上跑不动那部分功能，是必然的；但**白屏、或者一句跟真正原因无关的 `TypeError`，是可以避免的**——那是插件作者的责任。

### 8.1 先判断：这件事真的需要新客户端吗

写代码之前先问自己一句：**这个能力能不能走服务端？**

| 需求 | 做法 | 要发客户端吗 |
|------|------|--------------|
| AI 调用、格式转换、第三方 API 代理、云端存储 | 自己的服务端做接口，插件用 `api.network.fetch` 调 | **不用**，老客户端天然支持 |
| 用户资料、同步、配额 | 同上 | **不用** |
| 屏幕采集、原生剪贴板格式、文件系统、窗口控制、全局快捷键 | 只能宿主提供 | **要** |

能走服务端就走服务端——这是唯一能让老用户也正常用上功能的办法。**只有当能力确实必须由 Electron 提供时，才进入下面的兼容处理。**

### 8.2 探测 + 降级（推荐做法）

宿主暴露了能力探测接口，**都不需要权限**：

```js
/**
 * 探测宿主能力。
 *
 * 注意两点：
 * 1. 老客户端上 `hasCapability` 这个方法根本不存在，所以必须判 typeof，
 *    直接调用会抛 TypeError——那正是我们要避免的；
 * 2. 它回答的是「宿主会不会」，不代表你的插件被授权。真实调用仍要过权限门
 *    （manifest 里声明的 permissions）。
 */
function supports(api, name) {
  try {
    return typeof api.hasCapability === 'function' && api.hasCapability(name) === true
  } catch {
    return false
  }
}

// 用它包住所有「新能力」路径
if (supports(api, 'screen:capture')) {
  const stream = await api.capture.getStream({ sourceId })
  // ...
} else {
  api.toast('屏幕采集需要升级 ToolZen 客户端')
  // 更好的做法：退回旧实现，而不是只弹个提示
}
```

也可以读 `api.getApiLevel()`（返回整数），但**不要拿 `getAppVersion()` 去比较版本号**——版本号里既有修 bug 也有加能力，拿它当能力判据迟早误判。

当前的能力级别对照见 [Spec §5.1](./plugin-spec.md)。

### 8.3 声明式兼容（更省事）

比手写探测更省事的做法：在 `manifest.json` 里声明，**宿主会在加载你的插件之前就判定**——不兼容时直接显示「请升级客户端」的提示页，而不是把你的插件加载起来再炸。

```jsonc
{
  "minApiLevel": 2,                   // 粗粒度：至少 2 级宿主
  "requires": ["screen:capture"],      // 硬依赖：缺了拒绝打开
  "optional": ["clipboard:read"]       // 可选：缺了只降级，不影响加载
}
```

**怎么选 `requires` 还是 `optional`——这条最重要：**

- **能用降级解决的，一律写 `optional`。** 缺了只是少个功能，插件照常可用；
- **只有「整个插件在旧客户端上毫无意义」时才写 `requires`。** 它会导致旧用户完全打不开你的插件——对他们是硬伤害。

不写任何兼容字段是合法的（等价于「不挑宿主」），但插件里就该用 §8.2 的探测兜住新能力。

### 8.4 商店会替你提前提示用户

声明了 `requires` 之后，你不必自己做任何商店侧的事——**商店页会自动展示兼容状态**：

- 卡片上出现「需更新客户端」徽标；
- 未安装的用户点「安装」会被拦下（避免白装一次再卸载）；
- 已经装过的用户仍然能打开，看到的是客户端的升级提示页。

也就是说，用户在你插件还没被打开之前就知道「需要更新客户端」，而不是打开后被拦住。你唯一要做对的事就是把 `requires` / `optional` 写准。

### 8.5 一个完整的兼容写法

「宿主有没有这个能力」和「插件有没有被授权」是两个独立条件，**都要满足才能调用**。下面是一个录屏插件按这两条轴选择模式的例子：

```js
// 宿主会不会（版本问题：老客户端没有这个能力）
function supports(api, name) {
  try {
    return typeof api.hasCapability === 'function' && api.hasCapability(name) === true
  } catch {
    return false
  }
}

export default {
  props: ['api'],
  data() {
    return { mode: 'fallback', reason: '' }
  },
  mounted() {
    // 插件有没有被授权（声明问题：manifest 里没写 permissions 就用不了）。
    // 由宿主传入的 permissions 决定，插件自己拿不到，只能直接试——失败按权限不足处理。
    if (!supports(this.api, 'screen:capture')) {
      // 版本问题：老客户端压根没有屏幕采集，提示用户升级。
      this.mode = 'fallback'
      this.reason = '当前客户端版本不支持屏幕采集，请升级 ToolZen'
      return
    }
    this.mode = 'capture'
  },
  methods: {
    async start() {
      if (this.mode !== 'capture') return
      try {
        const stream = await this.api.capture.getStream({ sourceId: this.sourceId })
        // ... 正常录制
      } catch (error) {
        // 走到这里通常是两类原因，分开提示比笼统报错有用得多：
        // - 提示里点名缺权限：manifest 少写了 screen:capture，改 manifest 重发即可；
        // - NotAllowedError：用户在系统级授权里拒绝了，引导去系统设置。
        this.reason = error?.name === 'NotAllowedError'
          ? '系统未授权屏幕录制，请到系统设置里开启'
          : String(error?.message || '屏幕采集失败')
      }
    }
  }
}
```

> 注意 `mode` 的判断只看「宿主会不会」——插件自己读不到「我有没有被授权」（`permissions` 是宿主侧的），所以权限那一半靠**调用时捕获错误**来处理。这也是为什么 manifest 里的 `permissions` 必须和代码里实际调用的能力对得上。

---

## 9. 触发方式：features[].cmds 与 clipboardRules

### 9.1 features[].cmds：主搜索指令（对齐 uTools）

在 manifest 的功能点上声明 `cmds`，用户在主搜索框输入即可直接触发该功能，命中信息通过 `enterAction` prop 与 `api.onPluginEnter` 传入：

```json
{
  "features": [
    { "name": "JSON 美化", "description": "缩进格式化", "code": "json_pretty", "cmds": ["json", "格式化"] },
    { "name": "颜色转换", "code": "color", "cmds": [{ "type": "regex", "match": "^#[0-9a-fA-F]{6}$" }] },
    { "name": "长文本处理", "code": "long_text", "cmds": [{ "type": "over", "minLength": 20 }] },
    { "name": "识别图片", "code": "ocr", "cmds": [{ "type": "img" }] }
  ]
}
```

| 指令形态 | 触发条件 | enterAction |
|----------|----------|-------------|
| 字符串关键字 | 输入词与关键字前缀互相匹配，结果区显示"插件指令" | `{ code, type: 'text', payload: 输入词 }` |
| `{ type: 'regex', match, flags? }` | 输入整体命中正则，显示"快捷指令" | `{ code, type: 'regex', payload: 输入词 }` |
| `{ type: 'over', minLength?, maxLength? }` | 任意文本长度落在区间内 | `{ code, type: 'over', payload: 输入词 }` |
| `{ type: 'img' }` | 剪贴板图片 / 粘贴图片候选栏 | `{ code, type: 'img', payload: dataUrl }` |
| `{ type: 'file', extensions: ['.md'] }` | 剪贴板里有匹配文件（`extensions` 可选，未配置时保持原行为） | `{ code, type: 'file', payload: 匹配路径按 \n 拼接, files: [匹配的绝对路径] }` |

- `code` 是回传给插件的功能编码（省略时为 `main`），一个功能最多 12 条指令；
- 关键字指令是"输入命令打开功能"，regex/over 是"输入内容被识别"，img 走图片候选栏，file 走剪贴板文件候选栏；
- 与剪贴板识别互补：cmds 作用于**主搜索输入**，clipboardRules 作用于**快捷键唤出时的剪贴板**。

### 9.2 clipboardRules：剪贴板快捷识别

用户按全局快捷键唤出 ToolZen 时，宿主会检查剪贴板文本；命中你声明的规则时，自动填入搜索框并提示"打开你的插件"，命中文本会作为 `initialText` 传入（`enterAction.code` 为 `clipboard`）。

```json
{
  "clipboardRules": [
    {
      "name": "JSON 对象/数组",
      "pattern": "以 { 或 [ 开头，且可被 JSON.parse 解析",
      "example": "{\"id\":1}",
      "action": "打开 JSON 格式化",
      "matchType": "json"
    },
    {
      "name": "URL Params",
      "pattern": "key=value&key2=value2 参数串",
      "example": "id=1&tag=a",
      "action": "打开参数转换",
      "matchType": "regex",
      "regex": "^\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*$",
      "regexFlags": "i"
    }
  ]
}
```

- `matchType` 可选：`json`（可被 JSON.parse 的对象/数组）、`regex`（配 `regex`/`regexFlags`）、`url`、`timestamp`（10/13 位）、`color`（#RGB / rgb() / hsl()）、`image`（剪贴板图片）、`file`（剪贴板里是文件）。
- `matchType: "file"` 的规则不参与文本匹配：用户复制文件后按快捷键唤出主窗体时，宿主读出剪贴板里的文件路径，把声明了 `file` 规则的插件以「快捷识别」卡片排在最前；`pattern` / `example` / `action` 只作为文案，`regex` 不必填。
- `pattern` / `example` / `action` 是给用户看的说明文案，会在商店详情页展示。
- 正则须可编译且无灾难性回溯（审核项），匹配范围尽量克制，避免抢占其他插件的识别。
- 不需要就写 `[]`（如取色器）。

### 9.3 剪贴板文件与文件能力

「复制文件 → 按快捷键 → 处理这批文件」这条路的完整写法：

```jsonc
// manifest.json
{
  "permissions": ["clipboard:read", "file:read", "file:write"],
  "clipboardRules": [
    { "name": "剪贴板文件", "pattern": "剪贴板中复制的文件", "example": "复制几个文件后唤出主窗口", "action": "批量重命名", "matchType": "file" }
  ]
}
```

```vue
<script setup>
const props = defineProps({ enterAction: { type: Object, default: null }, api: { type: Object, default: null } })
// 本次要处理的文件路径：优先用进入动作带过来的，独立窗口或按插件名打开时回退到剪贴板。
const files = ref([])

/** 预检 + 真正落地：先 dryRun 给用户看清单，确认后再跑一遍。 */
async function renameWithPrefix(prefix) {
  const items = files.value.map((path) => ({ from: path, to: path.replace(/[^\\/]+$/, prefix + path.split(/[\\/]/).pop()) }))
  const preview = await props.api.file.rename({ items, dryRun: true })
  // ok 为 false 时：results 里逐项带 ok / code，items 里的 reason 说明为什么没改。
  if (!preview.ok) return preview
  return props.api.file.rename({ items })
}
</script>
```

要点：

- 声明了 `matchType: "file"` 或 `cmds: [{ type: 'file' }]` 的插件，才会在剪贴板里有文件时出现在快捷识别卡片里；两者选一个就行，同时声明只是多一种触发方式；
- 文件指令和剪贴板文件规则都可配置 `extensions: [".md"]`，按最后一段扩展名匹配并忽略大小写；配置后排除文件夹，空数组不匹配文件，未配置时保持原行为；
- 混合复制时，只有包含匹配文件的入口会显示；卡片说明、`enterAction.files` 和 `payload` 都只包含匹配路径，按插件名称打开时同样过滤；
- 仅处理 Markdown 文件时，已有的 `{ type: 'file' }` 指令和所有文件规则都应增加 `extensions: [".md"]`，否则未限制的声明仍会匹配全部文件；清单校验、上传、商店存储与本地安装均保留该字段；
- 进入插件时 `enterAction` 是 `{ code, type: 'file', payload, files }`，`files` 是文件绝对路径数组，`payload` 是同样内容按 `\n` 拼接的兼容写法；
- 独立窗口的进入动作会被标准化，跨窗口拿文件列表请直接调 `api.readClipboardFiles()`（Windows 上它有约 0.5s 的系统读取成本，别放进循环或定时器）；
- `api.file.scan(paths, { recursive: true, match: '*.jpg' })` 读到的是一封信封，不是条目数组：条目在 `entries` 里（`path` / `name` / `stem` / `extension` / `size` / `modifiedAt` / `isDirectory` / `hidden`…），读不动的路径在 `errors` 里以 `ENOENT` / `EACCES` 出现，一批里少一个不会让整批失败。传目录一定展开它的下一级子项（`includeDirectories` 决定这些子目录要不要也进 `entries`），`recursive: true` 才继续往下钻；`limit` 撞上限时 `truncated` 为 true，别把它当成完整结果；
- `api.file.exists(paths)` 用来标出「同名文件已存在」：`exists` 与入参按下标一一对应，没声明 `file:read` 时拿到的是等长的 `false` 而不是空数组，按位置读才不会错位；
- `api.file.rename` 一定要先 `dryRun` 再落地：`results` 逐项给 `ok` 与失败 `code`，`items[].reason` 会说明为什么没改（`target-exists`、`not-granted`、`missing`…），`applied` 数组把 `from`/`to` 对调再调一次就是撤销（循环改名时按落地顺序倒着来）；单次最多 5000 项；
- 用户**拖放**进插件的文件不会被宿主自动授权，必须自己反查路径再登记：`const path = api.getPathForFile(file)` → `await api.file.grant([path])`；粘贴到启动器搜索框的文件、剪贴板文件、文件对话框选中的路径由宿主自动登记；
- 授权只活在本次运行期，不落盘也不跨会话；它挡的是误操作（路径过期、拼错、跨目录），不是恶意插件。

---

## 10. 本地调试

### 10.1 推荐调试环

```bash
# 插件工程内执行 pnpm dev，持续构建 dist
# 客户端开发者专区选择 dist 目录，本地入口为 localhost 动态端口
```

- **开发模式免缓存**：桌面端 dev 模式加载入口时自动附加时间戳参数（`_t=`），改完代码重开插件即生效，无需动版本号。
- **生产/已安装态**：按 `entryUrl?v=<version>` 长缓存，改代码必须递增 `manifest.version` 并重新安装/更新。
- 加载失败时插件工作区会显示错误与"重试"按钮（重试会清除该入口的模块缓存）。
- 用桌面端 DevTools（dev 模式）看控制台报错；插件与宿主同进程，`console.log` 直接可见。

### 10.2 常见加载错误

| 报错 | 原因 |
|------|------|
| `远程插件入口须为 http(s) 地址` | entryUrl 不是 http(s) |
| `远程插件未按规范导出组件` | 没有 `export default`（或 `export { Plugin }`），或导出的不是组件 |
| 加载超时（20s） | 服务未启动 / 入口地址被 CORS 拦截 / 网络不通 |
| 白屏且控制台报 `window.Vue` 相关 | 没有使用模板的 Vite 配置，或没有通过 ToolZen 宿主加载 `dist` |

---

## 11. 上架发布

### 11.1 流程与状态机

```text
draft ──submit──→ submitted ──publish(管理员)──→ published（商店可见）
  ↑                   │
  │                reject(管理员，附原因)
  └── 上传新版本 ←── rejected
```

- 上传新版本后状态回到 `draft`，**旧的已发布版本继续在商店可见**，直到新版本再次 publish；
- 已发布过的版本号不可覆盖上传，必须递增 `version`；
- 管理员是库里 `users.role` 为 `admin` / `founder` 的账号，由创始人在后台授予；普通用户与开发者在任何环境下调用发布、审核或运营接口都会返回 403。

### 11.2 一键上传脚本

脚本会把目录内容打成一个 zip（包根放 `manifest.json`）再上传：

```bash
# 注册/登录 → 打包成 zip 上传 → （--submit 同时送审）
node scripts/publish-plugin.mjs <插件目录>/dist \
  --api http://localhost:3000 \
  --username dev1 --password secret \
  --submit
```

### 11.3 手动调 API

所有开发者接口需 JWT（`POST /api/auth/register` / `login` 换取，带 `Authorization: Bearer <token>`）：

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/dev/plugins` | 创建/更新元数据（draft；可登记自托管 entryUrl） |
| POST | `/api/dev/plugins/:code/package` | 上传插件包：请求体是**整个 zip 的原始字节**（`Content-Type: application/zip`） |
| POST | `/api/dev/plugins/:code/submit` | 送审 |
| GET | `/api/dev/plugins` | 我的提交列表 |
| DELETE | `/api/dev/plugins/:code` | 删除记录与包文件 |

上传包要求：zip 内必须含 `manifest.json`；`manifest.code` 与 URL `:code` 一致；`manifest.entry` 必须在包内。校验失败返回 400 和**全部**问题列表。

包根直接放 `manifest.json` 是标准形态；打包工具多套一层目录（右键「压缩 dist 文件夹」压出来的 `dist/**`）也会自动剥掉这一层。macOS 打出来的 `__MACOSX/`、`.DS_Store` 会被忽略。

官方插件的 zip 上传（后台「上传官方插件」用的那条）另带两个 query 开关：`?officialUpload=1&featured=1`，`featured` 是发布时是否同时加入平台推荐。


也可以不上传包，用 `POST /api/dev/plugins` 登记**自托管** `entryUrl`（http(s) 或以 `/` 开头的站内路径）；自托管需保证 CORS 允许桌面端加载（这里说的是加载**插件入口自身**，与插件发起的接口请求无关——后者走 `network:fetch` 由主进程代发，不需要目标服务支持 CORS），生产环境要求 https。

### 11.4 审核会看什么

管理员发布前至少检查（完整基线见 Spec §8）：manifest 描述与实际功能一致；permissions 声明与代码行为匹配；无混淆代码、无入口之外动态拉取执行脚本；clipboardRules 正则安全克制；不暗中采集用户数据。

---

## 12. FAQ

**Q：能用 npm 依赖吗？**
可以，模板的 Vite 配置会把普通依赖打进 `dist/index.js`，同时让 Vue 继续使用宿主运行时；产物仍须遵守包体限制。

**Q：能写 TypeScript / .vue 单文件组件吗？**
可以，模板默认支持 `.vue` 和 `.js`；如需 TypeScript，可自行补充 Vite 类型配置，最终只上传 `dist`。

**Q：插件能常驻后台吗？**
不能。插件只在工作区打开期间存活，卸载即销毁。需要"打开即执行、完成即退"的工具形态（如取色器），在 `onMounted` 执行任务后自行派发 Escape 关闭。

**Q：怎么更新已上架的插件？**
改代码 → `manifest.version` 递增 → 重新上传包 → 送审 → 管理员发布。用户端商店里更新（重装同 code 即覆盖）。

**Q：图标可以用图片吗？**
可以，`icon` 填 http(s) 图片 URL（≤300 字符）；否则用 ≤8 字符的 emoji/字符。

**Q：商店详情页的截图 / 更新记录怎么加？**
manifest 里配 `screenshots`（包内相对图片路径或外链）与 `changelog`（`{ version, date?, notes }` 数组，新→旧）。图片文件直接放进插件包一起上传（`.png/.jpg/.jpeg/.webp/.gif/.svg` 均在白名单内，注意单文件 512 KB / 包 2 MB 限制）。

**Q：调自建网关报 `Failed to fetch`，但接口地址和 key 都没问题？**
多半是同源策略挡的：插件里的浏览器 `fetch` 要求目标服务返回 CORS 头，而多数自建网关、中转 API 不返回。改用 `api.network.fetch`（manifest 里声明 `network:fetch`）由宿主主进程代发即可，不受 CORS 限制，流式输出也照常；用法与错误码见 §7.3。

---

## 13. 参考实现

| 插件 | code | 路径 | 特点 |
|------|------|------|------|
| JSON 工具箱 | `json_toolbox` | `server/public/plugins/demo-json-toolbox/` | 多文件包、clipboardRules（json + regex）、复用宿主样式 |
| 取色器 | `color_picker` | `server/public/plugins/demo-color-picker/` | 无界面插件：打开即执行 → 复制 → 系统通知 → 自关闭 |
| 模板 | — | `plugins/_template/` | 脚手架源模板 |
