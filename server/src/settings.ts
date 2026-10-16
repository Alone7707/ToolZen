import type { AdminPermission } from './admin-permissions'
import type { DbClient } from './db'
import { upsert } from './db/sql'

/**
 * 系统设置：库优先，环境变量回落。
 *
 * 优先级固定为 system_settings 表 → 环境变量 → 兜底默认值。键名与环境变量同名，
 * 所以库里的每一行都能一眼对上 .env 的哪一项，排查时不必在两套命名之间翻译。
 *
 * 只收录「运行时改了立刻能生效」的配置。端口、NODE_ENV、数据库位置这些在进程启动时
 * 就绑定死了，做成可改只会给人一种改了就生效的错觉；JWT 密钥则是刻意留在环境变量里的
 * 信任根，见 EXCLUDED_FROM_DB 的说明。
 *
 * 消费方必须在**调用点**读，不能在模块顶层求值存成常量——那样后台改完要重启才生效，
 * 这一整套就白做了。
 */

/**
 * 刻意不做成库内可改的配置，以及原因。见 ENV_ONLY_KEYS。
 *
 * - JWT_SECRET：存进库等于把令牌签名密钥一起放进数据库备份和任何一次 SQL 注入的射程内。
 *   环境变量与库是两套泄露面，密钥留在更窄的那一套里。
 * - PORT / NODE_ENV / DATA_DIR / DB_SQLITE_FILE / DB_CONNECT_*：进程启动时绑定，运行时改无意义。
 * - ADMIN_SEED_ENABLED / ADMIN_USERNAME / ADMIN_PASSWORD / ADMIN_EMAIL：只在启动播种时读一次。
 */
export const ENV_ONLY_KEYS = [
  'JWT_SECRET',
  'PORT',
  'NODE_ENV',
  'DATA_DIR',
  'DB_SQLITE_FILE',
  'ADMIN_SEED_ENABLED'
] as const

/**
 * 配置项的值类型，决定校验方式与前端控件。
 *
 * image 存的仍是一个普通字符串——图片的**外链地址**，不是图片本身。
 * 值有 500 字上限（见 normalizeValue），base64 图片放不进来也不该放：
 * 图片走图床，库里只留那条 URL，与头像的口径一致。
 */
export type SettingType = 'string' | 'number' | 'boolean' | 'select' | 'list' | 'image'

/** 配置分组，前端按此分区渲染。 */
export type SettingGroup = 'email' | 'imageBed' | 'rateLimit' | 'security' | 'network' | 'donation' | 'release' | 'maintenance' | 'site' | 'aiChat' | 'aiTranslate'

/** 官网允许通过公开接口返回的配置键。 */
export const SITE_PUBLIC_KEYS = [
  'SITE_NAME',
  'SITE_HERO_TITLE',
  'SITE_HERO_SUBTITLE',
  'SITE_HERO_NOTE',
  'SITE_PRIMARY_CTA',
  'SITE_PRIMARY_URL',
  'SITE_SECONDARY_CTA',
  'SITE_SECONDARY_URL',
  'SITE_HERO_IMAGE',
  'SITE_HERO_IMAGE_LIGHT',
  'SITE_HERO_IMAGE_DARK',
  'SITE_FEATURE_TITLE',
  'SITE_FEATURE_SUBTITLE',
  'SITE_DOWNLOAD_TITLE',
  'SITE_DOWNLOAD_SUBTITLE',
  'SITE_FOOTER_TEXT',
  'SITE_PUBLIC_URL',
  'SITE_SEO_TITLE',
  'SITE_SEO_DESCRIPTION',
  'SITE_SEO_KEYWORDS',
  'SITE_SEO_OG_IMAGE',
  'SITE_SEO_INDEXABLE',
  'SITE_DOWNLOAD_SEO_TITLE',
  'SITE_DOWNLOAD_SEO_DESCRIPTION',
  'SITE_PLUGIN_SEO_TITLE',
  'SITE_PLUGIN_SEO_DESCRIPTION'
] as const

/** 官网公开配置快照类型。 */
export type SitePublicSettings = Record<(typeof SITE_PUBLIC_KEYS)[number], string>

/** 单个配置项的定义。 */
export type SettingDefinition = {
  /** 配置键，与环境变量同名。 */
  key: string
  group: SettingGroup
  label: string
  type: SettingType
  /**
   * 环境变量名，按顺序取第一个非空值。
   * 多个的情况只有 SMTP 账号：SMTP_USERNAME 与库配置的 DB_USERNAME 命名一致，SMTP_USER 是兼容别名。
   */
  envKeys: string[]
  /** 库与环境变量都没配时的兜底值。与改造前各处的默认值逐一对齐。 */
  fallback: string
  /** 密钥类：值不回给前端，只回是否已配置。 */
  secret?: boolean
  /**
   * 仅创始人可见可改。普通管理员既读不到，也写不进。
   *
   * 刻意不做成一个新的 AdminPermission 键：resolveAdminPermissions 给「没单独配过权限」的
   * 管理员发的是 DEFAULT_ADMIN_PERMISSIONS（除 permissions.manage 之外的全部），
   * 加一个键等于默认就把它发给了所有管理员，跟「只有创始人能改」正好相反。
   * 所以走 isStoreFounder 直判，与备份下载、SQLite 管理那两处同一口径。
   */
  founderOnly?: boolean
  /** number 的取值区间，写入时钳位。 */
  min?: number
  max?: number
  /** select 的候选值。 */
  options?: { value: string; label: string }[]
  /** 界面上的补充说明。 */
  hint?: string
  placeholder?: string
}

