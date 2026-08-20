import type { DbClient } from './db'
import { buildInsert } from './db/sql'

/**
 * 意见反馈（工单式多轮对话）。
 *
 * 一条反馈 = feedback 里的一行 + feedback_replies 里若干行。主表的 content 只存
 * 首次提交的正文，之后用户追问与管理员回复一律进回复表，按时间排成一条对话。
 *
 * 未读用两个独立的位（user_unread / admin_unread）而不是「谁最后说话」：两边各自
 * 读过就清自己那一位。用一个字段推导会在「管理员回复后用户还没看，管理员自己又
 * 点开一次」这种顺序下把用户的红点误清掉。
 */

/** 反馈类型。 */
export type FeedbackType = 'suggestion' | 'bug' | 'experience' | 'other'

/** 反馈状态。 */
export type FeedbackStatus = 'pending' | 'replied' | 'resolved' | 'closed'

/** 对话里的一条回复。 */
export type FeedbackReply = {
  id: number
  feedbackId: number
  authorId: number | null
  /** 作者昵称；管理员回复统一显示为「官方团队」，不暴露具体管理员账号。 */
  authorName: string
  authorAvatar: string | null
  isStaff: boolean
  content: string
  attachments: string[]
  createdAt: string
}

/** 反馈记录。 */
export type FeedbackRecord = {
  id: number
  userId: number
  type: FeedbackType
  title: string
  content: string
  attachments: string[]
  appVersion: string
  platform: string
  arch: string
  status: FeedbackStatus
  userUnread: boolean
  adminUnread: boolean
  replyCount: number
  lastReplyAt: string | null
  createdAt: string
  updatedAt: string
}

/** 反馈详情：记录 + 完整对话。 */
export type FeedbackDetail = FeedbackRecord & {
  replies: FeedbackReply[]
}

/** 后台列表里的反馈，额外带上提交人资料。 */
export type FeedbackListItem = FeedbackRecord & {
  username: string
  nickname: string
  email: string | null
  avatar: string | null
  userRole: string
}

/** 后台详情：详情 + 提交人资料。 */
export type FeedbackAdminDetail = FeedbackDetail & {
  username: string
  nickname: string
  email: string | null
  avatar: string | null
  userRole: string
}

type FeedbackRow = {
  id: number
  userId: number
  type: string | null
  title: string | null
  content: string | null
  attachmentsJson: string | null
  appVersion: string | null
  platform: string | null
  arch: string | null
  status: string | null
  userUnread: number | null
  adminUnread: number | null
  replyCount: number | null
  lastReplyAt: string | null
  createdAt: string
  updatedAt: string
}

type FeedbackListRow = FeedbackRow & {
  username: string | null
  nickname: string | null
  email: string | null
  avatar: string | null
  userRole: string | null
}

type FeedbackReplyRow = {
  id: number
  feedbackId: number
  authorId: number | null
  isStaff: number | null
  content: string | null
  attachmentsJson: string | null
  createdAt: string
  authorName: string | null
  authorNickname: string | null
  authorAvatar: string | null
}

/** 提交反馈的请求载荷。 */
export type FeedbackInput = {
  type: FeedbackType
  title: string
  content: string
  attachments: string[]
  appVersion: string
  platform: string
  arch: string
}

/** 追加回复的请求载荷。 */
export type FeedbackReplyInput = {
  content: string
  attachments: string[]
}

/** 带 HTTP 状态码的反馈业务错误。 */
export class FeedbackError extends Error {
  status: number

  /** 创建可直接返回给接口调用者的业务错误。 */
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** 反馈类型的中文名，用于拼错误提示与日志摘要。 */
export const FEEDBACK_TYPE_LABELS: Record<FeedbackType, string> = {
  suggestion: '功能建议',
  bug: '问题反馈',
  experience: '体验吐槽',
  other: '其他'
}

/** 反馈状态的中文名，用于日志摘要与通知文案。 */
export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  pending: '待处理',
  replied: '已回复',
  resolved: '已解决',
  closed: '已关闭'
}

