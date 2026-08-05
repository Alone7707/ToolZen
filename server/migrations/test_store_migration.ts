/**
 * 测试商店插件数据库迁移
 * 运行方式：npx tsx server/migrations/test_store_migration.ts
 */

import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import { join } from 'node:path'

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

async function testMigration() {
  const dbHost = process.env.DB_HOST || 'localhost'
  const dbPort = Number(process.env.DB_PORT) || 3306
  const dbUser = process.env.DB_USER || 'root'
  const dbPassword = process.env.DB_PASSWORD || ''
  const dbDatabase = process.env.DB_NAME || 'personal_tools'

  console.log(`连接数据库: ${dbUser}@${dbHost}:${dbPort}/${dbDatabase}\n`)

  const pool = mysql.createPool({
    host: dbHost,
    port: dbPort,
    user: dbUser,
    password: dbPassword,
    database: dbDatabase,
    waitForConnections: true,
    connectionLimit: 10
  })

  try {
    // 检查表是否存在
    const [tables] = await pool.query("SHOW TABLES LIKE 'store_plugins'")
    if ((tables as any[]).length === 0) {
      console.log('✗ 表 store_plugins 不存在')
      console.log('  请先启动服务器让它自动创建表结构')
      return
    }
    console.log('✓ 表 store_plugins 存在\n')

    // 查询所有插件
    const [rows] = await pool.query('SELECT * FROM store_plugins')
    const plugins = rows as any[]

    console.log(`✓ 数据库中有 ${plugins.length} 个插件\n`)

    if (plugins.length > 0) {
      console.log('插件列表：')
      console.log('─'.repeat(100))
      plugins.forEach((plugin, index) => {
        console.log(`${index + 1}. ${plugin.name} (${plugin.code})`)
        console.log(`   版本: ${plugin.version} | 状态: ${plugin.status} | 下载量: ${plugin.download_count}`)
        console.log(`   作者: ${plugin.author} | 分类: ${plugin.category}`)
        console.log(`   ${plugin.official ? '✓ 官方' : ''} ${plugin.builtin ? '✓ 内置' : ''}`)
        console.log()
      })
    } else {
      console.log('数据库中暂无插件数据，可以：')
      console.log('1. 运行迁移脚本导入 JSON 数据：npx tsx server/migrations/migrate_store_plugins_to_db.ts')
      console.log('2. 直接在数据库中插入官方插件数据')
    }

  } catch (error) {
    console.error('✗ 测试失败:', error)
  } finally {
    await pool.end()
  }
}

testMigration().catch(console.error)
