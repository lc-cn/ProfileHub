import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'node:crypto'
import { getOAuthIssuer } from '@/lib/oauth2/issuer'
import { readOAuthForm } from '@/lib/oauth2/request'
import { getServerAuthSession } from '@/lib/session'
import { clampAuthorizationCodeTtlMinutes, insertAuthorizationCode } from '@/lib/oauth2/store'
import { tokenIssuanceDenied } from '@/lib/oauth2/client-access'
import { reauthLoginUrl, reauthRequired } from '@/lib/oauth2/reauth'
import { authorizeFailure, oauthErrRedirect, validateAuthorizeSearchParams } from '@/lib/oauth2/validate-authorize'

/**
 * 用户同意 / 拒绝授权后签发授权码（RFC 6749）。
 */
export async function POST(req: NextRequest) {
  // Browser form POSTs carry Origin. Reject missing/foreign origins, including same-site sibling apps.
  if (req.headers.get('origin') !== new URL(getOAuthIssuer()).origin) {
    return NextResponse.json({ error: 'invalid_request' }, { status: 403 })
  }
  const body = await readOAuthForm(req)
  if (body instanceof NextResponse) return body

  const action = body.get('action')
  const sp = new URLSearchParams()
  for (const key of [
    'response_type',
    'client_id',
    'redirect_uri',
    'scope',
    'state',
    'code_challenge',
    'code_challenge_method',
    'nonce',
    'prompt',
    'max_age',
    'login_after',
    'login_hint',
  ] as const) {
    const v = body.get(key)
    if (v != null) sp.set(key, v)
  }

  const validated = await validateAuthorizeSearchParams(sp)
  if (!validated.ok) return authorizeFailure(req, sp, validated)

  const { client, redirectUri, scope, state, codeChallenge, codeChallengeMethod, nonce, reauth } = validated.data

  const session = await getServerAuthSession()
  // 同意页打开期间会话可能已失效：回到授权端点，由它引导登录或两步验证，再重新确认
  if (!session?.user?.id || session.mfaPending) {
    return NextResponse.redirect(new URL(`/oauth/authorize?${sp}`, getOAuthIssuer()), 303)
  }

  if (action === 'deny') {
    return oauthErrRedirect(redirectUri, 'access_denied', '用户拒绝授权', state)
  }

  if (action !== 'approve') {
    return NextResponse.json({ error: 'invalid_request', error_description: '无效 action' }, { status: 400 })
  }

  // 同意页打开后，可能在其他标签页换了账号：只为页面上显示的那个账号授权，否则重新确认
  if (body.get('account') !== session.user.id) {
    return NextResponse.redirect(new URL(`/oauth/authorize?${sp}`, getOAuthIssuer()), 303)
  }

  if (reauthRequired(reauth, session.authTime)) {
    return NextResponse.redirect(reauthLoginUrl(new URL(getOAuthIssuer()).origin, sp.toString()), 303)
  }

  const denied = await tokenIssuanceDenied(client, session.user.id)
  if (denied) return oauthErrRedirect(redirectUri, 'access_denied', denied, state)

  const code = randomBytes(32).toString('base64url')
  const mins = clampAuthorizationCodeTtlMinutes(client)
  const exp = new Date(Date.now() + mins * 60 * 1000).toISOString()
  await insertAuthorizationCode({
    code,
    clientId: client.clientId,
    userId: session.user.id as string,
    redirectUri,
    scope,
    expiresAtIso: exp,
    codeChallenge,
    codeChallengeMethod,
    nonce,
    authTime: session.authTime ?? null,
  })

  const ok = new URL(redirectUri)
  ok.searchParams.set('code', code)
  if (state) ok.searchParams.set('state', state)
  ok.searchParams.set('iss', getOAuthIssuer())
  return NextResponse.redirect(ok, 303)
}
