import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { setTenantLifecycleFields } from '@/lib/data-access'
import { governanceForbiddenResponse, requireActorTenantRole } from '@/lib/governance-server'
import { parseTenantLifecyclePatchBody } from '@/lib/tenant-lifecycle-patch'
import { requireTenantId } from '@/lib/tenant-server'

/** owner：切换租户暂停 / 归档（Issue #6 第三波）。PATCH body: `{ "suspended"?: boolean, "archived"?: boolean }` */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ tenantId: string }> }) {
  try {
    const { tenantId } = await params
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    if (tenantRes !== tenantId) return NextResponse.json({ error: '租户上下文不一致' }, { status: 403 })

    const actor = await requireActorTenantRole(session, tenantId)
    if (actor instanceof NextResponse) return actor
    if (actor.tenantRole !== 'owner') return governanceForbiddenResponse('forbidden_owner_only')

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: '请求体无效' }, { status: 400 })
    }
    const parsed = parseTenantLifecyclePatchBody(body)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })

    const result = await setTenantLifecycleFields(tenantId, parsed.patch, 'owner')
    if (result === 'not_found') return NextResponse.json({ error: '租户不存在' }, { status: 404 })
    if (result === 'platform_locked') {
      return NextResponse.json({ error: '该组织由平台管理员暂停或归档，请联系平台管理员解除' }, { status: 403 })
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'patch_failed' }, { status: 500 })
  }
}
