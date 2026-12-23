import { getDb, newId, nowIso, boolFromSql, isUniqueConstraintError } from '@/lib/db'
import { ORGANIZATIONS_CURRENT_MEMBERS_PAGE_SIZE } from '@/lib/organizations-current-members-params'
import { resolveTenantLifecycleDisplay, type TenantLifecycleDisplay } from '@/lib/tenant-lifecycle-display'
import { hashInvitationToken, newInvitationPlainToken } from '@/lib/invitation-token'
import { OAUTH_CLIENT_TABLES } from '@/lib/oauth2/store'
import { cancelDisabledNotices, enqueueLogoutNotices } from '@/lib/logout-notices'
import { readResetToken } from '@/lib/email-token'
import { hashPassword, isPasswordHash } from '@/lib/password'
import { withWriteTx } from '@/lib/db-tx'
import { bootstrapConsoleForTenant, CONSOLE_ADMIN_ROLE_CODE, CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import {
  assertMayChangeDefaultRole,
  assertMayGrantPermissions,
  assertOwner,
  expiredGrantSweep,
  grantBuiltinAdmin,
  isConsoleApplication,
  permissionRemovalEntry,
  roleChangeEntry,
  roleRemovalEntries,
  RolePolicyError,
  setUserRoles,
  type RoleActor,
  type RoleChangeDetail,
} from '@/lib/role-policy'
import { maskEmail } from '@/lib/mask-email'
import { activeGrant } from '@/lib/role-expiry'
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
    /** 应用的清单不再包含它：角色里仍保留，但不返回给应用 */
    disabled: row.disabledAt != null,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    ...(feature !== undefined ? { feature } : {}),
  }
}

