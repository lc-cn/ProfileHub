import type { NextRequest, NextResponse } from 'next/server'
import { sessionCookieSecure } from '@/lib/auth-cookie'
import { buildMfaPendingClaims, buildSessionJwtClaims } from '@/lib/auth-token-build'
import { getUserMfaRow } from '@/lib/security-data-access'
import { SESSION_MAX_AGE, setSessionTokenOnResponse } from '@/lib/session-cookie-set'

/** 第一步验证通过后写入会话；开启了两步验证的账号只得到待验证会话。 */
export async function startSession(req: NextRequest, res: (mfaPending: boolean) => NextResponse, userId: string): Promise<NextResponse> {
  const mfaPending = !!(await getUserMfaRow(userId))?.mfaEnabled
  const claims = mfaPending ? await buildMfaPendingClaims(userId) : await buildSessionJwtClaims(userId)
  const response = res(mfaPending)
  await setSessionTokenOnResponse(response, claims, { secure: sessionCookieSecure(req), maxAgeSec: SESSION_MAX_AGE })
  return response
}
