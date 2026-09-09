import type { DbClient } from './db'

/**
 * 账号的软删除、回收站与恢复。
 *
 * 全部走直接 SQL，因为请求快照按 `deleted_at IS NULL` 过滤——已删除的账号根本不在那份数据里，
 * 回收站和恢复都得绕过它。同时这也是唯一改动 `deleted_at` 的地方：persistDatabase 的
 * users upsert 刻意不把这一列列进 update 名单，否则本次请求快照里那个「还在数组里」的
 * 待删用户会被写回时把标记清掉，删除静默失效。
 */

/** 回收站里的一条记录。 */
export type DeletedUserRow = {
  id: number
  username: string
  nickname: string
  email: string
  role: string
  createdAt: string
  lastLoginTime: string
  deletedAt: string
}

/** 库里的一行。 */
type RawDeletedUser = {
  id: number
  username: string | null
  nickname: string | null
  email: string | null
  role: string | null
  created_at: string | null
  last_login_time: string | null
  deleted_at: string | null
}

/**
 * 下一个可用的用户 ID。
 *
 * 必须问库要，不能用 `nextId(database.users)` 那套 max+1：快照里没有软删除的账号，
 * 若删掉的正好是 ID 最大那个，max+1 会算出一个已被占用的 ID。接着 users 的 upsert
 * 撞上 `ON CONFLICT(id)`，把那条软删除的行整个覆盖掉——而 deleted_at 不在 update 名单里，
 * 新账号一落库就是「已删除」状态，列表里查不到，人还以为建号失败了。
 *
 * 水位还要算上两张日志表的 user_id，因为 purgeUser 刻意不删它们（审计轨迹不跟着被审计
 * 的对象一起消失）。只看 users.id 的话，彻底删掉 ID 最大那个账号之后水位会退回去，
 * 下一个新账号捡到这个 ID —— 于是 queryOperationLogs 的 `LEFT JOIN users` 把前任做过的事
 * 全部署上新人的名字，登录日志同理。ID 一旦发过就不再回收，这是审计能对上号的前提。
 *
 * 三个 MAX 都走各自的索引（主键与 idx_user_id），代价可以忽略。
 */
export async function reserveNextUserId(db: DbClient): Promise<number> {
  const rows = await db.query<{ maxId: number | null }>(
    `SELECT MAX(used) AS maxId FROM (
       SELECT MAX(id) AS used FROM users
       UNION ALL SELECT MAX(user_id) FROM operation_logs
       UNION ALL SELECT MAX(user_id) FROM login_logs
     )`
  )
  // 含软删除账号与已彻底删除账号的历史日志在内的最大 ID。
  return Number(rows[0]?.maxId || 0) + 1
}

/** 用户名/邮箱占用检查的结果。返回提示语表示被占用，null 表示可用。 */
export type OccupancyConflict = { field: 'username' | 'email'; message: string } | null

/**
 * 检查用户名与邮箱是否已被占用，**包含软删除的账号**。
 *
 * 软删除不释放 uk_username / uk_email：审计链里不能出现「改过名的用户名」，邮箱又是找回凭据。
 * 于是这一层检查是必需的——少了它，同名建号会一路走到 upsert 才撞上库里的唯一索引，
 * 冒出来的是一句 SQLITE_CONSTRAINT 裸错和 500，用后台的人根本不知道该怎么办。
 *
 * excludeId 给「改自己的资料」用：把邮箱原样提交回来不该算冲突。
 */
export async function findOccupancy(
  db: DbClient,
  username: string,
  email: string,
  excludeId?: number
): Promise<OccupancyConflict> {
  const name = String(username || '').trim()
  // 待检查的用户名。
  const mail = String(email || '').trim().toLowerCase()
  // 待检查的邮箱，已规范化。
  const skip = Number.isFinite(excludeId) && Number(excludeId) > 0 ? Number(excludeId) : 0
  // 要跳过的账号 ID，0 表示不跳过。
  const guard = skip ? ' AND id <> ?' : ''
  // 排除自己的条件片段。

  if (name) {
    const rows = await db.query<{ deleted_at: string | null }>(
      `SELECT deleted_at FROM users WHERE username = ?${guard} LIMIT 1`,
      skip ? [name, skip] : [name]
    )
    if (rows.length) {
      return {
        field: 'username',
        message: rows[0].deleted_at
          ? `用户名 ${name} 属于一个已删除的账号，请先在回收站里恢复或彻底删除它`
          : '用户名已被占用'
      }
    }
  }

  if (mail) {
    const rows = await db.query<{ deleted_at: string | null }>(
      `SELECT deleted_at FROM users WHERE LOWER(email) = ?${guard} LIMIT 1`,
      skip ? [mail, skip] : [mail]
    )
    if (rows.length) {
      return {
        field: 'email',
        message: rows[0].deleted_at
          ? '该邮箱属于一个已删除的账号，请先在回收站里恢复或彻底删除它'
          : '该邮箱已被其他账号使用'
      }
    }
  }

  return null
}

