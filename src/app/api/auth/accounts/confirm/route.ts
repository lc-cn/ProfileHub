import { NextRequest, NextResponse } from 'next/server'
import { confirmOwner, type ConfirmInput } from '@/lib/account-confirm'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { listBrowserAccounts, signedOutResponse, switchAccountOnResponse } from '@/lib/browser-accounts'
import { clientIpFromHeaders } from '@/lib/client-ip'

/** 重新验证这个浏览器里已登录的一个账号：通过后更新它的登录时间，并设为当前账号 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as (ConfirmInput & { csrfToken?: unknown; accountId?: unknown }) | null
    const accountId = body?.accountId
    if (!body || typeof accountId !== 'string' || !verifyAuthCsrf(req.headers.get('cookie'), body.csrfToken as string)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!(await listBrowserAccounts(req.headers)).some((a) => a.id === accountId)) return signedOutResponse()

    const result = await confirmOwner(accountId, body, clientIpFromHeaders(req.headers))
    if (result === 'limited') {
      return NextResponse.json({ error: '尝试次数过多，请 10 分钟后再试，或换一种验证方式' }, { status: 429 })
    }
    if (result === 'failed') return NextResponse.json({ error: '验证失败，请检查后重试' }, { status: 400 })

    const ok = NextResponse.json({ ok: true })
    return (await switchAccountOnResponse(req, ok, accountId, { confirmed: true })) ? ok : signedOutResponse(ok)
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '验证失败' }, { status: 500 })
  }
}
