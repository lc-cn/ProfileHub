import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { getApplicationById } from '@/lib/data-access'
import { canUpdateOtherUserInTenant } from '@/lib/governance-policy'
import { governanceForbiddenResponse, requireActorTenantRole } from '@/lib/governance-server'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { parseJsonBody, setAssignmentBody } from '@/lib/request-schemas'
import { setAssignment } from '@/lib/role-assignments'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId } from '@/lib/tenant-server'

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string; userId: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const actor = await requireActorTenantRole(session, tenantRes)
    if (actor instanceof NextResponse) return actor
    const gov = canUpdateOtherUserInTenant(actor.tenantRole)
    if (!gov.ok) return governanceForbiddenResponse(gov.code)
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.USER_UPDATE, request)
    if (rbac) return rbac
    const { id, userId } = await params
    if (!(await getApplicationById(id, tenantRes))) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    const parsed = await parseJsonBody(request, setAssignmentBody)
    if (parsed.response) return parsed.response
    const result = await setAssignment(id, tenantRes, userId, parsed.data.roleIds, actor)
    if (result === 'invalid_role') return NextResponse.json({ error: '所选角色不属于该应用' }, { status: 400 })
    if (result !== 'ok') return NextResponse.json({ error: '该账号在此应用没有角色' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    console.error(error)
    return NextResponse.json({ error: '更新角色分配失败' }, { status: 500 })
  }
}
