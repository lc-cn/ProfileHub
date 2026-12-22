import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { confirmMethods } from '@/lib/account-confirm'
import { switchAccountOnResponse } from '@/lib/browser-accounts'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { findUserIdByGithub, getUserByIdGlobal, linkGithub, registerAccount } from '@/lib/data-access'
import { newAccountLimits, reserveRequest } from '@/lib/failure-limit'
import {
  clearGithubFlow,
  fetchGithubProfile,
  fetchGithubVerifiedEmail,
  readGithubFlow,
  type GithubFlow,
} from '@/lib/github-login'
import { insertSecurityAudit } from '@/lib/security-data-access'
import { startSession } from '@/lib/session-response'
import { registrationOpen } from '@/lib/tenant-policy'
import { getWebAuthnExpectedOrigin } from '@/lib/webauthn-rp'

function sameState(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function to(path: string, params: Record<string, string> = {}): NextResponse {
  const url = new URL(path, getWebAuthnExpectedOrigin())
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return NextResponse.redirect(url, 303)
}

function fail(flow: GithubFlow | null, error: string): NextResponse {
  if (flow?.intent === 'link') return to('/profile', { tab: 'security', github: error })
  return to('/login', {
    error,
    ...(flow ? { callbackUrl: flow.callbackUrl } : {}),
    ...(flow?.reauth ? { reauth: '1' } : {}),
    ...(flow?.add ? { add: '1' } : {}),
  })
}

export async function GET(req: NextRequest) {
  const flow = await readGithubFlow(req)
  let res: NextResponse
  try {
    res = await handle(req, flow)
  } catch (e) {
    console.error('[github]', e)
    res = fail(flow, 'github_failed')
  }
  clearGithubFlow(req, res)
  res.headers.set('Cache-Control', 'no-store')
  return res
}

async function handle(req: NextRequest, flow: GithubFlow | null): Promise<NextResponse> {
  const query = req.nextUrl.searchParams
  if (!flow || !sameState(query.get('state') ?? '', flow.state)) return fail(null, 'github_expired')
  const code = query.get('code')
  if (!code) return fail(flow, query.get('error') === 'access_denied' ? 'github_cancelled' : 'github_failed')

  const { profile, token } = await fetchGithubProfile(code, flow.verifier)

  if (flow.intent === 'link') {
    // 往返期间可能已退出或换了账号，只绑定到发起操作的那个人
    const session = await auth()
    if (!session?.user?.id || session.mfaPending || session.user.id !== flow.userId) return fail(flow, 'github_expired')
    const linked = await linkGithub(session.user.id, profile.id)
    if (linked !== 'ok') return fail(flow, `github_${linked}`)
    await insertSecurityAudit(session.user.id, 'github_linked', null)
    return to('/profile', { tab: 'security', github: 'linked' })
  }

  let userId = await findUserIdByGithub(profile.id)
  if (flow.intent === 'confirm') {
    if (!userId || userId !== flow.userId) return fail(flow, 'github_other_account')
    // 往返期间可能开启了两步验证，那时 GitHub 不再足够
    if (!(await confirmMethods(userId)).includes('github')) return fail(flow, 'github_failed')
    const res = to(flow.callbackUrl)
    return (await switchAccountOnResponse(req, res, userId, { confirmed: true })) ? res : fail(flow, 'github_expired')
  }
  if (!userId) {
    if (!registrationOpen()) return fail(flow, 'github_no_account')
    const email = await fetchGithubVerifiedEmail(token)
    if (!email) return fail(flow, 'github_no_email')
    if (!(await reserveRequest(newAccountLimits(clientIpFromHeaders(req.headers))))) return fail(flow, 'too_many_attempts')
    // 邮箱相同也不并入已有账号：请对方先用原来的方式登录，再到“我的账号”绑定
    userId = await registerAccount({ name: profile.name, email, image: profile.image, githubId: profile.id })
    if (!userId) return fail(flow, 'github_email_taken')
    await insertSecurityAudit(userId, 'account_registered', 'github')
  } else if (!(await getUserByIdGlobal(userId))?.status) {
    return fail(flow, 'github_failed')
  }
  return startSession(
    req,
    (mfaPending) => (mfaPending ? to('/mfa', { callbackUrl: flow.callbackUrl }) : to(flow.callbackUrl)),
    userId
  )
}
