import { listOwnerTransfersForMember } from '@/lib/data-access'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { getDb } from '@/lib/db'

/** 首页“需要处理”的事项数量 */
export async function dashboardAttention(tenantId: string, userId: string) {
  const db = getDb()
  const now = new Date().toISOString()
  const [apps, invitations, transfers] = await Promise.all([
    db.execute({
      sql: `SELECT COUNT(*) AS c FROM "Application" a
            WHERE a."tenantId" = ? AND a."code" <> ? AND NOT EXISTS (SELECT 1 FROM "OAuth2Client" o WHERE o."applicationId" = a."id")`,
      args: [tenantId, CONSOLE_APPLICATION_CODE],
    }),
    db.execute({
      sql: `SELECT COUNT(*) AS c FROM "Invitation" WHERE "tenantId" = ? AND "consumedAt" IS NULL AND "expiresAt" > ?`,
      args: [tenantId, now],
    }),
    listOwnerTransfersForMember(tenantId, userId, false),
  ])
  return {
    appsWithoutLogin: Number(apps.rows[0].c),
    pendingInvitations: Number(invitations.rows[0].c),
    ownerTransfer: transfers.some((request) => request.status === 'pending' && request.expiresAt > now),
  }
}
