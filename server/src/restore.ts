import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import JSZip from 'jszip'
import {
  BACKUP_PACKAGES_PREFIX,
  fromPosixPath,
  readBackupManifest,
  resolveInsideDir,
  type BackupFile
} from './backup'
import { getDataDir, getStorePackagesDir, resolveSqliteFile } from './db'

/**
 * 还原：后台上传或挑一份备份 → 暂存到磁盘 → **下次启动时**在开库之前换掉。
 *
 * 为什么不在服务运行中直接换库：库是整个后台的地基，换库等于把正在操作的管理员自己的
 * 账号也一并换掉。中途失败会留下一半新一半旧的状态，而后台本身就跑在这个库上——
 * 出了错连个能显示错误的地方都没有。所以拆成两段：
 *
 *   1. 暂存：把校验通过的包放进 data/restore-pending/，写一个 pending.json。这一步不碰任何现有数据。
 *   2. 应用：下次启动时、在 initDb() 之前执行。此刻没有任何请求在跑，也没有连接池，
 *      换文件是纯粹的文件操作，失败还能退回。
 *
 * 应用阶段先在临时目录里把整包解出来验一遍，全部就绪之后才开始动现有文件；
 * 动的顺序是「先把现有的挪进 pre-restore-<时间戳>/，再把新的挪到位」——同一卷上的 rename，
 * 快且原子。中途出错就把挪走的挪回来。那个 pre-restore 目录同时是留给操作者的后悔药：
 * 还原错了东西，把里面的库和插件包拷回去就行。
 *
 * 这一切换来的代价是「要重启一次」。对比之下，不重启的方案没有一个是安全的：
 * 这个进程的内存里常驻着一份数据库快照，文件被换掉之后它会若无其事地继续用旧快照写盘。
 */

/** 暂存目录名。以 `restore-` 开头，与 backups/ 并列，不参与备份的保留策略。 */
const PENDING_DIR_NAME = 'restore-pending'

/** 暂存目录里的备份本体文件名。原名只记在 pending.json 里，落盘统一用这个名字。 */
const PAYLOAD_NAME = 'payload'

/** 暂存元信息文件名。 */
const MARKER_NAME = 'pending.json'

/** 应用阶段解包用的临时目录名。以 `.` 开头，撞不上任何备份名。 */
const WORK_DIR_NAME = '.restore-work'

/** 还原改动的现有文件挪到这里存底，名字里带时间戳。 */
export const PRE_RESTORE_PREFIX = 'pre-restore-'

/** 一份已暂存的还原任务。 */
export type PendingRestore = {
  /** 原始备份文件名（页面上展示的就是它）。 */
  sourceName: string
  /** `full` = 库 + 插件包；`db` = 只换库，插件包留着不动。 */
  kind: BackupFile['kind']
  sizeBytes: number
  requestedAt: string
  requestedBy: { id: number; username: string }
}

/** 应用还原的结果，供启动日志与审计流水使用。 */
export type AppliedRestore = {
  sourceName: string
  kind: BackupFile['kind']
  requestedBy: PendingRestore['requestedBy']
  /** 现有文件挪去的存底目录，还原错了从这里找回。 */
  rollbackDir: string
  /** 换掉了几个插件包目录。 */
  packageCount: number
}

/** 暂存目录。 */
export function getPendingRestoreDir(): string {
  return join(getDataDir(), PENDING_DIR_NAME)
}

/** 暂存备份本体的绝对路径。 */
function pendingPayloadPath(): string {
  return join(getPendingRestoreDir(), PAYLOAD_NAME)
}

