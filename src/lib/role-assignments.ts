import type { Transaction } from '@libsql/client'
import { getDb } from '@/lib/db'
import { withWriteTx } from '@/lib/db-tx'
import { maskEmail } from '@/lib/mask-email'
import { activeGrant } from '@/lib/role-expiry'
import { setUserRoles, type RoleActor } from '@/lib/role-policy'

/**
 * 某个应用的角色分配，对象可以是本组织成员，也可以是组织外的账号。
 * 应用由应用所属组织统一管理：调用方须先确认应用属于 `tenantId`。
 */
export const ASSIGNMENTS_PAGE_SIZE = 20

export type AssignmentResult = 'ok' | 'account_not_found' | 'invalid_role' | 'not_assigned'

/** 列出单独分配过角色的人。组织外账号的邮箱只显示一部分，也不能按邮箱搜索，避免借搜索逐字试出。 */
export async function listAssignments(applicationId: string, tenantId: string, filter: { search: string; page: number }) {
  const search = filter.search.trim()
  const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`
  const from = `FROM "User" u LEFT JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?
    WHERE EXISTS (SELECT 1 FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId" WHERE ur."userId" = u."id" AND r."applicationId" = ? AND ${activeGrant('ur')})
    ${search ? `AND (u."name" LIKE ? ESCAPE '\\' OR (ut."userId" IS NOT NULL AND u."email" LIKE ? ESCAPE '\\'))` : ''}`
  const args = [tenantId, applicationId, ...(search ? [like, like] : [])]
  const db = getDb()
  const [total, people] = await db.batch([
    { sql: `SELECT COUNT(*) AS n ${from}`, args },
    {
      sql: `SELECT u."id", u."name", u."email", u."status", ut."userId" IS NULL AS "external" ${from}
            ORDER BY u."name", u."id" LIMIT ? OFFSET ?`,
      args: [...args, ASSIGNMENTS_PAGE_SIZE, (filter.page - 1) * ASSIGNMENTS_PAGE_SIZE],
    },
  ], 'read')
  const ids = people.rows.map((row) => String(row.id))
  const held = ids.length ? await db.execute({
    sql: `SELECT ur."userId", ur."createdAt", ur."expiresAt", r."id", r."name", r."code" FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId"
          WHERE r."applicationId" = ? AND ${activeGrant('ur')} AND ur."userId" IN (${ids.map(() => '?').join(',')}) ORDER BY r."name"`,
    args: [applicationId, ...ids],
  }) : { rows: [] }
  return {
    total: Number(total.rows[0].n),
    page: filter.page,
    pageSize: ASSIGNMENTS_PAGE_SIZE,
    items: people.rows.map((row) => ({
      user: {
        id: String(row.id),
        name: String(row.name),
        email: Number(row.external) ? maskEmail(String(row.email)) : String(row.email),
        status: !!Number(row.status),
      },
      external: !!Number(row.external),
      roles: held.rows.filter((r) => r.userId === row.id).map((r) => ({
        id: String(r.id), name: String(r.name), code: String(r.code), createdAt: String(r.createdAt),
        expiresAt: r.expiresAt == null ? null : String(r.expiresAt),
      })),
    })),
  }
}

/**
 * 按完整邮箱找到可以分配角色的账号。组织外的账号须同时满足：
 * - 邮箱已验证，否则任何人都能抢先用别人的邮箱建号来等待授权；
 * - 不由其他组织管理，否则那个组织的管理员可以重置密码，间接拿到本应用的角色；
 * - 没有停用。
 */
async function findAssignable(tx: Transaction, tenantId: string, email: string): Promise<string | null> {
  const r = await tx.execute({
    sql: `SELECT u."id", u."email" FROM "User" u LEFT JOIN "UserTenant" ut ON ut."userId" = u."id" AND ut."tenantId" = ?
          WHERE LOWER(u."email") = LOWER(?) AND (ut."userId" IS NOT NULL
            OR (u."emailVerified" IS NOT NULL AND u."managedByTenantId" IS NULL AND u."status" = 1)) LIMIT 10`,
    args: [tenantId, email],
  })
  const row = r.rows.find((x) => x.email === email) ?? (r.rows.length === 1 ? r.rows[0] : undefined)
  return row ? String(row.id) : null
}

const heldRoleIds = async (tx: Transaction, applicationId: string, userId: string) => (await tx.execute({
  sql: `SELECT r."id" FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId" WHERE ur."userId" = ? AND r."applicationId" = ? AND ${activeGrant('ur')}`,
  args: [userId, applicationId],
})).rows.map((row) => String(row.id))

async function allBelongTo(tx: Transaction, applicationId: string, roleIds: string[]) {
  const r = await tx.execute({ sql: `SELECT "id" FROM "Role" WHERE "applicationId" = ?`, args: [applicationId] })
  const known = new Set(r.rows.map((row) => String(row.id)))
  return roleIds.every((id) => known.has(id))
}

/** 给某人加上本应用的角色，已有的保留，有效期只延长不缩短。各种找不到的情况不作区分，避免用来探测账号。 */
export async function addAssignment(
  applicationId: string, tenantId: string, input: { email: string; roleIds: string[]; expiresAt?: string | null }, actor: RoleActor
): Promise<AssignmentResult> {
  return withWriteTx(async (tx) => {
    if (!(await allBelongTo(tx, applicationId, input.roleIds))) return 'invalid_role'
    const userId = await findAssignable(tx, tenantId, input.email)
    if (!userId) return 'account_not_found'
    await setUserRoles(tx, tenantId, userId, input.roleIds, actor, {
      applicationId,
      keepOthers: true,
      // 省略到期时间等于长期，已有的临时角色也随之变为长期
      expiry: { roleIds: input.roleIds, at: input.expiresAt ?? null, extendOnly: true },
    })
    return 'ok'
  })
}

/** 调整某人在本应用的角色。给出 `expiresAt` 时用于全部 `roleIds`，省略时已有的有效期不变。组织外的人须已持有本应用的角色，首次分配只能通过 `addAssignment`。 */
export async function setAssignment(
  applicationId: string, tenantId: string, userId: string,
  input: { roleIds: string[]; expiresAt?: string | null; previousRoleIds?: string[] }, actor: RoleActor
): Promise<AssignmentResult> {
  const { roleIds, expiresAt, previousRoleIds } = input
  return withWriteTx(async (tx) => {
    if (!(await allBelongTo(tx, applicationId, roleIds))) return 'invalid_role'
    const member = await tx.execute({
      sql: `SELECT 1 FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`,
      args: [userId, tenantId],
    })
    if (!member.rows[0] && !(await heldRoleIds(tx, applicationId, userId)).length) return 'not_assigned'
    await setUserRoles(tx, tenantId, userId, roleIds, actor, {
      applicationId, previousRoleIds, expiry: expiresAt === undefined ? undefined : { roleIds, at: expiresAt },
    })
    return 'ok'
  })
}