const MIN_TITLE_LENGTH = 2
// 标题最短长度。
const MAX_TITLE_LENGTH = 100
// 标题最长长度。
const MIN_CONTENT_LENGTH = 10
// 正文最短长度。低于这个数基本是「不好用」这类没有信息量的填写，处理方无从下手。
const MAX_CONTENT_LENGTH = 2000
// 正文最长长度。
const MIN_REPLY_LENGTH = 1
// 回复最短长度。
const MAX_REPLY_LENGTH = 1000
// 回复最长长度。
const MAX_ATTACHMENTS = 3
// 单条反馈或回复的截图上限。
const MAX_ATTACHMENT_URL_LENGTH = 500
// 单个截图地址的长度上限，与库里的列宽同口径。
const MAX_DAILY_SUBMISSIONS = 5
// 单账号 24 小时内的新建上限。追问不计入，否则一次来回就把配额用光了。
const LIST_LIMIT_MAX = 200
// 后台列表单页上限。

/** 收敛反馈类型，未知值一律报错而不是静默改成「其他」。 */
export function normalizeFeedbackType(raw: unknown): FeedbackType {
  const value = String(raw || '').trim().toLowerCase()
  // 规范化后的类型。
  if (value === 'suggestion' || value === 'bug' || value === 'experience' || value === 'other') return value
  throw new FeedbackError(400, '反馈类型不合法')
}

/** 收敛反馈状态，未知值按待处理处理。 */
export function normalizeFeedbackStatus(raw: unknown): FeedbackStatus {
  const value = String(raw || '').trim().toLowerCase()
  // 规范化后的状态。
  return value === 'replied' || value === 'resolved' || value === 'closed' ? value : 'pending'
}

/**
 * 校验截图地址列表。
 *
 * 只收 http(s) 绝对地址：截图先经上传接口进图床，落到这里的必须已经是可直接访问的
 * 地址。放行 data: 会让整条反馈把 base64 图片一起写进数据库。
 */
function normalizeAttachments(raw: unknown, label: string): string[] {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new FeedbackError(400, `${label}格式不正确`)
  if (raw.length > MAX_ATTACHMENTS) throw new FeedbackError(400, `${label}最多 ${MAX_ATTACHMENTS} 张`)

  const urls: string[] = []
  // 规范化后的地址列表。
  for (const item of raw) {
    const url = String(item || '').trim()
    if (!url) continue
    if (url.length > MAX_ATTACHMENT_URL_LENGTH) throw new FeedbackError(400, `${label}地址过长`)
    if (!/^https?:\/\//i.test(url)) throw new FeedbackError(400, `${label}地址不合法，请重新上传`)
    if (!urls.includes(url)) urls.push(url)
  }
  return urls
}

/** 解析库里的截图 JSON，脏数据一律当没有截图。 */
function parseAttachments(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    // 解析后的值。
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => String(item || '').trim())
      .filter((item) => Boolean(item))
      .slice(0, MAX_ATTACHMENTS)
  } catch {
    return []
  }
}

/** 收敛环境信息：只留一行短文本，超长直接截断而不是报错。 */
function normalizeEnvironmentValue(raw: unknown, maxLength: number): string {
  return String(raw || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, maxLength)
}

