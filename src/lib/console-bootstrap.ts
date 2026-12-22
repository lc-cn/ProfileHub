import type { InArgs, ResultSet } from '@libsql/client'
import { PermissionCodes as P, type PermissionCode } from './permission-codes.ts'

/** ProfileHub 控制台自身对应的应用编码；只有它名下的权限码能授予控制台权限。 */
export const CONSOLE_APPLICATION_CODE = 'rbac-admin'
export const CONSOLE_ADMIN_ROLE_NAME = '超级管理员'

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

type Executor = { execute(stmt: { sql: string; args: InArgs }): Promise<ResultSet> }

/**
 * 为组织补齐控制台应用、权限目录与管理员角色，并把角色授予 `ownerUserId`。幂等，可对已有组织重复执行。
 * 不带路径别名依赖，便于 `scripts/bootstrap-tenants.mjs` 直接复用。
 */
export async function bootstrapConsoleForTenant(db: Executor, tenantId: string, ownerUserId: string): Promise<void> {
  const now = new Date().toISOString()
  const idOf = async (sql: string, args: string[]) => {
    const row = (await db.execute({ sql, args })).rows[0]
    if (!row) throw new Error('控制台权限初始化失败')
    return String(row.id)
  }

  await db.execute({
    sql: `INSERT INTO "Application" ("id","name","code","description","status","tenantId","createdAt","updatedAt")
          SELECT ?,?,?,?,1,?,?,? WHERE NOT EXISTS (SELECT 1 FROM "Application" WHERE "tenantId" = ? AND "code" = ?)`,
    args: [crypto.randomUUID(), 'ProfileHub 控制台', CONSOLE_APPLICATION_CODE, '控制台自身的权限目录，请勿删除',
      tenantId, now, now, tenantId, CONSOLE_APPLICATION_CODE],
  })
  const appId = await idOf(`SELECT "id" FROM "Application" WHERE "tenantId" = ? AND "code" = ?`,
    [tenantId, CONSOLE_APPLICATION_CODE])

  await db.execute({
    sql: `INSERT OR IGNORE INTO "Role" ("id","name","description","tenantId","createdAt","updatedAt") VALUES (?,?,?,?,?,?)`,
    args: [crypto.randomUUID(), CONSOLE_ADMIN_ROLE_NAME, '拥有本组织的全部控制台权限', tenantId, now, now],
  })
  const roleId = await idOf(`SELECT "id" FROM "Role" WHERE "tenantId" = ? AND "name" = ?`, [tenantId, CONSOLE_ADMIN_ROLE_NAME])

  for (const feature of CONSOLE_PERMISSION_CATALOG) {
    await db.execute({
      sql: `INSERT OR IGNORE INTO "Feature" ("id","name","code","description","applicationId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
      args: [crypto.randomUUID(), feature.name, feature.code, feature.description, appId, now, now],
    })
    const featureId = await idOf(`SELECT "id" FROM "Feature" WHERE "applicationId" = ? AND "code" = ?`, [appId, feature.code])
    for (const [code, name] of feature.permissions) {
      await db.execute({
        sql: `INSERT OR IGNORE INTO "Permission" ("id","name","code","featureId","createdAt","updatedAt") VALUES (?,?,?,?,?,?)`,
        args: [crypto.randomUUID(), name, code, featureId, now, now],
      })
      await db.execute({
        sql: `INSERT OR IGNORE INTO "RolePermission" ("roleId","permissionId","createdAt")
              SELECT ?, "id", ? FROM "Permission" WHERE "featureId" = ? AND "code" = ?`,
        args: [roleId, now, featureId, code],
      })
    }
  }
  await db.execute({
    sql: `INSERT OR IGNORE INTO "UserRole" ("userId","roleId","createdAt") VALUES (?,?,?)`,
    args: [ownerUserId, roleId, now],
  })
}
