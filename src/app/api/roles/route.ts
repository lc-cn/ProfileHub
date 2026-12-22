import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { createRole, isUniqueConstraintError, listRoles } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { createRoleBody, parseJsonBody } from '@/lib/request-schemas'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId, requireUserId } from '@/lib/tenant-server'

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.ROLE_READ, request)
    if (rbac) return rbac
    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search') || ''
    const roles = await listRoles(tenantRes, search)
    return NextResponse.json(roles)
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '获取角色列表失败' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.ROLE_CREATE, request)
    if (rbac) return rbac
    const actor = requireUserId(session)
    if (actor instanceof Response) return actor
    const parsed = await parseJsonBody(request, createRoleBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const { applicationId, code, name, description, permissionIds, isDefault } = body
    const role = await createRole({
      tenantId: tenantRes,
      applicationId,
      code,
      name,
      description,
      permissionIds,
      isDefault,
    }, { userId: actor })
    return NextResponse.json(role, { status: 201 })
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    console.error(error)
    if (isUniqueConstraintError(error)) {
      return NextResponse.json({ error: '该应用下角色名或编码已存在' }, { status: 400 })
    }
    return NextResponse.json({ error: '创建角色失败' }, { status: 500 })
  }
}