/**
 * 全部可在后台修改的配置项。
 *
 * fallback 必须与改造前散落在各处的默认值完全一致，否则「后台什么都没改」的库
 * 升级后行为会悄悄变掉。逐项核对过：SMTP_PORT 465、验证码 600/60 秒、
 * 图床 https://img.770733914.xyz、限流 60000ms / 600 / 30、代理层数 0。
 */
export const SETTING_DEFINITIONS: SettingDefinition[] = [
  {
    key: 'SITE_NAME',
    group: 'site',
    label: '官网品牌名',
    type: 'string',
    envKeys: ['SITE_NAME'],
    fallback: 'ToolZen',
    placeholder: 'ToolZen'
  },
  {
    key: 'SITE_HERO_TITLE',
    group: 'site',
    label: '首屏主标题',
    type: 'string',
    envKeys: ['SITE_HERO_TITLE'],
    fallback: '把复杂工作，\n变成顺手的一键',
    placeholder: '把复杂工作，变成顺手的一键',
    hint: '换行会把标题拆成两行，第二行用主题色强调。整条不带换行就是普通的单行标题'
  },
  {
    key: 'SITE_HERO_SUBTITLE',
    group: 'site',
    label: '首屏副标题',
    type: 'string',
    envKeys: ['SITE_HERO_SUBTITLE'],
    fallback: '一套轻巧、可扩展的桌面工具箱，让编码、格式转换与日常整理都更快完成。',
    placeholder: '首屏副标题'
  },
  {
    key: 'SITE_HERO_NOTE',
    group: 'site',
    label: '首屏提示条',
    type: 'string',
    envKeys: ['SITE_HERO_NOTE'],
    fallback: '为开发者、创作者和效率派打造',
    placeholder: '为开发者、创作者和效率派打造'
  },
  {
    key: 'SITE_PRIMARY_CTA',
    group: 'site',
    label: '主按钮文案',
    type: 'string',
    envKeys: ['SITE_PRIMARY_CTA'],
    fallback: '立即下载',
    placeholder: '立即下载'
  },
  {
    key: 'SITE_PRIMARY_URL',
    group: 'site',
    label: '主按钮链接',
    type: 'string',
    envKeys: ['SITE_PRIMARY_URL'],
    fallback: '/download',
    placeholder: '/download 或 https://...'
  },
  {
    key: 'SITE_SECONDARY_CTA',
    group: 'site',
    label: '次按钮文案',
    type: 'string',
    envKeys: ['SITE_SECONDARY_CTA'],
    fallback: '看看插件',
    placeholder: '看看插件'
  },
  {
    key: 'SITE_SECONDARY_URL',
    group: 'site',
    label: '次按钮链接',
    type: 'string',
    envKeys: ['SITE_SECONDARY_URL'],
    // 原来是 #features（滚到首页那几张能力卡）。现在插件页有真实内容了，
    // 「看看插件」应该真的去插件页。已经手工配过这一项的安装不受影响，锚点写法也仍然认。
    fallback: '/plugins',
    placeholder: '/plugins、#features 或 https://...'
  },
  {
    key: 'SITE_HERO_IMAGE',
    group: 'site',
    label: '官网主视觉图片',
    type: 'image',
    envKeys: ['SITE_HERO_IMAGE'],
    fallback: '',
    hint: '可上传产品截图或品牌主视觉；留空时官网使用内置的产品预览界面'
  },
  {
    key: 'SITE_HERO_IMAGE_LIGHT',
    group: 'site',
    label: '浅色产品截图',
    type: 'image',
    envKeys: ['SITE_HERO_IMAGE_LIGHT'],
    fallback: '',
    hint: '浅色系统主题下展示；留空时使用官网内置的浅色真实截图'
  },
  {
    key: 'SITE_HERO_IMAGE_DARK',
    group: 'site',
    label: '深色产品截图',
    type: 'image',
    envKeys: ['SITE_HERO_IMAGE_DARK'],
    fallback: '',
    hint: '深色系统主题下展示；留空时使用官网内置的深色真实截图'
  },
  {
    key: 'SITE_FEATURE_TITLE',
    group: 'site',
    label: '功能区标题',
    type: 'string',
    envKeys: ['SITE_FEATURE_TITLE'],
    fallback: '一个安静但强大的工具工作台',
    placeholder: '功能区标题'
  },
  {
    key: 'SITE_FEATURE_SUBTITLE',
    group: 'site',
    label: '功能区副标题',
    type: 'string',
    envKeys: ['SITE_FEATURE_SUBTITLE'],
    fallback: '把常用能力收进一个顺手的入口，也给每个团队留出继续扩展的空间。',
    placeholder: '功能区副标题'
  },
  {
    key: 'SITE_DOWNLOAD_TITLE',
    group: 'site',
    label: '下载区标题',
    type: 'string',
    envKeys: ['SITE_DOWNLOAD_TITLE'],
    fallback: '把下一件事做得更快',
    placeholder: '下载区标题'
  },
  {
    key: 'SITE_DOWNLOAD_SUBTITLE',
    group: 'site',
    label: '下载区副标题',
    type: 'string',
    envKeys: ['SITE_DOWNLOAD_SUBTITLE'],
    fallback: '下载 ToolZen，打开桌面上的新工作台。',
    placeholder: '下载区副标题'
  },
  {
    key: 'SITE_FOOTER_TEXT',
    group: 'site',
    label: '官网页脚文案',
    type: 'string',
    envKeys: ['SITE_FOOTER_TEXT'],
    fallback: '让每一次点击，都更接近完成。',
    placeholder: '官网页脚文案'
  },
  {
    key: 'SITE_PUBLIC_URL',
    group: 'site',
    label: '官网公开地址',
    type: 'string',
    envKeys: ['SITE_PUBLIC_URL'],
    fallback: '',
    placeholder: 'https://toolzen.top',
    hint: 'canonical、Open Graph 与 sitemap.xml 需要绝对地址；留空时按请求的 Host 头推导，反代未透传 Host 时会推错，正式站建议填死'
  },
  {
    key: 'SITE_SEO_TITLE',
    group: 'site',
    label: '首页标题（title）',
    type: 'string',
    envKeys: ['SITE_SEO_TITLE'],
    fallback: '',
    placeholder: 'ToolZen - 轻巧可扩展的桌面工具箱',
    hint: '搜索结果里的那行蓝色标题，建议 30 字以内；留空时用「品牌名 - 首屏主标题」拼'
  },
  {
    key: 'SITE_SEO_DESCRIPTION',
    group: 'site',
    label: '首页描述（description）',
    type: 'string',
    envKeys: ['SITE_SEO_DESCRIPTION'],
    fallback: 'ToolZen 是一套轻巧、可扩展的桌面工具箱，把编码解码、哈希计算、格式转换等常用能力收进一个入口，并支持用插件继续扩展。配置与数据默认留在本机。',
    placeholder: '首页描述',
    hint: '搜索结果里标题下方的那段摘要，建议 80–160 字；留空时用首屏副标题'
  },
  {
    key: 'SITE_SEO_KEYWORDS',
    group: 'site',
    label: '首页关键词',
    type: 'string',
    envKeys: ['SITE_SEO_KEYWORDS'],
    fallback: '桌面工具箱,效率工具,插件扩展,编码解码,哈希计算,格式转换,开发者工具',
    placeholder: '逗号分隔',
    hint: '主流搜索引擎早已不用它排序，留着只为少数站内搜索与聚合站；不必堆词'
  },
  {
    key: 'SITE_SEO_OG_IMAGE',
    group: 'site',
    label: '社交分享图',
    type: 'image',
    envKeys: ['SITE_SEO_OG_IMAGE'],
    fallback: '',
    placeholder: 'https://…/og.png',
    hint: '微信、X、Slack 等粘贴链接时展示的大图，建议 1200×630；留空时用官网内置的浅色产品截图'
  },
  {
    key: 'SITE_SEO_INDEXABLE',
    group: 'site',
    label: '允许搜索引擎收录',
    type: 'boolean',
    envKeys: ['SITE_SEO_INDEXABLE'],
    fallback: 'true',
    hint: '关掉后官网返回 noindex 且 robots.txt 全站 Disallow。预发布环境应当关掉，否则测试站会和正式站抢排名'
  },
  {
    key: 'SITE_DOWNLOAD_SEO_TITLE',
    group: 'site',
    label: '下载页标题（title）',
    type: 'string',
    envKeys: ['SITE_DOWNLOAD_SEO_TITLE'],
    fallback: '',
    placeholder: '下载 ToolZen - Windows / macOS / Linux',
    hint: '留空时用「下载 品牌名 - Windows / macOS / Linux」拼'
  },
  {
    key: 'SITE_DOWNLOAD_SEO_DESCRIPTION',
    group: 'site',
    label: '下载页描述（description）',
    type: 'string',
    envKeys: ['SITE_DOWNLOAD_SEO_DESCRIPTION'],
    fallback: '下载 ToolZen 桌面端，支持 Windows、macOS 与 Linux 的 x64 与 ARM64 架构，并内置自动更新。',
    placeholder: '下载页描述'
  },
  {
    key: 'SITE_PLUGIN_SEO_TITLE',
    group: 'site',
    label: '插件页标题（title）',
    type: 'string',
    envKeys: ['SITE_PLUGIN_SEO_TITLE'],
    fallback: '',
    placeholder: 'ToolZen 插件 - 官方插件与插件开发',
    hint: '留空时用「品牌名 插件 - 官方插件与插件开发」拼'
  },
  {
    key: 'SITE_PLUGIN_SEO_DESCRIPTION',
    group: 'site',
    label: '插件页描述（description）',
    type: 'string',
    envKeys: ['SITE_PLUGIN_SEO_DESCRIPTION'],
    // 与下载页那条不同，这里留空：插件页正文是写死在前端的，兜底描述也写死在
    // 官网前端的页面描述由组件维护，配置项保留用于兼容已有后台数据。
    fallback: '',
    placeholder: '插件页描述',
    hint: '留空时用内置的一段介绍（官方插件、唤起方式、开发上架流程）'
  },
  {
    key: 'SMTP_HOST',
    group: 'email',
    label: 'SMTP 服务器',
    type: 'string',
    envKeys: ['SMTP_HOST'],
    fallback: '',
    placeholder: 'smtp.qq.com',
    hint: '主机、账号、密码三项齐全才算配置完成，缺一项注册验证码就发不出去'
  },
  {
    key: 'SMTP_PORT',
    group: 'email',
    label: 'SMTP 端口',
    type: 'number',
    envKeys: ['SMTP_PORT'],
    fallback: '465',
    min: 1,
    max: 65535
  },
  {
    key: 'SMTP_USERNAME',
    group: 'email',
    label: 'SMTP 账号',
    type: 'string',
    // SMTP_USER 是历史别名，两个都读，写只写 SMTP_USERNAME。
    envKeys: ['SMTP_USERNAME', 'SMTP_USER'],
    fallback: '',
    placeholder: 'noreply@example.com'
  },
  {
    key: 'SMTP_PASSWORD',
    group: 'email',
    label: 'SMTP 密码',
    type: 'string',
    envKeys: ['SMTP_PASSWORD'],
    fallback: '',
    secret: true,
    hint: '多数邮箱服务商这里要填「授权码」而不是登录密码'
  },
  {
    key: 'SMTP_SECURE',
    group: 'email',
    label: '加密方式',
    type: 'select',
    envKeys: ['SMTP_SECURE'],
    fallback: '',
    options: [
      { value: '', label: '按端口推断（465 走 SSL，其余 STARTTLS）' },
      { value: 'true', label: '强制 SSL' },
      { value: 'false', label: 'STARTTLS' }
    ]
  },
  {
    key: 'SMTP_FROM',
    group: 'email',
    label: '发件人地址',
    type: 'string',
    envKeys: ['SMTP_FROM'],
    fallback: '',
    hint: '留空则与 SMTP 账号相同'
  },
  {
    key: 'EMAIL_CODE_TTL_SECONDS',
    group: 'email',
    label: '验证码有效期（秒）',
    type: 'number',
    envKeys: ['EMAIL_CODE_TTL_SECONDS'],
    fallback: '600',
    min: 60,
    max: 86400
  },
  {
    key: 'EMAIL_CODE_RESEND_SECONDS',
    group: 'email',
    label: '验证码重发间隔（秒）',
    type: 'number',
    envKeys: ['EMAIL_CODE_RESEND_SECONDS'],
    fallback: '60',
    min: 10,
    max: 3600
  },

  {
    key: 'IMAGE_BED_URL',
    group: 'imageBed',
    label: '图床地址',
    type: 'string',
    envKeys: ['IMAGE_BED_URL'],
    fallback: 'https://img.770733914.xyz',
    hint: '用于头像上传，尾部斜杠会自动去掉'
  },
  {
    key: 'IMAGE_BED_TOKEN',
    group: 'imageBed',
    label: '图床访问令牌',
    type: 'string',
    envKeys: ['IMAGE_BED_TOKEN'],
    fallback: '',
    secret: true,
    hint: '配了地址但没配令牌，头像上传会失败'
  },

  {
    key: 'RATE_LIMIT_DISABLED',
    group: 'rateLimit',
    label: '关闭限流',
    type: 'boolean',
    envKeys: ['RATE_LIMIT_DISABLED'],
    fallback: 'false',
    hint: '仅本地压测用。公网环境关掉限流等于把登录接口敞开给撞库'
  },
  {
    key: 'RATE_LIMIT_WINDOW_MS',
    group: 'rateLimit',
    label: '统计窗口（毫秒）',
    type: 'number',
    envKeys: ['RATE_LIMIT_WINDOW_MS'],
    fallback: '60000',
    min: 1000,
    max: 3600000
  },
  {
    key: 'API_RATE_LIMIT_MAX',
    group: 'rateLimit',
    label: '普通接口上限（次/窗口）',
    type: 'number',
    envKeys: ['API_RATE_LIMIT_MAX'],
    fallback: '600',
    min: 1,
    max: 1000000
  },
  {
    key: 'AUTH_RATE_LIMIT_MAX',
    group: 'rateLimit',
    label: '登录注册上限（次/窗口）',
    type: 'number',
    envKeys: ['AUTH_RATE_LIMIT_MAX'],
    fallback: '30',
    // 下限刻意不设成 1：设成 1 意味着一个窗口只能试一次登录，自己也进不来。
    min: 3,
    max: 100000
  },

  {
    key: 'LOGIN_CAPTCHA_ENABLED',
    group: 'security',
    label: '后台登录滑块验证码',
    type: 'boolean',
    envKeys: ['LOGIN_CAPTCHA_ENABLED'],
    fallback: 'true',
    hint: '开：登录前需拖动拼图对齐缺口，服务端校验通过才放行。只影响后台管理，桌面客户端登录不受影响'
  },
  {
    key: 'LOGIN_CAPTCHA_TOLERANCE',
    group: 'security',
    label: '拼图对齐容差（像素）',
    type: 'number',
    envKeys: ['LOGIN_CAPTCHA_TOLERANCE'],
    fallback: '6',
    min: 2,
    max: 20,
    hint: '把拼图块拖到离缺口多近算对齐。过小人手难拖，过大会放进来一截对不准的'
  },

  {
    key: 'CORS_ORIGINS',
    group: 'network',
    label: '允许的跨域来源',
    type: 'list',
    envKeys: ['CORS_ORIGINS'],
    fallback: '',
    placeholder: 'https://a.example.com, https://b.example.com',
    hint: '逗号分隔。留空时生产环境会拒绝所有带 Origin 的请求；桌面客户端不受影响'
  },
  {
    key: 'TRUST_PROXY_HOPS',
    group: 'network',
    label: '前置反向代理层数',
    type: 'number',
    envKeys: ['TRUST_PROXY_HOPS'],
    fallback: '0',
    min: 0,
    max: 10,
    hint: '限流按真实 IP 计数所需。填大了会让人可以伪造 X-Forwarded-For 绕开限流，填小了则所有请求算到同一个 IP 上'
  },

  {
    key: 'DONATION_ENABLED',
    group: 'donation',
    label: '开启打赏入口',
    type: 'boolean',
    envKeys: ['DONATION_ENABLED'],
    // 默认关。默认开着的话，所有现存部署升级后都会凭空在客户端个人中心多出一个空空的打赏页。
    fallback: 'false',
    // 收款码收的是创始人的钱，不是站点的钱：普通管理员能改的话，等于谁都能把收款账户换成自己的。
    founderOnly: true,
    hint: '关闭后客户端个人中心不显示打赏菜单。两张收款码都没上传时，即便开着客户端也只会提示尚未配置'
  },
  {
    key: 'DONATION_ALIPAY_QR',
    group: 'donation',
    label: '支付宝收款码',
    type: 'image',
    envKeys: ['DONATION_ALIPAY_QR'],
    fallback: '',
    founderOnly: true,
    hint: '图片上传到图床，这里只存那条外链地址，所以图床地址与令牌得先配好'
  },
  {
    key: 'DONATION_WECHAT_QR',
    group: 'donation',
    label: '微信收款码',
    type: 'image',
    envKeys: ['DONATION_WECHAT_QR'],
    fallback: '',
    founderOnly: true,
    hint: '只上传一张也行，客户端只展示配置了的那张'
  },

  {
    key: 'GITHUB_RELEASE_REPO',
    group: 'release',
    label: 'GitHub 发布仓库',
    type: 'string',
    envKeys: ['GITHUB_RELEASE_REPO'],
    fallback: '',
    placeholder: 'owner/repo',
    hint: '填 owner/repo。配好这一项和访问令牌后，「应用版本」页就能直接把该仓库 Release 上的安装包下载到本服务器'
  },
  {
    key: 'GITHUB_RELEASE_TOKEN',
    group: 'release',
    label: 'GitHub 访问令牌',
    type: 'string',
    envKeys: ['GITHUB_RELEASE_TOKEN'],
    fallback: '',
    secret: true,
    // 这枚令牌能读私有仓库的全部源码，与 JWT 密钥同一量级，普通管理员不该读到。
    founderOnly: true,
    hint: '建议用 fine-grained PAT，只勾这一个仓库的 Contents 只读权限。私有仓库的 Release 资产必须带令牌才能下载'
  },
  {
    key: 'GITHUB_API_BASE_URL',
    group: 'release',
    label: 'GitHub API 地址',
    type: 'string',
    envKeys: ['GITHUB_API_BASE_URL'],
    fallback: 'https://api.github.com',
    hint: '服务器直连不了 GitHub 时改成自建反代地址，尾部斜杠会自动去掉'
  },
  {
    key: 'MIN_SUPPORTED_API_LEVEL',
    group: 'release',
    label: '最低支持的宿主能力级别',
    type: 'number',
    envKeys: ['MIN_SUPPORTED_API_LEVEL'],
    // 默认 0 = 不设门槛。这一项默认开着会让所有旧客户端立刻被要求升级，
    // 属于运营决策，不该由一次部署默认替用户做掉。
    fallback: '0',
    min: 0,
    max: 1000,
    hint: '低于这个级别（见插件规格 §5.1 的 apiLevel）的客户端会被提示「必须升级」。0 = 不设门槛。' +
      '用途：插件生态整体依赖某个新能力时，用它把存量旧客户端收敛掉。只影响提示强度，不会阻止客户端启动'
  },
  {
    key: 'MIN_SUPPORTED_VERSION',
    group: 'release',
    label: '最低支持的客户端版本',
    type: 'string',
    envKeys: ['MIN_SUPPORTED_VERSION'],
    fallback: '',
    placeholder: '0.0.29',
    hint: '低于这个版本号的客户端会被提示「必须升级」，写法与版本号一致（如 0.0.29）。留空 = 不设门槛。' +
      '与上面那项取严：任一条不满足就提示升级'
  },

  {
    key: 'BACKUP_SCHEDULE_HOURS',
    group: 'maintenance',
    label: '自动备份间隔（小时）',
    type: 'number',
    envKeys: ['BACKUP_SCHEDULE_HOURS'],
    // 默认 0 = 关。这一项是新加的，默认开着等于给所有现存部署凭空添一份定时磁盘写入。
    fallback: '0',
    min: 0,
    max: 720,
    hint: '0 表示关闭，只保留手动备份。上次执行时间从最新备份文件的时间推出，重启不会重复触发'
  },
  {
    key: 'BACKUP_RETENTION',
    group: 'maintenance',
    label: '备份保留份数',
    type: 'number',
    envKeys: ['BACKUP_RETENTION'],
    fallback: '10',
    // 下限 1：设成 0 意味着每次备份完立刻把刚生成的那份删掉，等于备份从不存在。
    min: 1,
    max: 200,
    hint: '新建备份后超出份数的旧文件按时间从旧到新删掉。每份都是整库副本，份数越多占盘越大'
  },
  {
    key: 'LOGIN_LOG_RETENTION_DAYS',
    group: 'maintenance',
    label: '登录日志保留天数',
    type: 'number',
    envKeys: ['LOGIN_LOG_RETENTION_DAYS'],
    fallback: '30',
    min: 0,
    max: 3650,
    hint: '0 表示永久保留。清理每天执行一次，删掉的记录不可恢复'
  },
  {
    key: 'OPERATION_LOG_RETENTION_DAYS',
    group: 'maintenance',
    label: '操作日志保留天数',
    type: 'number',
    envKeys: ['OPERATION_LOG_RETENTION_DAYS'],
    fallback: '90',
    min: 0,
    max: 3650,
    hint: '0 表示永久保留。操作日志是审计凭据，调短之前先确认合规上没有留存期要求'
  },
  {
    key: 'AI_CHAT_ENABLED',
    group: 'aiChat',
    label: '启用平台 AI 服务',
    type: 'boolean',
    envKeys: ['AI_CHAT_ENABLED'],
    fallback: 'false',
    hint: '关闭后「AI 对话」插件不再提供平台服务商，已登录用户仍可自备 API Key 使用'
  },
  {
    key: 'AI_CHAT_BASE_URL',
    group: 'aiChat',
    label: 'AI 服务地址',
    type: 'string',
    envKeys: ['AI_CHAT_BASE_URL'],
    fallback: '',
    placeholder: 'https://api.deepseek.com/v1',
    // 下面这三项已被「服务商列表」取代（可以配多台上游）。定义留着只为首次启动时
    // 把老部署的那一套配置迁成第一条服务商记录，之后不再参与任何判断，页面上也不显示。
    hint: '已由「服务商」列表取代，这里只为迁移旧部署保留'
  },
  {
    key: 'AI_CHAT_API_KEY',
    group: 'aiChat',
    label: 'AI 服务密钥',
    type: 'string',
    envKeys: ['AI_CHAT_API_KEY'],
    fallback: '',
    secret: true,
    founderOnly: true,
    hint: '已由「服务商」列表取代，这里只为迁移旧部署保留'
  },
  {
    key: 'AI_CHAT_MODELS',
    group: 'aiChat',
    label: '可选模型',
    type: 'list',
    envKeys: ['AI_CHAT_MODELS'],
    fallback: '',
    hint: '已由「服务商」列表取代，这里只为迁移旧部署保留'
  },
  {
    key: 'AI_CHAT_DEFAULT_MODEL',
    group: 'aiChat',
    label: '默认模型',
    type: 'string',
    envKeys: ['AI_CHAT_DEFAULT_MODEL'],
    fallback: '',
    hint: '填「可选模型」里的模型 ID（等号左边那串）。留空或填了不在清单里的，回落到第一项'
  },
  {
    key: 'AI_CHAT_DAILY_FREE_LIMIT',
    group: 'aiChat',
    label: '每个模型每日免费次数',
    type: 'number',
    envKeys: ['AI_CHAT_DAILY_FREE_LIMIT'],
    fallback: '20',
    // 下限 0 是有意义的：0 表示平台服务完全不向普通用户开放，只保留自备密钥那条路。
    min: 0,
    max: 100000,
    hint: '每个模型各算一份，按服务器本地自然日计、零点重置。服务商里给某个模型单独填了次数就以那个为准；用户管理里给某个账号单独设了上限则取更严的一个'
  },
  {
    key: 'AI_PLUGIN_DAILY_FREE_LIMIT',
    group: 'aiChat',
    label: '插件每日免费次数',
    type: 'number',
    envKeys: ['AI_PLUGIN_DAILY_FREE_LIMIT'],
    fallback: '50',
    // 下限 0 与对话额度同口径：0 表示插件完全不能调用平台 AI。
    min: 0,
    max: 100000,
    hint: '每个账号每天「所有插件加起来」的 AI 调用次数上限（不含 AI翻译，它有自己的「翻译每日免费次数」）。按服务器本地自然日计、零点重置，-1 表示不限量'
  },
  {
    key: 'AI_CHAT_RATE_LIMIT_PER_MINUTE',
    group: 'aiChat',
    label: '每分钟请求上限',
    type: 'number',
    envKeys: ['AI_CHAT_RATE_LIMIT_PER_MINUTE'],
    fallback: '10',
    // 下限 1：设成 0 等于把接口彻底关死，真要停用请用上面的「启用平台 AI 服务」。
    min: 1,
    max: 600,
    hint: '按用户算，防止有人写脚本刷接口。正常对话发一次算一次'
  },
  {
    key: 'AI_TRANSLATE_ENABLED',
    group: 'aiTranslate',
    label: '启用 AI翻译',
    type: 'boolean',
    envKeys: ['AI_TRANSLATE_ENABLED'],
    fallback: 'false',
    hint: '关闭后「AI翻译」内置插件不再可用。翻译用的是下面这一组独立配置，与「AI 对话」的服务商列表互不影响'
  },
  {
    key: 'AI_TRANSLATE_BASE_URL',
    group: 'aiTranslate',
    label: '翻译服务地址',
    type: 'string',
    envKeys: ['AI_TRANSLATE_BASE_URL'],
    fallback: '',
    placeholder: 'https://open.bigmodel.cn/api/paas/v4',
    // 只填到 /v4 这一层：接口路径由服务端补 /chat/completions，与对话那边同一套拼法。
    hint: 'OpenAI 兼容的对话补全地址基址，服务端会在后面补 /chat/completions。地址与密钥都只存在服务端，不会下发给客户端'
  },
  {
    key: 'AI_TRANSLATE_API_KEY',
    group: 'aiTranslate',
    label: '翻译服务密钥',
    type: 'string',
    envKeys: ['AI_TRANSLATE_API_KEY'],
    fallback: '',
    secret: true,
    founderOnly: true,
    hint: '只存在服务端，客户端拿不到。留空即不修改'
  },
  {
    key: 'AI_TRANSLATE_MODEL',
    group: 'aiTranslate',
    label: '翻译模型',
    type: 'string',
    envKeys: ['AI_TRANSLATE_MODEL'],
    fallback: 'glm-4.7-flash',
    hint: '发给上游的模型名，由服务端决定。客户端既不指定、也不显示用的是哪个——它只发原文、只收译文'
  },
  {
    key: 'AI_TRANSLATE_DAILY_FREE_LIMIT',
    group: 'aiTranslate',
    label: '翻译每日免费次数',
    type: 'number',
    envKeys: ['AI_TRANSLATE_DAILY_FREE_LIMIT'],
    fallback: '50',
    // 下限 0 与其它两档同口径：0 表示翻译对普通用户完全关闭。
    min: 0,
    max: 100000,
    hint: '每个账号每天可用的翻译次数。与「AI 对话」「插件 AI」是分开的三笔账，互不占用；在「用户管理」里给某个账号单独填了次数则以那个为准（填得比这里大就是放开、-1 是不限量）。按服务器本地自然日计、零点重置，-1 表示不限量'
  }
]

