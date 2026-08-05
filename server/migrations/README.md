# 商店插件数据库迁移

## 变更说明

插件商店的所有数据（星数、下载量、版本号、主页等）已从 JSON 文件迁移到 MySQL 数据库中。

### 数据表

新增数据表 `store_plugins`，包含以下字段：

- **基本信息**: id, name, code, description, author, author_user_id, version
- **展示信息**: category, downloads, download_count, icon, tone, tags, keywords
- **类型标识**: builtin, official, runtime, package_hint
- **入口和资源**: entry_url, published_entry_url, homepage, screenshots
- **功能和配置**: features, clipboard_rules, permissions, config, changelog
- **评分和统计**: rating, rating_count, download_count
- **状态管理**: status (draft/submitted/published/rejected), review_note
- **版本管理**: published_version, published_at
- **时间戳**: created_at, updated_at

## 数据迁移步骤

### 1. 确保数据库表已创建

启动服务器会自动创建 `store_plugins` 表：

```bash
cd server
npm run dev
```

### 2. 运行迁移脚本

如果你有现有的 `data/store-plugins.json` 文件，需要将数据迁移到数据库：

```bash
cd server
npx tsx migrations/migrate_store_plugins_to_db.ts
```

迁移脚本会：
- 读取 `data/store-plugins.json` 中的所有插件数据
- 将数据插入到 `store_plugins` 表
- 如果插件已存在（根据 code 判断），则更新数据
- 显示迁移结果统计

### 3. 验证迁移结果

登录数据库查看数据：

```sql
SELECT id, name, code, version, status, download_count FROM store_plugins;
```

## 官方插件配置

如需添加官方插件（如4个官方插件），直接在数据库中插入数据：

```sql
INSERT INTO store_plugins (
  id, name, code, description, author, version, category, 
  downloads, download_count, icon, tone, tags, keywords,
  builtin, official, runtime, package_hint, features,
  clipboard_rules, permissions, config, changelog,
  rating, rating_count, status, published_at, created_at, updated_at
) VALUES (
  'official-encoding-assistant',
  '编码助手',
  'encoding_assistant',
  '编码、解码、哈希与常用格式转换工具',
  'AToolBox Official',
  '1.0.0',
  '开发工具',
  '内置',
  0,
  '🔐',
  'violet',
  '["编码","解码","工具"]',
  '["encode","decode","base64","hash"]',
  1, -- builtin
  1, -- official
  'builtin',
  '官方内置插件',
  '[]',
  '[]',
  '[]',
  '{}',
  '[]',
  NULL, -- rating：无真实评分数据时留空，商店不展示星级
  0,
  'published',
  NOW(),
  NOW(),
  NOW()
);
```

## 注意事项

1. **数据备份**: 迁移前建议备份 `data/store-plugins.json` 文件
2. **数据来源**: 迁移后系统将从数据库读取数据，不再使用 JSON 文件
3. **JSON 文件**: 迁移成功后，`data/store-plugins.json` 文件可以保留作为备份，但不会被系统读取
4. **数据一致性**: 所有对插件的修改（创建、更新、发布、删除）都会直接操作数据库

## 开发注意

- 所有商店插件相关的数据库操作都在 `server/src/store.ts` 中
- 主要函数：
  - `readDevStorePlugins()`: 从数据库读取插件列表
  - `writeDevStorePlugin()`: 写入或更新单个插件
  - `deleteDevStorePlugin()`: 删除插件
- 数据库连接池在 `registerStoreRoutes()` 时注入

## 回滚方案

如需回滚到 JSON 文件模式：

1. 从数据库导出数据到 JSON：

```sql
SELECT JSON_ARRAYAGG(
  JSON_OBJECT(
    'id', id,
    'name', name,
    'code', code,
    'description', description,
    'author', author,
    'authorUserId', author_user_id,
    'version', version,
    'publishedVersion', published_version,
    -- ... 其他字段
  )
) FROM store_plugins;
```

2. 将导出的 JSON 保存到 `data/store-plugins.json`
3. 恢复旧版本的 `server/src/store.ts` 代码
