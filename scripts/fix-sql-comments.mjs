import { readFileSync, writeFileSync } from 'node:fs'

const TABLE_COMMENTS = {
  users: '用户表',
  user_settings: '用户设置表',
  quick_links: '快捷链接表',
  plugins: '插件表',
  plugin_settings: '插件配置表',
  user_plugins: '用户插件表',
  clipboard_histories: '剪贴板历史表',
  custom_commands: '自定义命令表',
  operation_logs: '操作日志表',
  search_histories: '搜索历史表'
}
// 表级注释。

const COLUMN_COMMENTS = {
  users: {
    id: '用户ID',
    username: '用户名',
    password: '密码哈希',
    nickname: '昵称',
    email: '邮箱',
    avatar: '头像地址',
    status: '状态：1 正常，0 禁用',
    last_login_time: '最后登录时间',
    created_at: '创建时间',
    updated_at: '更新时间'
  },
  user_settings: {
    id: '设置ID',
    user_id: '用户ID',
    settings_json: '设置JSON',
    created_at: '创建时间',
    updated_at: '更新时间'
  },
  quick_links: {
    id: '链接ID',
    user_id: '用户ID',
    title: '站点标题',
    url: '站点地址',
    icon: '图标地址',
    keywords: '搜索关键词',
    category: '分类',
    sort_order: '排序',
    open_count: '打开次数',
    is_favorite: '是否收藏',
    status: '状态：1 正常，0 禁用',
    created_at: '创建时间'
  },
  plugins: {
    id: '插件ID',
    user_id: '用户ID，为空表示内置插件',
    name: '插件名称',
    code: '插件编码',
    description: '插件描述',
    keywords: '关键词JSON',
    enabled: '是否启用',
    plugin_type: '插件类型：builtin 内置，local 本地，remote 远程',
    entry: '入口地址',
    icon: '图标地址',
    version: '版本号',
    author: '作者',
    permissions_json: '权限声明JSON',
    config_json: '配置JSON'
  },
  plugin_settings: {
    id: '配置ID',
    user_id: '用户ID',
    plugin_id: '插件ID',
    setting_key: '配置键',
    setting_value: '配置值',
    value_type: '值类型',
    created_at: '创建时间',
    updated_at: '更新时间'
  },
  user_plugins: {
    id: '用户插件ID',
    user_id: '用户ID',
    plugin_id: '插件ID',
    is_enabled: '是否启用',
    sort_order: '排序',
    install_time: '安装时间',
    updated_at: '更新时间'
  },
  clipboard_histories: {
    id: '记录ID',
    user_id: '用户ID',
    content_type: '内容类型',
    content: '内容',
    source_app: '来源应用',
    favorite: '是否收藏',
    created_at: '创建时间'
  },
  custom_commands: {
    id: '命令ID',
    user_id: '用户ID',
    command_name: '命令名称',
    command_key: '触发键',
    command_type: '命令类型',
    command_value: '命令内容',
    run_count: '执行次数'
  },
  operation_logs: {
    id: '日志ID',
    user_id: '用户ID',
    log_type: '日志类型',
    target: '操作对象',
    detail: '操作详情',
    created_at: '创建时间'
  },
  search_histories: {
    id: '记录ID',
    user_id: '用户ID',
    keyword: '关键词',
    result_type: '结果类型',
    title: '结果标题',
    description: '结果描述',
    created_at: '创建时间'
  }
}
// 列级注释，按「表名 → 列名」查表。

const TABLE_START = /CREATE TABLE IF NOT EXISTS\s+`?(\w+)`?\s*\(/
// 建表语句起始行，用于确定当前所处的表。
const TABLE_END = /\)\s*ENGINE=InnoDB[^\n]*?COMMENT\s*=\s*'[^']*'/
// 建表语句结束行，含表级注释。
const COLUMN_LINE = /^(\s*)(\w+)(\s+.*?)\s*COMMENT\s+'[^']*'(\s*,?)\s*$/
// 列定义行，含列级注释。
const ENSURE_COLUMN = /(ensureMysqlColumn\(\s*['"](\w+)['"]\s*,\s*['"](\w+)['"]\s*,\s*["'])([^"']*?)COMMENT\s+'[^']*'([^"']*["']\s*\))/g
// ensureMysqlColumn 调用中内联的列定义（已带 COMMENT）。
const ENSURE_COLUMN_BARE = /(ensureMysqlColumn\(\s*['"](\w+)['"]\s*,\s*['"](\w+)['"]\s*,\s*["'])([^"']*)(["']\s*\))/g
// ensureMysqlColumn 调用中内联的列定义（原本没有 COMMENT）。

/** 修正单个文件中的建表注释，返回替换次数。 */
function fixFile(path) {
  const original = readFileSync(path, 'utf8')
  // 原始文件内容。
  const lines = original.split('\n')
  // 按行拆分。
  let table = null
  // 当前所处的表名。
  let changed = 0
  // 替换计数。

  const fixedLines = lines.map((line) => {
    const start = line.match(TABLE_START)
    if (start) {
      table = start[1]
      return line
    }

    if (table && TABLE_END.test(line)) {
      const comment = TABLE_COMMENTS[table]
      const next = comment ? line.replace(/COMMENT\s*=\s*'[^']*'/, `COMMENT='${comment}'`) : line
      table = null
      if (next !== line) changed += 1
      return next
    }

    if (!table) return line
    const column = line.match(COLUMN_LINE)
    if (!column) return line
    const comment = (COLUMN_COMMENTS[table] || {})[column[2]]
    if (!comment) return line
    const next = `${column[1]}${column[2]}${column[3]} COMMENT '${comment}'${column[4]}`
    if (next !== line) changed += 1
    return next
  })

  let content = fixedLines.join('\n')
  // 修正建表语句后的内容。
  content = content.replace(ENSURE_COLUMN, (match, head, tableName, columnName, body, tail) => {
    const comment = (COLUMN_COMMENTS[tableName] || {})[columnName]
    if (!comment) return match
    changed += 1
    return `${head}${body}COMMENT '${comment}'${tail}`
  })

  content = content.replace(ENSURE_COLUMN_BARE, (match, head, tableName, columnName, body, tail) => {
    const comment = (COLUMN_COMMENTS[tableName] || {})[columnName]
    // body 不含单引号，因此只会命中原本没有 COMMENT 的定义。
    if (!comment) return match
    changed += 1
    const position = body.match(/^(.*?)(\s+AFTER\s+\w+\s*)$/)
    // COMMENT 需插在 AFTER 之前，否则 MySQL 语法报错。
    if (position) return `${head}${position[1]} COMMENT '${comment}'${position[2]}${tail}`
    return `${head}${body} COMMENT '${comment}'${tail}`
  })

  if (content !== original) writeFileSync(path, content, 'utf8')
  return changed
}

for (const path of process.argv.slice(2)) {
  console.log(`${path}: 修正 ${fixFile(path)} 处注释`)
}
