import { NextResponse, type NextRequest } from 'next/server'
import { decode, encode, getToken, type JWT } from 'next-auth/jwt'
import { sessionCookieName, sessionCookieSecure } from '@/lib/auth-cookie'
import { getAuthSecret } from '@/lib/auth-secret'
import { buildSessionJwtClaims } from '@/lib/auth-token-build'
import { getUserTenantMembership } from '@/lib/data-access'
import { boolFromSql, getDb } from '@/lib/db'
import { clearSessionCookieOnResponse, setSessionTokenOnResponse } from '@/lib/session-cookie-set'
import { SESSION_MAX_AGE_SECONDS } from '@/lib/session-policy'

/**
 * 同一浏览器登录的多个账号。
 *
 * 当前账号始终是 Auth.js 会话 Cookie，其余代码照旧用 `auth()` 读取。这里另用一个加密的 HttpOnly
 * Cookie 记住这个浏览器里登录过的全部账号，切换时据此签发当前会话。只登录了一个账号时没有这个 Cookie。
 * 内容只是登录凭据，不含权限；每次列出和切换都以数据库为准核对账号状态与凭据版本。
 */
type Entry = {
  id: string
  /** 改密码、停用时会变，与数据库不一致即失效 */
  version: number
  /** 该账号自己完成登录的时间，切换账号不会更新 */
  authTime: number | null
  tenantId: string | null
  expiresAt: number
}

export type BrowserAccount = {
  id: string; name: string; email: string; image: string | null; current: boolean
  /** 该账号上次完成登录或重新验证的时间（秒） */
  authTime: number | null
}

type State = { currentId: string | null; entries: Entry[] }

/** 超出后移除最久没用的，避免请求头过大 */
export const MAX_BROWSER_ACCOUNTS = 8

const cookieName = (secure: boolean) => (secure ? '__Host-profilehub.accounts' : 'profilehub.accounts')
const nowSec = () => Math.floor(Date.now() / 1000)

function cookieValue(headers: Headers, name: string): string | null {
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return null
}

async function readSession(headers: Headers): Promise<JWT | null> {
  for (const secureCookie of [true, false]) {
    const token = await getToken({ req: { headers }, secret: getAuthSecret(), secureCookie })
    if (token?.sub) return token
  }
  return null
}

/** 未完成两步验证的会话不算已登录的账号 */
function entryOf(token: JWT | null): Entry | null {
  if (!token?.sub || token.mfaPending || typeof token.credentialVersion !== 'number') return null
  return {
    id: token.sub,
    version: token.credentialVersion,
    authTime: typeof token.authTime === 'number' ? token.authTime : null,
    tenantId: typeof token.currentTenantId === 'string' ? token.currentTenantId : null,
    expiresAt: nowSec() + SESSION_MAX_AGE_SECONDS,
  }
}

async function readSaved(headers: Headers): Promise<Entry[]> {
  for (const secure of [true, false]) {
    const name = cookieName(secure)
    const token = cookieValue(headers, name)
    if (!token) continue
    try {
      const saved = (await decode({ token, secret: getAuthSecret(), salt: name }))?.accounts
      return Array.isArray(saved) ? (saved as Entry[]).filter((e) => e.expiresAt > nowSec()) : []
    } catch {
      return []
    }
  }
  return []
}

/** 当前账号排在最前，信息以会话 Cookie 为准 */
async function readState(headers: Headers): Promise<State> {
  const [session, saved] = await Promise.all([readSession(headers), readSaved(headers)])
  const current = entryOf(session)
  const currentId = session?.sub ?? null
  return { currentId, entries: [...(current ? [current] : []), ...saved.filter((e) => e.id !== currentId)] }
}

async function save(req: NextRequest, res: NextResponse, { currentId, entries }: State): Promise<void> {
  const secure = sessionCookieSecure(req)
  const name = cookieName(secure)
  const options = { httpOnly: true, sameSite: 'lax', path: '/', secure } as const
  const kept = entries.slice(0, MAX_BROWSER_ACCOUNTS)
  if (!kept.some((e) => e.id !== currentId)) {
    if (req.cookies.has(name)) res.cookies.set(name, '', { ...options, maxAge: 0 })
    return
  }
  // 当前账号也写进去：切换时若有旧请求晚到、把会话 Cookie 写回上一个账号，新账号仍在列表里
  const value = await encode({ token: { accounts: kept }, secret: getAuthSecret(), salt: name, maxAge: SESSION_MAX_AGE_SECONDS })
  res.cookies.set(name, value, { ...options, maxAge: SESSION_MAX_AGE_SECONDS })
}

/** 会话过大时 Auth.js 会拆成 `.0`、`.1`；换会话时要一并清掉，否则会和新会话拼在一起 */
function dropSessionChunks(req: NextRequest, res: NextResponse): void {
  const secure = sessionCookieSecure(req)
  for (const { name } of req.cookies.getAll()) {
    if (name.startsWith(`${sessionCookieName(secure)}.`)) {
      res.cookies.set(name, '', { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: 0 })
    }
  }
}

async function writeSession(req: NextRequest, res: NextResponse, claims: Record<string, unknown>): Promise<void> {
  dropSessionChunks(req, res)
  await setSessionTokenOnResponse(res, claims, { secure: sessionCookieSecure(req), maxAgeSec: SESSION_MAX_AGE_SECONDS })
}

