import { NextRequest, NextResponse } from 'next/server'
import { consumeInvitationByPlainToken, getUserByIdGlobal } from '@/lib/data-access'
import { requireBusinessSession } from '@/lib/console-auth'
import { featureInvitesEnabled } from '@/lib/wave3-env'

/**
 * 接受租户邀请（需在登录态下调用；无需当前租户上下文）。
 * POST body: `{ "token": "<plain invitation token>" }`
 */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    if (!featureInvitesEnabled()) return NextResponse.json({ error: 'not_found' }, { status: 404 })
    const uid = gate.userId
    // 受邀邮箱以数据库为准，不使用会话中的快照
    const email = (await getUserByIdGlobal(uid))?.email
    if (!email) {
      return NextResponse.json({ error: '未登录或会话缺少邮箱' }, { status: 401 })
    }
    const body = (await request.json()) as { token?: unknown }
    const token = typeof body.token === 'string' ? body.token.trim() : ''
    if (!token) return NextResponse.json({ error: '缺少 token' }, { status: 400 })

    const result = await consumeInvitationByPlainToken(token, uid, email)
    if (!result.ok) {
      const status =
        result.code === 'invalid_token' || result.code === 'expired' || result.code === 'consumed'
          ? 400
          : result.code === 'email_mismatch'
            ? 403
            : result.code === 'tenant_locked'
              ? 403
              : result.code === 'already_member'
                ? 409
                : 400
      return NextResponse.json({ error: result.code }, { status })
    }
    return NextResponse.json({ tenantId: result.tenantId })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'accept_failed' }, { status: 500 })
  }
}
