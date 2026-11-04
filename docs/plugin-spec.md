# ToolZen Plugin Spec v2 — 第三方插件开发规格

本规范定义 ToolZen 插件商店的**第三方插件**开发、打包、上传、审核与运行规则。服务端实现见 `server/src/store.ts`（`validateStoreManifest` 为校验的唯一事实来源），客户端加载见 `desktop-client/src/renderer/src/utils/remotePlugins.ts`。

> 上手教程与目录结构详解见 [插件开发指南](./plugin-dev-guide.md)；本文为硬性规格参考。

## 0. 总览

角色与链路：

```text
开发者                         后台（server）                    用户（桌面端）
──────                        ─────────────                    ─────────────
create-plugin 脚手架
  ↓ 本地开发（Vue SFC + Vite）
publish-plugin 上传 dist ─→  校验 manifest/文件 → draft
  ↓ submit 送审        ──→  submitted
                            管理员 publish ──→ published ──→  商店目录可见
                                                              ↓ 安装（仅存元数据）
                                                              ↓ 打开时 import(entryUrl)
                                                              defineAsyncComponent 异步加载
```

- 商店目录 = **官方种子 ∪ 已发布（published）第三方插件**，同 `code` 时第三方覆盖种子。
- 用户安装时下载完整插件包与图标，保存到本地数据目录的 `installed-plugins/`；全部资源落盘后才登记安装成功。
- 已安装插件通过 `toolzen-plugin://` 本地协议异步加载，入口、动态模块、样式和包内图片在断网或客户端重启后仍可用。原始 `entryUrl` 仅用于更新或修复，下载失败时保留原版本。
- 历史远程安装在启动或网络恢复后自动保存到本地。旧记录首次留存仍需联网，插件业务自身的联网能力仍依赖网络。

## 1. 开发工程与包结构

```text
my_plugin/
  package.json
  vite.config.js
  manifest.json
  src/
    App.vue         # Vue SFC 根组件
    main.js         # 源码入口
  dist/             # 客户端调试选择此目录；上架时把它打成 zip 上传
    manifest.json   # 商店与安装元数据（必填）
    index.js        # 构建后的 ESM 入口（必填）
```

上传包硬性限制（服务端强制；下表是对**解包后**的包内文件而言）：

| 限制 | 值 |
|------|-----|
| 文件数量 | ≤ 20 |
| 单文件大小 | ≤ 512 KB |
| 包总大小 | ≤ 2 MB |
| 路径深度 | ≤ 3 层 |
| 扩展名白名单 | `.js` `.mjs` `.json` `.css` `.md` `.svg` `.txt` `.png` `.jpg` `.jpeg` `.webp` `.gif` |
| 路径字符 | `A-Z a-z 0-9 _ - . /`，禁止 `..`、绝对路径、重复路径 |
| 上传 zip 体积 | ≤ 8 MB（请求体上限） |

上传后托管路径与入口：

```text
server: data/store-packages/<code>/<version>/**
entryUrl = /store-packages/<code>/<version>/<entry>   （目录输出时补全为绝对地址）
packageUrl = /store-packages/<code>/<version>/package.zip   （完整版本包下载，包含全部资源）
```

## 2. manifest.json

校验失败会返回 400 与全部问题列表。

### 必填字段

| 字段 | 类型 | 校验规则 |
|------|------|----------|
| `code` | string | 2-50 位 snake_case 小写、字母开头：`/^[a-z][a-z0-9_]{1,49}$/`；全商店唯一，先到先得 |
| `name` | string | 1-50 字符 |
| `version` | string | semver 三段式 `x.y.z`（如 `1.0.0`） |
| `description` | string | 1-500 字符 |
| `author` | string | 1-50 字符 |
| `entry` | string | 包内相对路径的 `.js`/`.mjs` 文件（如 `index.js`），必须存在于包内 |
| `runtime` | string | 固定 `"vue"` |
| `category` | string | 商店分类，取后台「插件分类」页维护的清单（默认 `开发工具` / `效率办公` / `媒体处理` / `系统工具`）；清单外的值 400 拒绝。当前清单见公开接口 `GET /api/store/categories` |

### 可选字段

| 字段 | 类型 | 校验规则 |
|------|------|----------|
| `keywords` | string[] | ≤ 10 项，单项 ≤ 30 字符（主搜索匹配用） |
| `tags` | string[] | ≤ 10 项，单项 ≤ 30 字符（商店展示用） |
| `icon` | string | ≤ 8 字符的字符/emoji 图标，或 ≤ 300 字符的 http(s) URL |
| `permissions` | string[] | 白名单见 §5 |
| `minApiLevel` | number | 可选；≥ 1 的整数，宿主 API 级别下限。不声明 = 不挑宿主。见 §5.1 |
| `requires` | string[] | 可选；≤ 12 项，**硬依赖**的宿主能力，白名单见 §5.1。缺任一项，宿主拒绝打开插件 |
| `optional` | string[] | 可选；≤ 12 项，**可选**的宿主能力。缺失时插件应自行降级，不影响加载 |
| `features` | `{ name, description, code?, cmds? }[]` | ≤ 12 项；name ≤ 30、description ≤ 100 字符；`code`/`cmds` 见下方「features[].cmds」 |
| `clipboardRules` | rule[] | ≤ 8 条，见 §4；无规则省略或 `[]` |
| `config` | object | ≤ 20 键；值仅 string / number / boolean（用户可覆盖的默认配置） |
| `homepage` | string | http(s) 地址，≤ 300 字符（商店详情“主页”链接） |
| `screenshots` | string[] | ≤ 6 张；每项为包内相对图片路径 / 站内 `/` 路径 / 外链 http(s)，≤ 500 字符（详情截图轮播） |
| `changelog` | `{ version, date?, notes }[]` | ≤ 30 条；version 为 semver、notes ≤ 500 字符（更新记录，新→旧） |

> 商店展示元数据（`rating`、`ratingCount`、`downloadCount`、`updatedAt`、`publishedAt`）由服务端/商店维护，**不在 manifest 声明**。`screenshots` 的包内相对路径会在上传后自动补全为站内地址（`/store-packages/<code>/<version>/...`）。

### features[].cmds（指令触发，对齐 uTools）

功能可声明 `cmds` 让主搜索直接触发（与 §4 剪贴板识别互补）。每个功能：

| 字段 | 校验 | 说明 |
|------|------|------|
| `code` | 可选；1-30 位字母开头的字母/数字/`_`/`-` | 功能编码，进入插件时通过 `enterAction.code` 回传 |
| `cmds` | 可选；≤ 12 条 | 触发指令列表，五种形态见下 |

指令形态：

| 形态 | 示例 | 触发条件 | enterAction.type |
|------|------|----------|------------------|
| 字符串关键字 | `"json"` | 输入词与关键字前缀互相匹配 | `text` |
| regex | `{ "type": "regex", "match": "^#[0-9a-f]{6}$", "flags": "i" }` | 输入整体命中正则（match ≤ 300 字符、须可编译） | `regex` |
| over | `{ "type": "over", "minLength": 10, "maxLength": 500 }` | 任意文本长度落在区间内 | `over` |
| img | `{ "type": "img" }` | 剪贴板/粘贴图片候选栏 | `img` |
| file | `{ "type": "file", "extensions": [".md"] }` | 剪贴板里有匹配文件时出现在快捷识别结果里；`extensions` 可选，未配置时接收全部路径 | `file` |

```json
{
  "features": [
    { "name": "JSON 美化", "description": "缩进格式化", "code": "json_pretty", "cmds": ["json", "格式化"] }
  ]
}
```

### 示例

```json
{
  "code": "word_counter",
  "name": "字数统计",
  "version": "1.0.0",
  "description": "统计文本字数、词数与行数",
  "author": "someone@example.com",
  "entry": "index.js",
  "runtime": "vue",
  "category": "效率办公",
  "keywords": ["count", "word", "字数"],
  "tags": ["文本", "社区"],
  "icon": "🔢",
  "permissions": ["clipboard:write"],
  "features": [{ "name": "字数统计", "description": "字符 / 词 / 行三维统计" }],
  "clipboardRules": [],
  "config": { "trimWhitespace": true },
  "homepage": "https://github.com/example/word-counter",
  "screenshots": ["assets/shot-1.png"],
  "changelog": [{ "version": "1.0.0", "date": "2025-07-01", "notes": "首个版本" }]
}
```

## 3. 运行时契约

### 加载方式

宿主先把 Vue 运行时挂到 `window.Vue`，再动态加载：

