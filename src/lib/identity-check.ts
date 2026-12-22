import { NextResponse, type NextRequest } from 'next/server'
import type { Session } from 'next-auth'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { getUserByIdGlobal } from '@/lib/data-access'
import { failureLimitExceeded, passwordFailureLimits, recordFailure } from '@/lib/failure-limit'
import { verifyStoredPassword } from '@/lib/password'

/** 没有密码的账号，登录后多久内可以改动登录方式 */
export const RECENT_SIGN_IN_SECONDS = 600

export function signedInRecently(session: Session): boolean {
  const { authTime } = session
  return typeof authTime === 'number' && Date.now() / 1000 - authTime <= RECENT_SIGN_IN_SECONDS
}

/**
 * 改动登录方式前确认是本人：有密码的验证密码，没有密码的必须刚登录过。
 * 仅凭一个被盗用的旧会话不能添加或移除登录方式。通过时返回 null。
 */
export async function confirmIdentity(req: NextRequest, session: Session, password: unknown): Promise<NextResponse | null> {
  const user = await getUserByIdGlobal(session.user.id)
  if (!user) return NextResponse.json({ error: '用户不存在' }, { status: 404 })
  if (!user.password?.trim()) {
    return signedInRecently(session)
      ? null
      : NextResponse.json({ error: '请重新登录后再操作', code: 'reauth_required' }, { status: 403 })
  }
  const limits = passwordFailureLimits(user.email, clientIpFromHeaders(req.headers))
  if ((await failureLimitExceeded(limits)) != null) {
    return NextResponse.json({ error: '尝试次数过多，请稍后再试' }, { status: 429 })
  }
  if (typeof password === 'string' && password && verifyStoredPassword(user.password, password)) return null
  await recordFailure(limits)
  return NextResponse.json({ error: '密码错误' }, { status: 400 })
}
