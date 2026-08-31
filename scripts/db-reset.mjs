import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 better-sqlite3 / dotenv（pnpm workspace 不会把依赖提升到仓库根）。
const dotenv = require('dotenv')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()
// 与 server/src/main.ts 保持一致的环境变量加载顺序。

const KNOWN_TABLES = [
  'users',
  'user_settings',
  'plugins',
  'plugin_settings',
  'user_plugins',
  'operation_logs',
  'store_plugins',
  'email_verifications'
]
// 服务端 ensureSchema() 建立并读写的全部表，改动时需与 server/src/db/schema.ts 的 TABLES 同步。

const applyChanges = process.argv.includes('--yes')
// 是否真正执行 DROP；缺省只做体检，不改动任何数据。

/** 数据目录：与 server/src/db/index.ts 的 getDataDir() 保持一致。 */
function getDataDir() {
  const configured = String(process.env.DATA_DIR || '').trim()
  // 自定义数据目录。
  return configured ? resolve(configured) : join(process.cwd(), 'data')
}

/** SQLite 库文件路径：与 server/src/db/index.ts 的 resolveSqliteFile() 保持一致。 */
function resolveSqliteFile() {
  const configured = String(process.env.DB_SQLITE_FILE || '').trim()
  // 自定义库文件路径。
  if (!configured) {
    const currentFile = join(getDataDir(), 'toolzen.db')
    // ToolZen 默认数据库文件。
    const legacyFile = join(getDataDir(), 'atoolbox.db')
    // AToolBox 旧版数据库文件。
    return existsSync(currentFile) || !existsSync(legacyFile) ? currentFile : legacyFile
  }
  return isAbsolute(configured) ? configured : resolve(process.cwd(), configured)
}

const dbFile = resolveSqliteFile()
// 目标库文件。

