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
    { name: 'role', kind: 'varchar', length: 20, default: 'user', comment: '角色：admin 管理员，user 普通用户' },
    { name: 'last_login_time', kind: 'datetime', nullable: true, comment: '最后登录时间' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [
    { name: 'uk_username', columns: ['username'], unique: true },
    { name: 'uk_email', columns: ['email'], unique: true }
  ]
}

/** 用户设置表。 */
const userSettingsTable: TableDefinition = {
  name: 'user_settings',
  comment: '用户设置表',
  columns: [
    { name: 'id', kind: 'pk', comment: '设置ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'settings_json', kind: 'text', nullable: true, comment: '设置JSON' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' },
    { name: 'updated_at', kind: 'datetime', defaultNow: true, onUpdateNow: true, comment: '更新时间' }
  ],
  indexes: [{ name: 'uk_user_id', columns: ['user_id'], unique: true }]
}

/** 快捷链接表。 */
const quickLinksTable: TableDefinition = {
  name: 'quick_links',
  comment: '快捷链接表',
  columns: [
    { name: 'id', kind: 'pk', comment: '链接ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'title', kind: 'varchar', length: 100, comment: '站点标题' },
    { name: 'url', kind: 'varchar', length: 500, comment: '站点地址' },
    { name: 'icon', kind: 'varchar', length: 500, nullable: true, comment: '图标地址' },
    { name: 'keywords', kind: 'varchar', length: 255, nullable: true, comment: '搜索关键词' },
    { name: 'category', kind: 'varchar', length: 50, nullable: true, comment: '分类' },
    { name: 'sort_order', kind: 'int', default: 0, comment: '排序' },
    { name: 'open_count', kind: 'int', default: 0, comment: '打开次数' },
    { name: 'is_favorite', kind: 'tinyint', default: 0, comment: '是否收藏' },
    { name: 'status', kind: 'tinyint', default: 1, comment: '状态：1 正常，0 禁用' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' }
  ],
  indexes: [{ name: 'idx_user_id', columns: ['user_id'] }]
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

/** 剪贴板历史表。 */
const clipboardTable: TableDefinition = {
  name: 'clipboard_histories',
  comment: '剪贴板历史表',
  columns: [
    { name: 'id', kind: 'pk', comment: '记录ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'content_type', kind: 'varchar', length: 20, default: 'text', comment: '内容类型' },
    { name: 'content', kind: 'text', comment: '内容' },
    { name: 'source_app', kind: 'varchar', length: 100, nullable: true, comment: '来源应用' },
    { name: 'favorite', kind: 'tinyint', default: 0, comment: '是否收藏' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' }
  ],
  indexes: [{ name: 'idx_user_id', columns: ['user_id'] }]
}

/** 自定义命令表。 */
const commandsTable: TableDefinition = {
  name: 'custom_commands',
  comment: '自定义命令表',
  columns: [
    { name: 'id', kind: 'pk', comment: '命令ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'command_name', kind: 'varchar', length: 100, comment: '命令名称' },
    { name: 'command_key', kind: 'varchar', length: 100, comment: '触发键' },
    { name: 'command_type', kind: 'varchar', length: 50, comment: '命令类型' },
    { name: 'command_value', kind: 'varchar', length: 500, comment: '命令内容' },
    { name: 'run_count', kind: 'int', default: 0, comment: '执行次数' }
  ],
  indexes: [{ name: 'idx_user_id', columns: ['user_id'] }]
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
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' }
  ],
  indexes: [{ name: 'idx_user_id', columns: ['user_id'] }]
}

/** 搜索历史表。 */
const searchHistoriesTable: TableDefinition = {
  name: 'search_histories',
  comment: '搜索历史表',
  columns: [
    { name: 'id', kind: 'pk', comment: '记录ID' },
    { name: 'user_id', kind: 'bigint', default: 1, comment: '用户ID' },
    { name: 'keyword', kind: 'varchar', length: 255, comment: '关键词' },
    { name: 'result_type', kind: 'varchar', length: 50, comment: '结果类型' },
    { name: 'title', kind: 'varchar', length: 255, comment: '结果标题' },
    { name: 'description', kind: 'varchar', length: 500, nullable: true, comment: '结果描述' },
    { name: 'created_at', kind: 'datetime', defaultNow: true, comment: '创建时间' }
  ],
  indexes: [
    { name: 'idx_user_id', columns: ['user_id'] },
    { name: 'idx_keyword', columns: ['keyword'] },
    { name: 'idx_created_at', columns: ['created_at'] }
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
    { name: 'runtime', kind: 'varchar', length: 20, default: 'vue', comment: '运行时类型' },
    { name: 'package_hint', kind: 'varchar', length: 100, nullable: true, comment: '包类型提示' },
    { name: 'entry_url', kind: 'varchar', length: 500, nullable: true, comment: '远程ESM入口' },
    { name: 'published_entry_url', kind: 'varchar', length: 500, nullable: true, comment: '已发布版本入口' },
    { name: 'homepage', kind: 'varchar', length: 500, nullable: true, comment: '插件主页' },
    { name: 'screenshots', kind: 'text', nullable: true, comment: '截图URL列表JSON数组' },
    { name: 'features', kind: 'text', nullable: true, comment: '功能列表JSON数组' },
    { name: 'clipboard_rules', kind: 'text', nullable: true, comment: '剪贴板规则JSON数组' },
    { name: 'permissions', kind: 'text', nullable: true, comment: '权限列表JSON数组' },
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

/** 全部表定义，顺序即建表顺序。 */
export const TABLES: TableDefinition[] = [
  usersTable,
  userSettingsTable,
  quickLinksTable,
  pluginsTable,
  pluginSettingsTable,
  userPluginsTable,
  clipboardTable,
  commandsTable,
  operationLogsTable,
  searchHistoriesTable,
  storePluginsTable,
  emailVerificationsTable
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
