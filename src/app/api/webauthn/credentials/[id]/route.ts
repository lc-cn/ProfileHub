import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { requireBusinessSession } from '@/lib/console-auth'
import { confirmIdentity } from '@/lib/identity-check'
import { deleteWebAuthnCredential, updateWebAuthnCredentialFlags, type LoginMethodChange } from '@/lib/security-data-access'

function changeResponse(result: LoginMethodChange) {
  if (result === 'not_found') return NextResponse.json({ error: '未找到凭据' }, { status: 404 })
  if (result === 'last_method') {
    return NextResponse.json({ error: '这是最后一种登录方式，请先设置密码、添加其他通行密钥或绑定 GitHub' }, { status: 409 })
  }
  return NextResponse.json({ ok: true })
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const { id } = await params

    const body = (await req.json()) as {
      csrfToken?: unknown
      canLogin?: unknown
      canMfa?: unknown
      label?: unknown
      password?: unknown
    }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }

    const patch: { canLogin?: boolean; canMfa?: boolean; label?: string | null } = {}
    if (body.canLogin !== undefined) patch.canLogin = body.canLogin === true
    if (body.canMfa !== undefined) patch.canMfa = body.canMfa === true
    if (body.label !== undefined) patch.label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : null

    // 只改备注不需要再次确认身份
    if (patch.canLogin !== undefined || patch.canMfa !== undefined) {
      const denied = await confirmIdentity(req, gate.session, body.password)
      if (denied) return denied
    }
    return changeResponse(await updateWebAuthnCredentialFlags(id, gate.userId, patch))
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '更新失败' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const { id } = await params

    const body = (await req.json().catch(() => ({}))) as { csrfToken?: unknown; password?: unknown }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }

    const denied = await confirmIdentity(req, gate.session, body.password)
    if (denied) return denied
    return changeResponse(await deleteWebAuthnCredential(id, gate.userId))
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '删除失败' }, { status: 500 })
  }
}