```js
const mod = await import(`${entryUrl}?v=${version}`)
const Component = mod.default || mod.Plugin
// defineAsyncComponent 挂载，超时 20s；同 entryUrl+version 只加载一次
```

### 组件要求

1. **ESM**：`export default` Vue 组件（或 `export { Plugin }`）。
2. **不要打包 Vue**。源码可以正常从 `vue` 导入 API，模板的 Vite 配置会将其映射到宿主运行时：

```vue
<script setup>
import { ref } from 'vue'

const props = defineProps({
  /** 宿主传入的初始文本。 */
  initialText: { type: String, default: '' }
})
// 插件运行参数。
const text = ref(props.initialText)
// 当前展示文本。
</script>
```

3. **props**（宿主传入）：

| prop | 类型 | 说明 |
|------|------|------|
| `config` | `Record<string, string \| number \| boolean>` | manifest 默认配置合并用户覆盖 |
| `initialText` | `string` | 打开时带入文本（剪贴板识别 / 搜索）；无则 `''` |
| `enterAction` | `{ code, type, payload, files? }` | 本次进入动作：命中的 feature `code`（主入口 `main`、剪贴板 `clipboard`、跳转 `redirect`），`type` 为 `open`/`text`/`regex`/`over`/`img`/`file`，`payload` 为携带文本、图片 dataUrl 或按 `\n` 拼接的文件路径；`type` 为 `file` 时 `files` 是文件绝对路径数组 |
| `api` | `ToolZenPluginApi \| null` | 宿主 API 对象（见下「宿主 api」）；浏览器直开预览等场景可能为 null，注意判空 |

### 宿主 api（对齐 uTools window.utools）

| 方法 | 签名 | uTools 对应 | 说明 |
|------|------|-------------|------|
| `copyText` | `(text) => Promise<boolean>` | `utools.copyText` | 走主进程复制，窗口失焦可用；需声明 `clipboard:write` |
| `toast` | `(message, durationMs?) => void` | — | 在主应用当前窗口显示短暂 Toast，默认 3000ms |
| `showNotification` | `(body, title?) => Promise<boolean>` | `utools.showNotification` | 系统通知，title 默认插件名 |
| `hideMainWindow` | `() => void` | `utools.hideMainWindow` | 最小化主窗口 |
| `outPlugin` | `() => void` | `utools.outPlugin` | 主窗体内返回搜索页；独立窗口内关闭当前窗口 |
| `detachWindow` | `(options?) => Promise<boolean>` | — | 将当前插件分离为可缩放的独立窗口；不随主窗体失焦隐藏 |
| `isDetachedWindow` | `() => boolean` | — | 当前插件实例是否已位于独立窗口 |
| `redirect` | `(code, payload?) => void` | `utools.redirect` | 跳转到另一个已安装插件，payload 作为其进入文本 |
| `getEnterAction` | `() => enterAction` | — | 当前进入动作 |
| `onPluginEnter` | `(cb) => 取消函数` | `utools.onPluginEnter` | 挂载与再次进入触发 |
| `onPluginOut` | `(cb) => 取消函数` | `utools.onPluginOut` | 组件卸载触发 |
| `db.get/put/remove` | `key` 级 JSON 文档 | `utools.db` | 按插件 code 隔离持久化 |
| `dbStorage.*` | localStorage 语义 | `utools.dbStorage` | 按插件 code 隔离 |
| `screenColorPick` | `() => Promise<{ hex } \| null>` | `utools.screenColorPick` | 全屏取色，取消返回 null |
| `shellOpenExternal` | `(url) => void` | `utools.shellOpenExternal` | 系统浏览器打开 http(s) 链接 |
| `isDarkColors` | `() => boolean` | `utools.isDarkColors` | 宿主当前是否深色主题 |
| `setSubtitle` | `(text) => void` | — | 写宿主标题栏上的副标题（当前功能名），≤ 40 字；传 `''` 清掉。独立窗口内为无害空操作 |
| `setDetachPayload` | `(fn \| null) => void` | — | 注册「双击标题栏分离时带走什么」，回调返回 `{ title?, featureCode?, initialText?, width?, height? }`；传 `null` 取消，此时落回本次进入动作的默认值 |
| `showOpenDialog` / `showSaveDialog` | `(options?) => Promise<string[] \| string>` | `utools.showOpenDialog` / `utools.showSaveDialog` | 系统文件对话框；需声明 `file:dialog`。选中的路径由宿主自动登记进本次会话的授权范围 |
| `setExpendHeight` | `(height, options?) => Promise<number>` | `utools.setExpendHeight` | 调整主窗口内容高度；`options.minimumHeight` 同时抬升窗口最小高度（整屏类工具用），`animate`/`durationMs` 控制过渡，返回最终落地高度。独立窗口内返回 0 |
| `readClipboardFiles` | `() => Promise<string[]>` | `utools.getCopyedFiles` | 剪贴板里的文件绝对路径；需声明 `clipboard:read`。Windows 上要读一次系统文件列表（约 0.5s，宿主内部有 1 秒缓存），别放进循环 |
| `getPathForFile` | `(file) => string` | `utools.getPathForFile` | 把拖拽进来的 `File` 反查成本地路径；拿不到时返回 `''`。不需要权限 |
| `file.scan` | `(paths, options?) => Promise<PluginFileScanResult>` | — | 读文件元数据（名称 / 主名 / 扩展名 / 大小 / 时间 / 是否目录）；需声明 `file:read`。传目录会展开它的下一级子项（`options.recursive` 再继续往下钻），缺失路径进 `errors` 而不是抛错，个别路径读不动不影响其余条目；`options` 还有 `includeDirectories` / `includeHidden` / `match` / `limit`，详见下方「文件能力」 |
| `file.exists` | `(paths) => Promise<{ ok: boolean, exists: boolean[], code?: string }>` | — | 批量判断路径是否存在，`exists` 与入参按下标一一对应；需声明 `file:read`。没声明权限时返回 `{ ok: false, code: 'NOT_SUPPORTED', exists: [...等长 false] }`，仍然等长 |
| `file.reveal` | `(path) => Promise<boolean>` | `utools.shellShowItemInFolder` | 在系统文件管理器里定位路径；路径已被删掉时退回打开它所在目录。需声明 `file:read` |
| `file.grant` | `(paths) => Promise<{ ok: boolean, granted: string[], rejected: { path, reason }[] }>` | — | 把绝对路径登记进本次会话的授权范围；需声明 `file:write`。宿主已自动登记剪贴板文件、对话框选中项与拖放/粘贴的路径 |
| `file.rename` | `(request) => Promise<PluginFileRenameResult>` | — | 批量重命名；需声明 `file:write`。支持 `dryRun` 预检、`onConflict`/`allowOverwrite` 冲突策略与 `continueOnError`，逐项返回契约口径的 `results` 和宿主诊断口径的 `items`，`applied` 可用于撤销；详见下方「文件能力」 |
| `network.fetch` | `(input, init?) => Promise<Response>` | — | 由宿主主进程代发网络请求，不受同源策略限制，返回真正的 `Response`（含 body 流）；需声明 `network:fetch`，详见下方「网络能力」 |
| `file.write` | `(request) => Promise<{ ok, path?, code?, message? }>` | — | 把二进制内容写入磁盘并返回**真实落盘路径**；需声明 `file:write`。只受理本次会话授权过的路径（`showSaveDialog` 选中 / 剪贴板文件 / 拖放登记 / 事先 `grant`），否则回 `not-granted`；上限 512MB（`EFBIG`） |
| `desktopCapturer.getSources` | `(options?) => Promise<PluginDesktopSource[]>` | — | 枚举可录制的屏幕与窗口（标题 / 缩略图 / 应用图标）；需声明 `screen:capture`，详见 §5.2 |
| `capture.getStream` | `(options?) => Promise<MediaStream>` | — | 按 `sourceId` 取流，可请求系统声音；需声明 `screen:capture`，**必须在用户手势里调用**，详见 §5.2 |
| `systemPreferences.getMediaAccessStatus` | `(type) => Promise<string>` | — | 查询 `'screen' \| 'microphone' \| 'camera'` 的系统级权限状态；需声明 `screen:capture` |
| `overlay.selectRegion` | `() => Promise<PluginScreenRect \| null>` | — | 桌面级区域选区，返回 DIP 屏幕坐标矩形；需声明 `screen:capture` |
| `floatWindow.open/close/resize` | 见 §5.2「置顶悬浮窗」 | — | 在所有应用之上开一个小窗加载插件自己的产物；需声明 `screen:capture` |
| `floatWindow.beginDrag/updateDrag/endDrag` | `() => void` | — | 拖动悬浮窗；位移由宿主按屏幕坐标算；需声明 `screen:capture` |
| `postFloatMessage` / `onFloatMessage` | `(payload) => Promise<boolean>` / `(cb) => () => void` | — | 插件两个窗口之间的消息通道，方向由宿主判定；需声明 `screen:capture` |
| `getWindowType` | `() => 'main' \| 'detach' \| 'float'` | — | 当前实例所在窗口形态；**不需要权限** |
| `getApiLevel` | `() => number` | — | 宿主 API 级别；判断兼容用，见 §5.1。**不需要权限** |
| `hasCapability` | `(name) => boolean` | — | 宿主是否具备某能力；**不是「本插件是否被授权」**，见 §5.1。老宿主上不存在，需兜底调用 |
| `getCapabilities` | `() => string[]` | — | 宿主全部能力名（按级别升序）；同上的老宿主缺方法问题 |
| `holdSessionReset` | `(held) => Promise<boolean>` | — | 阻止主窗口隐藏后的会话重置，让插件页留在内存里；**不需要权限** |
| `hideMainWindowKeepAlive` | `(hold?) => void` | — | 收起主窗口并保持插件页不被会话重置卸载（等价 `holdSessionReset(true)` + `hideMainWindow()`）；**不需要权限** |

