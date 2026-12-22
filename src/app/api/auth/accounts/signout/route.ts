import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { signOutAccountOnResponse } from '@/lib/browser-accounts'

/** 退出指定账号，或用 `all: true` 退出这个浏览器里的全部账号 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { csrfToken?: unknown; accountId?: unknown; all?: unknown } | null
    const userId = body?.all === true ? null : body?.accountId
    if ((userId !== null && typeof userId !== 'string') || !verifyAuthCsrf(req.headers.get('cookie'), body?.csrfToken as string)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const res = NextResponse.json({ ok: true })
    await signOutAccountOnResponse(req, res, userId)
    return res
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '退出失败' }, { status: 500 })
  }
}
