/**
 * 商店插件数据迁移脚本：将 data/store-plugins.json 迁移到数据库
 * 运行方式： npx tsx server/migrations/migrate_store_plugins_to_db.ts
 */

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import mysql from 'mysql2/promise'
import dotenv from 'dotenv'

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
 * 辅助函数：将 ISO 字符串转为可写入 MySQL DATETIME 的 Date。
 * MySQL DATETIME 不接受 ISO-8601 的 T 分隔符与 Z 后缀，必须交给驱动转换。
 * 空值与非法日期一律返回 null，避免写入 Invalid Date。
 */
function toMysqlDateTime(value: string | null | undefined): Date | null {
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

  // 连接数据库
  const dbHost = process.env.DB_HOST || '10.0.0.1'
  const dbPort = Number(process.env.DB_PORT) || 3306
  const dbUser = process.env.DB_USERNAME || 'root'
  const dbPassword = process.env.DB_PASSWORD || ''
  const dbDatabase = process.env.DB_DATABASE || 'personal_tools'

  console.log(`✓ 连接数据库: ${dbUser}@${dbHost}:${dbPort}/${dbDatabase}`)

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
        published_at: toMysqlDateTime(plugin.publishedAt),
        created_at: toMysqlDateTime(plugin.createdAt) || new Date(),
        updated_at: toMysqlDateTime(plugin.updatedAt) || new Date()
      }

      // 检查是否已存在
      const [existing] = await pool.query('SELECT id FROM store_plugins WHERE code = ?', [plugin.code])

      if ((existing as any[]).length > 0) {
        // 更新
        await pool.query(
          `UPDATE store_plugins SET
            name=?, description=?, author=?, author_user_id=?, version=?,
            published_version=?, category=?, downloads=?, download_count=?,
            icon=?, tone=?, tags=?, keywords=?, builtin=?, official=?,
            runtime=?, package_hint=?, entry_url=?, published_entry_url=?,
            homepage=?, screenshots=?, features=?, clipboard_rules=?,
            permissions=?, config=?, changelog=?, rating=?,
            rating_count=?, status=?, review_note=?, published_at=?,
            created_at=?, updated_at=?
           WHERE code=?`,
          [
            data.name, data.description, data.author, data.author_user_id, data.version,
            data.published_version, data.category, data.downloads, data.download_count,
            data.icon, data.tone, data.tags, data.keywords, data.builtin, data.official,
            data.runtime, data.package_hint, data.entry_url, data.published_entry_url,
            data.homepage, data.screenshots, data.features, data.clipboard_rules,
            data.permissions, data.config, data.changelog, data.rating,
            data.rating_count, data.status, data.review_note, data.published_at,
            data.created_at, data.updated_at, data.code
          ]
        )
        updatedCount++
        console.log(`  ✓ 更新: ${plugin.code}`)
      } else {
        // 插入
        await pool.query('INSERT INTO store_plugins SET ?', [data])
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
    await pool.end()
  }
}

// 执行迁移
migrateStorePlugins().catch(console.error)
