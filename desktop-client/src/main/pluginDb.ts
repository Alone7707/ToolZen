/**
 * 插件文档型数据库：文档（`_id` / `_rev`）与附件（二进制）。
 *
 * ## 这个模块负责什么
 *
 * 三件事：
 * 1. **文档读写**——按 `_id` 建/改/删，带 `_rev` 版本号与冲突检测；
 * 2. **批量操作**——`bulkDocs` 一次写入多条、`allDocs` 一次取回多条（全量 / 前缀 / id 列表）；
 * 3. **附件**——按 id 存二进制与 MIME，只建不改。
 *
 * ## 为什么不用 localStorage（也就是老的 `api.db`）
 *
 * 老实现是 `localStorage.setItem(key, JSON.stringify(value))`，三条硬伤：
 *
 * - **没有版本号**：两个窗口同时写同一个 key，后写者静默覆盖先写者，没有任何人知道。
 * - **没有批量**：500 条记录要循环 500 次 `JSON.parse` + 500 次落盘，一次列表页就卡住。
 * - **存不了二进制**：localStorage 只接受字符串。base64 会让体积涨 33%，而且它总共只有几 MB。
 *
 * 所以这一层换成**主进程里的文件存储**：每条文档一个 JSON 文件、每个附件一个二进制文件，
 * 按插件 code 分目录。文件粒度让「写一条」和「写一万条」的代价是线性的，也不会互相污染。
 *
 * ## 为什么这个模块不 import electron
 *
 * 与 `portScan.ts` / `pluginSchedule.ts` 同一个理由：它最容易写错的地方是**冲突检测**与
 * **批量原子性**，那正是需要单独测的地方。把 IO 的根路径当成参数传进来，烟测就能用临时目录
 * 直接跑真读写，不必起 Electron。
 *
 * 主进程接线只负责：解析出发起调用的插件 code、算出根目录、把结果原样透传。
 *
 * ## `_rev` 的语义（与 CouchDB / uTools 一致的子集）
 *
 * - 新建时宿主生成一个 rev，回写在返回结果里；
 * - **更新已有文档时必须带上当前的 `_rev`**，不带或带错一律 `conflict`；
 * - 冲突不是错误状态，是**正常的分支**——插件拿到 `conflict` 应当重新 `get` 一次、合并再写。
 *   这正是加 `_rev` 的意义：让「我读到的东西已经被别人改过了」变得可见，而不是静默覆盖。
 *
 * 删除也走同一套：`remove(id)` 不带 rev 直接删（插件明确要删），`remove({_id, _rev})` 带 rev
 * 时如果对不上就 `conflict`。两种都有用：前者是「收拾干净」，后者是「确保删的是我读到的那个」。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 一条文档。`_id` 必须由插件给；`_rev` 由宿主维护。 */
export type PluginDbDoc = {
  _id: string
  _rev?: string
  /** 删除标记：`bulkDocs` 里用它表示「删掉这条」。 */
  _deleted?: boolean
  [key: string]: unknown
}

/** 写入 / 删除的结果。 */
export type PluginDbResult = {
  ok: boolean
  id: string
  rev?: string
  /**
   * 失败原因码：
   * - `invalid`：参数不合法（_id 为空、不是字符串、文档过大等）；
   * - `conflict`：`_rev` 对不上（别人先改过了）；
   * - `not-found`：要改 / 要删的文档不存在；
   * - `quota`：超出单文档 / 单附件 / 总量限制；
   * - `failed`：落盘出错。
   */
  code?: 'invalid' | 'conflict' | 'not-found' | 'quota' | 'failed'
  message?: string
}

/** 单个文档的大小上限：1 MB（与 uTools 对齐）。 */
export const MAX_DOC_BYTES = 1024 * 1024
/** 单个附件的大小上限：10 MB（与 uTools 对齐）。 */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
/**
 * 单个插件的数据总量上限：100 MB。
 *
 * uTools 没有公开这一档，但我们必须有：附件是 10 MB 一个，没有总量限制的话，
 * 一个写循环的插件能把用户磁盘填满。超了回 `quota`，插件据此提示用户清理。
 */
