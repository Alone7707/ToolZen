# AToolBox 第三方插件开发指南

面向插件开发者的完整开发文档：从环境准备、目录结构、manifest 逐字段说明，到本地调试与上架发布。

字段校验规则、上传限制、审核基线等**硬性规格**以 [Plugin Spec v2](./plugin-spec.md) 为准（服务端 `server/src/store.ts` 的 `validateStoreManifest` 是校验的唯一事实来源）；本文侧重"怎么做"。

---

## 1. 插件是什么、怎么被加载

AToolBox 第三方插件是一个**远程 Vue ESM 组件包**：

- 插件不打包 Vue，运行时从宿主 `window.Vue` 取；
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

# 终端 1：启动后端（商店接口 + 插件静态托管，默认 3000 端口）
pnpm dev:server

# 终端 2：启动桌面端（Electron dev）
pnpm dev
```

本地开发时，`server/public/plugins/` 下的目录会被静态托管为 `http://localhost:3000/plugins/<目录名>/...`，这是最方便的调试入口。

---

## 3. 快速开始（5 分钟跑通）

```bash
# 1. 从模板生成插件目录（默认输出到 server/public/plugins/demo-my-tool/）
node scripts/create-plugin.mjs my_tool --name "我的工具"

# 2. 启动 pnpm dev:server 后，入口地址即为：
#    http://localhost:3000/plugins/demo-my-tool/index.js

# 3. 在桌面端体验：
#    方式 A：把插件加进服务端商店种子（server/src/store.ts 的 getStoreCatalogSeed），
#            桌面端商店里安装；
#    方式 B：走开发者后台接口登记（见 §9 发布流程）。
```

> `create-plugin.mjs` 参数：`node scripts/create-plugin.mjs <code> [--name "显示名"] [--out 输出目录]`。`code` 必须是 snake_case 小写字母开头。

---

## 4. 插件包目录结构

一个插件包就是一个目录，上传时整个目录作为一个版本快照托管：

```text
my_plugin/
├── manifest.json        # 【必需】插件元数据与商店展示信息（见 §5）
├── index.js             # 【必需】ESM 入口，export default 一个 Vue 组件（见 §6）
├── README.md            # 【可选】说明文档（不参与运行）
├── helper.mjs           # 【可选】被入口相对路径 import 的子模块
├── style.css            # 【可选】样式（入口内自行注入或 import）
└── assets/
    └── logo.svg         # 【可选】静态资源（base64 方式上传）
```

各文件职责：

| 文件 | 必需 | 职责 |
|------|------|------|
| `manifest.json` | ✅ | 商店目录展示、安装元数据、权限声明、剪贴板规则的唯一来源；`code` 必须与后台登记一致 |
| `index.js`（或 manifest.entry 指定的 `.js/.mjs`） | ✅ | ESM 入口；`export default` Vue 组件（也接受 `export { Plugin }`）；入口文件必须真实存在于包内 |
| 其他 `.mjs/.js` | — | 拆分逻辑用；入口内以**相对路径**引用（`import('./helper.mjs')`），发布后在同版本目录下解析 |
| `.css` | — | 自定义样式；类名必须加 `plugin-` 前缀，禁止覆盖宿主全局样式 |
| `.svg/.md/.txt/.json` | — | 静态资源与文档 |

**上传硬限制**（服务端强制，超出直接 400）：