/** 校验并规范化新建反馈的提交内容。 */
export function normalizeFeedbackInput(raw: unknown): FeedbackInput {
  const body = (raw || {}) as Record<string, unknown>
  // 请求体。
  const type = normalizeFeedbackType(body.type)
  // 反馈类型。

  const title = String(body.title || '').replace(/\s+/g, ' ').trim()
  // 标题。
  if (title.length < MIN_TITLE_LENGTH) throw new FeedbackError(400, `标题至少 ${MIN_TITLE_LENGTH} 个字`)
  if (title.length > MAX_TITLE_LENGTH) throw new FeedbackError(400, `标题不能超过 ${MAX_TITLE_LENGTH} 个字`)

  const content = String(body.content || '').replace(/\r\n/g, '\n').trim()
  // 正文。
  if (content.length < MIN_CONTENT_LENGTH) {
    throw new FeedbackError(400, `请把情况说得具体些，至少 ${MIN_CONTENT_LENGTH} 个字`)
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    throw new FeedbackError(400, `正文不能超过 ${MAX_CONTENT_LENGTH} 个字`)
  }

  const attachments = normalizeAttachments(body.attachments, '截图')
  // 截图地址列表。

  // 联系方式字段（contactType / contact）已经下线：官方一律用提交人的账号邮箱联系，
  // 邮箱从库里的 users 表联查，不接受请求体传入。
  //
  // 老版本桌面端仍然会把这两个字段带上来，这里连读都不读、一律忽略。不要改成「传了就报 400」：
  // 服务端一升级就把所有存量客户端的提交入口打死，而这个字段本来就是选填的降级项。

  return {
    type,
    title,
    content,
    attachments,
    appVersion: normalizeEnvironmentValue(body.appVersion, 50),
    platform: normalizeEnvironmentValue(body.platform, 20),
    arch: normalizeEnvironmentValue(body.arch, 20)
  }
}

/** 校验并规范化一条回复。 */
export function normalizeFeedbackReplyInput(raw: unknown): FeedbackReplyInput {
  const body = (raw || {}) as Record<string, unknown>
  // 请求体。
  const content = String(body.content || '').replace(/\r\n/g, '\n').trim()
  // 回复正文。
  if (content.length < MIN_REPLY_LENGTH) throw new FeedbackError(400, '回复内容不能为空')
  if (content.length > MAX_REPLY_LENGTH) throw new FeedbackError(400, `回复不能超过 ${MAX_REPLY_LENGTH} 个字`)
  return { content, attachments: normalizeAttachments(body.attachments, '截图') }
}

