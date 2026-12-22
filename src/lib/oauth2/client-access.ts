import { getDb } from '@/lib/db'
import { OAuthClientInputError } from '@/lib/oauth2/client-uris'
import { getOAuth2ClientByClientId, type OAuth2ClientRow } from '@/lib/oauth2/store'
import { activeGrant } from '@/lib/role-expiry'
import { tenantArchivedBlocksOAuthIssuance } from '@/lib/tenant-lifecycle'

export const OAUTH_ACCESS_POLICIES = ['anyone', 'tenant_members', 'role_assigned'] as const
export type OAuthAccessPolicy = (typeof OAUTH_ACCESS_POLICIES)[number]

/** 解析提交的准入策略；省略时为 `anyone`，无法识别时拒绝，避免拼错后变成对所有人开放。 */
export function parseAccessPolicy(value: unknown): OAuthAccessPolicy {
  if (value == null) return 'anyone'
  const policy = OAUTH_ACCESS_POLICIES.find((p) => p === value)
  if (!policy) throw new OAuthClientInputError('登录范围无效')
  return policy
}

/**
 * 应用准入策略：`tenant_members` 只允许应用所属组织的成员登录；
 * `role_assigned` 只允许在本应用单独分配过角色的人登录，默认角色不算，与是否为组织成员无关。
 */
export async function userMayAccessClient(client: OAuth2ClientRow, userId: string): Promise<boolean> {
  if (client.accessPolicy === 'anyone') return true
  const r = await getDb().execute(client.accessPolicy === 'tenant_members' ? {
    sql: `SELECT 1 FROM "UserTenant" WHERE "userId" = ? AND "tenantId" = ?`,
    args: [userId, client.applicationTenantId],
  } : {
    sql: `SELECT 1 FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId"
          WHERE ur."userId" = ? AND r."applicationId" = ? AND ${activeGrant('ur')} LIMIT 1`,
    args: [userId, client.applicationId],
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
  if (!(await userMayAccessClient(client, userId))) return '当前账号不在该应用允许登录的范围内'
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
 * 没有在该应用单独分配角色的人按应用的默认角色计算；分配过任意角色后，默认角色不再叠加；到期的分配不算。
 * 应用停用的权限不返回。角色名可能被改名，下游应按 `role_codes` 判断。
 */
export async function getApplicationGrants(userId: string, applicationId: string): Promise<ApplicationGrants> {
  const r = await getDb().execute({
    sql: `SELECT r."name" AS "roles", r."code" AS "role_codes", p."code" AS "permissions"
          FROM "Role" r
          JOIN "Application" a ON a."id" = r."applicationId" AND a."tenantId" = r."tenantId"
          LEFT JOIN "RolePermission" rp ON rp."roleId" = r."id"
          LEFT JOIN "Permission" p ON p."id" = rp."permissionId" AND p."disabledAt" IS NULL
            AND p."featureId" IN (SELECT "id" FROM "Feature" WHERE "applicationId" = a."id")
          WHERE r."applicationId" = ? AND CASE
            WHEN EXISTS (SELECT 1 FROM "UserRole" ur JOIN "Role" x ON x."id" = ur."roleId"
              WHERE ur."userId" = ? AND x."applicationId" = r."applicationId" AND ${activeGrant('ur')})
            THEN EXISTS (SELECT 1 FROM "UserRole" ur WHERE ur."userId" = ? AND ur."roleId" = r."id" AND ${activeGrant('ur')})
            ELSE r."isDefault" = 1 END`,
    args: [applicationId, userId, userId],
  })
  const unique = (key: keyof ApplicationGrants) =>
    [...new Set(r.rows.flatMap((row) => (row[key] == null ? [] : [String(row[key])])))].sort()
  return { permissions: unique('permissions'), roles: unique('roles'), role_codes: unique('role_codes') }
}
