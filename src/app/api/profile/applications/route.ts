import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { requireBusinessSession } from '@/lib/console-auth'
import { listConnectedApps, revokeConsent } from '@/lib/oauth2/consent'
import { insertSecurityAudit } from '@/lib/security-data-access'

/** 本人同意过的应用 */
export async function GET() {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    return NextResponse.json({ applications: await listConnectedApps(gate.userId) })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '获取已授权应用失败' }, { status: 500 })
  }
}

/** 撤销对一个应用的授权 */
export async function DELETE(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const body = (await req.json().catch(() => null)) as { csrfToken?: unknown; clientId?: unknown } | null
    if (typeof body?.clientId !== 'string' ||
        !verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!(await revokeConsent(gate.userId, body.clientId))) {
      return NextResponse.json({ error: '没有授权过这个应用，或已经撤销' }, { status: 404 })
    }
    await insertSecurityAudit(gate.userId, 'app_consent_revoked', body.clientId)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '撤销授权失败' }, { status: 500 })
  }
}
