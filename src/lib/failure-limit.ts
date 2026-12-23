import { createHmac } from 'node:crypto'
import { getDb } from '@/lib/db'
import { rateLimitBucketStart } from '@/lib/mfa-rate-limit'
import { getRateLimitPepperHex } from '@/lib/secrets-env'

const WINDOW_SEC = 600

/** 只统计失败次数的限流规则；`parts` 经 HMAC 后入库，不落明文邮箱或 IP。 */
export type FailureLimit = { name: string; parts: string[]; max: number }
/** 统计全部请求的限流规则，窗口可单独指定 */
export type RequestLimit = FailureLimit & { windowSec: number }

function bucketKey(limit: FailureLimit): string {
  const h = createHmac('sha256', Buffer.from(getRateLimitPepperHex(), 'hex'))
  h.update(JSON.stringify(limit.parts))
  return `fail:${limit.name}:${h.digest('hex')}`
}

const windowStart = () => rateLimitBucketStart(Math.floor(Date.now() / 1000), WINDOW_SEC)

/**
 * 密码校验共用的限流。IP 可能被伪造，因此另设一条不依赖 IP 的账号级上限；
 * 该上限较宽松，避免他人轻易把某个账号锁在门外。
 */
export function passwordFailureLimits(email: string, ip: string): FailureLimit[] {
  const account = email.trim().toLowerCase()
  return [
    { name: 'login', parts: [account, ip], max: 10 },
    { name: 'login-ip', parts: [ip], max: 100 },
    { name: 'login-account', parts: [account], max: 100 },
  ]
}

/** 超限时返回建议等待秒数，否则返回 null。限流存储不可用时放行，不影响正常登录。 */
export async function failureLimitExceeded(limits: FailureLimit[]): Promise<number | null> {
  try {
    const start = windowStart()
    const db = getDb()
    for (const limit of limits) {
      const r = await db.execute({
        sql: `SELECT "count" FROM "RateLimitBucket" WHERE "bucketKey" = ? AND "windowStart" = ?`,
        args: [bucketKey(limit), start],
      })
      if (Number(r.rows[0]?.count ?? 0) >= limit.max) {
        return Math.max(1, start + WINDOW_SEC - Math.floor(Date.now() / 1000))
      }
    }
  } catch (e) {
    console.error('[failure-limit] 读取失败，已放行', e)
  }
  return null
}

export async function recordFailure(limits: FailureLimit[]): Promise<void> {
  try {
    const start = windowStart()
    await getDb().batch([
      ...limits.map((limit) => ({
        sql: `INSERT INTO "RateLimitBucket" ("bucketKey","windowStart","count") VALUES (?,?,1)
              ON CONFLICT("bucketKey","windowStart") DO UPDATE SET "count" = "count" + 1`,
        args: [bucketKey(limit), start],
      })),
      { sql: `DELETE FROM "RateLimitBucket" WHERE "windowStart" < ?`, args: [start - 86_400] },
    ], 'write')
  } catch (e) {
    console.error('[failure-limit] 记录失败', e)
  }
}

/**
 * 占用一次请求名额，先计数再判断，并发请求也不能超限。
 * 按顺序检查，遇到超限立即停止：已被单个来源上限拦下的请求不会消耗后面的全站名额，
 * 因此 `limits` 须从最窄的来源排到全站总量。
 * 用于发邮件和创建账号：限流存储不可用时抛错，不放行。
 */
export async function reserveRequest(limits: RequestLimit[]): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000)
  for (const limit of limits) {
    const r = await getDb().execute({
      sql: `INSERT INTO "RateLimitBucket" ("bucketKey","windowStart","count") VALUES (?,?,1)
            ON CONFLICT("bucketKey","windowStart") DO UPDATE SET "count" = "count" + 1 RETURNING "count"`,
      args: [bucketKey(limit), rateLimitBucketStart(now, limit.windowSec)],
    })
    if (Number(r.rows[0].count) > limit.max) return false
  }
  return true
}

const DAY = 86_400

/**
 * 每个收件人和每个来源的发信上限，防止被用来骚扰他人；总量上限保护发信域名。
 * 各类邮件按收件人分别计数：他人反复用同一邮箱申请注册时，邮箱主人仍能恢复账号。
 */
export function mailLimits(email: string, ip: string, kind: 'verify' | 'recovery' | 'reset' = 'verify'): RequestLimit[] {
  const to = kind === 'verify' ? 'mail-to' : `mail-${kind}`
  return [
    { name: 'mail-ip', parts: [ip], max: 10, windowSec: WINDOW_SEC },
    { name: 'mail-ip-day', parts: [ip], max: 40, windowSec: DAY },
    { name: to, parts: [email.toLowerCase()], max: 3, windowSec: WINDOW_SEC },
    { name: `${to}-day`, parts: [email.toLowerCase()], max: 8, windowSec: DAY },
    { name: 'mail-all', parts: [], max: 100, windowSec: WINDOW_SEC },
  ]
}

/**
 * 移出成员的通知。按操作者而不是来源 IP 计数：批量移出时每个人都要收到，
 * 也不能用完同一网络里其他人申请重设密码的名额。
 */
export function removedMemberMailLimits(email: string, actorId: string): RequestLimit[] {
  const to = email.toLowerCase()
  return [
    { name: 'mail-removed-actor', parts: [actorId], max: 60, windowSec: WINDOW_SEC },
    { name: 'mail-removed-actor-day', parts: [actorId], max: 300, windowSec: DAY },
    { name: 'mail-removed', parts: [to], max: 3, windowSec: WINDOW_SEC },
    { name: 'mail-removed-day', parts: [to], max: 8, windowSec: DAY },
    { name: 'mail-all', parts: [], max: 100, windowSec: WINDOW_SEC },
  ]
}

export function newAccountLimits(ip: string): RequestLimit[] {
  return [
    { name: 'register-ip-day', parts: [ip], max: 20, windowSec: DAY },
    { name: 'register-all', parts: [], max: 100, windowSec: WINDOW_SEC },
  ]
}
