import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { deletePermission, getPermissionById, isUniqueConstraintError, updatePermission } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { permissionBody, parseJsonBody } from '@/lib/request-schemas'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId, requireUserId } from '@/lib/tenant-server'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.PERM_READ, request)
    if (rbac) return rbac
    const { id } = await params
    const permission = await getPermissionById(id, tenantRes)
    if (!permission) return NextResponse.json({ error: '权限不存在' }, { status: 404 })
    return NextResponse.json(permission)
  } catch (error) {
    return NextResponse.json({ error: '获取权限失败' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.PERM_UPDATE, request)
    if (rbac) return rbac
    const { id } = await params
    const parsed = await parseJsonBody(request, permissionBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const { name, code, description, featureId } = body
    const permission = await updatePermission(id, tenantRes, { name, code, description, featureId })
    if (!permission) return NextResponse.json({ error: '权限或功能无效' }, { status: 400 })
    return NextResponse.json(permission)
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    if (isUniqueConstraintError(error)) {
      return NextResponse.json({ error: '该功能下权限编码已存在' }, { status: 400 })
    }
    return NextResponse.json({ error: '更新权限失败' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.PERM_DELETE, request)
    if (rbac) return rbac
    const actor = requireUserId(session)
    if (actor instanceof Response) return actor
    const { id } = await params
    await deletePermission(id, tenantRes, { userId: actor })
    return NextResponse.json({ message: '删除成功' })
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    return NextResponse.json({ error: '删除权限失败' }, { status: 500 })
  }
}
