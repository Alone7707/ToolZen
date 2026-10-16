import type { DbClient } from './types'
import { SQLITE_NOW, quoteIdentifier } from './sql'
import { addColumn, describeColumns, ensureIndex } from './introspect'

/**
 * 表结构的声明式定义。
 *
 * 建表 DDL 由这一份定义渲染，避免手写 DDL 各自漂移；
 * 后台管理与备份还原也复用这份元数据来遍历表和列。
 */

/** 列的语义类型，渲染时再映射到物理类型。 */
export type ColumnKind = 'pk' | 'bigint' | 'int' | 'tinyint' | 'varchar' | 'text' | 'mediumtext' | 'decimal' | 'datetime'

/** 列定义。 */
export type ColumnDefinition = {
  name: string
  kind: ColumnKind
  /** varchar 长度；SQLite 不区分长度，仅作文档用途。 */
  length?: number
  /** 是否可空，默认 false。pk 列恒为非空。 */
  nullable?: boolean
  /** 字面量默认值。 */
  default?: string | number
  /** 默认值取当前时间。 */
  defaultNow?: boolean
  /** 更新行时自动刷新为当前时间（显式赋值时不覆盖），由触发器实现。 */
  onUpdateNow?: boolean
  /** 非自增主键列（如 store_plugins.id、email_verifications.email）。 */
  primary?: boolean
  /** 列注释，仅作文档用途。 */
  comment?: string
}

/** 索引定义。 */
export type IndexDefinition = {
  name: string
  columns: string[]
  unique?: boolean
}

/** 表定义。 */
export type TableDefinition = {
  name: string
  comment: string
  columns: ColumnDefinition[]
  indexes?: IndexDefinition[]
}

/** 物理类型映射。 */
function renderColumnType(column: ColumnDefinition): string {
  switch (column.kind) {
    case 'pk':
    case 'bigint':
    case 'int':
    case 'tinyint':
      return 'INTEGER'
    case 'decimal':
      return 'REAL'
    default:
      // SQLite 只有 TEXT 一种字符串类型，时间统一按 ISO-8601 字符串存。
      return 'TEXT'
  }
}

/** 默认值字面量。 */
function renderDefaultLiteral(value: string | number): string {
  return typeof value === 'number' ? String(value) : `'${String(value).replace(/'/g, "''")}'`
}

/** 渲染单列定义（不含表级约束）。 */
export function renderColumn(column: ColumnDefinition): string {
  const parts: string[] = [quoteIdentifier(column.name), renderColumnType(column)]
  // 列定义片段。

  if (column.kind === 'pk') {
    // AUTOINCREMENT 只能内联在 INTEGER PRIMARY KEY 上，不能放进表级 PRIMARY KEY 子句。
    parts.push('PRIMARY KEY AUTOINCREMENT')
    return parts.join(' ')
  }

  parts.push(column.nullable ? 'NULL' : 'NOT NULL')
  if (column.defaultNow) {
    parts.push(`DEFAULT (${SQLITE_NOW})`)
  } else if (column.default !== undefined) {
    parts.push(`DEFAULT ${renderDefaultLiteral(column.default)}`)
  }
  // SQLite 没有列级 ON UPDATE，用 AFTER UPDATE 触发器等价实现，见 renderUpdatedAtTrigger。
  return parts.join(' ')
}

/** 渲染建表语句。 */
export function renderCreateTable(table: TableDefinition): string {
  const lines = table.columns.map((column) => '  ' + renderColumn(column))
  // 列定义行。
  const autoPrimary = table.columns.find((column) => column.kind === 'pk')
  // 自增主键列。
  const explicitPrimary = table.columns.filter((column) => column.primary).map((column) => column.name)
  // 非自增主键列。

  // SQLite 的索引整库同名唯一，统一放到建表之后由 ensureIndex 带表名前缀创建。
  if (!autoPrimary && explicitPrimary.length) {
    lines.push(`  PRIMARY KEY (${explicitPrimary.map(quoteIdentifier).join(', ')})`)
  }
  return `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(table.name)} (\n${lines.join(',\n')}\n)`
}

/**
 * 等价于 ON UPDATE CURRENT_TIMESTAMP 的触发器。
 * WHEN 条件保证「显式写了新值」时不被触发器覆盖；
 * 触发器内部的 UPDATE 不会递归（SQLite 默认关闭 recursive_triggers，且 WHEN 第二次为假）。
 */
export function renderUpdatedAtTrigger(table: string, column: string): string {
  const triggerName = quoteIdentifier(`trg_${table}_${column}`)
  // 触发器名。
  return `CREATE TRIGGER IF NOT EXISTS ${triggerName} AFTER UPDATE ON ${quoteIdentifier(table)}
FOR EACH ROW WHEN NEW.${quoteIdentifier(column)} IS OLD.${quoteIdentifier(column)}
BEGIN
  UPDATE ${quoteIdentifier(table)} SET ${quoteIdentifier(column)} = ${SQLITE_NOW} WHERE rowid = NEW.rowid;
END`
}

