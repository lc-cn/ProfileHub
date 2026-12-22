import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { listSystemConfigs, upsertSystemConfigRow } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { parseJsonBody, systemConfigBody } from '@/lib/request-schemas'
import { requirePlatformAdmin, requireTenantId } from '@/lib/tenant-server'

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.SYSTEM_CONFIG_READ, request)
    if (rbac) return rbac
    const configs = await listSystemConfigs()
    return NextResponse.json(configs)
  } catch {
    return NextResponse.json({ error: '获取系统配置失败' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    // 系统配置对整个部署生效，单个组织的权限码不足以授权修改
    const platform = requirePlatformAdmin(session)
    if (platform) return platform
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.SYSTEM_CONFIG_UPDATE, request)
    if (rbac) return rbac
    const parsed = await parseJsonBody(request, systemConfigBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const { configs } = body
    const results = await Promise.all(
      configs.map(({ key, value, group, label }) =>
        upsertSystemConfigRow({ key, value, group, label })
      )
    )
    return NextResponse.json(results)
  } catch {
    return NextResponse.json({ error: '更新系统配置失败' }, { status: 500 })
  }
}
