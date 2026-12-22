import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { createUser, isUniqueConstraintError, listUsers } from '@/lib/data-access'
import { canAddMember } from '@/lib/governance-policy'
import { governanceForbiddenResponse, requireActorTenantRole } from '@/lib/governance-server'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { createUserBody, parseJsonBody } from '@/lib/request-schemas'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId, requireUserId } from '@/lib/tenant-server'

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const userId = requireUserId(session)
    if (userId instanceof Response) return userId
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.USER_READ, request)
    if (rbac) return rbac
    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search') || ''
    const users = await listUsers(tenantRes, search, userId)
    return NextResponse.json(users)
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '获取用户列表失败' }, { status: 500 })
  }
}

const emailTaken = () => NextResponse.json({ error: '该邮箱已有账号，请改用邀请让对方加入' }, { status: 400 })

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const actor = await requireActorTenantRole(session, tenantRes)
    if (actor instanceof NextResponse) return actor
    const add = canAddMember(actor.tenantRole)
    if (!add.ok) return governanceForbiddenResponse(add.code)
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.USER_CREATE, request)
    if (rbac) return rbac

    const parsed = await parseJsonBody(request, createUserBody)
    if (parsed.response) return parsed.response
    const body = parsed.data
    const { name, email, password, avatar, status, roleIds } = body
    const user = await createUser({
      tenantId: tenantRes,
      name,
      email,
      password,
      avatar,
      status,
      roleIds,
    }, actor)
    if (!user) return emailTaken()
    return NextResponse.json(user, { status: 201 })
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    console.error(error)
    if (isUniqueConstraintError(error)) {
      return emailTaken()
    }
    return NextResponse.json({ error: '创建用户失败' }, { status: 500 })
  }
}
