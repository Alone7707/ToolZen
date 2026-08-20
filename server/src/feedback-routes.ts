import type { Express, NextFunction, Request, Response } from 'express'
import type { AdminPermission } from './admin-permissions'
import { resolveAdminPermissions } from './admin-permissions'
import type { DbClient } from './db'
import { sendFeedbackReplyMail } from './email'
import {
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_TYPE_LABELS,
  FeedbackError,
  appendStaffReply,
  appendUserReply,
  countAdminFeedback,
  countFeedbackByStatus,
  countUserUnread,
  createFeedback,
  deleteFeedback,
  listAdminFeedback,
  listUserFeedback,
  markAdminRead,
  markUserRead,
  normalizeFeedbackInput,
  normalizeFeedbackReplyInput,
  readAdminFeedbackDetail,
  readFeedbackDetail,
  updateFeedbackStatus,
  type FeedbackStatus
} from './feedback'

/**
 * 意见反馈的 HTTP 接口层：用户端提交与追问，后台查看、回复与状态流转。
 *
 * 业务规则全在 feedback.ts 里，这里只负责鉴权、解析请求、写审计日志和发通知邮件。
 * 单独成文件而不是继续堆进 main.ts，是因为那个文件已经四千多行了。
 */

/** 用户端接口需要的最小账号信息。 */
type FeedbackAuthUser = {
  id: number
  username: string
}

/** 后台接口需要的最小账号信息，role 与 adminPermissions 用于解析能力位。 */
type FeedbackAdminUser = {
  id: number
  username: string
  role?: string
  adminPermissions?: AdminPermission[] | null
}

/** 注册反馈路由所需的主服务依赖。 */
type FeedbackRouteDependencies = {
  ok: <T>(data: T, message?: string) => { code: number; message: string; data: T }
  getDb: () => DbClient
  /** 解析请求里的 Bearer Token，未登录返回 null。 */
  getAuthenticatedUser: (authorization: string | undefined) => FeedbackAuthUser | null
  /** 后台鉴权，返回 null 时它已经把 401 / 403 写进响应了。 */
  requireAdminPermission: (
    request: Request,
    response: Response,
    permission: AdminPermission
  ) => FeedbackAdminUser | null
  /**
   * 写一条 feedback 类型的操作日志。
   *
   * 走主服务注入而不是本文件直接 INSERT operation_logs：日志 ID 由请求快照的
   * max+1 分配，两条路各写一份会撞 ID，后写的把先写的覆盖掉。
   */
  appendAuditLog: (target: string, detail: string, userId: number) => Promise<void>
}

const DEFAULT_PAGE_SIZE = 20
// 后台列表默认每页条数。

/** 把反馈业务错误转成 HTTP 响应，返回是否已处理。 */
function respondFeedbackError(response: Response, caught: unknown): boolean {
  if (!(caught instanceof FeedbackError)) return false
  response.status(caught.status).json({ code: caught.status, message: caught.message, data: null })
  return true
}

/** 解析路径里的反馈 ID。 */
function parseFeedbackId(raw: unknown): number {
  const id = Number(raw)
  // 目标反馈 ID。
  if (!Number.isInteger(id) || id <= 0) throw new FeedbackError(400, '反馈 ID 不合法')
  return id
}

/**
 * 解析后台显式指定的状态。
 *
 * 刻意不用 feedback.ts 的 normalizeFeedbackStatus：那个函数把未知值收敛成 pending，
 * 对「读库里的历史值」是对的，但对管理员的一次点击是错的——把 resolved 拼错成 resolve
 * 会静默变成「重新打开这条反馈」，而界面上看不出发生了什么。
 */
function parseExplicitStatus(raw: unknown, allowed: FeedbackStatus[]): FeedbackStatus {
  const value = String(raw || '').trim().toLowerCase() as FeedbackStatus
  // 请求里的状态值。
  if (!allowed.includes(value)) {
    throw new FeedbackError(400, `状态必须是 ${allowed.join(' / ')} 之一`)
  }
  return value
}

/** 解析后台列表的分页参数，具体上限由 listAdminFeedback 收敛。 */
function parseFeedbackPaging(query: Record<string, unknown>): { limit: number; offset: number } {
  const limit = Number(query.limit)
  // 请求的每页条数。
  const offset = Number(query.offset)
  // 请求的偏移量。
  return {
    limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_PAGE_SIZE,
    offset: Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0
  }
}

/** 拼一条反馈在操作日志里的目标名。 */
function auditTarget(id: number): string {
  return `反馈 #${id}`
}

