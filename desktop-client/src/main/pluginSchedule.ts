/**
 * 定时任务的纯逻辑引擎（插件侧由 `schedule:request` 权限拦截，apiLevel 6）。
 *
 * ## 这个模块负责什么
 *
 * 只做两件事：**把 cron 表达式解析成可判定的时间集合**，以及**在数据进出的边界上做收窄**
 * （插件交来的申请、从磁盘读回来的记录都不可信）。真正的调度——setTimeout、持久化、
 * 到点拉起插件进程、回调投递——全在主进程接线里，不在这里。
 *
 * ## 为什么必须是纯的
 *
 * 它不读 window、不 require('electron')、不做任何 IO：输入是普通值，输出也是普通值。
 * 有两个实打实的好处——
 * - **能被烟测直接 import**：Node 里 `import { parseCron } from './pluginSchedule'` 就能跑，
 *   不必起 Electron、不必造主进程环境。cron 的日/周 OR 语义、闰日边界这些最容易写错的地方，
 *   恰恰是最需要单独测的地方，不该被环境问题挡在门外。
 * - **好推理**：纯函数没有隐藏状态，同一个输入永远同一个输出，出问题只可能出在算错，
 *   不可能出在「上次调用的残留」上。
 *
 * 时间基准一律用**本地时间**（`Date` 的本地字段），与用户对「每天 9 点」的直觉一致：
 * 用户写下 `0 9 * * *` 时想的是墙上时钟的 9 点，而不是 UTC 的 9 点。
 */

/** 触发规则：时间戳（一次性）或 cron 对象。 */
export type PluginScheduleTrigger = number | { cron: string; startTime?: number; endTime?: number }

/** 插件提交的任务申请。 */
export type PluginScheduleRequest = { code: string; title?: string; trigger: PluginScheduleTrigger }

/** 任务的持久化记录（宿主存在 AppData 里）。 */
export type PluginScheduleRecord = {
  /**
   * 申请这个任务的插件编码。
   *
   * 只有宿主持久化时才有的字段，**不下发给插件**（插件看到的 PluginScheduleInfo 里没有它——
   * 插件当然知道自己是哪个）。触发时必须靠它找到该拉起谁：任务表是全局一份，
   * 没有这个字段就只能知道「有个任务到点了」，不知道去找哪个插件。
   */
  pluginCode: string
  code: string
  title: string
  trigger: PluginScheduleTrigger
  successCount: number
  failCount: number
  lastRunAt: number | null
  lastStatus: 'success' | 'failed' | null
}

/** 返回给插件的任务信息（与 uTools getSchedules 的形状对齐）。 */
export type PluginScheduleInfo = { code: string; title: string; trigger: PluginScheduleTrigger; successCount: number; failCount: number; lastRunAt: number | null; lastStatus: 'success' | 'failed' | null }

export type PluginScheduleResult = { ok: boolean; code?: string; message?: string }

/** cron 字段解析结果：5 个字段各自允许的取值集合。 */
export type ParsedCron = { minutes: number[]; hours: number[]; daysOfMonth: number[]; months: number[]; daysOfWeek: number[] }

/** 一段 cron 的字段数。只认标准 5 段式（分 时 日 月 周）——秒级字段与 6 段式一律不收。 */
const CRON_FIELD_COUNT = 5

/** 一分钟的毫秒数。cron 的粒度就是分钟，候选时刻全落在分钟边界上。 */
const MINUTE_MS = 60000

/**
 * 搜索上界：从 after 起最多往后找 4 年。
 *
 * 4 年是按 **366 天** 算的，不是 365——`0 0 29 2 *`（闰日）这类任务，下一次命中可能要等
 * 将近 8 年里的某个 2 月 29 日，但那种表达式本来就该被当成「基本不会触发」。取 4 年
 * 是覆盖「每年都有的边界」（如 2 月 29 日最多隔 4 年一次）与「性能上界」的折中：
 * 逐分钟扫 4 年约 210 万次，纯内存运算在几十毫秒级，撞上永不命中的表达式也不至于把调度线程拖死。
 */
const SEARCH_HORIZON_MS = 4 * 366 * 24 * 60 * MINUTE_MS

/** code 的长度上限。它同时是持久化用的 key，过长没有意义，也容易撑坏文件名。 */
const SCHEDULE_CODE_MAX_LENGTH = 64

/** title 的长度上限。title 只给人看，超了直接截断，不必因此拒掉整个申请。 */
const SCHEDULE_TITLE_MAX_LENGTH = 64

