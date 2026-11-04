import type { DbClient } from './db'
import { buildInsert, upsert } from './db/sql'

/** 插件开发指南的数据库记录。 */
export type DeveloperGuideRecord = {
  content: string
  updatedAt: string | null
  updatedBy: string | null
}

type DeveloperGuideRow = {
  content: string
  updatedAt: string | null
  updatedBy: string | null
}

const GUIDE_KEY = 'plugin-development'
// 插件开发指南的唯一键。
const DEFAULT_DEVELOPER_GUIDE = [
  '# ToolZen 插件开发指南',
  '',
  'ToolZen 插件使用 Vue 3 + Vite 开发，构建后的 ESM 组件由宿主动态加载。插件包上传后按版本托管，审核通过并发布后才会出现在商店。',
  '',
  '## 基本约定',
  '',
  '- 源码使用 `.vue` 和 `.js` 文件，Vite 构建时复用宿主 `window.Vue`。',
  '- `src/main.js` 默认导出根组件，构建产物必须 `export default` Vue 组件。',
  '- 当前运行环境不提供 Node.js、Electron 主进程或 `require`。',
  '- 发布后的版本内容不可覆盖，更新插件时必须递增 `version`。',
  '',
  '## 目录结构',
  '',
  '```text',
  'my_plugin/',
  '|-- package.json',
  '|-- vite.config.js',
  '|-- manifest.json',
  '|-- src/',
  '|   |-- App.vue',
  '|   `-- main.js',
  '`-- dist/',
  '    |-- manifest.json',
  '    `-- index.js',
  '```',
  '',
  '执行 `pnpm install` 安装依赖，使用 `pnpm dev` 持续构建。客户端调试和后台上传都选择 `dist` 目录。单个插件包最多 20 个文件、单文件不超过 512 KB、总大小不超过 2 MB、目录最多 3 层。',
  '',
  '## manifest.json',
  '',
  '```json',
  '{',
  '  "code": "word_counter",',
  '  "name": "字数统计",',
  '  "version": "1.0.0",',
  '  "description": "统计文本字数、词数与行数",',
  '  "author": "Developer",',
  '  "entry": "index.js",',
  '  "runtime": "vue",',
  '  "category": "效率办公",',
  '  "keywords": ["count", "word", "字数"],',
  '  "tags": ["文本"],',
  '  "icon": "W",',
  '  "permissions": ["clipboard:write"],',
  '  "features": [',
  '    { "name": "字数统计", "description": "字符、词、行统计", "code": "count", "cmds": ["字数"] }',
  '  ],',
  '  "clipboardRules": [],',
  '  "config": {},',
  '  "changelog": [',
  '    { "version": "1.0.0", "notes": "首个版本" }',
  '  ]',
  '}',
  '```',
  '',
  '关键字段要求：',
  '',
  '| 字段 | 要求 |',
  '| --- | --- |',
  '| `code` | 2-50 位 snake_case 小写编码，字母开头，发布后不可修改 |',
  '| `version` | 三段式版本号，例如 `1.0.0` |',
  '| `entry` | 包内 `.js` 或 `.mjs` 相对路径，默认 `index.js` |',
  '| `runtime` | 当前固定为 `vue` |',
  '| `icon` | 三选一：不超过 8 字符的字符图标（如 `W`、`🎨`）；不超过 300 字符的 http(s) 图片地址；**包内图片的相对路径**（如 `icon.png`、`assets/logo.svg`） |',
  '| `permissions` | 可选 `clipboard:read`、`clipboard:write`、`clipboard:write-files`、`network:fetch`、`file:dialog`、`file:read`、`file:read-content`、`file:write`、`lan:discover`、`lan:scan`、`screen:capture`、`system:shell`、`schedule:request`、`feature:dynamic`、`feature:mainpush`、`ai:chat`、`ai:tools`、`ports:read`、`ports:kill`、`input:simulate`、`input:paste`、`db:documents`、`db:attachments` |',
  '| 文件指令 / 文件规则的 `extensions` | 可选字符串数组，如 `[".md"]`；每项带前导点，忽略大小写，配置后排除文件夹；未配置时保持原行为，空数组不匹配文件 |',
  '',
  '文件过滤同时适用于 `features[].cmds` 的 `{ "type": "file", "extensions": [".md"] }` 和 `clipboardRules` 的 `{ "name": "Markdown 文件", "matchType": "file", "extensions": [".md"] }`。没有匹配文件时不显示快捷识别入口，混合复制时仅把匹配路径写入 `enterAction.files`，并按换行拼接成 `payload`。已有的文件指令也应增加同样的过滤条件，否则仍会匹配全部文件。',
  '',
  '### 图标',
  '',
  '最省事的是**把图片一起打进包里**，写相对路径即可，不用自己找图床：',
  '',
  '```json',
  '{',
  '  "icon": "icon.png"',
  '}',
  '```',
  '',
  '- 支持的格式：`png` / `jpg` / `jpeg` / `webp` / `gif` / `svg` / `ico`。',
  '- 建议用**正方形**，客户端按 42×42 显示、`object-fit: cover`，非正方形会被裁。',
  '- 相对路径是相对**包根目录**的，和 `entry` 同一套写法；文件没打进包会退回默认的 `◆`。',
  '- 想在本地改图标就改这个文件重新打包上传，新版本会带自己的图标，互不覆盖。',
  '- 用外链（`https://…`）也可以，但那是所有用户都要去加载的地址，图床挂了就是裂图。',
  '',
  '## Vue 组件',
  '',
  '```vue',
  '<script setup>',
  'import { ref } from "vue"',
  '',
  'const props = defineProps({',
  '  config: { type: Object, default: () => ({}) },',
  '  initialText: { type: String, default: "" },',
  '  enterAction: { type: Object, default: null },',
  '  api: { type: Object, default: null }',
  '})',
  '// 宿主传入的插件运行参数。',
  'const text = ref(props.initialText)',
  '// 当前展示文本。',
  '</script>',
  '',
  '<template>',
  '  <main class="plugin-word-counter">{{ text || "请输入文本" }}</main>',
  '</template>',
  '```',
  '',
  '宿主通过 `api` 提供复制文本、系统通知、插件内存储、插件跳转与独立窗口等能力。调用前应判断对应方法是否存在，并在组件卸载时清理定时器和事件监听。',
  '',
  '## 上传与审核',
  '',
  '1. 在“上传插件”页面选择插件的 `dist` 目录。',
  '2. 确认系统已正确读取编码、名称和版本。',
  '3. 上传成功后，插件处于草稿状态。',
  '4. 完成自测后提交审核。',
  '5. 审核通过并发布后，用户可在商店安装。',
  '',
  '被驳回时请先查看审核意见，修改代码或清单并递增版本，再重新上传和提交。'
].join('\n')
// 尚未由管理员发布内容时使用的内置指南。

