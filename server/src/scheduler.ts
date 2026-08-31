import { pruneLoginLogs, pruneOperationLogs } from './audit'
import { BackupBusyError, createBackup, listBackups } from './backup'
import type { DbClient } from './db'
import { getSettingNumber } from './settings'

/**
 * 后台定时任务：自动备份与日志保留期清理。
 *
 * 一个 60 秒的 tick 轮询所有任务，而不是给每项各起一个定时器：任务都是「到点了就做一次」
 * 的粗粒度活儿，最细的间隔也以小时计，60 秒的判断精度绰绰有余；而共用一个定时器意味着
 * 后台改完间隔立刻按新值判断，不必重建任何东西。
 *
 * 所有间隔都在 tick 里现读（getSettingNumber 每次都走 settings 的解析），
 * 不缓存到模块变量——后台把自动备份从「关」改成「每 6 小时」，下一个 tick 就该生效。
 */

/** 轮询间隔。任务粒度以小时计，60 秒足够，也不至于让空转占用可观的 CPU。 */
const TICK_MS = 60_000

/** 日志清理的执行间隔：一天一次。删的是超过保留期的行，跑得再勤也不会多删一条。 */
const PRUNE_INTERVAL_MS = 86_400_000

let timer: NodeJS.Timeout | null = null
// 当前的轮询定时器，null 表示没在跑。

let lastPruneAt = 0
// 上次执行日志清理的时刻（毫秒）。0 表示本进程还没跑过。

let ticking = false
// 是否有一轮 tick 正在执行。备份可能耗上几秒，期间不该再进来一轮。

/**
 * 上次自动备份的时刻，从最新备份文件的名字推出来。
 *
 * 刻意不落一张「上次执行时间」的状态表：备份文件本身就是这个状态最真实的记录，
 * 另存一份只会多出「表里说做过、目录里没有」这种对不上的可能。副作用是手动备份
 * 也会把这个时间往后推——这正是想要的，刚手动备过就没必要再自动来一份。
 *
 * 解析的是文件名里的本地时间戳而不是 mtime：mtime 会被拷贝、rsync、同步盘改写，
 * 命名规则 `toolzen-YYYYMMDD-HHmmss.db` 则是写入时定死的（见 backup.ts）。
 */
function findLastBackupTime(): number {
  const [latest] = listBackups()
  // 最新的备份文件（listBackups 已按名倒序，即时间倒序）。
  if (!latest) return 0

  const matched = /^(?:toolzen|atoolbox)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(latest.name)
  // 文件名里的时间戳分段。
  if (!matched) return 0

  const [, year, month, day, hour, minute, second] = matched.map(Number)
  // 各时间分量。月份要减 1：Date 的月份从 0 起。
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

/** 到点就做一次自动备份。间隔为 0 表示关闭，直接跳过。 */
async function runScheduledBackup(db: DbClient): Promise<void> {
  const hours = getSettingNumber('BACKUP_SCHEDULE_HOURS')
  // 自动备份间隔，0 = 关。
  if (hours <= 0) return

  const lastAt = findLastBackupTime()
  // 上次备份时刻。
  // 一份备份都没有时先立刻做一份：新部署不必干等一个完整周期才拥有第一份副本。
  if (lastAt && Date.now() - lastAt < hours * 3_600_000) return

  try {
    const result = await createBackup(db)
    // 本次备份结果。
    const pruned = result.pruned.length ? `，清理旧备份 ${result.pruned.length} 份` : ''
    // 清理情况的后缀。
    console.log(`[scheduler] 自动备份完成：${result.file.name}${pruned}`)
  } catch (error) {
    // 撞上手动备份而已，下一个 tick 会重来，不值得当错误报。
    if (error instanceof BackupBusyError) return
    console.error('[scheduler] 自动备份失败：' + (error instanceof Error ? error.message : String(error)))
  }
}

/** 每天清理一次超过保留期的日志。保留天数为 0 的那一类跳过（prune 函数内部也会再挡一次）。 */
async function runLogRetention(db: DbClient): Promise<void> {
  if (lastPruneAt && Date.now() - lastPruneAt < PRUNE_INTERVAL_MS) return
  lastPruneAt = Date.now()

  try {
    const loginRemoved = await pruneLoginLogs(db, getSettingNumber('LOGIN_LOG_RETENTION_DAYS'))
    // 删掉的登录日志条数。
    const operationRemoved = await pruneOperationLogs(db, getSettingNumber('OPERATION_LOG_RETENTION_DAYS'))
    // 删掉的操作日志条数。
    if (loginRemoved || operationRemoved) {
      console.log(`[scheduler] 日志清理完成：登录日志 ${loginRemoved} 条，操作日志 ${operationRemoved} 条`)
    }
  } catch (error) {
    console.error('[scheduler] 日志清理失败：' + (error instanceof Error ? error.message : String(error)))
  }
}

/**
 * 一轮任务。
 *
 * 两个任务顺序执行而不是 Promise.all：都要占数据库的串行队列，并发只是让它们互相排队，
 * 还会让备份期间的 DELETE 掺进来。整个函数不抛错——它跑在定时器回调里，
 * 逃出去的 rejection 没有任何调用方能接住。
 */
async function tick(db: DbClient): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    await runScheduledBackup(db)
    await runLogRetention(db)
  } finally {
    ticking = false
  }
}

/**
 * 启动调度器。重复调用只保留一个定时器。
 *
 * `unref()` 是必需的：不解引用的话这个定时器会一直把事件循环钉住，
 * 进程收到关闭信号后要多挂 60 秒才肯退，容器重启与本地 Ctrl-C 都会明显变慢。
 *
 * 启动后不立刻跑一轮，而是等第一个 tick：进程刚起来时正忙着建表、播种、载配置，
 * 那时插一次可能长达数秒的 VACUUM INTO 只会让启动更久。
 */
export function startScheduler(db: DbClient): void {
  if (timer) return
  timer = setInterval(() => {
    void tick(db)
  }, TICK_MS)
  timer.unref()
  console.log('[scheduler] 定时任务已启动（自动备份与日志清理，每 60 秒检查一次）')
}

/** 停止调度器。测试与优雅退出用。 */
export function stopScheduler(): void {
  if (!timer) return
  clearInterval(timer)
  timer = null
}
