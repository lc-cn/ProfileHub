import { findUserByEmail } from '@/lib/data-access'
import { createEmailToken, EMAIL_TOKEN_MINUTES } from '@/lib/email-token'
import { mailLimits, reserveRequest } from '@/lib/failure-limit'
import { sendMail } from '@/lib/mailer'
import { getAppBaseUrl } from '@/lib/webauthn-rp'

/**
 * 给待验证的邮箱发确认链接，点击确认后才写入账号。
 * 邮箱已属于他人时对请求者表现一致，只通知邮箱主人。返回 false 表示请求过于频繁。
 */
export async function requestEmailVerification(userId: string, rawEmail: string, ip: string): Promise<boolean> {
  const email = rawEmail.toLowerCase()
  if (!(await reserveRequest(mailLimits(email, ip)))) return false
  const token = await createEmailToken('verify_email', { email, userId, callbackUrl: null })
  const owner = await findUserByEmail(email)
  if (owner && owner.id !== userId) {
    await sendMail(email, '邮箱未变更 / Email not changed', [
      '有人想把这个邮箱用于另一个账号。它已经属于你的账号，所以没有任何变更，你无需操作。',
      'Someone tried to use this email for another account. It already belongs to yours, so nothing changed.',
    ])
  } else {
    await sendMail(email, '验证邮箱 / Verify your email', [
      `请在已登录的浏览器中打开下面的链接，${EMAIL_TOKEN_MINUTES} 分钟内有效：`,
      `Open this link within ${EMAIL_TOKEN_MINUTES} minutes, in the browser where you are signed in:`,
      `${getAppBaseUrl()}/verify-email?token=${token}`,
      '如果不是你本人操作，请不要打开链接。 If this was not you, do not open the link.',
    ])
  }
  return true
}
