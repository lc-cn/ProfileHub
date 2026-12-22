import { NextRequest, NextResponse } from 'next/server'
import { getOAuthIssuer } from '@/lib/oauth2/issuer'
import { readOAuthForm } from '@/lib/oauth2/request'
import { getServerAuthSession } from '@/lib/session'
import { tokenIssuanceDenied } from '@/lib/oauth2/client-access'
import { rememberConsent } from '@/lib/oauth2/consent'
import { redirectWithCode } from '@/lib/oauth2/issue-code'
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

  const { client, redirectUri, scope, state, reauth } = validated.data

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

  // 同意页打开后，可能在其他标签页换了账号：只为页面上显示的那个账号授权，否则重新确认。
  // 直接回同意页，不经授权端点：那里会放行以前同意过的账号，用户就没机会看到账号变了
  if (body.get('account') !== session.user.id) {
    return NextResponse.redirect(new URL(`/oauth/consent?${sp}`, getOAuthIssuer()), 303)
  }

  if (reauthRequired(reauth, session.authTime)) {
    return NextResponse.redirect(reauthLoginUrl(new URL(getOAuthIssuer()).origin, sp.toString()), 303)
  }

  const denied = await tokenIssuanceDenied(client, session.user.id)
  if (denied) return oauthErrRedirect(redirectUri, 'access_denied', denied, state)

  await rememberConsent(session.user.id, client.clientId, scope)
  return redirectWithCode(validated.data, session.user.id, session.authTime ?? null)
}
