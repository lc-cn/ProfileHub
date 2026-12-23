import { createHash, randomBytes } from 'node:crypto'
import type { Transaction } from '@libsql/client'
import { boolFromSql, getDb, newId, nowIso } from '@/lib/db'
import { withWriteTx } from '@/lib/db-tx'
import {
  MFA_RATE_MAX_FAIL,
  MFA_RATE_WINDOW_SEC,
  rateLimitBucketStart,
} from '@/lib/mfa-rate-limit'
import { mfaRateLimitIpKey } from '@/lib/mfa-ip-hmac'

export type WebAuthnChallengeKind =
  | 'register_authenticated'
  | 'authenticate_login'
  | 'authenticate_mfa'
  | 'confirm_account'
  | 'mfa_totp_setup'

export async function getUserCredentialVersion(userId: string): Promise<number> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "credentialVersion" FROM "User" WHERE "id" = ?`,
    args: [userId],
  })
  const row = r.rows[0] as unknown as { credentialVersion?: number | bigint } | undefined
  if (!row) return 0
  const v = row.credentialVersion
  return typeof v === 'bigint' ? Number(v) : Number(v ?? 0)
}

/** 会话有效性判断所需的账号状态；账号不存在时返回 null。 */
export async function getSessionAccountState(
  userId: string
): Promise<{ active: boolean; isPlatformAdmin: boolean; credentialVersion: number } | null> {
  const r = await getDb().execute({
    sql: `SELECT "status","isPlatformAdmin","credentialVersion" FROM "User" WHERE "id" = ?`,
    args: [userId],
  })
  const row = r.rows[0]
  if (!row) return null
  return {
    active: boolFromSql(row.status),
    isPlatformAdmin: boolFromSql(row.isPlatformAdmin),
    credentialVersion: Number(row.credentialVersion ?? 0),
  }
}

export async function incrementUserCredentialVersion(userId: string): Promise<void> {
  const db = getDb()
  await db.execute({
    sql: `UPDATE "User" SET "credentialVersion" = "credentialVersion" + 1, "updatedAt" = ? WHERE "id" = ?`,
    args: [nowIso(), userId],
  })
}

export async function getUserMfaRow(userId: string): Promise<{
  mfaEnabled: boolean
  totpSecretEnc: string | null
  backupCodesSalt: string | null
} | null> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "mfaEnabled", "totpSecretEnc", "backupCodesSalt" FROM "UserMfaSecurity" WHERE "userId" = ?`,
    args: [userId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  return {
    mfaEnabled: boolFromSql(row.mfaEnabled),
    totpSecretEnc: row.totpSecretEnc == null ? null : String(row.totpSecretEnc),
    backupCodesSalt: row.backupCodesSalt == null ? null : String(row.backupCodesSalt),
  }
}

export async function upsertUserMfaRow(
  userId: string,
  patch: Partial<{ mfaEnabled: boolean; totpSecretEnc: string | null; backupCodesSalt: string | null }>
): Promise<void> {
  const db = getDb()
  const t = nowIso()
  const cur = await getUserMfaRow(userId)
  const mfaEnabled = patch.mfaEnabled ?? cur?.mfaEnabled ?? false
  const totpSecretEnc = patch.totpSecretEnc !== undefined ? patch.totpSecretEnc : cur?.totpSecretEnc ?? null
  const backupCodesSalt = patch.backupCodesSalt !== undefined ? patch.backupCodesSalt : cur?.backupCodesSalt ?? null
  await db.execute({
    sql: `INSERT INTO "UserMfaSecurity" ("userId","mfaEnabled","totpSecretEnc","backupCodesSalt","createdAt","updatedAt")
          VALUES (?,?,?,?,?,?)
          ON CONFLICT("userId") DO UPDATE SET
            "mfaEnabled" = excluded."mfaEnabled",
            "totpSecretEnc" = excluded."totpSecretEnc",
            "backupCodesSalt" = excluded."backupCodesSalt",
            "updatedAt" = excluded."updatedAt"`,
    args: [userId, mfaEnabled ? 1 : 0, totpSecretEnc, backupCodesSalt, t, t],
  })
}

