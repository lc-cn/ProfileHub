import type { NextRequest, NextResponse } from 'next/server'
import { buildMfaPendingClaims, buildSessionJwtClaims } from '@/lib/auth-token-build'
import { signInOnResponse } from '@/lib/browser-accounts'
import { getUserMfaRow } from '@/lib/security-data-access'

/** 第一步验证通过后写入会话；开启了两步验证的账号只得到待验证会话。 */
export async function startSession(req: NextRequest, res: (mfaPending: boolean) => NextResponse, userId: string): Promise<NextResponse> {
  const mfaPending = !!(await getUserMfaRow(userId))?.mfaEnabled
  const claims = mfaPending ? await buildMfaPendingClaims(userId) : await buildSessionJwtClaims(userId)
  const response = res(mfaPending)
  await signInOnResponse(req, response, claims)
  return response
}
