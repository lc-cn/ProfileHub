import { NextRequest, NextResponse } from 'next/server'
import { getServerAuthSession } from '@/lib/session'
import { listBrowserAccounts } from '@/lib/browser-accounts'
import { registrationAvailable } from '@/lib/registration'
import { maySkipConsent } from '@/lib/oauth2/consent'
import { redirectWithCode } from '@/lib/oauth2/issue-code'
import { authorizeCallbackPath, matchesLoginHint, reauthLoginUrl, reauthRequired, registrationRequested, withoutRegistration } from '@/lib/oauth2/reauth'
import { authorizeFailure, validateAuthorizeSearchParams } from '@/lib/oauth2/validate-authorize'

/**
 * OAuth2 授权端点（授权码模式）。
 * 已登录用户进入同意页；同意过同样信息的直接回到应用。先校验请求，再让未登录的用户去登录，避免登录完才发现应用配置有误。
 * @see RFC 6749 §4.1.1
 */
export async function GET(req: NextRequest) {
  const validated = await validateAuthorizeSearchParams(req.nextUrl.searchParams)
  if (!validated.ok) return authorizeFailure(req, req.nextUrl.searchParams, validated)

  if (registrationRequested(req.nextUrl.searchParams)) {
    const search = withoutRegistration(req.nextUrl.search)
    // 注册没有开放时按普通登录处理
    const next = new URL(registrationAvailable() ? '/register' : `/oauth/authorize?${search}`, req.nextUrl.origin)
    if (next.pathname === '/register') next.searchParams.set('callbackUrl', authorizeCallbackPath(search))
    return NextResponse.redirect(next)
  }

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

  const { reauth } = validated.data
  if (reauthRequired(reauth, session.authTime)) {
    return NextResponse.redirect(reauthLoginUrl(req.nextUrl.origin, req.nextUrl.search))
  }
  // 应用指明的是这个浏览器里的另一个账号：先让用户选一次。`login_after` 说明已经选过，不再打断
  if ((reauth.promptLogin || reauth.maxAge != null) && reauth.loginAfter == null && req.nextUrl.searchParams.has('login_hint')) {
    const hinted = (await listBrowserAccounts(req.headers)).find((a) => matchesLoginHint(req.nextUrl.searchParams, a))
    if (hinted && !hinted.current) return NextResponse.redirect(reauthLoginUrl(req.nextUrl.origin, req.nextUrl.search))
  }
  if (await maySkipConsent(req.nextUrl.searchParams, req.headers, validated.data, session.user.id)) {
    return redirectWithCode(validated.data, session.user.id, session.authTime ?? null)
  }
  // 当前账号不能登录该应用时也到同意页：那里说明原因，并可以换账号或取消
  const consent = new URL('/oauth/consent', req.nextUrl.origin)
  consent.search = req.nextUrl.search
  return NextResponse.redirect(consent)
}