/** 把主表行转成对外记录。 */
function toRecord(row: FeedbackRow): FeedbackRecord {
  return {
    id: Number(row.id),
    userId: Number(row.userId),
    type: (String(row.type || 'other') as FeedbackType),
    title: row.title || '',
    content: row.content || '',
    attachments: parseAttachments(row.attachmentsJson),
    appVersion: row.appVersion || '',
    platform: row.platform || '',
    arch: row.arch || '',
    status: normalizeFeedbackStatus(row.status),
    userUnread: Number(row.userUnread || 0) === 1,
    adminUnread: Number(row.adminUnread || 0) === 1,
    replyCount: Number(row.replyCount || 0),
    lastReplyAt: row.lastReplyAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

/** 把回复行转成对外记录。 */
function toReply(row: FeedbackReplyRow): FeedbackReply {
  const isStaff = Number(row.isStaff || 0) === 1
  // 是否管理员回复。
  return {
    id: Number(row.id),
    feedbackId: Number(row.feedbackId),
    authorId: row.authorId == null ? null : Number(row.authorId),
    // 管理员一律显示为「官方团队」：把具体管理员的用户名摊给提交人没有必要，
    // 后台里想追责看 handled_by 与操作日志。
    authorName: isStaff ? '官方团队' : (row.authorNickname || row.authorName || '(账号已删除)'),
    authorAvatar: isStaff ? null : (row.authorAvatar || null),
    isStaff,
    content: row.content || '',
    attachments: parseAttachments(row.attachmentsJson),
    createdAt: row.createdAt
  }
}

const SELECT_COLUMNS = `item.id,
            item.user_id AS userId,
            item.feedback_type AS type,
            item.title,
            item.content,
            item.attachments_json AS attachmentsJson,
            item.app_version AS appVersion,
            item.platform,
            item.arch,
            item.status,
            item.user_unread AS userUnread,
            item.admin_unread AS adminUnread,
            item.reply_count AS replyCount,
            item.last_reply_at AS lastReplyAt,
            item.created_at AS createdAt,
            item.updated_at AS updatedAt`
// 反馈记录的公共查询列，用户视图与后台列表共用，避免两处口径漂移。

const SELECT_SUBMITTER_COLUMNS = `submitter.username,
            submitter.nickname,
            submitter.email,
            submitter.avatar,
            submitter.role AS userRole`
// 提交人资料列，仅后台视图使用。

/**
 * 转义 LIKE 的通配符。
 *
 * 关键词是后台直接输入的，里面的 `%` 与 `_` 必须当字面量看待——不转义的话搜一个 `%`
 * 会命中全部反馈，看着像是过滤失效。配套的语句里都跟着 ESCAPE '\'。
 */
function likeValue(keyword: string): string {
  return '%' + keyword.replace(/[\\%_]/g, (char) => '\\' + char) + '%'
}

/** 读取一条反馈的完整对话，按时间正序。 */
async function listReplies(db: DbClient, feedbackId: number): Promise<FeedbackReply[]> {
  const rows = await db.query<FeedbackReplyRow>(
    `SELECT reply.id,
            reply.feedback_id AS feedbackId,
            reply.author_id AS authorId,
            reply.is_staff AS isStaff,
            reply.content,
            reply.attachments_json AS attachmentsJson,
            reply.created_at AS createdAt,
            author.username AS authorName,
            author.nickname AS authorNickname,
            author.avatar AS authorAvatar
       FROM feedback_replies reply
       LEFT JOIN users author ON author.id = reply.author_id
      WHERE reply.feedback_id = ?
      ORDER BY reply.id ASC`,
    [feedbackId]
  )
  // 该反馈的全部回复。
  return rows.map(toReply)
}

/** 按 ID 读取反馈主记录，不含对话。 */
async function findFeedbackRow(db: DbClient, id: number): Promise<FeedbackRecord | null> {
  const rows = await db.query<FeedbackRow>(
    `SELECT ${SELECT_COLUMNS} FROM feedback item WHERE item.id = ? LIMIT 1`,
    [id]
  )
  // 目标反馈。
  return rows[0] ? toRecord(rows[0]) : null
}

/**
 * 读取反馈详情。
 *
 * ownerId 非空时同时校验归属：把「不是你的」和「不存在」都答成 404，避免靠枚举 ID
 * 探出别人提了多少条反馈。
 */
export async function readFeedbackDetail(
  db: DbClient,
  id: number,
  ownerId?: number
): Promise<FeedbackDetail> {
  const record = await findFeedbackRow(db, id)
  // 反馈主记录。
  if (!record) throw new FeedbackError(404, '反馈不存在或已被删除')
  if (ownerId != null && record.userId !== ownerId) throw new FeedbackError(404, '反馈不存在或已被删除')
  return { ...record, replies: await listReplies(db, id) }
}

/** 读取后台反馈详情，附带提交人资料。 */
export async function readAdminFeedbackDetail(db: DbClient, id: number): Promise<FeedbackAdminDetail> {
  const rows = await db.query<FeedbackListRow>(
    `SELECT ${SELECT_COLUMNS},
            ${SELECT_SUBMITTER_COLUMNS}
       FROM feedback item
       LEFT JOIN users submitter ON submitter.id = item.user_id
      WHERE item.id = ?
      LIMIT 1`,
    [id]
  )
  // 目标反馈与提交人。
  const row = rows[0]
  if (!row) throw new FeedbackError(404, '反馈不存在或已被删除')
  return {
    ...toRecord(row),
    replies: await listReplies(db, id),
    username: row.username || '(账号已删除)',
    nickname: row.nickname || row.username || '(账号已删除)',
    email: row.email || null,
    avatar: row.avatar || null,
    userRole: String(row.userRole || 'user')
  }
}

/**
 * 新建一条反馈。
 *
 * 24 小时内限 5 条：反馈入口在个人中心，误点连提的成本很低，而后台一旦被同一个人
 * 灌满就看不到别人的了。追问不受这个限制，否则一次来回就把配额用光。
 */
export async function createFeedback(
  db: DbClient,
  userId: number,
  input: FeedbackInput
): Promise<FeedbackDetail> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  // 24 小时前的时间点。
  const recent = await db.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM feedback WHERE user_id = ? AND created_at >= ?',
    [userId, since]
  )
  // 该用户 24 小时内的提交数。
  if (Number(recent[0]?.total || 0) >= MAX_DAILY_SUBMISSIONS) {
    throw new FeedbackError(429, `24 小时内最多提交 ${MAX_DAILY_SUBMISSIONS} 条反馈，请在已有反馈里追加补充`)
  }

  const statement = buildInsert('feedback', {
    user_id: userId,
    feedback_type: input.type,
    title: input.title,
    content: input.content,
    attachments_json: input.attachments.length ? JSON.stringify(input.attachments) : null,
    app_version: input.appVersion,
    platform: input.platform,
    arch: input.arch,
    status: 'pending',
    user_unread: 0,
    admin_unread: 1,
    reply_count: 0
  })
  // 反馈插入语句。
  const result = await db.exec(statement.sql, statement.params)
  // 插入结果，insertId 即新反馈 ID。
  const created = await findFeedbackRow(db, Number(result.insertId))
  // 刚写入的反馈。
  if (!created) throw new FeedbackError(500, '反馈提交失败，请稍后重试')
  return { ...created, replies: [] }
}

