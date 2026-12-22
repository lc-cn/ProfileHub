import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getOAuthIssuer } from '@/lib/oauth2/issuer'
import { clampAuthorizationCodeTtlMinutes, insertAuthorizationCode } from '@/lib/oauth2/store'
import type { AuthorizeValidated } from '@/lib/oauth2/validate-authorize'

/** 签发授权码并带着它回到应用。调用前须已确认用户同意，且账号可以登录该应用 */
export async function redirectWithCode(
  { client, redirectUri, scope, state, codeChallenge, codeChallengeMethod, nonce }: AuthorizeValidated,
  userId: string, authTime: number | null
): Promise<NextResponse> {
  const code = randomBytes(32).toString('base64url')
  await insertAuthorizationCode({
    code, clientId: client.clientId, userId, redirectUri, scope,
    expiresAtIso: new Date(Date.now() + clampAuthorizationCodeTtlMinutes(client) * 60 * 1000).toISOString(),
    codeChallenge, codeChallengeMethod, nonce, authTime,
  })
  const target = new URL(redirectUri)
  target.searchParams.set('code', code)
  if (state) target.searchParams.set('state', state)
  target.searchParams.set('iss', getOAuthIssuer())
  return NextResponse.redirect(target, { status: 303, headers: { 'Cache-Control': 'no-store' } })
}
