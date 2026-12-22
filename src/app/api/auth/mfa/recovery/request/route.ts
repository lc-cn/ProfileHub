import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { findUserByEmail, getUserByIdGlobal } from '@/lib/data-access'
import { getAppBaseUrl } from '@/lib/webauthn-rp'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { failureLimitExceeded, mailLimits, passwordFailureLimits, recordFailure, reserveRequest } from '@/lib/failure-limit'
import { MailSendError, mailConfigured, sendMail } from '@/lib/mailer'
import { verifyLoginPassword } from '@/lib/password'
import { getUserMfaRow, hashRecoveryToken, insertMfaRecoveryToken, insertSecurityAudit, mfaRecoveryWindow, newRecoveryPlainToken } from '@/lib/security-data-access'

/** 日志中的链接等同于凭据：生产环境须显式设为 1 才输出 */
function recoveryLogEnabled(): boolean {
  const setting = process.env.MFA_RECOVERY_LOG_ONLY?.trim()
  return setting !== '0' && (process.env.NODE_ENV !== 'production' || setting === '1')
}

/**
 * 申请重置两步验证的邮件链接。有密码的账号必须提交邮箱和密码，链接 1 小时内有效；
 * 没有密码的账号从待验证会话申请，链接要过等待期才能用，期间本人通过两步验证登录即取消。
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
    let user: Awaited<ReturnType<typeof getUserByIdGlobal>>
    let wait = false

    const byPassword = typeof body.password === 'string' && body.password !== ''
    if (!byPassword && session?.mfaPending && session.user?.id) {
      user = await getUserByIdGlobal(session.user.id)
      if (user?.password?.trim()) {
        return NextResponse.json({ error: '请提供邮箱与密码', code: 'password_required' }, { status: 403 })
      }
      wait = true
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
      user = await findUserByEmail(email)
      const passwordOk = verifyLoginPassword(user?.password, password)
      if (!user?.password || !user.status || !passwordOk) {
        await recordFailure(limits)
        return NextResponse.json({ error: '凭证无效' }, { status: 400 })
      }
    }
    if (!user) return NextResponse.json({ error: '用户不存在' }, { status: 404 })

    const userId = user.id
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
    const { from, until } = await mfaRecoveryWindow(userId, wait)

    const link = `${getAppBaseUrl()}/recover/mfa?token=${encodeURIComponent(plain)}`
    if (canMail) {
      // 链接在邮件发出后才登记，会晚几秒，因此时间多留一分钟
      const utc = (date: Date) => `${new Date(date.getTime() + 60_000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
      await sendMail(user.email, '重置两步验证 / Reset two-step verification', [
        '打开下面的链接并确认，会关闭两步验证、移除 Passkey，并退出所有设备。',
        'Open this link and confirm to turn off two-step verification, remove your passkeys, and sign out everywhere.',
        ...(wait
          ? [
              `为了保护账号，链接在 ${utc(from)} 之后才能使用，到 ${utc(until)} 为止。`,
              `To protect your account, the link works only from ${utc(from)} until ${utc(until)}.`,
              '不想继续时，登录 ProfileHub 后点页面顶部的“取消申请”。 To stop this, sign in to ProfileHub and choose “Cancel request” at the top of the page.',
            ]
          : ['1 小时内有效。 The link works for 1 hour.']),
        link,
        '如果不是你本人操作，请不要打开链接，并尽快修改密码。 If this was not you, do not open the link, and change your password.',
      ])
    } else {
      console.info('[mfa-recovery]', user.email, link)
    }
    if (!(await insertMfaRecoveryToken(user, tokenHash, wait))) {
      return NextResponse.json({ error: '账号信息刚刚有变化，请重新申请' }, { status: 409 })
    }
    await insertSecurityAudit(userId, 'recovery_requested', null)

    return NextResponse.json({ ok: true, ...(wait && { availableAt: from.toISOString() }) })
  } catch (e) {
    console.error(e)
    if (e instanceof MailSendError) return NextResponse.json({ error: '邮件发送失败，请稍后再试' }, { status: 500 })
    return NextResponse.json({ error: '请求失败' }, { status: 500 })
  }
}
