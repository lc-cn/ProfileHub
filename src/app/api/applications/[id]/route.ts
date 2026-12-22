import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { deleteApplication, getApplicationById, isUniqueConstraintError, updateApplication } from '@/lib/data-access'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { applicationBody, parseJsonBody } from '@/lib/request-schemas'
import { requireTenantId, requireUserId } from '@/lib/tenant-server'

/** 控制台权限的作用范围依赖该应用，改编码或删除会让其他应用的同名权限码获得控制台权限。 */
function consoleAppForbidden() {
  return NextResponse.json({ error: '控制台应用的编码为系统保留，不能修改或删除' }, { status: 403 })
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.APPLICATION_READ, request)
    if (rbac) return rbac
    const { id } = await params
    const app = await getApplicationById(id, tenantRes)
    if (!app) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    return NextResponse.json(app)
  } catch (error) {
    return NextResponse.json({ error: '获取应用失败' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.APPLICATION_UPDATE, request)
    if (rbac) return rbac
    const { id } = await params
    const parsed = await parseJsonBody(request, applicationBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const { name, code, description, status } = body
    const current = await getApplicationById(id, tenantRes)
    if (!current) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    if (current.code !== code && [current.code, code].includes(CONSOLE_APPLICATION_CODE)) return consoleAppForbidden()
    const app = await updateApplication(id, tenantRes, { name, code, description, status })
    if (!app) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    return NextResponse.json(app)
  } catch (error: unknown) {
    if (isUniqueConstraintError(error)) {
      return NextResponse.json({ error: '应用名或编码已存在' }, { status: 400 })
    }
    return NextResponse.json({ error: '更新应用失败' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.APPLICATION_DELETE, request)
    if (rbac) return rbac
    const actor = requireUserId(session)
    if (actor instanceof Response) return actor
    const { id } = await params
    const current = await getApplicationById(id, tenantRes)
    if (current?.code === CONSOLE_APPLICATION_CODE) return consoleAppForbidden()
    await deleteApplication(id, tenantRes, { userId: actor })
    return NextResponse.json({ message: '删除成功' })
  } catch (error) {
    return NextResponse.json({ error: '删除应用失败' }, { status: 500 })
  }
}