export const MAX_PLUGIN_STORAGE_BYTES = 100 * 1024 * 1024

/**
 * `_id` 的合法字符集：它会变成文件名，所以必须收窄。
 *
 * **冒号不在其中。** 这是实测踩到的：`user:1` 这种 id 在 Windows 上写不进文件名——
 * NTFS 把 `:` 当备用数据流分隔符，`rename` 直接回 `EINVAL`。若放任它进来，
 * 插件在 macOS / Linux 上测得好好的，到 Windows 用户那里全部写入失败。
 *
 * 同理排除 `* ? " < > |` 这些 Windows 保留字符，以及路径分隔符。
 * 插件要表达层级就用 `.` 或 `-`（`user.1` / `user-1`）。
 */
const DOC_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/

/** 附件 id 与文档 id 同一套规则（它也变成文件名）。 */
function isValidDocId(value: unknown): value is string {
  return typeof value === 'string' && DOC_ID_PATTERN.test(value) && !value.includes('..')
}

/**
 * 一个插件的存储根目录约定：
 *
 * ```
 * <root>/documents/<id>.json     ← 文档
 * <root>/attachments/<id>.bin    ← 附件本体
 * <root>/attachments/<id>.meta   ← 附件的 MIME
 * ```
 *
 * 为什么文档存成「一条一个文件」而不是一个大 JSON：
 * 单个大文件每次写入都要整份序列化 + 重写，文档一多就变成 O(n)；而且写到一半崩了整库就废。
 * 一条一个文件时，写一条只动那一个文件，崩了也只影响那一条。
 */
function documentPath(root: string, id: string): string {
  return join(root, 'documents', id + '.json')
}

/** 附件的二进制路径。 */
function attachmentPath(root: string, id: string): string {
  return join(root, 'attachments', id + '.bin')
}

/** 附件的 MIME 路径。 */
function attachmentMetaPath(root: string, id: string): string {
  return join(root, 'attachments', id + '.meta')
}

/** 确保某个子目录存在。 */
function ensureDir(path: string): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

/**
 * 原子写文件：先写临时文件再 rename。
 *
 * `writeFileSync` 直接写目标文件时，进程在写一半被杀掉会留下一个**截断的 JSON**——
 * 下次读就会解析失败。rename 在同一分区上是原子的：要么是旧内容，要么是新内容，没有中间态。
 */
function writeFileAtomic(path: string, data: string | Buffer): void {
  const temp = path + '.tmp'
  writeFileSync(temp, data)
  renameSync(temp, path)
}

