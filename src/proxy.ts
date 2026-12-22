import { NextResponse, type NextRequest } from 'next/server'
import { auth } from '@/auth'
import { localCallbackUrl } from '@/lib/local-callback-url'

/** 需要当前租户上下文的页面与 API（业务读写区域） */
function pathNeedsTenant(pathname: string): boolean {
  if (pathname.startsWith('/api/')) {
    if (pathname.startsWith('/api/auth')) return false
    if (pathname === '/api/oauth/consent') return false
    if (pathname.startsWith('/api/profile')) return false
    // 账号安全设置只涉及本人，与组织无关；各接口自行校验会话与归属
    if (pathname.startsWith('/api/webauthn/') || pathname.startsWith('/api/security/')) return false
    if (pathname.startsWith('/api/platform')) return false
    if (pathname.startsWith('/api/invitations')) return false
    if (pathname === '/api/tenants' || pathname.startsWith('/api/tenants/')) return false
    if (pathname.startsWith('/api/organizations/current')) return false
    return true
  }
  if (
    pathname === '/login' ||
    pathname === '/mfa' ||
    pathname === '/verify-email' ||
    pathname.startsWith('/docs') ||
    pathname.startsWith('/.well-known') ||
    pathname.startsWith('/oauth/')
  ) {
    return false
  }
  if (
    pathname === '/invitations' ||
    pathname === '/no-tenant' ||
    pathname === '/profile' ||
    pathname === '/organizations/new' ||
    pathname === '/organizations/current' ||
    pathname.startsWith('/platform')
  ) {
    return false
  }
  return true
}

type AuthToken = {
  user?: unknown
  currentTenantId?: string | null
  isPlatformAdmin?: boolean
}

/** 已登录用户打开登录页时的去向：只允许站内路径，且不回到登录页自身 */
function safeConsoleCallbackPath(req: NextRequest, raw: string | null): string {
  const path = localCallbackUrl(raw, req.nextUrl.origin)
  return path === '/login' || path.startsWith('/login?') ? '/' : path
}

// Lazy `NextAuth(async () => …)` makes `auth(mw)` return Promise<handler>; Next requires `proxy` to be a function.
const withAuth = auth((req) => {
  const { pathname } = req.nextUrl

  if (pathname.startsWith('/.well-known') || pathname === '/api/health' || pathname === '/api/cron/logout-notices') {
    return NextResponse.next()
  }
  // 恢复、注册、重设密码和退出页面供未登录的用户使用；前三者由邮件链接中的一次性凭据保护，退出页和授权出错说明页自行判断会话
  if (
    pathname.startsWith('/docs') || pathname === '/recover/mfa' || pathname === '/register' ||
    pathname === '/reset-password' || pathname === '/logout' || pathname === '/oauth/problem'
  ) {
    return NextResponse.next()
  }
  if (
    pathname === '/oauth/token' ||
    pathname === '/oauth/userinfo' ||
    pathname === '/oauth/revoke' ||
    pathname === '/oauth/introspect' ||
    pathname === '/oauth/logout' ||
    pathname === '/oauth/logout/complete'
  ) {
    return NextResponse.next()
  }

  const isLogin = pathname === '/login'
  const token = req.auth as AuthToken | null | undefined

  // 授权端点和同意接口自己处理未登录的情况：前者先校验请求再让用户登录，后者把会话失效的用户带回授权端点
  if (!token?.user && (pathname === '/oauth/authorize' || pathname === '/api/oauth/consent')) return NextResponse.next()

  if (!token?.user && !isLogin) {
    const url = req.nextUrl.clone()
    url.pathname = '/login'
    url.search = ''
    url.searchParams.set('callbackUrl', pathname + req.nextUrl.search)
    return NextResponse.redirect(url)
  }

  // 下游要求重新登录，或要再登录一个账号时，已登录的用户也要看到登录页
  const wantsForm = ['reauth', 'add'].some((key) => req.nextUrl.searchParams.get(key) === '1')
  if (token?.user && isLogin && !wantsForm) {
    const rawCb = req.nextUrl.searchParams.get('callbackUrl')
    const path = safeConsoleCallbackPath(req, rawCb)
    return NextResponse.redirect(new URL(path, req.nextUrl.origin))
  }

  if (!token?.user) {
    return NextResponse.next()
  }

  const currentTenantId = token.currentTenantId ?? null
  const isPlatformAdmin = !!token.isPlatformAdmin
  const needsTenant = pathNeedsTenant(pathname)

  if (needsTenant && !currentTenantId) {
    if (isPlatformAdmin) {
      const url = req.nextUrl.clone()
      url.pathname = '/platform'
      url.search = ''
      return NextResponse.redirect(url)
    }
    const url = req.nextUrl.clone()
    url.pathname = '/no-tenant'
    url.search = ''
    return NextResponse.redirect(url)
  }

  if (pathname === '/no-tenant' && currentTenantId) {
    const url = req.nextUrl.clone()
    url.pathname = '/'
    url.search = ''
    return NextResponse.redirect(url)
  }

  const isPlatformZone =
    pathname === '/platform' ||
    pathname.startsWith('/platform/') ||
    pathname.startsWith('/api/platform')
  if (isPlatformZone && !isPlatformAdmin) {
    const url = req.nextUrl.clone()
    url.pathname = '/'
    url.search = ''
    return NextResponse.redirect(url)
  }

  return NextResponse.next()
})

type AuthHandler = Awaited<typeof withAuth>

export async function proxy(request: NextRequest, context: Parameters<AuthHandler>[1]) {
  // withAuth 会在响应里续写原来的会话 Cookie；登录、切换和退出接口自己写会话，不能再被旧会话覆盖
  if (request.nextUrl.pathname.startsWith('/api/auth/')) return NextResponse.next()
  const handle = await withAuth
  return handle(request, context)
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
}