/** 按键索引的定义表。 */
const definitionMap = new Map(SETTING_DEFINITIONS.map((item) => [item.key, item]))

/**
 * 各配置分组对应的修改权限。
 *
 * 分组拆到几个独立页面之后，写接口不能再只认一个 system.settings：有「改官网」权限的人
 * 不该能顺手把接口限流关掉。PUT 与图片上传都按这张表逐键判，读接口仍统一由 system.view 把门——
 * 与改造前一样，「能看全部、只能改自己那摊」。
 *
 * maintenance 归 system.settings 而不是 system.backups：它装的是保留策略而不是备份动作，
 * 与页面上「配置项用 system.settings、备份的生成删除用 system.backups」这条分界一致。
 */
export const SETTING_GROUP_PERMISSIONS: Record<SettingGroup, AdminPermission> = {
  site: 'site.settings',
  email: 'email.settings',
  security: 'security.settings',
  rateLimit: 'security.settings',
  network: 'security.settings',
  imageBed: 'system.settings',
  donation: 'system.settings',
  maintenance: 'system.settings',
  release: 'releases.manage',
  aiChat: 'ai.settings',
  aiTranslate: 'ai.settings'
}

/** 修改某个配置键所需的权限；未知键返回 null，交给写入侧按「不可配置项」拒掉。 */
export function settingPermissionOf(key: string): AdminPermission | null {
  const definition = definitionMap.get(key)
  // 配置定义。
  return definition ? SETTING_GROUP_PERMISSIONS[definition.group] : null
}