export async function deleteUserMfaData(userId: string): Promise<void> {
  const db = getDb()
  await db.execute({ sql: `DELETE FROM "UserBackupCode" WHERE "userId" = ?`, args: [userId] })
  await db.execute({ sql: `DELETE FROM "UserMfaSecurity" WHERE "userId" = ?`, args: [userId] })
}

export async function listWebAuthnCredentials(userId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "id","credentialId","counter","transports","canLogin","canMfa","label","createdAt"
          FROM "WebAuthnCredential" WHERE "userId" = ? ORDER BY "createdAt" ASC`,
    args: [userId],
  })
  return (r.rows as unknown as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    credentialId: String(row.credentialId),
    counter: Number(row.counter ?? 0),
    transports: row.transports == null ? null : String(row.transports),
    canLogin: boolFromSql(row.canLogin),
    canMfa: boolFromSql(row.canMfa),
    label: row.label == null ? null : String(row.label),
    createdAt: String(row.createdAt),
  }))
}

export async function getWebAuthnCredentialByCredentialId(credentialId: string) {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT * FROM "WebAuthnCredential" WHERE "credentialId" = ? LIMIT 1`,
    args: [credentialId],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  return {
    id: String(row.id),
    userId: String(row.userId),
    credentialId: String(row.credentialId),
    publicKey: String(row.publicKey),
    counter: Number(row.counter ?? 0),
    transports: row.transports == null ? null : String(row.transports),
    canLogin: boolFromSql(row.canLogin),
    canMfa: boolFromSql(row.canMfa),
    requiresUserVerification: boolFromSql(row.requiresUserVerification),
    label: row.label == null ? null : String(row.label),
    createdAt: String(row.createdAt),
  }
}

/** 登记新的通行密钥。调用方须已确认注册时验证过指纹或 PIN，以后每次使用都会要求 */
export async function insertWebAuthnCredential(params: {
  userId: string
  credentialId: string
  publicKey: string
  counter: number
  transports: string | null
  canLogin: boolean
  canMfa: boolean
  label: string | null
}): Promise<string> {
  const db = getDb()
  const id = newId()
  await db.execute({
    sql: `INSERT INTO "WebAuthnCredential"
          ("id","userId","credentialId","publicKey","counter","transports","canLogin","canMfa","label","requiresUserVerification","userVerifiedAt","createdAt")
          VALUES (?,?,?,?,?,?,?,?,?,1,?,datetime('now'))`,
    args: [
      id,
      params.userId,
      params.credentialId,
      params.publicKey,
      params.counter,
      params.transports,
      params.canLogin ? 1 : 0,
      params.canMfa ? 1 : 0,
      params.label,
      nowIso(),
    ],
  })
  return id
}

/** 可单独用来登录的方式数量：密码、可登录的通行密钥、GitHub */
async function countLoginMethods(tx: Transaction, userId: string): Promise<number> {
  const r = await tx.execute({
    sql: `SELECT (SELECT COUNT(*) FROM "User" WHERE "id" = ?1 AND TRIM(COALESCE("password",'')) <> '')
            + (SELECT COUNT(*) FROM "WebAuthnCredential" WHERE "userId" = ?1 AND "canLogin" = 1)
            + (SELECT COUNT(*) FROM "Account" WHERE "userId" = ?1 AND "provider" = 'github') AS n`,
    args: [userId],
  })
  return Number(r.rows[0].n)
}

export type LoginMethodChange = 'ok' | 'not_found' | 'last_method'

