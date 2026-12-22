import nodemailer from 'nodemailer'

/**
 * 发邮件用的 SMTP 配置，变量名与 AccessHub 相同，可直接复用同一组值。
 * Vercel 不允许连接 25 端口，请使用 465 或 587。
 */
function smtpConfig() {
  const read = (name: string) => process.env[name]?.trim() ?? ''
  const host = read('SMTP_HOST')
  const from = read('SMTP_FROM')
  const user = read('SMTP_USER')
  const pass = process.env.SMTP_PASS ?? ''
  const port = Number(read('SMTP_PORT') || 587)
  if (!host || !from || !Number.isInteger(port) || !!user !== !!pass) return null
  const secure = read('SMTP_SECURE').toLowerCase()
  return { host, from, port, secure: secure ? secure === 'true' : port === 465, user, pass }
}

export function mailConfigured(): boolean {
  return smtpConfig() !== null
}

/** 邮件服务器拒绝或连接失败；接口据此告诉用户邮件没有发出 */
export class MailSendError extends Error {}

/** 等待发送完成再返回：无服务器环境在响应后可能立即冻结。 */
export async function sendMail(to: string, subject: string, lines: string[]): Promise<void> {
  const config = smtpConfig()
  if (!config) throw new Error('未配置 SMTP')
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // 587 端口必须升级到 TLS，不允许明文发送凭据和链接
    requireTLS: !config.secure,
    ...(config.user ? { auth: { user: config.user, pass: config.pass } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  })
  try {
    await transport.sendMail({ from: config.from, to: { name: '', address: to }, subject, text: lines.join('\n\n') })
  } catch (cause) {
    throw new MailSendError('邮件发送失败', { cause })
  } finally {
    transport.close()
  }
}
