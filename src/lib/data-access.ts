import { getDb, newId, nowIso, boolFromSql, isUniqueConstraintError } from '@/lib/db'
import { ORGANIZATIONS_CURRENT_MEMBERS_PAGE_SIZE } from '@/lib/organizations-current-members-params'
import { resolveTenantLifecycleDisplay, type TenantLifecycleDisplay } from '@/lib/tenant-lifecycle-display'
import { hashInvitationToken, newInvitationPlainToken } from '@/lib/invitation-token'
import { OAUTH_CLIENT_TABLES } from '@/lib/oauth2/store'
import { cancelDisabledNotices, enqueueLogoutNotices } from '@/lib/logout-notices'
import { hashPassword, isPasswordHash } from '@/lib/password'
import { withWriteTx } from '@/lib/db-tx'
import { bootstrapConsoleForTenant, CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import type { Transaction } from '@libsql/client'

export { isUniqueConstraintError }

/** @libsql/client execute 参数类型 */
type SqlArg = string | number | bigint | boolean | null
type SqlArgs = SqlArg[]

function mapApp(row: Record<string, unknown>) {
  const oid = row.oauthClientId == null ? '' : String(row.oauthClientId).trim()
  return {
    id: String(row.id),
    name: String(row.name),
    code: String(row.code),
    tenantId: String(row.tenantId ?? ''),
    description: row.description == null ? null : String(row.description),
    status: boolFromSql(row.status),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    oauthClientId: oid.length ? oid : null,
  }
}

function mapFeature(row: Record<string, unknown>, application?: ReturnType<typeof mapApp>) {
  return {
    id: String(row.id),
    name: String(row.name),
    code: String(row.code),
    description: row.description == null ? null : String(row.description),
    applicationId: String(row.applicationId),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    ...(application ? { application } : {}),
  }
}

function mapPermission(row: Record<string, unknown>, feature?: unknown) {
  return {
    id: String(row.id),
    name: String(row.name),
    code: String(row.code),
    description: row.description == null ? null : String(row.description),
    featureId: String(row.featureId),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    ...(feature !== undefined ? { feature } : {}),
  }
}

function mapRole(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    name: String(row.name),
    tenantId: String(row.tenantId ?? ''),
    description: row.description == null ? null : String(row.description),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

function mapUserRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    emailVerified: row.emailVerified == null ? null : String(row.emailVerified),
    image: row.image == null ? null : String(row.image),
    password: row.password == null ? null : String(row.password),
    avatar: row.avatar == null ? null : String(row.avatar),
    status: boolFromSql(row.status),
    isPlatformAdmin: boolFromSql(row.isPlatformAdmin),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

/** 对外返回的用户对象不得包含密码哈希。 */
function withoutPassword<T extends { password: string | null }>(user: T): Omit<T, 'password'> {
  const { password: _password, ...rest } = user
  void _password
  return rest
}

export type TenantRole = 'owner' | 'admin' | 'member'

/**
 * Issue #10：写入 JWT 的当前租户声明集合。
 * `currentTenantId` 为 null 时，`tenantRole` / `tenantPermissionCodes` 必须同时为 null，
 * 避免无租户上下文却携带前一租户的 RBAC 权限（与 `isPlatformAdmin` 平台只读语义对齐）。
 */
export type JwtTenantClaims = {
  isPlatformAdmin: boolean
  currentTenantId: string | null
  tenantRole: TenantRole | null
  tenantPermissionCodes: string[] | null
}

export async function resolveJwtTenantClaims(userId: string): Promise<JwtTenantClaims> {
  const db = getDb()
  const ur = await db.execute({
    sql: `SELECT "isPlatformAdmin" FROM "User" WHERE "id" = ?`,
    args: [userId],
  })
  const urow = ur.rows[0] as unknown as Record<string, unknown> | undefined
  const isPlatformAdmin = urow ? boolFromSql(urow.isPlatformAdmin) : false
  const mr = await db.execute({
    sql: `SELECT "tenantId", "tenantRole" FROM "UserTenant" WHERE "userId" = ? ORDER BY "createdAt" ASC`,
    args: [userId],
  })
  const memberships = mr.rows as unknown as Record<string, unknown>[]
  const first = memberships[0]
  if (!first) {
    return {
      isPlatformAdmin,
      currentTenantId: null,
      tenantRole: null,
      tenantPermissionCodes: null,
    }
  }
  const currentTenantId = String(first.tenantId)
  const tr = String(first.tenantRole)
  const tenantRole = tr === 'owner' || tr === 'admin' || tr === 'member' ? tr : null
  const tenantPermissionCodes = await listTenantPermissionCodesForUser(userId, currentTenantId)
  return { isPlatformAdmin, currentTenantId, tenantRole, tenantPermissionCodes }
}

export async function getUserTenantMembership(
  userId: string,
  tenantId: string
): Promise<{ tenantRole: TenantRole } | null> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "tenantRole" FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`,
    args: [userId, tenantId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const tr = String(row.tenantRole)
  if (tr !== 'owner' && tr !== 'admin' && tr !== 'member') return null
  return { tenantRole: tr }
}

/**
 * 控制台权限只认本组织「控制台应用」名下的权限码。否则业务项目自定义的同名权限码
 * （例如某项目自己的 `user:delete`）会连带授予 ProfileHub 控制台权限。
 * 组织内没有控制台应用时保持旧行为，避免历史数据被锁在门外。占位参数：tenantId, code, tenantId, code。
 */
const CONSOLE_PERMISSION_SCOPE = `INNER JOIN "Feature" f ON f."id" = p."featureId"
          INNER JOIN "Application" a ON a."id" = f."applicationId" AND (
            (a."tenantId" = ? AND a."code" = ?)
            OR NOT EXISTS (SELECT 1 FROM "Application" c WHERE c."tenantId" = ? AND c."code" = ?)
          )`
const consoleScopeArgs = (tenantId: string) => [tenantId, CONSOLE_APPLICATION_CODE, tenantId, CONSOLE_APPLICATION_CODE]

/**
 * 当前用户在指定租户下是否通过任一 `UserRole` 持有该 permission 码（`Role` 与 `RolePermission` 均带 `tenantId` 作用域）。
 */
export async function userHasPermission(
  userId: string,
  tenantId: string,
  permissionCode: string
): Promise<boolean> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT 1 AS "x" FROM "UserRole" ur
          INNER JOIN "Role" r ON r."id" = ur."roleId" AND r."tenantId" = ?
          INNER JOIN "RolePermission" rp ON rp."roleId" = r."id"
          INNER JOIN "Permission" p ON p."id" = rp."permissionId" AND p."code" = ?
          ${CONSOLE_PERMISSION_SCOPE}
          WHERE ur."userId" = ?
          LIMIT 1`,
    args: [tenantId, permissionCode, ...consoleScopeArgs(tenantId), userId],
  })
  return !!r.rows[0]
}

/**
 * Issue #10：当前用户在租户内通过 `UserRole` 聚合得到的全部 `Permission.code`（去重、按 code 升序）。
 *
 * 与 `userHasPermission` 走同一连结条件（`Role.tenantId` 必须等于目标租户），
 * 用于把"当前租户下生效的权限快照"写入 JWT / session，并在租户切换时刷新。
 */
export async function listTenantPermissionCodesForUser(
  userId: string,
  tenantId: string
): Promise<string[]> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT DISTINCT p."code" AS "code" FROM "UserRole" ur
          INNER JOIN "Role" r ON r."id" = ur."roleId" AND r."tenantId" = ?
          INNER JOIN "RolePermission" rp ON rp."roleId" = r."id"
          INNER JOIN "Permission" p ON p."id" = rp."permissionId"
          ${CONSOLE_PERMISSION_SCOPE}
          WHERE ur."userId" = ?
          ORDER BY p."code" ASC`,
    args: [tenantId, ...consoleScopeArgs(tenantId), userId],
  })
  return (r.rows as unknown as { code: unknown }[])
    .map((row) => String(row.code))
    .filter((code) => code.length > 0)
}

export async function listTenantsForUser(userId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT t.*, ut."tenantRole" AS "membershipRole"
          FROM "Tenant" t
          INNER JOIN "UserTenant" ut ON ut."tenantId" = t."id"
          WHERE ut."userId" = ?
          ORDER BY t."name" ASC`,
    args: [userId],
  })
  return (r.rows as unknown as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    membershipRole: String(row.membershipRole),
    archivedAt: row.archivedAt == null ? null : String(row.archivedAt),
    suspendedAt: row.suspendedAt == null ? null : String(row.suspendedAt),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }))
}