/** 注册意见反馈的用户端与后台路由。 */
export function registerFeedbackRoutes(app: Express, dependencies: FeedbackRouteDependencies): void {
  const { ok, getDb, getAuthenticatedUser, requireAdminPermission, appendAuditLog } = dependencies
  // 主服务提供的响应、数据库、鉴权与日志入口。

  /** 取当前登录用户，未登录时写 401 并返回 null。 */
  const requireUser = (request: Request, response: Response): FeedbackAuthUser | null => {
    const user = getAuthenticatedUser(request.headers.authorization)
    // 当前认证用户。
    if (user) return user
    response.status(401).json({ code: 401, message: '未登录或登录状态已过期', data: null })
    return null
  }

  /** 解析当前管理员在反馈上的能力位，下发给前端控制按钮显隐。 */
  const resolveAbilities = (admin: FeedbackAdminUser): { canReply: boolean; canDelete: boolean } => {
    const permissions = resolveAdminPermissions(admin, true)
    // 该管理员实际生效的后台权限。
    return {
      canReply: permissions.includes('feedback.reply'),
      canDelete: permissions.includes('feedback.delete')
    }
  }

  /**
   * 用户端未读反馈条数，供客户端轮询红点。
   *
   * 必须注册在 /api/user/feedback/:id 之前：Express 按注册顺序匹配，反过来写的话
   * unread 会被当成一个反馈 ID 吃掉，红点接口永远返回 400。
   */
  app.get('/api/user/feedback/unread', async (request, response, next: NextFunction) => {
    const user = requireUser(request, response)
    // 当前认证用户。
    if (!user) return
    try {
      response.json(ok({ unread: await countUserUnread(getDb(), user.id) }))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /** 用户端读取自己提交过的全部反馈。 */
  app.get('/api/user/feedback', async (request, response, next: NextFunction) => {
    const user = requireUser(request, response)
    // 当前认证用户。
    if (!user) return
    try {
      const db = getDb()
      // 当前数据库客户端。
      const [items, unread] = await Promise.all([listUserFeedback(db, user.id), countUserUnread(db, user.id)])
      // 反馈列表与未读条数。
      response.json(ok({ items, unread }))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /**
   * 用户端提交一条新反馈。
   *
   * 环境信息（版本 / 平台 / 架构）由客户端主进程填好带上来，服务端只做长度收敛。
   * 它是排查线索而不是凭据，伪造它顶多让工单里的环境写错，不值得再加一层校验。
   */
  app.post('/api/user/feedback', async (request, response, next: NextFunction) => {
    const user = requireUser(request, response)
    // 当前认证用户。
    if (!user) return
    try {
      const input = normalizeFeedbackInput(request.body)
      // 校验后的反馈内容。
      const db = getDb()
      // 当前数据库客户端。
      const item = await createFeedback(db, user.id, input)
      // 新建的反馈（含首条正文）。
      await appendAuditLog(
        auditTarget(item.id),
        `提交${FEEDBACK_TYPE_LABELS[input.type]}：${input.title}`,
        user.id
      )
      response.status(201).json(ok({ item, unread: await countUserUnread(db, user.id) }, '反馈已提交'))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /**
   * 用户端读取一条反馈的完整对话，顺手清掉未读位。
   *
   * 先读后清：readFeedbackDetail 带 ownerId，越权访问在这一步就以 404 挡住了，
   * 清未读放在它后面才不会被拿去探测别人的反馈 ID 是否存在。
   * 回包里的 userUnread 直接写 false——刚刚清掉的就是它，再查一遍库只为拿这一个布尔值。
   */
  app.get('/api/user/feedback/:id', async (request, response, next: NextFunction) => {
    const user = requireUser(request, response)
    // 当前认证用户。
    if (!user) return
    try {
      const db = getDb()
      // 当前数据库客户端。
      const id = parseFeedbackId(request.params.id)
      // 目标反馈 ID。
      const detail = await readFeedbackDetail(db, id, user.id)
      // 反馈详情。
      await markUserRead(db, id, user.id)
      response.json(ok({ item: { ...detail, userUnread: false }, unread: await countUserUnread(db, user.id) }))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /** 用户端在已有反馈下追问。 */
  app.post('/api/user/feedback/:id/replies', async (request, response, next: NextFunction) => {
    const user = requireUser(request, response)
    // 当前认证用户。
    if (!user) return
    try {
      const id = parseFeedbackId(request.params.id)
      // 目标反馈 ID。
      const input = normalizeFeedbackReplyInput(request.body)
      // 校验后的追问内容。
      const db = getDb()
      // 当前数据库客户端。
      const item = await appendUserReply(db, id, user.id, input)
      // 追问后的反馈详情。
      await appendAuditLog(auditTarget(id), `用户追问（${input.content.length} 字）`, user.id)
      response.status(201).json(ok({ item, unread: await countUserUnread(db, user.id) }, '追问已提交'))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /** 后台读取反馈列表。 */
  app.get('/api/admin/feedback', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'feedback.view')
    // 当前具备反馈查看权限的管理员。
    if (!admin) return
    try {
      const db = getDb()
      // 当前数据库客户端。
      const query = {
        status: String(request.query.status || 'all'),
        type: String(request.query.type || 'all'),
        keyword: String(request.query.keyword || ''),
        unreadOnly: String(request.query.unread || '') === '1'
      }
      // 列表筛选条件。
      const [items, total, counts] = await Promise.all([
        listAdminFeedback(db, query, parseFeedbackPaging(request.query as Record<string, unknown>)),
        countAdminFeedback(db, query),
        countFeedbackByStatus(db)
      ])
      // 本页反馈、筛选后的总条数与分状态计数。
      response.json(ok({ items, total, counts, ...resolveAbilities(admin) }))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /** 后台读取一条反馈的完整对话，顺手清掉后台未读位。 */
  app.get('/api/admin/feedback/:id', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'feedback.view')
    // 当前具备反馈查看权限的管理员。
    if (!admin) return
    try {
      const db = getDb()
      // 当前数据库客户端。
      const id = parseFeedbackId(request.params.id)
      // 目标反馈 ID。
      const detail = await readAdminFeedbackDetail(db, id)
      // 反馈详情（含提交人资料）。
      await markAdminRead(db, id)
      response.json(ok({ item: { ...detail, adminUnread: false }, ...resolveAbilities(admin) }))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /**
   * 后台回复一条反馈，可顺带把它标成已解决 / 已关闭。
   *
   * 邮件是同步等的：日志要记下发信结果，而写日志依赖请求作用域里的库快照，
   * 挪到响应之后去异步发就没有那个作用域了。代价是这个接口慢一个 SMTP 往返。
   * 发失败不影响回复本身——回复早就落库了，邮件只是顺带的提醒。
   */
  app.post('/api/admin/feedback/:id/replies', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'feedback.reply')
    // 当前具备反馈回复权限的管理员。
    if (!admin) return
    try {
      const id = parseFeedbackId(request.params.id)
      // 目标反馈 ID。
      const body = (request.body || {}) as { status?: unknown }
      // 请求体。
      const nextStatus = body.status
        ? parseExplicitStatus(body.status, ['replied', 'resolved', 'closed'])
        : undefined
      // 回复后要落到的状态，未指定时由 appendStaffReply 落到「已回复」。
      const input = normalizeFeedbackReplyInput(request.body)
      // 校验后的回复内容。
      const item = await appendStaffReply(getDb(), id, admin.id, input, nextStatus)
      // 回复后的反馈详情。

      // 收件人取库里查出来的提交人邮箱，不接受请求体传入：开放收件人等于开放中继。
      const mailError = item.email ? await sendFeedbackReplyMail(item.email, item.title, FEEDBACK_STATUS_LABELS[item.status]) : '提交人未填邮箱'
      // 邮件通知的失败原因，null 表示已发出。
      await appendAuditLog(
        auditTarget(id),
        `回复反馈并标记为${FEEDBACK_STATUS_LABELS[item.status]}${mailError ? `（邮件未发出：${mailError}）` : '（已发邮件通知）'}`,
        admin.id
      )
      response.status(201).json(ok({ item, ...resolveAbilities(admin) }, mailError ? '回复已提交，邮件通知未发出' : '回复已提交'))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /**
   * 后台直接改状态，不产生对话内容。
   *
   * 这条路刻意不发邮件：它是给「不用回复也能收尾」的场合用的（重复工单、已自行解决），
   * 每次改状态都发一封会让提交人收到一串没有内容的提醒。要通知就带一句回复走上面那条。
   */
  app.put('/api/admin/feedback/:id/status', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'feedback.reply')
    // 当前具备反馈回复权限的管理员。
    if (!admin) return
    try {
      const id = parseFeedbackId(request.params.id)
      // 目标反馈 ID。
      const status = parseExplicitStatus((request.body || {}).status, ['pending', 'replied', 'resolved', 'closed'])
      // 目标状态。
      const item = await updateFeedbackStatus(getDb(), id, status, admin.id)
      // 改完状态的反馈详情。
      await appendAuditLog(auditTarget(id), `将反馈状态改为${FEEDBACK_STATUS_LABELS[status]}`, admin.id)
      response.json(ok({ item, ...resolveAbilities(admin) }, `已标记为${FEEDBACK_STATUS_LABELS[status]}`))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })

  /** 后台删除一条反馈及其全部回复。 */
  app.delete('/api/admin/feedback/:id', async (request, response, next: NextFunction) => {
    const admin = requireAdminPermission(request, response, 'feedback.delete')
    // 当前具备反馈删除权限的管理员。
    if (!admin) return
    try {
      const id = parseFeedbackId(request.params.id)
      // 目标反馈 ID。
      const removed = await deleteFeedback(getDb(), id)
      // 被删掉的反馈，留着写日志。
      await appendAuditLog(auditTarget(id), `删除反馈「${removed.title}」及其 ${removed.replyCount} 条回复`, admin.id)
      response.json(ok({ id }, '反馈已删除'))
    } catch (caught) {
      if (!respondFeedbackError(response, caught)) next(caught)
    }
  })
}
