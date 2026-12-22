import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { deleteRole, getRoleById, isUniqueConstraintError, updateRole } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { updateRoleBody, parseJsonBody } from '@/lib/request-schemas'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId, requireUserId } from '@/lib/tenant-server'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.ROLE_READ, request)
    if (rbac) return rbac
    const { id } = await params
    const role = await getRoleById(id, tenantRes)
    if (!role) return NextResponse.json({ error: '角色不存在' }, { status: 404 })
    return NextResponse.json(role)
  } catch {
    return NextResponse.json({ error: '获取角色失败' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.ROLE_UPDATE, request)
    if (rbac) return rbac
    const actor = requireUserId(session)
    if (actor instanceof Response) return actor
    const { id } = await params
    const parsed = await parseJsonBody(request, updateRoleBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const role = await updateRole(id, tenantRes, body, { userId: actor })
    if (!role) return NextResponse.json({ error: '角色不存在' }, { status: 404 })
    return NextResponse.json(role)
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    if (isUniqueConstraintError(error)) return NextResponse.json({ error: '该应用下角色名已存在' }, { status: 400 })
    return NextResponse.json({ error: '更新角色失败' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.ROLE_DELETE, request)
    if (rbac) return rbac
    const actor = requireUserId(session)
    if (actor instanceof Response) return actor
    const { id } = await params
    await deleteRole(id, tenantRes, { userId: actor })
    return NextResponse.json({ message: '删除成功' })
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    return NextResponse.json({ error: '删除角色失败' }, { status: 500 })
  }
}