export async function listTenantsPlatformOverview() {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT t."id", t."name", t."slug", t."createdAt", t."updatedAt",
          t."suspendedAt", t."archivedAt",
          (SELECT COUNT(*) FROM "Application" a WHERE a."tenantId" = t."id") AS "applicationCount",
          (SELECT COUNT(*) FROM "UserTenant" ut WHERE ut."tenantId" = t."id") AS "memberCount"
          FROM "Tenant" t
          ORDER BY t."createdAt" DESC`,
    args: [],
  })
  return (r.rows as unknown as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    suspendedAt: row.suspendedAt == null ? null : String(row.suspendedAt),
    archivedAt: row.archivedAt == null ? null : String(row.archivedAt),
    applicationCount: Number(row.applicationCount ?? 0),
    memberCount: Number(row.memberCount ?? 0),
  }))
}

function slugifyTenantSlug(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return s.slice(0, 63) || `tenant-${newId().slice(0, 8)}`
}

export async function createTenantAsOwner(input: { name: string; slug?: string | null }, ownerUserId: string) {
  const db = getDb()
  const id = newId()
  const slug = slugifyTenantSlug(input.slug?.trim() || input.name)
  const t = nowIso()
  await withWriteTx(async (tx) => {
    await tx.execute({
      sql: `INSERT INTO "Tenant" ("id","name","slug","createdAt","updatedAt") VALUES (?,?,?,?,?)`,
      args: [id, input.name.trim(), slug, t, t],
    })
    await tx.execute({
      sql: `INSERT INTO "UserTenant" ("userId","tenantId","tenantRole","createdAt") VALUES (?,?,?,?)`,
      args: [ownerUserId, id, 'owner', t],
    })
    await bootstrapConsoleForTenant(tx, id, ownerUserId)
  })
  const out = await db.execute({ sql: `SELECT * FROM "Tenant" WHERE "id" = ?`, args: [id] })
  const row = out.rows[0] as unknown as Record<string, unknown>
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

async function loadFeaturesWithPermissionsForAppIds(applicationIds: string[]) {
  if (applicationIds.length === 0) return { features: [] as Record<string, unknown>[], permsByFeature: new Map<string, unknown[]>() }
  const db = getDb()
  const placeholders = applicationIds.map(() => '?').join(',')
  const fr = await db.execute({
    sql: `SELECT * FROM "Feature" WHERE "applicationId" IN (${placeholders}) ORDER BY "createdAt" DESC`,
    args: applicationIds,
  })
  const features = fr.rows as unknown as Record<string, unknown>[]
  const featureIds = features.map((f) => String(f.id))
  const permsByFeature = new Map<string, unknown[]>()
  if (featureIds.length === 0) return { features, permsByFeature }
  const ph2 = featureIds.map(() => '?').join(',')
  const pr = await db.execute({
    sql: `SELECT * FROM "Permission" WHERE "featureId" IN (${ph2})`,
    args: featureIds,
  })
  for (const p of pr.rows as unknown as Record<string, unknown>[]) {
    const fid = String(p.featureId)
    if (!permsByFeature.has(fid)) permsByFeature.set(fid, [])
    permsByFeature.get(fid)!.push(mapPermission(p))
  }
  return { features, permsByFeature }
}

export async function listApplications(tenantId: string, search: string) {
  const db = getDb()
  let sql = `SELECT a.*, o."clientId" AS "oauthClientId" FROM "Application" a LEFT JOIN "OAuth2Client" o ON o."applicationId" = a."id" WHERE a."tenantId" = ?`
  const args: SqlArgs = [tenantId]
  if (search) {
    sql += ` AND (a."name" LIKE ? OR a."code" LIKE ?)`
    const p = `%${search.replace(/%/g, '')}%`
    args.push(p, p)
  }
  sql += ` ORDER BY a."createdAt" DESC`
  const r = await db.execute({ sql, args })
  const apps = (r.rows as unknown as Record<string, unknown>[]).map(mapApp)
  const ids = apps.map((a) => a.id)
  const { features, permsByFeature } = await loadFeaturesWithPermissionsForAppIds(ids)
  const featsByApp = new Map<string, ReturnType<typeof mapFeature>[]>()
  for (const f of features) {
    const aid = String(f.applicationId)
    if (!featsByApp.has(aid)) featsByApp.set(aid, [])
    const perms = (permsByFeature.get(String(f.id)) ?? []) as ReturnType<typeof mapPermission>[]
    featsByApp.get(aid)!.push(Object.assign(mapFeature(f), { permissions: perms }))
  }
  return apps.map((a) => ({ ...a, features: featsByApp.get(a.id) ?? [] }))
}

export async function getApplicationById(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT a.*, o."clientId" AS "oauthClientId" FROM "Application" a LEFT JOIN "OAuth2Client" o ON o."applicationId" = a."id" WHERE a."id" = ? AND a."tenantId" = ?`,
    args: [id, tenantId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const app = mapApp(row)
  const { features, permsByFeature } = await loadFeaturesWithPermissionsForAppIds([id])
  const feats = features.map((f) => ({
    ...mapFeature(f),
    permissions: (permsByFeature.get(String(f.id)) ?? []) as ReturnType<typeof mapPermission>[],
  }))
  return { ...app, features: feats }
}

export async function createApplication(input: {
  tenantId: string
  name: string
  code: string
  description?: string | null
  status?: boolean
}) {
  const db = getDb()
  const id = newId()
  const t = nowIso()
  const st = input.status === false ? 0 : 1
  await db.execute({
    sql: `INSERT INTO "Application" ("id","name","code","description","status","tenantId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?)`,
    args: [id, input.name, input.code, input.description ?? null, st, input.tenantId, t, t],
  })
  return getApplicationById(id, input.tenantId)
}

export async function updateApplication(
  id: string,
  tenantId: string,
  data: { name: string; code: string; description?: string | null; status?: boolean }
) {
  const db = getDb()
  const t = nowIso()
  // 未提交 status 时保持原值，避免一次普通编辑把已停用的应用重新启用
  const st = data.status === undefined ? null : data.status ? 1 : 0
  await db.execute({
    sql: `UPDATE "Application" SET "name"=?, "code"=?, "description"=?, "status"=COALESCE(?, "status"), "updatedAt"=? WHERE "id"=? AND "tenantId"=?`,
    args: [data.name, data.code, data.description ?? null, st, t, id, tenantId],
  })
  return getApplicationById(id, tenantId)
}

export async function deleteApplication(id: string, tenantId: string) {
  const db = getDb()
  await db.batch([
    // 这些表按 clientId 关联且无外键：不清理的话，日后同名 client_id 重建会让旧令牌复活，或收到旧通知
    ...OAUTH_CLIENT_TABLES.map((table) => ({
      sql: `DELETE FROM "${table}" WHERE "clientId" IN (
              SELECT o."clientId" FROM "OAuth2Client" o JOIN "Application" a ON a."id" = o."applicationId"
              WHERE a."id" = ? AND a."tenantId" = ?)`,
      args: [id, tenantId],
    })),
    { sql: `DELETE FROM "Application" WHERE "id" = ? AND "tenantId" = ?`, args: [id, tenantId] },
  ], 'write')
}

export async function listFeatures(tenantId: string, search: string, applicationId: string) {
  const db = getDb()
  let sql = `SELECT f.*, a."id" as a_id, a."name" as a_name, a."code" as a_code, a."description" as a_description, a."status" as a_status, a."tenantId" as a_tenantId, a."createdAt" as a_createdAt, a."updatedAt" as a_updatedAt
              FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId"`
  const args: SqlArgs = []
  const cond: string[] = [`a."tenantId" = ?`]
  args.push(tenantId)
  if (applicationId) {
    cond.push(`f."applicationId" = ?`)
    args.push(applicationId)
  }
  if (search) {
    cond.push(`(f."name" LIKE ? OR f."code" LIKE ?)`)
    const p = `%${search.replace(/%/g, '')}%`
    args.push(p, p)
  }
  if (cond.length) sql += ` WHERE ${cond.join(' AND ')}`
  sql += ` ORDER BY f."createdAt" DESC`
  const r = await db.execute({ sql, args })
  const rows = r.rows as unknown as Record<string, unknown>[]
  const { permsByFeature } = await loadFeaturesWithPermissionsForAppIds([...new Set(rows.map((row) => String(row.a_id)))])
  const out = []
  for (const row of rows) {
    const application = mapApp({
      id: row.a_id,
      name: row.a_name,
      code: row.a_code,
      description: row.a_description,
      status: row.a_status,
      tenantId: row.a_tenantId,
      createdAt: row.a_createdAt,
      updatedAt: row.a_updatedAt,
    })
    const permissions = (permsByFeature.get(String(row.id)) ?? []) as ReturnType<typeof mapPermission>[]
    out.push({ ...mapFeature(row), application, permissions })
  }
  return out
}

export async function getFeatureById(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT f.*, a."id" as a_id, a."name" as a_name, a."code" as a_code, a."description" as a_description, a."status" as a_status, a."tenantId" as a_tenantId, a."createdAt" as a_createdAt, a."updatedAt" as a_updatedAt
          FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId" WHERE f."id" = ? AND a."tenantId" = ?`,
    args: [id, tenantId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const application = mapApp({
    id: row.a_id,
    name: row.a_name,
    code: row.a_code,
    description: row.a_description,
    status: row.a_status,
    tenantId: row.a_tenantId,
    createdAt: row.a_createdAt,
    updatedAt: row.a_updatedAt,
  })
  const pr = await db.execute({ sql: `SELECT * FROM "Permission" WHERE "featureId" = ?`, args: [id] })
  const permissions = (pr.rows as unknown as Record<string, unknown>[]).map((p) => mapPermission(p))
  return { ...mapFeature(row), application, permissions }
}

export async function createFeature(input: {
  name: string
  code: string
  description?: string | null
  applicationId: string
  tenantId: string
}) {
  const db = getDb()
  const check = await db.execute({
    sql: `SELECT 1 FROM "Application" WHERE "id" = ? AND "tenantId" = ?`,
    args: [input.applicationId, input.tenantId],
  })
  if (!check.rows[0]) return null
  const id = newId()
  const t = nowIso()
  await db.execute({
    sql: `INSERT INTO "Feature" ("id","name","code","description","applicationId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
    args: [id, input.name, input.code, input.description ?? null, input.applicationId, t, t],
  })
  return getFeatureById(id, input.tenantId)
}

export async function updateFeature(
  id: string,
  tenantId: string,
  data: { name: string; code: string; description?: string | null; applicationId: string }
) {
  const db = getDb()
  const check = await db.execute({
    sql: `SELECT 1 FROM "Application" WHERE "id" = ? AND "tenantId" = ?`,
    args: [data.applicationId, tenantId],
  })
  if (!check.rows[0]) return null
  const t = nowIso()
  await db.execute({
    sql: `UPDATE "Feature" SET "name"=?, "code"=?, "description"=?, "applicationId"=?, "updatedAt"=? WHERE "id"=?`,
    args: [data.name, data.code, data.description ?? null, data.applicationId, t, id],
  })
  return getFeatureById(id, tenantId)
}

export async function deleteFeature(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT f."id" FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId" WHERE f."id" = ? AND a."tenantId" = ?`,
    args: [id, tenantId],
  })
  if (!r.rows[0]) return
  await db.execute({ sql: `DELETE FROM "Feature" WHERE "id" = ?`, args: [id] })
}

export async function listPermissions(tenantId: string, search: string, featureId: string) {
  const db = getDb()
  let sql = `SELECT p.*, f."id" as f_id, f."name" as f_name, f."code" as f_code, f."description" as f_description, f."applicationId" as f_applicationId, f."createdAt" as f_createdAt, f."updatedAt" as f_updatedAt,
              a."id" as app_id, a."name" as app_name, a."code" as app_code, a."description" as app_description, a."status" as app_status, a."tenantId" as app_tenantId, a."createdAt" as app_createdAt, a."updatedAt" as app_updatedAt
              FROM "Permission" p
              JOIN "Feature" f ON f."id" = p."featureId"
              JOIN "Application" a ON a."id" = f."applicationId"
              WHERE a."tenantId" = ?`
  const args: SqlArgs = [tenantId]
  const cond: string[] = []
  if (featureId) {
    cond.push(`p."featureId" = ?`)
    args.push(featureId)
  }
  if (search) {
    cond.push(`(p."name" LIKE ? OR p."code" LIKE ?)`)
    const p = `%${search.replace(/%/g, '')}%`
    args.push(p, p)
  }
  if (cond.length) sql += ` AND ${cond.join(' AND ')}`
  sql += ` ORDER BY p."createdAt" DESC`
  const r = await db.execute({ sql, args })
  return (r.rows as unknown as Record<string, unknown>[]).map((row) => {
    const feature = mapFeature(
      {
        id: row.f_id,
        name: row.f_name,
        code: row.f_code,
        description: row.f_description,
        applicationId: row.f_applicationId,
        createdAt: row.f_createdAt,
        updatedAt: row.f_updatedAt,
      },
      mapApp({
        id: row.app_id,
        name: row.app_name,
        code: row.app_code,
        description: row.app_description,
        status: row.app_status,
        tenantId: row.app_tenantId,
        createdAt: row.app_createdAt,
        updatedAt: row.app_updatedAt,
      })
    )
    return mapPermission(row, feature)
  })
}

export async function getPermissionById(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT p.*, f."id" as f_id, f."name" as f_name, f."code" as f_code, f."description" as f_description, f."applicationId" as f_applicationId, f."createdAt" as f_createdAt, f."updatedAt" as f_updatedAt,
              a."id" as app_id, a."name" as app_name, a."code" as app_code, a."description" as app_description, a."status" as app_status, a."tenantId" as app_tenantId, a."createdAt" as app_createdAt, a."updatedAt" as app_updatedAt
              FROM "Permission" p
              JOIN "Feature" f ON f."id" = p."featureId"
              JOIN "Application" a ON a."id" = f."applicationId"
              WHERE p."id" = ? AND a."tenantId" = ?`,
    args: [id, tenantId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const feature = mapFeature(
    {
      id: row.f_id,
      name: row.f_name,
      code: row.f_code,
      description: row.f_description,
      applicationId: row.f_applicationId,
      createdAt: row.f_createdAt,
      updatedAt: row.f_updatedAt,
    },
    mapApp({
      id: row.app_id,
      name: row.app_name,
      code: row.app_code,
      description: row.app_description,
      status: row.app_status,
      tenantId: row.app_tenantId,
      createdAt: row.app_createdAt,
      updatedAt: row.app_updatedAt,
    })
  )
  return mapPermission(row, feature)
}

export async function createPermission(input: {
  tenantId: string
  name: string
  code: string
  description?: string | null
  featureId: string
}) {
  const db = getDb()
  const ok = await db.execute({
    sql: `SELECT 1 FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId" WHERE f."id" = ? AND a."tenantId" = ?`,
    args: [input.featureId, input.tenantId],
  })
  if (!ok.rows[0]) return null
  const id = newId()
  const t = nowIso()
  await db.execute({
    sql: `INSERT INTO "Permission" ("id","name","code","description","featureId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
    args: [id, input.name, input.code, input.description ?? null, input.featureId, t, t],
  })
  return getPermissionById(id, input.tenantId)
}

export async function updatePermission(
  id: string,
  tenantId: string,
  data: { name: string; code: string; description?: string | null; featureId: string }
) {
  const db = getDb()
  const ok = await db.execute({
    sql: `SELECT 1 FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId" WHERE f."id" = ? AND a."tenantId" = ?`,
    args: [data.featureId, tenantId],
  })
  if (!ok.rows[0]) return null
  const t = nowIso()
  await db.execute({
    sql: `UPDATE "Permission" SET "name"=?, "code"=?, "description"=?, "featureId"=?, "updatedAt"=? WHERE "id"=?`,
    args: [data.name, data.code, data.description ?? null, data.featureId, t, id],
  })
  return getPermissionById(id, tenantId)
}

