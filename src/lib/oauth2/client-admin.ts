import { roleRemovalEntries } from '@/lib/role-policy'
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { getDb, isUniqueConstraintError, newId, nowIso } from '@/lib/db'
import { withWriteTx } from '@/lib/db-tx'
import { parseAccessPolicy, type OAuthAccessPolicy } from '@/lib/oauth2/client-access'
import { normalizeBackchannelLogoutUri, normalizeDisplayUrl, normalizeRedirectUris, OAuthClientInputError } from '@/lib/oauth2/client-uris'
import { OAUTH_CLIENT_TABLES, mapOAuth2ClientRow, parseGrantTypesCsv, parseRedirectUris, type OAuth2ClientRow } from '@/lib/oauth2/store'

export type OAuth2ClientAdminDto = {
  id: string
  clientId: string
  name: string
  redirectUris: string[]
  postLogoutRedirectUris: string[]
  allowedScopes: string
  isPublic: boolean
  logoUrl: string | null
  clientUri: string | null
  policyUri: string | null
  tosUri: string | null
  jwksUri: string | null
  grantAuthorizationCode: boolean
  grantRefreshToken: boolean
  accessTokenTtlSeconds: number
  refreshTokenTtlDays: number
  authorizationCodeTtlMinutes: number
  accessPolicy: OAuthAccessPolicy
  backchannelLogoutUri: string | null
  /** 上一把密钥仍有效时的失效时间，否则为 null */
  previousSecretExpiresAt: string | null
  createdAt: string
  updatedAt: string
}

export type EnableOAuthForApplicationInput = {
  name: string
  clientId?: string
  redirectUris: unknown
  postLogoutRedirectUris?: unknown
  allowedScopes: string
  confidential: boolean
  plainSecret?: string | null
  logoUrl?: string | null
  clientUri?: string | null
  policyUri?: string | null
  tosUri?: string | null
  jwksUri?: string | null
  grantRefreshToken?: boolean
  accessTokenTtlSeconds?: number
  refreshTokenTtlDays?: number
  authorizationCodeTtlMinutes?: number
  accessPolicy?: unknown
  backchannelLogoutUri?: unknown
}

function grantsToCsv(grantRefresh: boolean): string {
  return grantRefresh ? 'authorization_code,refresh_token' : 'authorization_code'
}

function normAccessTtl(v: unknown, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : Number(v)
  const x = Number.isFinite(n) ? Math.floor(n) : fallback
  return Math.min(86400, Math.max(300, x))
}

function normRefreshDays(v: unknown, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : Number(v)
  const x = Number.isFinite(n) ? Math.floor(n) : fallback
  return Math.min(365, Math.max(1, x))
}

function normCodeMin(v: unknown, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : Number(v)
  const x = Number.isFinite(n) ? Math.floor(n) : fallback
  return Math.min(60, Math.max(1, x))
}

