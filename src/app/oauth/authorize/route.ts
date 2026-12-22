import { NextRequest, NextResponse } from 'next/server'
import { getServerAuthSession } from '@/lib/session'
import { listBrowserAccounts } from '@/lib/browser-accounts'
import { userMayAccessClient } from '@/lib/oauth2/client-access'
import { authorizeCallbackPath, matchesLoginHint, reauthLoginUrl, reauthRequired, selectAccountRequested } from '@/lib/oauth2/reauth'
import { oauthErrRedirect, validateAuthorizeSearchParams } from '@/lib/oauth2/validate-authorize'

/**
 * OAuth2 授权端点（授权码模式）。
 * 已登录用户进入同意页；未登录由中间件重定向到登录后再回到本端点。
 * @see RFC 6749 §4.1.1
 */
export async function GET(req: NextRequest) {
  const validated = await validateAuthorizeSearchParams(req.nextUrl.searchParams)
  if (!validated.ok) return validated.response

  const session = await getServerAuthSession()
  if (!session?.user?.id) {
    const login = new URL('/login', req.nextUrl.origin)
    login.searchParams.set('callbackUrl', authorizeCallbackPath(req.nextUrl.search))
    return NextResponse.redirect(login)
  }
  if (session.mfaPending) {
    const mfa = new URL('/mfa', req.nextUrl.origin)
    mfa.searchParams.set('callbackUrl', `${req.nextUrl.pathname}${req.nextUrl.search}`)
    return NextResponse.redirect(mfa)
  }

  const { client, redirectUri, state, reauth } = validated.data
  if (reauthRequired(reauth, session.authTime)) {
    return NextResponse.redirect(reauthLoginUrl(req.nextUrl.origin, req.nextUrl.search))
  }
  // 应用指明的是这个浏览器里的另一个账号：先让用户选一次。`login_after` 说明已经选过，不再打断
  if ((reauth.promptLogin || reauth.maxAge != null) && reauth.loginAfter == null && req.nextUrl.searchParams.has('login_hint')) {
    const hinted = (await listBrowserAccounts(req.headers)).find((a) => matchesLoginHint(req.nextUrl.searchParams, a))
    if (hinted && !hinted.current) return NextResponse.redirect(reauthLoginUrl(req.nextUrl.origin, req.nextUrl.search))
  }
  // 当前账号不能登录该应用，但用户还能换账号时，到同意页选择，不直接退回下游
  if (
    !(await userMayAccessClient(client, session.user.id)) &&
    !selectAccountRequested(req.nextUrl.searchParams) &&
    (await listBrowserAccounts(req.headers)).length < 2
  ) {
    return oauthErrRedirect(redirectUri, 'access_denied', '当前账号不在该应用允许登录的范围内', state)
  }

  const consent = new URL('/oauth/consent', req.nextUrl.origin)
  consent.search = req.nextUrl.search
  return NextResponse.redirect(consent)
}