export async function updateWebAuthnCredentialFlags(
  id: string,
  userId: string,
  patch: { canLogin?: boolean; canMfa?: boolean; label?: string | null }
): Promise<LoginMethodChange> {
  return withWriteTx(async (tx) => {
    const cur = (await tx.execute({
      sql: `SELECT "canLogin","canMfa","label" FROM "WebAuthnCredential" WHERE "id" = ? AND "userId" = ?`, args: [id, userId],
    })).rows[0]
    if (!cur) return 'not_found'
    if (patch.canLogin === false && boolFromSql(cur.canLogin) && (await countLoginMethods(tx, userId)) <= 1) return 'last_method'
    await tx.execute({
      sql: `UPDATE "WebAuthnCredential" SET "canLogin" = ?, "canMfa" = ?, "label" = ? WHERE "id" = ? AND "userId" = ?`,
      args: [
        (patch.canLogin ?? boolFromSql(cur.canLogin)) ? 1 : 0,
        (patch.canMfa ?? boolFromSql(cur.canMfa)) ? 1 : 0,
        patch.label === undefined ? cur.label : patch.label,
        id, userId,
      ],
    })
    return 'ok'
  })
}

/** 删除后至少要保留一种登录方式，否则本人再也进不来 */
export async function deleteWebAuthnCredential(id: string, userId: string): Promise<LoginMethodChange> {
  return withWriteTx(async (tx) => {
    const cur = (await tx.execute({
      sql: `SELECT "canLogin" FROM "WebAuthnCredential" WHERE "id" = ? AND "userId" = ?`, args: [id, userId],
    })).rows[0]
    if (!cur) return 'not_found'
    if (boolFromSql(cur.canLogin) && (await countLoginMethods(tx, userId)) <= 1) return 'last_method'
    await tx.execute({ sql: `DELETE FROM "WebAuthnCredential" WHERE "id" = ? AND "userId" = ?`, args: [id, userId] })
    return 'ok'
  })
}

export async function hasGithubLinked(userId: string): Promise<boolean> {
  const r = await getDb().execute({
    sql: `SELECT 1 FROM "Account" WHERE "userId" = ? AND "provider" = 'github'`, args: [userId],
  })
  return r.rows.length > 0
}

export async function unlinkGithub(userId: string): Promise<LoginMethodChange> {
  return withWriteTx(async (tx) => {
    const { rows } = await tx.execute({
      sql: `SELECT 1 FROM "Account" WHERE "userId" = ? AND "provider" = 'github'`, args: [userId],
    })
    if (!rows.length) return 'not_found'
    if ((await countLoginMethods(tx, userId)) <= rows.length) return 'last_method'
    await tx.execute({ sql: `DELETE FROM "Account" WHERE "userId" = ? AND "provider" = 'github'`, args: [userId] })
    return 'ok'
  })
}

/** 记录一次成功的使用；`userVerified` 表示这次验证了指纹或 PIN */
export async function recordWebAuthnUse(credentialId: string, counter: number, userVerified: boolean): Promise<void> {
  const db = getDb()
  await db.execute({
    sql: `UPDATE "WebAuthnCredential" SET "counter" = ?, "userVerifiedAt" = COALESCE(?, "userVerifiedAt") WHERE "credentialId" = ?`,
    args: [counter, userVerified ? nowIso() : null, credentialId],
  })
}

export async function insertWebAuthnChallenge(params: {
  challenge: string
  userId: string | null
  kind: string
  email: string | null
  metadata: string | null
  expiresAtIso: string
}): Promise<string> {
  const db = getDb()
  const id = newId()
  await db.execute({
    sql: `INSERT INTO "WebAuthnChallenge" ("id","challenge","userId","kind","email","expiresAt","metadata","createdAt")
          VALUES (?,?,?,?,?,?,?,datetime('now'))`,
    args: [
      id,
      params.challenge,
      params.userId,
      params.kind,
      params.email,
      params.expiresAtIso,
      params.metadata,
    ],
  })
  return id
}

