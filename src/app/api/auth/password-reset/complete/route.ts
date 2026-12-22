import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { resetPasswordWithToken } from '@/lib/data-access'
import { readResetToken } from '@/lib/email-token'
import { sendMail } from '@/lib/mailer'
import { spendMfaCode } from '@/lib/mfa-code'
import { parseJsonBody, resetPasswordBody } from '@/lib/request-schemas'
import { runAfter } from '@/lib/run-after'
import { clearMfaAttempts, getUserMfaRow, insertSecurityAudit, reserveMfaAttempt } from '@/lib/security-data-access'
import { getAppBaseUrl } from '@/lib/webauthn-rp'

/**
 * 忘记密码第二步：凭邮件链接设置新密码，不自动登录。
 * 开启了两步验证的账号还要提供动态码或备份码。
 */
export async function POST(req: NextRequest) {
  try {
    const { data, response } = await parseJsonBody(req, resetPasswordBody)
    if (response) return response
    if (!verifyAuthCsrf(req.headers.get('cookie'), data.csrfToken)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const link = await readResetToken(data.token)
    if (!link) return NextResponse.json({ error: '链接已失效，请重新申请' }, { status: 400 })
    if (link.mfaRequired) {
      const code = data.code?.replace(/\s+/g, '')
      if (!code) return NextResponse.json({ error: '请输入动态码或备份码' }, { status: 400 })
      if (!(await reserveMfaAttempt(link.userId, Math.floor(Date.now() / 1000)))) {
        return NextResponse.json({ error: '验证失败次数过多，请 10 分钟后再试' }, { status: 429 })
      }
      const mfa = await getUserMfaRow(link.userId)
      if (!mfa || !(await spendMfaCode(link.userId, mfa, /^\d{6}$/.test(code) ? 'totp' : 'backup', code))) {
        return NextResponse.json({ error: '动态码或备份码不正确' }, { status: 400 })
      }
      await clearMfaAttempts(link.userId)
    }
    const result = await resetPasswordWithToken(data.token, data.password, link.mfaRequired)
    if (!result) return NextResponse.json({ error: '链接已失效，请重新申请' }, { status: 400 })
    await insertSecurityAudit(result.userId, 'password_reset', 'email')
    runAfter(() => sendMail(result.email, '密码已重设 / Your password was reset', [
      '你的 ProfileHub 密码刚刚通过邮件链接重设，所有设备都需要重新登录。',
      'Your ProfileHub password was just reset with an email link. All devices need to sign in again.',
      `已绑定的 Passkey 和 GitHub 没有变化，请登录后检查： Your passkeys and GitHub link are unchanged. Review them after signing in: ${getAppBaseUrl()}/profile?tab=security`,
      '如果不是你本人操作，请立即再次重设密码，并检查邮箱是否安全。 If this was not you, reset your password again now and make sure your mailbox is secure.',
    ]).catch((e) => console.error('[password-reset] 通知邮件发送失败', e)))
    return NextResponse.json({ callbackUrl: result.callbackUrl })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '重设密码失败，请稍后再试' }, { status: 500 })
  }
}
