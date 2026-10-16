/** 用户角色。与服务端 UserRole 保持一致。 */
export type UserRole = 'user' | 'developer' | 'admin' | 'founder'

/** 后台细粒度权限键。 */
export type AdminPermission =
  | 'dashboard.view'
  | 'users.view'
  | 'users.manage'
  | 'users.status'
  | 'users.roles'
  | 'users.delete'
  | 'users.export'
  | 'developer-applications.view'
  | 'developer-applications.review'
  | 'plugins.view'
  | 'plugins.review'
  | 'plugins.publish'
  | 'plugins.operate'
  | 'plugins.official'
  | 'plugins.delete'
  | 'developer-guide.manage'
  | 'feedback.view'
  | 'feedback.reply'
  | 'feedback.delete'
  | 'logs.view'
  | 'logs.clear'
  | 'system.view'
  | 'site.settings'
  | 'email.settings'
  | 'security.settings'
  | 'system.settings'
  | 'system.backups'
  | 'releases.manage'
  | 'ai.settings'
  | 'permissions.manage'

/** 服务端返回的用户资料（toUserProfile 的形状）。 */
export type UserProfile = {
  id: number
  username: string
  nickname: string
  email: string | null
  avatar: string | null
  status: number
  role: UserRole
  /** 系统创始人：全库唯一的最高权限，不可被改角色或禁用。 */
  isFounder: boolean
  /** 实际生效的管理员身份，仅由 founder / admin 角色获得。 */
  isAdmin: boolean
  /** 实际生效的开发者权限（管理员天然含开发者）。 */
  isDeveloper: boolean
  /** 能否授予 / 回收管理员：只有创始人可以，普通管理员不行。 */
  canManageAdmins: boolean
  /** 当前账号实际生效的后台权限。 */
  adminPermissions: AdminPermission[]
  lastLoginTime: string | null
  /** AI 每日次数：null 不额外限制（改由各模型自己的次数说话），-1 不限量，>=0 是这个账号自己的上限。 */
  aiChatDailyLimit?: number | null
  /** 翻译每日次数：与 AI 每日次数同口径，但另一笔账——两者互不占用。 */
  aiTranslateDailyLimit?: number | null
  /** 注册时间。用于概览的新增用户趋势；老库里可能为空，聚合时要跳过。 */
  createdAt: string | null
}

/** 插件开发者申请状态。 */
export type DeveloperApplicationStatus = 'pending' | 'approved' | 'rejected'

/** 插件开发者申请的联系方式类型。 */
export type DeveloperApplicationContactType = 'qq' | 'wechat' | 'phone'

/** 后台审核列表里的一条插件开发者申请。 */
export type DeveloperApplication = {
  id: number
  userId: number
  plan: string
  contactType: DeveloperApplicationContactType
  contact: string
  status: DeveloperApplicationStatus
  reviewNote: string | null
  reviewedBy: number | null
  reviewedByName: string | null
  reviewedAt: string | null
  createdAt: string
  username: string
  nickname: string
  email: string | null
  avatar: string | null
  /** 申请人当前角色，用于识别已经是插件开发者的历史申请。 */
  userRole: UserRole
  /** 该申请人累计提交次数，大于 1 说明前面被驳回过。 */
  attempts: number
}

/** 开发者申请列表响应。 */
export type DeveloperApplicationsResponse = {
  items: DeveloperApplication[]
  counts: Record<DeveloperApplicationStatus, number>
  /** 当前账号能否执行通过 / 驳回。只有查看权限时列表只读。 */
  canReview: boolean
}

/** 单条申请的审核结果。 */
export type DeveloperApplicationReviewResult = {
  application: DeveloperApplication
  /** 本次是否实际把申请人提升为插件开发者。 */
  promoted: boolean
}

/** 意见反馈类型。 */
export type FeedbackType = 'suggestion' | 'bug' | 'experience' | 'other'

/** 意见反馈状态。pending 与 replied 之间可反复流转，resolved / closed 是终态。 */
export type FeedbackStatus = 'pending' | 'replied' | 'resolved' | 'closed'

/** 反馈对话里的一条回复。 */
export type FeedbackReply = {
  id: number
  feedbackId: number
  authorId: number | null
  /** 作者昵称；官方回复统一是「官方团队」，不暴露具体管理员账号。 */
  authorName: string
  authorAvatar: string | null
  /** 是否官方回复，决定气泡靠哪边。 */
  isStaff: boolean
  content: string
  attachments: string[]
  createdAt: string
}