`api` 由 `RemotePluginHost` 创建（实现见 `desktop-client/src/renderer/src/utils/pluginApi.ts`），存储命名空间为 `toolzen-plugin-db:<code>:`。

`detachWindow` 的 `options` 支持 `{ title?, featureCode?, initialText?, width?, height? }`。插件编码由宿主自动绑定，第三方插件不能替换自身身份或指定任意页面地址；同一 `pluginCode + featureCode` 重复调用时聚焦已有窗口。`setDetachPayload` 的回调返回值走同一份字段白名单，超出的字段一律丢弃。

### 文件能力（剪贴板文件与 `api.file.*`）

用户「复制文件 → 按呼出快捷键」时，宿主读一次剪贴板里的文件列表，把它声明过文件能力的插件以「快捷识别」卡片列在结果最前。声明方式二选一：

```json
{ "clipboardRules": [{ "name": "剪贴板文件", "pattern": "剪贴板中复制的文件", "example": "复制几个文件后唤出主窗口", "action": "批量重命名", "matchType": "file" }] }
```

```json
{ "features": [{ "name": "批量重命名", "description": "给一批文件加前缀", "code": "batch_rename", "cmds": [{ "type": "file" }] }] }
```

点这张卡片进入插件时 `enterAction` 是 `{ code, type: 'file', payload, files }`：`files` 是文件绝对路径数组，`payload` 是同样的路径按 `\n` 拼成的字符串（给只认字符串的插件留的兼容写法）。**复制文件后按插件名打开插件**（不点卡片）时也会带上这个进入动作，前提是插件声明了 `clipboard:read`。独立窗口里的进入动作会被标准化，跨窗口要文件列表请直接调 `api.readClipboardFiles()`。

文件指令和剪贴板文件规则均支持可选的 `extensions` 字符串数组。每项带前导点（如 `.md`），按文件最后一段扩展名匹配，忽略大小写；配置后排除文件夹，空数组不匹配任何文件。未配置时保持原行为。混合复制时，卡片数量说明、`enterAction.files` 和按 `\n` 拼接的 `payload` 均只包含命中的文件；没有匹配文件时不显示该插件入口。

```json
{
  "features": [
    {
      "name": "打开 Markdown 文件",
      "code": "open_file",
      "cmds": [{ "type": "file", "extensions": [".md"] }]
    }
  ],
  "clipboardRules": [
    { "name": "Markdown 文件", "matchType": "file", "extensions": [".md"] }
  ]
}
```

同一功能的多条文件指令合并匹配，优先进入首个命中的功能；未命中功能时合并文件剪贴板规则并进入 `clipboard`。限制文件类型时，已有的 `{ "type": "file" }` 指令和 `matchType: "file"` 规则也应配置 `extensions`，否则未限制的声明仍会匹配全部文件。按插件名称打开同样遵守这些过滤条件。

权限分工：`clipboard:read` 管 `readClipboardFiles`，`file:read` 管 `scan` / `exists` / `reveal`，`file:write` 管 `grant` / `rename`。写入另有一层运行期护栏——见下。

`api.file.scan` 的参数与结果：

```ts
type PluginFileScanOptions = {
  recursive?: boolean          // 是否继续往下钻子目录；默认 false（但目录本身一律展开一层）
  includeDirectories?: boolean // 把展开出来的子目录也作为条目返回；默认 false，只回文件
  includeHidden?: boolean      // 是否包含以点开头的隐藏项；默认 true
  match?: string               // 宿主扩展：简易 glob（* 不跨目录、** 跨目录、? 单字符）
  limit?: number               // 默认 20000，最大 50000；撞上限时 truncated 为 true
}

type PluginFileEntry = {
  path: string        // 绝对路径
  directory: string   // 父目录绝对路径
  name: string        // 含扩展名的文件名
  stem: string        // 不带扩展名的主名；无扩展名时等于 name
  extension: string   // 扩展名含点；目录与无扩展名文件为空串
  isDirectory: boolean
  size: number        // 字节；目录为 0
  modifiedAt: number  // 毫秒时间戳
  createdAt: number   // 毫秒时间戳；取不到时与 modifiedAt 相同
  hidden: boolean
  exists: boolean     // 这条路径当时是否存在（缺失的路径不会进 entries）
}

type PluginFileScanResult = {
  ok: boolean
  entries: PluginFileEntry[]
  errors: { path: string, code: string, message?: string }[]  // 读不动的路径：EACCES / ENOENT 等
  truncated: boolean
  code?: string
}
```

- `scan` 返回的是信封而不是条目数组：条目在 `entries`，读不动的路径在 `errors`。传目录会展开它的**下一级子项**（跟 `recursive` 无关），`recursive: true` 才继续往下钻，深度上限 8 层；被扫描的**根目录自己不会作为条目出现**，`includeDirectories` 只影响展开出来的子目录。
- 缺失的路径不抛错，而是以 `ENOENT` 进 `errors`；个别路径读不动（`EACCES` 等）也不影响其他条目，所以一次扫一批是安全的。
- `includeHidden` 默认 `true`；`match` 是宿主扩展的简易 glob，按条目名匹配：`*` 不跨目录分隔符、`**` 跨、`?` 单字符。
- `limit` 默认 20000、上限 50000，撞上限时 `truncated` 为 `true`（此时 `entries` 是被截断的前一段，不是完整结果）。

`api.file.rename` 的请求与结果：

```ts
type PluginFileRenameRequest = {
  items: Array<{ from: string, to: string }>
  dryRun?: boolean
  allowOverwrite?: boolean                     // onConflict: 'overwrite' 的别名
  onConflict?: 'error' | 'skip' | 'overwrite'  // 默认 error：目标存在判该项失败
  continueOnError?: boolean                    // 单项失败是否继续，默认 true
}

type PluginFileRenameResultItem = { from: string, to: string, ok: boolean, code?: string, message?: string }

type PluginFileRenameResult = {
  ok: boolean                             // 全部成功才 true
  dryRun: boolean
  results: PluginFileRenameResultItem[]   // 与请求顺序一一对应
  succeeded: number
  failed: number
  items: PluginFileRenameItem[]           // 宿主更细的诊断口径，见下
  applied: Array<{ from: string, to: string }>  // 真正落地的映射，反着再调一次就是撤销
  code?: string                           // 第一条失败项的错误码
}

type PluginFileRenameItem = {
  from: string
  to: string
  status: 'planned' | 'applied' | 'skipped' | 'failed'   // planned = dryRun 预检通过
  reason?: string   // permission-denied | invalid | missing | not-granted | cross-directory | same-path | target-exists | target-directory | failed
  error?: string    // 系统调用报错的原文
}
```

