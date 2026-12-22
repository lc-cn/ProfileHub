import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { listRoleChanges } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { requireTenantId } from '@/lib/tenant-server'

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.ROLE_READ, request)
    if (rbac) return rbac
    const { searchParams } = new URL(request.url)
    const page = Number(searchParams.get('page') ?? 1)
    if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) return NextResponse.json({ error: '页码无效' }, { status: 400 })
    return NextResponse.json(await listRoleChanges(tenantRes, { page, applicationId: searchParams.get('applicationId') || undefined }))
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '获取授权记录失败' }, { status: 500 })
  }
}
