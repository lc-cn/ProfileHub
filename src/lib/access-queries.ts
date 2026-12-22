import type { InValue, ResultSet } from '@libsql/client'
import { getDb } from '@/lib/db'
import { maskEmail } from '@/lib/mask-email'
import { activeGrant } from '@/lib/role-expiry'

/**
 * 两个只读查询：谁有某个权限、某人能做什么。计算规则与 `getApplicationGrants` 相同：
 * 没有单独分配角色的人按默认角色算，到期的分配和停用的权限不算。
 */
export const HOLDERS_PAGE_SIZE = 20

/** 最近一次分配的操作者。没有记录（启用授权记录之前分配的）时为 null，账号已注销时 name 为 null，系统分配时 id 为 null */
export type GrantedBy = { id: string | null; name: string | null } | null
export type HeldRole = { id: string; name: string; createdAt: string; expiresAt: string | null; grantedBy: GrantedBy }

const GRANT_COLUMNS = `ur."userId", ur."createdAt", ur."expiresAt", r."id" AS "roleId", r."name" AS "roleName", r."applicationId",
  g."id" AS "logId", g."actorUserId", actor."name" AS "actorName"`
const GRANT_JOINS = `JOIN "Role" r ON r."id" = ur."roleId"
  LEFT JOIN "RoleChangeLog" g ON g.rowid = (SELECT MAX(l.rowid) FROM "RoleChangeLog" l
    WHERE l."targetUserId" = ur."userId" AND l."roleId" = ur."roleId" AND l."action" = 'granted')
  LEFT JOIN "User" actor ON actor."id" = g."actorUserId"`

const text = (value: unknown) => (value == null ? null : String(value))
const heldRole = (row: ResultSet['rows'][number]): HeldRole => ({
  id: String(row.roleId), name: String(row.roleName), createdAt: String(row.createdAt), expiresAt: text(row.expiresAt),
  grantedBy: row.logId == null ? null : { id: text(row.actorUserId), name: text(row.actorName) },
})

/** 谁有这个权限。权限不属于该应用时返回 null；调用方须先确认应用属于 `tenantId`。 */
export async function permissionHolders(applicationId: string, tenantId: string, permissionId: string, page: number) {
  const db = getDb()
  const containing = `SELECT rp."roleId" FROM "RolePermission" rp JOIN "Role" x ON x."id" = rp."roleId"
    WHERE rp."permissionId" = ? AND x."applicationId" = ?`
  const holds = `EXISTS (SELECT 1 FROM "UserRole" ur WHERE ur."userId" = u."id" AND ur."roleId" IN (${containing}) AND ${activeGrant('ur')})`
  const [permission, roles, total, people, byDefault] = await db.batch([
    {
      sql: `SELECT p."id", p."disabledAt" FROM "Permission" p JOIN "Feature" f ON f."id" = p."featureId" WHERE p."id" = ? AND f."applicationId" = ?`,
      args: [permissionId, applicationId],
    },
    { sql: `SELECT "id", "name", "isDefault" FROM "Role" WHERE "id" IN (${containing}) ORDER BY "name"`, args: [permissionId, applicationId] },
    { sql: `SELECT COUNT(*) AS n FROM "User" u WHERE ${holds}`, args: [permissionId, applicationId] },
    {
      sql: `SELECT u."id", u."name", u."email", u."status", ut."userId" IS NULL AS "external"
            FROM "User" u LEFT JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?
            WHERE ${holds} ORDER BY u."name", u."id" LIMIT ? OFFSET ?`,
      args: [tenantId, permissionId, applicationId, HOLDERS_PAGE_SIZE, (page - 1) * HOLDERS_PAGE_SIZE],
    },
    {
      sql: `SELECT COUNT(*) AS n FROM "UserTenant" ut WHERE ut."tenantId" = ? AND NOT EXISTS (
              SELECT 1 FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId"
              WHERE ur."userId" = ut."userId" AND r."applicationId" = ? AND ${activeGrant('ur')})`,
      args: [tenantId, applicationId],
    },
  ], 'read')
  if (!permission.rows[0]) return null
  const roleIds = new Set(roles.rows.map((row) => String(row.id)))
  const defaultRole = roles.rows.find((row) => Number(row.isDefault))
  const ids: InValue[] = people.rows.map((row) => row.id)
  // 取本应用的全部角色：收回其中一个时，要把其余的原样带回
  const held = ids.length ? (await db.execute({
    sql: `SELECT ${GRANT_COLUMNS} FROM "UserRole" ur ${GRANT_JOINS}
          WHERE r."applicationId" = ? AND ${activeGrant('ur')} AND ur."userId" IN (${ids.map(() => '?').join(',')}) ORDER BY r."name"`,
    args: [applicationId, ...ids],
  })).rows : []
  return {
    disabled: permission.rows[0].disabledAt != null,
    roles: roles.rows.map((row) => ({ id: String(row.id), name: String(row.name) })),
    /** 默认角色包含它时，没有单独分配角色的人也有；`members` 是其中本组织成员的人数 */
    byDefault: defaultRole ? { role: String(defaultRole.name), members: Number(byDefault.rows[0].n) } : null,
    total: Number(total.rows[0].n),
    page,
    pageSize: HOLDERS_PAGE_SIZE,
    items: people.rows.map((row) => {
      const own = held.filter((grant) => grant.userId === row.id)
      return {
        user: {
          id: String(row.id), name: String(row.name), status: !!Number(row.status),
          email: Number(row.external) ? maskEmail(String(row.email)) : String(row.email),
        },
        external: !!Number(row.external),
        via: own.filter((grant) => roleIds.has(String(grant.roleId))).map(heldRole),
        roleIds: own.map((grant) => String(grant.roleId)),
      }
    }),
  }
}

