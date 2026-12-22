import { getDb } from '@/lib/db'
import { getOAuth2ClientByClientId, type OAuth2ClientRow } from '@/lib/oauth2/store'
import { tenantArchivedBlocksOAuthIssuance } from '@/lib/tenant-lifecycle'

export type OAuthAccessPolicy = 'anyone' | 'tenant_members'

export function parseAccessPolicy(value: unknown): OAuthAccessPolicy {
  return value === 'tenant_members' ? 'tenant_members' : 'anyone'
}

/** 应用准入策略：`tenant_members` 时只有应用所属组织的成员可以登录。 */
export async function userMayAccessClient(client: OAuth2ClientRow, userId: string): Promise<boolean> {
  if (client.accessPolicy !== 'tenant_members') return true
  const r = await getDb().execute({
    sql: `SELECT 1 FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`,
    args: [userId, client.applicationTenantId],
  })
  return !!r.rows[0]
}

/**
 * 换发令牌前的统一检查；返回拒绝原因，可以继续时返回 null。
 * 每次兑换和刷新都会执行，因此停用应用或移出成员后，下一次刷新即失效。
 */
export async function tokenIssuanceDenied(client: OAuth2ClientRow, userId: string): Promise<string | null> {
  if (!client.applicationActive) return '应用已停用'
  if (client.applicationTenantId && (await tenantArchivedBlocksOAuthIssuance(client.applicationTenantId))) {
    return '租户已归档'
  }
  if (!(await userMayAccessClient(client, userId))) return '用户不在该应用允许登录的组织内'
  return null
}

/** 已签发令牌是否仍可用于 UserInfo / 自省：应用须存在且启用，用户仍满足准入策略。 */
export async function resolveUsableTokenClient(aud: unknown, userId: string): Promise<OAuth2ClientRow | null> {
  const clientId = Array.isArray(aud) ? aud[0] : aud
  if (typeof clientId !== 'string') return null
  const client = await getOAuth2ClientByClientId(clientId)
  if (!client?.applicationActive || !(await userMayAccessClient(client, userId))) return null
  return client
}

export type ApplicationGrants = { permissions: string[]; roles: string[]; role_codes: string[] }

/**
 * 用户在某应用下的权限码，以及在该应用中的角色名和角色编码。不包含其他应用的数据。
 * 角色名可能被改名，下游应按 `role_codes` 判断。
 */
export async function getApplicationGrants(userId: string, applicationId: string): Promise<ApplicationGrants> {
  const r = await getDb().execute({
    sql: `SELECT r."name" AS "roles", r."code" AS "role_codes", p."code" AS "permissions"
          FROM "UserRole" ur
          JOIN "Role" r ON r."id" = ur."roleId" AND r."applicationId" = ?
          JOIN "Application" a ON a."id" = r."applicationId" AND a."tenantId" = r."tenantId"
          LEFT JOIN "RolePermission" rp ON rp."roleId" = r."id"
          LEFT JOIN "Permission" p ON p."id" = rp."permissionId"
            AND p."featureId" IN (SELECT "id" FROM "Feature" WHERE "applicationId" = a."id")
          WHERE ur."userId" = ?`,
    args: [applicationId, userId],
  })
  const unique = (key: keyof ApplicationGrants) =>
    [...new Set(r.rows.flatMap((row) => (row[key] == null ? [] : [String(row[key])])))].sort()
  return { permissions: unique('permissions'), roles: unique('roles'), role_codes: unique('role_codes') }
}