export async function deletePermission(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT p."id" FROM "Permission" p
          JOIN "Feature" f ON f."id" = p."featureId"
          JOIN "Application" a ON a."id" = f."applicationId"
          WHERE p."id" = ? AND a."tenantId" = ?`,
    args: [id, tenantId],
  })
  if (!r.rows[0]) return
  await db.execute({ sql: `DELETE FROM "Permission" WHERE "id" = ?`, args: [id] })
}

async function attachRoleRelations(roles: ReturnType<typeof mapRole>[]) {
  const db = getDb()
  const ids = roles.map((r) => r.id)
  if (!ids.length) return roles.map((r) => ({ ...r, users: [] as unknown[], permissions: [] as unknown[] }))
  const ph = ids.map(() => '?').join(',')
  const ur = await db.execute({
    sql: `SELECT ur.*, u."id" as u_id, u."name" as u_name, u."email" as u_email, u."emailVerified" as u_emailVerified, u."image" as u_image, u."avatar" as u_avatar, u."status" as u_status, u."createdAt" as u_createdAt, u."updatedAt" as u_updatedAt
          FROM "UserRole" ur JOIN "User" u ON u."id" = ur."userId" WHERE ur."roleId" IN (${ph})`,
    args: ids,
  })
  const rp = await db.execute({
    sql: `SELECT rp.*, p."id" as p_id, p."name" as p_name, p."code" as p_code, p."description" as p_description, p."featureId" as p_featureId, p."createdAt" as p_createdAt, p."updatedAt" as p_updatedAt
          FROM "RolePermission" rp JOIN "Permission" p ON p."id" = rp."permissionId" WHERE rp."roleId" IN (${ph})`,
    args: ids,
  })
  const usersByRole = new Map<string, unknown[]>()
  for (const row of ur.rows as unknown as Record<string, unknown>[]) {
    const rid = String(row.roleId)
    if (!usersByRole.has(rid)) usersByRole.set(rid, [])
    usersByRole.get(rid)!.push({
      userId: String(row.userId),
      roleId: String(row.roleId),
      createdAt: String(row.createdAt),
      user: withoutPassword(mapUserRow({
        id: row.u_id,
        name: row.u_name,
        email: row.u_email,
        emailVerified: row.u_emailVerified,
        image: row.u_image,
        avatar: row.u_avatar,
        status: row.u_status,
        createdAt: row.u_createdAt,
        updatedAt: row.u_updatedAt,
      })),
    })
  }
  const permsByRole = new Map<string, unknown[]>()
  for (const row of rp.rows as unknown as Record<string, unknown>[]) {
    const rid = String(row.roleId)
    if (!permsByRole.has(rid)) permsByRole.set(rid, [])
    permsByRole.get(rid)!.push({
      roleId: String(row.roleId),
      permissionId: String(row.permissionId),
      createdAt: String(row.createdAt),
      permission: mapPermission({
        id: row.p_id,
        name: row.p_name,
        code: row.p_code,
        description: row.p_description,
        featureId: row.p_featureId,
        createdAt: row.p_createdAt,
        updatedAt: row.p_updatedAt,
      }),
    })
  }
  return roles.map((r) => ({
    ...r,
    users: usersByRole.get(r.id) ?? [],
    permissions: permsByRole.get(r.id) ?? [],
  }))
}

export async function listRoles(tenantId: string, search: string) {
  const db = getDb()
  let sql = `SELECT * FROM "Role" WHERE "tenantId" = ?`
  const args: SqlArgs = [tenantId]
  if (search) {
    sql += ` AND ("name" LIKE ? OR IFNULL("description",'') LIKE ?)`
    const p = `%${search.replace(/%/g, '')}%`
    args.push(p, p)
  }
  sql += ` ORDER BY "createdAt" DESC`
  const r = await db.execute({ sql, args })
  const roles = (r.rows as unknown as Record<string, unknown>[]).map(mapRole)
  return attachRoleRelations(roles)
}

export async function getRoleById(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT * FROM "Role" WHERE "id" = ? AND "tenantId" = ?`,
    args: [id, tenantId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const [full] = await attachRoleRelations([mapRole(row)])
  return full
}

async function insertRolePermissions(tx: Transaction, roleId: string, tenantId: string, permissionIds: string[]) {
  const t = nowIso()
  for (const pid of new Set(permissionIds)) {
    // 只接受本租户应用下的权限，其余忽略
    await tx.execute({
      sql: `INSERT INTO "RolePermission" ("roleId","permissionId","createdAt")
            SELECT ?, p."id", ? FROM "Permission" p
            JOIN "Feature" f ON f."id" = p."featureId"
            JOIN "Application" a ON a."id" = f."applicationId"
            WHERE p."id" = ? AND a."tenantId" = ?`,
      args: [roleId, t, pid, tenantId],
    })
  }
}

export async function createRole(input: {
  tenantId: string
  name: string
  description?: string | null
  permissionIds?: string[]
}) {
  const id = newId()
  const t = nowIso()
  await withWriteTx(async (tx) => {
    await tx.execute({
      sql: `INSERT INTO "Role" ("id","name","description","tenantId","createdAt","updatedAt") VALUES (?,?,?,?,?,?)`,
      args: [id, input.name, input.description ?? null, input.tenantId, t, t],
    })
    await insertRolePermissions(tx, id, input.tenantId, input.permissionIds ?? [])
  })
  return getRoleById(id, input.tenantId)
}

/** `permissionIds` 省略时保持原有授权不变。 */
export async function updateRole(
  id: string,
  tenantId: string,
  data: { name: string; description?: string | null; permissionIds?: string[] }
) {
  const found = await withWriteTx(async (tx) => {
    const updated = await tx.execute({
      sql: `UPDATE "Role" SET "name"=?, "description"=?, "updatedAt"=? WHERE "id"=? AND "tenantId"=?`,
      args: [data.name, data.description ?? null, nowIso(), id, tenantId],
    })
    if (!updated.rowsAffected) return false
    if (data.permissionIds) {
      await tx.execute({ sql: `DELETE FROM "RolePermission" WHERE "roleId" = ?`, args: [id] })
      await insertRolePermissions(tx, id, tenantId, data.permissionIds)
    }
    return true
  })
  return found ? getRoleById(id, tenantId) : null
}

export async function deleteRole(id: string, tenantId: string) {
  const db = getDb()
  await db.execute({
    sql: `DELETE FROM "Role" WHERE "id" = ? AND "tenantId" = ?`,
    args: [id, tenantId],
  })
}

function parseMembershipTenantRole(row: Record<string, unknown>): TenantRole | null {
  const raw = row.membershipTenantRole
  if (raw == null) return null
  const tr = String(raw)
  if (tr === 'owner' || tr === 'admin' || tr === 'member') return tr
  return null
}

function mapUserRowWithTenantMembership(row: Record<string, unknown>) {
  const tenantRole = parseMembershipTenantRole(row)
  const u = mapUserRow(row)
  return { ...u, tenantRole }
}

/** 返回用户在租户下的 tenantRole；非成员为 null */
export async function getUserTenantRole(userId: string, tenantId: string): Promise<TenantRole | null> {
  const m = await getUserTenantMembership(userId, tenantId)
  return m?.tenantRole ?? null
}

async function attachUserRoles(
  users: (ReturnType<typeof mapUserRow> & { tenantRole: TenantRole | null })[],
  tenantId: string
) {
  const db = getDb()
  const ids = users.map((u) => u.id)
  if (!ids.length) return users.map((u) => ({ ...u, roles: [] as unknown[] })).map(withoutPassword)
  const ph = ids.map(() => '?').join(',')
  const rr = await db.execute({
    sql: `SELECT ur.*, r."id" as r_id, r."name" as r_name, r."description" as r_description, r."tenantId" as r_tenantId, r."createdAt" as r_createdAt, r."updatedAt" as r_updatedAt
          FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId" AND r."tenantId" = ?
          WHERE ur."userId" IN (${ph})`,
    args: [tenantId, ...ids],
  })
  const byUser = new Map<string, unknown[]>()
  for (const row of rr.rows as unknown as Record<string, unknown>[]) {
    const uid = String(row.userId)
    if (!byUser.has(uid)) byUser.set(uid, [])
    byUser.get(uid)!.push({
      userId: String(row.userId),
      roleId: String(row.roleId),
      createdAt: String(row.createdAt),
      role: mapRole({
        id: row.r_id,
        name: row.r_name,
        description: row.r_description,
        tenantId: row.r_tenantId,
        createdAt: row.r_createdAt,
        updatedAt: row.r_updatedAt,
      }),
    })
  }
  return users.map((u) => ({ ...withoutPassword(u), roles: byUser.get(u.id) ?? [] }))
}

/** 查询须带出 `membershipTenantRole` 与 `membershipCount`。规则说明见 `updateUser`。 */
function canEditIdentity(row: Record<string, unknown>, tenantId: string, actorUserId: string): boolean {
  if (String(row.id) === actorUserId) return true
  return row.managedByTenantId === tenantId && Number(row.membershipCount) === 1 &&
    !mapUserRow(row).isPlatformAdmin && row.membershipTenantRole !== 'owner'
}

const MEMBERSHIP_COUNT_SQL = `(SELECT COUNT(*) FROM "UserTenant" x WHERE x."userId" = u."id") AS "membershipCount"`

export async function listUsers(tenantId: string, search: string, actorUserId: string) {
  const db = getDb()
  let sql = `SELECT u.*, ut."tenantRole" AS "membershipTenantRole", ${MEMBERSHIP_COUNT_SQL} FROM "User" u
              INNER JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?`
  const args: SqlArgs = [tenantId]
  if (search) {
    sql += ` WHERE (u."name" LIKE ? OR u."email" LIKE ?)`
    const p = `%${search.replace(/%/g, '')}%`
    args.push(p, p)
  }
  sql += ` ORDER BY u."createdAt" DESC`
  const r = await db.execute({ sql, args })
  const rows = r.rows as unknown as Record<string, unknown>[]
  const users = await attachUserRoles(rows.map(mapUserRowWithTenantMembership), tenantId)
  return users.map((u, i) => ({ ...u, identityEditable: canEditIdentity(rows[i], tenantId, actorUserId) }))
}

export async function getUserById(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT u.*, ut."tenantRole" AS "membershipTenantRole" FROM "User" u
          INNER JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?
          WHERE u."id" = ?`,
    args: [tenantId, id],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const [u] = await attachUserRoles([mapUserRowWithTenantMembership(row)], tenantId)
  return u
}

/** 不区分大小写。历史数据可能有仅大小写不同的邮箱：优先完全一致的，否则有歧义时视为不存在。 */
export async function findUserByEmail(email: string) {
  const r = await getDb().execute({ sql: `SELECT * FROM "User" WHERE LOWER("email") = LOWER(?) LIMIT 10`, args: [email] })
  const rows = r.rows as unknown as Record<string, unknown>[]
  const row = rows.find((x) => x.email === email) ?? (rows.length === 1 ? rows[0] : undefined)
  return row ? mapUserRow(row) : null
}

export type NewAccount = { name: string; email: string; image?: string | null; password?: string; githubId?: string }

/** 账号写入前在同一事务内检查邮箱，任何大小写形式已存在都视为占用 */
async function emailTaken(tx: Transaction, email: string, exceptUserId = '') {
  const r = await tx.execute({
    sql: `SELECT 1 FROM "User" WHERE LOWER("email") = LOWER(?) AND "id" <> ?`,
    args: [email, exceptUserId],
  })
  return r.rows.length > 0
}

/**
 * 自助注册：邮箱必须已验证。不加入任何组织，也没有任何角色。
 * 邮箱已有账号时返回 null，绝不并入已有账号。
 */
export async function registerAccount(input: NewAccount): Promise<string | null> {
  const id = newId()
  const t = nowIso()
  const email = input.email.toLowerCase()
  const password = input.password ? hashPassword(input.password) : null
  return withWriteTx(async (tx) => {
    if (await emailTaken(tx, email)) return null
    await tx.execute({
      sql: `INSERT INTO "User" ("id","name","email","emailVerified","image","password","status","createdAt","updatedAt")
            VALUES (?,?,?,?,?,?,1,?,?)`,
      args: [id, input.name, email, t, input.image ?? null, password, t, t],
    })
    if (input.githubId) await insertGithubAccount(tx, id, input.githubId)
    return id
  })
}

async function insertGithubAccount(tx: Transaction, userId: string, githubId: string) {
  await tx.execute({
    sql: `INSERT INTO "Account" ("id","userId","type","provider","providerAccountId") VALUES (?,?,'oauth','github',?)`,
    args: [newId(), userId, githubId],
  })
}

export async function findUserIdByGithub(githubId: string): Promise<string | null> {
  const r = await getDb().execute({
    sql: `SELECT "userId" FROM "Account" WHERE "provider" = 'github' AND "providerAccountId" = ?`,
    args: [githubId],
  })
  return r.rows[0] ? String(r.rows[0].userId) : null
}

export async function linkGithub(userId: string, githubId: string): Promise<'ok' | 'in_use' | 'already_linked'> {
  return withWriteTx(async (tx) => {
    const r = await tx.execute({
      sql: `SELECT "userId","providerAccountId" FROM "Account" WHERE "provider" = 'github' AND ("providerAccountId" = ? OR "userId" = ?)`,
      args: [githubId, userId],
    })
    if (r.rows.some((x) => x.userId !== userId)) return 'in_use'
    if (r.rows.length) return r.rows[0].providerAccountId === githubId ? 'ok' : 'already_linked'
    await insertGithubAccount(tx, userId, githubId)
    return 'ok'
  })
}

/** 邮件链接确认后写入邮箱，并记为已验证。邮箱已属于他人时返回 false。 */
export async function setVerifiedEmail(userId: string, email: string): Promise<boolean> {
  return withWriteTx(async (tx) => {
    if (await emailTaken(tx, email, userId)) return false
    await tx.execute({
      sql: `UPDATE "User" SET "email" = ?, "emailVerified" = ?, "updatedAt" = ? WHERE "id" = ?`,
      args: [email, nowIso(), nowIso(), userId],
    })
    return true
  })
}

/** 账户级读取（无租户作用域），用于个人资料、改密等 */
export async function getUserByIdGlobal(id: string) {
  const db = getDb()
  const r = await db.execute({ sql: `SELECT * FROM "User" WHERE "id" = ?`, args: [id] })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  return row ? mapUserRow(row) : null
}

/** 组织管理员创建成员。邮箱（不区分大小写）已有账号时返回 null。 */
export async function createUser(input: {
  tenantId: string
  name: string
  email: string
  password?: string | null
  avatar?: string | null
  status?: boolean
  roleIds?: string[]
}) {
  const id = newId()
  const t = nowIso()
  const st = input.status === false ? 0 : 1
  const rawPw = input.password?.trim()
  const passwordToStore = rawPw ? hashPassword(rawPw) : null
  const created = await withWriteTx(async (tx) => {
    if (await emailTaken(tx, input.email)) return false
    await tx.execute({
      sql: `INSERT INTO "User" ("id","name","email","emailVerified","image","password","avatar","status","managedByTenantId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      args: [id, input.name, input.email, null, null, passwordToStore, input.avatar ?? null, st, input.tenantId, t, t],
    })
    await tx.execute({
      sql: `INSERT INTO "UserTenant" ("userId","tenantId","tenantRole","createdAt") VALUES (?,?,?,?)`,
      args: [id, input.tenantId, 'member', t],
    })
    await insertUserRoles(tx, id, input.tenantId, input.roleIds ?? [])
    return true
  })
  return created ? getUserById(id, input.tenantId) : null
}

