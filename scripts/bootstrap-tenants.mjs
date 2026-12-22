/**
 * 为已有组织补齐控制台权限目录与管理员角色，并授予组织 owner（幂等）。
 * 早于该功能创建的组织，owner 没有任何控制台权限，运行一次即可修复。
 * 部署时 `db:deploy` 已自动执行同样的步骤，本脚本用于单独预览或补跑。
 *
 * 用法：pnpm run tenants:bootstrap            预览将处理的组织
 *       pnpm run tenants:bootstrap --apply    实际写入
 */
import './dotenv-config.mjs'
import { createClient } from '@libsql/client'
import { bootstrapMissingConsoles } from '../src/lib/console-bootstrap.ts'

const url = process.env.DATABASE_URL?.trim()
if (!url?.startsWith('libsql:')) {
  console.error('需要 DATABASE_URL 为 LibSQL（libsql://...）')
  process.exit(1)
}
const apply = process.argv.includes('--apply')
const db = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN })
try {
  const tenants = await bootstrapMissingConsoles(db, { apply })
  for (const t of tenants) console.log(`${apply ? '已补齐' : '待补齐'}：${t.name}（${t.id}）`)
  console.log(`共 ${tenants.length} 个组织${apply ? '' : '；加 --apply 执行写入'}`)
} finally {
  db.close()
}
