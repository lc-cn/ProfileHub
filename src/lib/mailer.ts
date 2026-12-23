import { isWorkers } from '@/lib/runtime'

/**
 * 发邮件用的 SMTP 配置，变量名与 AccessHub 相同，可直接复用同一组值。
 * Vercel 不允许连接 25 端口，请使用 465 或 587。
 * SMTP_HOST 为 Resend 时改走它的 HTTPS 接口，SMTP_PASS 就是 API key；Cloudflare Workers 上只支持这种方式。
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
  const resend = /(^|\.)resend\.com$/i.test(host)
  if (resend ? !pass : isWorkers) return null
  return { resend, host, from, port, secure: secure ? secure === 'true' : port === 465, user, pass }
}

export function mailConfigured(): boolean {
  return smtpConfig() !== null
}

/** 邮件服务器拒绝或连接失败；接口据此告诉用户邮件没有发出 */
export class MailSendError extends Error {}

async function sendViaResend(from: string, apiKey: string, to: string, subject: string, text: string): Promise<void> {
  // 请求头含非法字符时，运行环境的报错会带上整个密钥
  if (!/^[\x21-\x7e]+$/.test(apiKey.trim())) throw new MailSendError('SMTP_PASS 含有空白或非法字符')
  // 接口会按逗号和尖括号解析收件人，一个地址不能变成多个
  if (/[\s,;<>]/.test(to)) throw new MailSendError('收件人地址无效')
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      // Resend 拒绝没有 User-Agent 的请求，而 Workers 不会自动添加
      headers: { Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json', 'User-Agent': 'ProfileHub' },
      body: JSON.stringify({ from, to: [to], subject, text }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
    // 回复内容可能带有收件人地址，只记录状态码
    await res.body?.cancel()
    if (!res.ok) throw new Error(`Resend 返回 ${res.status}`)
  } catch (cause) {
    throw new MailSendError('邮件发送失败', { cause })
  }
}

/** 等待发送完成再返回：无服务器环境在响应后可能立即冻结。 */
export async function sendMail(to: string, subject: string, lines: string[]): Promise<void> {
  const config = smtpConfig()
  if (!config) throw new Error('未配置 SMTP')
  const text = lines.join('\n\n')
  if (config.resend) return sendViaResend(config.from, config.pass, to, subject, text)
  const { default: nodemailer } = await import('nodemailer')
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
    await transport.sendMail({ from: config.from, to: { name: '', address: to }, subject, text })
  } catch (cause) {
    throw new MailSendError('邮件发送失败', { cause })
  } finally {
    transport.close()
  }
}