/** 生成一个 rev。用时间戳 + 随机串：不需要全局有序，只需要「每次写都不一样」。 */
function nextRev(): string {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

/** 读一条文档；不存在或已损坏时回 null。 */
export function readDocument(root: string, id: string): PluginDbDoc | null {
  if (!isValidDocId(id)) return null
  try {
    const raw = readFileSync(documentPath(root, id), 'utf8')
    const parsed = JSON.parse(raw) as PluginDbDoc
    // 逐字段确认：磁盘上的文件可能是老版本写的，也可能是用户手动改坏的。
    if (!parsed || typeof parsed !== 'object' || parsed._id !== id) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * 估算一个插件当前占用的总字节数。
 *
 * 每次写入都全量扫一遍目录，看起来笨，但这是唯一准确的做法——记一个累加计数器的话，
 * 进程崩过一次、或者用户手动删过文件，它就永久偏了。扫一次的开销与文件数成正比，
 * 而插件库通常只有几十到几百条，够快。
 */
export function measureStorage(root: string): number {
  let total = 0
  for (const sub of ['documents', 'attachments']) {
    const dir = join(root, sub)
    if (!existsSync(dir)) continue
    try {
      for (const name of readdirSync(dir)) {
        try {
          total += statSync(join(dir, name)).size
        } catch {
          // 文件在扫描期间被删掉：跳过。
        }
      }
    } catch {
      // 目录读不了：当作 0，不要因此让整个写入失败。
    }
  }
  return total
}

/** 把一条文档序列化成落盘形态；超限时回错误。 */
function serializeDocument(doc: PluginDbDoc): { ok: true; payload: string } | { ok: false; result: PluginDbResult } {
  // 插件可能塞进不可序列化的东西（函数、循环引用）。JSON.stringify 会抛，这里收成 invalid。
  let payload: string
  try {
    payload = JSON.stringify(doc)
  } catch (error) {
    return {
      ok: false,
      result: { ok: false, id: String(doc?._id || ''), code: 'invalid', message: '文档里有无法序列化的值：' + (error instanceof Error ? error.message : String(error)) }
    }
  }
  const bytes = Buffer.byteLength(payload, 'utf8')
  if (bytes > MAX_DOC_BYTES) {
    return {
      ok: false,
      result: { ok: false, id: String(doc?._id || ''), code: 'quota', message: `单个文档最大 ${String(MAX_DOC_BYTES / 1024)} KB，当前 ${String(Math.ceil(bytes / 1024))} KB` }
    }
  }
  return { ok: true, payload }
}

/**
 * 写入（新建或更新）一条文档。
 *
 * 冲突规则见文件头「`_rev` 的语义」。**新建时如果已存在同 id 的文档，按冲突处理**
 * （回 `conflict`）——否则两个插件实例同时 `put` 一个「新」文档时，后写的会静默覆盖先写的，
 * 那正是加 `_rev` 要防的事。
 */
export function putDocument(root: string, doc: unknown): PluginDbResult {
  if (!doc || typeof doc !== 'object') return { ok: false, id: '', code: 'invalid', message: '文档必须是对象' }
  const record = doc as PluginDbDoc
  if (!isValidDocId(record._id)) {
    return { ok: false, id: String(record?._id ?? ''), code: 'invalid', message: '文档 _id 只能包含字母、数字、点、下划线、冒号、连字符，长度 1-200' }
  }
  const id = record._id
  const existing = readDocument(root, id)
  const givenRev = typeof record._rev === 'string' ? record._rev : ''

  if (existing) {
    // 已有文档：必须带对 rev。
    if (!givenRev) return { ok: false, id, code: 'conflict', message: '更新已有文档必须带 _rev（先 get 一次再写）' }
    if (givenRev !== existing._rev) return { ok: false, id, code: 'conflict', message: `_rev 已过期（当前是 ${String(existing._rev)}），请先重新 get` }
  } else if (givenRev) {
    // 新建却带了 rev：说明插件拿着一条已经不存在的文档在改，这是明确的冲突信号。
    return { ok: false, id, code: 'conflict', message: '_rev 指向的文档已不存在，请按新建处理（去掉 _rev）' }
  }

  // 去掉 _deleted：正常写入的文档不该带这个标记，否则读出来会像一条已删除的。
  const { _deleted: _ignored, ...rest } = record
  const rev = nextRev()
  const next: PluginDbDoc = { ...rest, _id: id, _rev: rev }
  // `_rev` 必须排在最后写，防止插件自己传的 _rev 覆盖掉宿主生成的。
  next._rev = rev

  const serialized = serializeDocument(next)
  if (!serialized.ok) return serialized.result

  // 总量配额：先算「写入后的量」再判断，避免先写进去再回滚。
  const currentTotal = measureStorage(root)
  const previousBytes = existing ? Buffer.byteLength(JSON.stringify(existing), 'utf8') : 0
  const nextTotal = currentTotal - previousBytes + Buffer.byteLength(serialized.payload, 'utf8')
  if (nextTotal > MAX_PLUGIN_STORAGE_BYTES) {
    return { ok: false, id, code: 'quota', message: `插件数据总量超过 ${String(MAX_PLUGIN_STORAGE_BYTES / 1024 / 1024)} MB，请清理后重试` }
  }

  try {
    ensureDir(join(root, 'documents'))
    writeFileAtomic(documentPath(root, id), serialized.payload)
    return { ok: true, id, rev }
  } catch (error) {
    return { ok: false, id, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 删除一条文档。
 *
 * 入参可以是 id 字符串，也可以是文档对象。带 `_rev` 时会校验；不带就无条件删。
 */
export function removeDocument(root: string, target: unknown): PluginDbResult {
  const rawId = typeof target === 'string' ? target : (target && typeof target === 'object' ? (target as PluginDbDoc)._id : '')
  const id = typeof rawId === 'string' ? rawId : ''
  if (!isValidDocId(id)) return { ok: false, id, code: 'invalid', message: '文档 _id 不合法' }

  const existing = readDocument(root, id)
  if (!existing) return { ok: false, id, code: 'not-found', message: '文档不存在' }

  // 带了 rev 就必须对得上：这是「确认删的是我读到的那个」的用法。
  const givenRev = typeof target === 'object' && target ? (target as PluginDbDoc)._rev : undefined
  if (typeof givenRev === 'string' && givenRev !== existing._rev) {
    return { ok: false, id, code: 'conflict', message: `_rev 已过期（当前是 ${String(existing._rev)}）` }
  }

  try {
    unlinkSync(documentPath(root, id))
    return { ok: true, id }
  } catch (error) {
    return { ok: false, id, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 一次性写入多条（增/改/删）。
 *
 * **逐条独立**：一条失败不影响其它条，结果按入参顺序一一对应。这与 CouchDB 的 bulkDocs 一致，
 * 也是唯一说得通的选择——「全成或全不成」在几百条的批量里意味着一次失败就要整体重来，
 * 而插件真正需要的是「哪几条成功了、哪几条为什么失败」。
 */
export function bulkWriteDocuments(root: string, docs: unknown): PluginDbResult[] {
  if (!Array.isArray(docs)) return [{ ok: false, id: '', code: 'invalid', message: 'bulkDocs 需要数组' }]
  return docs.map((doc) => {
    if (doc && typeof doc === 'object' && (doc as PluginDbDoc)._deleted === true) return removeDocument(root, { _id: (doc as PluginDbDoc)._id })
    return putDocument(root, doc)
  })
}

/**
 * 批量读取。
 *
 * `filter` 支持三种形态（与 uTools 一致）：
 * - 省略：返回该插件的**全部**文档；
 * - 字符串：按 `_id` **前缀**过滤；
 * - 数组：按 id 逐个取（缺的跳过，不报错）。
 *
 * 返回的文档按 `_id` 升序，保证同一份数据每次读到的顺序一致——插件若拿它渲染列表，
 * 顺序乱跳是很显眼的体验问题。
 */
export function listDocuments(root: string, filter?: unknown): PluginDbDoc[] {
  const dir = join(root, 'documents')
  if (!existsSync(dir)) return []

  let ids: string[] = []
  try {
    ids = readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
  } catch {
    return []
  }

  // 不同的过滤形态先收窄成「要读哪些 id」。
  if (Array.isArray(filter)) {
    const wanted = new Set(filter.filter((item): item is string => typeof item === 'string'))
    ids = ids.filter((id) => wanted.has(id))
  } else if (typeof filter === 'string' && filter) {
    ids = ids.filter((id) => id.startsWith(filter))
  }

  const docs: PluginDbDoc[] = []
  for (const id of ids.sort()) {
    const doc = readDocument(root, id)
    // 读不出来的（损坏、半截）直接跳过，不要因为一条坏数据让整次查询失败。
    if (doc) docs.push(doc)
  }
  return docs
}

/**
 * 存一个附件。
 *
 * **只能创建，不能更新**（与 uTools 一致）：附件 id 已存在时回 `conflict`。
 * 理由是这个接口的典型用法是「一次性写入一张图 / 一个导出文件」，允许覆盖就意味着一份
 * 已经发给别人的引用可能在背后被换掉；要换内容就换个 id。
 */
export function postAttachment(root: string, id: unknown, data: unknown, type: unknown): PluginDbResult {
  const attachmentId = typeof id === 'string' ? id : ''
  if (!isValidDocId(attachmentId)) {
    return { ok: false, id: attachmentId, code: 'invalid', message: '附件 id 只能包含字母、数字、点、下划线、冒号、连字符，长度 1-200' }
  }
  const bytes = toBuffer(data)
  if (!bytes) return { ok: false, id: attachmentId, code: 'invalid', message: '附件必须是 Uint8Array / Buffer / 数字数组' }
  if (bytes.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, id: attachmentId, code: 'quota', message: `单个附件最大 ${String(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB` }
  }
  if (existsSync(attachmentPath(root, attachmentId))) {
    return { ok: false, id: attachmentId, code: 'conflict', message: '附件已存在；附件只能创建不能覆盖，要换内容请换 id' }
  }

  const total = measureStorage(root) + bytes.length
  if (total > MAX_PLUGIN_STORAGE_BYTES) {
    return { ok: false, id: attachmentId, code: 'quota', message: `插件数据总量超过 ${String(MAX_PLUGIN_STORAGE_BYTES / 1024 / 1024)} MB，请清理后重试` }
  }

  try {
    ensureDir(join(root, 'attachments'))
    writeFileAtomic(attachmentPath(root, attachmentId), bytes)
    // MIME 单独一个小文件：附件本体是纯二进制，混不进额外信息。
    writeFileAtomic(attachmentMetaPath(root, attachmentId), String(type || 'application/octet-stream').slice(0, 200))
    return { ok: true, id: attachmentId }
  } catch (error) {
    return { ok: false, id: attachmentId, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/** 读附件本体；不存在回 null。 */
export function readAttachment(root: string, id: unknown): Buffer | null {
  const attachmentId = typeof id === 'string' ? id : ''
  if (!isValidDocId(attachmentId)) return null
  try {
    return readFileSync(attachmentPath(root, attachmentId))
  } catch {
    return null
  }
}

/** 读附件的 MIME；不存在回 null。 */
export function readAttachmentType(root: string, id: unknown): string | null {
  const attachmentId = typeof id === 'string' ? id : ''
  if (!isValidDocId(attachmentId)) return null
  try {
    return readFileSync(attachmentMetaPath(root, attachmentId), 'utf8').trim() || null
  } catch {
    return null
  }
}

/** 删除一个附件（uTools 没有这个接口，但「只建不删」会让配额永远无法回收，必须有）。 */
export function removeAttachment(root: string, id: unknown): boolean {
  const attachmentId = typeof id === 'string' ? id : ''
  if (!isValidDocId(attachmentId)) return false
  try {
    if (existsSync(attachmentPath(root, attachmentId))) unlinkSync(attachmentPath(root, attachmentId))
    if (existsSync(attachmentMetaPath(root, attachmentId))) unlinkSync(attachmentMetaPath(root, attachmentId))
    return true
  } catch {
    return false
  }
}

/** 把插件交来的「字节」收窄成 Buffer；认不出来回 null。 */
function toBuffer(data: unknown): Buffer | null {
  if (data instanceof Uint8Array) return Buffer.from(data)
  if (Array.isArray(data) && data.every((item) => typeof item === 'number')) return Buffer.from(data as number[])
  // 经 IPC 过来的字节数组有时会被拆成 {0:.., 1:.., length:n} 这种类数组对象。
  if (data && typeof data === 'object' && typeof (data as { length?: unknown }).length === 'number') {
    try {
      return Buffer.from(Array.from(data as ArrayLike<number>))
    } catch {
      return null
    }
  }
  return null
}

/**
 * 清空一个插件的全部数据（卸载插件时用）。
 *
 * 不提供「按 id 批量删」的插件接口：真要清理就用 `allDocs` + `bulkDocs` 删，
 * 那是插件自己的事；这个函数是宿主在卸载时回收磁盘用的。
 */
export function clearPluginStorage(root: string): void {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    // 删不掉就算了：下次卸载还会再试。
  }
}