export async function consumeWebAuthnChallenge(
  id: string,
  expectedKind: string
): Promise<{ challenge: string; userId: string | null; email: string | null; metadata: string | null } | null> {
  const db = getDb()
  const r = await db.execute({
    sql: `SELECT "id","challenge","userId","kind","email","metadata","expiresAt" FROM "WebAuthnChallenge" WHERE "id" = ?`,
    args: [id],
  })
  const row = r.rows[0] as unknown as Record<string, unknown> | undefined
  if (!row) return null
  if (String(row.kind) !== expectedKind) return null
  const exp = new Date(String(row.expiresAt)).getTime()
  if (!Number.isFinite(exp) || exp < Date.now()) {
    await db.execute({ sql: `DELETE FROM "WebAuthnChallenge" WHERE "id" = ?`, args: [id] })
    return null
  }
  const taken = await db.execute({ sql: `DELETE FROM "WebAuthnChallenge" WHERE "id" = ?`, args: [id] })
  if (!taken.rowsAffected) return null
  return {
    challenge: String(row.challenge),
    userId: row.userId == null ? null : String(row.userId),
    email: row.email == null ? null : String(row.email),
    metadata: row.metadata == null ? null : String(row.metadata),
  }
}

export async function pruneExpiredWebAuthnChallenges(): Promise<void> {
  const db = getDb()
  await db.execute({
    sql: `DELETE FROM "WebAuthnChallenge" WHERE datetime("expiresAt") < datetime('now')`,
    args: [],
  })
}

export async function replaceUserBackupCodes(userId: string, codeHashes: string[], salt: string): Promise<void> {
  const db = getDb()
  await db.execute({ sql: `DELETE FROM "UserBackupCode" WHERE "userId" = ?`, args: [userId] })
  for (const h of codeHashes) {
    const id = newId()
    await db.execute({
      sql: `INSERT INTO "UserBackupCode" ("id","userId","codeHash","createdAt") VALUES (?,?,?,datetime('now'))`,
      args: [id, userId, h],
    })
  }
  await upsertUserMfaRow(userId, { backupCodesSalt: salt })
}

export async function tryConsumeBackupCode(userId: string, codeHash: string): Promise<boolean> {
  const r = await getDb().execute({
    sql: `UPDATE "UserBackupCode" SET "usedAt" = datetime('now') WHERE "userId" = ? AND "codeHash" = ? AND "usedAt" IS NULL`,
    args: [userId, codeHash],
  })
  return r.rowsAffected > 0
}

/**
 * 占用一次动态码验证机会。先计数再验证，并发请求也无法超出上限；
 * 按用户计数，不依赖可伪造的 IP 或可保留的 Cookie。返回 false 表示已锁定到当前窗口结束。
 */
export async function reserveTotpAttempt(userId: string, nowSec: number): Promise<boolean> {
  const r = await getDb().execute({
    sql: `INSERT INTO "RateLimitBucket" ("bucketKey","windowStart","count") VALUES (?,?,1)
          ON CONFLICT("bucketKey","windowStart") DO UPDATE SET "count" = "count" + 1 RETURNING "count"`,
    args: [`mfa:user:${userId}`, rateLimitBucketStart(nowSec, MFA_RATE_WINDOW_SEC)],
  })
  return Number(r.rows[0]?.count ?? 0) <= MFA_RATE_MAX_FAIL
}

/** 通过两步验证后调用：清零失败次数，并取消还没使用的恢复申请 */
export async function onMfaPassed(userId: string): Promise<void> {
  await getDb().batch([
    { sql: `DELETE FROM "RateLimitBucket" WHERE "bucketKey" = ?`, args: [`mfa:user:${userId}`] },
    { sql: `DELETE FROM "MfaRecoveryToken" WHERE "userId" = ?`, args: [userId] },
  ], 'write')
}

/** 登记已使用的 TOTP 时间步；同一验证码第二次使用时返回 false。 */
export async function claimTotpStep(userId: string, step: number): Promise<boolean> {
  const r = await getDb().execute({
    sql: `INSERT OR IGNORE INTO "RateLimitBucket" ("bucketKey","windowStart","count") VALUES (?,?,1)`,
    args: [`totp:${userId}`, step * 30],
  })
  return r.rowsAffected === 1
}

