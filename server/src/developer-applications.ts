import type { DbClient } from './db'
import { buildInsert } from './db/sql'

/**
 * 插件开发者申请。
 *
 * 每次提交新插一行，不覆盖历史：被驳回后允许再申请，留档才能让审核方看出这个人
 * 前后改了什么。「当前申请状态」一律取该用户 id 最大的那一行。
 */

/** 申请状态。 */
export type DeveloperApplicationStatus = 'pending' | 'approved' | 'rejected'

/** 联系方式类型。 */
export type DeveloperApplicationContactType = 'qq' | 'wechat' | 'phone'

/** 申请记录（返回给申请人本人）。 */
export type DeveloperApplicationRecord = {
  id: number
  userId: number
  plan: string
  contactType: DeveloperApplicationContactType
  contact: string
  status: DeveloperApplicationStatus
  reviewNote: string | null
  reviewedBy: number | null
  reviewedByName: string | null
  reviewedAt: string | null
  createdAt: string
}

/** 后台审核列表里的申请记录，额外带上申请人资料。 */
export type DeveloperApplicationListItem = DeveloperApplicationRecord & {
  username: string
  nickname: string
  email: string | null
  avatar: string | null
  /** 申请人当前角色，用于识别「已经是插件开发者」的历史申请。 */
  userRole: string
  /** 该申请人累计提交过几次，多次提交往往意味着前面被驳回过。 */
  attempts: number
}

type DeveloperApplicationRow = {
  id: number
  userId: number
  plan: string | null
  contactType: string | null
  contact: string | null
  status: string | null
  reviewNote: string | null
  reviewedBy: number | null
  reviewedByName: string | null
  reviewedAt: string | null
  createdAt: string
}

type DeveloperApplicationListRow = DeveloperApplicationRow & {
  username: string | null
  nickname: string | null
  email: string | null
  avatar: string | null
  userRole: string | null
  attempts: number | null
}

/** 提交申请的请求载荷。 */
export type DeveloperApplicationInput = {
  plan: string
  contactType: DeveloperApplicationContactType
  contact: string
}

/** 带 HTTP 状态码的申请业务错误。 */
export class DeveloperApplicationError extends Error {
  status: number

