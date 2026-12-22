import type { InStatement, Transaction } from '@libsql/client'
import { CONSOLE_ADMIN_ROLE_CODE, CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { newId, nowIso } from '@/lib/db'

/**
 * 角色与授权的写入规则。检查和写入在同一个写事务里完成，拒绝时抛出 `RolePolicyError` 并整体回滚。
 *
 * - 控制台角色（归属 `rbac-admin` 应用）能管理整个组织，因此只有组织负责人能创建、修改、分配和收回。
 * - 业务应用的角色由组织负责人和管理员分配；普通成员即使能编辑角色，也只能加入自己已有的权限。
 * - 默认角色相当于授予所有能登录该应用的人，因此只有组织负责人和管理员能指定它，或往里加权限。
 * - 组织外的人可以持有业务应用的角色，不能持有控制台角色。
 * - 组织负责人始终持有内置管理员角色，避免组织失去最后一个能管理它的人。
 */
const POLICY_ERRORS = {
  forbidden_console_role: [403, '控制台角色只能由组织负责人分配或修改'],
  forbidden_owner_console_role: [403, '组织负责人必须保留内置的控制台管理员角色'],
  forbidden_builtin_role: [403, '内置的控制台管理员角色不能删除，也不能减少权限'],
  forbidden_console_catalog: [403, '控制台应用的功能和权限由系统维护，不能修改'],
  forbidden_console_identity: [403, '该成员持有控制台角色或有待确认的组织移交，姓名、邮箱、密码和状态只能由组织负责人或本人修改'],
  forbidden_permission_not_held: [403, '只能授予自己在该应用中已有的权限'],
  forbidden_default_role: [403, '默认角色对所有能登录该应用的人生效，只有组织负责人和管理员能指定它或给它增加权限'],
  forbidden_console_default_role: [400, '控制台应用不能设置默认角色'],
  forbidden_external_console_role: [403, '控制台角色只能分配给本组织成员'],
  role_application_required: [400, '请先为角色选择所属应用'],
  role_application_fixed: [400, '角色创建后不能更换应用'],
  role_code_fixed: [400, '角色编码创建后不能修改'],
  application_fixed: [400, '功能和权限不能移到其他应用'],
  permission_code_exists: [400, '该应用下权限编码已存在'],
  permission_code_in_use: [409, '已有角色使用该权限，编码不能修改'],
} as const satisfies Record<string, readonly [number, string]>

export type RolePolicyErrorCode = keyof typeof POLICY_ERRORS

export class RolePolicyError extends Error {
  readonly code: RolePolicyErrorCode
  readonly status: number
  constructor(code: RolePolicyErrorCode) {
    super(POLICY_ERRORS[code][1])
    this.name = 'RolePolicyError'
    this.code = code
    this.status = POLICY_ERRORS[code][0]
  }
}

/** 发起变更的人；身份在事务内从数据库读取，不信任会话快照。 */
export type RoleActor = { userId: string }

async function tenantRoleOf(tx: Transaction, tenantId: string, userId: string) {
  const r = await tx.execute({
    sql: `SELECT "tenantRole" FROM "UserTenant" WHERE "tenantId" = ? AND "userId" = ?`,
    args: [tenantId, userId],
  })
  return r.rows[0]?.tenantRole
}

export const isConsoleApplication = (code: unknown) => code === CONSOLE_APPLICATION_CODE

export async function assertOwner(tx: Transaction, tenantId: string, actor: RoleActor) {
  if ((await tenantRoleOf(tx, tenantId, actor.userId)) !== 'owner') throw new RolePolicyError('forbidden_console_role')
}

/** 普通成员不能借编辑角色给出自己没有的权限；负责人和管理员本来就负责业务应用的授权。 */
export async function assertMayGrantPermissions(
  tx: Transaction, tenantId: string, actor: RoleActor, applicationId: string, permissionIds: string[]
) {
  if (!permissionIds.length) return
  const role = await tenantRoleOf(tx, tenantId, actor.userId)
  if (role === 'owner' || role === 'admin') return
  const held = await tx.execute({
    sql: `SELECT rp."permissionId" FROM "UserRole" ur
          JOIN "Role" r ON r."id" = ur."roleId" AND r."applicationId" = ?
          JOIN "RolePermission" rp ON rp."roleId" = r."id"
          WHERE ur."userId" = ?`,
    args: [applicationId, actor.userId],
  })
  const ids = new Set(held.rows.map((row) => String(row.permissionId)))
  if (permissionIds.some((id) => !ids.has(id))) throw new RolePolicyError('forbidden_permission_not_held')
}

export async function assertMayChangeDefaultRole(tx: Transaction, tenantId: string, actor: RoleActor) {
  const role = await tenantRoleOf(tx, tenantId, actor.userId)
  if (role !== 'owner' && role !== 'admin') throw new RolePolicyError('forbidden_default_role')
}

export type RoleChangeAction = 'granted' | 'revoked' | 'role_created' | 'role_updated' | 'role_deleted'
export type RoleChangeDetail = { added?: string[]; removed?: string[]; previousName?: string; isDefault?: boolean }

type LoggedRole = { id: string; name: string; applicationId: string | null; applicationName: string | null }

const LOG_COLUMNS = `"id","tenantId","action","actorUserId","targetUserId","applicationId","applicationName","roleId","roleName","detailJson","createdAt"`

export function roleChangeEntry(entry: {
  tenantId: string
  action: RoleChangeAction
  actorUserId: string | null
  targetUserId?: string
  role: LoggedRole
  detail?: RoleChangeDetail
}): InStatement {
  const { role } = entry
  return {
    sql: `INSERT INTO "RoleChangeLog" (${LOG_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    args: [newId(), entry.tenantId, entry.action, entry.actorUserId, entry.targetUserId ?? null, role.applicationId,
      role.applicationName, role.id, role.name, entry.detail ? JSON.stringify(entry.detail) : null, nowIso()],
  }
}

/** 角色即将被删除（或随应用删除）：为每个持有人记一条收回，再为角色本身记一条删除。`where` 作用于别名 r。 */
export function roleRemovalEntries(tenantId: string, actorUserId: string, where: string, args: string[]): InStatement[] {
  const now = nowIso()
  return [
    {
      sql: `INSERT INTO "RoleChangeLog" (${LOG_COLUMNS})
            SELECT lower(hex(randomblob(16))), r."tenantId", 'revoked', ?, ur."userId", a."id", a."name", r."id", r."name", NULL, ?
            FROM "Role" r JOIN "UserRole" ur ON ur."roleId" = r."id" LEFT JOIN "Application" a ON a."id" = r."applicationId"
            WHERE r."tenantId" = ? AND ${where}`,
      args: [actorUserId, now, tenantId, ...args],
    },
    {
      sql: `INSERT INTO "RoleChangeLog" (${LOG_COLUMNS})
            SELECT lower(hex(randomblob(16))), r."tenantId", 'role_deleted', ?, NULL, a."id", a."name", r."id", r."name", NULL, ?
            FROM "Role" r LEFT JOIN "Application" a ON a."id" = r."applicationId"
            WHERE r."tenantId" = ? AND ${where}`,
      args: [actorUserId, now, tenantId, ...args],
    },
  ]
}

/** 权限即将被删除（或随功能删除）：包含它的每个角色各记一条。`where` 作用于别名 p。 */
export function permissionRemovalEntry(tenantId: string, actorUserId: string, where: string, args: string[]): InStatement {
  return {
    sql: `INSERT INTO "RoleChangeLog" (${LOG_COLUMNS})
          SELECT lower(hex(randomblob(16))), r."tenantId", 'role_updated', ?, NULL, a."id", a."name", r."id", r."name",
            json_object('removed', json_group_array(p."code")), ?
          FROM "Permission" p JOIN "RolePermission" rp ON rp."permissionId" = p."id"
          JOIN "Role" r ON r."id" = rp."roleId" LEFT JOIN "Application" a ON a."id" = r."applicationId"
          WHERE r."tenantId" = ? AND ${where}
          GROUP BY r."id"`,
    args: [actorUserId, nowIso(), tenantId, ...args],
  }
}

/**
 * 把某人在本组织的角色改为 `roleIds`，只处理有变化的部分并逐条记录。不属于本组织的角色忽略。
 * 指定 `applicationId` 时只处理该应用的角色，其余应用保持不变。
 */
export async function setUserRoles(
  tx: Transaction, tenantId: string, userId: string, roleIds: string[], actor: RoleActor, applicationId?: string
) {
  const found = await tx.execute({
    sql: `SELECT r."id", r."name", r."code", r."applicationId", a."name" AS "applicationName", a."code" AS "applicationCode",
            ur."userId" IS NOT NULL AS "held"
          FROM "Role" r LEFT JOIN "Application" a ON a."id" = r."applicationId"
          LEFT JOIN "UserRole" ur ON ur."roleId" = r."id" AND ur."userId" = ?
          WHERE r."tenantId" = ?${applicationId ? ` AND r."applicationId" = ?` : ''}`,
    args: [userId, tenantId, ...(applicationId ? [applicationId] : [])],
  })
  const wanted = new Set(roleIds)
  const changed = found.rows
    .map((row) => ({
      id: String(row.id),
      name: String(row.name),
      applicationId: row.applicationId == null ? null : String(row.applicationId),
      applicationName: row.applicationName == null ? null : String(row.applicationName),
      isConsole: isConsoleApplication(row.applicationCode),
      isBuiltin: isConsoleApplication(row.applicationCode) && row.code === CONSOLE_ADMIN_ROLE_CODE,
      held: !!Number(row.held),
    }))
    .filter((role) => role.held !== wanted.has(role.id))
  if (!changed.length) return

  if (changed.some((role) => role.isConsole)) await assertOwner(tx, tenantId, actor)
  const targetRole = await tenantRoleOf(tx, tenantId, userId)
  if (changed.some((role) => !role.held && role.isConsole) && !targetRole) {
    throw new RolePolicyError('forbidden_external_console_role')
  }
  if (changed.some((role) => !role.held && !role.applicationId)) throw new RolePolicyError('role_application_required')
  if (changed.some((role) => role.held && role.isBuiltin) && targetRole === 'owner') {
    throw new RolePolicyError('forbidden_owner_console_role')
  }

  const now = nowIso()
  await tx.batch(changed.flatMap((role) => [
    role.held
      ? { sql: `DELETE FROM "UserRole" WHERE "userId" = ? AND "roleId" = ?`, args: [userId, role.id] }
      : { sql: `INSERT INTO "UserRole" ("userId","roleId","createdAt") VALUES (?,?,?)`, args: [userId, role.id, now] },
    roleChangeEntry({ tenantId, action: role.held ? 'revoked' : 'granted', actorUserId: actor.userId, targetUserId: userId, role }),
  ]))
}

/** 新的组织负责人自动获得内置管理员角色，否则移交后没有人能再分配控制台角色。 */
export async function grantBuiltinAdmin(tx: Transaction, tenantId: string, userId: string, actorUserId: string) {
  const r = await tx.execute({
    sql: `SELECT r."id", r."name", a."id" AS "applicationId", a."name" AS "applicationName"
          FROM "Role" r JOIN "Application" a ON a."id" = r."applicationId"
          WHERE a."tenantId" = ? AND a."code" = ? AND r."code" = ?
            AND NOT EXISTS (SELECT 1 FROM "UserRole" ur WHERE ur."roleId" = r."id" AND ur."userId" = ?)`,
    args: [tenantId, CONSOLE_APPLICATION_CODE, CONSOLE_ADMIN_ROLE_CODE, userId],
  })
  const row = r.rows[0]
  if (!row) return
  const role = { id: String(row.id), name: String(row.name), applicationId: String(row.applicationId), applicationName: String(row.applicationName) }
  await tx.batch([
    { sql: `INSERT INTO "UserRole" ("userId","roleId","createdAt") VALUES (?,?,?)`, args: [userId, role.id, nowIso()] },
    roleChangeEntry({ tenantId, action: 'granted', actorUserId, targetUserId: userId, role }),
  ])
}