/** 库内覆盖值。启动时载入一次，之后每次写入同步刷新。 */
const overrides = new Map<string, string>()

/**
 * 破窗开关：设为 true 时完全忽略库内覆盖，一切按环境变量走。
 *
 * 后台把限流或跨域配坏到自己都进不去时，这是不动数据库就能恢复的唯一出路。
 * 库内状态坏了还能靠环境变量绕回来，这条通道不依赖任何库内的行。
 */
function isDbOverrideDisabled(): boolean {
  return String(process.env.SYSTEM_SETTINGS_DISABLED || '').trim().toLowerCase() === 'true'
}

/** 取环境变量里的值，按 envKeys 顺序取第一个非空的。 */
function readEnvValue(definition: SettingDefinition): string {
  for (const envKey of definition.envKeys) {
    const value = String(process.env[envKey] || '').trim()
    // 该环境变量的值。
    if (value) return value
  }
  return ''
}

/** 配置值的来源。 */
export type SettingSource = 'db' | 'env' | 'default'

/** 解析一个配置项，同时给出它是从哪一层来的。 */
export function resolveSetting(key: string): { value: string; source: SettingSource } {
  const definition = definitionMap.get(key)
  // 配置定义。
  if (!definition) return { value: '', source: 'default' }

  if (!isDbOverrideDisabled() && overrides.has(key)) {
    return { value: overrides.get(key) as string, source: 'db' }
  }
  const envValue = readEnvValue(definition)
  // 环境变量里的值。
  if (envValue) return { value: envValue, source: 'env' }
  return { value: definition.fallback, source: 'default' }
}

