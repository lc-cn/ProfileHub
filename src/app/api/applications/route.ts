import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { createApplication, isUniqueConstraintError, listApplications } from '@/lib/data-access'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { applicationBody, parseJsonBody } from '@/lib/request-schemas'
import { requireTenantId } from '@/lib/tenant-server'

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.APPLICATION_READ, request)
    if (rbac) return rbac
    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search') || ''
    const apps = await listApplications(tenantRes, search)
    return NextResponse.json(apps)
  } catch (error) {
    return NextResponse.json({ error: '获取应用列表失败' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.APPLICATION_CREATE, request)
    if (rbac) return rbac
    const parsed = await parseJsonBody(request, applicationBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const { name, code, description, status } = body
    if (code === CONSOLE_APPLICATION_CODE) {
      return NextResponse.json({ error: '该应用编码为系统保留' }, { status: 400 })
    }
    const app = await createApplication({
      tenantId: tenantRes,
      name,
      code,
      description,
      status,
    })
    return NextResponse.json(app, { status: 201 })
  } catch (error: unknown) {
    if (isUniqueConstraintError(error)) {
      return NextResponse.json({ error: '应用名或编码已存在' }, { status: 400 })
    }
    return NextResponse.json({ error: '创建应用失败' }, { status: 500 })
  }
}