/** 读取某个用户的反馈列表，按更新时间倒序。 */
export async function listUserFeedback(db: DbClient, userId: number): Promise<FeedbackRecord[]> {
  const rows = await db.query<FeedbackRow>(
    `SELECT ${SELECT_COLUMNS}
       FROM feedback item
      WHERE item.user_id = ?
      ORDER BY item.id DESC
      LIMIT 200`,
    [userId]
  )
  // 该用户的反馈。
  return rows.map(toRecord)
}

/** 用户端未读回复的反馈条数，用于个人中心的红点。 */
export async function countUserUnread(db: DbClient, userId: number): Promise<number> {
  const rows = await db.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM feedback WHERE user_id = ? AND user_unread = 1',
    [userId]
  )
  // 未读条数。
  return Number(rows[0]?.total || 0)
}

/** 后台列表的筛选条件。 */
export type FeedbackQuery = {
  /** 只看某一状态；省略或传 all 表示全部。 */
  status?: string
  /** 只看某一类型；省略或传 all 表示全部。 */
  type?: string
  /** 在标题、正文与提交人账号里搜索。 */
  keyword?: string
  /** 只看后台未读。 */
  unreadOnly?: boolean
}

/** 后台列表的分页参数。 */
export type FeedbackPaging = {
  limit: number
  offset: number
}

