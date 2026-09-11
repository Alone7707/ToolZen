import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, posix, resolve, sep } from 'node:path'
import JSZip from 'jszip'
import type { DbClient } from './db'
import { getDataDir, getStorePackagesDir, resolveSqliteFile } from './db'
import { getSettingNumber } from './settings'

/**
 * 全量备份：整个 SQLite 库 + 全部插件包，打成一个 zip。
 *
 * 备份的粒度是整个库文件——不是逐表导出，也不是快照序列化。理由是这套服务只有一个
 * SQLite 库，整库副本既是最简单的形式，也是唯一能保证跨表引用一致的形式。
 *
 * 插件包必须一起走：库里的 store_plugins 只存元数据，包体在 data/store-packages 下，
 * 只备库的话还原出来是一堆「商店里看得见、点进去 404」的插件。两者分开备份也就必然
 * 对不上时间点——库是昨天的、包是前天的，还原之后版本对不起来。
 *
 * 库快照用 SQLite 的 `VACUUM INTO`，不是 `cp`：库跑在 WAL 模式下，单拷 `.db` 会丢掉
 * 尚未 checkpoint 的事务，拷出来的是一份缺了最近写入的库（这个坑在部署文档 §9.2 里也写着）。
 * `VACUUM INTO` 在一个读事务里把内容重写到新文件，产出的是已经 checkpoint 完、
 * 不依赖 `-wal` / `-shm` 的独立库文件，可以直接塞进压缩包，而且全程不用停服。
 *
 * 备份文件含全部用户的密码哈希与邮箱，等同于账号库本身——谁能把它取走，接口层要单独把关，
 * 那道闸在 main.ts 的下载接口上（只对创始人开放）。
 */

/**
 * 自动保留的份数：超出的在新建备份时按时间从旧到新删掉。
 *
 * 在调用点读而不是存成模块常量——后台改完这一项要立刻生效，固化成常量就得重启。
 * 区间与下限的理由写在 settings.ts 那条定义上。
 */
export function getBackupRetention(): number {
  return getSettingNumber('BACKUP_RETENTION')
}

/**
 * 备份文件名格式：`toolzen-20260809-142530.zip`，同一秒内重复触发时追加 `-2`、`-3`。
 *
 * 这条正则同时是**下载、删除、暂存还原三个接口的白名单**：文件名从 URL 参数进来，
 * 不匹配就直接当不存在，所以这里既不能出现路径分隔符，也不能出现 `.` 以外的通配可能。
 *
 * `.db` 是历史产物：改造前只备库，落地的是裸库文件。它们仍要能被列出、下载、删除与还原，
 * 所以扩展名是二选一；`kind` 字段把两者区分开，由 listBackups 按扩展名给出。
 */
const BACKUP_NAME_PATTERN = /^toolzen-\d{8}-\d{6}(?:-\d+)?\.(?:db|zip)$/

/** 压缩包内的清单文件名。 */
export const BACKUP_MANIFEST_NAME = 'manifest.json'

/** 压缩包内的插件包目录前缀，与磁盘上的目录同名。 */
export const BACKUP_PACKAGES_PREFIX = 'store-packages/'

/** 清单里的格式标识，用于将来格式升级时辨认。 */
export const BACKUP_FORMAT = 'toolzen-backup'

/** 当前格式版本。加字段不升版本，改结构才升。 */
export const BACKUP_FORMAT_VERSION = 1

/** 压缩包内的清单。还原前先读它，能省掉「解到一半才发现不是自家包」的尴尬。 */
export type BackupManifest = {
  format: string
  formatVersion: number
  createdAt: string
  database: { name: string; sizeBytes: number }
  packages: { root: string; fileCount: number; sizeBytes: number }
}

/** 一个备份文件。 */
export type BackupFile = {
  name: string
  sizeBytes: number
  /** 文件写完的时间（ISO 字符串）。 */
  createdAt: string
  /** `full` = 库 + 插件包的完整包；`db` = 改造前只备库的单文件。 */
  kind: 'full' | 'db'
}

/** 新建备份的结果。 */
export type CreateBackupResult = {
  file: BackupFile
  /** 因保留策略被删掉的旧备份文件名。 */
  pruned: string[]
}

/** 备份正在进行时再次触发：与真正的失败区分开，接口层映射成 409 而不是 500。 */
export class BackupBusyError extends Error {
  constructor() {
    super('已有备份正在进行，请稍后再试')
    this.name = 'BackupBusyError'
  }
}

let running = false
// 是否有备份正在进行。VACUUM INTO 本身排在数据库的串行队列上不会互相打架，
// 但两个管理员同时点，产出的是两份内容几乎一样、只差几毫秒的文件，白占一倍空间。

/** 备份目录：与库文件同在 DATA_DIR 下，Docker 只挂了这一个卷，备份跟着一起落到宿主机。 */
export function getBackupDir(): string {
  return join(getDataDir(), 'backups')
}