/**
 * code 的字符集：字母、数字与 `_ - .`。
 *
 * 刻意收得很紧，因为 code 会被当成持久化 key 用（写进文件名 / JSON 的键）。放开空格或斜杠
 * 之类，就得在每个用到它的地方各自做转义，漏一处就是路径穿越或键冲突。与其到处补，
 * 不如在入口就只放行一组「怎么用都安全」的字符。
 */
const SCHEDULE_CODE_PATTERN = /^[A-Za-z0-9_.-]+$/

/** 每个 cron 字段的取值范围。顺序与「分 时 日 月 周」一致。 */
type CronFieldSpec = { min: number; max: number }
const CRON_FIELD_SPECS: readonly CronFieldSpec[] = [
  { min: 0, max: 59 }, // 分
  { min: 0, max: 23 }, // 时
  { min: 1, max: 31 }, // 日
  { min: 1, max: 12 }, // 月
  // 周：0-6，其中 0 是周日。上界写 7 是为了收下 `7`（许多 cron 实现里 7 也当周日），
  // 解析完成后再统一归一成 0，见 parseCron。
  { min: 0, max: 7 }
]

/** 一个字段「不受限」时的取值个数。用于判断日 / 周字段到底有没有被限制，见 matchesDay。 */
const FULL_DAYS_OF_MONTH = 31
const FULL_DAYS_OF_WEEK = 7

/** 纯数字串判定。用它而不是 Number()，是因为 Number('') 是 0、Number(' 1 ') 是 1，都会放行脏输入。 */
function isDigits(text: string): boolean {
  return /^\d+$/.test(text)
}

/**
 * 解析单个 cron 字段成**去重、升序**的取值数组；非法返回 null。
 *
 * 支持 `*`、单值 `5`、范围 `9-18`、列表 `1,3,5`、步长（星号后接 `/n`，如每 5 分钟）、范围步长 `9-18/2`，
 * 另外兼容 `5/15` 这种「从 5 起每 15」的写法（等价于 `5-<上界>/15`）——它在主流 cron 库里
 * 都有定义，拒掉它只会让从别的平台搬过来的表达式莫名失效。
 *
 * 一律先按「本字段允许的范围」校验再取值：`60 * * * *` 里的 60 超出分钟的上界 59，
 * 必须判非法而不是回绕成 0——回绕会让一个写错的表达式静默地跑成完全不同的时间表。
 */
function parseCronField(raw: string, min: number, max: number): number[] | null {
  const values = new Set<number>()
  for (const part of raw.split(',')) {
    // 空项（`1,,2` 或字段本身就是空串）直接判非法，不静默跳过。
    if (!part) return null
    const segments = part.split('/')
    if (segments.length > 2) return null
    const [rangeText, stepText] = segments

    let step = 1
    if (stepText !== undefined) {
      if (!isDigits(stepText)) return null
      step = Number(stepText)
      // 步长为 0 会让下面的循环永远走不出第一步，直接判非法。
      if (step < 1) return null
    }

    let start: number
    let end: number
    if (rangeText === '*') {
      start = min
      end = max
    } else if (rangeText.includes('-')) {
      const bounds = rangeText.split('-')
      if (bounds.length !== 2 || !isDigits(bounds[0]) || !isDigits(bounds[1])) return null
      start = Number(bounds[0])
      end = Number(bounds[1])
    } else {
      if (!isDigits(rangeText)) return null
      start = Number(rangeText)
      // 单值配步长（`5/15`）时，上界取本字段的最大值，与主流实现一致；不带步长时 end 就是它自己。
      end = stepText === undefined ? start : max
    }

    if (start < min || end > max || start > end) return null
    for (let value = start; value <= end; value += step) values.add(value)
  }
  return [...values].sort((left, right) => left - right)
}

/**
 * 解析 5 段式 cron（"分 时 日 月 周"）；不合法返回 null。
 *
 * 段数不等于 5 直接判非法：**不支持 6 段式**（秒级）。收下 6 段式等于凭空多出一个
 * 「每 10 秒跑一次」的能力，那会改变这个能力的性质（从「定时」变成「高频轮询」），
 * 也会让「插件没运行也被拉起」这件事变得极其扰民。要秒级精度的插件自己用 setTimeout。
 *
 * 周日归一化：字段里的 `7` 与 `0` 都是周日，这里统一折成 0 再排序去重，
 * 好让 `0 0 * * 7` 与 `0 0 * * 0` 得到完全相同的集合——调用方与持久化都不必再操心两种写法。
 */
