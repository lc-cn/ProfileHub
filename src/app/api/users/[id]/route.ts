import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import {
  getUserById,
  getUserTenantRole,
  isUniqueConstraintError,
  removeUserFromTenant,
  updateUser,
} from '@/lib/data-access'
import {
  canChangeTenantGovernanceRole,
  canRemoveMember,
  canUpdateOtherUserInTenant,
} from '@/lib/governance-policy'
import { governanceForbiddenResponse, requireActorTenantRole } from '@/lib/governance-server'
import { sendNoticesNow } from '@/lib/logout-notices'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { mailConfigured } from '@/lib/mailer'
import { sendPasswordRevokedMail } from '@/lib/removed-member-mail'
import { runAfter } from '@/lib/run-after'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { updateUserBody, parseJsonBody } from '@/lib/request-schemas'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId } from '@/lib/tenant-server'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.USER_READ, request)
    if (rbac) return rbac
    const { id } = await params
    const user = await getUserById(id, tenantRes)
    if (!user) {
      return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    }
    return NextResponse.json(user)
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '获取用户失败' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const actor = await requireActorTenantRole(session, tenantRes)
    if (actor instanceof NextResponse) return actor
    const gov = canUpdateOtherUserInTenant(actor.tenantRole)
    if (!gov.ok) return governanceForbiddenResponse(gov.code)
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.USER_UPDATE, request)
    if (rbac) return rbac

    const { id } = await params
    const parsed = await parseJsonBody(request, updateUserBody)
    if (parsed.response) return parsed.response
    const { name, email, password, avatar, status, roleIds, previousRoleIds, tenantRole: tenantRoleBody } = parsed.data
    let nextTenantRole: 'admin' | 'member' | undefined

    const targetMembershipRole = await getUserTenantRole(id, tenantRes)
    if (!targetMembershipRole) {
      return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    }

    if (tenantRoleBody !== undefined && tenantRoleBody !== null) {
      const role = typeof tenantRoleBody === 'string' ? tenantRoleBody.trim().toLowerCase() : ''
      const next = role === 'admin' || role === 'member' ? role : null
      if (!next) {
        return governanceForbiddenResponse('forbidden_invalid_tenant_role')
      }
      const tr = canChangeTenantGovernanceRole(actor.tenantRole, targetMembershipRole, next)
      if (!tr.ok) return governanceForbiddenResponse(tr.code)
      nextTenantRole = next
    }

    const result = await updateUser(id, tenantRes, {
      name,
      email,
      ...(password ? { password } : {}),
      avatar,
      status,
      roleIds,
      previousRoleIds,
      tenantRole: nextTenantRole,
    }, actor.userId)
    if (!result.ok) {
      if (result.error === 'not_found') return NextResponse.json({ error: '用户不存在' }, { status: 404 })
      if (result.error === 'platform_disabled') {
        return NextResponse.json({ error: '该账号由平台管理员停用，只能由平台管理员恢复' }, { status: 403 })
      }
      if (result.error === 'email_taken') return NextResponse.json({ error: '邮箱已存在' }, { status: 400 })
      return NextResponse.json({
        error: '该账号不由本组织单独管理，姓名、邮箱、密码和状态只能由本人修改；本组织内的角色仍可调整。',
        code: 'forbidden_shared_identity',
      }, { status: 403 })
    }
    if (!result.user.status) sendNoticesNow()
    return NextResponse.json(result.user)
  } catch (error: unknown) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    console.error(error)
    if (isUniqueConstraintError(error)) {
      return NextResponse.json({ error: '邮箱已存在' }, { status: 400 })
    }
    return NextResponse.json({ error: '更新用户失败' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const actor = await requireActorTenantRole(session, tenantRes)
    if (actor instanceof NextResponse) return actor
    const { id } = await params
    const targetRole = await getUserTenantRole(id, tenantRes)
    if (!targetRole) {
      return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    }
    const rm = canRemoveMember(actor.tenantRole, targetRole)
    if (!rm.ok) return governanceForbiddenResponse(rm.code)
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.USER_DELETE, request)
    if (rbac) return rbac

    const { notifyEmail } = await removeUserFromTenant(tenantRes, id, actor, { revokePassword: mailConfigured() })
    if (notifyEmail) runAfter(() => sendPasswordRevokedMail(notifyEmail, clientIpFromHeaders(request.headers)))
    return NextResponse.json({ message: '已从当前租户移除' })
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '移除用户失败' }, { status: 500 })
  }
}
