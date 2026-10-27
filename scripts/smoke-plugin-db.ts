/**
 * 插件文档型数据库的烟测（真读写临时目录，不碰用户数据）。
 *
 * 这一层的风险集中在三个地方，每个都对应一组断言：
 *
 * 1. **`_rev` 冲突检测**——写错的后果是两个窗口互相静默覆盖，用户丢数据却毫无察觉。
 *    这里既要验「该冲突时真冲突」，也要验「不该冲突时别误伤」。
 * 2. **批量操作的逐条语义**——一条坏数据不该让整批失败，但也不能假装成功。
 * 3. **配额与收窄**——`_id` 会变成文件名，`../` 能跳出插件目录；超限必须拒而不是写坏磁盘。
 *
 * 全部用临时目录真跑文件系统：这一层最容易出错的就是「路径拼接 + 原子写」，
 * 用 mock 测等于什么都没测。
 *
 * 跑法：pnpm run smoke:plugin-db
 */

import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

async function run(): Promise<void> {
  const {
    readDocument,
    putDocument,
    removeDocument,
    bulkWriteDocuments,
    listDocuments,
    postAttachment,
    readAttachment,
    readAttachmentType,
    removeAttachment,
    measureStorage,
    MAX_DOC_BYTES,
    MAX_ATTACHMENT_BYTES
  } = await import('../desktop-client/src/main/pluginDb.ts')

  const base = mkdtempSync(join(tmpdir(), 'toolzen-plugin-db-smoke-'))
  // 本次跑测的隔离根目录。
  /** 给每个用例一个干净目录，互不影响。 */
  const fresh = (name: string): string => {
    const dir = join(base, name)
    return dir
  }

  try {
    // ---- 1. 文档的增 / 读 / 改 ----
    {
      const root = fresh('crud')
      const put = putDocument(root, { _id: 'note_1', text: '第一版' })
      assert(put.ok, `新建文档应当成功：${JSON.stringify(put)}`)
      assert(typeof put.rev === 'string' && put.rev.length > 0, '新建时应当返回 rev')

      const read = readDocument(root, 'note_1')
      assert(read?.text === '第一版', `读回来应当是最新内容：${JSON.stringify(read)}`)
      assert(read?._rev === put.rev, '读回的 _rev 应当与写入时返回的一致')

      // 带对 rev 更新：成功，且 rev 变了。
      const updated = putDocument(root, { _id: 'note_1', _rev: put.rev, text: '第二版' })
      assert(updated.ok, `带对 rev 的更新应当成功：${JSON.stringify(updated)}`)
      assert(updated.rev !== put.rev, '每次写入都应当产生新的 rev')

      // 用旧 rev 再写：必须冲突。
      const stale = putDocument(root, { _id: 'note_1', _rev: put.rev, text: '用旧版本覆盖' })
      assert(!stale.ok && stale.code === 'conflict', `旧 rev 必须冲突：${JSON.stringify(stale)}`)
      assert(readDocument(root, 'note_1')?.text === '第二版', '冲突时绝不能真的写进去')

      // 不带 rev 改已有文档：也必须冲突（否则就是静默覆盖）。
      const noRev = putDocument(root, { _id: 'note_1', text: '不带 rev' })
      assert(!noRev.ok && noRev.code === 'conflict', `更新已有文档不带 rev 必须冲突：${JSON.stringify(noRev)}`)

      // 新建却带 rev：说明拿着一条已不存在的文档在改。
      const ghost = putDocument(root, { _id: 'note_2', _rev: 'made-up-rev', text: '幽灵' })
      assert(!ghost.ok && ghost.code === 'conflict', `新建带 rev 必须冲突：${JSON.stringify(ghost)}`)
      checks.push('文档增改：每次写入换新 rev，旧 rev / 缺 rev / 幽灵 rev 一律 conflict 且不落盘')
    }

    // ---- 2. 删除 ----
    {
      const root = fresh('remove')
      const put = putDocument(root, { _id: 'a', v: 1 })
      // 带错的 rev 删：冲突。
      const badRev = removeDocument(root, { _id: 'a', _rev: 'wrong' })
      assert(!badRev.ok && badRev.code === 'conflict', `带错 rev 删除必须冲突：${JSON.stringify(badRev)}`)
      assert(readDocument(root, 'a') !== null, '冲突时不能真删')
      // 带对的 rev 删：成功。
      const okRev = removeDocument(root, { _id: 'a', _rev: put.rev })
      assert(okRev.ok, `带对 rev 删除应当成功：${JSON.stringify(okRev)}`)
      assert(readDocument(root, 'a') === null, '删掉之后应当读不到')
      // 再删一次：not-found。
      const again = removeDocument(root, 'a')
      assert(!again.ok && again.code === 'not-found', `删不存在的文档应当 not-found：${JSON.stringify(again)}`)
      // 只用 id 删（不带 rev）：无条件删。
      putDocument(root, { _id: 'b', v: 2 })
      assert(removeDocument(root, 'b').ok, '只给 id 应当无条件删除')
      checks.push('删除：带错 rev 冲突、带对 rev 成功、只给 id 无条件删、重复删回 not-found')
    }

    // ---- 3. 批量写入：逐条独立 ----
    {
      const root = fresh('bulk')
      const results = bulkWriteDocuments(root, [
        { _id: 'b1', n: 1 },
        { _id: 'b2', n: 2 },
        // 这条非法：_id 里有斜杠（会跳出目录）。
        { _id: '../escape', n: 3 },
        { _id: 'b4', n: 4 }
      ])
      assert(results.length === 4, `结果条数应当与入参一一对应：${String(results.length)}`)
      assert(results[0].ok && results[1].ok && results[3].ok, '合法的那几条应当成功')
      assert(!results[2].ok && results[2].code === 'invalid', `非法 _id 应当单独失败：${JSON.stringify(results[2])}`)
      // 关键：一条失败不能连累其它条。
      assert(listDocuments(root).length === 3, `应当落盘 3 条：${String(listDocuments(root).length)}`)
      assert(!existsSync(join(base, 'escape.json')), '带 ../ 的 _id 绝不能跳出插件目录')

      // 批量里的 _deleted 走删除。
      const deleted = bulkWriteDocuments(root, [{ _id: 'b1', _deleted: true }])
      assert(deleted[0].ok, '批量删除应当成功')
      assert(listDocuments(root).length === 2, '删除后应当只剩 2 条')

      // 非数组入参。
      const bad = bulkWriteDocuments(root, 'not-an-array')
      assert(bad.length === 1 && !bad[0].ok && bad[0].code === 'invalid', '非数组入参应当回 invalid')
      checks.push('bulkDocs：逐条独立、一条坏不连累其它、_deleted 走删除、非数组入参报 invalid')
    }

    // ---- 4. allDocs 的三种过滤 ----
    {
      const root = fresh('list')
      for (const id of ['user.1', 'user.2', 'conf.1', 'zzz']) {
        putDocument(root, { _id: id, v: id })
      }
      // 全量。
      assert(listDocuments(root).length === 4, '不带过滤应当返回全部')
      // 前缀。
      const users = listDocuments(root, 'user.')
      assert(users.length === 2, `前缀过滤应当命中 2 条：${String(users.length)}`)
      assert(users.every((doc) => doc._id.startsWith('user.')), '前缀过滤不能混进别的 id')
      // id 数组。
      const picked = listDocuments(root, ['user.1', 'zzz', '不存在的'])
      assert(picked.length === 2, `按 id 数组应当命中 2 条：${String(picked.length)}`)
      // 顺序稳定：按 _id 升序。
      const all = listDocuments(root).map((doc) => doc._id)
      assert(JSON.stringify(all) === JSON.stringify([...all].sort()), `顺序应当按 _id 升序稳定：${JSON.stringify(all)}`)
      // 空目录 / 不存在的目录都不该抛。
      assert(listDocuments(fresh('never-created')).length === 0, '目录不存在时应当回空数组，不能抛')
      checks.push('allDocs：全量 / 前缀 / id 数组三种过滤，顺序按 _id 升序稳定')
    }

    // ---- 5. 单个文档的体积上限 ----
    {
      const root = fresh('docsize')
      const big = putDocument(root, { _id: 'big', blob: 'x'.repeat(MAX_DOC_BYTES + 100) })
      assert(!big.ok && big.code === 'quota', `超大文档应当 quota：${JSON.stringify(big)}`)
      assert(readDocument(root, 'big') === null, '超限的文档不能落盘')
      checks.push(`单文档超 ${String(MAX_DOC_BYTES / 1024)} KB 时回 quota，且不落盘`)
    }

    // ---- 6. 附件 ----
    {
      const root = fresh('attach')
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
      const posted = postAttachment(root, 'img.1', png, 'image/png')
      assert(posted.ok, `存附件应当成功：${JSON.stringify(posted)}`)

      const read = readAttachment(root, 'img.1')
      assert(read && Buffer.compare(read, png) === 0, '读回的字节必须与写入一致')
      assert(readAttachmentType(root, 'img.1') === 'image/png', 'MIME 应当原样读回')

      // 只建不改：再存同一个 id 必须冲突。
      const again = postAttachment(root, 'img.1', png, 'image/png')
      assert(!again.ok && again.code === 'conflict', `重复存同一附件必须冲突：${JSON.stringify(again)}`)

      // 超限。
      const oversized = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1)
      const tooBig = postAttachment(root, 'img.big', oversized, 'image/png')
      assert(!tooBig.ok && tooBig.code === 'quota', `超大附件应当 quota：${JSON.stringify(tooBig)}`)

      // 认不出的字节。
      const badData = postAttachment(root, 'img.bad', 'not-bytes', 'image/png')
      assert(!badData.ok && badData.code === 'invalid', '非字节入参应当 invalid')

      // 删除后读不到，且能重新创建（配额回收）。
      assert(removeAttachment(root, 'img.1'), '删附件应当成功')
      assert(readAttachment(root, 'img.1') === null, '删掉之后应当读不到')
      assert(readAttachmentType(root, 'img.1') === null, 'MIME 应当一起删掉')
      assert(postAttachment(root, 'img.1', png, 'image/png').ok, '删掉之后应当能重新创建同 id 附件')
      checks.push('附件：字节与 MIME 原样往返、只建不改、超限与非字节被拒、删除后可重建')
    }

    // ---- 7. 越界与脏数据 ----
    {
      const root = fresh('guard')
      /*
       * 各种非法 id 一律拒绝，且不产生文件。
       *
       * 冒号这一项是实测抓到的真实缺陷：`user:1` 这种 id 在 **Windows 上写不进文件名**——
       * NTFS 把 `:` 当备用数据流分隔符，`rename` 直接回 `EINVAL`。当初的实现允许了冒号，
       * 于是同一份插件代码在 macOS / Linux 上好好的，到 Windows 用户那里全部写入失败。
       * 现在 `_id` 只允许字母数字与 `.` `_` `-`。
       */
      for (const badId of ['', '../x', 'a/b', 'a\\b', 'user:1', 'a*b', 'a?b', 'a|b', 'x'.repeat(201), 123, null, undefined, {}]) {
        const result = putDocument(root, { _id: badId, v: 1 })
        assert(!result.ok, `非法 _id(${JSON.stringify(badId)}) 必须被拒`)
      }
      const docsDir = join(root, 'documents')
      const escaped = existsSync(docsDir) ? readdirSync(docsDir) : []
      assert(escaped.length === 0, `非法 _id 不该产生任何文件：${JSON.stringify(escaped)}`)
      assert(!existsSync(join(base, 'x.json')), '绝不能在根目录写出文件')

      // 磁盘上的损坏文件：读的时候回 null，不要让整次查询失败。
      const corruptRoot = fresh('corrupt')
      const corruptDir = join(corruptRoot, 'documents')
      require('node:fs').mkdirSync(corruptDir, { recursive: true })
      writeFileSync(join(corruptDir, 'broken.json'), '{ 这不是合法 JSON', 'utf8')
      writeFileSync(join(corruptDir, 'mismatch.json'), JSON.stringify({ _id: '别人', v: 1 }), 'utf8')
      putDocument(corruptRoot, { _id: 'good', v: 1 })
      const survivors = listDocuments(corruptRoot)
      assert(survivors.length === 1 && survivors[0]._id === 'good', `坏文件应当被跳过：${JSON.stringify(survivors.map((d) => d._id))}`)
      checks.push('越界防护：非法 _id 一律拒且不落盘；磁盘上的损坏 / 错位文件读取时被跳过')
    }

    // ---- 8. 占用统计 ----
    {
      const root = fresh('measure')
      assert(measureStorage(root) === 0, '空目录占用应当是 0')
      putDocument(root, { _id: 'm1', text: 'a'.repeat(1000) })
      const afterDoc = measureStorage(root)
      assert(afterDoc > 1000, `写入文档后应当统计到字节数：${String(afterDoc)}`)
      postAttachment(root, 'm.att', Buffer.alloc(2000), 'application/octet-stream')
      const afterAttachment = measureStorage(root)
      assert(afterAttachment > afterDoc + 2000, `附件也应当计入：${String(afterAttachment)}`)
      checks.push('占用统计包含文档与附件，且随写入增长')
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin db: 文档与附件存储验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
