import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { requireBusinessSession } from '@/lib/console-auth'
import { confirmIdentity } from '@/lib/identity-check'
import { insertSecurityAudit, unlinkGithub } from '@/lib/security-data-access'

/** 解绑 GitHub */
export async function DELETE(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const body = (await req.json()) as { csrfToken?: unknown; password?: unknown }
    if (!verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const denied = await confirmIdentity(req, gate.session, body.password)
    if (denied) return denied
    const result = await unlinkGithub(gate.userId)
    if (result === 'not_found') return NextResponse.json({ error: '尚未绑定 GitHub' }, { status: 404 })
    if (result === 'last_method') {
      return NextResponse.json({ error: '这是最后一种登录方式，请先设置密码或添加通行密钥' }, { status: 409 })
    }
    await insertSecurityAudit(gate.userId, 'github_unlinked', null)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '解绑失败' }, { status: 500 })
  }
}
