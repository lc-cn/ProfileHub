import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { findUserByEmail } from '@/lib/data-access'
import { createEmailToken, EMAIL_TOKEN_MINUTES } from '@/lib/email-token'
import { mailLimits, reserveRequest } from '@/lib/failure-limit'
import { localCallbackUrl } from '@/lib/local-callback-url'
import { mailConfigured, sendMail } from '@/lib/mailer'
import { emailField } from '@/lib/request-schemas'
import { registrationOpen } from '@/lib/tenant-policy'
import { getAppBaseUrl, getWebAuthnExpectedOrigin } from '@/lib/webauthn-rp'

/**
 * 注册第一步：发送验证邮件，此时不创建账号。
 * 邮箱是否已有账号，响应和耗时都相同（两种情况都发一封邮件），只有邮箱主人能看出区别。
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>
    if (!verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!registrationOpen() || !mailConfigured()) {
      return NextResponse.json({ error: '当前未开放邮箱注册' }, { status: 403 })
    }
    const parsed = emailField.safeParse(body.email)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    const email = parsed.data.toLowerCase()
    if (!(await reserveRequest(mailLimits(email, clientIpFromHeaders(req.headers))))) {
      return NextResponse.json({ error: '请求过于频繁，请稍后再试' }, { status: 429 })
    }

    const callbackUrl = localCallbackUrl(typeof body.callbackUrl === 'string' ? body.callbackUrl : null, getWebAuthnExpectedOrigin())
    const token = await createEmailToken('register', { email, userId: null, callbackUrl: callbackUrl.slice(0, 4000) })
    if (await findUserByEmail(email)) {
      await sendMail(email, '你已经有账号了 / You already have an account', [
        '有人用这个邮箱申请注册，但它已经有账号了。请直接登录：',
        'Someone tried to register with this email, but it already has an account. Sign in here:',
        `${getAppBaseUrl()}/login`,
        '如果不是你本人操作，忽略这封邮件即可。 If this was not you, ignore this email.',
      ])
    } else {
      await sendMail(email, '完成注册 / Finish creating your account', [
        `打开下面的链接设置密码并完成注册，${EMAIL_TOKEN_MINUTES} 分钟内有效：`,
        `Open this link within ${EMAIL_TOKEN_MINUTES} minutes to set a password and create your account:`,
        `${getAppBaseUrl()}/register?token=${token}`,
        '如果不是你本人操作，忽略这封邮件即可，不会创建账号。 If this was not you, ignore this email. No account will be created.',
      ])
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '邮件发送失败，请稍后再试' }, { status: 500 })
  }
}