/** 用户表。 */
const usersTable: TableDefinition = {
  name: 'users',
  comment: '用户表',
  columns: [
    { name: 'id', kind: 'pk', comment: '用户ID' },
    { name: 'username', kind: 'varchar', length: 50, comment: '用户名' },
    { name: 'password', kind: 'varchar', length: 255, comment: '密码哈希' },
    { name: 'nickname', kind: 'varchar', length: 50, nullable: true, comment: '昵称' },
    { name: 'email', kind: 'varchar', length: 100, nullable: true, comment: '邮箱' },
    { name: 'avatar', kind: 'mediumtext', nullable: true, comment: '头像地址' },
    { name: 'status', kind: 'tinyint', default: 1, comment: '状态：1 正常，0 禁用' },
    { name: 'role', kind: 'varchar', length: 20, default: 'user', comment: '角色：founder 创始人（唯一），admin 管理员，developer 开发者，user 普通用户' },
    { name: 'admin_permissions_json', kind: 'text', nullable: true, comment: '管理员自定义权限JSON；为空时使用默认权限' },
    { name: 'last_login_time', kind: 'datetime', nullable: true, comment: '最后登录时间' },
    // 三态：NULL 不额外限制（改由各模型自己的次数说话），-1 不限量，>=0 是这个账号自己的每日上限。
    // 用 NULL 而不是 0 表示「没单独设过」，否则「设成 0 次」和「没设过」分不开。
    { name: 'ai_chat_daily_limit', kind: 'int', nullable: true, comment: '该账号每日平台AI次数：NULL不额外限制，-1不限量' },
    // 与 ai_chat_daily_limit 同口径的三态，单独一列而不是复用上面那个：
    // 对话与翻译是两笔账，给某人放开对话不该顺手也放开翻译（反之亦然）。
    { name: 'ai_translate_daily_limit', kind: 'int', nullable: true, comment: '该账号每日 AI翻译次数：NULL不额外限制，-1不限量' },
    // 软删除标记。有值即视为已删除：不出现在任何列表里，不能登录，手上的 token 立即失效。
    // 行本身不动，username 与 email 也照旧占着唯一索引——审计链里不能出现「改过的用户名」，
    // 邮箱又是找回凭据。代价是同名同邮箱要先去回收站恢复或彻底删除才能腾出来。
    { name: 'deleted_at', kind: 'datetime', nullable: true, comment: '软删除时间，为空表示未删除' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_username', columns: ['username'], unique: true },
    { name: 'uk_email', columns: ['email'], unique: true },
    { name: 'idx_deleted_at', columns: ['deleted_at'] }
  ]
}

/** 插件表。 */
const pluginsTable: TableDefinition = {
  name: 'plugins',
  comment: '插件表',
  columns: [
    { name: 'id', kind: 'pk', comment: '插件ID' },
    { name: 'user_id', kind: 'bigint', nullable: true, comment: '用户ID，为空表示内置插件' },
    { name: 'name', kind: 'varchar', length: 100, comment: '插件名称' },
    { name: 'code', kind: 'varchar', length: 100, comment: '插件编码' },
    { name: 'description', kind: 'varchar', length: 500, nullable: true, comment: '插件描述' },
    { name: 'keywords', kind: 'text', nullable: true, comment: '关键词JSON' },
    { name: 'enabled', kind: 'tinyint', default: 1, comment: '是否启用' },
    { name: 'plugin_type', kind: 'varchar', length: 50, nullable: true, default: 'builtin', comment: '插件类型：builtin 内置，local 本地，remote 远程' },
    { name: 'entry', kind: 'varchar', length: 255, nullable: true, comment: '入口地址' },
    { name: 'icon', kind: 'varchar', length: 500, nullable: true, comment: '图标地址' },
    { name: 'version', kind: 'varchar', length: 20, nullable: true, default: '1.0.0', comment: '版本号' },
    { name: 'author', kind: 'varchar', length: 100, nullable: true, comment: '作者' },
    { name: 'permissions_json', kind: 'text', nullable: true, comment: '权限声明JSON' },
    { name: 'config_json', kind: 'text', nullable: true, comment: '配置JSON' }
  ],
  indexes: [
    { name: 'uk_code', columns: ['code'], unique: true },
    { name: 'idx_user_id', columns: ['user_id'] }
  ]
}

/** 插件配置表。 */
const pluginSettingsTable: TableDefinition = {
  name: 'plugin_settings',
  comment: '插件配置表',
  columns: [
    { name: 'id', kind: 'pk', comment: '配置ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'plugin_id', kind: 'bigint', comment: '插件ID' },
    { name: 'setting_key', kind: 'varchar', length: 100, comment: '配置键' },
    { name: 'setting_value', kind: 'text', nullable: true, comment: '配置值' },
    { name: 'value_type', kind: 'varchar', length: 20, nullable: true, default: 'string', comment: '值类型' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_plugin_setting', columns: ['user_id', 'plugin_id', 'setting_key'], unique: true },
    { name: 'idx_user_plugin', columns: ['user_id', 'plugin_id'] }
  ]
}

/** 用户插件表。 */
const userPluginsTable: TableDefinition = {
  name: 'user_plugins',
  comment: '用户插件表',
  columns: [
    { name: 'id', kind: 'pk', comment: '用户插件ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'plugin_id', kind: 'bigint', comment: '插件ID' },
    { name: 'is_enabled', kind: 'tinyint', default: 1, comment: '是否启用' },
    { name: 'sort_order', kind: 'int', default: 0, comment: '排序' },
    { name: 'install_time', kind: 'datetime', defaultNow: true, comment: '安装时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_user_plugin', columns: ['user_id', 'plugin_id'], unique: true },
    { name: 'idx_user_id', columns: ['user_id'] },
    { name: 'idx_plugin_id', columns: ['plugin_id'] }
  ]
}

/** 操作日志表。 */
const operationLogsTable: TableDefinition = {
  name: 'operation_logs',
  comment: '操作日志表',
  columns: [
    { name: 'id', kind: 'pk', comment: '日志ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'log_type', kind: 'varchar', length: 50, comment: '日志类型' },
    { name: 'target', kind: 'varchar', length: 255, comment: '操作对象' },
    { name: 'detail', kind: 'varchar', length: 500, nullable: true, comment: '操作详情' },
    // 发起该操作的来源 IP。老库没有这一列，ensureColumns 会补上，历史行留空。
    { name: 'ip', kind: 'varchar', length: 512, nullable: true, comment: '来源IP地址链' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' }
  ],
  // created_at 上要有索引：后台按时间倒序翻页，保留期清理也按时间删。
  indexes: [
    { name: 'idx_user_id', columns: ['user_id'] },
    { name: 'idx_created_at', columns: ['created_at'] },
    { name: 'idx_log_type', columns: ['log_type'] }
  ]
}

/**
 * 登录日志表。
 *
 * 与 operation_logs 分开而不是复用它的一个 log_type：登录失败时压根没有登录成功的用户，
 * user_id 会是空，而 operation_logs.user_id 是非空带默认值 1 的——失败记录塞进去会全部挂在
 * 1 号账号名下，看起来像是创始人在反复登录失败。这张表的 user_id 可空，username 存用户
 * 输入的原值（哪怕这个账号不存在），撞库才查得出来是谁在试哪些名字。
 */
const loginLogsTable: TableDefinition = {
  name: 'login_logs',
  comment: '登录日志表',
  columns: [
    { name: 'id', kind: 'pk', comment: '日志ID' },
    { name: 'user_id', kind: 'bigint', nullable: true, comment: '用户ID，登录失败且账号不存在时为空' },
    { name: 'username', kind: 'varchar', length: 50, comment: '登录时输入的用户名原值' },
    { name: 'status', kind: 'tinyint', default: 0, comment: '结果：1 成功，0 失败' },
    { name: 'reason', kind: 'varchar', length: 100, nullable: true, comment: '失败原因，成功时为空' },
    { name: 'ip', kind: 'varchar', length: 512, nullable: true, comment: '来源IP地址链' },
    { name: 'user_agent', kind: 'varchar', length: 255, nullable: true, comment: '客户端 User-Agent，超长截断' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '发生时间' }
  ],
  indexes: [
    { name: 'idx_created_at', columns: ['created_at'] },
    { name: 'idx_username', columns: ['username'] },
    { name: 'idx_status', columns: ['status'] },
    { name: 'idx_user_id', columns: ['user_id'] }
  ]
}

/** 客户端日志上报表。 */
const clientLogReportsTable: TableDefinition = {
  name: 'client_log_reports',
  comment: '桌面端客户端日志上报表',
  columns: [
    { name: 'id', kind: 'pk', comment: '上报ID' },
    { name: 'user_id', kind: 'bigint', nullable: true, comment: '关联用户ID，登录页匿名上报时为空' },
    { name: 'username', kind: 'varchar', length: 50, nullable: true, comment: '用户名快照或登录页输入值' },
    { name: 'app_version', kind: 'varchar', length: 50, default: '', comment: '桌面端版本' },
    { name: 'platform', kind: 'varchar', length: 20, default: '', comment: '操作系统平台' },
    { name: 'arch', kind: 'varchar', length: 20, default: '', comment: 'CPU架构' },
    { name: 'log_count', kind: 'int', default: 0, comment: '日志条数' },
    { name: 'logs_json', kind: 'mediumtext', default: '[]', comment: '脱敏后的客户端日志JSON' },
    { name: 'ip', kind: 'varchar', length: 512, nullable: true, comment: '来源IP地址链' },
    { name: 'user_agent', kind: 'varchar', length: 255, nullable: true, comment: '客户端User-Agent' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '上报时间' }
  ],
  indexes: [
    { name: 'idx_client_log_user_created', columns: ['user_id', 'created_at'] },
    { name: 'idx_client_log_created', columns: ['created_at'] },
    { name: 'idx_client_log_ip_created', columns: ['ip', 'created_at'] }
  ]
}

/** AI 对话平台服务每日用量表。 */
const aiChatUsageTable: TableDefinition = {
  name: 'ai_chat_usage',
  comment: 'AI 对话平台服务用量表（按用户、日期、服务商与模型分别计数）',
  columns: [
    { name: 'id', kind: 'pk', comment: '用量记录ID' },
    { name: 'user_id', kind: 'bigint', comment: '关联用户ID' },
    // 用字符串日期而不是 datetime：这一列是「哪一天」的聚合维度，按自然日零点整点重置，
    // 直接存 YYYY-MM-DD 才能让唯一索引精确表达「一个用户一天一行」，不必在 SQL 里做时区换算。
    { name: 'usage_date', kind: 'varchar', length: 10, comment: '用量日期，服务器本地时区的 YYYY-MM-DD' },
    // 这两列是后加的：老记录没按模型拆分，一律是 0 与空串，代表「迁移前的汇总」。
    { name: 'provider_id', kind: 'int', default: 0, comment: '服务商ID；迁移前的老记录为 0' },
    { name: 'model_id', kind: 'varchar', length: 200, default: '', comment: '上游模型名；迁移前的老记录为空' },
    { name: 'count', kind: 'int', default: 0, comment: '当日该模型已用次数' },
    { name: 'last_ip', kind: 'varchar', length: 512, nullable: true, comment: '最后一次请求来源IP，用于异常排查' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '最后使用时间' }
  ],
  indexes: [
    { name: 'uk_ai_chat_usage_user_date_model', columns: ['user_id', 'usage_date', 'provider_id', 'model_id'], unique: true },
    { name: 'idx_ai_chat_usage_date', columns: ['usage_date'] }
  ]
}

/**
 * 插件 AI 调用每日用量表。
 *
 * 与 ai_chat_usage 刻意分成两张表：插件能循环调用，记进对话那张表等于让一个跑飞的插件
 * 把用户当天的对话额度吃光，用户打开内置对话只会以为客户端坏了。分开之后插件额度算错
 * 也影响不到内置对话。
 *
 * 不按模型分，只按「用户 × 自然日」汇总——按模型分会变成「每个模型各给一份额度」，
 * 成本不可控。唯一索引就只到 (user_id, usage_date)。
 */
const aiPluginUsageTable: TableDefinition = {
  name: 'ai_plugin_usage',
  comment: '插件 AI 调用每日用量表（按用户与日期汇总，不区分模型）',
  columns: [
    { name: 'id', kind: 'pk', comment: '用量记录ID' },
    { name: 'user_id', kind: 'bigint', comment: '关联用户ID' },
    // 与 ai_chat_usage 同口径：存 YYYY-MM-DD，让唯一索引精确表达「一个用户一天一行」，
    // 不必在 SQL 里做时区换算。
    { name: 'usage_date', kind: 'varchar', length: 10, comment: '用量日期，服务器本地时区的 YYYY-MM-DD' },
    { name: 'count', kind: 'int', default: 0, comment: '当日插件 AI 调用总次数（所有插件加起来）' },
    { name: 'last_ip', kind: 'varchar', length: 512, nullable: true, comment: '最后一次请求来源IP，用于异常排查' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '最后使用时间' }
  ],
  indexes: [
    { name: 'uk_ai_plugin_usage_user_date', columns: ['user_id', 'usage_date'], unique: true },
    { name: 'idx_ai_plugin_usage_date', columns: ['usage_date'] }
  ]
}

/**
 * AI 翻译每日用量表。
 *
 * 与 ai_plugin_usage 分开的理由同它当初与 ai_chat_usage 分开的理由：翻译是会被高频调用的
 * 独立功能，记进插件那张共用表里，翻译跑得多就把用户当天**其它插件**的 AI 次数吃掉了。
 * 分开之后，后台可以单独给某个账号放开翻译次数，而不必连带放开所有插件的额度。
 *
 * 只按「用户 × 自然日」汇总，不按模型分：翻译用哪个模型是后台定的，按模型分会变成
 * 「换一次模型就重置一份额度」，成本不可控。
 */
const aiTranslateUsageTable: TableDefinition = {
  name: 'ai_translate_usage',
  comment: 'AI 翻译每日用量表（按用户与日期汇总，不区分模型）',
  columns: [
    { name: 'id', kind: 'pk', comment: '用量记录ID' },
    { name: 'user_id', kind: 'bigint', comment: '关联用户ID' },
    // 与另两张用量表同口径：存 YYYY-MM-DD，让唯一索引精确表达「一个用户一天一行」，
    // 不必在 SQL 里做时区换算。
    { name: 'usage_date', kind: 'varchar', length: 10, comment: '用量日期，服务器本地时区的 YYYY-MM-DD' },
    { name: 'count', kind: 'int', default: 0, comment: '当日翻译调用次数' },
    { name: 'last_ip', kind: 'varchar', length: 512, nullable: true, comment: '最后一次请求来源IP，用于异常排查' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '最后使用时间' }
  ],
  indexes: [
    { name: 'uk_ai_translate_usage_user_date', columns: ['user_id', 'usage_date'], unique: true },
    { name: 'idx_ai_translate_usage_date', columns: ['usage_date'] }
  ]
}

/** 平台 AI 服务商表。 */
const aiChatProvidersTable: TableDefinition = {
  name: 'ai_chat_providers',
  comment: '平台 AI 服务商表（「AI 对话」插件背后代客户端调用的那些上游）',
  columns: [
    { name: 'id', kind: 'pk', comment: '服务商ID' },
    { name: 'name', kind: 'varchar', length: 100, default: '', comment: '展示名，只在后台与运维时用' },
    { name: 'base_url', kind: 'varchar', length: 512, default: '', comment: 'OpenAI 兼容接口根地址' },
    { name: 'api_key', kind: 'mediumtext', default: '', comment: '上游密钥（首个）；只存在服务端，任何接口都不下发。多密钥时这里存第一个，兼容旧数据与旧备份' },
    { name: 'api_keys', kind: 'mediumtext', default: '[]', comment: '上游密钥清单JSON（字符串数组，按顺序轮询/故障转移）；为空表示回落到 api_key 单个。只存在服务端，任何接口都不下发' },
    { name: 'models', kind: 'mediumtext', default: '[]', comment: '模型清单JSON：[{id,label}]' },
    { name: 'enabled', kind: 'tinyint', default: 1, comment: '是否启用；停用后它的模型不再出现在客户端' },
    { name: 'sort_order', kind: 'int', default: 0, comment: '展示顺序' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'idx_ai_chat_providers_order', columns: ['sort_order', 'id'] }
  ]
}

/** 单个账号在单个模型上的每日次数覆盖表。 */
const aiChatUserModelLimitsTable: TableDefinition = {
  name: 'ai_chat_user_model_limits',
  comment: 'AI 每日次数按账号按模型的单独设定（越具体越优先，填了就盖掉模型与账号那两层）',
  columns: [
    { name: 'id', kind: 'pk', comment: '记录ID' },
    { name: 'user_id', kind: 'bigint', comment: '关联用户ID' },
    // 带上服务商：两家服务商可以配同名模型，只认模型名会把它们的额度串到一起。
    { name: 'provider_id', kind: 'int', default: 0, comment: '服务商ID' },
    { name: 'model_id', kind: 'varchar', length: 200, default: '', comment: '上游模型名' },
    // 这里不设三态：没设过就不写行，写了行就一定是个有效数字。-1 不限量，0 是一次都不给。
    { name: 'daily_limit', kind: 'int', default: 0, comment: '该账号在该模型上的每日次数：-1不限量，0一次都不给' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_ai_chat_user_model_limit', columns: ['user_id', 'provider_id', 'model_id'], unique: true },
    { name: 'idx_ai_chat_user_model_limit_user', columns: ['user_id'] }
  ]
}

/** 商店插件表。 */
const storePluginsTable: TableDefinition = {
  name: 'store_plugins',
  comment: '商店插件表',
  columns: [
    { name: 'id', kind: 'varchar', length: 100, primary: true, comment: '插件唯一标识' },
    { name: 'name', kind: 'varchar', length: 100, comment: '插件名称' },
    { name: 'code', kind: 'varchar', length: 100, comment: '插件编码' },
    { name: 'description', kind: 'varchar', length: 500, nullable: true, comment: '插件描述' },
    { name: 'author', kind: 'varchar', length: 100, nullable: true, comment: '作者' },
    { name: 'author_user_id', kind: 'bigint', nullable: true, comment: '作者用户ID' },
    { name: 'version', kind: 'varchar', length: 20, default: '1.0.0', comment: '当前版本' },
    { name: 'published_version', kind: 'varchar', length: 20, nullable: true, comment: '已发布版本' },
    { name: 'category', kind: 'varchar', length: 50, default: '系统工具', comment: '分类' },
    { name: 'downloads', kind: 'varchar', length: 50, nullable: true, default: '0', comment: '下载量展示文本' },
    { name: 'download_count', kind: 'int', default: 0, comment: '数值下载量' },
    { name: 'icon', kind: 'varchar', length: 500, nullable: true, default: '◆', comment: '图标（字符或URL）' },
    { name: 'tone', kind: 'varchar', length: 20, nullable: true, default: 'slate', comment: '主题色调' },
    { name: 'tags', kind: 'text', nullable: true, comment: '标签JSON数组' },
    { name: 'keywords', kind: 'text', nullable: true, comment: '关键词JSON数组' },
    { name: 'builtin', kind: 'tinyint', default: 0, comment: '是否内置' },
    { name: 'official', kind: 'tinyint', default: 0, comment: '是否官方' },
    // 平台推荐：由后台人工设置，仅已发布的官方插件可以开启。
    { name: 'featured', kind: 'tinyint', default: 0, comment: '是否平台推荐' },
    { name: 'runtime', kind: 'varchar', length: 20, default: 'vue', comment: '运行时类型' },
    { name: 'package_hint', kind: 'varchar', length: 100, nullable: true, comment: '包类型提示' },
    { name: 'entry_url', kind: 'varchar', length: 500, nullable: true, comment: '远程ESM入口' },
    { name: 'published_entry_url', kind: 'varchar', length: 500, nullable: true, comment: '已发布版本入口' },
    { name: 'homepage', kind: 'varchar', length: 500, nullable: true, comment: '插件主页' },
    { name: 'screenshots', kind: 'text', nullable: true, comment: '截图URL列表JSON数组' },
    { name: 'features', kind: 'text', nullable: true, comment: '功能列表JSON数组' },
    { name: 'clipboard_rules', kind: 'text', nullable: true, comment: '剪贴板规则JSON数组' },
    { name: 'permissions', kind: 'text', nullable: true, comment: '权限列表JSON数组' },
    // 兼容性声明：老客户端靠这三项决定「拦下」还是「降级」，见 store.ts 的 STORE_CAPABILITY_LEVELS。
    { name: 'min_api_level', kind: 'int', nullable: true, default: 0, comment: '宿主API级别下限，0=不挑宿主' },
    { name: 'requires_caps', kind: 'text', nullable: true, comment: '硬依赖能力JSON数组' },
    { name: 'optional_caps', kind: 'text', nullable: true, comment: '可选能力JSON数组' },
    { name: 'config', kind: 'text', nullable: true, comment: '配置JSON对象' },
    { name: 'changelog', kind: 'text', nullable: true, comment: '更新日志JSON数组' },
    { name: 'rating', kind: 'decimal', nullable: true, comment: '平均评分0-5' },
    { name: 'rating_count', kind: 'int', nullable: true, default: 0, comment: '评分人数' },
    { name: 'status', kind: 'varchar', length: 20, default: 'draft', comment: '状态：draft/submitted/published/rejected' },
    { name: 'review_note', kind: 'varchar', length: 500, nullable: true, comment: '审核备注' },
    { name: 'published_at', kind: 'datetime', nullable: true, comment: '首次发布时间' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_code', columns: ['code'], unique: true },
    { name: 'idx_status', columns: ['status'] },
    { name: 'idx_author_user_id', columns: ['author_user_id'] },
    { name: 'idx_category', columns: ['category'] }
  ]
}

/**
 * 商店分类表。
 *
 * 后台「插件分类」页维护：客户端与官网的分类筛选 pill、插件包上传校验都按这张表走，
 * 改完不用发客户端版本。空表时由 seedStoreCategories 灌入内置四类。
 */
const storeCategoriesTable: TableDefinition = {
  name: 'store_categories',
  comment: '商店分类表',
  columns: [
    { name: 'id', kind: 'pk', comment: '分类ID' },
    { name: 'name', kind: 'varchar', length: 50, comment: '分类名，全商店唯一' },
    { name: 'sort_order', kind: 'int', default: 0, comment: '展示顺序，越小越靠前' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_name', columns: ['name'], unique: true },
    { name: 'idx_sort_order', columns: ['sort_order'] }
  ]
}

/** 注册邮箱验证码表。独立于用户表，验证通过后才会真正创建账号。 */
const emailVerificationsTable: TableDefinition = {
  name: 'email_verifications',
  comment: '注册邮箱验证码表',
  columns: [
    { name: 'email', kind: 'varchar', length: 100, primary: true, comment: '邮箱（小写）' },
    { name: 'code_hash', kind: 'varchar', length: 255, comment: '验证码哈希' },
    { name: 'expires_at', kind: 'datetime', comment: '过期时间' },
    { name: 'last_sent_at', kind: 'datetime', comment: '最近发送时间' },
    { name: 'attempts', kind: 'int', default: 0, comment: '已错误尝试次数' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' }
  ]
}

/**
 * 系统设置表。
 *
 * 键名与环境变量同名，一律按字符串存，读取时再按类型解析——这样这张表的每一行
 * 都能一眼对上 .env 里的哪一项，排查时不用在两套命名之间翻译。
 * 优先级：库里配了就用库里的，没配的落回环境变量，都没有才用兜底默认值。
 */
const systemSettingsTable: TableDefinition = {
  name: 'system_settings',
  comment: '系统设置表',
  columns: [
    { name: 'setting_key', kind: 'varchar', length: 100, primary: true, comment: '配置键，与环境变量同名' },
    { name: 'setting_value', kind: 'text', nullable: true, comment: '配置值，按字符串存' },
    { name: 'updated_by', kind: 'bigint', nullable: true, comment: '最后修改人用户ID' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ]
}

/** 开发者指南表。 */
const developerGuidesTable: TableDefinition = {
  name: 'developer_guides',
  comment: '开发者指南内容表',
  columns: [
    { name: 'guide_key', kind: 'varchar', length: 50, primary: true, comment: '指南唯一键' },
    { name: 'content', kind: 'mediumtext', default: '', comment: 'Markdown 正文' },
    { name: 'updated_by', kind: 'bigint', nullable: true, comment: '最后修改人用户ID' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ]
}
// 开发者指南表定义。

/**
 * 插件开发者申请表。
 *
 * 每次提交都新插一行而不是覆盖同一条：被驳回后可以再申请，留档才能让审核方看出
 * 「这个人改了几轮」。当前状态一律取该用户 created_at 最新的那一行。
 */
const developerApplicationsTable: TableDefinition = {
  name: 'developer_applications',
  comment: '插件开发者申请表',
  columns: [
    { name: 'id', kind: 'pk', comment: '申请ID' },
    { name: 'user_id', kind: 'bigint', comment: '申请人用户ID' },
    { name: 'plan', kind: 'text', default: '', comment: '打算开发的插件说明' },
    { name: 'contact_type', kind: 'varchar', length: 20, default: 'qq', comment: '联系方式类型：qq/wechat/phone' },
    { name: 'contact', kind: 'varchar', length: 100, default: '', comment: '联系方式内容' },
    { name: 'status', kind: 'varchar', length: 20, default: 'pending', comment: '状态：pending/approved/rejected' },
    { name: 'review_note', kind: 'text', nullable: true, comment: '审核意见' },
    { name: 'reviewed_by', kind: 'bigint', nullable: true, comment: '审核人用户ID' },
    { name: 'reviewed_at', kind: 'datetime', nullable: true, comment: '审核时间' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '提交时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'idx_user_created', columns: ['user_id', 'created_at'] },
    { name: 'idx_status_created', columns: ['status', 'created_at'] }
  ]
}
// 插件开发者申请表定义。

/**
 * 意见反馈主表。
 *
 * 一条反馈就是一张工单：正文只存用户首次提交的内容，后续来回全部落在
 * feedback_replies 里。这样「原始诉求」不会被追问覆盖，后台点开就能看到
 * 他最初要的是什么。
 *
 * user_unread / admin_unread 是两个独立的未读位，而不是一个「谁最后说话」
 * 的字段：管理员回复后用户那边要亮红点，用户追问后后台那边要亮，两边各自
 * 读过就清自己那一位，互不影响。
 */
const feedbackTable: TableDefinition = {
  name: 'feedback',
  comment: '用户意见反馈工单表',
  columns: [
    { name: 'id', kind: 'pk', comment: '反馈ID' },
    { name: 'user_id', kind: 'bigint', comment: '提交人用户ID' },
    { name: 'feedback_type', kind: 'varchar', length: 20, default: 'suggestion', comment: '类型：suggestion/bug/experience/other' },
    { name: 'title', kind: 'varchar', length: 200, default: '', comment: '标题' },
    { name: 'content', kind: 'text', default: '', comment: '首次提交的正文' },
    { name: 'attachments_json', kind: 'text', nullable: true, comment: '截图地址数组JSON' },
    { name: 'app_version', kind: 'varchar', length: 50, default: '', comment: '提交时的客户端版本' },
    { name: 'platform', kind: 'varchar', length: 20, default: '', comment: '提交时的操作系统平台' },
    { name: 'arch', kind: 'varchar', length: 20, default: '', comment: '提交时的CPU架构' },
    { name: 'status', kind: 'varchar', length: 20, default: 'pending', comment: '状态：pending/replied/resolved/closed' },
    { name: 'user_unread', kind: 'tinyint', default: 0, comment: '用户端是否有未读回复' },
    { name: 'admin_unread', kind: 'tinyint', default: 1, comment: '后台是否有未读内容（新提交或用户追问）' },
    { name: 'reply_count', kind: 'int', default: 0, comment: '回复条数' },
    { name: 'last_reply_at', kind: 'datetime', nullable: true, comment: '最后一条回复时间' },
    { name: 'handled_by', kind: 'bigint', nullable: true, comment: '最后处理的管理员用户ID' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '提交时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'idx_user_created', columns: ['user_id', 'created_at'] },
    { name: 'idx_status_created', columns: ['status', 'created_at'] },
    { name: 'idx_admin_unread', columns: ['admin_unread', 'created_at'] }
  ]
}
// 意见反馈主表定义。

/**
 * 意见反馈回复表。
 *
 * 用户追问与管理员回复共用一张表，靠 is_staff 区分气泡方向：分成两张表的话，
 * 「按时间把两边的话排成一条对话」就得在应用层合并两个结果集再排序，
 * 而这正是这个功能唯一的读取方式。
 *
 * author_id 可空：账号被删除后这条对话仍要能完整读出来，缺的只是作者名。
 */
const feedbackRepliesTable: TableDefinition = {
  name: 'feedback_replies',
  comment: '意见反馈回复表',
  columns: [
    { name: 'id', kind: 'pk', comment: '回复ID' },
    { name: 'feedback_id', kind: 'bigint', comment: '所属反馈ID' },
    { name: 'author_id', kind: 'bigint', nullable: true, comment: '作者用户ID' },
    { name: 'is_staff', kind: 'tinyint', default: 0, comment: '是否为管理员回复：1管理员 0提交人' },
    { name: 'content', kind: 'text', default: '', comment: '回复正文' },
    { name: 'attachments_json', kind: 'text', nullable: true, comment: '截图地址数组JSON' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '回复时间' }
  ],
  indexes: [
    { name: 'idx_feedback_created', columns: ['feedback_id', 'created_at'] }
  ]
}
// 意见反馈回复表定义。

/** 应用版本发布表。 */
const appReleasesTable: TableDefinition = {
  name: 'app_releases',
  comment: '桌面应用版本发布表',
  columns: [
    { name: 'id', kind: 'pk', comment: '版本发布ID' },
    { name: 'version', kind: 'varchar', length: 50, comment: '语义化版本号' },
    { name: 'notes', kind: 'text', default: '', comment: '更新内容' },
    { name: 'platform', kind: 'varchar', length: 20, comment: '目标平台：win32/darwin/linux' },
    { name: 'arch', kind: 'varchar', length: 20, comment: '目标架构：x64/arm64' },
    { name: 'file_name', kind: 'varchar', length: 255, comment: '原始安装包文件名' },
    { name: 'file_path', kind: 'varchar', length: 500, default: '', comment: '数据目录内的相对文件路径，安装包已被清理时为空' },
    { name: 'size_bytes', kind: 'bigint', default: 0, comment: '安装包字节数' },
    { name: 'sha256', kind: 'varchar', length: 64, nullable: true, comment: '安装包SHA-256' },
    // 默认 local：老库补上这一列时，既有记录的安装包都在自己盘上。
    { name: 'source', kind: 'varchar', length: 20, default: 'local', comment: '安装包来源：local本地上传 github从私有仓库导入' },
    // 记下导入时用的仓库，日后改了 GITHUB_RELEASE_REPO 也不会把老记录悄悄指到别的仓库去。
    { name: 'github_repo', kind: 'varchar', length: 200, default: '', comment: 'GitHub 来源仓库 owner/repo' },
    { name: 'github_asset_id', kind: 'bigint', nullable: true, comment: 'GitHub Release 资产ID' },
    { name: 'status', kind: 'varchar', length: 20, default: 'draft', comment: '状态：draft/published' },
    { name: 'is_latest', kind: 'tinyint', default: 0, comment: '是否为对应平台与架构当前推送的最新版本' },
    { name: 'created_by', kind: 'bigint', nullable: true, comment: '发布管理员用户ID' },
    { name: 'published_at', kind: 'datetime', nullable: true, comment: '发布时间' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_version_target', columns: ['version', 'platform', 'arch'], unique: true },
    { name: 'idx_target_status', columns: ['platform', 'arch', 'status'] },
    { name: 'idx_target_latest', columns: ['platform', 'arch', 'status', 'is_latest'] },
    { name: 'idx_published_at', columns: ['published_at'] }
  ]
}

/** 全部表定义，顺序即建表顺序。 */
export const TABLES: TableDefinition[] = [
  usersTable,
  pluginsTable,
  pluginSettingsTable,
  userPluginsTable,
  operationLogsTable,
  loginLogsTable,
  clientLogReportsTable,
  storePluginsTable,
  storeCategoriesTable,
  emailVerificationsTable,
  systemSettingsTable,
  developerGuidesTable,
  developerApplicationsTable,
  feedbackTable,
  feedbackRepliesTable,
  appReleasesTable,
  aiChatUsageTable,
  aiPluginUsageTable,
  aiChatProvidersTable,
  aiChatUserModelLimitsTable,
  aiTranslateUsageTable
]

/** 按表名取定义。 */
export function findTable(name: string): TableDefinition | undefined {
  return TABLES.find((table) => table.name === name)
}

/**
 * 补齐历史库缺失的字段。
 * 老库建表时还没有这些列，靠 ALTER TABLE 增量补；新库建表就已经带上，这里全部命中跳过。
 * 新增列必须可空或带默认值，否则 SQLite 会拒绝对非空表 ADD COLUMN。
 */
async function ensureColumns(db: DbClient, table: TableDefinition): Promise<void> {
  const existing = await describeColumns(db, table.name)
  // 当前库里已有的列。
  for (const column of table.columns) {
    if (existing.has(column.name) || column.kind === 'pk') continue
    await addColumn(db, table.name, renderColumn(column))
    console.log(`[db] 已补齐字段 ${table.name}.${column.name}`)
  }
}

/** 建表 + 建索引 + 补字段 + 建触发器，幂等，可重复执行。 */
export async function ensureSchema(db: DbClient): Promise<void> {
  for (const table of TABLES) {
    await db.exec(renderCreateTable(table))
  }

  for (const table of TABLES) {
    await ensureColumns(db, table)
    for (const index of table.indexes || []) {
      await ensureIndex(db, table.name, index.name, index.columns, index.unique)
    }
  }

  for (const table of TABLES) {
    for (const column of table.columns) {
      if (!column.onUpdateNow) continue
      await db.exec(renderUpdatedAtTrigger(table.name, column.name))
    }
  }
}