/** 后台列表里的一条反馈，含提交人资料与环境信息。 */
export type FeedbackItem = {
  id: number
  userId: number
  type: FeedbackType
  title: string
  content: string
  attachments: string[]
  /** 提交时客户端上报的版本、平台与架构，排查问题用。 */
  appVersion: string
  platform: string
  arch: string
  status: FeedbackStatus
  /** 提交人那边有没有未读的官方回复。 */
  userUnread: boolean
  /** 后台有没有未读的用户发言，列表上打点用。 */
  adminUnread: boolean
  replyCount: number
  lastReplyAt: string | null
  createdAt: string
  updatedAt: string
  username: string
  nickname: string
  email: string | null
  avatar: string | null
  userRole: UserRole
}

/** 后台反馈详情：列表项 + 完整对话。 */
export type FeedbackDetail = FeedbackItem & {
  replies: FeedbackReply[]
}

/** 后台反馈列表响应。counts 是不受筛选影响的分状态总数，用于筛选器上的角标。 */
export type FeedbackListResponse = {
  items: FeedbackItem[]
  total: number
  counts: Record<FeedbackStatus, number>
  /** 当前账号能否回复与改状态。只有查看权限时抽屉只读。 */
  canReply: boolean
  canDelete: boolean
}

/** 后台反馈详情、回复与改状态的统一响应。 */
export type FeedbackDetailResponse = {
  item: FeedbackDetail
  canReply: boolean
  canDelete: boolean
}

/** SQLite 管理接口中的二进制字段值。 */
export type SqliteAdminBlob = {
  kind: 'blob'
  base64: string
  size: number
}

/** SQLite 管理接口可读写的单元格值。 */
export type SqliteAdminValue = string | number | null | SqliteAdminBlob

/** SQLite 业务表摘要。 */
export type SqliteAdminTableSummary = {
  name: string
  comment: string
  rowCount: number
  editable: boolean
}

/** SQLite 数据表列表响应。 */
export type SqliteAdminTables = {
  database: string
  tables: SqliteAdminTableSummary[]
}

/** SQLite 字段结构。 */
export type SqliteAdminColumn = {
  name: string
  physicalType: string
  affinity: 'INTEGER' | 'REAL' | 'TEXT' | 'BLOB' | 'NUMERIC'
  logicalType: string | null
  nullable: boolean
  primaryKey: boolean
  primaryOrder: number
  autoIncrement: boolean
  defaultValue: string | null
  hidden: boolean
  sensitive: boolean
  comment: string
}

/** SQLite 完整数据表结构。 */
export type SqliteAdminTable = {
  name: string
  comment: string
  sql: string
  columns: SqliteAdminColumn[]
  primaryKeys: string[]
  editable: boolean
}

/** SQLite 单行数据与稳定主键。 */
export type SqliteAdminRow = {
  key: Record<string, SqliteAdminValue>
  values: Record<string, SqliteAdminValue>
}

/** SQLite 分页数据响应。 */
export type SqliteAdminRows = {
  table: SqliteAdminTable
  rows: SqliteAdminRow[]
  total: number
  limit: number
  offset: number
  sortBy: string
  sortOrder: 'asc' | 'desc'
}

/**
 * 回收站里的账号（GET /api/admin/users/deleted）。
 *
 * 不复用 UserProfile：这些账号不在请求快照里，服务端拿不到 isFounder / canManageAdmins
 * 那几个要算的权限位，硬凑一份反而会让人以为可以照常操作。这里只给回收站列表要显示的字段。
 */
export type DeletedUser = {
  id: number
  username: string
  nickname: string
  email: string
  role: string
  createdAt: string
  lastLoginTime: string
  deletedAt: string
}

/** 批量启停的结果：跳过的账号带上原因，前端原样展示。 */
export type BatchStatusResult = {
  changed: string[]
  skipped: string[]
}

/** 插件生命周期状态。 */
export type PluginStatus = 'draft' | 'submitted' | 'published' | 'rejected'