async function insertUserRoles(tx: Transaction, userId: string, tenantId: string, roleIds: string[]) {
  const t = nowIso()
  for (const rid of new Set(roleIds)) {
    await tx.execute({
      sql: `INSERT INTO "UserRole" ("userId","roleId","createdAt")
            SELECT ?, "id", ? FROM "Role" WHERE "id" = ? AND "tenantId" = ?`,
      args: [userId, t, rid, tenantId],
    })
  }
}

/**
 * 账号脱离创建它的组织，改由本人管理，且不会自动恢复。
 * 接受邀请或被移出组织时调用，避免后来加入的组织取得该账号的控制权。
 */
async function releaseManagedAccount(tx: Transaction, userId: string) {
  await tx.execute({ sql: `UPDATE "User" SET "managedByTenantId" = NULL WHERE "id" = ?`, args: [userId] })
}

/** 改密或停用后，已接入项目不能再凭旧刷新令牌续期。 */
async function revokeUserRefreshTokens(tx: Transaction, userId: string) {
  await tx.execute({
    sql: `UPDATE "OAuth2RefreshToken" SET "revokedAt" = ? WHERE "userId" = ? AND "revokedAt" IS NULL`,
    args: [nowIso(), userId],
  })
}

/** 停用后通知已接入的应用；恢复时取消还没送达的停用通知。须与状态变更在同一事务内调用。 */
async function onStatusChange(tx: Transaction, userId: string, active: boolean, changedAt: string) {
  if (!active) return enqueueLogoutNotices(tx, userId, 'disabled')
  await cancelDisabledNotices(tx, userId)
  // 下游以“登录时间晚于停用时间”判断是否恢复，两者精确到秒：同一秒内恢复时等到下一秒
  const sinceChange = Date.now() - Math.floor(Date.parse(changedAt) / 1000) * 1000
  if (sinceChange >= 0 && sinceChange < 1000) await new Promise((resolve) => setTimeout(resolve, 1000 - sinceChange))
}

