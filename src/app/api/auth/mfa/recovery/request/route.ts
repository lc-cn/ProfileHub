import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { findUserByEmail, getUserByIdGlobal } from '@/lib/data-access'
import { getAppBaseUrl } from '@/lib/webauthn-rp'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { failureLimitExceeded, mailLimits, passwordFailureLimits, recordFailure, reserveRequest } from '@/lib/failure-limit'
import { MailSendError, mailConfigured, sendMail } from '@/lib/mailer'
import { verifyLoginPassword } from '@/lib/password'
import { getUserMfaRow, hashRecoveryToken, insertMfaRecoveryToken, newRecoveryPlainToken } from '@/lib/security-data-access'

/** 日志中的链接等同于凭据：生产环境须显式设为 1 才输出 */
function recoveryLogEnabled(): boolean {
  const setting = process.env.MFA_RECOVERY_LOG_ONLY?.trim()
  return setting !== '0' && (process.env.NODE_ENV !== 'production' || setting === '1')
}

/**
 * 半登录态或邮箱密码：请求 MFA 核选项邮件（1 小时有效令牌）。
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      csrfToken?: unknown
      email?: unknown
      password?: unknown
    }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }

    const session = await auth()
    let userId: string | null = null

    if (session?.mfaPending && session.user?.id) {
      userId = session.user.id
    } else {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
      const password = typeof body.password === 'string' ? body.password : ''
      if (!email || !password) {
        return NextResponse.json({ error: '请提供邮箱与密码' }, { status: 400 })
      }
      const limits = passwordFailureLimits(email, clientIpFromHeaders(req.headers))
      if ((await failureLimitExceeded(limits)) != null) {
        return NextResponse.json({ error: '尝试次数过多，请稍后再试' }, { status: 429 })
      }
      const user = await findUserByEmail(email)
      const passwordOk = verifyLoginPassword(user?.password, password)
      if (!user?.password || !user.status || !passwordOk) {
        await recordFailure(limits)
        return NextResponse.json({ error: '凭证无效' }, { status: 400 })
      }
      userId = user.id
    }

    const user = await getUserByIdGlobal(userId)
    if (!user) return NextResponse.json({ error: '用户不存在' }, { status: 404 })

    const mfa = await getUserMfaRow(userId)
    if (!mfa?.mfaEnabled) {
      return NextResponse.json({ error: '未开启 MFA' }, { status: 400 })
    }

    const canMail = mailConfigured()
    if (!canMail && !recoveryLogEnabled()) {
      return NextResponse.json({ error: '当前无法发送恢复邮件，请联系管理员' }, { status: 503 })
    }
    if (!(await reserveRequest(mailLimits(user.email, clientIpFromHeaders(req.headers), 'recovery')))) {
      return NextResponse.json({ error: '请求过于频繁，请稍后再试' }, { status: 429 })
    }

    const plain = newRecoveryPlainToken()
    const tokenHash = hashRecoveryToken(plain)
    const expiresAt = new Date(Date.now() + 3600_000).toISOString()
    await insertMfaRecoveryToken(userId, tokenHash, expiresAt)

    const link = `${getAppBaseUrl()}/recover/mfa?token=${encodeURIComponent(plain)}`
    if (canMail) {
      await sendMail(user.email, '重置两步验证 / Reset two-step verification', [
        '打开下面的链接并确认，会关闭两步验证、移除 Passkey，并退出所有设备。1 小时内有效：',
        'Open this link within 1 hour and confirm to turn off two-step verification, remove your passkeys, and sign out everywhere:',
        link,
        '如果不是你本人操作，请不要打开链接，并尽快修改密码。 If this was not you, do not open the link, and change your password.',
      ])
    } else {
      console.info('[mfa-recovery]', user.email, link)
    }

    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    if (e instanceof MailSendError) return NextResponse.json({ error: '邮件发送失败，请稍后再试' }, { status: 500 })
    return NextResponse.json({ error: '请求失败' }, { status: 500 })
  }
}
