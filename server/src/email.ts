import bcrypt from 'bcryptjs'
import { randomInt } from 'node:crypto'
import nodemailer, { type Transporter } from 'nodemailer'
import type { DbClient } from './db'
import { fromDbDateTime, upsert } from './db/sql'
import { getSettingNumber, getSettingString } from './settings'

/**
 * 注册邮箱验证码：发信、存储、校验。
 *
 * 验证码只存 bcrypt 哈希，明文仅存在于邮件正文中；库被拖走也换不出可用验证码。
 * 未验证的注册请求不会写 users 表，避免废弃账号长期占着 uk_username / uk_email。
 */

const maxVerifyAttempts = 5
// 单个验证码允许的错误尝试次数，超过即作废，防暴力猜码。

type EmailConfig = {
  smtpHost: string
  smtpPort: number
  smtpUser: string
  smtpPassword: string
  smtpSecure: boolean
  smtpFrom: string
  codeTtlSeconds: number
  codeResendSeconds: number
}

let cachedConfig: EmailConfig | null = null
// 首次访问时读取并缓存的邮件配置。

/**
 * 读取邮件配置。
 *
 * 必须惰性读：本模块被 main.ts 以 import 引入，import 的求值早于 main.ts 里的
 * dotenv.config()，在模块顶层读配置只会拿到空值 —— 表现就是 .env 明明配了
 * SMTP，启动却报「未配置 SMTP」。
 *
 * 值经 settings 解析：后台配了走库里的，没配的落回同名环境变量。缓存仍然保留
 * （建 transporter 不便每次重来），改动后由 resetEmailConfigCache() 主动失效。
 */
function getEmailConfig(): EmailConfig {
  if (cachedConfig) return cachedConfig
  const smtpPort = getSettingNumber('SMTP_PORT')
  // SMTP 端口。
  const smtpSecureRaw = getSettingString('SMTP_SECURE').toLowerCase()
  // SMTP 加密方式配置（留空按端口推断）。
  const smtpUser = getSettingString('SMTP_USERNAME')
  // SMTP 账号。SMTP_USERNAME 与库配置的 DB_USERNAME 命名一致，SMTP_USER 作为兼容别名保留。
  cachedConfig = {
    smtpHost: getSettingString('SMTP_HOST'),
    smtpPort,
    smtpUser,
    smtpPassword: getSettingString('SMTP_PASSWORD'),
    // 465 走 SSL，25 / 587 走 STARTTLS。
    smtpSecure: smtpSecureRaw ? smtpSecureRaw === 'true' : smtpPort === 465,
    smtpFrom: getSettingString('SMTP_FROM') || smtpUser,
    codeTtlSeconds: getSettingNumber('EMAIL_CODE_TTL_SECONDS'),
    codeResendSeconds: getSettingNumber('EMAIL_CODE_RESEND_SECONDS')
  }
  return cachedConfig
}

let transporter: Transporter | null = null
// 复用的 SMTP 连接池，首次发信时创建。

/**
 * 丢弃缓存的邮件配置与 SMTP 连接池。
 *
 * 后台改完 SMTP 必须调这个，否则改动要等重启才生效——而「改了没反应」正是这套配置
 * 最容易踩的坑。transporter 也要一并丢：它在创建时就把主机与凭据固化进连接池了。
 */
export function resetEmailConfigCache(): void {
  cachedConfig = null
  if (transporter) {
    transporter.close()
    transporter = null
  }
}

/** 判断 SMTP 是否已配置齐全。 */
export function isEmailSendingConfigured(): boolean {
  const config = getEmailConfig()
  // 当前邮件配置。
  return Boolean(config.smtpHost && config.smtpUser && config.smtpPassword)
}

/** 验证码有效期与重发冷却，供接口回给客户端做倒计时。 */
export function getEmailCodePolicy(): { ttlSeconds: number; resendSeconds: number } {
  const config = getEmailConfig()
  // 当前邮件配置。
  return { ttlSeconds: config.codeTtlSeconds, resendSeconds: config.codeResendSeconds }
}

/** 取得（并缓存）SMTP 发信通道。 */
function getTransporter(): Transporter {
  if (!transporter) {
    const config = getEmailConfig()
    // 当前邮件配置。
    transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure,
      auth: { user: config.smtpUser, pass: config.smtpPassword }
    })
  }
  return transporter
}

/** 规范化邮箱：去空白并转小写，保证查重与校验用同一份键。 */
export function normalizeEmail(email: unknown): string {
  return String(email || '').trim().toLowerCase()
}

/** 校验邮箱格式，通过返回 null，不通过返回提示语。 */
export function validateEmail(email: string): string | null {
  if (!email) return '请填写邮箱'
  if (email.length > 100) return '邮箱长度不能超过 100 个字符'
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) return '邮箱格式不正确'
  return null
}