/** 文件名用的本地时间戳，与 scripts/db-reset.mjs 的备份命名保持一致。 */
function timestamp(): string {
  const now = new Date()
  // 当前时间。
  const pad = (value: number): string => String(value).padStart(2, '0')
  // 补零。
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** 选一个尚未占用的文件名。 */
function pickBackupName(dir: string): string {
  const base = `toolzen-${timestamp()}`
  // 不含序号的基础名。
  if (!existsSync(join(dir, `${base}.zip`))) return `${base}.zip`
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base}-${index}.zip`
    // 带序号的候选名。
    if (!existsSync(join(dir, candidate))) return candidate
  }
  throw new Error('同一秒内的备份过多，请稍后再试')
}

/** 把文件名归类。 */
function kindOf(name: string): BackupFile['kind'] {
  return name.endsWith('.zip') ? 'full' : 'db'
}

/** 读一个备份文件的元信息，不是普通文件则返回 null。 */
function describeFile(dir: string, name: string): BackupFile | null {
  const stat = statSync(join(dir, name), { throwIfNoEntry: false })
  // 文件状态。
  if (!stat || !stat.isFile()) return null
  return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString(), kind: kindOf(name) }
}

/**
 * 列出备份文件，最新的在前。
 *
 * 只认命名规则匹配的文件。目录里手工放进来的别的东西一律不列——「能在页面上看到」
 * 与「会被保留策略自动删掉」必须是同一批，否则清理时会去动用户自己放的文件。
 */
export function listBackups(): BackupFile[] {
  const dir = getBackupDir()
  // 备份目录。
  if (!existsSync(dir)) return []

  const items: BackupFile[] = []
  // 收集到的备份。
  for (const name of readdirSync(dir)) {
    if (!BACKUP_NAME_PATTERN.test(name)) continue
    const file = describeFile(dir, name)
    // 元信息。
    if (file) items.push(file)
  }

  // 文件名里的时间戳是本地时间、等宽且零填充，按名倒序即时间倒序；
  // mtime 会被拷贝、同步工具改写，用它排序反而不稳。
  // 同一秒内的 .db 与 .zip 只差扩展名，先后无所谓——保留策略按份数算，不按类型分。
  return items.sort((left, right) => (left.name < right.name ? 1 : left.name > right.name ? -1 : 0))
}

/**
 * 把外部传入的文件名解析成绝对路径，非法或不存在时返回 null。
 *
 * 两道校验刻意重复：正则已经排掉了分隔符与 `..`，后面再做一次归一化后的包含检查。
 * 文件名校验与路径拼接分处两地，将来只要有一处被放宽，另一处还能兜住。
 */
export function resolveBackupPath(name: string): string | null {
  if (!BACKUP_NAME_PATTERN.test(name)) return null

  const dir = resolve(getBackupDir())
  // 归一化后的备份目录。
  const target = resolve(dir, name)
  // 归一化后的目标路径。
  if (target !== join(dir, name) || !target.startsWith(dir + sep)) return null

  const stat = statSync(target, { throwIfNoEntry: false })
  // 文件状态。
  return stat && stat.isFile() ? target : null
}

/** 按保留策略删掉最旧的几份，返回被删掉的文件名。 */
function pruneBackups(): string[] {
  const dir = getBackupDir()
  // 备份目录。
  const stale = listBackups().slice(getBackupRetention())
  // 超出保留份数的旧备份（listBackups 已按新到旧排序）。
  const pruned: string[] = []
  // 实际删掉的文件名。

  for (const file of stale) {
    try {
      rmSync(join(dir, file.name), { force: true })
      pruned.push(file.name)
    } catch (error) {
      // 清不掉旧文件不该让这次备份失败：新文件已经写好了，那才是这次调用要的东西。
      console.warn('[backup] 旧备份清理失败 ' + file.name + '：' + (error instanceof Error ? error.message : String(error)))
    }
  }
  return pruned
}

/**
 * 清掉上次跑到一半留下的临时文件。
 *
 * 临时文件一律以 `.` 开头，而备份名永远以 `toolzen-` 开头，两者不会撞上。
 * 进程被打断时这些残骸既不匹配命名规则（列不出来、也删不掉），又实实在在占着盘，
 * 只能在这里顺手收掉。
 */
function sweepTemporaries(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (!name.startsWith('.')) continue
    try {
      rmSync(join(dir, name), { force: true, recursive: true })
    } catch {
      // 删不掉就留着，不影响这次备份。
    }
  }
}

/** 递归收集插件包目录下的全部文件，路径统一用 `/` 分隔（压缩包内的写法）。 */
function listPackageFiles(): { path: string; absolute: string; sizeBytes: number }[] {
  const root = getStorePackagesDir()
  // 插件包根目录。
  if (!existsSync(root)) return []

  const files: { path: string; absolute: string; sizeBytes: number }[] = []
  // 收集结果。

  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name)
      // 当前项的绝对路径。
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      // 相对插件包根目录的路径。
      if (entry.isDirectory()) {
        walk(absolute, relativePath)
      } else if (entry.isFile()) {
        const stat = statSync(absolute, { throwIfNoEntry: false })
        // 文件状态。
        files.push({ path: relativePath, absolute, sizeBytes: stat ? stat.size : 0 })
      }
      // 软链与其他类型一律跳过：包目录里的东西都是自己写进去的普通文件，
      // 跟着软链走会把卷外的东西也备进来。
    }
  }

  walk(root, '')
  return files
}

/** 读一个备份压缩包的清单；不是自家格式或读不动时抛出可读的错误。 */
export async function readBackupManifest(file: string): Promise<BackupManifest> {
  const archive = await JSZip.loadAsync(readFileSync(file))
  // 已打开的压缩包。
  const entry = archive.file(BACKUP_MANIFEST_NAME)
  // 清单条目。
  if (!entry) throw new Error('压缩包里没有 manifest.json，不是本服务产出的备份包')

  let parsed: BackupManifest
  // 解析后的清单。
  try {
    parsed = JSON.parse(await entry.async('string')) as BackupManifest
  } catch {
    throw new Error('压缩包里的 manifest.json 解析失败')
  }

  if (parsed?.format !== BACKUP_FORMAT) throw new Error('压缩包不是本服务的备份格式')
  if (!parsed.database?.name) throw new Error('压缩包的清单里没有数据库条目')
  return parsed
}

/**
 * 做一次全量备份：库快照 + 全部插件包，打成一个 zip。
 *
 * 全程先写临时文件、最后 rename 成正式名。中途被打断时留下的是一个 `.` 开头的残骸，
 * 既不会被 listBackups 列出来，也不会被当成一份可还原的备份——半截的压缩包比没有更糟。
 *
 * 走 `DbClient.exec` 而不是直接抓驱动句柄，于是 VACUUM 这条语句和其他所有语句排在同一条
 * 串行队列上：备份期间不会有别的写入插进来，也不必为它单开一条连接。
 * 代价是备份进行时同进程的其他数据库请求要排队等待——库不大时是毫秒级。
 *
 * 内存占用是「库 + 全部插件包」这一份的量：jszip 要拿到全部内容才能算出中央目录。
 * 这套服务的量级（单库 + 每个包上限 2MB）下不值得为流式写盘多绕一圈。
 */
export async function createBackup(db: DbClient): Promise<CreateBackupResult> {
  if (running) throw new BackupBusyError()
  running = true

  try {
    const dir = getBackupDir()
    // 备份目录。
    mkdirSync(dir, { recursive: true })
    sweepTemporaries(dir)
    const name = pickBackupName(dir)
    // 本次备份的文件名。
    const target = join(dir, name)
    // 最终文件路径。
    const partial = join(dir, `.${name}.part`)
    // 打包中途的落点。
    const snapshot = join(dir, `.${name}.db`)
    // 库快照的落点。

    await db.exec('VACUUM INTO ?', [snapshot])

    const databaseName = resolveSqliteFile().split(/[\\/]/).pop() || 'toolzen.db'
    // 库文件在压缩包里的名字，沿用部署时的实际文件名。
    const databaseBytes = readFileSync(snapshot)
    // 库快照内容。
    const packageFiles = listPackageFiles()
    // 待入包的插件文件。

    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      database: { name: databaseName, sizeBytes: databaseBytes.length },
      packages: {
        root: BACKUP_PACKAGES_PREFIX,
        fileCount: packageFiles.length,
        sizeBytes: packageFiles.reduce((total, file) => total + file.sizeBytes, 0)
      }
    }

    const zip = new JSZip()
    zip.file(BACKUP_MANIFEST_NAME, JSON.stringify(manifest, null, 2))
    zip.file(databaseName, databaseBytes)
    for (const file of packageFiles) zip.file(BACKUP_PACKAGES_PREFIX + file.path, readFileSync(file.absolute))

    writeFileSync(partial, await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
      // 逐个文件流式压进去，避免把每份内容再复制一遍到内存里。
      streamFiles: true
    }))
    rmSync(snapshot, { force: true })
    renameSync(partial, target)

    const file = describeFile(dir, name)
    // 刚写出的文件。
    if (!file) throw new Error('备份文件写入后不可读，请检查数据目录的磁盘空间与权限')

    return { file, pruned: pruneBackups() }
  } finally {
    running = false
  }
}

/** 删除一个备份文件；文件名非法或不存在时返回 false。 */
export function deleteBackup(name: string): boolean {
  const target = resolveBackupPath(name)
  // 目标文件的绝对路径。
  if (!target) return false
  rmSync(target, { force: true })
  return true
}

/** 把包内路径拼到目标目录下，越界（含 `..`、绝对路径）时返回 null。 */
export function resolveInsideDir(root: string, relativePath: string): string | null {
  const base = resolve(root)
  // 归一化后的根目录。
  const target = resolve(base, relativePath)
  // 归一化后的目标路径。
  if (target !== join(base, relativePath) || !target.startsWith(base + sep)) return null
  return target
}

/** 压缩包内的路径统一是 `/` 分隔，转成本机的写法。 */
export function fromPosixPath(relativePath: string): string {
  return relativePath.split(posix.sep).join(sep)
}
