import { mailLimits, reserveRequest } from '@/lib/failure-limit'
import { sendMail } from '@/lib/mailer'
import { getAppBaseUrl } from '@/lib/webauthn-rp'

/** 告诉被移出组织的人：管理员设的密码已作废，以及怎样设置自己的密码。发送失败不影响移出 */
export async function sendPasswordRevokedMail(email: string, actorIp: string): Promise<void> {
  try {
    if (!(await reserveRequest(mailLimits(email, actorIp, 'removed')))) {
      console.warn('[removed-member] 发信过于频繁，已跳过')
      return
    }
    await sendMail(email, '请设置新密码 / Set a new password', [
      '你已被移出一个组织。登录密码是那个组织的管理员设置的，现在已经作废，账号仍然保留。',
      'You were removed from an organization. Its administrator had set your password, so that password no longer works. Your account is kept.',
      '打开下面的页面，用这个邮箱申请重设，就能设置自己的密码：',
      'Open this page and request a reset with this email address to set your own password:',
      `${getAppBaseUrl()}/reset-password`,
    ])
  } catch (e) {
    console.error('[removed-member] 通知邮件发送失败', e)
  }
}