/** 平台管理员停用或恢复任意账号。平台停用的账号，组织管理员不能恢复。 */
export async function setAccountStatus(userId: string, active: boolean): Promise<'changed' | 'unchanged' | 'not_found'> {
  return withWriteTx(async (tx) => {
    const { rows } = await tx.execute({ sql: `SELECT "status","platformDisabledAt","updatedAt" FROM "User" WHERE "id" = ?`, args: [userId] })
    if (!rows[0]) return 'not_found'
    if (boolFromSql(rows[0].status) === active) {
      if (active || rows[0].platformDisabledAt != null) return 'unchanged'
      // 组织已停用的账号，平台再次停用时只记下平台的决定
      await tx.execute({ sql: `UPDATE "User" SET "platformDisabledAt" = ? WHERE "id" = ?`, args: [nowIso(), userId] })
      return 'changed'
    }
    if (!active) await revokeUserRefreshTokens(tx, userId)
    await onStatusChange(tx, userId, active, String(rows[0].updatedAt))
    await tx.execute({
      sql: `UPDATE "User" SET "status" = ?, "platformDisabledAt" = ?, "credentialVersion" = "credentialVersion" + ?, "updatedAt" = ? WHERE "id" = ?`,
      args: [active ? 1 : 0, active ? null : nowIso(), active ? 0 : 1, nowIso(), userId],
    })
    return 'changed'
  })
}