/** 开发者插件记录（DevStorePluginRecord 里后台用得到的字段）。 */
export type DevPlugin = {
  id: string
  code: string
  name: string
  description: string
  author: string
  authorUserId: number
  version: string
  publishedVersion?: string
  category: string
  icon: string
  entryUrl?: string
  homepage?: string
  permissions?: string[]
  tags?: string[]
  downloadCount?: number
  /** 内置标记：代码随客户端交付，不存在远程入口与审核发布动作。 */
  builtin?: boolean
  /** 插件运行时类型。 */
  runtime: 'vue' | 'builtin'
  /** 平台推荐：仅已发布的官方插件可由后台开启。 */
  featured?: boolean
  /** 官方标记：由平台发布或认证；是否随客户端内置由 builtin 单独决定。 */
  official?: boolean
  /** 版本更新记录（新→旧）。详情抽屉里只读展示。 */
  changelog?: { version: string; date?: string; notes: string }[]
  status: PluginStatus
  reviewNote?: string
  createdAt: string
  updatedAt: string
  publishedAt?: string
}

/** 操作日志（审计流水）。username 由服务端按 userId 关联出来。 */
export type OperationLog = {
  id: number
  userId: number
  username: string
  type: string
  target: string
  detail: string
  /** 发起该操作的来源 IP。这一列是后加的，历史日志为空串。 */
  ip: string
  createdAt: string
}

/**
 * 登录日志。
 *
 * userId 可空：登录失败时那个账号可能压根不存在，username 存的是输入的原值，
 * 撞库才查得出来是谁在试哪些名字。
 */
export type LoginLog = {
  id: number
  userId: number | null
  username: string
  /** 1 成功，0 失败。 */
  status: number
  /** 失败原因，成功时为空串。 */
  reason: string
  ip: string
  userAgent: string
  createdAt: string
}

/** 分页信封：审计类接口统一返回总数 + 当前页。 */
export type Paged<T> = {
  total: number
  items: T[]
}

/** 概览聚合接口返回的插件摘要。 */
export type DashboardPlugin = {
  code: string
  name: string
  icon: string
  version: string
  author: string
  status: PluginStatus
  downloadCount: number
  featured: boolean
  official: boolean
  updatedAt: string
}

/** 不暴露用户与插件明细的概览聚合数据。 */
export type DashboardData = {
  stats: { users: number; admins: number; developers: number; pending: number; published: number; pendingFeedback: number }
  userTrend: { days: string[]; values: number[]; undated: number; total: number }
  pendingQueue: DashboardPlugin[]
  topDownloads: DashboardPlugin[]
}

/** 权限配置页展示的单个权限定义。 */
export type AdminPermissionDefinition = {
  key: AdminPermission
  group: string
  label: string
  description: string
}

/** 权限配置页展示的管理员授权摘要。 */
export type PermissionAdministrator = {
  id: number
  username: string
  nickname: string
  role: Extract<UserRole, 'admin' | 'founder'>
  permissions: AdminPermission[]
  usesDefault: boolean
  isFounder: boolean
}

/** 权限配置接口响应。 */
export type PermissionsConfig = {
  definitions: AdminPermissionDefinition[]
  defaultPermissions: AdminPermission[]
  administrators: PermissionAdministrator[]
}

/** 开发者插件开发指南。 */
export type DeveloperGuide = {
  content: string
  updatedAt: string | null
  updatedBy: string | null
  canEdit: boolean
}

/** 操作日志接口响应：额外带上全量类型清单，供筛选器渲染。 */
export type LogsResponse = Paged<OperationLog> & {
  types: string[]
}

/** 登录日志接口响应：额外带上近 24 小时失败次数，页头做安全提示。 */
export type LoginLogsResponse = Paged<LoginLog> & {
  recentFailures: number
}

/** 客户端日志上报列表项。 */
export type ClientLogReportSummary = {
  id: number
  userId: number | null
  username: string
  appVersion: string
  platform: string
  arch: string
  logCount: number
  ip: string
  userAgent: string
  createdAt: string
}

/** 客户端日志上报详情。 */
export type ClientLogReportDetail = ClientLogReportSummary & {
  logs: { id: number; type: string; target: string; detail: string; createdAt: string }[]
}

/** 客户端日志上报列表响应。 */
export type ClientLogReportsResponse = Paged<ClientLogReportSummary>

/** 配置项的值类型，决定用哪种控件渲染。与服务端 settings.ts 的 SettingType 一一对应。 */
export type SettingType = 'string' | 'number' | 'boolean' | 'select' | 'list' | 'image'

