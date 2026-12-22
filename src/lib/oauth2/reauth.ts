/** 下游要求重新登录（`prompt=login`）或限制登录时长（`max_age`）时的判断。 */
export type ReauthRequest = {
  promptLogin: boolean
  /** 秒 */
  maxAge: number | null
  /** 本站在跳去登录前写入的时间戳（秒）；完成于其后的登录即满足要求，避免反复要求登录 */
  loginAfter: number | null
}

/** 登录往返的有效时间；超过后旧地址里的 `login_after` 不再算数 */
const LOGIN_ROUND_TRIP_SEC = 15 * 60
const nowSec = () => Math.floor(Date.now() / 1000)

/** 参数无效时返回 null */
export function parseReauthRequest(sp: URLSearchParams): ReauthRequest | null {
  const seconds = (key: string) => {
    const raw = sp.get(key)
    if (raw == null) return null
    return /^\d{1,10}$/.test(raw) ? Number(raw) : Number.NaN
  }
  const maxAge = seconds('max_age')
  const loginAfter = seconds('login_after')
  if (Number.isNaN(maxAge) || Number.isNaN(loginAfter)) return null
  return { promptLogin: (sp.get('prompt') ?? '').split(/\s+/).includes('login'), maxAge, loginAfter }
}

export function reauthRequired(request: ReauthRequest, authTime: number | null | undefined): boolean {
  const { promptLogin, maxAge, loginAfter } = request
  if (!promptLogin && maxAge == null) return false
  // 升级前签发的会话没有登录时间，无法证明符合要求
  if (authTime == null) return true
  const now = nowSec()
  if (loginAfter != null && loginAfter <= now && now - loginAfter <= LOGIN_ROUND_TRIP_SEC && authTime >= loginAfter) return false
  return promptLogin || now - authTime > maxAge!
}

/** `login_hint` 指的是不是这个账号（账号 ID 或邮箱）。只用于展示和预选，不能当作登录证明 */
export function matchesLoginHint(sp: URLSearchParams, account: { id: string; email: string }): boolean {
  const hint = sp.get('login_hint')?.trim().toLowerCase()
  return !!hint && (hint === account.id.toLowerCase() || hint === account.email.toLowerCase())
}

/** 下游要求由用户选择账号（`prompt=select_account`） */
export function selectAccountRequested(sp: URLSearchParams): boolean {
  return (sp.get('prompt') ?? '').split(/\s+/).includes('select_account')
}

/** 下游要求直接打开注册页（`prompt=create`） */
export function registrationRequested(sp: URLSearchParams): boolean {
  return (sp.get('prompt') ?? '').split(/\s+/).includes('create')
}

/** 去掉 `prompt=create`：注册只引导一次，回来后按普通授权继续 */
export function withoutRegistration(search: string): string {
  const sp = new URLSearchParams(search)
  const rest = (sp.get('prompt') ?? '').split(/\s+/).filter((p) => p && p !== 'create')
  if (rest.length > 0) sp.set('prompt', rest.join(' '))
  else sp.delete('prompt')
  return sp.toString()
}

/** 登录完成后回到授权端点的地址，带上本次要求登录的时间。 */
export function authorizeCallbackPath(search: string): string {
  const sp = new URLSearchParams(search)
  if (sp.has('prompt') || sp.has('max_age')) sp.set('login_after', String(nowSec()))
  return `/oauth/authorize?${sp}`
}

/** `reauth=1` 让已登录的用户也能看到登录页。 */
export function reauthLoginUrl(origin: string, search: string): URL {
  const login = new URL('/login', origin)
  login.searchParams.set('reauth', '1')
  login.searchParams.set('callbackUrl', authorizeCallbackPath(search))
  return login
}
