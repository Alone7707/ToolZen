/**
 * 官方插件的静态数据。
 *
 * **这是服务端插件种子的镜像**：唯一事实来源是 `server/src/store.ts` 的
 * `getStoreCatalogSeed()`（客户端那份 `desktop-client/src/main/index.ts` 的
 * `officialBuiltinPluginSeeds` 与它同源）。改种子要回来对齐这份，否则官网会介绍一个
 * 商店里已经不是这样的插件。
 *
 * 为什么不在运行时拉 `/api/store/plugins` 把官方插件也一起渲染出来：
 *
 *   - 官网是**构建期预渲染**的，构建时没有数据库，官方插件那一段会变成空壳，
 *     爬虫抓到的就是一个没有内容的插件页——而「ToolZen 有哪些插件」正是这一页要吃的关键词；
 *   - 官方插件是随客户端交付的，跟着版本走，不会在后台被增删；
 *   - 那条接口不在服务端的快照豁免名单里，库不可用时返回 503（见 api.ts 的 fetchStorePlugins）。
 *     静态数据让页面在那种情况下照样完整。
 *
 * 第三方插件走另一条路：`onMounted` 之后拉接口追加，见 views/Plugins.vue。
 *
 * 与种子的两处刻意出入：
 *   - `description` 去掉了种子里的「官方内置插件：」前缀——这一段本来就叫「官方插件」，
 *     四张卡片各带一遍前缀纯属噪音；
 *   - `features[].cmds` 只收字符串关键字。种子里悬浮图片的 cmds 还有一个 `{ type: 'img' }`，
 *     那不是能敲进搜索框的词，渲染成代码片会误导；四种指令形态在「怎么被唤起」那一段统一讲。
 */

/** 插件的一个功能点。`cmds` 是能在启动器里直接搜到这个功能的关键字。 */
export type SitePluginFeature = {
  name: string
  description: string
  cmds?: string[]
}

/** 剪贴板自动识别规则。`matchType` 与 docs/plugin-spec.md §4 的取值一致。 */
export type SitePluginRule = {
  name: string
  matchType: string
  pattern: string
  example: string
  action: string
}

/** 官网展示用的插件形态。是服务端 StoreCatalogItem 的一个子集。 */
export type SitePlugin = {
  code: string
  name: string
  /** 商店里的图标字符（emoji 或符号），种子里就是这么存的。 */
  icon: string
  category: string
  version: string
  description: string
  /** 可分离成独立窗口（对应 detachableBuiltinPluginCodes）。 */
  detachable?: boolean
  permissions: string[]
  features: SitePluginFeature[]
  clipboardRules: SitePluginRule[]
}

