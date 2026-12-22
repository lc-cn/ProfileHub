import type { Client, InStatement, ResultSet } from '@libsql/client'
import { PermissionCodes as P, type PermissionCode } from './permission-codes.ts'

/** ProfileHub 控制台自身对应的应用编码；只有它名下的权限码能授予控制台权限。 */
export const CONSOLE_APPLICATION_CODE = 'rbac-admin'
export const CONSOLE_ADMIN_ROLE_NAME = '超级管理员'
/** 内置管理员角色的编码。名称可以改，因此识别它只看编码。 */
export const CONSOLE_ADMIN_ROLE_CODE = 'admin'

type CatalogFeature = { code: string; name: string; description: string; permissions: [PermissionCode, string][] }

/**
 * 新组织默认获得的控制台权限目录。
 * `system_config:*` 作用于整个部署而非单个组织，因此刻意不包含在内。
 */
export const CONSOLE_PERMISSION_CATALOG: CatalogFeature[] = [
  { code: 'user-mgmt', name: '用户管理', description: '用户的增删改查', permissions: [
    [P.USER_READ, '查看用户'], [P.USER_CREATE, '创建用户'], [P.USER_UPDATE, '编辑用户'], [P.USER_DELETE, '删除用户'],
  ] },
  { code: 'role-mgmt', name: '角色管理', description: '角色的增删改查', permissions: [
    [P.ROLE_READ, '查看角色'], [P.ROLE_CREATE, '创建角色'], [P.ROLE_UPDATE, '编辑角色'], [P.ROLE_DELETE, '删除角色'],
  ] },
  { code: 'perm-mgmt', name: '权限管理', description: '权限的增删改查', permissions: [
    [P.PERM_READ, '查看权限'], [P.PERM_CREATE, '创建权限'], [P.PERM_UPDATE, '编辑权限'], [P.PERM_DELETE, '删除权限'],
  ] },
  { code: 'application-mgmt', name: '应用管理', description: '租户内应用', permissions: [
    [P.APPLICATION_READ, '查看应用'], [P.APPLICATION_CREATE, '创建应用'],
    [P.APPLICATION_UPDATE, '编辑应用'], [P.APPLICATION_DELETE, '删除应用'],
  ] },
  { code: 'feature-module-mgmt', name: '功能模块', description: '应用下的功能模块', permissions: [
    [P.FEATURE_READ, '查看功能模块'], [P.FEATURE_CREATE, '创建功能模块'],
    [P.FEATURE_UPDATE, '编辑功能模块'], [P.FEATURE_DELETE, '删除功能模块'],
  ] },
  { code: 'oauth-client-mgmt', name: 'OAuth 客户端', description: 'OIDC/OAuth2 客户端与密钥', permissions: [
    [P.OAUTH_CLIENT_READ, '查看 OAuth 客户端'], [P.OAUTH_CLIENT_WRITE, '管理 OAuth 客户端'],
  ] },
]

type BatchExecutor = { batch(stmts: InStatement[]): Promise<ResultSet[]> }

/**
 * 为组织补齐控制台应用、权限目录与管理员角色，并把角色授予 `ownerUserId`。幂等，可对已有组织重复执行。
 * 所有语句一次性提交：逐条往返在远程数据库上容易超出交互式事务的时限。
 * 不带路径别名依赖，便于部署脚本直接复用。
 */
