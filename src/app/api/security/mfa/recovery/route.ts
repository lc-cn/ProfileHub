import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { requireBusinessSession } from '@/lib/console-auth'
import { cancelMfaRecovery, insertSecurityAudit, pendingMfaRecovery } from '@/lib/security-data-access'

/** 查看本人还没使用的两步验证恢复申请 */
export async function GET() {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    return NextResponse.json({ pending: await pendingMfaRecovery(gate.userId) })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '加载失败' }, { status: 500 })
  }
}

/** 取消恢复申请，邮件里的链接随即失效 */
export async function DELETE(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const body = (await req.json()) as { csrfToken?: unknown }
    if (!verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (await cancelMfaRecovery(gate.userId)) await insertSecurityAudit(gate.userId, 'recovery_cancelled', null)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '取消失败，请稍后再试' }, { status: 500 })
  }
}
