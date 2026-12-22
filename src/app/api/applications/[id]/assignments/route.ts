import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { getApplicationById } from '@/lib/data-access'
import { failureLimitExceeded, recordFailure } from '@/lib/failure-limit'
import { canUpdateOtherUserInTenant } from '@/lib/governance-policy'
import { governanceForbiddenResponse, requireActorTenantRole } from '@/lib/governance-server'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { addAssignmentBody, parseJsonBody } from '@/lib/request-schemas'
import { addAssignment, listAssignments } from '@/lib/role-assignments'
import { rolePolicyResponse } from '@/lib/role-policy-response'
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
    return NextResponse.json(await listAssignments(id, tenantRes, { page, search: searchParams.get('search') ?? '' }))
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: '获取角色分配失败' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    if (!(await getApplicationById(id, tenantRes))) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    const parsed = await parseJsonBody(request, addAssignmentBody)
    if (parsed.response) return parsed.response

    const limits = [{ name: 'assign-lookup', parts: [actor.userId], max: 20 }]
    const wait = await failureLimitExceeded(limits)
    if (wait) {
      return NextResponse.json({ error: '查找失败次数过多，请稍后再试' }, { status: 429, headers: { 'Retry-After': String(wait) } })
    }
    const result = await addAssignment(id, tenantRes, parsed.data, actor)
    if (result === 'invalid_role') return NextResponse.json({ error: '所选角色不属于该应用' }, { status: 400 })
    if (result !== 'ok') {
      await recordFailure(limits)
      return NextResponse.json({
        error: '没有找到可以分配的账号。请确认对方已用这个邮箱注册并完成验证；由其他组织管理的账号不能分配。',
        code: 'account_not_found',
      }, { status: 404 })
    }
    return NextResponse.json({ ok: true }, { status: 201 })
  } catch (error) {
    const denied = rolePolicyResponse(error)
    if (denied) return denied
    console.error(error)
    return NextResponse.json({ error: '分配角色失败' }, { status: 500 })
  }
}