export const OFFICIAL_PLUGINS: SitePlugin[] = [
  {
    code: 'encoding_assistant',
    name: '编码助手',
    icon: '<>',
    category: '开发工具',
    version: '1.0.0',
    description: 'Base64 / URL / Unicode / Hash 等常用编解码与转换工具合集。唤出时可按剪贴板内容自动匹配解码类操作。',
    detachable: true,
    permissions: [],
    features: [
      { name: '日期时间转换', description: '秒 / 毫秒时间戳与日期时间互转', cmds: ['date', '时间戳'] },
      { name: 'UUID / GUID 生成', description: '一键生成标准唯一标识', cmds: ['uuid', 'guid'] },
      { name: 'Hash 摘要', description: 'MD5 / SHA1 / SHA224 / SHA256 / SHA384 / SHA512', cmds: ['md5', 'sha256'] },
      { name: 'Base64 编解码', description: 'UTF-8 文本与 Base64 互转', cmds: ['base64', '编码'] },
      { name: 'URL 编解码', description: 'URI 组件编码与还原', cmds: ['url', '解码'] },
      { name: 'Unicode 编解码', description: '\\uXXXX 转义与还原', cmds: ['unicode'] },
      { name: '进制转换', description: '二进制 / 八进制 / 十进制 / 十六进制' },
      { name: 'HTML 实体编解码', description: '常见实体与文本互转' }
    ],
    clipboardRules: [
      {
        name: 'Unicode 转义',
        matchType: 'regex',
        pattern: '包含 \\uXXXX 形式的转义序列',
        example: '\\u4e2d\\u6587',
        action: '填入搜索框，提示 Unicode 解码'
      },
      {
        name: 'HTML 实体',
        matchType: 'regex',
        pattern: '包含 &#...; 或 &amp; / &lt; / &gt; 等实体',
        example: '&lt;div&gt;hello&lt;/div&gt;',
        action: '填入搜索框，提示 HTML 实体解码'
      },
      {
        name: 'URL 编码',
        matchType: 'regex',
        pattern: '包含 %XX 百分号编码',
        example: '%E4%B8%AD%E6%96%87',
        action: '填入搜索框，提示 URL 解码'
      },
      {
        name: 'Base64',
        matchType: 'regex',
        pattern: '长度 ≥ 8 且为 4 的倍数的 Base64 文本',
        example: 'aGVsbG8=',
        action: '填入搜索框，提示 Base64 解码'
      }
    ]
  },
  {
    code: 'json_toolbox',
    name: 'JSON',
    icon: '{}',
    category: '开发工具',
    version: '1.1.0',
    description: '支持 JSON 美化、压缩、校验及 URL Params 转换。',
    detachable: true,
    permissions: ['clipboard:write'],
    features: [
      { name: '粘贴自动格式化', description: '粘贴到输入框时自动美化后填入' },
      { name: 'JSON 美化', description: '缩进格式化，便于阅读', cmds: ['json', 'pretty', '格式化'] },
      { name: 'JSON 压缩', description: '去除空白，减小体积', cmds: ['minify', '压缩'] },
      { name: '语法校验', description: '显示解析错误信息' },
      { name: 'URL Params 转 JSON', description: '支持完整 URL、查询串与重复参数数组', cmds: ['urlparams', '参数转换'] }
    ],
    clipboardRules: [
      {
        name: 'JSON 对象 / 数组',
        matchType: 'json',
        pattern: '以 { 或 [ 开头，且可被 JSON.parse 解析',
        example: '{"id":1,"name":"demo"}',
        action: '唤出后填入搜索并提示打开 JSON'
      },
      {
        name: 'URL Params',
        matchType: 'regex',
        pattern: '完整 URL 查询参数，或 key=value&key2=value2 参数串',
        example: 'https://example.com?id=1&tag=a&tag=b',
        action: '唤出后填入并提示打开 JSON 转换'
      }
    ]
  },
  {
    code: 'color_picker',
    name: '取色器',
    icon: '🎨',
    category: '开发工具',
    version: '1.1.0',
    description: '打开即全屏取色，取色完成自动复制 HEX 色值。',
    permissions: ['clipboard:write'],
    features: [
      { name: '全屏取色', description: '打开插件直接开始屏幕取色，可取任意窗口颜色', cmds: ['取色', 'color', 'cp'] },
      { name: '自动复制', description: '取色完成自动复制 HEX 到剪贴板' }
    ],
    clipboardRules: []
  },
  {
    code: 'float_image',
    name: '悬浮图片',
    icon: '🖼️',
    category: '效率办公',
    version: '1.0.0',
    description: '把剪贴板或粘贴的图片悬浮在屏幕最上层，可拖动、滚轮缩放，Esc 关闭。',
    permissions: ['clipboard:read'],
    features: [
      { name: '置顶悬浮', description: '图片悬浮在所有窗口之上，不被遮挡', cmds: ['贴图', 'pin'] },
      { name: '拖动缩放', description: '鼠标拖动移动位置，滚轮或 +/- 键缩放' },
      { name: '剪贴板识别', description: '唤出主窗口自动识别剪贴板图片，或直接粘贴到输入框' },
      { name: 'Esc 关闭', description: '焦点在悬浮图片上按 Esc 即可关闭' }
    ],
    clipboardRules: [
      {
        name: '剪贴板图片',
        matchType: 'image',
        pattern: '剪贴板中的图片内容（截图 / 复制的图片）',
        example: '截图后唤出主窗口',
        action: '悬浮显示图片'
      }
    ]
  }
]

/**
 * 官方插件编码。
 *
 * 运行时追加第三方插件时用它过滤：`/api/store/plugins` 返回的是「官方种子 ∪ 已发布第三方」，
 * 不滤就会把上面这四个再渲染一遍。
 */
export const OFFICIAL_PLUGIN_CODES: Set<string> = new Set(OFFICIAL_PLUGINS.map((plugin) => plugin.code))

/** 权限编码到中文说明的映射。与 docs/plugin-spec.md §5 的白名单一致。 */
export const PERMISSION_LABELS: Record<string, string> = {
  'clipboard:read': '读剪贴板',
  'clipboard:write': '写剪贴板',
  'network:fetch': '访问网络',
  'file:dialog': '文件对话框'
}