/** 读字符串配置。 */
export function getSettingString(key: string): string {
  return resolveSetting(key).value.trim()
}

/** 读取官网公开配置，不返回后台密钥或管理配置。 */
export function readSitePublicSettings(): SitePublicSettings {
  const settings = {} as SitePublicSettings
  // 官网配置快照。
  for (const key of SITE_PUBLIC_KEYS) settings[key] = getSettingString(key)
  return settings
}

/**
 * 读数值配置，并按定义里的区间钳位。
 *
 * 读取时也钳一次而不是只在写入时钳：环境变量这条路不经过写入校验，
 * 有人在 .env 里写了 AUTH_RATE_LIMIT_MAX=0 时不能让登录接口直接瘫掉。
 */
export function getSettingNumber(key: string): number {
  const definition = definitionMap.get(key)
  // 配置定义。
  const parsed = Number(resolveSetting(key).value)
  // 解析后的数值。
  const fallback = Number(definition?.fallback || 0)
  // 兜底值。
  let value = Number.isFinite(parsed) ? parsed : fallback
  if (definition?.min !== undefined) value = Math.max(definition.min, value)
  if (definition?.max !== undefined) value = Math.min(definition.max, value)
  return Math.floor(value)
}

/** 读布尔配置。只有字面量 'true' 算真，与改造前各处的判断口径一致。 */
export function getSettingBoolean(key: string): boolean {
  return resolveSetting(key).value.trim().toLowerCase() === 'true'
}