| 限制项 | 值 |
|--------|-----|
| 文件数量 | ≤ 20 个 |
| 单文件 | ≤ 512 KB |
| 包总大小 | ≤ 2 MB |
| 目录深度 | ≤ 3 层 |
| 扩展名白名单 | `.js` `.mjs` `.json` `.css` `.md` `.svg` `.txt` `.png` `.jpg` `.jpeg` `.webp` `.gif` |
| 路径字符 | 仅 `A-Z a-z 0-9 _ - . /`；禁止 `..`、绝对路径、重复路径 |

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
  // 四选一：开发工具 / 效率办公 / 媒体处理 / 系统工具
  "category": "效率办公",
  // 主搜索匹配词，≤10 项、单项 ≤30 字符；建议中英文都放
  "keywords": ["count", "word", "字数"],
  // 商店展示标签，≤10 项
  "tags": ["文本", "社区"],
  // ≤8 字符的字符/emoji，或 ≤300 字符的 http(s) 图片 URL
  "icon": "🔢",
  // 权限声明制，白名单：clipboard:read / clipboard:write / network:fetch / file:dialog
  "permissions": ["clipboard:write"],
  // 商店详情页功能点列表，≤12 项；cmds 让功能可被主搜索直接触发（见 §8）
  "features": [
    { "name": "字数统计", "description": "字符 / 词 / 行三维统计", "code": "count", "cmds": ["count", "字数"] }
  ],
  // 剪贴板快捷识别规则（见 §8），没有就写 []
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
- 评分、下载量、更新时间等商店统计由服务端维护，不在 manifest 声明；
- `screenshots` 建议 480×300 以上、8:5 比例；包内相对路径的图片必须真实存在于上传包中，否则会被丢弃。

---

## 6. 编写插件组件

### 6.1 最小骨架

```js
/**
 * my_plugin/index.js
 */
const { defineComponent, ref, h } = window.Vue

export default defineComponent({
  name: 'MyPlugin',
  props: {
    // manifest.config 与用户覆盖配置合并后的结果
    config: { type: Object, default: () => ({}) },
    // 打开插件时宿主带入的文本（剪贴板识别 / 搜索词），无则空串
    initialText: { type: String, default: '' },
    // 本次进入动作 { code, type, payload }（feature cmds 命中信息，见 §8）
    enterAction: { type: Object, default: null },
    // 宿主 API（copyText / db / outPlugin / redirect …，见 §7）
    api: { type: Object, default: null }
  },
  setup(props) {
    const text = ref(props.initialText || '')
    return () => h('div', { class: 'encoding-workspace' }, [
      h('p', null, text.value || 'Hello AToolBox plugin')
    ])
  }
})
```

要点：

