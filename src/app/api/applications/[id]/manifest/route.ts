import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { getApplicationById, isUniqueConstraintError } from '@/lib/data-access'
import { canUpdateOtherUserInTenant } from '@/lib/governance-policy'
import { governanceForbiddenResponse, requireActorTenantRole } from '@/lib/governance-server'
import { PermissionCodes as P } from '@/lib/permission-codes'
import { applyManifest, parseManifest, previewManifest } from '@/lib/permission-manifest'
import { guardTenantRbac } from '@/lib/rbac-server'
import { applyManifestBody, parseJsonBody, previewManifestBody } from '@/lib/request-schemas'
import { rolePolicyResponse } from '@/lib/role-policy-response'
import { requireTenantId } from '@/lib/tenant-server'

type Context = { params: Promise<{ id: string }> }

/** 导入会同时新建和修改功能、权限、角色，因此这些权限都要有 */
const REQUIRED = [P.FEATURE_CREATE, P.FEATURE_UPDATE, P.PERM_CREATE, P.PERM_UPDATE, P.ROLE_CREATE, P.ROLE_UPDATE]

async function authorize(request: NextRequest, { params }: Context) {
  const session = await auth()
  const tenantRes = requireTenantId(session)
  if (tenantRes instanceof Response) return tenantRes
  const actor = await requireActorTenantRole(session, tenantRes)
  if (actor instanceof NextResponse) return actor
  const gov = canUpdateOtherUserInTenant(actor.tenantRole)
  if (!gov.ok) return governanceForbiddenResponse(gov.code)
  for (const permission of REQUIRED) {
    const rbac = await guardTenantRbac(session, tenantRes, permission, request)
    if (rbac) return rbac
  }
  const { id } = await params
  if (!(await getApplicationById(id, tenantRes))) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
  return { id, tenantId: tenantRes, actor }
}

function failure(error: unknown) {
  const denied = rolePolicyResponse(error)
  if (denied) return denied
  console.error(error)
  if (isUniqueConstraintError(error)) {
    return NextResponse.json({ error: '清单中的名称或编码与现有内容重复', code: 'manifest_conflict' }, { status: 409 })
  }
  return NextResponse.json({ error: '导入权限清单失败' }, { status: 500 })
}

/** 预览差异，不改动任何数据 */
export async function POST(request: NextRequest, context: Context) {
  try {
    const allowed = await authorize(request, context)
    if (allowed instanceof Response) return allowed
    const parsed = await parseJsonBody(request, previewManifestBody)
    if (parsed.response) return parsed.response
    const { manifest, error } = parseManifest(parsed.data.manifest)
    if (!manifest) return NextResponse.json({ error, code: 'invalid_manifest' }, { status: 400 })
    const plan = await previewManifest(allowed.id, allowed.tenantId, manifest, allowed.actor)
    return plan ? NextResponse.json(plan) : NextResponse.json({ error: '应用不存在' }, { status: 404 })
  } catch (error) {
    return failure(error)
  }
}

/** 按看过的差异导入；期间有变化时返回 409 `manifest_changed` */
export async function PUT(request: NextRequest, context: Context) {
  try {
    const allowed = await authorize(request, context)
    if (allowed instanceof Response) return allowed
    const parsed = await parseJsonBody(request, applyManifestBody)
    if (parsed.response) return parsed.response
    const { manifest, error } = parseManifest(parsed.data.manifest)
    if (!manifest) return NextResponse.json({ error, code: 'invalid_manifest' }, { status: 400 })
    const plan = await applyManifest(allowed.id, allowed.tenantId, manifest, parsed.data.fingerprint, allowed.actor)
    return plan ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '应用不存在' }, { status: 404 })
  } catch (error) {
    return failure(error)
  }
}