export function parseCron(expression: string): ParsedCron | null {
  if (typeof expression !== 'string') return null
  // 空串 trim 后 split 会得到 ['']，长度是 1 而不是 0，会被下面的字段数校验挡下。
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== CRON_FIELD_COUNT) return null

  const parsed: number[][] = []
  for (let index = 0; index < CRON_FIELD_SPECS.length; index += 1) {
    const spec = CRON_FIELD_SPECS[index]
    const values = parseCronField(fields[index], spec.min, spec.max)
    if (!values) return null
    parsed.push(values)
  }

  const daysOfWeek = [...new Set(parsed[4].map((value) => (value === 7 ? 0 : value)))].sort((left, right) => left - right)
  return {
    minutes: parsed[0],
    hours: parsed[1],
    daysOfMonth: parsed[2],
    months: parsed[3],
    daysOfWeek
  }
}

/**
 * 日与周的判定，是 cron 里最反直觉的一条，单独拎出来写。
 *
 * 标准 cron 的规矩是：**两个字段都受限时取「或」**（`0 0 1 * 1` = 每月 1 号**或**每周一，
 * 而不是「既是 1 号又是周一」），只有一个受限时按那一个来，两个都不受限时恒真。
 * 写成「与」是最常见的错误，效果是：用户想要「每月 1 号或每周一都跑」，实际变成
 * 「只在恰好是 1 号的周一跑」——一年到头几乎不触发，且完全无声。
 *
 * 「受限」的判据是「取值个数是否覆盖了整个范围」，而不是「原文是不是 `*`」：`1-31`
 * 与 `*` 在日字段上语义完全相同，把它当成受限会让 `1-31` 与某个周字段组合时错误地
 * 走「或」——不过那种情况下日字段恒真，「或」与「与」结果一致，所以这个判据是安全的。
 */
function matchesDay(cron: ParsedCron, dayOfMonth: number, dayOfWeek: number): boolean {
  const domMatch = cron.daysOfMonth.includes(dayOfMonth)
  const dowMatch = cron.daysOfWeek.includes(dayOfWeek)
  const domRestricted = cron.daysOfMonth.length < FULL_DAYS_OF_MONTH
  const dowRestricted = cron.daysOfWeek.length < FULL_DAYS_OF_WEEK

  if (domRestricted && dowRestricted) return domMatch || dowMatch
  if (domRestricted) return domMatch
  if (dowRestricted) return dowMatch
  return domMatch && dowMatch
}

/**
 * 某个时刻是否命中这组 cron。
 *
 * 只取到**分钟**粒度：秒与毫秒不参与判定，所以候选时刻永远落在分钟边界（秒 = 0）上。
 * 先判月再判日、时、分，是因为月字段能筛掉绝大多数时刻，先把便宜且命中率低的判断放前面。
 */
function matchesCron(cron: ParsedCron, date: Date): boolean {
  if (!cron.months.includes(date.getMonth() + 1)) return false
  if (!cron.hours.includes(date.getHours())) return false
  if (!cron.minutes.includes(date.getMinutes())) return false
  return matchesDay(cron, date.getDate(), date.getDay())
}

/**
 * 算出下一次触发时间（严格大于 after 的毫秒时间戳）；已过期 / 超出 endTime / 无法命中时返回 null。
 *
 * 搜索方式是**逐分钟推进**，而不是「按字段往前后跳」。后者快，但要把月份天数、闰年、
 * 日/周 OR 这些规则再实现一遍，任何一处和 matchesCron 不一致就会算出与判定不符的结果；
 * 逐分钟推进只有一套判定逻辑（matchesCron），慢一点但**不可能和判定本身矛盾**。
 * 4 年的上界把最坏耗时钉死在这个量级，详见 SEARCH_HORIZON_MS。
 *
 * 时间戳形态的 trigger 不走 cron：它是「一次性、到点就跑」，严格大于 after 时原样返回，
 * 否则返回 null（已经过去的一次性任务没有下一次）。
 */
