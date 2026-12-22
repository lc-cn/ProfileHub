/**
 * 为已有组织补齐控制台权限目录与管理员角色，并授予组织 owner（幂等）。
 * 早于该功能创建的组织，owner 没有任何控制台权限，运行一次即可修复。
 *
 * 用法：pnpm run tenants:bootstrap            预览将处理的组织
 *       pnpm run tenants:bootstrap --apply    实际写入
 */
import './dotenv-config.mjs'
import { createClient } from '@libsql/client'
import { bootstrapConsoleForTenant, CONSOLE_APPLICATION_CODE } from '../src/lib/console-bootstrap.ts'

const url = process.env.DATABASE_URL?.trim()
if (!url?.startsWith('libsql:')) {
  console.error('需要 DATABASE_URL 为 LibSQL（libsql://...）')
  process.exit(1)
}
const apply = process.argv.includes('--apply')
const db = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN })
try {
  // 只处理还没有控制台应用的组织，不改动已自行调整过权限的组织
  const { rows } = await db.execute({
    sql: `SELECT t."id", t."name", ut."userId" FROM "Tenant" t
          JOIN "UserTenant" ut ON ut."tenantId" = t."id" AND ut."tenantRole" = 'owner'
          WHERE NOT EXISTS (SELECT 1 FROM "Application" a WHERE a."tenantId" = t."id" AND a."code" = ?)`,
    args: [CONSOLE_APPLICATION_CODE],
  })
  for (const row of rows) {
    if (apply) {
      const tx = await db.transaction('write')
      try {
        await bootstrapConsoleForTenant(tx, String(row.id), String(row.userId))
        await tx.commit()
      } finally {
        tx.close()
      }
    }
    console.log(`${apply ? '已补齐' : '待补齐'}：${row.name}（${row.id}）`)
  }
  console.log(`共 ${rows.length} 个组织${apply ? '' : '；加 --apply 执行写入'}`)
} finally {
  db.close()
}