- 推荐两步：先 `dryRun: true` 看一眼哪些是 `planned`、哪些被 `skipped`/`failed`，用户确认后再真跑一遍。预检通过与真落地都算 `ok`，所以 `results` / 顶层 `ok` 在两种模式下口径一致。
- 单项失败不影响同批其它项，每一项都有自己的结果（`continueOnError` 默认 `true`，契约留了开关但当前宿主一律继续）。
- 两套口径都在：契约口径看 `results[].ok` / `results[].code` / `succeeded` / `failed`，宿主诊断口径看 `items[].status` 与 `items[].reason`。`reason` 取值：`permission-denied`（没声明 `file:write`）、`invalid`（空/相对路径，或把目录移进它自己里面）、`missing`（源不存在）、`not-granted`（源不在本次会话的授权范围内）、`cross-directory`（目标目录既不是源所在目录，也没被授权）、`same-path`、`target-exists`、`target-directory`（拒绝覆盖目录）、`failed`（系统拒绝，原文在 `error`）。
- 错误码（`results[].code` 与顶层 `code` 取第一条失败项）：`ENOT_ALLOWED`（未授权 / 跨目录）、`ENOENT`、`EEXIST`、`EACCES` / `EPERM`、`EBUSY`、`EINVAL`、`ENAMETOOLONG`、`EROFS`、`ENOSPC`、`NOT_SUPPORTED`（宿主没实现或插件没声明权限）、`INTERNAL`。
- `applied` 是真正落地的映射，把 `from`/`to` 对调再调一次就是撤销。循环改名时它的顺序可能与请求不同，撤销要按落地顺序来。
- 单次最多 5000 项，超出直接报错。

**写入门槛**：`rename` 只肯动「本次会话里用户确实交出来过的路径」。宿主自动登记的有：剪贴板里的文件（`readClipboardFiles` 与 `type: 'file'` 进入动作读取时顺手登记）、`showOpenDialog` / `showSaveDialog` 选中的路径，以及用户粘贴到启动器搜索框的文件。用户**拖放**进插件自身的文件不会被自动登记，插件要自己 `api.getPathForFile(file)` 反查路径并 `api.file.grant([path])`。授权集合只活在本次运行期，不落盘、不跨会话。这条护栏防的是误操作（路径拼错、过期、跨目录），不是防恶意插件——有 `file:write` 的插件本来就能自己 `grant`。

### 网络能力（`api.network.fetch`）

插件与宿主同处渲染进程，插件里的浏览器 `fetch` 受同源策略约束：目标服务不返回 CORS 头的（多数自建模型网关、部分官方接口都是这样），预检或正式响应会被浏览器整个丢掉，插件只看到一句 `Failed to fetch`。声明 `network:fetch` 后，请求改由**宿主主进程**发出，不受同源策略限制；响应体边收边推，流式对话（SSE）的逐字输出与直连一致。

签名与浏览器 `fetch` 同名同形，返回真正的 `Response`。契约：

| 项 | 约定 |
|------|------|
| 签名 | `api.network.fetch(input: string \| Request, init?: RequestInit) => Promise<Response>` |
| 权限 | 必须声明 `network:fetch`；未声明时直接抛 `TypeError`（消息里点明缺哪个权限），不会真的发出请求 |
| 协议 | 只接受 `http:` / `https:`；`file:` 与自定义 scheme 一律拒绝 |
| 请求头 | 按 `[名, 值]` 成对传递，同名头逐条原样传、不合并覆盖；也接受普通对象或 `Headers` |
| 请求体 | 只支持字符串；`FormData` / `Blob` 等抛 `TypeError`，序列化由插件负责（如 `JSON.stringify`） |
| 凭据 | 不带宿主自己的 cookie，上游 `set-cookie` 也不透传——插件拿不到宿主的登录态，也不能往宿主罐里写 cookie |
| 响应 | `status` / `statusText` / `ok` / `headers` / `body` 流均可用，`resp.text()` / `resp.json()` 照常用 |
| 无正文响应 | `204` / `205` / `304` 的 `resp.body` 为 `null`（`Response` 构造本身不允许这类状态带正文） |
| 超时 | 等待响应头默认 2 分钟、上限 10 分钟；响应体本身不设时限，靠中断结束 |
| 体积上限 | 单次响应体 256 MB，超出以 `EFBIG` 收尾 |
| 失败形态 | 中断（`init.signal` 触发或用户点停止）以 `AbortError` 收尾（`error.name === 'AbortError'`）；其余失败抛 `TypeError` 并带 `code` 字段（`ENOTFOUND` / `ETIMEDOUT` / `ECONNREFUSED` / `ABORT_ERR` / `EINVALID_HEADER` 等）。其中 `EINVALID_HEADER` 表示某个请求头的值不合法，请求被拒绝、未发出——宿主不会为了把请求发出去而静默丢掉某个头 |
| 浏览器预览 | 浏览器直开预览（没有主进程）时调用以 `NOT_SUPPORTED` 失败（抛出的 `TypeError` 带该 `code`） |

没有这个能力的旧宿主不会提供 `api.network.fetch`，插件应能退回浏览器 `fetch`（仅在目标服务返回 CORS 头时可用）。可复制的用法与错误处理见[插件开发指南](./plugin-dev-guide.md) §7.3。

### 标题栏由宿主渲染，插件不要自绘

插件在主窗体内运行时，顶部 48px 的标题栏由宿主提供（`components/plugins/PluginFrameBar.vue`），与主窗体同底色：左侧 `插件图标 + 插件名 · 功能副标题`，右侧 `← 返回启动器`，整条可按住拖动窗口、双击分离为独立窗口。独立窗口内则由窗口外壳自带标题栏。

因此插件**必须**遵守：

1. 不要自己画标题栏，也不要摆「返回启动器」/「分离为独立窗口」按钮——这两件事顶栏已经提供。
2. 不要声明 `-webkit-app-region: drag`。该区域在 Windows 上被系统当作原生标题栏，按下后鼠标消息不再进入 DOM，区域内的按钮、划选与双击全部失效；窗口拖动已由宿主顶栏负责。
3. 需要显示当前功能名就调 `api.setSubtitle(name)`；需要让双击分离带走当前内容就调 `api.setDetachPayload(fn)`（注册函数而非值，宿主在分离那一刻才调用它）。

### 分离独立窗口时，正在进行的请求不会中断

独立窗口是一个**全新的渲染进程**：插件里那份模块级状态、`AbortController`、解析到一半的 SSE 缓冲都带不过去。但插件发出的请求其实由**主进程**持有（`api.network.fetch` 走 `network:fetch-*`，平台 AI 对话走 `ai:chat-*`），窗口只是订阅方。因此分离时宿主会把「正在读哪条流」一起交给新窗口，新窗口挂回同一条流：主进程把这条流已经推过的分块**从头重放**一遍，再把后续增量改推给新窗口。

对插件的要求只有一条：**分离后在新窗口里重新发起同一条请求**（照常调用你原来的发送函数即可）。宿主认得出这是接续，不会再向服务商发第二次，也不会重复计费；你拿到的 `Response` 会把整条流从头重放，所以解析逻辑不需要为接续做任何特殊处理——但**不要把已经解析出来的内容再拼一次**，重放会把这轮内容完整地重来一遍。

插件不重新发起请求也不会坏：主进程不会把流改推给一个没人消费的窗口，原窗口会照常把这轮跑完（只是独立窗口里看到的是分离那一刻的快照）。

4. **多文件**：源码可拆分多个 `.vue` 与 `.js` 文件，由 Vite 合并进交付产物。
5. **样式**：可使用 SFC `<style>`，自建样式请用 `plugin-` 前缀类名，禁止覆盖宿主全局样式。
6. **禁止**依赖 Node / Electron 主进程 API；渲染层无 `require`，仅浏览器环境能力。
7. 发布版本内容**不可变**：客户端按 `entryUrl?v=<version>` 长缓存，改动必须递增 `version`。

### 最小组件骨架

```vue
<script setup>
import { ref } from 'vue'

const props = defineProps({
  /** Manifest 配置副本。 */
  config: { type: Object, default: () => ({}) },
  /** 宿主带入的初始文本。 */
  initialText: { type: String, default: '' }
})
// 宿主传入的插件参数。
const text = ref(props.initialText)
// 当前展示文本。
</script>

<template>
  <main class="plugin-my-plugin">{{ text || 'Hello ToolZen plugin' }}</main>
</template>
```

## 4. clipboardRules（可选）

全局快捷键唤出时，剪贴板内容命中规则则自动填入搜索框并提示打开该插件。无需求省略即可（如取色器）。