/** 初次启动时写入内置指南，已有内容不覆盖。 */
export async function seedDeveloperGuide(db: DbClient): Promise<void> {
  const existing = await db.query<{ guideKey: string }>(
    'SELECT guide_key AS guideKey FROM developer_guides WHERE guide_key = ? LIMIT 1',
    [GUIDE_KEY]
  )
  // 当前是否已有已发布指南。
  if (existing.length) return

  const statement = buildInsert('developer_guides', {
    guide_key: GUIDE_KEY,
    content: DEFAULT_DEVELOPER_GUIDE,
    updated_by: null
  })
  // 初始指南插入语句。
  await db.exec(statement.sql, statement.params)
}

/** 读取当前发布的开发者指南及最后修改人。 */
export async function readDeveloperGuide(db: DbClient): Promise<DeveloperGuideRecord> {
  const rows = await db.query<DeveloperGuideRow>(
    `SELECT guide.content,
            guide.updated_at AS updatedAt,
            user.username AS updatedBy
       FROM developer_guides guide
       LEFT JOIN users user ON user.id = guide.updated_by
      WHERE guide.guide_key = ?
      LIMIT 1`,
    [GUIDE_KEY]
  )
  // 当前指南查询结果。
  if (rows[0]) return rows[0]
  await seedDeveloperGuide(db)
  return readDeveloperGuide(db)
}

/** 覆盖发布开发者指南并返回最新记录。 */
export async function updateDeveloperGuide(
  db: DbClient,
  content: string,
  userId: number
): Promise<DeveloperGuideRecord> {
  await upsert(
    db,
    'developer_guides',
    { guide_key: GUIDE_KEY, content, updated_by: userId },
    { conflicts: [['guide_key']], update: ['content', 'updated_by'] }
  )
  return readDeveloperGuide(db)
}
