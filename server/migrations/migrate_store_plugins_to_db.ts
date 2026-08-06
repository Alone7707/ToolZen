/**
 * 商店插件数据迁移脚本：将 data/store-plugins.json 迁移到 SQLite 数据库
 * 运行方式（仓库根目录）： npx tsx server/migrations/migrate_store_plugins_to_db.ts
 */

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import dotenv from 'dotenv'
import { createClient, resolveSqliteFile } from '../src/db/index'
import { upsert } from '../src/db/sql'

// 加载环境变量
dotenv.config({ path: join(process.cwd(), 'server/.env') })
dotenv.config()

type DevStorePluginRecord = {
  id: string
  name: string
  code: string
  description: string
  author: string
  version: string
  category: string
  downloads: string
  icon: string
  tone: string
  tags: string[]
  builtin?: boolean
  official?: boolean
  runtime: 'vue' | 'builtin'
  features: any[]
  clipboardRules: any[]
  packageHint: string
  entryUrl?: string
  keywords?: string[]
  permissions?: string[]
  config?: Record<string, any>
  homepage?: string
  screenshots?: string[]
  changelog?: any[]
  rating?: number
  ratingCount?: number
  downloadCount?: number
  updatedAt?: string
  publishedAt?: string
  status: 'draft' | 'submitted' | 'published' | 'rejected'
  authorUserId: number
  createdAt: string
  publishedVersion?: string
  publishedEntryUrl?: string
  reviewNote?: string
}

/**
 * 辅助函数：把时间值归一成 Date 交给驱动写入。
 * 驱动会统一序列化成 ISO-8601 字符串（见 src/db/sqlite-client.ts 的 toBindValue），
 * 空值与非法日期一律返回 null，避免写入 Invalid Date。
 */
function toDbDateTime(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

async function migrateStorePlugins() {
  const storePluginsPath = join(process.cwd(), 'data', 'store-plugins.json')

  // 检查文件是否存在
  if (!existsSync(storePluginsPath)) {
    console.log('✓ 没有找到 data/store-plugins.json，无需迁移')
    return
  }

  // 读取 JSON 文件
  let plugins: DevStorePluginRecord[]
  try {
    const content = readFileSync(storePluginsPath, 'utf8')
    const parsed = JSON.parse(content) as { plugins?: DevStorePluginRecord[] } | DevStorePluginRecord[]
    plugins = Array.isArray(parsed) ? parsed : (parsed.plugins || [])
    console.log(`✓ 从 JSON 文件读取到 ${plugins.length} 个插件`)
  } catch (error) {
    console.error('✗ 读取 JSON 文件失败:', error)
    return
  }

  if (plugins.length === 0) {
    console.log('✓ JSON 文件中没有插件数据，无需迁移')
    return
  }

  // 打开数据库
  console.log(`✓ 打开数据库: ${resolveSqliteFile()}`)
  const db = await createClient()

  try {
    // 检查表是否存在
    const tables = await db.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='store_plugins'"
    )
    if (tables.length === 0) {
      console.error('✗ 数据库表 store_plugins 不存在，请先运行服务器创建表结构')
      return
    }

    // 逐个插入或更新
    let insertedCount = 0
    let updatedCount = 0

    for (const plugin of plugins) {
      const data = {
        id: plugin.id,
        name: plugin.name,
        code: plugin.code,
        description: plugin.description || '',
        author: plugin.author || '',
        author_user_id: plugin.authorUserId || null,
        version: plugin.version || '1.0.0',
        published_version: plugin.publishedVersion || null,
        category: plugin.category || '系统工具',
        downloads: plugin.downloads || '0',
        download_count: plugin.downloadCount || 0,
        icon: plugin.icon || '◆',
        tone: plugin.tone || 'slate',
        tags: JSON.stringify(plugin.tags || []),
        keywords: JSON.stringify(plugin.keywords || []),
        builtin: plugin.builtin ? 1 : 0,
        official: plugin.official ? 1 : 0,
        runtime: plugin.runtime || 'vue',
        package_hint: plugin.packageHint || '',
        entry_url: plugin.entryUrl || null,
        published_entry_url: plugin.publishedEntryUrl || null,
        homepage: plugin.homepage || null,
        screenshots: JSON.stringify(plugin.screenshots || []),
        features: JSON.stringify(plugin.features || []),
        clipboard_rules: JSON.stringify(plugin.clipboardRules || []),
        permissions: JSON.stringify(plugin.permissions || []),
        config: JSON.stringify(plugin.config || {}),
        changelog: JSON.stringify(plugin.changelog || []),
        rating: plugin.rating || null,
        rating_count: plugin.ratingCount || 0,
        status: plugin.status || 'draft',
        review_note: plugin.reviewNote || null,
        published_at: toDbDateTime(plugin.publishedAt),
        created_at: toDbDateTime(plugin.createdAt) || new Date(),
        updated_at: toDbDateTime(plugin.updatedAt) || new Date()
      }

      // 先看存不存在，只为分类统计；实际写入统一走 upsert，避免 SELECT 与写入之间的竞态。
      const existing = await db.query<{ id: string }>('SELECT id FROM store_plugins WHERE code = ?', [plugin.code])

      // id 与 code 都是唯一键，SQLite 必须逐个点名冲突目标。
      await upsert(db, 'store_plugins', data, {
        conflicts: [['id'], ['code']],
        update: Object.keys(data).filter((column) => column !== 'id' && column !== 'code')
      })

      if (existing.length > 0) {
        updatedCount++
        console.log(`  ✓ 更新: ${plugin.code}`)
      } else {
        insertedCount++
        console.log(`  ✓ 插入: ${plugin.code}`)
      }
    }

    console.log(`\n✓ 迁移完成！`)
    console.log(`  - 新插入: ${insertedCount} 个`)
    console.log(`  - 更新: ${updatedCount} 个`)
    console.log(`\n提示：迁移成功后，data/store-plugins.json 文件可以保留作为备份，系统将从数据库读取数据`)

  } catch (error) {
    console.error('✗ 迁移失败:', error)
  } finally {
    await db.close()
  }
}

// 执行迁移
migrateStorePlugins().catch(console.error)