/** 读逗号分隔的列表配置，去空白、去尾斜杠、丢掉空项。 */
export function getSettingList(key: string): string[] {
  return resolveSetting(key).value
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean)
}

type SettingRow = {
  setting_key: string
  setting_value: string | null
}

/**
 * 从库里载入覆盖值。必须在 ensureSchema 之后、开始服务之前调用。
 *
 * 只收录 definitionMap 里认识的键：删掉某个配置项后，库里那条历史行不应该继续留在内存里。
 */
export async function loadSystemSettings(db: DbClient): Promise<number> {
  const rows = await db.query<SettingRow>('SELECT setting_key, setting_value FROM system_settings')
  // 库内全部覆盖行。
  overrides.clear()
  for (const row of rows) {
    if (!definitionMap.has(row.setting_key)) continue
    overrides.set(row.setting_key, String(row.setting_value ?? ''))
  }
  return overrides.size
}

/** 校验并规范化一个待写入的值；返回错误信息表示不通过。 */
function normalizeValue(definition: SettingDefinition, raw: string): { value: string } | { error: string } {
  const trimmed = String(raw ?? '').trim()
  // 去空白后的值。

  if (definition.type === 'number') {
    if (!trimmed) return { error: `${definition.label} 不能为空` }
    const parsed = Number(trimmed)
    // 解析后的数值。
    if (!Number.isFinite(parsed)) return { error: `${definition.label} 必须是数字` }
    if (definition.min !== undefined && parsed < definition.min) {
      return { error: `${definition.label} 不能小于 ${definition.min}` }
    }
    if (definition.max !== undefined && parsed > definition.max) {
      return { error: `${definition.label} 不能大于 ${definition.max}` }
    }
    return { value: String(Math.floor(parsed)) }
  }

  if (definition.type === 'boolean') {
    const lowered = trimmed.toLowerCase()
    // 归一化后的布尔字面量。
    if (lowered !== 'true' && lowered !== 'false') return { error: `${definition.label} 只能是 true 或 false` }
    return { value: lowered }
  }

  if (definition.type === 'select') {
    const allowed = (definition.options || []).map((option) => option.value)
    // 允许的候选值。
    if (!allowed.includes(trimmed)) return { error: `${definition.label} 取值不合法` }
    return { value: trimmed }
  }

  if (definition.type === 'list') {
    // 存的时候就归一化成「逗号 + 空格」分隔，库里的值与界面上看到的一致。
    return { value: getListItems(trimmed).join(', ') }
  }

  if (definition.type === 'image') {
    // 空 = 撤掉这张图，是正常操作，不能当校验失败。
    if (!trimmed) return { value: '' }
    // 只收外链。前端上传走图床接口，拿回 URL 再存到这里；
    // 放行 data: 的话一张收款码就是几十 KB base64，撞上下面那条 500 字上限只会得到一句莫名其妙的「长度超限」。
    if (!/^https?:\/\/\S+$/i.test(trimmed)) {
      return { error: `${definition.label} 必须是 http/https 图片地址，请用上传按钮而不是直接粘贴图片` }
    }
    if (trimmed.length > 500) return { error: `${definition.label} 的地址长度不能超过 500 个字符` }
    return { value: trimmed }
  }

  if (trimmed.length > 500) return { error: `${definition.label} 长度不能超过 500 个字符` }
  return { value: trimmed }
}

