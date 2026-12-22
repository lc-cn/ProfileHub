import { listBrowserAccounts } from '@/lib/browser-accounts'
import { getDb, nowIso } from '@/lib/db'
import { withWriteTx } from '@/lib/db-tx'
import { tokenIssuanceDenied } from '@/lib/oauth2/client-access'
import { matchesLoginHint } from '@/lib/oauth2/reauth'
import { isPublicClient, scopesAllowed } from '@/lib/oauth2/store'
import type { AuthorizeValidated } from '@/lib/oauth2/validate-authorize'

const split = (scope: string) => [...new Set(scope.split(/\s+/).filter(Boolean))]

/** 记住用户同意应用读取的信息；分多次同意的会累加 */
export async function rememberConsent(userId: string, clientId: string, scope: string): Promise<void> {
  const now = nowIso()
  await getDb().batch(split(scope).map((item) => ({
    sql: `INSERT OR IGNORE INTO "OAuth2Consent" ("userId","clientId","scope","createdAt") VALUES (?,?,?,?)`,
    args: [userId, clientId, item, now],
  })), 'write')
}

/**
 * 能否不经同意页直接回到应用。任何一项不确定都返回 false，由用户在同意页确认：
 * 应用带了 `prompt` 或 `max_age`，指明的是别的账号，浏览器里不止登录了一个账号，
 * 请求了没同意过的信息，账号不能登录该应用，或是无法核实应用身份的公开客户端（RFC 8252 §8.6）。
 */
export async function maySkipConsent(
  sp: URLSearchParams, headers: Headers, { client, scope }: Pick<AuthorizeValidated, 'client' | 'scope'>, userId: string
): Promise<boolean> {
  if (sp.has('prompt') || sp.has('max_age') || isPublicClient(client)) return false
  const accounts = await listBrowserAccounts(headers)
  const [account] = accounts
  if (accounts.length !== 1 || !account.current || account.id !== userId) return false
  if (sp.has('login_hint') && !matchesLoginHint(sp, account)) return false
  const { rows } = await getDb().execute({
    sql: `SELECT "scope" FROM "OAuth2Consent" WHERE "userId" = ? AND "clientId" = ?`, args: [userId, client.clientId],
  })
  if (!rows.length || !scopesAllowed(scope, rows.map((row) => String(row.scope)).join(' '))) return false
  return (await tokenIssuanceDenied(client, userId)) === null
}

export type ConnectedApp = {
  clientId: string; name: string; logoUrl: string | null; clientUri: string | null; scopes: string[]
  /** 首次同意的时间；有记录之前就登录过的应用没有 */
  createdAt: string | null
}

/** 用户同意过、或仍持有该用户刷新令牌的应用，最近同意的在前 */
export async function listConnectedApps(userId: string): Promise<ConnectedApp[]> {
  const { rows } = await getDb().execute({
    sql: `SELECT c."clientId", a."name", c."logoUrl", c."clientUri",
            GROUP_CONCAT(g."scope", ' ') AS "scopes", MIN(g."createdAt") AS "createdAt"
          FROM (
            SELECT "clientId", "scope", "createdAt" FROM "OAuth2Consent" WHERE "userId" = ?1
            UNION ALL
            SELECT "clientId", "scope", NULL FROM "OAuth2RefreshToken"
            WHERE "userId" = ?1 AND "revokedAt" IS NULL AND "expiresAt" > ?2
          ) g
          JOIN "OAuth2Client" c ON c."clientId" = g."clientId"
          JOIN "Application" a ON a."id" = c."applicationId"
          GROUP BY c."clientId" ORDER BY MIN(g."createdAt") DESC`,
    args: [userId, nowIso()],
  })
  return rows.map((row) => ({
    clientId: String(row.clientId), name: String(row.name),
    logoUrl: row.logoUrl ? String(row.logoUrl) : null, clientUri: row.clientUri ? String(row.clientUri) : null,
    scopes: split(String(row.scopes)), createdAt: row.createdAt ? String(row.createdAt) : null,
  }))
}

/**
 * 撤销授权：忘记同意记录，并让尚未兑换的授权码和刷新令牌失效。没有可撤销的内容时返回 false。
 * 保留 `OAuth2Grant`：应用里仍有这个用户的数据，停用账号时还要通知它。
 */
export async function revokeConsent(userId: string, clientId: string): Promise<boolean> {
  return withWriteTx(async (tx) => {
    const args = [userId, clientId]
    const removed = await tx.execute({ sql: `DELETE FROM "OAuth2Consent" WHERE "userId" = ? AND "clientId" = ?`, args })
    const codes = await tx.execute({ sql: `DELETE FROM "OAuth2AuthorizationCode" WHERE "userId" = ? AND "clientId" = ?`, args })
    const now = nowIso()
    const tokens = await tx.execute({
      sql: `UPDATE "OAuth2RefreshToken" SET "revokedAt" = ? WHERE "userId" = ? AND "clientId" = ? AND "revokedAt" IS NULL AND "expiresAt" > ?`,
      args: [now, ...args, now],
    })
    return removed.rowsAffected + codes.rowsAffected + tokens.rowsAffected > 0
  })
}