| 字段 | 校验 | 说明 |
|------|------|------|
| `name` | ≤ 30 字符 | 规则名 |
| `pattern` | ≤ 200 字符 | 人类可读说明（商店展示） |
| `example` | ≤ 200 字符 | 示例 |
| `action` | ≤ 200 字符 | 命中后的动作说明 |
| `matchType` | `json` \| `regex` \| `url` \| `timestamp` \| `color` \| `image` \| `file` | 匹配类型；`file` 表示剪贴板里是文件，见 §3「文件能力」 |
| `extensions` | 可选 string[]，每项含前导点且无路径或通配符 | 仅用于 `file` 规则；忽略大小写，配置后排除文件夹，空数组不匹配文件 |
| `regex` | ≤ 300 字符、须可编译 | 仅 `matchType=regex` 必填 |
| `regexFlags` | 默认 `i` | 正则标志 |

客户端文本匹配逻辑见 `desktop-client` 的 `matchClipboardRule`；文件匹配见 `pluginFileMatches.ts` 与 `shared/pluginFileRules.ts`。

## 5. permissions（声明制）

manifest 中声明、商店详情页向用户展示；未声明的能力后续版本将逐步在运行时强制拦截。

| 权限 | 含义 |
|------|------|
| `clipboard:read` | 读取系统剪贴板（含 `readClipboardFiles` 的文件列表） |
| `clipboard:write` | 写入系统剪贴板（复制结果） |
| `clipboard:write-files` | 把文件路径写入剪贴板（`copyFile`），粘到别的应用会真的产生副本 |
| `network:fetch` | 由宿主主进程代发网络请求（`api.network.fetch`），不受同源策略 / CORS 限制 |
| `file:dialog` | 打开系统文件选择或保存对话框 |
| `file:read` | 读取文件信息（`file.scan` / `file.exists` / `file.reveal`） |
| `file:read-content` | 读取文件内容（`file.read`），只限用户交给插件的路径 |
| `file:write` | 登记授权路径、重命名与写入文件（`file.grant` / `file.rename` / `file.write`，只限用户交给插件的路径） |
| `screen:capture` | 屏幕采集：枚举屏幕与窗口、按源取流、系统声音、区域选区、置顶悬浮窗（`desktopCapturer` / `capture` / `systemPreferences` / `overlay` / `floatWindow`） |
| `system:shell` | 系统外壳操作：用默认程序打开路径、移入回收站、读取文件图标（`shellOpenPath` / `shellTrashItem` / `getFileIcon`） |
| `schedule:request` | 定时任务：申请 / 列举 / 移除任务并接收触发回调（`requestSchedule` 等）。**它让插件在用户没打开它的时候被系统拉起** |
| `feature:dynamic` | 运行期增删自己的搜索入口（`setFeature` / `getFeatures` / `removeFeature`）。**它改的是用户在主界面上能看到的入口** |
| `feature:mainpush` | 往主搜索框推送结果（`onMainPush`）。需要插件在功能上声明 `mainPush: true` 才会被调用 |
| `ai:chat` | 调用平台 AI 模型（`ai` / `allAiModels`）。**消耗平台的付费额度**，走单独一档，不占用户的内置对话额度 |
| `ai:tools` | 把插件能力注册成 AI 可调用的工具（`registerTool`） |
| `ports:read` | 枚举本机监听端口（`ports.list`）：地址、端口、协议、PID、进程名与进程路径 |
| `ports:kill` | 结束占用端口的进程（`ports.kill`）。**会杀掉用户机器上正在运行的进程**，可能中断他正在做的工作；宿主不弹确认框，插件必须先向用户确认，且只按 PID 定位 |
| `input:simulate` | 模拟键盘鼠标（`input.tapKey` / `moveMouse` / `click` / `doubleClick` / `rightClick` / `typeText` / `startDrag`）。**会把按键与鼠标事件真的发到系统上**，落到用户当前焦点所在的窗口 |
| `input:paste` | 把文本 / 文件 / 图片粘贴进用户刚才在用的外部程序（`input.paste.*`）。**会临时改写用户剪贴板**，并把焦点从宿主交还给别的程序 |
| `db:documents` | 文档型数据库（`db.documents.*`）：按 `_id` 读写、`_rev` 冲突检测、批量操作。单条 1 MB，插件总量 100 MB |
| `db:attachments` | 二进制附件（`db.attachments.*`）：单个上限 10 MB，计入同一份总量配额 |

### 5.1.8 AI 额度是分开的两档（`ai:chat`）

平台的 AI 是付费服务。插件能调之后，**插件额度与用户的内置对话额度是两档，分别计数**：

| | 内置 AI 对话 | 插件 AI 调用 |
|---|---|---|
| 计数表 | `ai_chat_usage`（按用户 × 日期 × 模型） | `ai_plugin_usage`（按用户 × 日期，**不分模型**） |
| 默认额度 | 按模型各自配置 | `AI_PLUGIN_DAILY_FREE_LIMIT`（默认 50 次/天，所有插件合计） |
| 端点 | `/api/user/ai-chat/stream` | `/api/user/ai-chat/plugin-stream` |

分开的理由是成本与体验：插件可以循环调用（工具调用会一轮轮发请求），共用一个额度池时
**一个跑飞的插件就能把用户当天的对话次数吃光**，而用户只会以为客户端坏了。
分开之后插件额度算错也影响不到内置对话。

`allAiModels()` 返回的 `remaining` 是**插件额度**的剩余次数。判定「还能不能用」要用
`unlimited` 字段——不限量时 `remaining` 恒为 0，而 0 不代表用完了。

声明白名单外的权限会被 400 拒绝。

权限门在渲染层（`pluginApi.ts`）执行，与 `file:dialog` 同一套口径；`network:fetch` 已经是硬拦截——未声明时 `api.network.fetch` 直接抛 `TypeError`，请求不会发出。`file.rename` 与 `file.write` 另有一层宿主侧护栏——只肯动 / 只肯写本次会话里用户确实交出来过的路径（见 §3「文件能力」）。`screen:capture` 未声明时，枚举回空数组、取流直接抛错，区域选区回 `null`。

`holdSessionReset` / `hideMainWindowKeepAlive` **不需要权限**：它们只表达「别把本插件页卸载掉」，不读也不改用户数据。

### 5.1.9 输入模拟的三条硬约束（`input:simulate` / `input:paste`）

这一组是唯一能操作操作系统输入设备的能力，所以它的行为与其它 API 有几处不同，**都是刻意的**：

**① 逐字输入只支持 ASCII。** `input.typeText` 走的是「字符 → 物理键」映射，只覆盖 ASCII 可打印字符。
中文与 Emoji 没有对应的物理键，底层打不出来；中文输入法还会截走字符键，把 `z` 变成 `z'`、`1` 变成「啊」。
检测到非 ASCII 时**直接拒绝**（`code: 'invalid'`），而不是「尽力打出一部分」——半截内容比不打更糟。
需要 Unicode 请用 `input.paste.text`，那条路走剪贴板，对中文、Emoji、多行完全可靠。

**② 粘贴会做焦点交接，交还失败就中止。** `input.paste.*` 不是「往当前焦点发按键」，而是一整套流程：
收起宿主窗口 → 把系统焦点交还给用户唤起宿主之前正在用的那个程序 → **复核交还成功** → 才模拟粘贴。

隐藏窗口时 **Windows 不会自动把焦点还给上一个窗口**（实测：会落到桌面或终端上）。
所以宿主在**主窗口显示之前**就记下了当时的系统前台窗口句柄；粘贴时用它还回去，并复核结果。
`focusWindow` 对已关闭的窗口会返回 true 但毫无效果，所以复核是唯一的判据。

交还失败时一律回 `code: 'no-focus'` 并**中止**——把内容打给一个用户没预期的窗口，比什么都没粘上糟糕得多。
没有可用目标窗口时回 `code: 'no-target'`（典型原因：用户直接从启动器打开插件，之前没在任何外部程序里操作过）。

**③ 会临时改写剪贴板，粘完立刻写回。** `input.paste.*` 需要借剪贴板才能把 Unicode 内容送出去。
实现先存原值、粘完恢复。唯一保不住的情况是目标程序**异步**读取剪贴板（少数应用会延迟到下一次事件循环），
那属于目标程序的行为，宿主无能为力。

**平台现状**：三个平台都有实现，但**只有 Windows 做过端到端实测**。macOS 需要用户在
「系统设置 → 隐私与安全性 → 辅助功能」里授权本应用；Linux 在 Wayland 下可能被拒绝。
拿不准时先用 `input.isAvailable()` 问一句（**不需要权限**）。

### 5.1.10 两套存储，不要混用

