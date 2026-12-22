import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { permissionHolders } from '@/lib/access-queries'
import { getApplicationById } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { requireTenantId } from '@/lib/tenant-server'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.ROLE_READ, request)
    if (rbac) return rbac
    const { id } = await params
    if (!(await getApplicationById(id, tenantRes))) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    const { searchParams } = new URL(request.url)
    const page = Number(searchParams.get('page') ?? 1)
    if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) return NextResponse.json({ error: '页码无效' }, { status: 400 })
    const result = await permissionHolders(id, tenantRes, searchParams.get('permissionId') ?? '', page)
    return result ? NextResponse.json(result) : NextResponse.json({ error: '权限不存在' }, { status: 404 })
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '查询权限失败' }, { status: 500 })
  }
}