/** 读暂存元信息；没有暂存任务或元信息读不动时返回 null。 */
export function getPendingRestore(): PendingRestore | null {
  const marker = join(getPendingRestoreDir(), MARKER_NAME)
  // 元信息文件。
  if (!existsSync(marker) || !existsSync(pendingPayloadPath())) return null
  try {
    const parsed = JSON.parse(readFileSync(marker, 'utf8')) as PendingRestore
    // 解析结果。
    if (!parsed?.sourceName || (parsed.kind !== 'full' && parsed.kind !== 'db')) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * 暂存一份还原任务。
 *
 * 备份本体是**复制**而不是引用：被引用的那份随时可能被保留策略删掉，而暂存到下次重启
 * 之间隔着多久谁也说不准。多占一份备份的空间，换「暂存了就是暂存了」这个确定性。
 */
export function stageRestore(sourcePath: string, pending: PendingRestore): void {
  const dir = getPendingRestoreDir()
  // 暂存目录。
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  copyFileSync(sourcePath, pendingPayloadPath())
  writeFileSync(join(dir, MARKER_NAME), JSON.stringify(pending, null, 2), 'utf8')
}

/** 取消暂存。没有暂存任务时也是安全的。 */
export function cancelRestore(): void {
  rmSync(getPendingRestoreDir(), { recursive: true, force: true })
}

/** 校验一个文件是不是可用的 SQLite 库（前 16 字节是固定魔数）。 */
function assertSqliteFile(file: string, label: string): void {
  const head = readFileSync(file).subarray(0, 15).toString('latin1')
  // 文件头。
  if (head !== 'SQLite format 3') throw new Error(`${label}不是有效的 SQLite 库文件`)
}

/**
 * 把完整包解到工作目录，返回解出来的库文件与插件包目录。
 *
 * 全部解完才返回，中途任何一步不合格就抛错——此时现有数据一个字节都没动过。
 */
async function unpackFullBackup(payload: string, workDir: string): Promise<{ database: string; packages: string }> {
  const manifest = await readBackupManifest(payload)
  // 包内清单。
  const archive = await JSZip.loadAsync(readFileSync(payload))
  // 已打开的压缩包。

  const databaseEntry = archive.file(manifest.database.name)
  // 库条目。
  if (!databaseEntry || databaseEntry.dir) throw new Error(`压缩包里找不到数据库条目 ${manifest.database.name}`)

  const outDatabase = join(workDir, 'database.db')
  // 解出来的库文件。
  writeFileSync(outDatabase, await databaseEntry.async('nodebuffer'))
  assertSqliteFile(outDatabase, '压缩包里的数据库')

  const outPackages = join(workDir, 'store-packages')
  // 解出来的插件包目录。
  mkdirSync(outPackages, { recursive: true })

  for (const [entryPath, entry] of Object.entries(archive.files)) {
    if (entry.dir) continue
    if (entryPath === manifest.database.name) continue
    if (entryPath === 'manifest.json') continue
    if (!entryPath.startsWith(BACKUP_PACKAGES_PREFIX)) {
      throw new Error(`压缩包里有多余的条目：${entryPath}`)
    }

    const relative = entryPath.slice(BACKUP_PACKAGES_PREFIX.length)
    // 相对插件包根目录的路径。
    if (!relative) continue
    const target = resolveInsideDir(outPackages, fromPosixPath(relative))
    // 解包目标路径。
    // 越界检查在这里而不是靠压缩包自觉：`..` 与绝对路径都能在 zip 条目名里出现，
    // 一个恶意或损坏的包不该有能力往数据目录外面写文件。
    if (!target) throw new Error(`压缩包里的路径越界：${entryPath}`)

    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, await entry.async('nodebuffer'))
  }

  return { database: outDatabase, packages: outPackages }
}

/** 把现有文件挪进存底目录，返回被挪走的库文件后缀与插件包目录名。 */
function stashExisting(rollbackDir: string): { databaseSuffixes: string[]; packageDirs: string[] } {
  mkdirSync(rollbackDir, { recursive: true })

  const databaseSuffixes: string[] = []
  // 挪走的库相关文件后缀（'' / '-wal' / '-shm'）。
  const database = resolveSqliteFile()
  // 库文件路径。
  // `-wal` / `-shm` 必须一起挪走：它们是**旧库**的运行期文件，留着会让 SQLite 拿新库配旧日志，
  // 比不还原更糟（部署文档 §9.3 也写着这一条）。此刻数据库还没打开，它们只可能是上次进程留下的。
  for (const suffix of ['', '-wal', '-shm']) {
    const file = database + suffix
    if (!existsSync(file)) continue
    renameSync(file, join(rollbackDir, `database${suffix}`))
    databaseSuffixes.push(suffix)
  }

  const packages = getStorePackagesDir()
  // 插件包目录。
  const packageDirs: string[] = []
  if (existsSync(packages)) {
    for (const name of readdirSync(packages)) {
      const from = join(packages, name)
      // 现有插件包目录项。
      if (!statSync(from).isDirectory()) continue
      const to = join(rollbackDir, 'store-packages', name)
      mkdirSync(dirname(to), { recursive: true })
      renameSync(from, to)
      packageDirs.push(name)
    }
  }

  return { databaseSuffixes, packageDirs }
}

/** 把存底目录里的东西挪回去。仅在应用阶段出错时调用。 */
function restoreStash(rollbackDir: string, stashed: { databaseSuffixes: string[]; packageDirs: string[] }): void {
  const database = resolveSqliteFile()
  // 库文件路径。
  for (const suffix of stashed.databaseSuffixes) {
    const from = join(rollbackDir, `database${suffix}`)
    // 存底文件。
    if (existsSync(from)) renameSync(from, database + suffix)
  }

  const packages = getStorePackagesDir()
  // 插件包目录。
  for (const name of stashed.packageDirs) {
    const from = join(rollbackDir, 'store-packages', name)
    // 存底的插件包目录。
    if (!existsSync(from)) continue
    mkdirSync(packages, { recursive: true })
    renameSync(from, join(packages, name))
  }
}

/**
 * 应用已暂存的还原。**必须排在 initDb() 之前调用**，否则库已经被打开，换文件毫无意义。
 *
 * 没有暂存任务时返回 null，启动流程照旧。
 */
export async function applyPendingRestore(): Promise<AppliedRestore | null> {
  const pending = getPendingRestore()
  // 待应用的任务。
  if (!pending) return null

  const payload = pendingPayloadPath()
  // 备份本体。
  const workDir = join(getDataDir(), WORK_DIR_NAME)
  // 解包工作目录。
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })

  console.log(`[restore] 发现待应用的还原：${pending.sourceName}（由 ${pending.requestedBy.username} 于 ${pending.requestedAt} 提交）`)

  try {
    // 第一步：把要落地的东西在临时目录里全部准备好并验过。这一步失败，现有数据分毫未动。
    const prepared = pending.kind === 'full'
      ? await unpackFullBackup(payload, workDir)
      : await (async () => {
        const copy = join(workDir, 'database.db')
        // 单库备份直接复制一份来验。
        copyFileSync(payload, copy)
        assertSqliteFile(copy, '备份文件')
        return { database: copy, packages: '' }
      })()

    // 第二步：动现有文件。先把旧的挪进存底目录，再把新的挪到位。
    const rollbackDir = join(getDataDir(), 'backups', `${PRE_RESTORE_PREFIX}${Date.now()}`)
    // 存底目录。放在 backups/ 下，与备份同处一地，操作者在一个地方就能找到全部后悔药。
    const stashed = stashExisting(rollbackDir)
    // 已挪走的东西。

    try {
      mkdirSync(dirname(resolveSqliteFile()), { recursive: true })
      renameSync(prepared.database, resolveSqliteFile())

      if (pending.kind === 'full') {
        // 插件包目录整个换掉：先清空再落位。此刻它已经是空目录（东西都挪进存底目录了），
        // 但仍要清一次——上一轮跑剩的空壳目录会与包内同名目录合并，混出奇怪的结构。
        const packages = getStorePackagesDir()
        rmSync(packages, { recursive: true, force: true })
        renameSync(prepared.packages, packages)
      }
    } catch (error) {
      // 半途失败：把挪走的挪回来，让这次启动回到「什么都没发生」的状态。
      console.error('[restore] 应用失败，正在回滚：' + (error instanceof Error ? error.message : String(error)))
      restoreStash(rollbackDir, stashed)
      throw error
    }

    cancelRestore()
    console.log(`[restore] 已应用 ${pending.sourceName}，换掉 ${stashed.packageDirs.length} 个插件包目录；原数据存底于 ${rollbackDir}`)

    return {
      sourceName: pending.sourceName,
      kind: pending.kind,
      requestedBy: pending.requestedBy,
      rollbackDir,
      packageCount: stashed.packageDirs.length
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

/**
 * 插件包目录改造前用的是 `process.cwd()/data/store-packages`，现在跟着 DATA_DIR 走。
 * 两者在 Docker 与本地开发下都指向同一个地方，只有「DATA_DIR 指到了别处」的部署会分家。
 *
 * 这里不做自动搬迁：把别人的文件搬来搬去比报一句警告危险得多。只提醒一句，
 * 让操作者自己把目录挪到新位置——不挪的话包会「全部消失」，那是个更难查的现象。
 */
export function warnLegacyPackagesDir(): void {
  const legacy = join(process.cwd(), 'data', 'store-packages')
  // 旧位置的插件包目录。
  const current = getStorePackagesDir()
  // 现在用的插件包目录。
  if (resolve(legacy) === resolve(current)) return
  if (!existsSync(legacy)) return
  // 只在「旧位置有东西、新位置空着」时提醒。
  //
  // 不这么收的话，冒烟脚本那类 DATA_DIR 被隔到子目录的场合每次都会报一句，而那里的
  // 旧目录本就是另一套东西；报多了这一行就没人看了，真正要命的那次也一起被忽略。
  // 反过来，新位置一旦有内容，就说明操作者已经自己搬过（或本来就有），不必再管。
  if (existsSync(current) && readdirSync(current).length > 0) return
  if (readdirSync(legacy).length === 0) return

  console.warn(`[restore] 检测到旧位置的插件包目录 ${legacy}，但当前数据目录下的 ${current} 是空的。`)
  console.warn('[restore] 插件包现在跟随 DATA_DIR。请把旧目录里的内容移到新位置，否则商店里会出现「看得见但取不到包」的插件。')
}