  /** 创建可直接返回给接口调用者的业务错误。 */
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const CONTACT_LABELS: Record<DeveloperApplicationContactType, string> = {
  qq: 'QQ',
  wechat: '微信',
  phone: '手机号'
}
// 联系方式类型的中文名，用于拼错误提示。

const CONTACT_PATTERNS: Record<DeveloperApplicationContactType, RegExp> = {
  qq: /^[1-9]\d{4,12}$/,
  // 微信号：字母开头，可含字母、数字、下划线与减号，6-20 位。
  wechat: /^[A-Za-z][-_A-Za-z0-9]{5,19}$/,
  phone: /^1[3-9]\d{9}$/
}
// 三类联系方式各自的格式，与前端提示保持同一口径。

const MIN_PLAN_LENGTH = 10
// 开发计划的最短长度。低于这个数基本是「想做插件」这类没有信息量的填写，审核方无从判断。
const MAX_PLAN_LENGTH = 2000
// 开发计划的最长长度。

/** 收敛联系方式类型，未知值一律按 QQ 处理前先报错。 */
export function normalizeContactType(raw: unknown): DeveloperApplicationContactType {
  const value = String(raw || '').trim().toLowerCase()
  // 规范化后的类型。
  if (value === 'qq' || value === 'wechat' || value === 'phone') return value
  throw new DeveloperApplicationError(400, '联系方式类型必须是 QQ、微信或手机号')
}

/** 收敛申请状态，未知值按待审核处理。 */
function normalizeStatus(raw: unknown): DeveloperApplicationStatus {
  const value = String(raw || '').trim().toLowerCase()
  // 规范化后的状态。
  return value === 'approved' || value === 'rejected' ? value : 'pending'
}

/** 校验并规范化提交内容。 */
export function normalizeApplicationInput(raw: unknown): DeveloperApplicationInput {
  const body = (raw || {}) as { plan?: unknown; contactType?: unknown; contact?: unknown }
  // 请求体。
  const plan = String(body.plan || '').replace(/\r\n/g, '\n').trim()
  // 开发计划正文。
  if (plan.length < MIN_PLAN_LENGTH) {
    throw new DeveloperApplicationError(400, `请把打算开发的插件说得具体些，至少 ${MIN_PLAN_LENGTH} 个字`)
  }
  if (plan.length > MAX_PLAN_LENGTH) {
    throw new DeveloperApplicationError(400, `插件说明不能超过 ${MAX_PLAN_LENGTH} 个字`)
  }

  const contactType = normalizeContactType(body.contactType)
  // 联系方式类型。
  const contact = String(body.contact || '').trim()
  // 联系方式内容。
  if (!contact) throw new DeveloperApplicationError(400, `请填写${CONTACT_LABELS[contactType]}`)
  if (!CONTACT_PATTERNS[contactType].test(contact)) {
    throw new DeveloperApplicationError(400, `${CONTACT_LABELS[contactType]}格式不正确`)
  }

  return { plan, contactType, contact }
}

/** 把数据库行转成对外记录。 */
function toRecord(row: DeveloperApplicationRow): DeveloperApplicationRecord {
  return {
    id: Number(row.id),
    userId: Number(row.userId),
    plan: row.plan || '',
    contactType: (String(row.contactType || 'qq') as DeveloperApplicationContactType),
    contact: row.contact || '',
    status: normalizeStatus(row.status),
    reviewNote: row.reviewNote || null,
    reviewedBy: row.reviewedBy == null ? null : Number(row.reviewedBy),
    reviewedByName: row.reviewedByName || null,
    reviewedAt: row.reviewedAt || null,
    createdAt: row.createdAt
  }
}

const SELECT_COLUMNS = `application.id,
            application.user_id AS userId,
            application.plan,
            application.contact_type AS contactType,
            application.contact,
            application.status,
            application.review_note AS reviewNote,
            application.reviewed_by AS reviewedBy,
            reviewer.username AS reviewedByName,
            application.reviewed_at AS reviewedAt,
            application.created_at AS createdAt`
// 申请记录的公共查询列，本人视图与后台列表共用，避免两处口径漂移。

/** 读取某个用户最近一次申请；从未申请过时返回 null。 */
export async function readLatestApplication(
  db: DbClient,
  userId: number
): Promise<DeveloperApplicationRecord | null> {
  const rows = await db.query<DeveloperApplicationRow>(
    `SELECT ${SELECT_COLUMNS}
       FROM developer_applications application
       LEFT JOIN users reviewer ON reviewer.id = application.reviewed_by
      WHERE application.user_id = ?
      ORDER BY application.id DESC
      LIMIT 1`,
    [userId]
  )
  // 该用户最新的一条申请。
  return rows[0] ? toRecord(rows[0]) : null
}

/** 按 ID 读取单条申请。 */
export async function findApplicationById(
  db: DbClient,
  id: number
): Promise<DeveloperApplicationRecord | null> {
  const rows = await db.query<DeveloperApplicationRow>(
    `SELECT ${SELECT_COLUMNS}
       FROM developer_applications application
       LEFT JOIN users reviewer ON reviewer.id = application.reviewed_by
      WHERE application.id = ?
      LIMIT 1`,
    [id]
  )
  // 目标申请。
  return rows[0] ? toRecord(rows[0]) : null
}

/**
 * 提交一条新申请。
 *
 * 同一用户已有待审记录时拒绝重复提交：审核队列里同一个人排两条，审核方无从判断
 * 该看哪一条，通过其中一条后另一条也失去意义。
 */
export async function createApplication(
  db: DbClient,
  userId: number,
  input: DeveloperApplicationInput
): Promise<DeveloperApplicationRecord> {
  const latest = await readLatestApplication(db, userId)
  // 该用户上一次申请。
  if (latest?.status === 'pending') {
    throw new DeveloperApplicationError(409, '你已有一条申请正在审核中，请等待审核结果')
  }

  const statement = buildInsert('developer_applications', {
    user_id: userId,
    plan: input.plan,
    contact_type: input.contactType,
    contact: input.contact,
    status: 'pending'
  })
  // 申请插入语句。
  await db.exec(statement.sql, statement.params)

  const created = await readLatestApplication(db, userId)
  // 刚写入的申请。
  if (!created) throw new DeveloperApplicationError(500, '申请提交失败，请稍后重试')
  return created
}

/** 后台列表的筛选条件。 */
export type DeveloperApplicationQuery = {
  /** 只看某一状态；省略或传 all 表示全部。 */
  status?: string
}

/** 读取后台审核列表，按提交时间倒序。 */
export async function listApplications(
  db: DbClient,
  query: DeveloperApplicationQuery = {}
): Promise<DeveloperApplicationListItem[]> {
  const status = String(query.status || 'all').trim().toLowerCase()
  // 请求的状态筛选。
  const filtered = status === 'pending' || status === 'approved' || status === 'rejected'
  // 是否需要附加状态条件。
  const rows = await db.query<DeveloperApplicationListRow>(
    `SELECT ${SELECT_COLUMNS},
            applicant.username,
            applicant.nickname,
            applicant.email,
            applicant.avatar,
            applicant.role AS userRole,
            (SELECT COUNT(*) FROM developer_applications history WHERE history.user_id = application.user_id) AS attempts
       FROM developer_applications application
       LEFT JOIN users applicant ON applicant.id = application.user_id
       LEFT JOIN users reviewer ON reviewer.id = application.reviewed_by
      ${filtered ? 'WHERE application.status = ?' : ''}
      ORDER BY application.id DESC
      LIMIT 500`,
    filtered ? [status] : []
  )
  // 符合条件的申请。
  return rows.map((row) => ({
    ...toRecord(row),
    username: row.username || '(账号已删除)',
    nickname: row.nickname || row.username || '(账号已删除)',
    email: row.email || null,
    avatar: row.avatar || null,
    userRole: String(row.userRole || 'user'),
    attempts: Number(row.attempts || 1)
  }))
}

/** 各状态的申请条数，用于后台筛选器上的计数。 */
export async function countApplicationsByStatus(db: DbClient): Promise<Record<DeveloperApplicationStatus, number>> {
  const rows = await db.query<{ status: string; total: number }>(
    'SELECT status, COUNT(*) AS total FROM developer_applications GROUP BY status'
  )
  // 分状态计数。
  const counts: Record<DeveloperApplicationStatus, number> = { pending: 0, approved: 0, rejected: 0 }
  // 初始计数。
  for (const row of rows) counts[normalizeStatus(row.status)] = Number(row.total || 0)
  return counts
}

/**
 * 落库一次审核结论。
 *
 * 只允许处理 pending：已有结论的申请再改一次，用户那边的状态会凭空翻转，
 * 而角色变更是在调用方完成的，重复处理会让两边对不上。
 */
export async function reviewApplication(
  db: DbClient,
  id: number,
  decision: 'approved' | 'rejected',
  note: string,
  reviewerId: number
): Promise<DeveloperApplicationRecord> {
  const current = await findApplicationById(db, id)
  // 待审核的申请。
  if (!current) throw new DeveloperApplicationError(404, '申请不存在')
  if (current.status !== 'pending') {
    throw new DeveloperApplicationError(409, '该申请已被处理，请刷新后查看最新状态')
  }
  if (decision === 'rejected' && !note.trim()) {
    throw new DeveloperApplicationError(400, '驳回必须填写理由，申请人要靠它知道改什么')
  }

  await db.exec(
    `UPDATE developer_applications
        SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ?
      WHERE id = ?`,
    [decision, note.trim() || null, reviewerId, new Date().toISOString(), id]
  )

  const updated = await findApplicationById(db, id)
  // 审核后的申请。
  if (!updated) throw new DeveloperApplicationError(500, '审核结果保存失败')
  return updated
}