function toDto(row: OAuth2ClientRow): OAuth2ClientAdminDto {
  const g = parseGrantTypesCsv(row.allowedGrantTypes)
  return {
    id: row.applicationId,
    clientId: row.clientId,
    name: row.name,
    redirectUris: parseRedirectUris(row.redirectUrisJson),
    postLogoutRedirectUris: parseRedirectUris(row.postLogoutRedirectUrisJson || '[]'),
    allowedScopes: row.allowedScopes,
    isPublic: !row.clientSecretHash || row.clientSecretHash === '',
    logoUrl: row.logoUrl,
    clientUri: row.clientUri,
    policyUri: row.policyUri,
    tosUri: row.tosUri,
    jwksUri: row.jwksUri,
    grantAuthorizationCode: true,
    grantRefreshToken: g.has('refresh_token'),
    accessTokenTtlSeconds: normAccessTtl(row.accessTokenTtlSeconds, 3600),
    refreshTokenTtlDays: normRefreshDays(row.refreshTokenTtlDays, 30),
    authorizationCodeTtlMinutes: normCodeMin(row.authorizationCodeTtlMinutes, 10),
    accessPolicy: row.accessPolicy,
    backchannelLogoutUri: row.backchannelLogoutUri,
    previousSecretExpiresAt:
      row.previousClientSecretExpiresAt && row.previousClientSecretExpiresAt > nowIso()
        ? row.previousClientSecretExpiresAt
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function listOAuth2ClientsAdmin(): Promise<OAuth2ClientAdminDto[]> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT o.*, a."name" AS "applicationName"
          FROM "OAuth2Client" o
          INNER JOIN "Application" a ON a."id" = o."applicationId"
          ORDER BY o."createdAt" DESC`,
    args: [],
  })
  const out: OAuth2ClientAdminDto[] = []
  for (const raw of r.rows) {
    out.push(toDto(mapOAuth2ClientRow(raw as unknown as Record<string, unknown>)))
  }
  return out
}

export async function getOAuth2ClientAdminById(applicationId: string): Promise<OAuth2ClientAdminDto | null> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT o.*, a."name" AS "applicationName"
          FROM "OAuth2Client" o
          INNER JOIN "Application" a ON a."id" = o."applicationId"
          WHERE o."applicationId" = ?`,
    args: [applicationId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  return toDto(mapOAuth2ClientRow(row))
}

/** 把唯一约束错误翻译成可操作的提示 */
function rethrowConflict(e: unknown): never {
  if (isUniqueConstraintError(e)) {
    throw new OAuthClientInputError(
      /Application/.test(e instanceof Error ? e.message : '') ? '同一组织内已有同名应用' : 'client_id 已存在'
    )
  }
  throw e
}

const MIN_SECRET_LENGTH = 16

function resolveNewSecret(custom: unknown): string {
  const text = custom == null ? '' : String(custom).trim()
  if (!text) return randomBytes(32).toString('base64url')
  if (text.length < MIN_SECRET_LENGTH) {
    throw new OAuthClientInputError(`自定义 Client Secret 至少 ${MIN_SECRET_LENGTH} 个字符，建议留空自动生成`)
  }
  return text
}

/** 旧密钥过渡期（小时），0 表示立即失效 */
function normGraceHours(v: unknown): number {
  const n = Math.floor(Number(v ?? 0))
  return Number.isFinite(n) ? Math.min(168, Math.max(0, n)) : 0
}

/** 在已有应用上首次写入 OAuth/OIDC 客户端配置（该应用尚无 OAuth2Client 行） */
export async function enableOAuthForApplication(
  applicationId: string,
  input: EnableOAuthForApplicationInput
): Promise<{ dto: OAuth2ClientAdminDto; plainSecret: string | null }> {
  const db = getDb()
  const appEx = await db.execute({ sql: `SELECT 1 FROM "Application" WHERE "id" = ?`, args: [applicationId] })
  if (!appEx.rows[0]) throw new OAuthClientInputError('应用不存在')

  const dup = await db.execute({
    sql: `SELECT 1 FROM "OAuth2Client" WHERE "applicationId" = ?`,
    args: [applicationId],
  })
  if (dup.rows[0]) throw new OAuthClientInputError('该应用已配置 OIDC 客户端，请直接编辑')

  const name = String(input.name || '').trim()
  if (!name) throw new OAuthClientInputError('名称必填')

  const redirectUris = normalizeRedirectUris(input.redirectUris)
  if (!redirectUris.length) throw new OAuthClientInputError('至少填写一个回调 URI')

  const backchannelLogoutUri = normalizeBackchannelLogoutUri(input.backchannelLogoutUri, redirectUris)
  const postLogoutRedirectUris = normalizeRedirectUris(input.postLogoutRedirectUris ?? [])
  const postLogoutJson = JSON.stringify(postLogoutRedirectUris)

  const allowedScopes = String(input.allowedScopes || '').trim() || 'openid profile email offline_access'
  const clientId =
    String(input.clientId || '')
      .trim()
      .replace(/\s+/g, '') || `oauth_${randomBytes(10).toString('base64url').replace(/=/g, '')}`

  const grantRefresh = Boolean(input.grantRefreshToken)
  const allowedGrantTypes = grantsToCsv(grantRefresh)

  const accessTokenTtlSeconds = normAccessTtl(input.accessTokenTtlSeconds, 3600)
  const refreshTokenTtlDays = normRefreshDays(input.refreshTokenTtlDays, 30)
  const authorizationCodeTtlMinutes = normCodeMin(input.authorizationCodeTtlMinutes, 10)

  let clientSecretHash: string | null = null
  let plainSecret: string | null = null
  if (input.confidential) {
    plainSecret = resolveNewSecret(input.plainSecret)
    clientSecretHash = bcrypt.hashSync(plainSecret, 10)
  }

  const t = nowIso()
  const redirectUrisJson = JSON.stringify(redirectUris)
  const oauthId = newId()

  const logoUrl = normalizeDisplayUrl(input.logoUrl, '应用图标 URL')
  const clientUri = normalizeDisplayUrl(input.clientUri, '应用主页 URL')
  const policyUri = normalizeDisplayUrl(input.policyUri, '隐私政策 URL')
  const tosUri = normalizeDisplayUrl(input.tosUri, '服务条款 URL')
  const jwksUri = normalizeDisplayUrl(input.jwksUri, 'JWKS URI')

  try {
    await withWriteTx(async (tx) => {
      await tx.execute({
        sql: `INSERT INTO "OAuth2Client" (
          "id","applicationId","clientId","clientSecretHash","redirectUrisJson","allowedScopes",
          "logoUrl","clientUri","policyUri","tosUri","postLogoutRedirectUrisJson","jwksUri",
          "allowedGrantTypes","accessTokenTtlSeconds","refreshTokenTtlDays","authorizationCodeTtlMinutes",
          "accessPolicy","backchannelLogoutUri","createdAt","updatedAt"
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        args: [
          oauthId,
          applicationId,
          clientId,
          clientSecretHash,
          redirectUrisJson,
          allowedScopes,
          logoUrl,
          clientUri,
          policyUri,
          tosUri,
          postLogoutJson,
          jwksUri,
          allowedGrantTypes,
          accessTokenTtlSeconds,
          refreshTokenTtlDays,
          authorizationCodeTtlMinutes,
          parseAccessPolicy(input.accessPolicy),
          backchannelLogoutUri,
          t,
          t,
        ],
      })
      await tx.execute({
        sql: `UPDATE "Application" SET "name" = ?, "updatedAt" = ? WHERE "id" = ?`,
        args: [name, t, applicationId],
      })
    })
  } catch (e) {
    rethrowConflict(e)
  }

  const dto = await getOAuth2ClientAdminById(applicationId)
  if (!dto) throw new Error('保存后读取失败')
  return { dto, plainSecret: input.confidential ? plainSecret : null }
}

export async function updateOAuth2ClientAdmin(
  applicationId: string,
  input: {
    name?: string
    redirectUris?: unknown
    postLogoutRedirectUris?: unknown
    allowedScopes?: string
    confidential?: boolean
    plainSecret?: string | null
    regenerateSecret?: boolean
    logoUrl?: string | null
    clientUri?: string | null
    policyUri?: string | null
    tosUri?: string | null
    jwksUri?: string | null
    grantRefreshToken?: boolean
    accessTokenTtlSeconds?: number
    refreshTokenTtlDays?: number
    authorizationCodeTtlMinutes?: number
    accessPolicy?: unknown
    backchannelLogoutUri?: unknown
    /** 更换密钥时旧密钥继续可用的小时数（0–168），默认立即失效 */
    secretGraceHours?: unknown
  }
): Promise<{ dto: OAuth2ClientAdminDto; plainSecret: string | null }> {
  const existing = await getOAuth2ClientAdminById(applicationId)
  if (!existing) throw new OAuthClientInputError('客户端不存在')

  const name = input.name != null ? String(input.name).trim() : existing.name
  if (!name) throw new OAuthClientInputError('名称必填')

  const redirectUris =
    input.redirectUris != null ? normalizeRedirectUris(input.redirectUris, existing.redirectUris) : existing.redirectUris
  if (!redirectUris.length) throw new OAuthClientInputError('至少填写一个回调 URI')

  const postLogoutRedirectUris =
    input.postLogoutRedirectUris != null
      ? normalizeRedirectUris(input.postLogoutRedirectUris, existing.postLogoutRedirectUris)
      : existing.postLogoutRedirectUris
  const postLogoutJson = JSON.stringify(postLogoutRedirectUris)

  const allowedScopes =
    input.allowedScopes != null
      ? String(input.allowedScopes).trim() || 'openid profile email offline_access'
      : existing.allowedScopes

  const grantRefresh = input.grantRefreshToken ?? existing.grantRefreshToken
  const allowedGrantTypes = grantsToCsv(Boolean(grantRefresh))

  const accessTokenTtlSeconds = normAccessTtl(
    input.accessTokenTtlSeconds !== undefined ? input.accessTokenTtlSeconds : existing.accessTokenTtlSeconds,
    existing.accessTokenTtlSeconds
  )
  const refreshTokenTtlDays = normRefreshDays(
    input.refreshTokenTtlDays !== undefined ? input.refreshTokenTtlDays : existing.refreshTokenTtlDays,
    existing.refreshTokenTtlDays
  )
  const authorizationCodeTtlMinutes = normCodeMin(
    input.authorizationCodeTtlMinutes !== undefined
      ? input.authorizationCodeTtlMinutes
      : existing.authorizationCodeTtlMinutes,
    existing.authorizationCodeTtlMinutes
  )

  const wantConfidential = input.confidential ?? !existing.isPublic
  let clientSecretHash: string | null = null
  let plainSecret: string | null = null

  const db = getDb()
  const cur = await db.execute({
    sql: `SELECT * FROM "OAuth2Client" WHERE "applicationId" = ?`,
    args: [applicationId],
  })
  const curRow = cur.rows[0] as unknown as Record<string, unknown> | undefined
  const curHash = curRow?.clientSecretHash == null ? null : String(curRow.clientSecretHash)

  if (wantConfidential) {
    if (input.regenerateSecret || (input.plainSecret != null && String(input.plainSecret).trim())) {
      plainSecret = resolveNewSecret(input.plainSecret)
      clientSecretHash = bcrypt.hashSync(plainSecret, 10)
    } else if (curHash) {
      clientSecretHash = curHash
    } else {
      plainSecret = randomBytes(32).toString('base64url')
      clientSecretHash = bcrypt.hashSync(plainSecret, 10)
    }
  }

  let previousHash = curRow?.previousClientSecretHash == null ? null : String(curRow.previousClientSecretHash)
  let previousExpiresAt =
    curRow?.previousClientSecretExpiresAt == null ? null : String(curRow.previousClientSecretExpiresAt)
  if (clientSecretHash !== curHash) {
    const graceHours = wantConfidential && curHash ? normGraceHours(input.secretGraceHours) : 0
    previousHash = graceHours ? curHash : null
    previousExpiresAt = graceHours ? new Date(Date.now() + graceHours * 3_600_000).toISOString() : null
  }
  const accessPolicy = input.accessPolicy === undefined ? existing.accessPolicy : parseAccessPolicy(input.accessPolicy)

  // 回调地址变更后也要重新核对是否同源
  const backchannelLogoutUri = normalizeBackchannelLogoutUri(
    input.backchannelLogoutUri === undefined ? existing.backchannelLogoutUri : input.backchannelLogoutUri, redirectUris)

  const logoUrl = input.logoUrl !== undefined ? normalizeDisplayUrl(input.logoUrl, '应用图标 URL') : existing.logoUrl
  const clientUri = input.clientUri !== undefined ? normalizeDisplayUrl(input.clientUri, '应用主页 URL') : existing.clientUri
  const policyUri = input.policyUri !== undefined ? normalizeDisplayUrl(input.policyUri, '隐私政策 URL') : existing.policyUri
  const tosUri = input.tosUri !== undefined ? normalizeDisplayUrl(input.tosUri, '服务条款 URL') : existing.tosUri
  const jwksUri = input.jwksUri !== undefined ? normalizeDisplayUrl(input.jwksUri, 'JWKS URI') : existing.jwksUri

  const t = nowIso()
  const redirectUrisJson = JSON.stringify(redirectUris)

  try {
    await withWriteTx(async (tx) => {
      await tx.execute({
        sql: `UPDATE "Application" SET "name" = ?, "updatedAt" = ? WHERE "id" = ?`,
        args: [name, t, applicationId],
      })

      await tx.execute({
        sql: `UPDATE "OAuth2Client" SET
          "clientSecretHash"=?,
          "redirectUrisJson"=?,
          "allowedScopes"=?,
          "logoUrl"=?,
          "clientUri"=?,
          "policyUri"=?,
          "tosUri"=?,
          "postLogoutRedirectUrisJson"=?,
          "jwksUri"=?,
          "allowedGrantTypes"=?,
          "accessTokenTtlSeconds"=?,
          "refreshTokenTtlDays"=?,
          "authorizationCodeTtlMinutes"=?,
          "accessPolicy"=?,
          "backchannelLogoutUri"=?,
          "previousClientSecretHash"=?,
          "previousClientSecretExpiresAt"=?,
          "updatedAt"=?
          WHERE "applicationId"=?`,
        args: [
          clientSecretHash,
          redirectUrisJson,
          allowedScopes,
          logoUrl,
          clientUri,
          policyUri,
          tosUri,
          postLogoutJson,
          jwksUri,
          allowedGrantTypes,
          accessTokenTtlSeconds,
          refreshTokenTtlDays,
          authorizationCodeTtlMinutes,
          accessPolicy,
          backchannelLogoutUri,
          previousHash,
          previousExpiresAt,
          t,
          applicationId,
        ],
      })
    })
  } catch (e) {
    rethrowConflict(e)
  }

  const dto = await getOAuth2ClientAdminById(applicationId)
  if (!dto) throw new Error('更新后读取失败')
  return { dto, plainSecret }
}

/** 解除 IdP 配置：删除 OAuth2Client；若应用下无功能模块则删除整条应用记录 */
export async function deleteOAuth2ClientAdmin(applicationId: string, actorUserId: string): Promise<boolean> {
  const db = getDb()
  const appRow = await db.execute({ sql: `SELECT "tenantId" FROM "Application" WHERE "id" = ?`, args: [applicationId] })
  if (!appRow.rows[0]) return false
  const tenantId = String(appRow.rows[0].tenantId)

  const fc = await db.execute({
    sql: `SELECT COUNT(*) as c FROM "Feature" WHERE "applicationId" = ?`,
    args: [applicationId],
  })
  const featureCount = Number((fc.rows[0] as unknown as { c: number }).c)

  await db.batch([
    // 不清理的话，同名 client_id 重建后旧令牌会复活
    ...OAUTH_CLIENT_TABLES.map((table) => ({
      sql: `DELETE FROM "${table}" WHERE "clientId" IN (SELECT "clientId" FROM "OAuth2Client" WHERE "applicationId" = ?)`,
      args: [applicationId],
    })),
    ...(featureCount > 0
      ? [{ sql: `DELETE FROM "OAuth2Client" WHERE "applicationId" = ?`, args: [applicationId] }]
      : [
          ...roleRemovalEntries(tenantId, actorUserId, 'r."applicationId" = ?', [applicationId]),
          { sql: `DELETE FROM "Application" WHERE "id" = ?`, args: [applicationId] },
        ]),
  ], 'write')
  return true
}
