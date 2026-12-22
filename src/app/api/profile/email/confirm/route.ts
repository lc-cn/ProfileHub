import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { requireBusinessSession } from '@/lib/console-auth'
import { getUserByIdGlobal, setVerifiedEmail } from '@/lib/data-access'
import { consumeEmailToken } from '@/lib/email-token'
import { sendMail } from '@/lib/mailer'
import { insertSecurityAudit } from '@/lib/security-data-access'

/**
 * 确认邮箱。必须以发起人的身份登录：否则别人可以把验证链接寄给你，
 * 你点开后你的邮箱就会成为对方账号的“已验证邮箱”。
 */
export async function POST(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const body = (await req.json()) as { csrfToken?: unknown; token?: unknown }
    if (!verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const before = await getUserByIdGlobal(gate.userId)
    const data = typeof body.token === 'string' ? await consumeEmailToken('verify_email', body.token, gate.userId) : null
    if (!before || !data) {
      return NextResponse.json({ error: '链接已失效，或不是由当前账号发起。请确认登录的账号后重新发送。' }, { status: 400 })
    }
    if (!(await setVerifiedEmail(gate.userId, data.email))) {
      return NextResponse.json({ error: '该邮箱已属于其他账号' }, { status: 400 })
    }
    if (before.email.toLowerCase() !== data.email) {
      await insertSecurityAudit(gate.userId, 'email_changed', null)
      // 通知旧邮箱是附加提醒，失败不影响已完成的变更
      await sendMail(before.email, '账号邮箱已变更 / Your account email was changed', [
        '你的账号已改用另一个邮箱。如果不是你本人操作，请立即登录并修改密码。',
        'Your account now uses a different email. If this was not you, sign in and change your password right away.',
      ]).catch((e) => console.error('[mail]', e))
    }
    return NextResponse.json({ email: data.email })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '验证失败，请稍后再试' }, { status: 500 })
  }
}