export function computeNextRun(trigger: PluginScheduleTrigger, after: number): number | null {
  if (!Number.isFinite(after)) return null

  if (typeof trigger === 'number') {
    if (!Number.isFinite(trigger) || trigger <= after) return null
    return trigger
  }
  if (!trigger || typeof trigger !== 'object') return null

  const cron = parseCron(trigger.cron)
  if (!cron) return null

  /*
   * 起点取「严格大于 after」与 startTime 的较大者。
   *
   * 有 startTime 且它在 after 之后时，从 startTime 起搜就够了：更早的候选本来就要被跳过，
   * 从 after 起搜只是白跑几百万次。候选时刻一律落在分钟边界上，所以再往上取整一次。
   */
  let start = after + 1
  const startTime = trigger.startTime
  if (typeof startTime === 'number' && Number.isFinite(startTime) && startTime > start) start = startTime
  let cursor = Math.ceil(start / MINUTE_MS) * MINUTE_MS

  // 上界同时受「4 年」与 endTime 约束：候选越过 endTime 就说明任务已经结束，一律回 null。
  let limit = after + SEARCH_HORIZON_MS
  const endTime = trigger.endTime
  if (typeof endTime === 'number' && Number.isFinite(endTime)) {
    if (start > endTime) return null
    if (endTime < limit) limit = endTime
  }

  // 复用同一个 Date 对象、只改时间戳，避免在百万次循环里反复 new Date。
  const date = new Date(cursor)
  while (cursor <= limit) {
    if (matchesCron(cron, date)) return cursor
    cursor += MINUTE_MS
    date.setTime(cursor)
  }
  return null
}

/**
 * 收窄可选的 startTime / endTime：没给就是 undefined，给了就必须是非负有限数字。
 *
 * null 与 undefined 一律当「没给」——插件序列化 JSON 时把可选字段写成 null 很常见，
 * 为这个判错只会让插件作者困惑。错误消息带上字段名，方便直接回给插件作者定位。
 */
function narrowOptionalTime(input: unknown, label: string): { value: number | undefined; error?: string } {
  if (input == null) return { value: undefined }
  if (typeof input !== 'number' || !Number.isFinite(input) || input < 0) {
    return { value: undefined, error: `${label} 若提供，必须是非负的有限数字` }
  }
  return { value: input }
}

/**
 * 收窄 trigger：数字（一次性时间戳）或含合法 cron 的对象。
 *
 * 对象形态会**只保留认识的字段**（cron / startTime / endTime），把插件多传的东西丢掉，
 * 免得它们一路渗进持久化记录里。
 */
function narrowTrigger(input: unknown): { ok: true; value: PluginScheduleTrigger } | { ok: false; message: string } {
  if (typeof input === 'number') {
    // 时间戳要求为正：0 或负数只可能是插件算错了，收下它等于立刻触发一次无意义的任务。
    if (!Number.isFinite(input) || input <= 0) {
      return { ok: false, message: 'trigger 为时间戳时必须是大于 0 的有限数字' }
    }
    return { ok: true, value: input }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'trigger 必须是时间戳（数字）或包含 cron 的对象' }
  }

  const body = input as Record<string, unknown>
  if (typeof body.cron !== 'string' || !parseCron(body.cron)) {
    return { ok: false, message: 'trigger.cron 必须是合法的 5 段式表达式（分 时 日 月 周）' }
  }

  const startTime = narrowOptionalTime(body.startTime, 'trigger.startTime')
  if (startTime.error) return { ok: false, message: startTime.error }
  const endTime = narrowOptionalTime(body.endTime, 'trigger.endTime')
  if (endTime.error) return { ok: false, message: endTime.error }
  // 两者都给了才比较：只给一个时，另一个方向上是开放的，无从比较。
  if (startTime.value != null && endTime.value != null && endTime.value <= startTime.value) {
    return { ok: false, message: 'trigger.endTime 必须大于 trigger.startTime' }
  }

  const value: PluginScheduleTrigger = { cron: body.cron }
  if (startTime.value != null) value.startTime = startTime.value
  if (endTime.value != null) value.endTime = endTime.value
  return { ok: true, value }
}

/**
 * 收窄 title：非字符串或空串一律回落成 code。
 *
 * 回落而不是报错，是因为 title 纯粹是给人看的标签，缺了它任务照样能跑、能列出；
 * 为一个人畜无害的字段拒掉整个申请，对插件作者是净损失。超长同理，截断即可。
 */
function narrowTitle(input: unknown, code: string): string {
  if (typeof input !== 'string') return code
  const trimmed = input.trim()
  if (!trimmed) return code
  return trimmed.length > SCHEDULE_TITLE_MAX_LENGTH ? trimmed.slice(0, SCHEDULE_TITLE_MAX_LENGTH) : trimmed
}