export async function bootstrapConsoleForTenant(db: BatchExecutor, tenantId: string, ownerUserId: string): Promise<void> {
  const now = new Date().toISOString()
  const id = () => crypto.randomUUID()
  const consoleApp = [tenantId, CONSOLE_APPLICATION_CODE]
  const codes = CONSOLE_PERMISSION_CATALOG.flatMap((f) => f.permissions.map(([code]) => code))

  await db.batch([
    {
      sql: `INSERT INTO "Application" ("id","name","code","description","status","tenantId","createdAt","updatedAt")
            SELECT ?,?,?,?,1,?,?,? WHERE NOT EXISTS (SELECT 1 FROM "Application" WHERE "tenantId" = ? AND "code" = ?)`,
      args: [id(), 'ProfileHub 控制台', CONSOLE_APPLICATION_CODE, '控制台自身的权限目录，请勿删除', tenantId, now, now, ...consoleApp],
    },
    {
      sql: `INSERT OR IGNORE INTO "Role" ("id","name","code","description","tenantId","applicationId","createdAt","updatedAt")
            SELECT ?, CASE WHEN EXISTS (SELECT 1 FROM "Role" x WHERE x."applicationId" = a."id" AND x."name" = ?) THEN ? ELSE ? END,
              ?,?,a."tenantId",a."id",?,? FROM "Application" a WHERE a."tenantId" = ? AND a."code" = ?`,
      // 旧组织可能另有同名但已被删减权限的角色，此时换一个名称
      args: [id(), CONSOLE_ADMIN_ROLE_NAME, `${CONSOLE_ADMIN_ROLE_NAME}（内置）`, CONSOLE_ADMIN_ROLE_NAME, CONSOLE_ADMIN_ROLE_CODE, '拥有本组织的全部控制台权限', now, now, ...consoleApp],
    },
    ...CONSOLE_PERMISSION_CATALOG.flatMap((feature) => [
      {
        sql: `INSERT OR IGNORE INTO "Feature" ("id","name","code","description","applicationId","createdAt","updatedAt")
              SELECT ?,?,?,?,"id",?,? FROM "Application" WHERE "tenantId" = ? AND "code" = ?`,
        args: [id(), feature.name, feature.code, feature.description, now, now, ...consoleApp],
      },
      ...feature.permissions.map(([code, name]) => ({
        sql: `INSERT OR IGNORE INTO "Permission" ("id","name","code","featureId","createdAt","updatedAt")
              SELECT ?,?,?,f."id",?,? FROM "Feature" f JOIN "Application" a ON a."id" = f."applicationId"
              WHERE a."tenantId" = ? AND a."code" = ? AND f."code" = ?`,
        args: [id(), name, code, now, now, ...consoleApp, feature.code],
      })),
    ]),
    {
      sql: `INSERT OR IGNORE INTO "RolePermission" ("roleId","permissionId","createdAt")
            SELECT r."id", p."id", ? FROM "Role" r
            JOIN "Application" a ON a."id" = r."applicationId"
            JOIN "Feature" f ON f."applicationId" = a."id"
            JOIN "Permission" p ON p."featureId" = f."id" AND p."code" IN (${codes.map(() => '?').join(',')})
            WHERE a."tenantId" = ? AND a."code" = ? AND r."code" = ?`,
      args: [now, ...codes, ...consoleApp, CONSOLE_ADMIN_ROLE_CODE],
    },
    {
      sql: `INSERT OR IGNORE INTO "UserRole" ("userId","roleId","createdAt")
            SELECT ?, r."id", ? FROM "Role" r JOIN "Application" a ON a."id" = r."applicationId"
            WHERE a."tenantId" = ? AND a."code" = ? AND r."code" = ?`,
      args: [ownerUserId, now, ...consoleApp, CONSOLE_ADMIN_ROLE_CODE],
    },
  ])
}

/** 找出还没有控制台应用或内置管理员角色的组织并补齐；已有内置角色的组织不受影响。 */
export async function bootstrapMissingConsoles(db: Client, opts: { apply: boolean }): Promise<{ id: string; name: string }[]> {
  const { rows } = await db.execute({
    sql: `SELECT t."id", t."name", ut."userId" FROM "Tenant" t
          JOIN "UserTenant" ut ON ut."tenantId" = t."id" AND ut."tenantRole" = 'owner'
          WHERE NOT EXISTS (SELECT 1 FROM "Application" a JOIN "Role" r ON r."applicationId" = a."id" AND r."code" = ?
            WHERE a."tenantId" = t."id" AND a."code" = ?)`,
    args: [CONSOLE_ADMIN_ROLE_CODE, CONSOLE_APPLICATION_CODE],
  })
  if (opts.apply) {
    for (const row of rows) {
      const tx = await db.transaction('write')
      try {
        await bootstrapConsoleForTenant(tx, String(row.id), String(row.userId))
        await tx.commit()
      } finally {
        tx.close()
      }
    }
  }
  return [...new Map(rows.map((r) => [String(r.id), { id: String(r.id), name: String(r.name) }])).values()]
}