1. **只用 `window.Vue`**，不要把 Vue 打进包里（否则双实例、体积超限）；可用的即 Vue 3 全量运行时 API（`defineComponent / ref / computed / watch / h / onMounted` 等）。
2. **`export default`** 组件（或具名 `export { Plugin }`）；导出别的形态会加载失败并向用户展示错误。
3. 渲染函数用 `h()` 写（模板编译器不可用，不要写 `template` 字符串）。
4. 多文件：`import { helper } from './helper.mjs'` 相对路径引用，发布后按同版本目录解析。
5. 样式：优先复用宿主现成 class（如 `encoding-workspace`、`encoding-input-panel`，参考现有官方插件）；自建样式一律 `plugin-` 前缀，**禁止**修改宿主全局样式。
6. **没有** Node / Electron API（无 `require`、无 `fs`、无 ipcRenderer 直连），只有浏览器环境 + §7 的宿主能力。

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
    // action = { code: featureCode, type: 'text'|'regex'|'over'|'img'|'open', payload }
  })
}
```

| 方法 | uTools 对应 | 说明 |
|------|-------------|------|
| `api.copyText(text)` | `utools.copyText` | 复制文本（需声明 `clipboard:write`） |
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

### 7.2 浏览器标准能力

插件与宿主同渲染进程，除 `api` 外也可使用（其余 `window.atoolbox` 上的方法属宿主内部实现，随时可能变化，不要依赖）：

| 能力 | 用法 | 对应权限声明 |
|------|------|--------------|
| 全屏取色 | `new window.EyeDropper().open()`（标准 EyeDropper API） | — |
| 网络请求 | 标准 `fetch`（注意目标服务的 CORS） | `network:fetch` |
| 哈希计算 | `await window.atoolbox.hashText({ algorithm: 'md5'\|'sha1'\|'sha256'…, text })` | — |

说明：

- **剪贴板**：优先 `api.copyText` 而不是 `navigator.clipboard.writeText`——后者在应用窗口隐藏/失焦时会失败（浏览器安全策略）。
- **取色**：桌面端已把 `window.EyeDropper` 替换为全屏实现（原生 Electron 只能取本窗口内像素），按标准 API 调用即可取全屏任意位置颜色；取消时抛 `AbortError`。
- **通知**：Electron 系统通知；浏览器预览环境降级为 Web Notification（需用户授权）。
- **独立窗口**：`await api.detachWindow({ title, featureCode, initialText, width, height })`；插件身份和入口由宿主从安装记录绑定，同一功能重复调用只聚焦已有窗口。独立窗口内调用 `api.outPlugin()` 会关闭当前窗口。一般不用自己调——用户双击宿主标题栏就能分离，只要用 `api.setDetachPayload(() => ({ initialText: 当前内容 }))` 告诉宿主要带走什么。
- **标题栏**：插件在主窗体里运行时，顶部 48px 的标题栏由宿主渲染（图标 / 插件名 / 功能副标题 / 返回启动器 / 按住拖窗口 / 双击分离），和主窗体同底色。插件**不要**自绘标题栏、不要摆「返回启动器」/「分离为独立窗口」按钮，也**不要**声明 `-webkit-app-region: drag`（该区域在 Windows 上被系统当成原生标题栏，按下后鼠标消息不再进 DOM，里面的按钮、划选、双击全部失效）。插件能定制的只有 `api.setSubtitle(功能名)` 与 `api.setDetachPayload(fn)` 两项，示例见 `plugin-example/index.js` 的 `onMounted`。

---

## 8. 触发方式：features[].cmds 与 clipboardRules

### 8.1 features[].cmds：主搜索指令（对齐 uTools）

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

- `code` 是回传给插件的功能编码（省略时为 `main`），一个功能最多 12 条指令；
- 关键字指令是"输入命令打开功能"，regex/over 是"输入内容被识别"，img 走图片候选栏；
- 与剪贴板识别互补：cmds 作用于**主搜索输入**，clipboardRules 作用于**快捷键唤出时的剪贴板**。

### 8.2 clipboardRules：剪贴板快捷识别

用户按全局快捷键唤出 AToolBox 时，宿主会检查剪贴板文本；命中你声明的规则时，自动填入搜索框并提示"打开你的插件"，命中文本会作为 `initialText` 传入（`enterAction.code` 为 `clipboard`）。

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

- `matchType` 可选：`json`（可被 JSON.parse 的对象/数组）、`regex`（配 `regex`/`regexFlags`）、`url`、`timestamp`（10/13 位）、`color`（#RGB / rgb() / hsl()）。
- `pattern` / `example` / `action` 是给用户看的说明文案，会在商店详情页展示。
- 正则须可编译且无灾难性回溯（审核项），匹配范围尽量克制，避免抢占其他插件的识别。
- 不需要就写 `[]`（如取色器）。

---

## 9. 本地调试

### 9.1 推荐调试环

```bash
# 插件目录放在 server/public/plugins/<folder>/，pnpm dev:server 托管
# 桌面端安装时 entryUrl 指向 http://localhost:3000/plugins/<folder>/index.js
```

- **开发模式免缓存**：桌面端 dev 模式加载入口时自动附加时间戳参数（`_t=`），改完代码重开插件即生效，无需动版本号。
- **生产/已安装态**：按 `entryUrl?v=<version>` 长缓存，改代码必须递增 `manifest.version` 并重新安装/更新。
- 加载失败时插件工作区会显示错误与"重试"按钮（重试会清除该入口的模块缓存）。
- 用桌面端 DevTools（dev 模式）看控制台报错；插件与宿主同进程，`console.log` 直接可见。

### 9.2 常见加载错误

| 报错 | 原因 |
|------|------|
| `远程插件入口须为 http(s) 地址` | entryUrl 不是 http(s) |
| `远程插件未按规范导出组件` | 没有 `export default`（或 `export { Plugin }`），或导出的不是组件 |
| 加载超时（20s） | 服务未启动 / CORS 拦截 / 网络不通 |
| 白屏且控制台报 `window.Vue` 相关 | 打包器把 `import Vue` 编进去了；应改用 `window.Vue` 解构 |

---

## 10. 上架发布

### 10.1 流程与状态机

```text
draft ──submit──→ submitted ──publish(管理员)──→ published（商店可见）
  ↑                   │
  │                reject(管理员，附原因)
  └── 上传新版本 ←── rejected