function mapRole(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    name: String(row.name),
    code: String(row.code ?? ''),
    /** 应用的默认角色：没有单独分配角色的人按它计算 */
    isDefault: boolFromSql(row.isDefault ?? 0),
    tenantId: String(row.tenantId ?? ''),
    applicationId: row.applicationId == null ? null : String(row.applicationId),
    /** 为空表示升级前没有任何权限、尚未选择应用的旧角色 */
    application: row.applicationId == null ? null
      : { id: String(row.applicationId), name: String(row.applicationName), code: String(row.applicationCode) },
    description: row.description == null ? null : String(row.description),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

const ROLE_SELECT = `SELECT r.*, a."name" AS "applicationName", a."code" AS "applicationCode"
          FROM "Role" r LEFT JOIN "Application" a ON a."id" = r."applicationId"`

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
          WHERE ur."userId" = ? AND ${activeGrant('ur')}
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
          WHERE ur."userId" = ? AND ${activeGrant('ur')}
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

export async function deleteApplication(id: string, tenantId: string, actor: RoleActor) {
  const db = getDb()
  await db.batch([
    // 这些表按 clientId 关联且无外键：不清理的话，日后同名 client_id 重建会让旧令牌复活，或收到旧通知
    ...OAUTH_CLIENT_TABLES.map((table) => ({
      sql: `DELETE FROM "${table}" WHERE "clientId" IN (
              SELECT o."clientId" FROM "OAuth2Client" o JOIN "Application" a ON a."id" = o."applicationId"
              WHERE a."id" = ? AND a."tenantId" = ?)`,
      args: [id, tenantId],
    })),
    ...roleRemovalEntries(tenantId, actor.userId, 'r."applicationId" = ?', [id]),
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

/** 应用在本组织内的编码；不存在时为 null。控制台应用的目录由系统维护，写操作在这里拒绝。 */
async function editableApplication(tx: Transaction, applicationId: string, tenantId: string) {
  const r = await tx.execute({
    sql: `SELECT "code" FROM "Application" WHERE "id" = ? AND "tenantId" = ?`,
    args: [applicationId, tenantId],
  })
  if (!r.rows[0]) return false
  if (isConsoleApplication(r.rows[0].code)) throw new RolePolicyError('forbidden_console_catalog')
  return true
}

export async function createFeature(input: {
  name: string
  code: string
  description?: string | null
  applicationId: string
  tenantId: string
}) {
  const id = newId()
  const t = nowIso()
  const created = await withWriteTx(async (tx) => {
    if (!(await editableApplication(tx, input.applicationId, input.tenantId))) return false
    await tx.execute({
      sql: `INSERT INTO "Feature" ("id","name","code","description","applicationId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
      args: [id, input.name, input.code, input.description ?? null, input.applicationId, t, t],
    })
    return true
  })
  return created ? getFeatureById(id, input.tenantId) : null
}

/** 角色只能包含本应用的权限，因此功能不能移到其他应用。 */
export async function updateFeature(
  id: string,
  tenantId: string,
  data: { name: string; code: string; description?: string | null; applicationId: string }
) {
  const updated = await withWriteTx(async (tx) => {
    const current = await tx.execute({
      sql: `SELECT f."applicationId" FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId" WHERE f."id" = ? AND a."tenantId" = ?`,
      args: [id, tenantId],
    })
    if (!current.rows[0]) return false
    const applicationId = String(current.rows[0].applicationId)
    await editableApplication(tx, applicationId, tenantId)
    if (data.applicationId !== applicationId) throw new RolePolicyError('application_fixed')
    await tx.execute({
      sql: `UPDATE "Feature" SET "name"=?, "code"=?, "description"=?, "updatedAt"=? WHERE "id"=?`,
      args: [data.name, data.code, data.description ?? null, nowIso(), id],
    })
    return true
  })
  return updated ? getFeatureById(id, tenantId) : null
}

export async function deleteFeature(id: string, tenantId: string, actor: RoleActor) {
  await withWriteTx(async (tx) => {
    const r = await tx.execute({
      sql: `SELECT f."applicationId" FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId" WHERE f."id" = ? AND a."tenantId" = ?`,
      args: [id, tenantId],
    })
    if (!r.rows[0]) return
    await editableApplication(tx, String(r.rows[0].applicationId), tenantId)
    await tx.batch([
      permissionRemovalEntry(tenantId, actor.userId, 'p."featureId" = ?', [id]),
      { sql: `DELETE FROM "Feature" WHERE "id" = ?`, args: [id] },
    ])
  })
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

/** 功能所属的应用；功能不属于本组织时为 null，属于控制台应用时拒绝。 */
async function editableFeatureApplication(tx: Transaction, featureId: string, tenantId: string) {
  const r = await tx.execute({ sql: `SELECT "applicationId" FROM "Feature" WHERE "id" = ?`, args: [featureId] })
  if (!r.rows[0]) return null
  const applicationId = String(r.rows[0].applicationId)
  return (await editableApplication(tx, applicationId, tenantId)) ? applicationId : null
}

/** 下游按应用读取权限码，因此编码在整个应用内唯一，而不只是在功能内唯一。 */
async function assertPermissionCodeFree(tx: Transaction, applicationId: string, code: string, exceptId = '') {
  const r = await tx.execute({
    sql: `SELECT 1 FROM "Permission" p JOIN "Feature" f ON f."id" = p."featureId"
          WHERE f."applicationId" = ? AND p."code" = ? AND p."id" <> ? LIMIT 1`,
    args: [applicationId, code, exceptId],
  })
  if (r.rows[0]) throw new RolePolicyError('permission_code_exists')
}

export async function createPermission(input: {
  tenantId: string
  name: string
  code: string
  description?: string | null
  featureId: string
}) {
  const id = newId()
  const t = nowIso()
  const created = await withWriteTx(async (tx) => {
    const applicationId = await editableFeatureApplication(tx, input.featureId, input.tenantId)
    if (!applicationId) return false
    await assertPermissionCodeFree(tx, applicationId, input.code)
    await tx.execute({
      sql: `INSERT INTO "Permission" ("id","name","code","description","featureId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
      args: [id, input.name, input.code, input.description ?? null, input.featureId, t, t],
    })
    return true
  })
  return created ? getPermissionById(id, input.tenantId) : null
}

/** 权限可以换到同一应用的其他功能下；已被角色使用后编码不能再改，否则会悄悄改变持有人的权限。 */
export async function updatePermission(
  id: string,
  tenantId: string,
  data: { name: string; code: string; description?: string | null; featureId: string }
) {
  const updated = await withWriteTx(async (tx) => {
    const found = await tx.execute({
      sql: `SELECT "featureId", "code", EXISTS (SELECT 1 FROM "RolePermission" WHERE "permissionId" = "Permission"."id") AS "used"
            FROM "Permission" WHERE "id" = ?`,
      args: [id],
    })
    const current = found.rows[0]
    if (!current) return false
    const applicationId = await editableFeatureApplication(tx, String(current.featureId), tenantId)
    if (!applicationId) return false
    if (data.featureId !== current.featureId) {
      const target = await editableFeatureApplication(tx, data.featureId, tenantId)
      if (!target) return false
      if (target !== applicationId) throw new RolePolicyError('application_fixed')
    }
    if (data.code !== current.code) {
      if (Number(current.used)) throw new RolePolicyError('permission_code_in_use')
      await assertPermissionCodeFree(tx, applicationId, data.code, id)
    }
    await tx.execute({
      sql: `UPDATE "Permission" SET "name"=?, "code"=?, "description"=?, "featureId"=?, "updatedAt"=? WHERE "id"=?`,
      args: [data.name, data.code, data.description ?? null, data.featureId, nowIso(), id],
    })
    return true
  })
  return updated ? getPermissionById(id, tenantId) : null
}

export async function deletePermission(id: string, tenantId: string, actor: RoleActor) {
  await withWriteTx(async (tx) => {
    const r = await tx.execute({ sql: `SELECT "featureId" FROM "Permission" WHERE "id" = ?`, args: [id] })
    if (!r.rows[0] || !(await editableFeatureApplication(tx, String(r.rows[0].featureId), tenantId))) return
    await tx.batch([
      permissionRemovalEntry(tenantId, actor.userId, 'p."id" = ?', [id]),
      { sql: `DELETE FROM "Permission" WHERE "id" = ?`, args: [id] },
    ])
  })
}

/** `users` 中不属于本组织的人标记 `external`，邮箱只显示一部分。 */
async function attachRoleRelations(roles: ReturnType<typeof mapRole>[], tenantId: string) {
  const db = getDb()
  const ids = roles.map((r) => r.id)
  if (!ids.length) return roles.map((r) => ({ ...r, users: [] as unknown[], permissions: [] as unknown[] }))
  const ph = ids.map(() => '?').join(',')
  const ur = await db.execute({
    sql: `SELECT ur.*, u."id" as u_id, u."name" as u_name, u."email" as u_email, u."emailVerified" as u_emailVerified, u."image" as u_image, u."avatar" as u_avatar, u."status" as u_status, u."createdAt" as u_createdAt, u."updatedAt" as u_updatedAt, ut."userId" IS NULL AS "external"
          FROM "UserRole" ur JOIN "User" u ON u."id" = ur."userId"
          LEFT JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?
          WHERE ur."roleId" IN (${ph}) AND ${activeGrant('ur')}`,
    args: [tenantId, ...ids],
  })
  const rp = await db.execute({
    sql: `SELECT rp.*, p."id" as p_id, p."name" as p_name, p."code" as p_code, p."description" as p_description, p."featureId" as p_featureId, p."disabledAt" as p_disabledAt, p."createdAt" as p_createdAt, p."updatedAt" as p_updatedAt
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
      external: !!Number(row.external),
      user: withoutPassword(mapUserRow({
        id: row.u_id,
        name: row.u_name,
        email: Number(row.external) ? maskEmail(String(row.u_email)) : row.u_email,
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
        disabledAt: row.p_disabledAt,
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
  let sql = `${ROLE_SELECT} WHERE r."tenantId" = ?`
  const args: SqlArgs = [tenantId]
  if (search) {
    sql += ` AND (r."name" LIKE ? OR IFNULL(r."code",'') LIKE ? OR IFNULL(r."description",'') LIKE ?)`
    const p = `%${search.replace(/%/g, '')}%`
    args.push(p, p, p)
  }
  sql += ` ORDER BY a."name", r."createdAt" DESC`
  const r = await db.execute({ sql, args })
  const roles = (r.rows as unknown as Record<string, unknown>[]).map(mapRole)
  return attachRoleRelations(roles, tenantId)
}

export async function getRoleById(id: string, tenantId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `${ROLE_SELECT} WHERE r."id" = ? AND r."tenantId" = ?`,
    args: [id, tenantId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const [full] = await attachRoleRelations([mapRole(row)], tenantId)
  return full
}

/** 应用下的全部权限：id → 编码 */
async function applicationPermissions(tx: Transaction, applicationId: string) {
  const r = await tx.execute({
    sql: `SELECT p."id", p."code" FROM "Permission" p JOIN "Feature" f ON f."id" = p."featureId" WHERE f."applicationId" = ?`,
    args: [applicationId],
  })
  return new Map(r.rows.map((row) => [String(row.id), String(row.code)]))
}

const insertRolePermission = (roleId: string, permissionId: string) => ({
  sql: `INSERT INTO "RolePermission" ("roleId","permissionId","createdAt") VALUES (?,?,?)`,
  args: [roleId, permissionId, nowIso()],
})

/** 角色所属应用；控制台应用只有组织负责人能选。 */
async function roleApplication(tx: Transaction, applicationId: string, tenantId: string, actor: RoleActor) {
  const r = await tx.execute({
    sql: `SELECT "id", "name", "code" FROM "Application" WHERE "id" = ? AND "tenantId" = ?`,
    args: [applicationId, tenantId],
  })
  if (!r.rows[0]) throw new RolePolicyError('role_application_required')
  if (isConsoleApplication(r.rows[0].code)) await assertOwner(tx, tenantId, actor)
  return { applicationId: String(r.rows[0].id), applicationName: String(r.rows[0].name), isConsole: isConsoleApplication(r.rows[0].code) }
}

/** 把应用现有的默认角色换下来（每个应用最多一个），并记录。 */
async function clearDefaultRole(tx: Transaction, tenantId: string, applicationId: string, applicationName: string, actor: RoleActor) {
  const r = await tx.execute({
    sql: `SELECT "id", "name" FROM "Role" WHERE "applicationId" = ? AND "isDefault" = 1`,
    args: [applicationId],
  })
  if (r.rows.length) await tx.batch(r.rows.flatMap((row) => [
    { sql: `UPDATE "Role" SET "isDefault" = 0, "updatedAt" = ? WHERE "id" = ?`, args: [nowIso(), String(row.id)] },
    roleChangeEntry({
      tenantId, action: 'role_updated', actorUserId: actor.userId,
      role: { id: String(row.id), name: String(row.name), applicationId, applicationName }, detail: { isDefault: false },
    }),
  ]))
}

async function assertPermissionsEnabled(tx: Transaction, permissionIds: string[]) {
  if (!permissionIds.length) return
  const r = await tx.execute({
    sql: `SELECT 1 FROM "Permission" WHERE "disabledAt" IS NOT NULL AND "id" IN (${permissionIds.map(() => '?').join(',')}) LIMIT 1`,
    args: permissionIds,
  })
  if (r.rows[0]) throw new RolePolicyError('permission_disabled')
}

/** 不属于所选应用的权限会被忽略。 */
export async function createRole(input: {
  tenantId: string
  applicationId: string
  code: string
  name: string
  description?: string | null
  permissionIds?: string[]
  isDefault?: boolean
}, actor: RoleActor) {
  const id = newId()
  const t = nowIso()
  await withWriteTx(async (tx) => {
    const { isConsole, ...application } = await roleApplication(tx, input.applicationId, input.tenantId, actor)
    const catalog = await applicationPermissions(tx, input.applicationId)
    const permissionIds = [...new Set(input.permissionIds ?? [])].filter((pid) => catalog.has(pid))
    await assertPermissionsEnabled(tx, permissionIds)
    await assertMayGrantPermissions(tx, input.tenantId, actor, input.applicationId, permissionIds)
    if (input.isDefault) {
      if (isConsole) throw new RolePolicyError('forbidden_console_default_role')
      await assertMayChangeDefaultRole(tx, input.tenantId, actor)
      await clearDefaultRole(tx, input.tenantId, application.applicationId, application.applicationName, actor)
    }
    await tx.batch([
      {
        sql: `INSERT INTO "Role" ("id","name","code","description","tenantId","applicationId","isDefault","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
        args: [id, input.name, input.code, input.description ?? null, input.tenantId, input.applicationId, input.isDefault ? 1 : 0, t, t],
      },
      ...permissionIds.map((pid) => insertRolePermission(id, pid)),
      roleChangeEntry({
        tenantId: input.tenantId, action: 'role_created', actorUserId: actor.userId,
        role: { id, name: input.name, ...application },
        detail: { added: permissionIds.map((pid) => catalog.get(pid)!), ...(input.isDefault ? { isDefault: true } : {}) },
      }),
    ])
  })
  return getRoleById(id, input.tenantId)
}

/**
 * `permissionIds`、`isDefault` 省略时保持原样。应用和编码创建后固定，
 * 唯一的例外是升级前没有权限、尚未归属应用的旧角色，可以补选一次应用。
 */
export async function updateRole(
  id: string,
  tenantId: string,
  data: { name: string; description?: string | null; permissionIds?: string[]; applicationId?: string; code?: string; isDefault?: boolean },
  actor: RoleActor
) {
  const found = await withWriteTx(async (tx) => {
    const r = await tx.execute({
      sql: `SELECT r."name", r."code", r."isDefault", r."applicationId", a."code" AS "applicationCode"
            FROM "Role" r LEFT JOIN "Application" a ON a."id" = r."applicationId" WHERE r."id" = ? AND r."tenantId" = ?`,
      args: [id, tenantId],
    })
    const current = r.rows[0]
    if (!current) return false
    const applicationId = String(current.applicationId ?? data.applicationId ?? '')
    if (data.applicationId && data.applicationId !== applicationId) throw new RolePolicyError('role_application_fixed')
    if (data.code !== undefined && data.code !== current.code) throw new RolePolicyError('role_code_fixed')
    const { isConsole, ...application } = await roleApplication(tx, applicationId, tenantId, actor)

    const before = await tx.execute({ sql: `SELECT "permissionId" FROM "RolePermission" WHERE "roleId" = ?`, args: [id] })
    const held = new Set(before.rows.map((row) => String(row.permissionId)))
    const catalog = await applicationPermissions(tx, applicationId)
    const wanted = data.permissionIds ? new Set(data.permissionIds.filter((pid) => catalog.has(pid))) : held
    const added = [...wanted].filter((pid) => !held.has(pid))
    const removed = [...held].filter((pid) => !wanted.has(pid))
    await assertPermissionsEnabled(tx, added)
    await assertMayGrantPermissions(tx, tenantId, actor, applicationId, added)
    if (removed.length && isConsoleApplication(current.applicationCode) && current.code === CONSOLE_ADMIN_ROLE_CODE) {
      throw new RolePolicyError('forbidden_builtin_role')
    }

    const wasDefault = !!Number(current.isDefault)
    const isDefault = data.isDefault ?? wasDefault
    if (isDefault && isConsole) throw new RolePolicyError('forbidden_console_default_role')
    if (isDefault !== wasDefault || (isDefault && added.length)) await assertMayChangeDefaultRole(tx, tenantId, actor)
    if (isDefault && !wasDefault) await clearDefaultRole(tx, tenantId, applicationId, application.applicationName, actor)

    const codesOf = (ids: string[]) => ids.map((pid) => catalog.get(pid) ?? pid)
    const detail: RoleChangeDetail = {
      ...(added.length ? { added: codesOf(added) } : {}),
      ...(removed.length ? { removed: codesOf(removed) } : {}),
      ...(current.name !== data.name ? { previousName: String(current.name) } : {}),
      ...(isDefault !== wasDefault ? { isDefault } : {}),
    }
    await tx.batch([
      {
        sql: `UPDATE "Role" SET "name"=?, "description"=?, "applicationId"=?, "isDefault"=?, "updatedAt"=? WHERE "id"=?`,
        args: [data.name, data.description ?? null, applicationId, isDefault ? 1 : 0, nowIso(), id],
      },
      ...removed.map((pid) => ({ sql: `DELETE FROM "RolePermission" WHERE "roleId" = ? AND "permissionId" = ?`, args: [id, pid] })),
      ...added.map((pid) => insertRolePermission(id, pid)),
      ...(Object.keys(detail).length ? [roleChangeEntry({
        tenantId, action: 'role_updated', actorUserId: actor.userId, role: { id, name: data.name, ...application }, detail,
      })] : []),
    ])
    return true
  })
  return found ? getRoleById(id, tenantId) : null
}

export async function deleteRole(id: string, tenantId: string, actor: RoleActor) {
  await withWriteTx(async (tx) => {
    const r = await tx.execute({
      sql: `SELECT r."code", a."code" AS "applicationCode" FROM "Role" r LEFT JOIN "Application" a ON a."id" = r."applicationId"
            WHERE r."id" = ? AND r."tenantId" = ?`,
      args: [id, tenantId],
    })
    const role = r.rows[0]
    if (!role) return
    if (isConsoleApplication(role.applicationCode)) {
      await assertOwner(tx, tenantId, actor)
      if (role.code === CONSOLE_ADMIN_ROLE_CODE) throw new RolePolicyError('forbidden_builtin_role')
    }
    await tx.batch([
      ...roleRemovalEntries(tenantId, actor.userId, 'r."id" = ?', [id]),
      { sql: `DELETE FROM "Role" WHERE "id" = ?`, args: [id] },
    ])
  })
}

export const ROLE_CHANGES_PAGE_SIZE = 20

/** 授权记录，新的在前。人员已删除时姓名为 null。 */
export async function listRoleChanges(tenantId: string, filter: { applicationId?: string; page: number }) {
  const where = `l."tenantId" = ?${filter.applicationId ? ` AND l."applicationId" = ?` : ''}`
  const args = [tenantId, ...(filter.applicationId ? [filter.applicationId] : [])]
  const [total, r] = await getDb().batch([
    { sql: `SELECT COUNT(*) AS n FROM "RoleChangeLog" l WHERE ${where}`, args },
    {
      sql: `SELECT l.*, actor."name" AS "actorName", target."name" AS "targetName" FROM "RoleChangeLog" l
            LEFT JOIN "User" actor ON actor."id" = l."actorUserId"
            LEFT JOIN "User" target ON target."id" = l."targetUserId"
            WHERE ${where} ORDER BY l."createdAt" DESC, l.rowid DESC LIMIT ? OFFSET ?`,
      args: [...args, ROLE_CHANGES_PAGE_SIZE, (filter.page - 1) * ROLE_CHANGES_PAGE_SIZE],
    },
  ], 'read')
  const text = (value: unknown) => (value == null ? null : String(value))
  return {
    total: Number(total.rows[0].n),
    page: filter.page,
    pageSize: ROLE_CHANGES_PAGE_SIZE,
    items: r.rows.map((row) => ({
      id: String(row.id),
      action: String(row.action),
      createdAt: String(row.createdAt),
      actor: row.actorUserId == null ? null : { id: String(row.actorUserId), name: text(row.actorName) },
      target: row.targetUserId == null ? null : { id: String(row.targetUserId), name: text(row.targetName) },
      application: row.applicationId == null ? null : { id: String(row.applicationId), name: String(row.applicationName) },
      role: { id: String(row.roleId), name: String(row.roleName) },
      detail: row.detailJson == null ? {} : (JSON.parse(String(row.detailJson)) as RoleChangeDetail),
    })),
  }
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
    sql: `SELECT ur.*, r."id" as r_id, r."name" as r_name, r."code" as r_code, r."isDefault" as r_isDefault, r."applicationId" as r_applicationId, a."name" as a_name, a."code" as a_code, r."description" as r_description, r."tenantId" as r_tenantId, r."createdAt" as r_createdAt, r."updatedAt" as r_updatedAt
          FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId" AND r."tenantId" = ?
          LEFT JOIN "Application" a ON a."id" = r."applicationId"
          WHERE ur."userId" IN (${ph}) AND ${activeGrant('ur')}`,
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
      expiresAt: row.expiresAt == null ? null : String(row.expiresAt),
      role: mapRole({
        id: row.r_id,
        name: row.r_name,
        code: row.r_code,
        isDefault: row.r_isDefault,
        applicationId: row.r_applicationId,
        applicationName: row.a_name,
        applicationCode: row.a_code,
        description: row.r_description,
        tenantId: row.r_tenantId,
        createdAt: row.r_createdAt,
        updatedAt: row.r_updatedAt,
      }),
    })
  }
  return users.map((u) => ({ ...withoutPassword(u), roles: byUser.get(u.id) ?? [] }))
}

/** 查询须带出 `membershipTenantRole` 与 `IDENTITY_SQL` 的列。规则说明见 `updateUser`。 */
function canEditIdentity(row: Record<string, unknown>, tenantId: string, actorUserId: string, actorIsOwner: boolean): boolean {
  if (String(row.id) === actorUserId) return true
  if (Number(row.ownerManaged) && !actorIsOwner) return false
  return row.managedByTenantId === tenantId && Number(row.membershipCount) === 1 &&
    !mapUserRow(row).isPlatformAdmin && row.membershipTenantRole !== 'owner'
}

const IDENTITY_SQL = `(SELECT COUNT(*) FROM "UserTenant" x WHERE x."userId" = u."id") AS "membershipCount",
              (EXISTS (SELECT 1 FROM "UserRole" xr JOIN "Role" r ON r."id" = xr."roleId"
                JOIN "Application" a ON a."id" = r."applicationId" AND a."code" = '${CONSOLE_APPLICATION_CODE}'
                WHERE xr."userId" = u."id" AND r."tenantId" = ut."tenantId" AND ${activeGrant('xr')})
                OR EXISTS (SELECT 1 FROM "OwnerTransferRequest" t WHERE t."tenantId" = ut."tenantId"
                  AND t."toUserId" = u."id" AND t."status" = 'pending')) AS "ownerManaged"`

export async function listUsers(tenantId: string, search: string, actorUserId: string) {
  const db = getDb()
  let sql = `SELECT u.*, ut."tenantRole" AS "membershipTenantRole", ${IDENTITY_SQL} FROM "User" u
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
  const actorIsOwner = (await getUserTenantRole(actorUserId, tenantId)) === 'owner'
  return users.map((u, i) => ({ ...u, identityEditable: canEditIdentity(rows[i], tenantId, actorUserId, actorIsOwner) }))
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
}, actor: RoleActor) {
  const id = newId()
  const t = nowIso()
  const st = input.status === false ? 0 : 1
  const rawPw = input.password?.trim()
  const passwordToStore = rawPw ? hashPassword(rawPw) : null
  const created = await withWriteTx(async (tx) => {
    if (await emailTaken(tx, input.email)) return false
    await tx.execute({
      sql: `INSERT INTO "User" ("id","name","email","emailVerified","image","password","avatar","status","managedByTenantId","passwordSetByTenantId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      args: [id, input.name, input.email, null, null, passwordToStore, input.avatar ?? null, st, input.tenantId, passwordToStore ? input.tenantId : null, t, t],
    })
    await tx.execute({
      sql: `INSERT INTO "UserTenant" ("userId","tenantId","tenantRole","createdAt") VALUES (?,?,?,?)`,
      args: [id, input.tenantId, 'member', t],
    })
    await setUserRoles(tx, input.tenantId, id, input.roleIds ?? [], actor)
    return true
  })
  return created ? getUserById(id, input.tenantId) : null
}

/**
 * 账号脱离创建它的组织，改由本人管理，且不会自动恢复。
 * 接受邀请或被移出组织时调用，避免后来加入的组织取得该账号的控制权。
 */
async function releaseManagedAccount(tx: Transaction, userId: string) {
  await tx.execute({ sql: `UPDATE "User" SET "managedByTenantId" = NULL WHERE "id" = ?`, args: [userId] })
}

/** 改密或停用后，已接入项目不能再续期。还没兑换的授权码一并删除，否则仍能换到新的刷新令牌 */
async function revokeUserGrants(tx: Transaction, userId: string) {
  await tx.execute({ sql: `DELETE FROM "OAuth2AuthorizationCode" WHERE "userId" = ?`, args: [userId] })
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
    if (!active) await revokeUserGrants(tx, userId)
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
  /** 操作者看到的原有角色；与现状不符时拒绝，避免把刚到期或刚收回的角色又加回去 */
  previousRoleIds?: string[]
  tenantRole?: 'admin' | 'member'
}

export type UpdateUserResult =
  | { ok: true; user: NonNullable<Awaited<ReturnType<typeof getUserById>>> }
  | { ok: false; error: 'not_found' | 'shared_identity' | 'email_taken' | 'platform_disabled' }

/**
 * 组织管理员更新成员。姓名、邮箱、密码、状态属于账号本身，对所有组织和已接入项目生效，
 * 因此仅当账号由本组织创建并管理、只属于本组织、且不是平台管理员或组织 owner（本人改自己除外）时才允许修改；
 * 对方持有控制台角色或有待确认的组织移交时，还要求操作者是组织负责人。
 * 组织内的角色可以单独调整，规则见 `role-policy.ts`。省略的可选字段保持原值。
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
              ${IDENTITY_SQL}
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
      const actor = await tx.execute({
        sql: `SELECT 1 FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ? AND "tenantRole" = 'owner'`,
        args: [actorUserId, tenantId],
      })
      if (!canEditIdentity(row, tenantId, actorUserId, !!actor.rows[0])) {
        if (canEditIdentity(row, tenantId, actorUserId, true)) throw new RolePolicyError('forbidden_console_identity')
        return 'shared_identity' as const
      }
      if (next.status && row.platformDisabledAt != null) return 'platform_disabled' as const
      if (next.email !== current.email && await emailTaken(tx, next.email, id)) return 'email_taken' as const
      // 改密或停用后，已登录的会话和下游刷新令牌立即失效
      const revokeSessions = !!data.password || (current.status && !next.status)
      if (revokeSessions) await revokeUserGrants(tx, id)
      if (data.password) await dropRecoveryLinks(tx, id)
      if (next.status !== current.status) await onStatusChange(tx, id, next.status, current.updatedAt)
      await tx.execute({
        // 换邮箱后原有的验证状态不再成立；他人代设密码后，也要由本人重新验证
        sql: `UPDATE "User" SET "emailVerified"=CASE WHEN "email"=? AND ?=0 THEN "emailVerified" ELSE NULL END,
                "name"=?, "email"=?, "avatar"=?, "status"=?, "password"=COALESCE(?, "password"),
                "passwordFromEmail"=CASE WHEN ?=1 THEN 0 ELSE "passwordFromEmail" END,
                "passwordSetByTenantId"=CASE WHEN ?=1 THEN ? ELSE "passwordSetByTenantId" END,
                "credentialVersion"="credentialVersion"+?, "updatedAt"=? WHERE "id"=?`,
        args: [next.email, data.password && actorUserId !== id ? 1 : 0, next.name, next.email, next.avatar, next.status ? 1 : 0,
          data.password ? hashPassword(data.password) : null, data.password ? 1 : 0,
          data.password ? 1 : 0, actorUserId === id ? null : tenantId, revokeSessions ? 1 : 0, nowIso(), id],
      })
    }
    if (data.tenantRole) {
      await tx.execute({
        sql: `UPDATE "UserTenant" SET "tenantRole" = ? WHERE "userId" = ? AND "tenantId" = ? AND "tenantRole" <> 'owner'`,
        args: [data.tenantRole, id, tenantId],
      })
    }
    if (data.roleIds) await setUserRoles(tx, tenantId, id, data.roleIds, { userId: actorUserId }, { previousRoleIds: data.previousRoleIds })
    return null
  })
  if (error) return { ok: false, error }
  const user = await getUserById(id, tenantId)
  return user ? { ok: true, user } : { ok: false, error: 'not_found' }
}

/**
 * 从当前租户移除成员。账号始终保留，即使不再属于任何组织：
 * `sub` 不变，重新加入后已接入项目的数据仍能对应。彻底删除账号由本人注销完成。
 *
 * `revokePassword` 时，本组织管理员设的密码同时作废，并返回需要通知的邮箱；本人自己设的密码不受影响。
 * 只在能发信时使用，否则本人没有办法设置新密码。
 */
export async function removeUserFromTenant(
  tenantId: string, userId: string, actor?: RoleActor, { revokePassword = false } = {}
): Promise<{ notifyEmail: string | null }> {
  return withWriteTx(async (tx) => {
    await tx.batch(expiredGrantSweep())
    const held = await tx.execute({
      sql: `SELECT r."id", r."name", a."id" AS "applicationId", a."name" AS "applicationName" FROM "UserRole" ur
            JOIN "Role" r ON r."id" = ur."roleId" LEFT JOIN "Application" a ON a."id" = r."applicationId"
            WHERE ur."userId" = ? AND r."tenantId" = ?`,
      args: [userId, tenantId],
    })
    if (held.rows.length) {
      await tx.batch(held.rows.map((row) => roleChangeEntry({
        tenantId, action: 'revoked', actorUserId: actor?.userId ?? null, targetUserId: userId,
        role: {
          id: String(row.id), name: String(row.name),
          applicationId: row.applicationId == null ? null : String(row.applicationId),
          applicationName: row.applicationName == null ? null : String(row.applicationName),
        },
      })))
    }
    await tx.execute({
      sql: `DELETE FROM "UserRole" WHERE "userId" = ? AND "roleId" IN (SELECT "id" FROM "Role" WHERE "tenantId" = ?)`,
      args: [userId, tenantId],
    })
    await tx.execute({
      sql: `DELETE FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`,
      args: [userId, tenantId],
    })
    await releaseManagedAccount(tx, userId)
    return { notifyEmail: revokePassword ? await revokeAdminPassword(tx, userId, tenantId) : null }
  })
}

/** 作废某组织管理员设的密码，并结束该账号的全部登录。返回可通知的邮箱 */
async function revokeAdminPassword(tx: Transaction, userId: string, tenantId: string): Promise<string | null> {
  const { rows } = await tx.execute({
    sql: `UPDATE "User" SET "password" = NULL, "passwordSetByTenantId" = NULL, "credentialVersion" = "credentialVersion" + 1, "updatedAt" = ?
          WHERE "id" = ? AND "passwordSetByTenantId" = ? RETURNING "email","status"`,
    args: [nowIso(), userId, tenantId],
  })
  if (!rows[0]) return null
  await revokeUserGrants(tx, userId)
  await dropRecoveryLinks(tx, userId)
  return boolFromSql(rows[0].status) ? String(rows[0].email) : null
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
  await withWriteTx((tx) => writePassword(tx, userId, newPassword))
}

/** 改密后，已登录的会话、下游刷新令牌和还没使用的重设、恢复链接都失效 */
async function writePassword(tx: Transaction, userId: string, newPassword: string, fromEmail = false) {
  await tx.execute({
    sql: `UPDATE "User" SET "password" = ?, "passwordFromEmail" = ?, "passwordSetByTenantId" = NULL, "credentialVersion" = "credentialVersion" + 1, "updatedAt" = ? WHERE "id" = ?`,
    args: [hashPassword(newPassword), fromEmail ? 1 : 0, nowIso(), userId],
  })
  await revokeUserGrants(tx, userId)
  await dropRecoveryLinks(tx, userId)
}

async function dropRecoveryLinks(tx: Transaction, userId: string) {
  await tx.execute({ sql: `DELETE FROM "EmailToken" WHERE "userId" = ? AND "purpose" = 'reset_password'`, args: [userId] })
  await tx.execute({ sql: `DELETE FROM "MfaRecoveryToken" WHERE "userId" = ?`, args: [userId] })
}

/**
 * 凭邮件里的一次性链接重设密码。链接能打开说明邮箱属于本人，因此同时记为已验证。
 * 链接的检查、作废和改密在同一事务内，期间账号状态不会变化。
 * 两步验证保持不变；这样设置的密码不能马上用来关闭两步验证，见 mfaRecoveryWindow。
 * 链接无效、账号已停用或申请后换过邮箱时返回 null。
 */
export async function resetPasswordWithToken(token: string, newPassword: string) {
  return withWriteTx(async (tx) => {
    const link = await readResetToken(token, tx)
    if (!link) return null
    // 同时作废这条链接
    await writePassword(tx, link.userId, newPassword, true)
    await tx.execute({ sql: `UPDATE "User" SET "emailVerified" = COALESCE("emailVerified", ?) WHERE "id" = ?`, args: [nowIso(), link.userId] })
    return link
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
    await grantBuiltinAdmin(tx, tenantId, toUserId, fromUserId)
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
