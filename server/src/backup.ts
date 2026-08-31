import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { DbClient } from './db'
import { getDataDir } from './db'
import { getSettingNumber } from './settings'

/**
 * 数据库全量备份。
 *
 * 备份的粒度是整个库文件——不是逐表导出，也不是快照序列化。理由是这套服务只有一个
 * SQLite 库，整库副本既是最简单的形式，也是唯一能保证跨表引用一致的形式。
 *
 * 落地方式是 SQLite 的 `VACUUM INTO`，不是 `cp`：库跑在 WAL 模式下，
 * 单拷 `.db` 会丢掉尚未 checkpoint 的事务，拷出来的是一份缺了最近写入的库
 * （这个坑在部署文档 §9.2 里也写着）。`VACUUM INTO` 在一个读事务里把内容重写到新文件，
 * 产出的是已经 checkpoint 完、不依赖 `-wal` / `-shm` 的独立库文件，可以直接拿走，
 * 而且全程不用停服。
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
 * 备份文件名格式：`toolzen-20260809-142530.db`，同一秒内重复触发时追加 `-2`、`-3`。
 *
 * 这条正则同时是**下载与删除接口的白名单**：文件名从 URL 参数进来，不匹配就直接当不存在，
 * 所以这里既不能出现路径分隔符，也不能出现 `.`  以外的通配可能。
 */
const BACKUP_NAME_PATTERN = /^(?:toolzen|atoolbox)-\d{8}-\d{6}(?:-\d+)?\.db$/

/** 一个备份文件。 */
export type BackupFile = {
  name: string
  sizeBytes: number
  /** 文件写完的时间（ISO 字符串）。 */
  createdAt: string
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

/** 选一个尚未占用的文件名：VACUUM INTO 拒绝写入已存在的文件，撞名必须先躲开。 */
function pickBackupName(dir: string): string {
  const base = `toolzen-${timestamp()}`
  // 不含序号的基础名。
  if (!existsSync(join(dir, `${base}.db`))) return `${base}.db`
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base}-${index}.db`
    // 带序号的候选名。
    if (!existsSync(join(dir, candidate))) return candidate
  }
  throw new Error('同一秒内的备份过多，请稍后再试')
}

/** 读一个备份文件的元信息，不是普通文件则返回 null。 */
function describeFile(dir: string, name: string): BackupFile | null {
  const stat = statSync(join(dir, name), { throwIfNoEntry: false })
  // 文件状态。
  if (!stat || !stat.isFile()) return null
  return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() }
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
 * 做一次全量备份。
 *
 * 走 `DbClient.exec` 而不是直接抓驱动句柄，于是这条语句和其他所有语句排在同一条串行队列上：
 * 备份期间不会有别的写入插进来，也不必为它单开一条连接。
 * 代价是备份进行时同进程的其他数据库请求要排队等待——库不大时是毫秒级，
 * 真到了让人等得着急的规模，该换的是备份方式而不是这里的并发模型。
 */
export async function createBackup(db: DbClient): Promise<CreateBackupResult> {
  if (running) throw new BackupBusyError()
  running = true

  try {
    const dir = getBackupDir()
    // 备份目录。
    mkdirSync(dir, { recursive: true })
    const name = pickBackupName(dir)
    // 本次备份的文件名。

    await db.exec('VACUUM INTO ?', [join(dir, name)])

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