export type AccountSummary = { id: string; name: string; email: string; status: boolean }

/** 跨组织查找账号，最多 50 条，最近创建的在前 */
export async function searchAccounts(search: string): Promise<AccountSummary[]> {
  const like = `%${search.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`
  const r = await getDb().execute({
    sql: `SELECT "id","name","email","status" FROM "User"
          WHERE LOWER("email") LIKE ? ESCAPE '\\' OR LOWER("name") LIKE ? ESCAPE '\\' OR "id" = ?
          ORDER BY "createdAt" DESC LIMIT 50`,
    args: [like, like, search],
  })
  return r.rows.map((row) => ({
    id: String(row.id), name: String(row.name), email: String(row.email), status: boolFromSql(row.status),
  }))
}

/** 历史明文密码在下次登录成功时换成哈希，无需用户重设。 */
export async function upgradePlaintextPassword(userId: string, stored: string, plain: string) {
  if (isPasswordHash(stored)) return
  await getDb().execute({
    sql: `UPDATE "User" SET "password" = ?, "updatedAt" = ? WHERE "id" = ? AND "password" = ?`,
    args: [hashPassword(plain), nowIso(), userId, stored],
  })
}

export type UpdateUserInput = {
  name: string
  email: string
  password?: string | null
  avatar?: string | null
  status?: boolean
  roleIds?: string[]
  tenantRole?: 'admin' | 'member'
}

export type UpdateUserResult =
  | { ok: true; user: NonNullable<Awaited<ReturnType<typeof getUserById>>> }
  | { ok: false; error: 'not_found' | 'shared_identity' | 'email_taken' | 'platform_disabled' }

/**
 * 组织管理员更新成员。姓名、邮箱、密码、状态属于账号本身，对所有组织和已接入项目生效，
 * 因此仅当账号由本组织创建并管理、只属于本组织、且不是平台管理员或组织 owner（本人改自己除外）时才允许修改；
 * 组织内的角色始终可改。省略的可选字段保持原值。
 */
export async function updateUser(
  id: string,
  tenantId: string,
  data: UpdateUserInput,
  actorUserId: string
): Promise<UpdateUserResult> {
  const error = await withWriteTx(async (tx) => {
    const found = await tx.execute({
      sql: `SELECT u.*, ut."tenantRole" AS "membershipTenantRole",
              ${MEMBERSHIP_COUNT_SQL}
            FROM "User" u JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?
            WHERE u."id" = ?`,
      args: [tenantId, id],
    })
    const row = found.rows[0] as unknown as Record<string, unknown> | undefined
    if (!row) return 'not_found' as const
    const current = mapUserRow(row)
    const next = {
      name: data.name,
      email: data.email,
      avatar: data.avatar === undefined ? current.avatar : data.avatar,
      status: data.status ?? current.status,
    }
    const identityChanged =
      !!data.password ||
      next.name !== current.name ||
      next.email !== current.email ||
      next.avatar !== current.avatar ||
      next.status !== current.status
    if (identityChanged) {
      if (!canEditIdentity(row, tenantId, actorUserId)) return 'shared_identity' as const
      if (next.status && row.platformDisabledAt != null) return 'platform_disabled' as const
      if (next.email !== current.email && await emailTaken(tx, next.email, id)) return 'email_taken' as const
      // 改密或停用后，已登录的会话和下游刷新令牌立即失效
      const revokeSessions = !!data.password || (current.status && !next.status)
      if (revokeSessions) await revokeUserRefreshTokens(tx, id)
      if (next.status !== current.status) await onStatusChange(tx, id, next.status, current.updatedAt)
      await tx.execute({
        // 换邮箱后原有的验证状态不再成立
        sql: `UPDATE "User" SET "emailVerified"=CASE WHEN "email"=? THEN "emailVerified" ELSE NULL END,
                "name"=?, "email"=?, "avatar"=?, "status"=?, "password"=COALESCE(?, "password"),
                "credentialVersion"="credentialVersion"+?, "updatedAt"=? WHERE "id"=?`,
        args: [next.email, next.name, next.email, next.avatar, next.status ? 1 : 0,
          data.password ? hashPassword(data.password) : null, revokeSessions ? 1 : 0, nowIso(), id],
      })
    }
    if (data.tenantRole) {
      await tx.execute({
        sql: `UPDATE "UserTenant" SET "tenantRole" = ? WHERE "userId" = ? AND "tenantId" = ? AND "tenantRole" <> 'owner'`,
        args: [data.tenantRole, id, tenantId],
      })
    }
    if (data.roleIds) {
      await tx.execute({
        sql: `DELETE FROM "UserRole" WHERE "userId" = ? AND "roleId" IN (SELECT "id" FROM "Role" WHERE "tenantId" = ?)`,
        args: [id, tenantId],
      })
      await insertUserRoles(tx, id, tenantId, data.roleIds)
    }
    return null
  })
  if (error) return { ok: false, error }
  const user = await getUserById(id, tenantId)
  return user ? { ok: true, user } : { ok: false, error: 'not_found' }
}

/**
 * 从当前租户移除成员。账号始终保留，即使不再属于任何组织：
 * `sub` 不变，重新加入后已接入项目的数据仍能对应。彻底删除账号由本人注销完成。
 */
export async function removeUserFromTenant(tenantId: string, userId: string) {
  await withWriteTx(async (tx) => {
    await tx.execute({
      sql: `DELETE FROM "UserRole" WHERE "userId" = ? AND "roleId" IN (SELECT "id" FROM "Role" WHERE "tenantId" = ?)`,
      args: [userId, tenantId],
    })
    await tx.execute({
      sql: `DELETE FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`,
      args: [userId, tenantId],
    })
    await releaseManagedAccount(tx, userId)
  })
}

/** 完全删除用户（个人注销等） */
export async function deleteUserAccountGlobally(userId: string) {
  await withWriteTx(async (tx) => {
    await enqueueLogoutNotices(tx, userId, 'deleted')
    // 刷新令牌表没有外键，须单独删除
    await tx.execute({ sql: `DELETE FROM "OAuth2RefreshToken" WHERE "userId" = ?`, args: [userId] })
    await tx.execute({ sql: `DELETE FROM "User" WHERE "id" = ?`, args: [userId] })
  })
}

export async function updateUserSelfProfile(
  userId: string,
  data: { name: string; email?: string; image?: string | null; avatar?: string | null }
) {
  const db = getDb()
  const user = await getUserByIdGlobal(userId)
  if (!user) return { error: 'not_found' as const }

  const emailNext = data.email !== undefined ? data.email.trim() : user.email
  if (emailNext !== user.email) {
    const other = await findUserByEmail(emailNext)
    if (other && other.id !== userId) return { error: 'email_taken' as const }
  }

  const image = data.image !== undefined ? data.image : user.image
  const avatar = data.avatar !== undefined ? data.avatar : user.avatar
  const t = nowIso()
  await db.execute({
    sql: `UPDATE "User" SET "emailVerified"=CASE WHEN "email"=? THEN "emailVerified" ELSE NULL END,
            "name"=?, "email"=?, "image"=?, "avatar"=?, "updatedAt"=? WHERE "id"=?`,
    args: [emailNext, data.name.trim(), emailNext, image ?? null, avatar ?? null, t, userId],
  })
  return { ok: true as const }
}

/** 调用方须先用 confirmIdentity 确认本人 */
export async function changeUserPassword(userId: string, newPassword: string) {
  await withWriteTx(async (tx) => {
    await tx.execute({
      sql: `UPDATE "User" SET "password" = ?, "credentialVersion" = "credentialVersion" + 1, "updatedAt" = ? WHERE "id" = ?`,
      args: [hashPassword(newPassword), nowIso(), userId],
    })
    await revokeUserRefreshTokens(tx, userId)
  })
}