export async function mfaFailIncrementAndCheckRevoke(params: {
  clientIp: string
  nowSec: number
}): Promise<{ revoke: boolean }> {
  const db = getDb()
  const w = rateLimitBucketStart(params.nowSec, MFA_RATE_WINDOW_SEC)
  const ipKey = mfaRateLimitIpKey(params.clientIp)

  async function bump(key: string): Promise<number> {
    await db.execute({
      sql: `INSERT INTO "RateLimitBucket" ("bucketKey","windowStart","count") VALUES (?,?,1)
            ON CONFLICT("bucketKey","windowStart") DO UPDATE SET "count" = "count" + 1`,
      args: [key, w],
    })
    const r = await db.execute({
      sql: `SELECT "count" FROM "RateLimitBucket" WHERE "bucketKey" = ? AND "windowStart" = ?`,
      args: [key, w],
    })
    const row = r.rows[0] as unknown as { count?: number | bigint } | undefined
    const c = row?.count
    return typeof c === 'bigint' ? Number(c) : Number(c ?? 0)
  }

  return { revoke: (await bump(ipKey)) >= MFA_RATE_MAX_FAIL }
}

export function newRecoveryPlainToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashRecoveryToken(plain: string): string {
  return createHash('sha256').update(plain, 'utf8').digest('hex')
}

/** 没有密码，或密码是通过邮件重设的，就只证明了邮箱属于本人。恢复链接要等这么久才能用，让本人有时间取消 */
export const MFA_RECOVERY_WAIT_HOURS = 72
const OWN_PASSWORD = `TRIM(COALESCE("password",'')) <> '' AND "passwordFromEmail" = 0`
const NO_WAIT = `EXISTS (SELECT 1 FROM "User" WHERE "id" = "MfaRecoveryToken"."userId" AND ${OWN_PASSWORD})`

const UNUSED_RECOVERY = `"userId" = ? AND "usedAt" IS NULL AND datetime("expiresAt") >= datetime('now')`

/**
 * 现在申请的恢复链接何时可用。`wait` 为真时要过等待期，此后 48 小时内有效；
 * 已有还没使用的申请时沿用原来的计时。
 */
export async function mfaRecoveryWindow(userId: string, db: Pick<Transaction, 'execute'> = getDb()) {
  const wait = !(await db.execute({ sql: `SELECT 1 FROM "User" WHERE "id" = ? AND ${OWN_PASSWORD}`, args: [userId] })).rows.length
  const pending = wait ? (await db.execute({
    sql: `SELECT "createdAt" FROM "MfaRecoveryToken" WHERE ${UNUSED_RECOVERY} ORDER BY "createdAt" LIMIT 1`, args: [userId],
  })).rows[0] : undefined
  const created = pending ? new Date(String(pending.createdAt)) : new Date()
  const from = wait ? new Date(created.getTime() + MFA_RECOVERY_WAIT_HOURS * 3600_000) : created
  return { wait, created, from, until: new Date(from.getTime() + (wait ? 48 : 1) * 3600_000) }
}

/**
 * 登记恢复链接，之前的链接作废。须在邮件发出之后调用，没有发出的申请不开始计时。
 * `user` 是确认身份时读到的账号；此后密码或邮箱变了、账号被停用时不登记，返回 false。
 */
export async function insertMfaRecoveryToken(
  user: { id: string; email: string; password: string | null },
  tokenHash: string
): Promise<boolean> {
  const userId = user.id
  return withWriteTx(async (tx) => {
    const same = await tx.execute({
      sql: `SELECT 1 FROM "User" WHERE "id" = ? AND "password" IS ? AND "email" = ? AND "status" = 1`,
      args: [userId, user.password, user.email],
    })
    if (!same.rows.length) return false
    // 发邮件期间本人可能已取消原来的申请，因此重新计算
    const { created, until } = await mfaRecoveryWindow(userId, tx)
    await tx.execute({ sql: `DELETE FROM "MfaRecoveryToken" WHERE "userId" = ?`, args: [userId] })
    await tx.execute({
      sql: `INSERT INTO "MfaRecoveryToken" ("id","userId","tokenHash","expiresAt","createdAt") VALUES (?,?,?,?,?)`,
      args: [newId(), userId, tokenHash, until.toISOString(), created.toISOString()],
    })
    return true
  })
}

