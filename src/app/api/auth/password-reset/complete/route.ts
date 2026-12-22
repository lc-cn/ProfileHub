import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { resetPasswordWithToken } from '@/lib/data-access'
import { sendMail } from '@/lib/mailer'
import { parseJsonBody, resetPasswordBody } from '@/lib/request-schemas'
import { runAfter } from '@/lib/run-after'
import { insertSecurityAudit } from '@/lib/security-data-access'
import { getAppBaseUrl } from '@/lib/webauthn-rp'

/**
 * 忘记密码第二步：凭邮件链接设置新密码，不自动登录。
 * 两步验证保持开启，用新密码登录时仍要通过。
 */
export async function POST(req: NextRequest) {
  try {
    const { data, response } = await parseJsonBody(req, resetPasswordBody)
    if (response) return response
    if (!verifyAuthCsrf(req.headers.get('cookie'), data.csrfToken)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const result = await resetPasswordWithToken(data.token, data.password)
    if (!result) return NextResponse.json({ error: '链接已失效，请重新申请' }, { status: 400 })
    await insertSecurityAudit(result.userId, 'password_reset', 'email')
    runAfter(() => sendMail(result.email, '密码已重设 / Your password was reset', [
      '你的 ProfileHub 密码刚刚通过邮件链接重设，所有设备都需要重新登录。',
      'Your ProfileHub password was just reset with an email link. All devices need to sign in again.',
      `两步验证、Passkey 和 GitHub 绑定都没有变化，请登录后检查： Two-step verification, passkeys and your GitHub link are unchanged. Review them after signing in: ${getAppBaseUrl()}/profile?tab=security`,
      '如果不是你本人操作，请立即再次重设密码，并检查邮箱是否安全。 If this was not you, reset your password again now and make sure your mailbox is secure.',
    ]).catch((e) => console.error('[password-reset] 通知邮件发送失败', e)))
    return NextResponse.json({ callbackUrl: result.callbackUrl })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '重设密码失败，请稍后再试' }, { status: 500 })
  }
}