/**
 * 软删除一个账号，返回是否真的改动了行。
 *
 * 带 `AND deleted_at IS NULL` 是为了幂等：重复调用不会把 deleted_at 刷成新时间，
 * 回收站里那个「删除时间」才是第一次删的时刻。
 */
export async function softDeleteUser(db: DbClient, userId: number): Promise<boolean> {
  const result = await db.exec('UPDATE users SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', [
    new Date().toISOString(),
    userId
  ])
  return Number(result.affectedRows || 0) > 0
}

/** 从回收站恢复一个账号，返回是否真的改动了行。 */
export async function restoreUser(db: DbClient, userId: number): Promise<boolean> {
  const result = await db.exec('UPDATE users SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL', [userId])
  return Number(result.affectedRows || 0) > 0
}

/**
 * 彻底删除一个账号（连同他名下的数据）。
 *
 * 只允许对已经在回收站里的账号执行——`AND deleted_at IS NOT NULL` 是这条语义的实现，
 * 不是可选的防御：少了它，这个接口就成了绕过回收站的一步删除。
 *
 * 关联表逐个清：库里没有建外键（见 schema.ts 的表定义都不带 REFERENCES），
 * 指望 ON DELETE CASCADE 会留下一地孤儿行。放在一个事务里，避免删一半。
 */
export async function purgeUser(db: DbClient, userId: number): Promise<boolean> {
  let purged = false
  // 是否真的删掉了账号。
  await db.transaction(async (connection) => {
    const result = await connection.exec('DELETE FROM users WHERE id = ? AND deleted_at IS NOT NULL', [userId])
    purged = Number(result.affectedRows || 0) > 0
    if (!purged) return
    await connection.exec('DELETE FROM plugin_settings WHERE user_id = ?', [userId])
    await connection.exec('DELETE FROM user_plugins WHERE user_id = ?', [userId])
    await connection.exec('DELETE FROM plugins WHERE user_id = ?', [userId])
    // 反馈连同对话一起删：里面是这个人写的正文和截图地址，属于他名下的数据，
    // 不是审计轨迹。回复要先删——外键不存在，顺序反了会留下指向已删反馈的孤儿行。
    await connection.exec(
      'DELETE FROM feedback_replies WHERE feedback_id IN (SELECT id FROM feedback WHERE user_id = ?)',
      [userId]
    )
    // 他在别人反馈下的回复（只有管理员账号会有）改成匿名而不是删掉：那是别人工单里的
    // 一句话，删了会让那条对话缺一段。author_id 可空就是为这种情况留的。
    await connection.exec('UPDATE feedback_replies SET author_id = NULL WHERE author_id = ?', [userId])
    await connection.exec('DELETE FROM feedback WHERE user_id = ?', [userId])
    await connection.exec('DELETE FROM client_log_reports WHERE user_id = ?', [userId])
    // 客户端日志上报属于用户主动提交的数据，彻底删除账号时一并清理。
    // 日志刻意不删：操作日志与登录日志是审计轨迹，不能随被审计的对象一起消失。
    // 两处查询都用 LEFT JOIN，用户行没了也照样列得出来，只是显示不出用户名。
    // 代价是这个 ID 从此不能再发给别人，否则新账号会继承这些记录——由 reserveNextUserId
    // 把日志表的 user_id 一起算进水位来保证。改这里之前先看那个函数。
  })
  return purged
}

/** 列出回收站里的账号，最近删的在前。 */
export async function listDeletedUsers(db: DbClient): Promise<DeletedUserRow[]> {
  const rows = await db.query<RawDeletedUser>(
    `SELECT id, username, nickname, email, role, created_at, last_login_time, deleted_at
     FROM users WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`
  )
  return rows.map((row) => ({
    id: Number(row.id),
    username: String(row.username || ''),
    nickname: String(row.nickname || row.username || ''),
    email: String(row.email || ''),
    role: String(row.role || 'user'),
    createdAt: String(row.created_at || ''),
    lastLoginTime: String(row.last_login_time || ''),
    deletedAt: String(row.deleted_at || '')
  }))
}

// 刻意没有 countDeletedUsers：回收站不分页，listDeletedUsers 的长度就是总数，
// 再加一条 COUNT(*) 只是让调用方多发一次请求去问同一个数。
