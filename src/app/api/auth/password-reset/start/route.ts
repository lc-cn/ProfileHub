import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { findUserByEmail } from '@/lib/data-access'
import { createEmailToken, EMAIL_TOKEN_MINUTES } from '@/lib/email-token'
import { mailLimits, reserveRequest } from '@/lib/failure-limit'
import { localCallbackUrl } from '@/lib/local-callback-url'
import { mailConfigured, sendMail } from '@/lib/mailer'
import { emailField } from '@/lib/request-schemas'
import { getAppBaseUrl, getWebAuthnExpectedOrigin } from '@/lib/webauthn-rp'

/**
 * 忘记密码第一步：发送重设链接。
 * 邮箱是否有账号，响应和耗时都相同（两种情况都发一封邮件），只有邮箱主人能看出区别。
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>
    if (!verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!mailConfigured()) return NextResponse.json({ error: '当前无法发送邮件，请联系管理员' }, { status: 403 })
    const parsed = emailField.safeParse(body.email)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    if (!(await reserveRequest(mailLimits(parsed.data, clientIpFromHeaders(req.headers), 'reset')))) {
      return NextResponse.json({ error: '请求过于频繁，请稍后再试' }, { status: 429 })
    }

    const user = await findUserByEmail(parsed.data)
    const active = user?.status ? user : null
    const email = active?.email ?? parsed.data.toLowerCase()
    const callbackUrl = typeof body.callbackUrl === 'string' && body.callbackUrl
      ? localCallbackUrl(body.callbackUrl, getWebAuthnExpectedOrigin()).slice(0, 4000)
      : null
    // 没有可用账号时也写入一条，使两种情况的处理步骤一致；它不属于任何用户，无法使用
    const token = await createEmailToken('reset_password', { email, userId: active?.id ?? null, callbackUrl })
    if (active) {
      await sendMail(email, '重设密码 / Reset your password', [
        `打开下面的链接设置新密码，${EMAIL_TOKEN_MINUTES} 分钟内有效：`,
        `Open this link within ${EMAIL_TOKEN_MINUTES} minutes to set a new password:`,
        `${getAppBaseUrl()}/reset-password?token=${token}`,
        '如果不是你本人操作，忽略这封邮件即可，密码不会改变。 If this was not you, ignore this email. Your password will not change.',
      ])
    } else {
      await sendMail(email, '没有可用的账号 / No active account', [
        '有人用这个邮箱申请重设密码，但它没有可用的 ProfileHub 账号。你可能用了另一个邮箱注册，或者账号已被停用。',
        'Someone asked to reset the password for this email, but it has no active ProfileHub account. You may have used another email, or the account may be disabled.',
        '如果不是你本人操作，忽略这封邮件即可。 If this was not you, ignore this email.',
      ])
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '邮件发送失败，请稍后再试' }, { status: 500 })
  }
}