/** 还没使用的恢复申请何时可用；没有则返回 null */
export async function pendingMfaRecovery(userId: string): Promise<{ availableAt: string } | null> {
  const row = (await getDb().execute({
    sql: `SELECT "createdAt", ${NO_WAIT} AS "immediate" FROM "MfaRecoveryToken" WHERE ${UNUSED_RECOVERY} LIMIT 1`, args: [userId],
  })).rows[0]
  if (!row) return null
  const wait = boolFromSql(row.immediate) ? 0 : MFA_RECOVERY_WAIT_HOURS
  return { availableAt: new Date(new Date(String(row.createdAt)).getTime() + wait * 3600_000).toISOString() }
}

export async function cancelMfaRecovery(userId: string): Promise<boolean> {
  const r = await getDb().execute({ sql: `DELETE FROM "MfaRecoveryToken" WHERE ${UNUSED_RECOVERY}`, args: [userId] })
  return r.rowsAffected > 0
}

/** 取出并作废恢复链接。`waiting` 表示还在等待期，链接保持不变 */
export async function consumeMfaRecoveryToken(tokenHash: string): Promise<{ userId: string } | 'waiting' | null> {
  const db = getDb()
  const usable = `"tokenHash" = ? AND "usedAt" IS NULL AND datetime("expiresAt") >= datetime('now')`
  const used = await db.execute({
    sql: `UPDATE "MfaRecoveryToken" SET "usedAt" = datetime('now') WHERE ${usable}
            AND (${NO_WAIT} OR datetime("createdAt") <= datetime('now', '-${MFA_RECOVERY_WAIT_HOURS} hours'))
          RETURNING "userId"`,
    args: [tokenHash],
  })
  if (used.rows[0]) return { userId: String(used.rows[0].userId) }
  const left = await db.execute({ sql: `SELECT 1 FROM "MfaRecoveryToken" WHERE ${usable}`, args: [tokenHash] })
  return left.rows.length ? 'waiting' : null
}

export async function insertSecurityAudit(userId: string | null, kind: string, meta: string | null): Promise<void> {
  const db = getDb()
  const id = newId()
  await db.execute({
    sql: `INSERT INTO "SecurityAuditEvent" ("id","userId","kind","meta","createdAt") VALUES (?,?,?,?,datetime('now'))`,
    args: [id, userId, kind, meta],
  })
}

export async function nuclearMfaRecoveryForUser(userId: string): Promise<void> {
  await withWriteTx(async (tx) => {
    // 既没有密码也没有 GitHub 的账号只能靠通行密钥登录：保留可登录的密钥，只取消其两步验证用途
    const { rows } = await tx.execute({
      sql: `SELECT 1 FROM "User" WHERE "id" = ?1 AND (TRIM(COALESCE("password",'')) <> ''
              OR EXISTS (SELECT 1 FROM "Account" WHERE "userId" = ?1 AND "provider" = 'github'))`,
      args: [userId],
    })
    if (rows.length) {
      await tx.execute({ sql: `DELETE FROM "WebAuthnCredential" WHERE "userId" = ?`, args: [userId] })
    } else {
      await tx.execute({ sql: `DELETE FROM "WebAuthnCredential" WHERE "userId" = ? AND "canLogin" = 0`, args: [userId] })
      await tx.execute({ sql: `UPDATE "WebAuthnCredential" SET "canMfa" = 0 WHERE "userId" = ?`, args: [userId] })
    }
  })
  await deleteUserMfaData(userId)
  await incrementUserCredentialVersion(userId)
  const db = getDb()
  await db.execute({ sql: `DELETE FROM "Session" WHERE "userId" = ?`, args: [userId] })
}
