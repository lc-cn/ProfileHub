import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { signedOutResponse, switchAccountOnResponse } from '@/lib/browser-accounts'

/** 换成这个浏览器里已登录的另一个账号，不需要重新登录 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { csrfToken?: unknown; accountId?: unknown } | null
    if (typeof body?.accountId !== 'string' || !verifyAuthCsrf(req.headers.get('cookie'), body.csrfToken as string)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const ok = NextResponse.json({ ok: true })
    return (await switchAccountOnResponse(req, ok, body.accountId)) ? ok : signedOutResponse(ok)
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '切换账号失败' }, { status: 500 })
  }
}