/** 配置分组，页面按此分区。maintenance 归到备份 tab 而不是配置 tab。 */
/** 商店分类（后台「插件分类」页维护）。 */
export type PluginCategory = {
  id: number
  name: string
  /** 展示顺序，越小越靠前；客户端那排筛选 pill 就按它排。 */
  sortOrder: number
  /** 当前有多少个插件挂在这个分类下（删除前会拿它拦一道）。 */
  pluginCount: number
  createdAt: string
  updatedAt: string
}

export type SettingGroup = 'email' | 'imageBed' | 'rateLimit' | 'security' | 'network' | 'donation' | 'release' | 'maintenance' | 'site' | 'aiChat' | 'aiTranslate'

/** 配置值的来源：库里配的 / 环境变量 / 兜底默认值。 */
export type SettingSource = 'db' | 'env' | 'default'

/** 一个可在后台修改的配置项。 */
export type SettingItem = {
  key: string
  group: SettingGroup
  label: string
  type: SettingType
  /** 密钥项：value 恒为空串，只能看 configured。 */
  secret: boolean
  /**
   * 仅创始人可读可写（打赏收款码）。
   *
   * 非创始人拿到的 items 里压根没有这些项——服务端整项不返回，不是返回了让前端藏。
   * 所以这个字段在界面上只有一个用途：给创始人标一句「这几项别人看不见」。
   */
  founderOnly: boolean
  value: string
  /** 当前是否有生效值（含环境变量与默认值）。 */
  configured: boolean
  source: SettingSource
  /** 是否有库内覆盖，决定「恢复为环境变量」能不能点。 */
  dbConfigured: boolean
  /** 环境变量里配没配，决定删掉覆盖后会落到 env 还是 default。 */
  envConfigured: boolean
  /** 对应的环境变量名，界面上标出来便于对照 .env。 */
  envKeys: string[]
  fallback: string
  hint: string
  placeholder: string
  options: { value: string; label: string }[] | null
  min: number | null
  max: number | null
}

/**
 * 系统信息与配置（GET /api/admin/system）。
 *
 * runtime / database / security 是只读快照；settings 是可改项，
 * 优先级为「后台配的 → 环境变量 → 兜底默认值」，每项自带 source 标明当前从哪来。
 * 密钥类一律只有布尔位（jwtSecretWeak / secret 项的 configured），原值不出服务端进程。
 */
export type SystemInfo = {
  runtime: {
    nodeEnv: string
    nodeVersion: string
    platform: string
    port: number
    uptimeSeconds: number
    startedAt: string
    /** 常驻内存，MB。 */
    memoryMb: number
  }
  database: {
    connected: boolean
    /** 驱动与库文件位置，不含口令。 */
    target: string
    /** 探活失败原因；连得上是空串。 */
    pingError: string
    counts: {
      users: number
      plugins: number
      /** 仅快照内的条数（服务端只装最近 500 条），不是全库日志总量。 */
      logsInSnapshot: number
    }
  }
  email: {
    /** SMTP 主机 / 账号 / 密码三项是否齐全，口径与发信路径一致。 */
    configured: boolean
  }
  security: {
    /** JWT 密钥是否仍是默认值或未配置。为真必须整改，否则令牌可被伪造。 */
    jwtSecretWeak: boolean
    founderSeedEnabled: boolean
    /** 刻意只认环境变量、后台不可改的键。 */
    envOnlyKeys: string[]
  }
  settings: {
    /** SYSTEM_SETTINGS_DISABLED 打开时，库内覆盖整体失效，页面要显著提示。 */
    overrideDisabled: boolean
    items: SettingItem[]
  }
}

/** 保存配置的响应：回全量最新项，页面直接替换本地状态，不必再拉一次。 */
export type SaveSettingsResult = {
  /** 实际发生变化的键名。 */
  changed: string[]
  overrideDisabled: boolean
  items: SettingItem[]
}

/** 运营属性补丁：只传要改的项，未传的服务端保持原值。 */
export type StorePluginCuration = {
  category?: string
  featured?: boolean
  official?: boolean
}

/** 一个数据库备份文件。 */
export type BackupFile = {
  name: string
  sizeBytes: number
  createdAt: string
  /** `full` = 库 + 插件包的完整包；`db` = 改造前只备库的单文件。 */
  kind: 'full' | 'db'
}

/** 已暂存、待下次重启生效的还原任务。 */
export type PendingRestore = {
  /** 原始备份文件名。 */
  sourceName: string
  kind: BackupFile['kind']
  sizeBytes: number
  requestedAt: string
  requestedBy: { id: number; username: string }
}