export async function listSystemConfigs() {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT * FROM "SystemConfig" ORDER BY "group" ASC, "key" ASC`,
    args: [],
  })
  return (r.rows as unknown as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    key: String(row.key),
    value: String(row.value),
    group: String(row.group),
    label: row.label == null ? null : String(row.label),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }))
}

export async function upsertSystemConfigRow(input: {
  key: string
  value: string
  group: string
  label: string
}) {
  const db = getDb()
  const t = nowIso()
  const existing = await db.execute({ sql: `SELECT "id" FROM "SystemConfig" WHERE "key" = ?`, args: [input.key] })
  const eid = existing.rows[0] as unknown as { id: string } | undefined
  if (eid) {
    await db.execute({
      sql: `UPDATE "SystemConfig" SET "value"=?, "group"=?, "label"=?, "updatedAt"=? WHERE "key"=?`,
      args: [input.value, input.group, input.label, t, input.key],
    })
    const r = await db.execute({ sql: `SELECT * FROM "SystemConfig" WHERE "key" = ?`, args: [input.key] })
    const row = r.rows[0] as unknown as Record<string, unknown>
    return {
      id: String(row.id),
      key: String(row.key),
      value: String(row.value),
      group: String(row.group),
      label: row.label == null ? null : String(row.label),
      createdAt: String(row.createdAt),
      updatedAt: String(row.updatedAt),
    }
  }
  const id = newId()
  await db.execute({
    sql: `INSERT INTO "SystemConfig" ("id","key","value","group","label","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
    args: [id, input.key, input.value, input.group, input.label, t, t],
  })
  const r = await db.execute({ sql: `SELECT * FROM "SystemConfig" WHERE "key" = ?`, args: [input.key] })
  const row = r.rows[0] as unknown as Record<string, unknown>
  return {
    id: String(row.id),
    key: String(row.key),
    value: String(row.value),
    group: String(row.group),
    label: row.label == null ? null : String(row.label),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

export async function dashboardCounts(tenantId: string) {
  const db = getDb()
  const [u, ro, pe, ap] = await Promise.all([
    db.execute({
      sql: `SELECT COUNT(*) as c FROM "UserTenant" WHERE "tenantId" = ?`,
      args: [tenantId],
    }),
    db.execute({ sql: `SELECT COUNT(*) as c FROM "Role" WHERE "tenantId" = ?`, args: [tenantId] }),
    db.execute({
      sql: `SELECT COUNT(*) as c FROM "Permission" p
            INNER JOIN "Feature" f ON f."id" = p."featureId"
            INNER JOIN "Application" a ON a."id" = f."applicationId"
            WHERE a."tenantId" = ?`,
      args: [tenantId],
    }),
    db.execute({ sql: `SELECT COUNT(*) as c FROM "Application" WHERE "tenantId" = ?`, args: [tenantId] }),
  ])
  return {
    userCount: Number((u.rows[0] as unknown as { c: number }).c),
    roleCount: Number((ro.rows[0] as unknown as { c: number }).c),
    permissionCount: Number((pe.rows[0] as unknown as { c: number }).c),
    appCount: Number((ap.rows[0] as unknown as { c: number }).c),
  }
}

/** 控制台首页等展示的租户名称与 slug */
export async function getTenantDisplay(tenantId: string): Promise<{ name: string; slug: string } | null> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "name", "slug" FROM "Tenant" WHERE "id" = ?`,
    args: [tenantId],
  })
  const row = r.rows[0] as unknown as { name: string; slug: string } | undefined
  if (!row) return null
  return { name: String(row.name), slug: String(row.slug) }
}

/** Issue #15：仅当 `UserTenant` 存在时返回当前租户摘要，防止仅凭会话 tenantId 跨租户读取。 */
export type TenantCurrentSummary = {
  name: string
  slug: string
  lifecycle: TenantLifecycleDisplay
}

export async function getTenantCurrentSummaryForMember(
  userId: string,
  tenantId: string
): Promise<TenantCurrentSummary | null> {
  const m = await getUserTenantMembership(userId, tenantId)
  if (!m) return null
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "name", "slug", "suspendedAt", "archivedAt" FROM "Tenant" WHERE "id" = ?`,
    args: [tenantId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const life = {
    suspendedAt: row.suspendedAt == null ? null : String(row.suspendedAt),
    archivedAt: row.archivedAt == null ? null : String(row.archivedAt),
  }
  return {
    name: String(row.name),
    slug: String(row.slug),
    lifecycle: resolveTenantLifecycleDisplay(life),
  }
}

function tenantMemberDirectoryLikeArgs(searchTrimmed: string): SqlArgs {
  const escaped = searchTrimmed.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
  const p = `%${escaped}%`
  return [p, p]
}

export type TenantMemberDirectoryRow = {
  userId: string
  displayName: string
  email: string
  tenantRole: TenantRole
}

/**
 * Issue #16：当前租户成员只读分页列表（显示名、邮箱、`UserTenant.tenantRole`）。
 * 仅当请求者在该租户存在 `UserTenant` 时返回数据，否则 `null`（与 #15 成员校验一致）。
 */
export async function listTenantMembersForCurrentOrganizationPage(
  requestingUserId: string,
  tenantId: string,
  options: { page: number; search: string }
): Promise<{
  items: TenantMemberDirectoryRow[]
  total: number
  page: number
  pageSize: number
} | null> {
  const membership = await getUserTenantMembership(requestingUserId, tenantId)
  if (!membership) return null

  const pageSize = ORGANIZATIONS_CURRENT_MEMBERS_PAGE_SIZE
  const page =
    Number.isFinite(options.page) && options.page >= 1 ? Math.floor(options.page) : 1
  const search = options.search.trim()
  const searchClause =
    search.length > 0
      ? ` AND (u."name" COLLATE NOCASE LIKE ? ESCAPE '\\' OR u."email" COLLATE NOCASE LIKE ? ESCAPE '\\')`
      : ''
  const searchArgs: SqlArgs = search.length > 0 ? tenantMemberDirectoryLikeArgs(search) : []

  const db = getDb()
  const baseFrom = `FROM "User" u
          INNER JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?`
  const baseArgs: SqlArgs = [tenantId, ...searchArgs]

  const cr = await db.execute({
    sql: `SELECT COUNT(*) AS c ${baseFrom} WHERE 1=1${searchClause}`,
    args: baseArgs,
  })
  const total = Number((cr.rows[0] as unknown as { c: unknown }).c ?? 0)

  const offset = (page - 1) * pageSize
  const lr = await db.execute({
    sql: `SELECT u."id", u."name", u."email", ut."tenantRole" AS "membershipTenantRole" ${baseFrom}
          WHERE 1=1${searchClause}
          ORDER BY u."name" COLLATE NOCASE ASC, u."id" ASC
          LIMIT ? OFFSET ?`,
    args: [...baseArgs, pageSize, offset],
  })

  const items: TenantMemberDirectoryRow[] = (lr.rows as unknown as Record<string, unknown>[]).map((row) => {
    const tr = parseMembershipTenantRole(row)
    const role: TenantRole = tr ?? 'member'
    return {
      userId: String(row.id),
      displayName: String(row.name),
      email: String(row.email),
      tenantRole: role,
    }
  })

  return { items, total, page, pageSize }
}

/** Issue #6：暂停 / 归档（运维或 owner 通过 API 切换）。 */
export async function setTenantLifecycleFields(
  tenantId: string,
  patch: { suspended?: boolean; archived?: boolean },
  actor: 'owner' | 'platform'
): Promise<'ok' | 'not_found' | 'platform_locked'> {
  const db = getDb()
  const found = await db.execute({
    sql: `SELECT "platformLockedAt" FROM "Tenant" WHERE "id" = ?`,
    args: [tenantId],
  })
  if (!found.rows[0]) return 'not_found'
  const releases = patch.suspended === false || patch.archived === false
  if (actor === 'owner' && releases && found.rows[0].platformLockedAt != null) return 'platform_locked'
  const t = nowIso()
  const sets: string[] = []
  const args: SqlArgs = []
  if (patch.suspended !== undefined) {
    sets.push(`"suspendedAt" = ?`)
    args.push(patch.suspended ? t : null)
  }
  if (patch.archived !== undefined) {
    sets.push(`"archivedAt" = ?`)
    args.push(patch.archived ? t : null)
  }
  if (!sets.length) return 'ok'
  if (actor === 'platform') {
    if (patch.suspended || patch.archived) {
      sets.push(`"platformLockedAt" = ?`)
      args.push(t)
    } else {
      // 平台解除暂停；仍处于归档状态时保留锁定
      sets.push(`"platformLockedAt" = CASE WHEN "archivedAt" IS NULL THEN NULL ELSE "platformLockedAt" END`)
    }
  }
  sets.push(`"updatedAt" = ?`)
  args.push(t, tenantId)
  const guard = actor === 'owner' && releases ? ' AND "platformLockedAt" IS NULL' : ''
  const updated = await db.execute({
    sql: `UPDATE "Tenant" SET ${sets.join(', ')} WHERE "id" = ?${guard}`,
    args,
  })
  return updated.rowsAffected ? 'ok' : 'platform_locked'
}

export async function createInvitationRecord(input: {
  tenantId: string
  inviterUserId: string
  expiresAtIso: string
  emailConstraint: string | null
}): Promise<{ id: string; plainToken: string }> {
  const plain = newInvitationPlainToken()
  const tokenHash = hashInvitationToken(plain)
  const id = newId()
  const t = nowIso()
  const db = getDb()
  await db.execute({
    sql: `INSERT INTO "Invitation" ("id","tenantId","tokenHash","inviterUserId","expiresAt","targetRole","emailConstraint","createdAt")
          VALUES (?,?,?,?,?,?,?,?)`,
    args: [
      id,
      input.tenantId,
      tokenHash,
      input.inviterUserId,
      input.expiresAtIso,
      'member',
      input.emailConstraint,
      t,
    ],
  })
  return { id, plainToken: plain }
}

export async function listInvitationsForTenant(tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "id", "expiresAt", "consumedAt", "emailConstraint", "createdAt", "inviterUserId"
          FROM "Invitation" WHERE "tenantId" = ? ORDER BY "createdAt" DESC`,
    args: [tenantId],
  })
  return (r.rows as unknown as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    expiresAt: String(row.expiresAt),
    consumedAt: row.consumedAt == null ? null : String(row.consumedAt),
    emailConstraint: row.emailConstraint == null ? null : String(row.emailConstraint),
    createdAt: String(row.createdAt),
    inviterUserId: String(row.inviterUserId),
  }))
}

export type ConsumeInvitationResult =
  | { ok: true; tenantId: string }
  | {
      ok: false
      code: 'invalid_token' | 'expired' | 'consumed' | 'email_mismatch' | 'tenant_locked' | 'already_member'
    }

export async function consumeInvitationByPlainToken(
  plainToken: string,
  acceptingUserId: string,
  acceptingUserEmail: string
): Promise<ConsumeInvitationResult> {
  const tokenHash = hashInvitationToken(plainToken.trim())
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT i.*, t."archivedAt" AS "tArchived", t."suspendedAt" AS "tSuspended"
          FROM "Invitation" i
          JOIN "Tenant" t ON t."id" = i."tenantId"
          WHERE i."tokenHash" = ?`,
    args: [tokenHash],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return { ok: false, code: 'invalid_token' }
  if (row.consumedAt != null) return { ok: false, code: 'consumed' }
  const exp = String(row.expiresAt)
  if (Date.parse(exp) < Date.now()) return { ok: false, code: 'expired' }
  if (row.tArchived != null || row.tSuspended != null) return { ok: false, code: 'tenant_locked' }

  const emailConstraint =
    row.emailConstraint == null ? null : String(row.emailConstraint).trim().toLowerCase()
  if (emailConstraint && acceptingUserEmail.trim().toLowerCase() !== emailConstraint) {
    return { ok: false, code: 'email_mismatch' }
  }

  const tenantId = String(row.tenantId)
  const existing = await db.execute({
    sql: `SELECT 1 FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`,
    args: [acceptingUserId, tenantId],
  })
  if (existing.rows[0]) return { ok: false, code: 'already_member' }

  const tr = String(row.targetRole)
  const role: TenantRole = tr === 'admin' ? 'admin' : 'member'

  const t = nowIso()
  // 先以条件更新抢占邀请，保证同一邀请并发接受时只有一人成功
  return withWriteTx<ConsumeInvitationResult>(async (tx) => {
    const claimed = await tx.execute({
      sql: `UPDATE "Invitation" SET "consumedAt" = ? WHERE "id" = ? AND "consumedAt" IS NULL`,
      args: [t, String(row.id)],
    })
    if (!claimed.rowsAffected) return { ok: false, code: 'consumed' }
    await tx.execute({
      sql: `INSERT INTO "UserTenant" ("userId","tenantId","tenantRole","createdAt") VALUES (?,?,?,?)`,
      args: [acceptingUserId, tenantId, role, t],
    })
    await releaseManagedAccount(tx, acceptingUserId)
    return { ok: true, tenantId }
  })
}

export async function createOwnerTransferRequest(
  tenantId: string,
  fromUserId: string,
  toUserId: string,
  expiresAtIso: string
): Promise<{ id: string } | null> {
  const fromM = await getUserTenantMembership(fromUserId, tenantId)
  if (!fromM || fromM.tenantRole !== 'owner') return null
  const toM = await getUserTenantMembership(toUserId, tenantId)
  if (!toM || toM.tenantRole === 'owner') return null
  if (fromUserId === toUserId) return null

  const db = getDb()
  const id = newId()
  const t = nowIso()
  await db.execute({
    sql: `INSERT INTO "OwnerTransferRequest" ("id","tenantId","fromUserId","toUserId","status","expiresAt","createdAt") VALUES (?,?,?,?,?,?,?)`,
    args: [id, tenantId, fromUserId, toUserId, 'pending', expiresAtIso, t],
  })
  return { id }
}

export async function confirmOwnerTransferRequest(
  requestId: string,
  tenantId: string,
  confirmingUserId: string
): Promise<'ok' | 'not_found' | 'not_pending' | 'wrong_user' | 'expired'> {
  const tx = await getDb().transaction('write')
  try {
    const result = await tx.execute({
      sql: `SELECT * FROM "OwnerTransferRequest" WHERE "id" = ? AND "tenantId" = ?`,
      args: [requestId, tenantId],
    })
    const row = result.rows[0]
    if (!row) return 'not_found'
    if (String(row.status) !== 'pending') return 'not_pending'
    if (String(row.toUserId) !== confirmingUserId) return 'wrong_user'
    if (Date.parse(String(row.expiresAt)) <= Date.now()) return 'expired'
    const fromUserId = String(row.fromUserId)
    const toUserId = String(row.toUserId)
    const memberships = await tx.execute({
      sql: `SELECT "userId", "tenantRole" FROM "UserTenant" WHERE "tenantId" = ? AND "userId" IN (?, ?)`,
      args: [tenantId, fromUserId, toUserId],
    })
    if (!memberships.rows.some(m => m.userId === fromUserId && m.tenantRole === 'owner') ||
        !memberships.rows.some(m => m.userId === toUserId && m.tenantRole !== 'owner')) return 'not_pending'
    await tx.execute({
      sql: `UPDATE "UserTenant" SET "tenantRole" = 'admin' WHERE "tenantId" = ? AND "userId" = ?`,
      args: [tenantId, fromUserId],
    })
    await tx.execute({
      sql: `UPDATE "UserTenant" SET "tenantRole" = 'owner' WHERE "tenantId" = ? AND "userId" = ?`,
      args: [tenantId, toUserId],
    })
    await tx.execute({
      sql: `UPDATE "OwnerTransferRequest" SET "status" = 'completed', "completedAt" = ? WHERE "id" = ?`,
      args: [nowIso(), requestId],
    })
    // Requests from the former owner cannot be reused to create another owner.
    await tx.execute({
      sql: `UPDATE "OwnerTransferRequest" SET "status" = 'cancelled' WHERE "tenantId" = ? AND "status" = 'pending'`,
      args: [tenantId],
    })
    await tx.commit()
    return 'ok'
  } finally {
    tx.close()
  }
}

/** Requests visible to the current owner or their intended recipient. */
export async function listOwnerTransfersForMember(tenantId: string, userId: string, isOwner: boolean) {
  const result = await getDb().execute({
    sql: `SELECT r."id", r."toUserId", r."status", r."expiresAt", u."name" AS "recipientName", u."email" AS "recipientEmail"
          FROM "OwnerTransferRequest" r JOIN "User" u ON u."id" = r."toUserId"
          WHERE r."tenantId" = ? AND (? = 1 OR r."toUserId" = ?)
          ORDER BY r."createdAt" DESC LIMIT 50`,
    args: [tenantId, isOwner ? 1 : 0, userId],
  })
  return result.rows.map(row => ({
    id: String(row.id), toUserId: String(row.toUserId), status: String(row.status),
    expiresAt: String(row.expiresAt), recipientName: String(row.recipientName), recipientEmail: String(row.recipientEmail),
  }))
}
