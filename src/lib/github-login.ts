import { createHash, randomBytes } from 'node:crypto'
import type { NextRequest, NextResponse } from 'next/server'
import { decode, encode } from 'next-auth/jwt'
import { sessionCookieSecure } from '@/lib/auth-cookie'
import { getAuthSecret } from '@/lib/auth-secret'
import { getAppBaseUrl } from '@/lib/webauthn-rp'

const COOKIE = 'profilehub.github-login'
const COOKIE_PATH = '/api/auth/github'
const MAX_AGE = 600

/** 一次 GitHub 往返的状态，加密后放在本浏览器的 Cookie 里 */
export type GithubFlow = {
  intent: 'login' | 'link' | 'confirm'
  state: string
  verifier: string
  callbackUrl: string
  /** 绑定时发起人的用户 ID，或重新验证时所选账号的用户 ID */
  userId?: string
  /** 下游要求重新登录，失败时要回到同样的登录页 */
  reauth?: boolean
  /** 已登录时再登录一个账号，失败时同样回到登录表单 */
  add?: boolean
}

function config() {
  const id = process.env.GITHUB_CLIENT_ID?.trim()
  const secret = process.env.GITHUB_CLIENT_SECRET?.trim()
  return id && secret ? { id, secret } : null
}

export function githubConfigured(): boolean {
  return config() !== null
}

const redirectUri = () => `${getAppBaseUrl()}/api/auth/github/callback`

export function newGithubFlow(input: Omit<GithubFlow, 'state' | 'verifier'>): { flow: GithubFlow; url: string } {
  const github = config()
  if (!github) throw new Error('未配置 GitHub 登录')
  const flow = { ...input, state: randomBytes(24).toString('base64url'), verifier: randomBytes(48).toString('base64url') }
  const url = new URL('https://github.com/login/oauth/authorize')
  url.search = new URLSearchParams({
    client_id: github.id,
    redirect_uri: redirectUri(),
    scope: 'read:user user:email',
    state: flow.state,
    code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
    code_challenge_method: 'S256',
    // 始终让用户选择账号，避免浏览器里已登录的 GitHub 不经确认就完成登录
    prompt: 'select_account',
    allow_signup: 'true',
  }).toString()
  return { flow, url: url.toString() }
}

export async function saveGithubFlow(req: NextRequest, res: NextResponse, flow: GithubFlow): Promise<void> {
  const value = await encode({ token: { ...flow }, secret: getAuthSecret(), salt: COOKIE, maxAge: MAX_AGE })
  res.cookies.set(COOKIE, value, {
    httpOnly: true, sameSite: 'lax', secure: sessionCookieSecure(req), path: COOKIE_PATH, maxAge: MAX_AGE,
  })
}

export async function readGithubFlow(req: NextRequest): Promise<GithubFlow | null> {
  const value = req.cookies.get(COOKIE)?.value
  if (!value) return null
  try {
    return (await decode({ token: value, secret: getAuthSecret(), salt: COOKIE })) as GithubFlow | null
  } catch {
    return null
  }
}

export function clearGithubFlow(req: NextRequest, res: NextResponse): void {
  res.cookies.set(COOKIE, '', { httpOnly: true, sameSite: 'lax', secure: sessionCookieSecure(req), path: COOKIE_PATH, maxAge: 0 })
}

/** 不跟随跳转：3xx 与其他非 2xx 一样当作失败。Workers 不支持 `redirect: 'error'` */
async function github<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`GitHub 返回 ${res.status}`)
  return (await res.json()) as T
}

const apiHeaders = (token: string) => ({
  Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'ProfileHub',
})

export type GithubProfile = { id: string; name: string; image: string | null }

/** 用授权码换取用户身份。访问令牌只在本次请求中使用，不保存。 */
export async function fetchGithubProfile(code: string, verifier: string): Promise<{ profile: GithubProfile; token: string }> {
  const app = config()
  if (!app) throw new Error('未配置 GitHub 登录')
  const result = await github<{ access_token?: string; error?: string }>('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'User-Agent': 'ProfileHub' },
    body: new URLSearchParams({
      client_id: app.id, client_secret: app.secret, code, redirect_uri: redirectUri(), code_verifier: verifier,
    }),
  })
  if (!result.access_token) throw new Error(`GitHub 拒绝了授权码：${result.error ?? '未知原因'}`)
  const token = result.access_token
  const user = await github<{ id?: number; login?: string; name?: string | null; avatar_url?: string }>(
    'https://api.github.com/user', { headers: apiHeaders(token) })
  if (!Number.isSafeInteger(user.id)) throw new Error('GitHub 没有返回用户 ID')
  return {
    token,
    profile: { id: String(user.id), name: (user.name?.trim() || user.login || 'GitHub').slice(0, 200), image: user.avatar_url ?? null },
  }
}

/** GitHub 已验证的主邮箱；没有则返回 null */
export async function fetchGithubVerifiedEmail(token: string): Promise<string | null> {
  const emails = await github<{ email: string; primary: boolean; verified: boolean }[]>(
    'https://api.github.com/user/emails', { headers: apiHeaders(token) })
  return emails.find((e) => e.primary && e.verified)?.email ?? null
}