/** 拆分逗号分隔串。与 getSettingList 同一套规则。 */
function getListItems(raw: string): string[] {
  return raw.split(',').map((item) => item.trim().replace(/\/+$/, '')).filter(Boolean)
}

/**
 * 写入配置覆盖。
 *
 * patch 的语义：
 * - 字符串 → 设为该值（写入 system_settings）
 * - null   → 删除覆盖，该项回落到环境变量
 * - 不出现 → 保持不变
 *
 * 返回实际发生变化的键，供调用方写审计日志——只记键名不记值，
 * 免得 SMTP 密码顺着日志流到「操作日志」页上。
 */
export async function saveSystemSettings(
  db: DbClient,
  patch: Record<string, string | null>,
  adminId: number
): Promise<{ changed: string[] } | { error: string }> {
  const writes: { key: string; value: string }[] = []
  // 待写入项。
  const removals: string[] = []
  // 待删除项。

  for (const [key, raw] of Object.entries(patch)) {
    const definition = definitionMap.get(key)
    // 配置定义。
    if (!definition) return { error: `未知的配置项：${key}` }

    if (raw === null) {
      removals.push(key)
      continue
    }
    const normalized = normalizeValue(definition, raw)
    // 校验结果。
    if ('error' in normalized) return { error: normalized.error }
    writes.push({ key, value: normalized.value })
  }

  const changed: string[] = []
  // 实际变化的键。

  for (const item of writes) {
    if (overrides.get(item.key) === item.value) continue
    await upsert(
      db,
      'system_settings',
      { setting_key: item.key, setting_value: item.value, updated_by: adminId },
      { conflicts: [['setting_key']], update: ['setting_value', 'updated_by'] }
    )
    overrides.set(item.key, item.value)
    changed.push(item.key)
  }

  for (const key of removals) {
    if (!overrides.has(key)) continue
    await db.exec('DELETE FROM system_settings WHERE setting_key = ?', [key])
    overrides.delete(key)
    changed.push(key)
  }

  return { changed }
}

/** 某一项当前是否有库内覆盖（用于界面上标注来源与「恢复为环境变量」是否可点）。 */
export function hasDbOverride(key: string): boolean {
  return !isDbOverrideDisabled() && overrides.has(key)
}

/** 环境变量里是否配了这一项——决定删除覆盖后会落到哪一层。 */
export function hasEnvValue(key: string): boolean {
  const definition = definitionMap.get(key)
  // 配置定义。
  return definition ? Boolean(readEnvValue(definition)) : false
}

/**
 * 这一项是否仅创始人可读可写（见 SettingDefinition.founderOnly）。
 *
 * 未知键按 false 算：它压根不在 SETTING_DEFINITIONS 里，saveSystemSettings 会先把它当
 * 「不可配置项」拒掉，这里再判一次只会让错误提示变成误导人的「仅限创始人」。
 */
export function isFounderOnlySetting(key: string): boolean {
  return Boolean(definitionMap.get(key)?.founderOnly)
}

/** 库内覆盖是否被 SYSTEM_SETTINGS_DISABLED 整体停用。界面上要说明白，否则「改了不生效」无从查起。 */
export function isSettingsOverrideDisabled(): boolean {
  return isDbOverrideDisabled()
}