/**
 * 备份区块（GET /api/admin/system/backups）。
 *
 * canDownload / canRestore 由服务端逐个账号算：普通管理员能进这一页、能触发备份，
 * 但下载与还原都只放创始人——整库副本含全部用户的密码哈希，还原更是把整个库连同
 * 「谁是管理员」一起换掉，权限口径与「授予管理员」不是一回事。
 */
export type BackupsInfo = {
  /** 备份落盘目录的绝对路径，页面上标出来便于从宿主机取走。 */
  dir: string
  /** 自动保留份数，超出的在新建备份时按时间删掉最旧的。 */
  retention: number
  canDownload: boolean
  canRestore: boolean
  /** 已暂存、尚未生效的还原；没有则为 null。 */
  pendingRestore: PendingRestore | null
  items: BackupFile[]
}

/** 新建备份的响应：在列表之外多带一份刚生成的文件与被清理掉的旧文件名。 */
export type CreateBackupResult = BackupsInfo & {
  created: BackupFile
  pruned: string[]
}

/** 后台与桌面客户端共用的应用版本发布信息。 */
export type AppRelease = {
  id: number
  version: string
  notes: string
  platform: 'win32' | 'darwin' | 'linux'
  arch: 'x64' | 'arm64'
  fileName: string
  sizeBytes: number
  sha256: string
  /** 安装包的出身：local 是后台上传的，github 是从私有仓库 Release 下载来的。两种都存在服务器上。 */
  source: 'local' | 'github'
  status: 'draft' | 'published'
  isLatest: boolean
  /** 安装包不在服务器上（历史版本被清理、或早先只登记过直链的老记录）时为 null。 */
  downloadUrl: string | null
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

/** 创建版本草稿后返回的安装包上传地址。 */
export type AppReleaseDraft = AppRelease & {
  uploadUrl: string
}

/** 清除非最新版本安装包后的结果。 */
export type PruneAppReleasesResult = {
  count: number
  releases: Array<{ id: number; version: string; platform: string; arch: string }>
}

/** GitHub Release 上的一个资产及其可导入判定。 */
export type GithubReleaseAsset = {
  id: number
  name: string
  sizeBytes: number
  updatedAt: string
  /** 文件名能解析出版本与平台架构才可导入，辅助脚本之类的置灰。 */
  importable: boolean
  version: string
  platform: string
  arch: string
  /** 不可导入的原因，可导入时为空串。 */
  reason: string
}

/** 一个 GitHub Release 的概要与资产列表（GET /api/admin/app-releases/github/assets）。 */
export type GithubReleaseSummary = {
  repo: string
  tag: string
  name: string
  notes: string
  /** 预发布：CI 的自测构建也挂在 Release 上，导入前要看清这一项。 */
  prerelease: boolean
  draft: boolean
  publishedAt: string
  assets: GithubReleaseAsset[]
}

/** 导入完成后的发布记录，额外带上校验与清理情况。 */
export type ImportedAppRelease = AppRelease & {
  /** 服务器算出的哈希是否与 GitHub 记录的摘要核对过（GitHub 没给摘要时为 false）。 */
  digestMatched: boolean
  /** 本次导入顺带清掉安装包的历史版本。 */
  prunedReleases: { id: number; version: string }[]
  tag: string
  prerelease: boolean
}

/**
 * 后台登录滑块验证码的题面（GET /api/admin/auth/captcha）。
 *
 * 缺口的横坐标不在里面，那是答案，只存在服务端。pieceY 必须给：前端要靠它
 * 把拼图块摆到与缺口同一行，只留横向一个自由度。
 */
export type LoginCaptcha = {
  /** 关掉验证码时只回这一项，其余字段都不带。 */
  enabled: boolean
  id?: string
  /** 挖了缺口的底图，data URL。 */
  background?: string
  /** 抠出来的拼图块，data URL，带 alpha。 */
  piece?: string
  /** 底图的像素宽高。前端按容器宽度等比缩放，提交前要按缩放比折算回来。 */
  width?: number
  height?: number
  /** 拼图块精灵图的边长。 */
  pieceSize?: number
  pieceY?: number
  expiresIn?: number
}

/** 判题通过后拿到的一次性通行票（POST /api/admin/auth/captcha/verify）。 */
export type LoginCaptchaTicket = {
  token: string
  expiresIn: number
}
