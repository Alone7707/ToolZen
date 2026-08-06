# 商店插件数据库迁移

## 变更说明

插件商店的所有数据（星数、下载量、版本号、主页等）已从 JSON 文件迁移到数据库中。服务端只使用 SQLite，库文件默认落在 `data/atoolbox.db`（可用 `DB_SQLITE_FILE` / `DATA_DIR` 覆盖）。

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

表结构的唯一来源是 `server/src/db/schema.ts` 的 `TABLES`，不要手写 DDL。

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
# 在仓库根目录执行：脚本按 process.cwd() 解析 data/ 与 server/.env
npx tsx server/migrations/migrate_store_plugins_to_db.ts
```

迁移脚本会：
- 读取 `data/store-plugins.json` 中的所有插件数据
- 将数据 upsert 到 `store_plugins` 表（`id` 与 `code` 都是唯一键）
- 如果插件已存在（根据 code 判断），则更新数据
- 显示迁移结果统计

### 3. 验证迁移结果

```bash
npx tsx server/migrations/test_store_migration.ts
```

或直接查库：

```bash
sqlite3 data/atoolbox.db "SELECT id, name, code, version, status, download_count FROM store_plugins;"
```

## 官方插件配置

官方内置插件不需要手写 SQL：`server/src/store.ts` 的种子逻辑会在启动时补齐，缺失就新增，已存在则按需回写。要新增或调整官方插件，改种子数据即可。

## 注意事项

1. **数据备份**: 迁移前建议备份 `data/store-plugins.json` 文件；整库备份用 `pnpm db:check` 查看现状、`pnpm db:reset` 执行带备份的清库
2. **数据来源**: 迁移后系统将从数据库读取数据，不再使用 JSON 文件
3. **JSON 文件**: 迁移成功后，`data/store-plugins.json` 文件可以保留作为备份，但不会被系统读取
4. **数据一致性**: 所有对插件的修改（创建、更新、发布、删除）都会直接操作数据库
5. **库文件即数据**: SQLite 是单文件存储，`data/` 目录必须随部署一起持久化（Docker 里已挂载为卷）

## 开发注意

- 所有商店插件相关的数据库操作都在 `server/src/store.ts` 中
- 主要函数：
  - `readDevStorePlugins()`: 从数据库读取插件列表
  - `writeDevStorePlugin()`: 写入或更新单个插件
  - `deleteDevStorePlugin()`: 删除插件
- 数据库客户端通过 `server/src/db/index.ts` 的 `getDb()` 获取，业务代码不持有驱动句柄
- 时间字段写入前统一过 `toDbDateTime()` 归一成 `Date`，由驱动序列化成 ISO-8601 字符串

## 回滚方案

如需回滚到 JSON 文件模式：

1. 从数据库导出数据到 JSON：

```bash
sqlite3 -json data/atoolbox.db "SELECT * FROM store_plugins;" > store-plugins-export.json
```

2. 按 `DevStorePluginRecord` 的字段名（camelCase）转换后保存到 `data/store-plugins.json`
3. 恢复旧版本的 `server/src/store.ts` 代码