`api.db` 下面并存着两套东西，它们**不共享数据、不共享接口形态**：

| | `db.get` / `db.put` / `db.remove` | `db.documents.*` / `db.attachments.*` |
|---|---|---|
| 形态 | **同步**，键值 | **异步**，文档 + 二进制 |
| 存哪 | 渲染层 localStorage | 主进程的数据目录 |
| 版本控制 | 无 | `_rev`，冲突可见 |
| 批量 | 无 | `bulkDocs` / `allDocs` |
| 二进制 | 不支持 | 附件，单个 10 MB |
| 权限 | 无（自 1 级起就有） | `db:documents` / `db:attachments` |
| 容量 | 浏览器给的几 MB | 单条 1 MB / 单附件 10 MB / 总量 100 MB |

**为什么老的三个方法不升级成新的。** 它们是同步的，而文档型必须走主进程（异步）。
把 `db.get` 改成异步的话，老代码 `const v = api.db.get('k')` 会拿到一个 Promise——
读不到数据却不报错，比崩溃更难查。所以老的保持原样、新的另开命名空间。

**`_id` 只能用字母、数字、`.`、`_`、`-`，长度 1-200。** 它同时也是磁盘上的文件名，
所以冒号、斜杠、`* ? | " < >` 一律拒。**冒号是实测踩到的坑**：它在 Windows 上是 NTFS 的
备用数据流分隔符，`rename` 直接回 `EINVAL`——同一份插件代码在 macOS / Linux 上好好的，
到 Windows 用户那里会全部写入失败。要表达层级用 `.` 或 `-`（`user.1` / `user-1`）。

**`conflict` 是正常分支，不是错误。** 收到它说明「你读到的东西已经被别人改过了」——
重新 `get` 一次、合并、再写即可。这正是加 `_rev` 的全部意义：让并发写从「静默覆盖」
变成「看得见的冲突」。

```js
// 正确的冲突处理
async function updateCounter() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const doc = await api.db.documents.get('counter')
    const next = { _id: 'counter', count: (doc?.count || 0) + 1 }
    if (doc) next._rev = doc._rev
    const result = await api.db.documents.put(next)
    if (result.ok) return result.rev
    if (result.code !== 'conflict') throw new Error(result.message)
  }
  throw new Error('重试三次仍然冲突')
}
```

**附件只建不改**：同一个 id 已存在时 `post` 回 `conflict`。典型用法是一次性写入一张图 /
一个导出文件；允许覆盖就意味着一份已经发给别人的引用可能在背后被换掉。要换内容就换个 id。

**数据不跨设备同步**，卸载插件时随数据目录一起清理。

## 5.1 宿主能力与 apiLevel（插件的兼容性契约）

**权限和能力的区别，是这一节的全部要点：**

- `permissions` 管的是**安全**——「我要读你的剪贴板」，由服务端审核、向用户展示、运行期强制；
- `requires` / `optional` / `minApiLevel` 管的是**兼容**——「宿主得会屏幕采集」，由**客户端**在加载前判定。

两者是独立的轴。同一个名字（如 `screen:capture`）会同时出现在两边，但它们回答的问题不同：权限说「插件获准用」，能力说「客户端会不会用」。**两个条件都满足才能真正调用。**

### 5.1.1 能力清单与级别

宿主 API 用整数 `apiLevel` 表述「我会到哪一步」。**只增不减**：新增能力时 +1，删除能力是禁止的（会让已发布插件瞬间非法）。

| apiLevel | 能力 | 说明 |
|----------|------|------|
| 1 | `clipboard:read` `clipboard:write` `network:fetch` `file:dialog` `file:read` `file:write` | 首批能力 |
| 2 | `screen:capture` | 屏幕采集（含悬浮窗、系统媒体权限状态） |
| 3 | `file:read-content` `lan:discover` `qrcode:render` | 读文件内容、局域网发现、生成二维码 |
| 4 | `lan:scan` | 网段设备扫描（枚举可扫网卡、扫一轮网段、取消） |
| 5 | `system:shell` `clipboard:write-files` | 打开文件 / 移入回收站 / 取文件图标、把文件路径写入剪贴板 |
| 6 | `schedule:request` | 定时任务（申请、列举、移除、触发回调） |
| 7 | `feature:dynamic` `feature:mainpush` `plugin:ready` | 运行期增删搜索入口、往搜索框推结果、插件就绪回调 |
| 8 | `ai:chat` `ai:tools` | 调用平台 AI 模型、把插件能力注册为 AI 工具 |
| 9 | `ports:read` `ports:kill` | 枚举本机监听端口、结束占用端口的进程（**破坏性**，只按 PID 定位） |
| 10 | `input:simulate` `input:paste` | 模拟键盘鼠标（**唯一能操作系统输入设备的一档**）、把内容粘贴进其它程序 |
| 11 | `db:documents` `db:attachments` | 文档型数据库（`_id`/`_rev`、批量操作）、二进制附件（单个 10 MB） |

> **为什么 `clipboard:write-files` 不并进 `clipboard:write`。** 后者自 1 级起就发给插件了，
> 用途是「写文本」。把文件路径写进剪贴板是另一件事——用户粘到别的应用里会真的产生副本。
> 并进同一个名字，已发布插件会静默获得这项能力，而用户当初同意的是「复制文本」。
> `file:read-content`（与 `file:read` 分开）、`lan:scan`（与 `lan:discover` 分开）出于同一理由。

> **不要用版本号判断能力。** `getAppVersion()` 返回的 `0.0.28` 里既有修 bug 也有加能力，拿它比较迟早误判。判断能力请用 `apiLevel` 或 `hasCapability()`。

### 5.1.2 运行时探测（插件侧）

宿主在 `api` 上提供三个探测接口，**都不需要权限**：

| 接口 | 签名 | 说明 |
|------|------|------|
| `api.getApiLevel` | `() => number` | 宿主 API 级别 |
| `api.hasCapability` | `(name) => boolean` | 宿主是否具备某个能力 |
| `api.getCapabilities` | `() => string[]` | 宿主全部能力名（按级别升序） |

**关键：老客户端上这三个方法根本不存在。** 旧版本客户端是加这套接口之前发出去的，直接 `api.hasCapability(...)` 会抛 `TypeError`——那正是我们要避免的事。所以必须用下面这个兜底写法：

```js
/**
 * 探测宿主能力。老宿主没有 hasCapability，缺方法即视为不支持。
 * 注意 hasCapability 回答的是「宿主机会不会」，不代表本插件被授权——真实调用仍要过权限门。
 */
function supports(api, name) {
  try {
    return typeof api.hasCapability === 'function' && api.hasCapability(name) === true
  } catch {
    return false
  }
}

if (supports(api, 'screen:capture')) {
  // 新路径：宿主会屏幕采集
} else {
  // 降级路径：退回旧实现，或明确告诉用户为什么这项用不了
  api.toast('屏幕采集需要升级 ToolZen 客户端')
}
```

### 5.1.3 声明式兼容（manifest 侧）

比运行时探测更省事的做法是让宿主替你判定。manifest 里声明后，**老客户端会在加载插件之前就拦下并给出可解释的提示页**，而不是把插件加载到一半炸在插件代码里：

```jsonc
{
  "minApiLevel": 2,                    // 粗粒度：至少 2 级宿主
  "requires": ["screen:capture"],       // 精确：硬依赖，缺了拒绝打开
  "optional": ["clipboard:read"]        // 可选：缺了只降级，不影响加载
}
```

判定规则（客户端与烟测共用同一份纯函数实现）：

1. **缺 `requires` 任一项 → 拒绝打开**，提示页写明缺的是哪项能力，并给一个「前往更新」入口；
2. **缺 `optional` → 正常加载**，宿主把缺失项记下来（插件应自己走降级分支）；
3. **`minApiLevel` 高于本机级别 → 拒绝打开**；
4. 三者取严：`requires` 隐含的级别与 `minApiLevel` 谁高听谁的。

**怎么写才对：**

- 能用降级解决的，写成 `optional`，别写成 `requires`。`requires` 意味着「这个插件在旧客户端上完全不能用」，对用户是硬伤害；
- 没声明任何兼容字段的插件**照常运行**（等价于「不挑宿主」），存量插件不需要改；
- `minApiLevel` 可以不写，让宿主按 `requires` 推导。写了就必须 ≥ `requires` 隐含级别，否则上传会被打回。

**服务端上传校验**会拒绝这些情况：未知能力名、同一能力同时出现在 `requires` 和 `optional`、非法或超限的 `minApiLevel`、`minApiLevel` 低于 `requires` 隐含级别。

