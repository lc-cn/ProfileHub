import type { Transaction } from '@libsql/client'
import { getDb, newId } from '@/lib/db'
import { signLogoutToken, type LogoutReason } from '@/lib/oauth2/jwt-as'
import { runAfter } from '@/lib/run-after'

const nowSec = () => Math.floor(Date.now() / 1000)

/** 各次失败后的等待秒数，最后一档重复使用，直到超过总时长 */
const BACKOFF = [10, 30, 300, 1800, 7200, 21_600, 43_200]
const GIVE_UP_AFTER = 72 * 3600
const LEASE = 60
const TIMEOUT_MS = 5000
const BATCH = 20

/** 与账号变更写在同一事务：变更生效则通知一定会发出。 */
export async function enqueueLogoutNotices(tx: Transaction, userId: string, reason: LogoutReason): Promise<void> {
  const { rows } = await tx.execute({
    sql: `SELECT c."clientId" FROM "OAuth2Client" c JOIN "OAuth2Grant" g ON g."clientId" = c."clientId"
          WHERE g."userId" = ? AND c."backchannelLogoutUri" IS NOT NULL`,
    args: [userId],
  })
  const now = nowSec()
  for (const row of rows) {
    await tx.execute({
      sql: `INSERT INTO "LogoutNotice" ("id","clientId","sub","reason","toe","nextAttemptAt") VALUES (?,?,?,?,?,?)`,
      args: [newId(), String(row.clientId), userId, reason, now, now],
    })
  }
}

/** 重新启用后，还没送达的停用通知不再发送 */
export async function cancelDisabledNotices(tx: Transaction, userId: string): Promise<void> {
  await tx.execute({ sql: `DELETE FROM "LogoutNotice" WHERE "sub" = ? AND "reason" = 'disabled'`, args: [userId] })
}

async function post(uri: string, token: string): Promise<void> {
  const res = await fetch(uri, {
    method: 'POST',
    headers: { 'User-Agent': 'ProfileHub' },
    body: new URLSearchParams({ logout_token: token }),
    // 不跟随跳转：通知只发给登记的地址
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  await res.body?.cancel()
  if (res.status !== 200 && res.status !== 204) throw new Error(`HTTP ${res.status}`)
}

/** 返回 false 表示失败且稍后会重试 */
async function deliver(notice: Record<string, unknown>): Promise<boolean> {
  const db = getDb()
  const id = String(notice.id)
  const drop = () => db.execute({ sql: `DELETE FROM "LogoutNotice" WHERE "id" = ?`, args: [id] })
  const clientId = String(notice.clientId)
  const client = await db.execute({
    sql: `SELECT "backchannelLogoutUri" AS uri FROM "OAuth2Client" WHERE "clientId" = ?`, args: [clientId],
  })
  const uri = client.rows[0]?.uri
  if (!uri) {
    await drop()
    return true
  }
  const toe = Number(notice.toe)
  try {
    await post(String(uri), await signLogoutToken({
      jti: id, sub: String(notice.sub), aud: clientId, toe, reason: notice.reason as LogoutReason,
    }))
    await drop()
    return true
  } catch (e) {
    const attempts = Number(notice.attempts)
    const next = nowSec() + BACKOFF[Math.min(attempts, BACKOFF.length) - 1]
    if (next > toe + GIVE_UP_AFTER) {
      console.error('[logout-notice] 超过重试时限，已放弃', { clientId, attempts }, e)
      await drop()
      return true
    }
    console.warn('[logout-notice] 发送失败，稍后重试', { clientId, attempts, reason: e instanceof Error ? e.message : '' })
    await db.execute({ sql: `UPDATE "LogoutNotice" SET "nextAttemptAt" = ? WHERE "id" = ?`, args: [next, id] })
    return false
  }
}

export type DeliveryResult = { sent: number; retry: number }

/** 发送到期的通知。先占用再发送，多个实例同时运行也不会重复发送同一条。 */
export async function deliverDueNotices(): Promise<DeliveryResult> {
  const now = nowSec()
  // 多数时候没有待发通知，先只读检查，避免每次都占用写锁
  const due = await getDb().execute({ sql: `SELECT 1 FROM "LogoutNotice" WHERE "nextAttemptAt" <= ? LIMIT 1`, args: [now] })
  if (!due.rows.length) return { sent: 0, retry: 0 }
  const { rows } = await getDb().execute({
    sql: `UPDATE "LogoutNotice" SET "attempts" = "attempts" + 1, "nextAttemptAt" = ?
          WHERE "id" IN (SELECT "id" FROM "LogoutNotice" WHERE "nextAttemptAt" <= ? ORDER BY "nextAttemptAt" LIMIT ?)
          RETURNING *`,
    args: [now + LEASE, now, BATCH],
  })
  const results = await Promise.all(rows.map((row) => deliver(row as unknown as Record<string, unknown>)))
  const sent = results.filter(Boolean).length
  return { sent, retry: results.length - sent }
}

async function deliverSafely(): Promise<DeliveryResult> {
  try {
    return await deliverDueNotices()
  } catch (e) {
    console.error('[logout-notice]', e)
    return { sent: 0, retry: 0 }
  }
}

/** 账号变更后立即发送；失败的在随后一分钟内再试两次，其余交给后续请求和每日任务。 */
export function sendNoticesNow(): void {
  runAfter(async () => {
    if (!(await deliverSafely()).retry) return
    for (const wait of BACKOFF.slice(0, 2)) {
      await new Promise((resolve) => setTimeout(resolve, (wait + 1) * 1000))
      if (!(await deliverSafely()).retry) return
    }
  })
}

/** 借正常请求顺带补发到期的通知，不必依赖高频定时任务 */
export function retryNoticesInBackground(): void {
  runAfter(deliverSafely)
}
