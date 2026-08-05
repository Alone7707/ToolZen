import bcrypt from 'bcryptjs'
import { randomInt } from 'node:crypto'
import type { Pool } from 'mysql2/promise'
import nodemailer, { type Transporter } from 'nodemailer'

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
 * dotenv.config()，在模块顶层读 process.env 只会拿到空值 —— 表现就是 .env 明明配了
 * SMTP，启动却报「未配置 SMTP」。
 */
function getEmailConfig(): EmailConfig {
  if (cachedConfig) return cachedConfig
  const smtpPort = Number(process.env.SMTP_PORT || 465)
  // SMTP 端口。
  const smtpSecureRaw = String(process.env.SMTP_SECURE || '').trim().toLowerCase()
  // SMTP 加密方式配置（留空按端口推断）。
  const smtpUser = String(process.env.SMTP_USERNAME || process.env.SMTP_USER || '').trim()
  // SMTP 账号。SMTP_USERNAME 与库配置的 DB_USERNAME 命名一致，SMTP_USER 作为兼容别名保留。
  cachedConfig = {
    smtpHost: String(process.env.SMTP_HOST || '').trim(),
    smtpPort,
    smtpUser,
    smtpPassword: String(process.env.SMTP_PASSWORD || '').trim(),
    // 465 走 SSL，25 / 587 走 STARTTLS。
    smtpSecure: smtpSecureRaw ? smtpSecureRaw === 'true' : smtpPort === 465,
    smtpFrom: String(process.env.SMTP_FROM || '').trim() || smtpUser,
    codeTtlSeconds: Math.max(60, Number(process.env.EMAIL_CODE_TTL_SECONDS || 600)),
    codeResendSeconds: Math.max(10, Number(process.env.EMAIL_CODE_RESEND_SECONDS || 60))
  }
  return cachedConfig
}

let transporter: Transporter | null = null
// 复用的 SMTP 连接池，首次发信时创建。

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

/** 建表：注册邮箱验证码。独立于用户表，验证通过后才会真正创建账号。 */
export async function ensureEmailVerificationTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS email_verifications (
      email VARCHAR(100) NOT NULL COMMENT '邮箱（小写）',
      code_hash VARCHAR(255) NOT NULL COMMENT '验证码哈希',
      expires_at DATETIME NOT NULL COMMENT '过期时间',
      last_sent_at DATETIME NOT NULL COMMENT '最近发送时间',
      attempts INT NOT NULL DEFAULT 0 COMMENT '已错误尝试次数',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      PRIMARY KEY (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='注册邮箱验证码表'
  `)
}

type VerificationRow = {
  email: string
  code_hash: string
  expires_at: Date
  last_sent_at: Date
  attempts: number
}

/** 读取指定邮箱的验证码记录。 */
async function findVerification(pool: Pool, email: string): Promise<VerificationRow | null> {
  const [rows] = await pool.query('SELECT * FROM email_verifications WHERE email = ?', [email])
  // 该邮箱的验证码记录。
  const list = rows as VerificationRow[]
  return Array.isArray(list) && list.length ? list[0] : null
}

/**
 * 下发注册验证码。
 * 冷却期内重复请求直接拒绝，避免被人拿接口刷别人的邮箱。
 */
export async function issueEmailVerificationCode(
  pool: Pool,
  email: string
): Promise<{ ok: true; devCodeLogged: boolean } | { ok: false; status: number; message: string }> {
  await clearExpiredVerifications(pool)
  const config = getEmailConfig()
  // 当前邮件配置。
  const existing = await findVerification(pool, email)
  // 该邮箱上一条验证码记录。
  if (existing) {
    const waitSeconds = Math.ceil((existing.last_sent_at.getTime() + config.codeResendSeconds * 1000 - Date.now()) / 1000)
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

  await pool.query(
    `INSERT INTO email_verifications (email, code_hash, expires_at, last_sent_at, attempts) VALUES (?, ?, ?, NOW(), 0)
     ON DUPLICATE KEY UPDATE code_hash=VALUES(code_hash), expires_at=VALUES(expires_at), last_sent_at=NOW(), attempts=0`,
    [email, codeHash, expiresAt]
  )
  return { ok: true, devCodeLogged: !isEmailSendingConfigured() }
}

/**
 * 校验验证码；通过后立即销毁，保证一码一用。
 * 返回 null 表示通过，否则返回错误信息。
 */
export async function consumeEmailVerificationCode(pool: Pool, email: string, code: string): Promise<{ status: number; message: string } | null> {
  const trimmedCode = String(code || '').trim()
  // 用户提交的验证码。
  if (!/^\d{6}$/.test(trimmedCode)) return { status: 400, message: '请填写 6 位邮箱验证码' }

  const record = await findVerification(pool, email)
  // 该邮箱的验证码记录。
  if (!record) return { status: 400, message: '请先获取邮箱验证码' }
  if (record.expires_at.getTime() <= Date.now()) {
    await pool.query('DELETE FROM email_verifications WHERE email = ?', [email])
    return { status: 400, message: '验证码已过期，请重新获取' }
  }
  if (record.attempts >= maxVerifyAttempts) {
    await pool.query('DELETE FROM email_verifications WHERE email = ?', [email])
    return { status: 400, message: '验证码错误次数过多，请重新获取' }
  }

  if (!(await bcrypt.compare(trimmedCode, record.code_hash))) {
    await pool.query('UPDATE email_verifications SET attempts = attempts + 1 WHERE email = ?', [email])
    const remaining = maxVerifyAttempts - record.attempts - 1
    // 作废前还剩的尝试次数。
    return { status: 400, message: remaining > 0 ? `验证码错误，还可尝试 ${remaining} 次` : '验证码错误次数过多，请重新获取' }
  }

  await pool.query('DELETE FROM email_verifications WHERE email = ?', [email])
  return null
}

/** 清理过期验证码，顺带回收放弃注册留下的记录。 */
async function clearExpiredVerifications(pool: Pool): Promise<void> {
  await pool.query('DELETE FROM email_verifications WHERE expires_at < NOW()')
}