### 5.1.4 商店里的兼容标注（用户侧提示）

光有运行时闸门还不够——那要等用户点开插件才发现。商店页会**提前**告知：

- **卡片**上出现「需更新客户端」徽标；
- **未安装**且不兼容的主按钮变成「需更新客户端」，点击不会发起安装（装一个注定跑不动的插件只会让用户白装一次、再去卸载）；
- **已安装**的插件仍然允许「打开」——用户点进去会看到客户端的升级提示页，那里有更新入口。在商店页拦着不让点，用户反而找不到原因。

这套标注的实现方式是客户端在商店请求里带上自己的身份头（公开接口，不需要登录）：

| 请求头 | 含义 |
|--------|------|
| `X-ToolZen-Api-Level` | 客户端自报的宿主 API 级别，**兼容标注的机器判据** |
| `X-ToolZen-App-Version` | 客户端版本号 `0.0.28`，给人看 / 供后台统计版本分布 |

服务端在 `compatible` / `requiredApiLevel` / `missingCapabilities` / `upgradeRecommended` 四个字段里回结论，列表与详情**同一口径**。

> **老客户端不发这两个头**，服务端此时**不做任何标注**，客户端按「未知 = 不拦」处理，把判定留给打开插件时的运行时闸门。
> 这个方向上的取舍是刻意的：宁可漏标也要避免误标——若把「没说」当成「什么都不支持」，所有没升级的用户会看到整个商店都标着「需更新客户端」，比不加这套机制更糟。

### 5.1.5 平台建议：优先用服务端能力

每次有新需求时，先问一句「**这件事能不能做成服务端接口？**」：

| 需求类型 | 例子 | 是否必须发客户端 |
|----------|------|------------------|
| 纯网络 / 云端逻辑 | AI 调用、格式转换、第三方 API 代理、云端存储 | **不需要**——用现有 `api.network.fetch` 调服务端接口，老客户端天然支持 |
| 账号 / 数据类 | 用户资料、同步、配额 | **不需要** |
| OS 交互 | 屏幕采集、原生剪贴板格式、文件系统、窗口控制、全局快捷键 | **必须**——Electron 独占，无替代方案 |

能走服务端的走服务端，是唯一真正「零发版」的通道，也是减少 `requires` 声明、从而减少旧用户被拦的唯一办法。

### 5.1.6 维护者须知：新增一个能力要改什么

能力表存在两份（客户端一份、服务端一份），这是**部署形态决定的取舍**，不是疏忽：服务端是独立部署的 CommonJS 包，无法直接 import 客户端的 ESM 源码。因此用一致性契约测试兜住它们。

新增一个能力时，按顺序改这几处：

1. `desktop-client/src/shared/pluginCapabilities.ts` — 往 `HOST_CAPABILITY_LEVELS` 加一行、`HOST_CAPABILITY_LABELS` 加中文名，**并把 `HOST_API_LEVEL` 提到新级别**；
2. `server/src/store.ts` — 往 `STORE_CAPABILITY_LEVELS` 加同一行、同时在 `STORE_CAPABILITIES` 与（若涉及授权）`STORE_PERMISSIONS` 里登记；
3. 在 `pluginApi.ts` 里实现真正的 API，并加上权限门；
4. 跑 `pnpm smoke:capability-parity` —— 它会逐条比对两边的能力名、级别与判定结论，漏改任何一处都会红。

**删能力是禁止的**：已发布插件的 manifest 里写着它，删掉会让那些插件瞬间变成非法。要淘汰某个能力，只能停止维护、在文档里标记弃用，不能从表里拿走。

### 5.1.7 收敛存量：最低支持门槛

前面几节解决的是「旧客户端用户不被搞崩」；这一节解决「怎么把旧客户端用户**逐步收敛掉**」——否则生态里永远躺着一批跑不了新插件的用户。

后台上「应用发布」页有两个门槛配置（`MIN_SUPPORTED_*`，对应 `settings.ts` 的 release 分组）：

| 配置项 | 含义 |
|--------|------|
| `MIN_SUPPORTED_API_LEVEL` | 最低宿主要能力级别。低于它的客户端会被提示「必须升级」。`0` = 不设门槛 |
| `MIN_SUPPORTED_VERSION` | 最低客户端版本号（如 `0.0.29`）。留空 = 不设门槛 |

两者**取严**：任一不满足即要求升级。

**它是怎么落到用户面前的：**

1. 客户端每次检查更新时自报 `X-ToolZen-Api-Level` 与 `X-ToolZen-App-Version`；
2. `/api/app/releases/latest` 在**原响应体上追加** `minSupportedApiLevel` / `upgradeRequired` / `upgradeReason` 等字段；
3. 客户端把 `upgradeRequired` 汇总进更新状态，悬浮球红点、托盘菜单、设置页提示条一起亮起。

**三个刻意的设计取舍：**

- **响应体只增不改，不包一层。** 更新通道正是把用户从旧版本拉上来的那条路——一旦改坏，我们连修复都送不出去。老客户端读的 `version` / `downloadUrl` / `notes` 全部留在顶层原处。
- **不拦启动，只提示。** 旧版本仍然能用，只是生态里的新插件用不了。强更会得罪人，而且对「用户只是暂时不想升」这种情况毫无必要地惩罚；把选择权和说明一起交给用户。
- **客户端没报身份时不判升级。** 老客户端不知道要报这两个头，把「没说」当「太旧」会让所有还没升级的用户一次性弹窗——而那正是我们想引导、而不是想惩罚的一群人。宁可漏判，等它升一次之后就会开始自报。

**怎么用：** 新能力发布后先观察（客户端版本分布可从日志上报的 `app_version` 看），等目标能力的覆盖率够高，再把 `MIN_SUPPORTED_API_LEVEL` 抬到对应级别。抬之前想清楚：这一步之后，没升级的用户打开受影响的插件会看到「必须升级」而不是「可选升级」。

## 5.2 屏幕采集能力

屏幕采集是一整块能力，全部归 `screen:capture` 一个权限管。插件跑在宿主渲染进程里，但**采集源无法在渲染层枚举**（W3C 规范明确禁止 `enumerateDevices` 暴露它们），所以枚举必须走宿主主进程。

| 接口 | 签名 | 说明 |
|------|------|------|
| `api.desktopCapturer.getSources` | `(options?) => Promise<PluginDesktopSource[]>` | 枚举屏幕与窗口（标题 / 缩略图 / 应用图标）。`thumbnailSize` 给 0 表示不要缩略图，枚举更快 |
| `api.capture.getStream` | `(options?) => Promise<MediaStream>` | 按 `sourceId` 取流；**必须在用户手势里调用**（规范要求 transient user activation，且文档要处于聚焦状态） |
| `api.systemPreferences.getMediaAccessStatus` | `(type) => Promise<'not-determined' \| 'granted' \| 'denied' \| 'restricted' \| 'unknown'>` | 系统级媒体权限状态（macOS 的 TCC、Windows 的隐私总开关） |
| `api.overlay.selectRegion` | `() => Promise<PluginScreenRect \| null>` | 在真实桌面上开一层透明置顶覆盖层让用户框选，返回屏幕坐标（DIP）矩形；取消为 `null` |
| `api.holdSessionReset` | `(held: boolean) => Promise<boolean>` | 阻止主窗口隐藏后的会话重置，避免插件页被卸载导致后台任务中断 |

**会话持有不需要权限**：它只表达「别把本页卸载掉」，不读也不改用户数据，不需要用户知情同意。
宿主会做三件兜底：同一插件重复 hold 不叠加、插件页卸载时自动释放、主窗口重新显示后下一次隐藏
会重新计时。建议在 `onPluginOut` 里也释放一次，避免插件被切走时把持有留在那里（宿主已兜底，
但显式释放语义更清楚）。

**按源取流为什么要先告诉宿主**：`getDisplayMedia` 按规范不接受 `deviceId`（W3C 禁止枚举采集源），插件没法在调用时指定「我要第三个窗口」。所以 `api.capture.getStream` 内部先把选择通过 IPC 交给主进程，宿主安装的 `setDisplayMediaRequestHandler` 再据此授权。

**系统声音**：`options.audio.speaker` 请求系统回环音频。Windows 可靠；macOS 需要 14.2+ 且宿主 `Info.plist` 带 `NSAudioCaptureUsageDescription`（缺了会**静默**给一条永远没有数据的音轨）；Linux（PulseAudio / PipeWire）不支持，会被忽略。宿主没给出音轨时会在控制台留一条警告，插件应结合 `getMediaAccessStatus` 给用户可操作提示。

