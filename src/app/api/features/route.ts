import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { createFeature, isUniqueConstraintError, listFeatures } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { featureBody, parseJsonBody } from '@/lib/request-schemas'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId } from '@/lib/tenant-server'

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.FEATURE_READ, request)
    if (rbac) return rbac
    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search') || ''
    const applicationId = searchParams.get('applicationId') || ''
    const features = await listFeatures(tenantRes, search, applicationId)
    return NextResponse.json(features)
  } catch (error) {
    return NextResponse.json({ error: '获取功能列表失败' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.FEATURE_CREATE, request)
    if (rbac) return rbac
    const parsed = await parseJsonBody(request, featureBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const { name, code, description, applicationId } = body
    const feature = await createFeature({
      name,
      code,
      description,
      applicationId,
      tenantId: tenantRes,
    })
    if (!feature) return NextResponse.json({ error: '应用不存在或不属于当前租户' }, { status: 400 })
    return NextResponse.json(feature, { status: 201 })
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    if (isUniqueConstraintError(error)) {
      return NextResponse.json({ error: '该应用下功能编码已存在' }, { status: 400 })
    }
    return NextResponse.json({ error: '创建功能失败' }, { status: 500 })
  }
}