/**
 * 收窄插件交来的申请；不合法返回 { ok:false, message }。
 *
 * 这里是插件与宿主之间唯一的入口校验：code 要能安全当持久化 key，trigger 要能真的算出
 * 下一次触发。错误消息会**原样回给插件作者**，所以一律写中文、说清是哪个字段、错在哪，
 * 而不是抛异常或回一句「参数错误」。
 */
export function validateScheduleRequest(input: unknown): { ok: true; value: PluginScheduleRequest } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: '任务申请必须是一个对象' }
  }
  const body = input as Record<string, unknown>

  // code 不 trim：它是 key，前后空白会让 `" a"` 与 `"a"` 变成两个不同的任务，不如直接判非法。
  if (typeof body.code !== 'string' || !body.code) {
    return { ok: false, message: 'code 必填，且必须是非空字符串' }
  }
  if (body.code.length > SCHEDULE_CODE_MAX_LENGTH) {
    return { ok: false, message: `code 长度不能超过 ${SCHEDULE_CODE_MAX_LENGTH} 个字符` }
  }
  if (!SCHEDULE_CODE_PATTERN.test(body.code)) {
    return { ok: false, message: 'code 只能由字母、数字与 _ - . 组成' }
  }

  const trigger = narrowTrigger(body.trigger)
  if (!trigger.ok) return trigger

  return { ok: true, value: { code: body.code, title: narrowTitle(body.title, body.code), trigger: trigger.value } }
}

/**
 * 把一次执行结果并回记录，返回新记录（不修改入参）。
 *
 * 返回新对象而不是原地改：调度器手里可能同时握着「旧记录」与「新记录」（比如触发时已经
 * 快照了一份用于回调），原地改会让那份快照被悄悄改写。开销是复制一个小对象，可以忽略。
 */
export function applyRunResult(record: PluginScheduleRecord, status: 'success' | 'failed', at: number): PluginScheduleRecord {
  return {
    ...record,
    successCount: status === 'success' ? record.successCount + 1 : record.successCount,
    failCount: status === 'failed' ? record.failCount + 1 : record.failCount,
    lastRunAt: at,
    lastStatus: status
  }
}

/** 计数器收窄：非负整数之外的一切（负数、小数、NaN、字符串）都回落成 0，绝不让脏值渗进计数。 */
function narrowCount(input: unknown): number {
  if (typeof input !== 'number' || !Number.isFinite(input) || input < 0) return 0
  return Math.floor(input)
}

/**
 * 收窄持久化记录（从磁盘读回来的数据可能被手改过）；不合法返回 null。
 *
 * 与 validateScheduleRequest 一样是入口校验，但立场不同：这里**不报错，只判能不能用**。
 * 一条坏记录不该让整个任务列表加载失败——调用方拿到 null 就把它丢掉、继续读下一条。
 * 关键字段（code / trigger）不可修复，坏了就整条作废；次要字段（计数、时间戳、状态）
 * 坏了就回落成安全默认值，尽量保住这条任务。
 */
export function normalizeScheduleRecord(input: unknown): PluginScheduleRecord | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const body = input as Record<string, unknown>

  // code 与 trigger 是任务能不能跑的前提，任一出问题整条记录就没有保留价值。
  if (typeof body.code !== 'string' || !body.code || body.code.length > SCHEDULE_CODE_MAX_LENGTH || !SCHEDULE_CODE_PATTERN.test(body.code)) {
    return null
  }
  const trigger = narrowTrigger(body.trigger)
  if (!trigger.ok) return null

  const lastRunAt = typeof body.lastRunAt === 'number' && Number.isFinite(body.lastRunAt) ? body.lastRunAt : null
  const lastStatus = body.lastStatus === 'success' || body.lastStatus === 'failed' ? body.lastStatus : null

  // 没有 pluginCode 的记录一律丢弃：它决定了触发时该拉起谁，缺了就只是一个会空跑的任务。
  // 用与 code 相同的字符集校验——它同样会被拼进日志与查询条件，不是随手可用的自由文本。
  if (typeof body.pluginCode !== 'string' || !body.pluginCode || body.pluginCode.length > SCHEDULE_CODE_MAX_LENGTH || !SCHEDULE_CODE_PATTERN.test(body.pluginCode)) {
    return null
  }

  return {
    pluginCode: body.pluginCode,
    code: body.code,
    title: narrowTitle(body.title, body.code),
    trigger: trigger.value,
    successCount: narrowCount(body.successCount),
    failCount: narrowCount(body.failCount),
    lastRunAt,
    lastStatus
  }
}