/** 备份文件名用的本地时间戳。 */
function timestamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** SQLite 标识符转义。 */
function quoteIdentifier(name) {
  return '"' + String(name).replace(/"/g, '""') + '"'
}

/** 把单个值渲染成可回灌的 SQL 字面量。 */
function quoteValue(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (Buffer.isBuffer(value)) return "X'" + value.toString('hex') + "'"
  return "'" + String(value).replace(/'/g, "''") + "'"
}

/** 列出库中全部表、视图、索引与触发器（跳过 SQLite 自建对象）。 */
function listObjects(db) {
  return db
    .prepare("SELECT name, type, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY rootpage")
    .all()
}

/** 统计单表行数。 */
function countRows(db, table) {
  const row = db.prepare(`SELECT COUNT(*) AS total FROM ${quoteIdentifier(table)}`).get()
  // 计数结果。
  return Number(row.total)
}

/** 导出全库结构与数据为可直接回灌的 SQL 文本。 */
function dumpDatabase(db, objects) {
  const lines = [
    `-- ToolZen 数据库备份：${dbFile}`,
    `-- 生成时间：${new Date().toISOString()}`,
    `-- 回灌方式：sqlite3 "${dbFile}" < 本文件`,
    '',
    'PRAGMA foreign_keys = OFF;',
    'BEGIN TRANSACTION;',
    ''
  ]

  // 先建表并灌数据，再补索引与触发器：触发器可能引用尚未建立的表。
  for (const object of objects.filter((item) => item.type === 'table')) {
    lines.push(`DROP TABLE IF EXISTS ${quoteIdentifier(object.name)};`, `${object.sql};`, '')
    const rows = db.prepare(`SELECT * FROM ${quoteIdentifier(object.name)}`).all()
    // 全表数据。
    for (const row of rows) {
      const columns = Object.keys(row).map(quoteIdentifier).join(', ')
      const values = Object.values(row).map(quoteValue).join(', ')
      lines.push(`INSERT INTO ${quoteIdentifier(object.name)} (${columns}) VALUES (${values});`)
    }
    if (rows.length) lines.push('')
  }

  for (const object of objects.filter((item) => item.type !== 'table')) {
    // 自动索引（UNIQUE 约束隐含建立的）没有 sql，随建表语句一起恢复。
    if (!object.sql) continue
    const dropKeyword = object.type === 'view' ? 'VIEW' : object.type === 'trigger' ? 'TRIGGER' : 'INDEX'
    // 对应的 DROP 关键字。
    lines.push(`DROP ${dropKeyword} IF EXISTS ${quoteIdentifier(object.name)};`, `${object.sql};`)
  }

  lines.push('', 'COMMIT;', 'PRAGMA foreign_keys = ON;', '')
  return lines.join('\n')
}

async function run() {
  console.log(`目标库：sqlite://${dbFile}`)
  if (!existsSync(dbFile)) {
    console.log('库文件不存在，无需清理。启动服务即可完成初始化。')
    return
  }

  const Database = require('better-sqlite3')
  // SQLite 驱动（原生模块）。
  const db = new Database(dbFile)
  // 独占句柄。

  try {
    const objects = listObjects(db)
    // 库中现存的全部对象。
    const tables = objects.filter((item) => item.type === 'table' || item.type === 'view')
    // 表与视图。
    if (!tables.length) {
      console.log('库中没有任何表，无需清理。启动服务即可完成初始化。')
      return
    }

    const known = tables.filter((table) => KNOWN_TABLES.includes(table.name))
    // 代码在用的表。
    const residual = tables.filter((table) => !KNOWN_TABLES.includes(table.name))
    // 代码未引用的残留表。
    const missing = KNOWN_TABLES.filter((name) => !tables.some((table) => table.name === name))
    // 尚未建立的表。

    console.log(`\n代码在用（${known.length}/${KNOWN_TABLES.length}）：`)
    for (const table of known) {
      console.log(`  ${table.name.padEnd(22)} ${countRows(db, table.name)} 行`)
    }

    console.log(`\n代码未使用的残留${residual.length ? `（${residual.length}）` : ''}：`)
    if (!residual.length) {
      console.log('  （无）')
    }
    for (const table of residual) {
      const suffix = table.type === 'view' ? '（视图）' : ''
      // 视图标记。
      console.log(`  ${table.name.padEnd(22)} ${countRows(db, table.name)} 行${suffix}`)
    }

    if (missing.length) {
      console.log(`\n缺失（服务启动时自动创建）：${missing.join(', ')}`)
    }

    if (!applyChanges) {
      console.log('\n以上仅为体检结果，未做任何修改。')
      console.log('确认无误后执行：node scripts/db-reset.mjs --yes')
      return
    }

    const backupDir = join(process.cwd(), 'backups')
    // 备份目录。
    mkdirSync(backupDir, { recursive: true })
    const backupPath = join(backupDir, `toolzen-${timestamp()}.sql`)
    // 备份文件路径。
    const dump = dumpDatabase(db, objects)
    writeFileSync(backupPath, dump, 'utf8')
    console.log(`\n已备份 ${tables.length} 张表到 ${backupPath}（${dump.length} 字节）`)

    db.pragma('foreign_keys = OFF')
    // 先删触发器：它们依附在表上，表被删后残留定义会让后续建表报错。
    for (const object of objects.filter((item) => item.type === 'trigger')) {
      db.prepare(`DROP TRIGGER IF EXISTS ${quoteIdentifier(object.name)}`).run()
    }
    for (const table of tables) {
      const keyword = table.type === 'view' ? 'VIEW' : 'TABLE'
      // 对应的 DROP 关键字。
      db.prepare(`DROP ${keyword} IF EXISTS ${quoteIdentifier(table.name)}`).run()
      console.log(`  DROP ${table.name}`)
    }
    db.pragma('foreign_keys = ON')

    console.log(`\n已清空 ${dbFile}，共删除 ${tables.length} 张表。`)
    console.log(`下一步：启动服务端（pnpm dev:server），ensureSchema() 会重建全部 ${KNOWN_TABLES.length} 张表并写入默认种子数据。`)
  } finally {
    db.close()
  }
}

run().catch((error) => {
  console.error('db-reset 失败：' + (error && error.message ? error.message : String(error)))
  process.exit(1)
})