/** 生成 6 位数字验证码（含前导零）。 */
function generateVerificationCode(): string {
  return String(randomInt(0, 1000000)).padStart(6, '0')
}

/** 发送验证码邮件。 */
async function sendVerificationMail(email: string, code: string): Promise<void> {
  const config = getEmailConfig()
  // 当前邮件配置。
  const minutes = Math.round(config.codeTtlSeconds / 60)
  // 有效期分钟数，用于邮件正文。
  await getTransporter().sendMail({
    from: config.smtpFrom,
    to: email,
    subject: 'AToolBox 注册验证码',
    text: `你的 AToolBox 注册验证码是 ${code}，${minutes} 分钟内有效。如果这不是你本人的操作，请忽略本邮件。`,
    html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.8;color:#1f2937">
      <p>你正在注册 AToolBox 账号，验证码如下：</p>
      <p style="font-size:28px;font-weight:700;letter-spacing:6px;color:#4f46e5;margin:16px 0">${code}</p>
      <p>验证码 ${minutes} 分钟内有效。如果这不是你本人的操作，请忽略本邮件。</p>
    </div>`
  })
}

/**
 * 发一封配置自检邮件，返回 null 表示成功，否则返回给管理员看的失败原因。
 *
 * 收件人由调用方限定为「发起请求的管理员自己的邮箱」，这里不接受任意地址——
 * 接口层若把收件人开放出去，这条路就是一个开放中继，会被拿去群发垃圾邮件，
 * 代价是服务器 IP 进各大邮箱的黑名单，连注册验证码都一起发不出去了。
 *
 * 失败原因原样带上 SMTP 的报错：配错 SMTP 时人最需要看到的就是服务商那句话
 * （«535 授权码错误»、«connect ETIMEDOUT» 之类），换成一句笼统的「发送失败」等于把线索藏起来。
 * 这些文本里不含口令——nodemailer 的错误信息带的是主机、端口与服务商响应码。
 */
export async function sendTestMail(to: string): Promise<string | null> {
  if (!isEmailSendingConfigured()) return 'SMTP 未配置齐全（主机、账号、密码三项缺一不可）'

  const config = getEmailConfig()
  // 当前邮件配置。
  const sentAt = new Date().toLocaleString('zh-CN')
  // 发信时刻，正文里标出来便于确认收到的是哪一封。

  try {
    await getTransporter().sendMail({
      from: config.smtpFrom,
      to,
      subject: 'AToolBox 邮件配置测试',
      text: `这是一封来自 AToolBox 后台的测试邮件，发送时间 ${sentAt}。收到它说明 SMTP 配置可用。`,
      html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.8;color:#1f2937">
        <p>这是一封来自 AToolBox 后台的测试邮件。</p>
        <p>发送时间：${sentAt}</p>
        <p>收到它说明当前 SMTP 配置可用，注册验证码可以正常发出。</p>
      </div>`
    })
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** 转义 HTML 里的特殊字符，用于把用户填写的内容安全地拼进邮件正文。 */
function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 通知提交人「你的反馈有新回复了」，返回 null 表示成功，否则返回失败原因。
 *
 * 与 sendTestMail 同一条约束：收件人由接口层从库里查出的「该反馈提交人自己的邮箱」
 * 决定，不接受请求体传入，否则这条路就是一个可以给任意地址群发的开放中继。
 *
 * 不抛错：反馈已经写进库了，邮件只是附带的提醒，发不出去不该让回复接口整个失败。
 * 调用方拿到失败原因写进操作日志即可。
 *
 * 正文里刻意不带回复全文，只带标题与状态：邮箱不是这个功能的阅读入口，
 * 客户端里才有完整对话；把回复内容抄进邮件等于把工单内容散到收件箱里。
 */
export async function sendFeedbackReplyMail(
  to: string,
  title: string,
  statusLabel: string
): Promise<string | null> {
  if (!isEmailSendingConfigured()) return 'SMTP 未配置齐全，未发送邮件通知'

  const config = getEmailConfig()
  // 当前邮件配置。
  const safeTitle = escapeHtml(title)
  // 转义后的反馈标题：标题是用户自己填的，直接拼进 HTML 会把邮件正文结构破坏掉。

  try {
    await getTransporter().sendMail({
      from: config.smtpFrom,
      to,
      subject: 'AToolBox 反馈有新回复',
      text: `你提交的反馈「${title}」有了新回复，当前状态：${statusLabel}。打开 AToolBox 客户端的「个人中心 - 意见反馈」即可查看完整对话。`,
      html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.8;color:#1f2937">
        <p>你提交的反馈有了新回复：</p>
        <p style="font-size:16px;font-weight:600;margin:16px 0 8px">${safeTitle}</p>
        <p style="color:#6b7280;margin:0 0 16px">当前状态：${escapeHtml(statusLabel)}</p>
        <p>打开 AToolBox 客户端的「个人中心 - 意见反馈」即可查看完整对话并继续追问。</p>
      </div>`
    })
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

type VerificationRow = {
  email: string
  code_hash: string
  expires_at: unknown
  last_sent_at: unknown
  attempts: number
}

/** 读取指定邮箱的验证码记录。 */
async function findVerification(db: DbClient, email: string): Promise<VerificationRow | null> {
  const rows = await db.query<VerificationRow>('SELECT * FROM email_verifications WHERE email = ?', [email])
  // 该邮箱的验证码记录。
  return rows.length ? rows[0] : null
}

/**
 * 下发注册验证码。
 * 冷却期内重复请求直接拒绝，避免被人拿接口刷别人的邮箱。
 */
export async function issueEmailVerificationCode(
  db: DbClient,
  email: string
): Promise<{ ok: true; devCodeLogged: boolean } | { ok: false; status: number; message: string }> {
  await clearExpiredVerifications(db)
  const config = getEmailConfig()
  // 当前邮件配置。
  const existing = await findVerification(db, email)
  // 该邮箱上一条验证码记录。
  if (existing) {
    const lastSentAt = fromDbDateTime(existing.last_sent_at)
    // 上次发送时间，库里存的是 ISO 字符串。
    const waitSeconds = lastSentAt ? Math.ceil((lastSentAt.getTime() + config.codeResendSeconds * 1000 - Date.now()) / 1000) : 0
    // 距离可重发还需等待的秒数。
    if (waitSeconds > 0) {
      return { ok: false, status: 429, message: `验证码发送过于频繁，请 ${waitSeconds} 秒后再试` }
    }
  }

  const code = generateVerificationCode()
  // 本次验证码明文，只出现在邮件里。
  const codeHash = await bcrypt.hash(code, 10)
  // 验证码哈希。
  const expiresAt = new Date(Date.now() + config.codeTtlSeconds * 1000)
  // 过期时间。

  if (isEmailSendingConfigured()) {
    try {
      await sendVerificationMail(email, code)
    } catch (error) {
      console.error('[email] 验证码发送失败：' + (error instanceof Error ? error.message : String(error)))
      return { ok: false, status: 502, message: '验证码邮件发送失败，请稍后重试或联系管理员检查 SMTP 配置' }
    }
  } else {
    // 生产环境缺 SMTP 属于配置事故，必须拦住；开发环境打到控制台，方便本地联调。
    if (process.env.NODE_ENV === 'production') {
      return { ok: false, status: 500, message: '服务端未配置 SMTP，无法发送验证码' }
    }
    console.warn(`[email] 未配置 SMTP，开发模式验证码直接输出：${email} -> ${code}`)
  }

  await upsert(
    db,
    'email_verifications',
    { email, code_hash: codeHash, expires_at: expiresAt, last_sent_at: new Date(), attempts: 0 },
    { conflicts: [['email']], update: ['code_hash', 'expires_at', 'last_sent_at', 'attempts'] }
  )
  return { ok: true, devCodeLogged: !isEmailSendingConfigured() }
}

/**
 * 校验验证码；通过后立即销毁，保证一码一用。
 * 返回 null 表示通过，否则返回错误信息。
 */
export async function consumeEmailVerificationCode(db: DbClient, email: string, code: string): Promise<{ status: number; message: string } | null> {
  const trimmedCode = String(code || '').trim()
  // 用户提交的验证码。
  if (!/^\d{6}$/.test(trimmedCode)) return { status: 400, message: '请填写 6 位邮箱验证码' }

  const record = await findVerification(db, email)
  // 该邮箱的验证码记录。
  if (!record) return { status: 400, message: '请先获取邮箱验证码' }
  const expiresAt = fromDbDateTime(record.expires_at)
  // 过期时间。
  if (!expiresAt || expiresAt.getTime() <= Date.now()) {
    await db.exec('DELETE FROM email_verifications WHERE email = ?', [email])
    return { status: 400, message: '验证码已过期，请重新获取' }
  }
  if (record.attempts >= maxVerifyAttempts) {
    await db.exec('DELETE FROM email_verifications WHERE email = ?', [email])
    return { status: 400, message: '验证码错误次数过多，请重新获取' }
  }

  if (!(await bcrypt.compare(trimmedCode, record.code_hash))) {
    await db.exec('UPDATE email_verifications SET attempts = attempts + 1 WHERE email = ?', [email])
    const remaining = maxVerifyAttempts - record.attempts - 1
    // 作废前还剩的尝试次数。
    return { status: 400, message: remaining > 0 ? `验证码错误，还可尝试 ${remaining} 次` : '验证码错误次数过多，请重新获取' }
  }

  await db.exec('DELETE FROM email_verifications WHERE email = ?', [email])
  return null
}

/** 清理过期验证码，顺带回收放弃注册留下的记录。 */
async function clearExpiredVerifications(db: DbClient): Promise<void> {
  await db.exec('DELETE FROM email_verifications WHERE expires_at < ?', [new Date()])
}
