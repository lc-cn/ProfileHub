import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import {
  deleteOAuth2ClientAdmin,
  enableOAuthForApplication,
  getOAuth2ClientAdminById,
  updateOAuth2ClientAdmin,
} from '@/lib/oauth2/client-admin'
import { getApplicationById } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { guardTenantRbac } from '@/lib/rbac-server'
import { requireTenantId, requireUserId } from '@/lib/tenant-server'
import { OAuthClientInputError } from '@/lib/oauth2/client-uris'
import { insertSecurityAudit } from '@/lib/security-data-access'
import type { AppSession } from '@/types/session'

// 字段在数据层逐项规整，这里只保证请求体是对象
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readBody(request: NextRequest): Promise<Record<string, any> | null> {
  const body: unknown = await request.json().catch(() => null)
  return body && typeof body === 'object' && !Array.isArray(body) ? body : null
}

/** 可选字段原样传递：`undefined` 表示未提交，更新时保持原值；`null` 表示清空。 */
function pickClientFields(body: NonNullable<Awaited<ReturnType<typeof readBody>>>) {
  return {
    postLogoutRedirectUris: body.postLogoutRedirectUris,
    logoUrl: body.logoUrl,
    clientUri: body.clientUri,
    policyUri: body.policyUri,
    tosUri: body.tosUri,
    jwksUri: body.jwksUri,
    accessTokenTtlSeconds: body.accessTokenTtlSeconds,
    refreshTokenTtlDays: body.refreshTokenTtlDays,
    authorizationCodeTtlMinutes: body.authorizationCodeTtlMinutes,
    accessPolicy: body.accessPolicy,
    backchannelLogoutUri: body.backchannelLogoutUri,
  }
}

/** 审计写入失败只记日志，不影响已完成的操作；内容不含密钥。 */
async function audit(session: AppSession | null, kind: string, applicationId: string, meta: Record<string, unknown>) {
  try {
    await insertSecurityAudit(session?.user?.id ?? null, kind, JSON.stringify({ applicationId, ...meta }))
  } catch (e) {
    console.error('[audit]', e)
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.OAUTH_CLIENT_READ, request)
    if (rbac) return rbac
    const { id } = await params
    const app = await getApplicationById(id, tenantRes)
    if (!app) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    const dto = await getOAuth2ClientAdminById(id)
    if (!dto) {
      return NextResponse.json({
        configured: false,
        applicationId: id,
        applicationName: app.name,
        applicationCode: app.code,
      })
    }
    return NextResponse.json({ configured: true, ...dto })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '读取失败' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.OAUTH_CLIENT_WRITE, request)
    if (rbac) return rbac
    const { id } = await params
    const app = await getApplicationById(id, tenantRes)
    if (!app) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    const body = await readBody(request)
    if (!body) return NextResponse.json({ error: '请求体不是有效的 JSON' }, { status: 400 })
    const { dto, plainSecret } = await enableOAuthForApplication(id, {
      ...pickClientFields(body),
      name: body.name,
      clientId: body.clientId,
      redirectUris: body.redirectUris,
      allowedScopes: body.allowedScopes,
      confidential: Boolean(body.confidential),
      plainSecret: body.clientSecret ?? null,
      grantRefreshToken: Boolean(body.grantRefreshToken),
    })
    await audit(session, 'oauth_client_created', id, { clientId: dto.clientId })
    return NextResponse.json(
      { ...dto, ...(plainSecret ? { clientSecret: plainSecret } : {}) },
      { status: 201 }
    )
  } catch (error: unknown) {
    if (error instanceof OAuthClientInputError) return NextResponse.json({ error: error.message }, { status: 400 })
    console.error(error)
    return NextResponse.json({ error: '保存失败' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.OAUTH_CLIENT_WRITE, request)
    if (rbac) return rbac
    const { id } = await params
    const app = await getApplicationById(id, tenantRes)
    if (!app) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    const body = await readBody(request)
    if (!body) return NextResponse.json({ error: '请求体不是有效的 JSON' }, { status: 400 })
    const { dto, plainSecret } = await updateOAuth2ClientAdmin(id, {
      ...pickClientFields(body),
      name: body.name,
      redirectUris: body.redirectUris,
      allowedScopes: body.allowedScopes,
      confidential: body.confidential !== undefined ? Boolean(body.confidential) : undefined,
      plainSecret: body.clientSecret ?? null,
      regenerateSecret: Boolean(body.regenerateSecret),
      secretGraceHours: body.secretGraceHours,
      grantRefreshToken: body.grantRefreshToken !== undefined ? Boolean(body.grantRefreshToken) : undefined,
    })
    await audit(session, 'oauth_client_updated', id, { clientId: dto.clientId, secretChanged: plainSecret != null })
    return NextResponse.json({ ...dto, ...(plainSecret ? { clientSecret: plainSecret } : {}) })
  } catch (error: unknown) {
    if (error instanceof OAuthClientInputError) return NextResponse.json({ error: error.message }, { status: 400 })
    console.error(error)
    return NextResponse.json({ error: '更新失败' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    const tenantRes = requireTenantId(session)
    if (tenantRes instanceof Response) return tenantRes
    const rbac = await guardTenantRbac(session, tenantRes, PermissionCodes.OAUTH_CLIENT_WRITE, request)
    if (rbac) return rbac
    const { id } = await params
    const app = await getApplicationById(id, tenantRes)
    if (!app) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    const actor = requireUserId(session)
    if (actor instanceof Response) return actor
    const ok = await deleteOAuth2ClientAdmin(id, actor)
    if (!ok) return NextResponse.json({ error: '应用不存在' }, { status: 404 })
    await audit(session, 'oauth_client_deleted', id, {})
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '操作失败' }, { status: 500 })
  }
}
