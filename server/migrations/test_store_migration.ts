/**
 * 测试商店插件数据库迁移
 * 运行方式（仓库根目录）：npx tsx server/migrations/test_store_migration.ts
 */

import dotenv from 'dotenv'
import { join } from 'node:path'
import { createClient, resolveSqliteFile } from '../src/db/index'

dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

async function testMigration() {
  console.log(`打开数据库: ${resolveSqliteFile()}\n`)

  const db = await createClient()

  try {
    // 检查表是否存在
    const tables = await db.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='store_plugins'"
    )
    if (tables.length === 0) {
      console.log('✗ 表 store_plugins 不存在')
      console.log('  请先启动服务器让它自动创建表结构')
      return
    }
    console.log('✓ 表 store_plugins 存在\n')

    // 查询所有插件
    const plugins = await db.query<any>('SELECT * FROM store_plugins')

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
    await db.close()
  }
}

testMigration().catch(console.error)