/** 某个成员在本组织各应用里的角色和权限。不是本组织成员时返回 null。 */
export async function memberAccess(userId: string, tenantId: string) {
  const [member, applications, grants, roles, permissions, links] = await getDb().batch([
    { sql: `SELECT 1 FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`, args: [userId, tenantId] },
    { sql: `SELECT "id", "name", "code" FROM "Application" WHERE "tenantId" = ? ORDER BY "name"`, args: [tenantId] },
    {
      sql: `SELECT ${GRANT_COLUMNS} FROM "UserRole" ur ${GRANT_JOINS}
            WHERE ur."userId" = ? AND r."tenantId" = ? AND ${activeGrant('ur')} ORDER BY r."name"`,
      args: [userId, tenantId],
    },
    { sql: `SELECT "id", "name", "applicationId", "isDefault" FROM "Role" WHERE "tenantId" = ? ORDER BY "name"`, args: [tenantId] },
    {
      sql: `SELECT p."id", p."name", p."code", f."name" AS "module", f."applicationId" FROM "Permission" p
            JOIN "Feature" f ON f."id" = p."featureId" JOIN "Application" a ON a."id" = f."applicationId"
            WHERE a."tenantId" = ? AND p."disabledAt" IS NULL ORDER BY f."name", p."name"`,
      args: [tenantId],
    },
    {
      sql: `SELECT rp."permissionId", r."id", r."name" FROM "RolePermission" rp JOIN "Role" r ON r."id" = rp."roleId"
            WHERE r."tenantId" = ? ORDER BY r."name"`,
      args: [tenantId],
    },
  ], 'read')
  if (!member.rows[0]) return null
  return applications.rows.map((application) => {
    const held = grants.rows.filter((row) => row.applicationId === application.id).map(heldRole)
    const fallback = held.length ? undefined : roles.rows.find((row) => row.applicationId === application.id && Number(row.isDefault))
    const effective = new Set(fallback ? [String(fallback.id)] : held.map((role) => role.id))
    return {
      application: { id: String(application.id), name: String(application.name), code: String(application.code) },
      roles: held,
      defaultRole: fallback ? { id: String(fallback.id), name: String(fallback.name) } : null,
      permissions: permissions.rows.filter((row) => row.applicationId === application.id).map((row) => {
        const containing = links.rows.filter((link) => link.permissionId === row.id)
        const through = containing.filter((link) => effective.has(String(link.id)))
        return {
          id: String(row.id), name: String(row.name), code: String(row.code), module: String(row.module),
          granted: through.length > 0,
          /** 有权限时是带来它的角色，没有时是包含它、可以分配的角色 */
          roles: (through.length ? through : containing).map((link) => String(link.name)),
        }
      }),
    }
  })
}

export type PermissionHolders = NonNullable<Awaited<ReturnType<typeof permissionHolders>>>
export type MemberAccess = NonNullable<Awaited<ReturnType<typeof memberAccess>>>