/** 登录后的列表：同一账号换成新的登录，其他账号保留；等待两步验证的账号先不列入 */
const afterSignIn = (before: State, token: JWT): State => {
  const entry = entryOf(token)
  return { currentId: token.sub ?? null, entries: [...(entry ? [entry] : []), ...before.entries.filter((e) => e.id !== token.sub)] }
}

/** 写入新会话作为当前账号，并保留这个浏览器里已登录的其他账号 */
export async function signInOnResponse(req: NextRequest, res: NextResponse, claims: Record<string, unknown>): Promise<void> {
  const before = await readState(req.headers)
  await writeSession(req, res, claims)
  await save(req, res, afterSignIn(before, claims as JWT))
}

/** Auth.js 自己处理密码登录和退出；按它写回的会话 Cookie 更新账号列表 */
export async function followAuthResponse(req: NextRequest, res: Response): Promise<void> {
  const { pathname } = req.nextUrl
  if (!pathname.endsWith('/callback/credentials') && !pathname.endsWith('/signout')) return
  const written = res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => c.startsWith(sessionCookieName(sessionCookieSecure(req))))
  if (!written.length) return
  const before = await readState(req.headers)
  const token = await readSession(new Headers({ cookie: written.join('; ') }))
  const carrier = new NextResponse()
  await save(req, carrier, token
    ? afterSignIn(before, token)
    : { currentId: null, entries: before.entries.filter((e) => e.id !== before.currentId) })
  for (const cookie of carrier.headers.getSetCookie()) res.headers.append('set-cookie', cookie)
}

type UserRow = Omit<BrowserAccount, 'current' | 'authTime'> & { version: number }

async function activeUsers(entries: Entry[]): Promise<Map<string, UserRow>> {
  if (!entries.length) return new Map()
  const { rows } = await getDb().execute({
    sql: `SELECT "id","name","email","image","avatar","status","credentialVersion" FROM "User"
          WHERE "id" IN (${entries.map(() => '?').join(',')})`,
    args: entries.map((e) => e.id),
  })
  return new Map(rows.filter((r) => boolFromSql(r.status)).map((r) => [String(r.id), {
    id: String(r.id), name: String(r.name), email: String(r.email),
    image: r.image == null ? (r.avatar == null ? null : String(r.avatar)) : String(r.image),
    version: Number(r.credentialVersion ?? 0),
  }]))
}

/** 这个浏览器里仍然有效的账号；已停用、已删除、改过密码的不返回 */
export async function listBrowserAccounts(headers: Headers): Promise<BrowserAccount[]> {
  const { currentId, entries } = await readState(headers)
  const users = await activeUsers(entries)
  return entries.flatMap((e) => {
    const user = users.get(e.id)
    if (!user || user.version !== e.version) return []
    const { version: _version, ...account } = user
    void _version
    return [{ ...account, current: e.id === currentId, authTime: e.authTime }]
  })
}

/**
 * 切换到已登录的账号；该账号的登录已失效时返回 false，并从列表移除。
 * `confirmed` 表示刚核对过是本人，此时更新登录时间；其余情况沿用原来的登录时间。
 */
export async function switchAccountOnResponse(
  req: NextRequest, res: NextResponse, userId: string, { confirmed = false } = {}
): Promise<boolean> {
  const state = await readState(req.headers)
  const found = state.entries.find((e) => e.id === userId)
  if (!found) return false
  const entry = confirmed ? { ...found, authTime: nowSec() } : found
  const others = state.entries.filter((e) => e.id !== userId)
  if ((await activeUsers([entry])).get(userId)?.version !== entry.version) {
    await save(req, res, { currentId: state.currentId, entries: others })
    return false
  }
  const claims: Record<string, unknown> = await buildSessionJwtClaims(userId)
  if (entry.tenantId && (await getUserTenantMembership(userId, entry.tenantId))) {
    // 组织身份和权限由 auth.ts 在每次读取会话时按数据库补全
    Object.assign(claims, { currentTenantId: entry.tenantId, tenantRole: null, tenantPermissionCodes: null })
  }
  // 凭据版本取原值：与此同时改密码也会让它失效
  Object.assign(claims, { authTime: entry.authTime ?? undefined, credentialVersion: entry.version })
  await writeSession(req, res, claims)
  await save(req, res, { currentId: userId, entries: [entry, ...others] })
  return true
}

/** 所选账号的登录已失效；`from` 上已写好的 Cookie 一并带回 */
export function signedOutResponse(from?: NextResponse): NextResponse {
  const res = NextResponse.json({ error: '该账号的登录已失效，请重新登录', code: 'signed_out' }, { status: 409 })
  for (const cookie of from?.cookies.getAll() ?? []) res.cookies.set(cookie)
  return res
}

/** 退出一个账号，或（`userId` 为 null）退出全部账号；不会自动换到其他账号 */
export async function signOutAccountOnResponse(req: NextRequest, res: NextResponse, userId: string | null): Promise<void> {
  const state = await readState(req.headers)
  const endsCurrent = userId === null || userId === state.currentId
  if (endsCurrent) {
    dropSessionChunks(req, res)
    clearSessionCookieOnResponse(res, sessionCookieSecure(req))
  }
  await save(req, res, {
    currentId: endsCurrent ? null : state.currentId,
    entries: userId === null ? [] : state.entries.filter((e) => e.id !== userId),
  })
}
