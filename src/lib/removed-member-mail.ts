import { removedMemberMailLimits, reserveRequest } from '@/lib/failure-limit'
import { sendMail } from '@/lib/mailer'
import { getAppBaseUrl } from '@/lib/webauthn-rp'

/** 告诉被移出组织的人：管理员设的密码已作废，以及怎样设置自己的密码。发送失败不影响移出 */
export async function sendPasswordRevokedMail(email: string, actorId: string): Promise<void> {
  try {
    if (!(await reserveRequest(removedMemberMailLimits(email, actorId)))) {
      console.warn('[removed-member] 发信过于频繁，已跳过')
      return
    }
    await sendMail(email, '请设置新密码 / Set a new password', [
      '你已被移出一个组织。登录密码是那个组织的管理员设置的，现在已经作废，账号仍然保留。',
      'You were removed from an organization. Its administrator had set your password, so that password no longer works. Your account is kept.',
      '打开下面的页面，用这个邮箱申请重设，就能设置自己的密码：',
      'Open this page and request a reset with this email address to set your own password:',
      `${getAppBaseUrl()}/reset-password`,
      '设好新密码并登录后，请到“我的账号”的“安全”页检查登录方式，删掉你不认识的通行密钥，解除不是你绑定的 GitHub 账号。',
      'After you sign in with the new password, review your sign-in methods under My account, Security. Remove any passkey or GitHub account you do not recognize.',
    ])
  } catch (e) {
    console.error('[removed-member] 通知邮件发送失败', e)
  }
}
