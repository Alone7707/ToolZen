/**
 * 定时任务（6 级能力）的 **cron 引擎验证**。
 *
 * 与 smoke-plugin-compat.ts 的分工：
 * - 那一份验的是「能力登记与兼容性判定」——能力名、级别、老客户端拦不拦得住；
 * - 这一份直接 import 主进程的 `src/main/pluginSchedule.ts`，验的是**它真的算什么**：
 *   cron 各字段语法、日与周的 OR 语义、闰日、边界收窄。
 *
 * 为什么这几条最值得钉住：cron 的错误方式是**静默的**——表达式解析对了但语义算错
 * （比如把「日与周都受限」当成 AND 而不是 OR），任务照样会被创建、照样会触发，
 * 只是触发时间跟用户以为的不一样。那种错在真实使用里极难被发现，所以在这里钉死。
 *
 * 不需要 Electron：那个模块刻意只依赖 JS 内置，就是为了能这样直接跑。
 * 用法：npx tsx scripts/smoke-plugin-schedule.ts
 */

import { applyRunResult, computeNextRun, normalizeScheduleRecord, parseCron, validateScheduleRequest } from '../desktop-client/src/main/pluginSchedule'

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

/** 基准时刻：2026-01-15 10:30 本地时间。取一个明确的「月中」避免边界混淆。 */
const BASE = new Date(2026, 0, 15, 10, 30, 0).getTime()

