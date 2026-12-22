import { NextRequest, NextResponse } from 'next/server'
import { oauthPostLogoutRedirectUriAllowlist } from '@/lib/oauth2/redirect-allowlist-env'
import { getOAuth2ClientByClientId, parseRedirectUris, redirectUriAllowed } from '@/lib/oauth2/store'
import { verifyIdTokenHint } from '@/lib/oauth2/jwt-as'
import { signLogoutTicket } from '@/lib/oauth2/logout-ticket'
import { oauthJsonError } from '@/lib/oauth2/request'

/** 校验应用和回跳地址后进入 /logout 确认页；会话由 Auth.js 的退出接口清除（含 CSRF 校验）。 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  for (const key of sp.keys()) {
    if (sp.getAll(key).length > 1) return oauthJsonError(400, 'invalid_request')
  }
  let clientId = sp.get('client_id')
  const hint = sp.get('id_token_hint')
  let subject: string | null = null
  if (hint) {
    try {
      const claims = await verifyIdTokenHint(hint)
      if (clientId && clientId !== claims.aud) return oauthJsonError(400, 'invalid_request')
      clientId = claims.aud as string
      subject = claims.sub ?? null
    } catch {
      return oauthJsonError(400, 'invalid_request', 'id_token_hint 无效')
    }
  }
  const postLogout = sp.get('post_logout_redirect_uri')
  const client = clientId ? await getOAuth2ClientByClientId(clientId) : null
  if (clientId && !client) return oauthJsonError(400, 'invalid_client')
  if (postLogout && (!client || !redirectUriAllowed(postLogout,
    oauthPostLogoutRedirectUriAllowlist(parseRedirectUris(client.postLogoutRedirectUrisJson), client.clientId)))) {
    return oauthJsonError(400, 'invalid_request', 'post_logout_redirect_uri 未在客户端登记')
  }
  let target: URL
  try {
    target = postLogout ? new URL(postLogout) : new URL('/login', req.nextUrl.origin)
  } catch {
    return oauthJsonError(400, 'invalid_request')
  }
  if (sp.has('state')) target.searchParams.set('state', sp.get('state')!)
  const confirm = new URL('/logout', req.nextUrl.origin)
  confirm.searchParams.set('ticket', await signLogoutTicket(clientId, target.toString(), subject))
  return NextResponse.redirect(confirm, { status: 303, headers: { 'Cache-Control': 'no-store' } })
}
