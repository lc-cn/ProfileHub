import { createHmac } from 'node:crypto'
import { getDb } from '@/lib/db'
import { rateLimitBucketStart } from '@/lib/mfa-rate-limit'
import { getRateLimitPepperHex } from '@/lib/secrets-env'

const WINDOW_SEC = 600

/** 只统计失败次数的限流规则；`parts` 经 HMAC 后入库，不落明文邮箱或 IP。 */
export type FailureLimit = { name: string; parts: string[]; max: number }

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
