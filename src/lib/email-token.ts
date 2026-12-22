import { createHash, randomBytes } from 'node:crypto'
import type { Transaction } from '@libsql/client'
import { getDb } from '@/lib/db'

export const EMAIL_TOKEN_MINUTES = 30

type Purpose = 'register' | 'verify_email' | 'reset_password'
type TokenData = { email: string; userId: string | null; callbackUrl: string | null }

const hash = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')
const nowSec = () => Math.floor(Date.now() / 1000)

/** 生成邮件链接用的一次性凭据；数据库只存哈希 */
export async function createEmailToken(purpose: Purpose, data: TokenData): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  const now = nowSec()
  await getDb().batch([
    { sql: `DELETE FROM "EmailToken" WHERE "expiresAt" < ?`, args: [now] },
    {
      sql: `INSERT INTO "EmailToken" ("tokenHash","purpose","email","userId","callbackUrl","expiresAt") VALUES (?,?,?,?,?,?)`,
      args: [hash(token), purpose, data.email, data.userId, data.callbackUrl, now + EMAIL_TOKEN_MINUTES * 60],
    },
  ], 'write')
  return token
}

/** 取出并作废；同一链接并发提交时只有一次成功。`userId` 不符时不作废。 */
export async function consumeEmailToken(purpose: Purpose, token: string, userId: string | null = null): Promise<TokenData | null> {
  const r = await getDb().execute({
    sql: `DELETE FROM "EmailToken" WHERE "tokenHash" = ? AND "purpose" = ? AND "expiresAt" >= ? AND "userId" IS ?
          RETURNING "email","userId","callbackUrl"`,
    args: [hash(token), purpose, nowSec(), userId],
  })
  const row = r.rows[0]
  if (!row) return null
  return {
    email: String(row.email),
    userId: row.userId == null ? null : String(row.userId),
    callbackUrl: row.callbackUrl == null ? null : String(row.callbackUrl),
  }
}

/** 查看注册链接对应的邮箱，不作废链接 */
export async function readRegisterEmail(token: string): Promise<string | null> {
  const r = await getDb().execute({
    sql: `SELECT "email" FROM "EmailToken" WHERE "tokenHash" = ? AND "purpose" = 'register' AND "expiresAt" >= ?`,
    args: [hash(token), nowSec()],
  })
  return r.rows[0] ? String(r.rows[0].email) : null
}

/** 重设链接仍可用的条件：账号未停用，且申请后没有换过邮箱 */
const USABLE_RESET = `"tokenHash" = ? AND "purpose" = 'reset_password' AND "expiresAt" >= ? AND EXISTS (
  SELECT 1 FROM "User" u WHERE u."id" = "EmailToken"."userId" AND u."status" = 1 AND LOWER(u."email") = LOWER("EmailToken"."email"))`

type ResetLink = { userId: string; email: string; callbackUrl: string | null; mfaRequired: boolean }

/** 查看仍可用的重设链接，不作废。`mfaRequired` 表示账号开启了两步验证 */
export async function readResetToken(token: string, db: Pick<Transaction, 'execute'> = getDb()): Promise<ResetLink | null> {
  const r = await db.execute({
    sql: `SELECT "userId","email","callbackUrl",
            EXISTS (SELECT 1 FROM "UserMfaSecurity" m WHERE m."userId" = "EmailToken"."userId" AND m."mfaEnabled" = 1) AS "mfa"
          FROM "EmailToken" WHERE ${USABLE_RESET}`,
    args: [hash(token), nowSec()],
  })
  const row = r.rows[0]
  return row ? {
    userId: String(row.userId),
    email: String(row.email),
    callbackUrl: row.callbackUrl == null ? null : String(row.callbackUrl),
    mfaRequired: Number(row.mfa) === 1,
  } : null
}
