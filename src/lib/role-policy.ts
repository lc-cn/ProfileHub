import type { InStatement, Transaction } from '@libsql/client'
import { CONSOLE_ADMIN_ROLE_CODE, CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { getDb, newId, nowIso } from '@/lib/db'
import { withWriteTx } from '@/lib/db-tx'
import { activeGrant } from '@/lib/role-expiry'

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
  forbidden_owner_console_role: [403, '组织负责人必须长期保留内置的控制台管理员角色'],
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
  roles_changed: [409, '对方的角色已发生变化，请刷新后重试'],
  permission_disabled: [400, '应用已停用该权限，不能再加入角色'],
  forbidden_manifest_import: [403, '只有组织负责人和管理员能导入权限清单'],
  manifest_changed: [409, '应用的权限或角色刚刚有变化，请重新查看差异后再导入'],
  manifest_conflict: [409, '清单与现有内容冲突，请先处理后再导入'],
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
          WHERE ur."userId" = ? AND ${activeGrant('ur')}`,
    args: [applicationId, actor.userId],
  })
  const ids = new Set(held.rows.map((row) => String(row.permissionId)))
  if (permissionIds.some((id) => !ids.has(id))) throw new RolePolicyError('forbidden_permission_not_held')
}

export async function assertMayChangeDefaultRole(tx: Transaction, tenantId: string, actor: RoleActor) {
  const role = await tenantRoleOf(tx, tenantId, actor.userId)
  if (role !== 'owner' && role !== 'admin') throw new RolePolicyError('forbidden_default_role')
}

/** 导入清单可以改动默认角色和任意业务角色，因此不看普通成员的权限码 */
export async function assertMayImportManifest(tx: Transaction, tenantId: string, actor: RoleActor) {
  const role = await tenantRoleOf(tx, tenantId, actor.userId)
  if (role !== 'owner' && role !== 'admin') throw new RolePolicyError('forbidden_manifest_import')
}

export type RoleChangeAction = 'granted' | 'expiry_changed' | 'revoked' | 'role_created' | 'role_updated' | 'role_deleted'
export type RoleChangeDetail = {
  added?: string[]
  removed?: string[]
  /** 导入清单后停用、恢复的权限，角色本身没有改 */
  disabled?: string[]
  restored?: string[]
  previousName?: string
  isDefault?: boolean
  expiresAt?: string | null
  expired?: true
}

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

/** 由定时任务调用，清理已到期的分配 */
export async function sweepExpiredGrants() {
  // 多数时候没有到期的分配，先只读检查，避免每次都占用写锁
  const due = await getDb().execute({ sql: `SELECT 1 FROM "UserRole" WHERE "expiresAt" <= ? LIMIT 1`, args: [nowIso()] })
  if (due.rows.length) await withWriteTx((tx) => tx.batch(expiredGrantSweep()))
}

/** 收回所有已到期的分配并记录，操作者为空表示系统。到期的分配早已不计入权限，这里只是清理。 */
export function expiredGrantSweep(): InStatement[] {
  const now = nowIso()
  return [
    {
      sql: `INSERT INTO "RoleChangeLog" (${LOG_COLUMNS})
            SELECT lower(hex(randomblob(16))), r."tenantId", 'revoked', NULL, ur."userId", a."id", a."name", r."id", r."name",
              json_object('expired', json('true')), ur."expiresAt"
            FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId" LEFT JOIN "Application" a ON a."id" = r."applicationId"
            WHERE ur."expiresAt" <= ?`,
      args: [now],
    },
    { sql: `DELETE FROM "UserRole" WHERE "expiresAt" <= ?`, args: [now] },
  ]
}

/** 角色即将被删除（或随应用删除）：为每个持有人记一条收回，再为角色本身记一条删除。`where` 作用于别名 r。 */
export function roleRemovalEntries(tenantId: string, actorUserId: string, where: string, args: string[]): InStatement[] {
  const now = nowIso()
  return [
    ...expiredGrantSweep(),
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

export type SetRolesOptions = {
  /** 只处理该应用的角色，其余应用保持不变 */
  applicationId?: string
  /** 只增加：不在 `roleIds` 中的已有角色保留 */
  keepOthers?: boolean
  /** 给 `roleIds` 中的角色设到期时间，null 为长期。省略时新分配的长期有效，已有的不变。`extendOnly` 时只延长，不缩短 */
  expiry?: { roleIds: string[]; at: string | null; extendOnly?: boolean }
  /** 操作者看到的原有角色；要改动的角色与它不符时拒绝 */
  previousRoleIds?: string[]
}

/** 把某人在本组织的角色改为 `roleIds`，只处理有变化的部分并逐条记录。不属于本组织的角色忽略。 */
export async function setUserRoles(
  tx: Transaction, tenantId: string, userId: string, roleIds: string[], actor: RoleActor, options: SetRolesOptions = {}
) {
  const { applicationId, expiry } = options
  await tx.batch(expiredGrantSweep())
  const found = await tx.execute({
    sql: `SELECT r."id", r."name", r."code", r."applicationId", a."name" AS "applicationName", a."code" AS "applicationCode",
            ur."userId" IS NOT NULL AS "held", ur."expiresAt"
          FROM "Role" r LEFT JOIN "Application" a ON a."id" = r."applicationId"
          LEFT JOIN "UserRole" ur ON ur."roleId" = r."id" AND ur."userId" = ?
          WHERE r."tenantId" = ?${applicationId ? ` AND r."applicationId" = ?` : ''}`,
    args: [userId, tenantId, ...(applicationId ? [applicationId] : [])],
  })
  const wanted = new Set(roleIds)
  const timed = new Set(expiry?.roleIds)
  const previous = options.previousRoleIds && new Set(options.previousRoleIds)
  const changed = found.rows
    .map((row) => {
      const id = String(row.id)
      const held = !!Number(row.held)
      const current = row.expiresAt == null ? null : String(row.expiresAt)
      let expiresAt = current
      if (expiry && timed.has(id)) {
        const shortens = held && (current === null || (expiry.at !== null && expiry.at < current))
        if (!expiry.extendOnly || !shortens) expiresAt = expiry.at
      }
      return {
        id,
        name: String(row.name),
        applicationId: row.applicationId == null ? null : String(row.applicationId),
        applicationName: row.applicationName == null ? null : String(row.applicationName),
        isConsole: isConsoleApplication(row.applicationCode),
        isBuiltin: isConsoleApplication(row.applicationCode) && row.code === CONSOLE_ADMIN_ROLE_CODE,
        held,
        wanted: wanted.has(id) || (held && !!options.keepOthers),
        expiresAt,
        expiryChanged: expiresAt !== current,
      }
    })
    .filter((role) => role.held !== role.wanted || (role.held && role.expiryChanged))
  if (!changed.length) return

  if (previous && changed.some((role) => role.held !== previous.has(role.id))) throw new RolePolicyError('roles_changed')
  if (changed.some((role) => role.isConsole)) await assertOwner(tx, tenantId, actor)
  const targetRole = await tenantRoleOf(tx, tenantId, userId)
  if (changed.some((role) => role.wanted && role.isConsole) && !targetRole) {
    throw new RolePolicyError('forbidden_external_console_role')
  }
  if (changed.some((role) => !role.held && !role.applicationId)) throw new RolePolicyError('role_application_required')
  if (targetRole === 'owner' && changed.some((role) => role.isBuiltin && (!role.wanted || role.expiresAt !== null))) {
    throw new RolePolicyError('forbidden_owner_console_role')
  }

  const now = nowIso()
  await tx.batch(changed.flatMap((role) => {
    const action = !role.wanted ? 'revoked' : role.held ? 'expiry_changed' : 'granted'
    return [
      role.wanted
        ? {
            sql: `INSERT INTO "UserRole" ("userId","roleId","createdAt","expiresAt") VALUES (?,?,?,?)
                  ON CONFLICT ("userId","roleId") DO UPDATE SET "expiresAt" = excluded."expiresAt"`,
            args: [userId, role.id, now, role.expiresAt],
          }
        : { sql: `DELETE FROM "UserRole" WHERE "userId" = ? AND "roleId" = ?`, args: [userId, role.id] },
      roleChangeEntry({
        tenantId, action, actorUserId: actor.userId, targetUserId: userId, role,
        detail: action === 'expiry_changed' || (action === 'granted' && role.expiresAt) ? { expiresAt: role.expiresAt } : undefined,
      }),
    ]
  }))
}

/** 新的组织负责人自动获得长期有效的内置管理员角色，否则移交后没有人能再分配控制台角色。 */
export async function grantBuiltinAdmin(tx: Transaction, tenantId: string, userId: string, actorUserId: string) {
  const r = await tx.execute({
    sql: `SELECT r."id", r."name", a."id" AS "applicationId", a."name" AS "applicationName"
          FROM "Role" r JOIN "Application" a ON a."id" = r."applicationId"
          WHERE a."tenantId" = ? AND a."code" = ? AND r."code" = ?
            AND NOT EXISTS (SELECT 1 FROM "UserRole" ur WHERE ur."roleId" = r."id" AND ur."userId" = ? AND ur."expiresAt" IS NULL)`,
    args: [tenantId, CONSOLE_APPLICATION_CODE, CONSOLE_ADMIN_ROLE_CODE, userId],
  })
  const row = r.rows[0]
  if (!row) return
  const role = { id: String(row.id), name: String(row.name), applicationId: String(row.applicationId), applicationName: String(row.applicationName) }
  await tx.batch([
    {
      sql: `INSERT INTO "UserRole" ("userId","roleId","createdAt") VALUES (?,?,?)
            ON CONFLICT ("userId","roleId") DO UPDATE SET "expiresAt" = NULL`,
      args: [userId, role.id, nowIso()],
    },
    roleChangeEntry({ tenantId, action: 'granted', actorUserId, targetUserId: userId, role }),
  ])
}