/** 拼后台列表的 WHERE 条件，列表与计数共用同一份，避免翻页时总数对不上。 */
function buildAdminWhere(query: FeedbackQuery): { sql: string; params: unknown[] } {
  const clauses: string[] = []
  // WHERE 子句。
  const params: unknown[] = []
  // 绑定参数。

  const status = String(query.status || 'all').trim().toLowerCase()
  // 状态筛选。
  if (status === 'pending' || status === 'replied' || status === 'resolved' || status === 'closed') {
    clauses.push('item.status = ?')
    params.push(status)
  }

  const type = String(query.type || 'all').trim().toLowerCase()
  // 类型筛选。
  if (type === 'suggestion' || type === 'bug' || type === 'experience' || type === 'other') {
    clauses.push('item.feedback_type = ?')
    params.push(type)
  }

  if (query.unreadOnly) clauses.push('item.admin_unread = 1')

  const keyword = String(query.keyword || '').trim()
  // 搜索关键词。
  if (keyword) {
    clauses.push("(item.title LIKE ? ESCAPE '\\' OR item.content LIKE ? ESCAPE '\\' OR submitter.username LIKE ? ESCAPE '\\' OR submitter.nickname LIKE ? ESCAPE '\\')")
    const like = likeValue(keyword)
    // LIKE 模式串。
    params.push(like, like, like, like)
  }

  return { sql: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', params }
}

/**
 * 读取后台反馈列表。
 *
 * 走真正的 LIMIT / OFFSET 而不是全量拉进内存再切片：反馈是只增不减的，
 * 攒到几千条以后全量查询会把整表读进内存，而后台一次只看一屏。
 */
export async function listAdminFeedback(
  db: DbClient,
  query: FeedbackQuery,
  paging: FeedbackPaging
): Promise<FeedbackListItem[]> {
  const where = buildAdminWhere(query)
  // 筛选条件。
  const limit = Math.min(LIST_LIMIT_MAX, Math.max(1, Math.floor(paging.limit) || 50))
  // 本页条数。
  const offset = Math.max(0, Math.floor(paging.offset) || 0)
  // 偏移量。
  const rows = await db.query<FeedbackListRow>(
    `SELECT ${SELECT_COLUMNS},
            ${SELECT_SUBMITTER_COLUMNS}
       FROM feedback item
       LEFT JOIN users submitter ON submitter.id = item.user_id
      ${where.sql}
      ORDER BY item.id DESC
      LIMIT ? OFFSET ?`,
    [...where.params, limit, offset]
  )
  // 本页反馈。
  return rows.map((row) => ({
    ...toRecord(row),
    username: row.username || '(账号已删除)',
    nickname: row.nickname || row.username || '(账号已删除)',
    email: row.email || null,
    avatar: row.avatar || null,
    userRole: String(row.userRole || 'user')
  }))
}

/** 后台列表的总条数，与 listAdminFeedback 用同一份筛选条件。 */
export async function countAdminFeedback(db: DbClient, query: FeedbackQuery): Promise<number> {
  const where = buildAdminWhere(query)
  // 筛选条件。
  const rows = await db.query<{ total: number }>(
    `SELECT COUNT(*) AS total
       FROM feedback item
       LEFT JOIN users submitter ON submitter.id = item.user_id
      ${where.sql}`,
    where.params
  )
  // 总条数。
  return Number(rows[0]?.total || 0)
}

/** 各状态的反馈条数，用于后台筛选器上的计数。 */
export async function countFeedbackByStatus(db: DbClient): Promise<Record<FeedbackStatus, number>> {
  const rows = await db.query<{ status: string; total: number }>(
    'SELECT status, COUNT(*) AS total FROM feedback GROUP BY status'
  )
  // 分状态计数。
  const counts: Record<FeedbackStatus, number> = { pending: 0, replied: 0, resolved: 0, closed: 0 }
  // 初始计数。
  for (const row of rows) counts[normalizeFeedbackStatus(row.status)] = Number(row.total || 0)
  return counts
}

/** 后台待处理的反馈条数，用于概览卡片。 */
export async function countPendingFeedback(db: DbClient): Promise<number> {
  const rows = await db.query<{ total: number }>(
    "SELECT COUNT(*) AS total FROM feedback WHERE status = 'pending'"
  )
  // 待处理条数。
  return Number(rows[0]?.total || 0)
}

/** 清掉用户端未读位。读过就清，不改状态。 */
export async function markUserRead(db: DbClient, id: number, userId: number): Promise<void> {
  await db.exec('UPDATE feedback SET user_unread = 0 WHERE id = ? AND user_id = ?', [id, userId])
}

/** 清掉后台未读位。 */
export async function markAdminRead(db: DbClient, id: number): Promise<void> {
  await db.exec('UPDATE feedback SET admin_unread = 0 WHERE id = ?', [id])
}

/** 写入一条回复，并同步主表的计数与最后回复时间。 */
async function insertReply(
  db: DbClient,
  feedbackId: number,
  authorId: number,
  isStaff: boolean,
  input: FeedbackReplyInput
): Promise<string> {
  const createdAt = new Date().toISOString()
  // 回复时间，主表的 last_reply_at 用同一个值，避免两处差出几毫秒。
  const statement = buildInsert('feedback_replies', {
    feedback_id: feedbackId,
    author_id: authorId,
    is_staff: isStaff ? 1 : 0,
    content: input.content,
    attachments_json: input.attachments.length ? JSON.stringify(input.attachments) : null,
    created_at: createdAt
  })
  // 回复插入语句。
  await db.exec(statement.sql, statement.params)
  return createdAt
}

/**
 * 用户追问。
 *
 * 已解决与已关闭的单子不允许追问：那两个状态的意思就是这条对话结束了，
 * 继续往里说会让它永远停在后台队列里没人认领。要接着说就新开一条。
 */
export async function appendUserReply(
  db: DbClient,
  id: number,
  userId: number,
  input: FeedbackReplyInput
): Promise<FeedbackDetail> {
  const current = await findFeedbackRow(db, id)
  // 目标反馈。
  if (!current || current.userId !== userId) throw new FeedbackError(404, '反馈不存在或已被删除')
  if (current.status === 'resolved' || current.status === 'closed') {
    throw new FeedbackError(409, `这条反馈已${FEEDBACK_STATUS_LABELS[current.status]}，如仍有问题请新建一条`)
  }

  const createdAt = await insertReply(db, id, userId, false, input)
  // 本次回复时间。
  // 追问把状态推回待处理：管理员回过一轮后用户又提出新情况，这条单子重新需要人看。
  await db.exec(
    `UPDATE feedback
        SET status = 'pending', admin_unread = 1, user_unread = 0,
            reply_count = reply_count + 1, last_reply_at = ?
      WHERE id = ?`,
    [createdAt, id]
  )
  return readFeedbackDetail(db, id, userId)
}

/**
 * 管理员回复。
 *
 * nextStatus 允许顺带把单子标成已解决或已关闭：绝大多数回复就是最后一句话，
 * 分两次请求会让「回复完忘了改状态」的单子堆在待处理里。
 */
export async function appendStaffReply(
  db: DbClient,
  id: number,
  adminId: number,
  input: FeedbackReplyInput,
  nextStatus?: FeedbackStatus
): Promise<FeedbackAdminDetail> {
  const current = await findFeedbackRow(db, id)
  // 目标反馈。
  if (!current) throw new FeedbackError(404, '反馈不存在或已被删除')

  const createdAt = await insertReply(db, id, adminId, true, input)
  // 本次回复时间。
  const status = nextStatus || 'replied'
  // 回复后的状态，默认「已回复」。
  await db.exec(
    `UPDATE feedback
        SET status = ?, user_unread = 1, admin_unread = 0,
            reply_count = reply_count + 1, last_reply_at = ?, handled_by = ?
      WHERE id = ?`,
    [status, createdAt, adminId, id]
  )
  return readAdminFeedbackDetail(db, id)
}

/** 后台直接改状态（不产生对话内容）。 */
export async function updateFeedbackStatus(
  db: DbClient,
  id: number,
  status: FeedbackStatus,
  adminId: number
): Promise<FeedbackAdminDetail> {
  const current = await findFeedbackRow(db, id)
  // 目标反馈。
  if (!current) throw new FeedbackError(404, '反馈不存在或已被删除')
  if (current.status === status) {
    throw new FeedbackError(409, `这条反馈已经是「${FEEDBACK_STATUS_LABELS[status]}」`)
  }

  // 状态变化本身也要让提交人看到：标成已解决而他那边毫无动静，
  // 下次进来只会以为没人处理。
  await db.exec(
    'UPDATE feedback SET status = ?, user_unread = 1, admin_unread = 0, handled_by = ? WHERE id = ?',
    [status, adminId, id]
  )
  return readAdminFeedbackDetail(db, id)
}

/** 删除反馈及其全部回复。用于清理垃圾内容。 */
export async function deleteFeedback(db: DbClient, id: number): Promise<FeedbackRecord> {
  const current = await findFeedbackRow(db, id)
  // 目标反馈，删除前留一份用于写日志。
  if (!current) throw new FeedbackError(404, '反馈不存在或已被删除')

  // 库里没有外键（见 db/schema.ts 的表定义都不带 REFERENCES），回复要显式删，
  // 否则会留下一批指向已删反馈的孤儿行。
  await db.transaction(async (connection) => {
    await connection.exec('DELETE FROM feedback_replies WHERE feedback_id = ?', [id])
    await connection.exec('DELETE FROM feedback WHERE id = ?', [id])
  })
  return current
}

// 刻意没有 purgeUserFeedback：彻底删除账号是一个事务，反馈的清理写在 users.ts 的
// purgeUser 里跟其他关联表一起提交。单独暴露一个函数会让调用方在事务外再删一次，
// 删一半的窗口就是那样开出来的。
