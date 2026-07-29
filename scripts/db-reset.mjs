import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(join(process.cwd(), 'server/package.json'))
// 从 server 的依赖树解析 mysql2 / dotenv（pnpm workspace 不会把依赖提升到仓库根）。
const mysql = require('mysql2/promise')
const dotenv = require('dotenv')

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()
// 与 server/src/main.ts 保持一致的环境变量加载顺序。

const KNOWN_TABLES = [
  'users',
  'user_settings',
  'quick_links',
  'plugins',
  'plugin_settings',
  'user_plugins',
  'clipboard_histories',
  'custom_commands',
  'operation_logs',
  'search_histories'
]
// 服务端 ensureMysqlTables() 建立并读写的全部表，改动时需与 server/src/main.ts 同步。

const applyChanges = process.argv.includes('--yes')
// 是否真正执行 DROP；缺省只做体检，不改动任何数据。

const config = {
  host: process.env.DB_HOST || '10.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USERNAME || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_DATABASE || 'personal_tools',
  connectTimeout: 10000
}
// MySQL 连接配置。

/** 备份文件名用的本地时间戳。 */
function timestamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** 列出库中全部表与视图。 */
async function listTables(connection) {
  const [rows] = await connection.query('SHOW FULL TABLES')
  if (!rows.length) return []
  const [nameKey, typeKey] = Object.keys(rows[0])
  // SHOW FULL TABLES 的列名随库名变化，按位置取。
  return rows.map((row) => ({ name: row[nameKey], type: row[typeKey] }))
}

/** 统计单表行数。 */
async function countRows(connection, table) {
  const [[row]] = await connection.query('SELECT COUNT(*) AS total FROM ??', [table])
  return Number(row.total)
}

/** 导出全库结构与数据为可直接回灌的 SQL 文本。 */
async function dumpDatabase(connection, tables) {
  const lines = [
    `-- AToolBox 数据库备份：${config.database} @ ${config.host}:${config.port}`,
    `-- 生成时间：${new Date().toISOString()}`,
    `-- 回灌方式：mysql -h ${config.host} -P ${config.port} -u ${config.user} -p ${config.database} < 本文件`,
    '',
    'SET NAMES utf8mb4;',
    'SET FOREIGN_KEY_CHECKS = 0;',
    ''
  ]

  for (const table of tables) {
    const [[createRow]] = await connection.query('SHOW CREATE TABLE ??', [table.name])
    // 视图与普通表的返回列名不同。
    const createSql = createRow['Create Table'] || createRow['Create View']
    if (table.type === 'VIEW') {
      lines.push(`DROP VIEW IF EXISTS \`${table.name}\`;`, `${createSql};`, '')
      continue
    }

    lines.push(`DROP TABLE IF EXISTS \`${table.name}\`;`, `${createSql};`, '')
    const [rows] = await connection.query('SELECT * FROM ??', [table.name])
    for (const row of rows) {
      const columns = Object.keys(row).map((name) => `\`${name}\``).join(', ')
      const values = Object.values(row).map((value) => connection.escape(value)).join(', ')
      lines.push(`INSERT INTO \`${table.name}\` (${columns}) VALUES (${values});`)
    }
    if (rows.length) lines.push('')
  }

  lines.push('SET FOREIGN_KEY_CHECKS = 1;', '')
  return lines.join('\n')
}

async function run() {
  console.log(`目标库：mysql://${config.user}@${config.host}:${config.port}/${config.database}`)
  const connection = await mysql.createConnection(config)
  // 独占连接。

  try {
    const tables = await listTables(connection)
    // 库中现存的表与视图。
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
      console.log(`  ${table.name.padEnd(22)} ${await countRows(connection, table.name)} 行`)
    }

    console.log(`\n代码未使用的残留${residual.length ? `（${residual.length}）` : ''}：`)
    if (!residual.length) {
      console.log('  （无）')
    }
    for (const table of residual) {
      const suffix = table.type === 'VIEW' ? '（视图）' : ''
      console.log(`  ${table.name.padEnd(22)} ${await countRows(connection, table.name)} 行${suffix}`)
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
    const backupPath = join(backupDir, `${config.database}-${timestamp()}.sql`)
    // 备份文件路径。
    const dump = await dumpDatabase(connection, tables)
    writeFileSync(backupPath, dump, 'utf8')
    console.log(`\n已备份 ${tables.length} 张表到 ${backupPath}（${dump.length} 字节）`)

    await connection.query('SET FOREIGN_KEY_CHECKS = 0')
    for (const table of tables) {
      await connection.query(table.type === 'VIEW' ? 'DROP VIEW IF EXISTS ??' : 'DROP TABLE IF EXISTS ??', [table.name])
      console.log(`  DROP ${table.name}`)
    }
    await connection.query('SET FOREIGN_KEY_CHECKS = 1')

    console.log(`\n已清空 ${config.database}，共删除 ${tables.length} 张表。`)
    console.log('下一步：启动服务端（pnpm dev:server），ensureMysqlTables() 会重建全部 10 张表并写入默认种子数据。')
  } finally {
    await connection.end()
  }
}

run().catch((error) => {
  console.error('db-reset 失败：' + (error && error.message ? error.message : String(error)))
  process.exit(1)
})