/** 把毫秒时间戳转成本地时间的可读片段，断言失败时便于定位。 */
function at(ms: number | null): string {
  if (ms == null) return 'null'
  const date = new Date(ms)
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()} ${date.getHours()}:${date.getMinutes()}`
}

function run(): void {
  // ---- 1. cron 字段语法：`*` / 单值 / 范围 / 列表 / 步长 / 范围步长 ----
  {
    assert(parseCron('* * * * *') !== null, '全星号必须合法')
    assert(JSON.stringify(parseCron('0 9-18 * * *')?.hours) === JSON.stringify([9, 10, 11, 12, 13, 14, 15, 16, 17, 18]), '范围 9-18 应展开成 9..18')
    assert(JSON.stringify(parseCron('1,3,5 * * * *')?.minutes) === JSON.stringify([1, 3, 5]), '列表 1,3,5 应展开成三项')
    assert(JSON.stringify(parseCron('*/15 * * * *')?.minutes) === JSON.stringify([0, 15, 30, 45]), '步长 */15 应展开成 0,15,30,45')
    assert(JSON.stringify(parseCron('0 9-18/3 * * *')?.hours) === JSON.stringify([9, 12, 15, 18]), '范围步长 9-18/3 应展开成 9,12,15,18')
    checks.push('cron 五种字段语法都能解析（星号 / 单值 / 范围 / 列表 / 步长 / 范围步长）')
  }

  // ---- 2. 非法表达式一律返回 null，不能「猜一个意思」 ----
  {
    assert(parseCron('* * * *') === null, '4 段式必须被拒（只支持标准 5 段）')
    assert(parseCron('* * * * * *') === null, '6 段式必须被拒')
    assert(parseCron('60 * * * *') === null, '分钟越界 60 必须被拒')
    assert(parseCron('0 24 * * *') === null, '小时越界 24 必须被拒')
    assert(parseCron('a b c d e') === null, '非数字字段必须被拒')
    assert(parseCron('') === null, '空串必须被拒')
    checks.push('非法 cron（段数不对、字段越界、非数字、空串）一律返回 null')
  }

  // ---- 3. 周日归一化：7 与 0 是同一个意思 ----
  {
    assert(
      JSON.stringify(parseCron('0 0 * * 7')?.daysOfWeek) === JSON.stringify(parseCron('0 0 * * 0')?.daysOfWeek),
      '周日的 7 必须归一化成 0（两个写法结果要一致）'
    )
    checks.push('周日 7 与 0 归一化一致')
  }

  // ---- 4. computeNextRun 的基本语义 ----
  {
    const next = computeNextRun({ cron: '0 9 * * *' }, BASE)
    const date = new Date(next as number)
    assert(date.getHours() === 9 && date.getMinutes() === 0, `每天 9 点应当落在 09:00，实际 ${at(next)}`)
    assert(date.getDate() === 16, `基准是 15 日 10:30（已过 9 点），应当落在次日 16 日，实际 ${at(next)}`)
    // 严格大于：正好命中基准时刻时要取下一次，否则任务会在同一时刻被反复触发。
    assert((computeNextRun({ cron: '30 10 * * *' }, BASE) as number) > BASE, '等于 after 的时刻必须跳过（严格大于）')
    checks.push('computeNextRun 取严格晚于基准的下一次；已过今天的点时顺延到次日')
  }

  // ---- 5. 一次性任务（时间戳形态） ----
  {
    assert(computeNextRun(BASE + 60_000, BASE) === BASE + 60_000, '未来的时间戳应当原样返回')
    assert(computeNextRun(BASE - 1000, BASE) === null, '已过去的时间戳应当返回 null')
    checks.push('时间戳形态：未来原样返回、过去返回 null')
  }

  // ---- 6. startTime / endTime 边界 ----
  {
    assert(computeNextRun({ cron: '0 9 * * *', endTime: BASE - 1000 }, BASE) === null, 'endTime 已过应当返回 null（任务结束）')
    const started = computeNextRun({ cron: '0 9 * * *', startTime: new Date(2026, 1, 1).getTime() }, BASE)
    assert(started != null && new Date(started).getMonth() === 1, `startTime 之前的候选必须跳过，实际 ${at(started)}`)
    checks.push('endTime 已过即结束、startTime 之前的候选被跳过')
  }

  // ---- 7. 日与周的 OR 语义（最容易写错的一条） ----
  {
    // `0 0 1 * 1` = 每月 1 号 **或** 每周一。基准 2026-01-15（周四），
    // OR 语义下最近的应当是 1/19（周一）；若错写成 AND，就要等到 6 月才有「既是 1 号又是周一」。
    const next = computeNextRun({ cron: '0 0 1 * 1' }, BASE) as number
    assert(new Date(next).getTime() < new Date(2026, 1, 1).getTime(), `日与周都受限时必须按 OR，实际 ${at(next)}（若得到 2 月之后说明写成了 AND）`)
    // 只有日受限：按日。
    const dayOnly = computeNextRun({ cron: '0 0 1 * *' }, BASE) as number
    assert(new Date(dayOnly).getMonth() === 1 && new Date(dayOnly).getDate() === 1, `只有日受限时应取下月 1 号，实际 ${at(dayOnly)}`)
    // 只有周受限：按周。
    const weekOnly = computeNextRun({ cron: '0 0 * * 1' }, BASE) as number
    assert(new Date(weekOnly).getDay() === 1, `只有周受限时应落在周一，实际 ${at(weekOnly)}`)
    checks.push('日与周都受限时按 OR；只有一个受限时按那个来（标准 cron 语义）')
  }

  // ---- 8. 闰日与永不命中的表达式 ----
  {
    const leap = computeNextRun({ cron: '0 0 29 2 *' }, BASE) as number
    assert(leap != null && new Date(leap).getMonth() === 1 && new Date(leap).getDate() === 29, `2/29 应当能命中闰年，实际 ${at(leap)}`)
    // 2 月没有 30 号：搜索上界（4 年）内不可能命中，必须回 null 而不是死循环或抛错。
    assert(computeNextRun({ cron: '0 0 30 2 *' }, BASE) === null, '永不命中的表达式（2/30）必须返回 null')
    checks.push('闰日能命中；永不命中的表达式返回 null（不会死循环）')
  }

  // ---- 9. validateScheduleRequest 的收窄 ----
  {
    assert(validateScheduleRequest({ trigger: 1 }).ok === false, '缺 code 必须被拒')
    assert(validateScheduleRequest({ code: 'a b', trigger: 1 }).ok === false, 'code 带空格必须被拒（它要能当持久化 key）')
    assert(validateScheduleRequest({ code: 'x'.repeat(65), trigger: 1 }).ok === false, 'code 超长必须被拒')
    assert(validateScheduleRequest({ code: 'daily', trigger: Date.now() + 60_000 }).ok === true, '合法时间戳申请应通过')
    assert(validateScheduleRequest({ code: 'daily', trigger: { cron: '0 9 * * *' } }).ok === true, '合法 cron 申请应通过')
    assert(validateScheduleRequest({ code: 'daily', trigger: { cron: 'bogus' } }).ok === false, '非法 cron 必须被拒')
    assert(
      validateScheduleRequest({ code: 'x', trigger: { cron: '* * * * *', startTime: 100, endTime: 50 } }).ok === false,
      'endTime 早于 startTime 必须被拒（否则任务永远不会触发，插件却以为申请成功了）'
    )
    const titled = validateScheduleRequest({ code: 'myjob', trigger: 1 })
    assert(titled.ok && titled.value.title === 'myjob', 'title 缺失时应回落成 code')
    checks.push('申请收窄：code 字符集与长度、trigger 合法性、startTime/endTime 自洽、title 回落')
  }

  // ---- 10. normalizeScheduleRecord：坏记录丢弃而不是让整表加载失败 ----
  {
    const good = { pluginCode: 'p1', code: 'c1', title: 't', trigger: 123, successCount: 2, failCount: 1, lastRunAt: 5, lastStatus: 'success' }
    assert(normalizeScheduleRecord(good)?.pluginCode === 'p1', '合法记录应当保留 pluginCode')
    assert(normalizeScheduleRecord({ ...good, pluginCode: undefined }) === null, '缺 pluginCode 的记录必须丢弃（缺了就不知道触发时该拉起谁）')
    assert(normalizeScheduleRecord({ ...good, pluginCode: 'a b' }) === null, 'pluginCode 含非法字符必须丢弃')
    assert(normalizeScheduleRecord({ ...good, trigger: { cron: 'nope' } }) === null, '非法 cron 的记录必须丢弃')
    checks.push('持久化记录逐条收窄：坏记录丢弃，不影响其余任务加载')
  }

  // ---- 11. applyRunResult 是纯函数，且计数语义正确 ----
  {
    const record = { pluginCode: 'p', code: 'c', title: 't', trigger: 1, successCount: 3, failCount: 1, lastRunAt: null as number | null, lastStatus: null as 'success' | 'failed' | null }
    const failed = applyRunResult(record, 'failed', 999)
    assert(failed.failCount === 2 && failed.successCount === 3, `失败一次应当只动 failCount，实际 ${failed.successCount}/${failed.failCount}`)
    assert(applyRunResult(record, 'success', 999).successCount === 4, '成功一次应当只动 successCount')
    assert(failed.lastRunAt === 999 && failed.lastStatus === 'failed', '应当记下执行时刻与状态')
    assert(record.failCount === 1 && record.lastRunAt === null, '不得修改入参（调用方可能还在用它）')
    checks.push('applyRunResult 纯函数、计数与状态正确')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log(`\nplugin schedule: cron 引擎验证通过（基准时刻 ${at(BASE)}）`)
}

try {
  run()
} catch (error) {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
