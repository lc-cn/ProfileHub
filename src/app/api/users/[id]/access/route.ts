import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { memberAccess } from '@/lib/access-queries'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { requireTenantId } from '@/lib/tenant-server'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    for (const permission of [PermissionCodes.USER_READ, PermissionCodes.ROLE_READ]) {
      const rbac = await guardTenantRbac(session, tenantRes, permission, request)
      if (rbac) return rbac
    }
    const result = await memberAccess((await params).id, tenantRes)
    return result ? NextResponse.json(result) : NextResponse.json({ error: '用户不存在' }, { status: 404 })
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '查询权限失败' }, { status: 500 })
  }
}