```

- 上传新版本后状态回到 `draft`，**旧的已发布版本继续在商店可见**，直到新版本再次 publish；
- 已发布过的版本号不可覆盖上传，必须递增 `version`；
- 管理员是库里 `users.role` 为 `admin` / `founder` 的账号，由创始人在后台授予；普通用户与开发者在任何环境下调用发布、审核或运营接口都会返回 403。

### 10.2 一键上传脚本

```bash
# 注册/登录 → 打包上传 → （--submit 同时送审）
node scripts/publish-plugin.mjs <插件目录> \
  --api http://localhost:3000 \
  --username dev1 --password secret \
  --submit
```

### 10.3 手动调 API

所有开发者接口需 JWT（`POST /api/auth/register` / `login` 换取，带 `Authorization: Bearer <token>`）：

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/dev/plugins` | 创建/更新元数据（draft；可登记自托管 entryUrl） |
| POST | `/api/dev/plugins/:code/package` | 上传插件包（`{ files: [{ path, content, encoding? }] }`，二进制用 base64） |
| POST | `/api/dev/plugins/:code/submit` | 送审 |
| GET | `/api/dev/plugins` | 我的提交列表 |
| DELETE | `/api/dev/plugins/:code` | 删除记录与包文件 |

上传包要求：必须含 `manifest.json`；`manifest.code` 与 URL `:code` 一致；`manifest.entry` 必须在文件列表中。校验失败返回 400 和**全部**问题列表。

也可以不上传包，用 `POST /api/dev/plugins` 登记**自托管** `entryUrl`（http(s) 或以 `/` 开头的站内路径）；自托管需保证 CORS 允许桌面端加载，生产环境要求 https。

### 10.4 审核会看什么

管理员发布前至少检查（完整基线见 Spec §8）：manifest 描述与实际功能一致；permissions 声明与代码行为匹配；无混淆代码、无入口之外动态拉取执行脚本；clipboardRules 正则安全克制；不暗中采集用户数据。

---

## 11. FAQ

**Q：能用 npm 依赖吗？**
可以，但必须构建为自包含 ESM（把依赖打进产物、Vue 除外），产物遵守包体限制。推荐用 esbuild：`esbuild src/index.js --bundle --format=esm --external:vue --outfile=index.js`（然后把对 `vue` 的引用改为 `window.Vue` 或用 alias 注入）。

**Q：能写 TypeScript / .vue 单文件组件吗？**
可以，本地构建成符合规范的纯 JS ESM 再上传；上传包只收 `.js/.mjs` 等白名单文件。

**Q：插件能常驻后台吗？**
不能。插件只在工作区打开期间存活，卸载即销毁。需要"打开即执行、完成即退"的工具形态（如取色器），在 `onMounted` 执行任务后自行派发 Escape 关闭。

**Q：怎么更新已上架的插件？**
改代码 → `manifest.version` 递增 → 重新上传包 → 送审 → 管理员发布。用户端商店里更新（重装同 code 即覆盖）。

**Q：图标可以用图片吗？**
可以，`icon` 填 http(s) 图片 URL（≤300 字符）；否则用 ≤8 字符的 emoji/字符。

**Q：商店详情页的截图 / 更新记录怎么加？**
manifest 里配 `screenshots`（包内相对图片路径或外链）与 `changelog`（`{ version, date?, notes }` 数组，新→旧）。图片文件直接放进插件包一起上传（`.png/.jpg/.jpeg/.webp/.gif/.svg` 均在白名单内，注意单文件 512 KB / 包 2 MB 限制）。

---

## 12. 参考实现

| 插件 | code | 路径 | 特点 |
|------|------|------|------|
| JSON 工具箱 | `json_toolbox` | `server/public/plugins/demo-json-toolbox/` | 多文件包、clipboardRules（json + regex）、复用宿主样式 |
| 取色器 | `color_picker` | `server/public/plugins/demo-color-picker/` | 无界面插件：打开即执行 → 复制 → 系统通知 → 自关闭 |
| 模板 | — | `plugins/_template/` | 脚手架源模板 |