**平台差异**：`getMediaAccessStatus` 在 Linux 上可能直接抛，宿主统一回 `'unknown'`。区域选区返回的是 **DIP 屏幕坐标**，可直接喂给 `screen.getDisplayMatching` 换算到采集流内的位置。

### 置顶悬浮窗

在所有应用之上开一个小窗，加载**插件自己的产物**。用途是录屏期间的控制条这类
「要浮在桌面最上层、不在任务栏、还要盖得住别的应用」的界面。

分工是**窗口能力归宿主、样式归插件**：宿主负责置顶 / 透明无边框 / 不进任务栏 / 拖动跟手 /
排除自身采集，插件在自己的产物里渲染那条控制条。

```ts
type PluginFloatWindowOptions = {
  width?: number               // DIP，默认 392
  height?: number              // DIP，默认 60
  excludeFromCapture?: boolean // 排除自身采集，默认 true
  showInactive?: boolean       // 无焦点显示，默认 true
  persistPosition?: boolean    // 记住上次落点，默认 true
}

api.floatWindow.open(options?): Promise<boolean>
api.floatWindow.close(): Promise<boolean>
api.floatWindow.resize(size: { width, height }): Promise<boolean>
api.floatWindow.beginDrag() / updateDrag() / endDrag(): void
```

悬浮窗里跑的是**同一份插件代码**，靠 `api.getWindowType() === 'float'` 认出自己那一侧，
只渲染控制条而不是完整界面。两个窗口之间用消息通道通信：

```ts
api.postFloatMessage(payload): Promise<boolean>   // 发给「另一个」插件窗口
api.onFloatMessage(cb): () => void                // 收另一个窗口发来的消息
```

消息**方向由宿主按发送者身份判定**：主窗口发出去 → 悬浮窗收到；悬浮窗发出去 → 主窗口收到。
两个窗口调的是同一个方法，插件不用自己判断方向。

几条必须知道的约束：

- **`excludeFromCapture` 默认开着，别关**。不排除自身采集的话，用户录完会发现录像里有一条
  控制条在飘，而且永久留在成品里。
- **同一插件同时只有一个悬浮窗**：重复 `open()` 会把它拎到前面，不叠第二个。
- **`close()` 必须真的调到**。这个窗口不在任务栏、也没有别的关闭入口，漏关的话用户屏幕上会
  永久留一条浮着的窗口，只能重启客户端。宿主在插件页卸载 / 停用 / 删除时会兜底关一次。
- **拖动位移由宿主按屏幕坐标算**（多屏 + 混合 DPI 下渲染层拿不到准确的全局坐标）。
  插件只给「按下 / 拖动中 / 抬手」三个信令。
- `resize` 只改尺寸不动位置，越界值收窄到 200–900 × 40–320。

## 6. 上传与发布 API

所有开发者接口需 JWT：先 `POST /api/auth/register` / `POST /api/auth/login` 取 token，带 `Authorization: Bearer <token>`。

### 状态机

```text
draft ──submit──→ submitted ──publish(管理员)──→ published
  ↑                   │
  │                reject(管理员)
  └── 上传新版本 ←── rejected
```

- `publishedVersion` 记录当前对外可见版本；上传新版本回到 `draft`，**旧的已发布版本继续在目录可见**，直到新版本再次 publish。
- 已发布版本号不可覆盖上传（409 思路：返回 400 要求递增 version）。

### 接口

| 方法 | 路径 | 权限 | 说明 |
|------|------|------|------|
| GET | `/api/store/categories` | 公开 | 商店分类清单（后台「插件分类」页维护，客户端与官网的筛选 pill 按它渲染） |
| GET | `/api/store/plugins?keyword=&category=&sort=` | 公开 | 商店目录（种子 ∪ published）；`sort` 可选 `recommended`（默认，官方优先 + 评分/下载） / `newest`（更新时间） / `hottest`（下载量） |
| GET | `/api/store/plugins/:code` | 公开 | 插件详情 |
| POST | `/api/store/plugins/:code/download` | 公开 | 安装成功后计数上报 |
| GET | `/api/dev/plugins` | 登录 | 本人提交列表（管理员见全部） |
| POST | `/api/dev/plugins` | 登录 | 创建/更新元数据 draft（可登记外链 `entryUrl`） |
| POST | `/api/dev/plugins/:code/package` | 登录 | **上传插件包**（见下） |
| GET/POST/PUT/DELETE | `/api/admin/plugin-categories` | 管理员 | 分类维护（`plugins.view` 可看，`plugins.operate` 可改） |
| POST | `/api/dev/plugins/:code/submit` | 登录（作者） | draft → submitted 送审 |
| POST | `/api/dev/plugins/:code/publish` | 管理员 | 发布当前版本 |
| POST | `/api/dev/plugins/:code/reject` | 管理员 | 驳回，body `{ "reason": "..." }` |
| DELETE | `/api/dev/plugins/:code` | 作者/管理员 | 删除记录与包文件 |

管理员是库里 `users.role` 为 `admin` 或 `founder` 的账号，由创始人在后台「用户管理」里授予，没有任何环境变量旁路。普通用户与开发者在任何环境下调用发布、审核或运营接口一律返回 403——商店插件会被其他用户的客户端当作远程 ESM 加载执行，等同于下发可执行代码，不能对非管理员开放。

### 上传包载荷

`POST /api/dev/plugins/:code/package`：

请求体是**整个插件包 zip 的原始字节**，`Content-Type: application/zip`（`application/octet-stream` 也收）：

```bash
curl -X POST "$API/api/dev/plugins/my_tool/package" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/zip' \
  --data-binary @my_tool.zip
```

- 包内必须含 `manifest.json`，`manifest.code` 必须与 URL `:code` 一致，`manifest.entry` 必须在包内。
- 包根直接放 `manifest.json` 是标准形态；整个 `dist/` 目录被打包成一层 `dist/**` 时会自动剥掉这层。
- 官方插件上传（后台「上传官方插件」）用同一路由，另带 `?officialUpload=1&featured=1`。
- 校验通过后解包写盘并回填 `entryUrl`，状态置为 `draft`；官方上传直接置 `published`。
- 散文件 JSON 协议（`{ "files": [...] }`）已经撤掉：请求体不是 zip 会被 400 拒绝。

### 外链模式（备选）

不上传包也可 `POST /api/dev/plugins` 登记自托管 `entryUrl`（http(s) 或以 `/` 开头的站内路径）。审核发布流程一致，生产环境要求 https。自托管插件应在包根提供 `package.zip`（包内直接包含 `manifest.json` 与全部资源），以确保离线安装完整；兼容散文件下载时，`manifest.json` 的 `files` 数组应列出动态拼接地址等无法静态发现的资源，客户端同时保存脚本和样式中的静态相对依赖。插件自身的接口请求仍走 `network:fetch`，联网业务不由本地安装替代。

## 7. 本地开发

```bash
# 1. 从模板生成
node scripts/create-plugin.mjs my_tool --name "我的工具"

# 2. 本地调试：在插件工程执行 pnpm dev，客户端开发者专区选择 dist
#    客户端会生成 localhost 动态端口的临时 entryUrl

# 3. 上传到商店后台（注册/登录 → 上传包 → 送审）
node scripts/publish-plugin.mjs server/public/plugins/<folder>/dist \
  --api http://localhost:3000 --username dev1 --password secret --submit

# 4. 管理员发布后即出现在商店目录
```

商店全流程冒烟：`pnpm smoke:store`。

## 8. 审核基线（管理员）

发布前至少确认：

1. manifest 与实际功能一致，无误导描述；
2. 声明的 permissions 与代码行为匹配（无未声明的剪贴板/网络访问）；
3. 无混淆/加密的不可读代码，无远程执行任意代码的加载器（入口之外再动态拉取脚本需说明用途）；
4. clipboardRules 正则无灾难性回溯风险，匹配范围克制；
5. 不采集用户数据；确需上报需在 description 中明示。

## 9. 参考实现

| 插件 | code | 路径 | 剪贴板 |
|------|------|------|--------|
| JSON | `json_toolbox` | `server/public/plugins/demo-json-toolbox/` | JSON + URL Params |
| 取色器 | `color_picker` | `server/public/plugins/demo-color-picker/` | 无 |
| 模板 | — | `plugins/_template/` | 无 |
