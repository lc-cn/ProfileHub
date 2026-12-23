/**
 * 部署时更新数据库：执行尚未执行的迁移，并为旧组织补齐控制台权限。可重复运行，已完成的步骤会跳过。
 *
 * Vercel 在构建成功后自动运行（见 vercel.json），Cloudflare 在部署命令里运行（`pnpm deploy:worker`）。
 * 两边都只在生产环境执行，预览部署不会改动数据库；同时运行时后者等待前者完成。
 * 其他部署方式请在启动新版本前手动运行：pnpm run db:deploy
 */
import './dotenv-config.mjs'
import { readdir, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { bootstrapMissingConsoles } from '../src/lib/console-bootstrap.ts'

const SQL_DIR = new URL('../sql/', import.meta.url)
/** 更早的迁移在引入自动执行之前已手动完成，不再重放 */
const FIRST_AUTOMATED = 10

const splitStatements = (sql) => sql.split(';').map((s) => s.trim()).filter(Boolean)

async function pendingFiles() {
  const files = (await readdir(new URL('migrations/', SQL_DIR))).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort()
  return files.filter((f) => Number(f.slice(0, 3)) >= FIRST_AUTOMATED)
}

/** 010 可能已被手动执行过：列已存在的语句直接跳过，只补上缺少的部分 */
async function remainingStatements(tx, sql) {
  const statements = splitStatements(sql)
  const added = statements.map((s) => /ALTER TABLE "(\w+)" ADD COLUMN "(\w+)"/.exec(s))
  const { rows } = await tx.execute(`SELECT t."name" AS "table", c."name" AS "column"
    FROM sqlite_master t, pragma_table_info(t."name") c WHERE t."type" = 'table'`)
  const existing = new Set(rows.map((r) => `${r.table}.${r.column}`))
  return statements.filter((_, i) => !added[i] || !existing.has(`${added[i][1]}.${added[i][2]}`))
}

export async function deployDatabase(db, log = console.log) {
  const files = await pendingFiles()
  // 语句成批提交，减少往返，避免超出远程数据库的事务时限。
  // 所有判断都在写事务内完成，两次部署同时进行时后者会等待并看到前者的记录
  const tx = await db.transaction('write')
  try {
    await tx.execute(`CREATE TABLE IF NOT EXISTS "SchemaMigration" (
      "name" TEXT NOT NULL PRIMARY KEY, "appliedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
    const record = (name) => tx.execute({ sql: 'INSERT INTO "SchemaMigration" ("name") VALUES (?)', args: [name] })
    const userColumns = (await tx.execute(`SELECT "name" FROM pragma_table_info('User')`)).rows.map((r) => r.name)
    const applied = new Set((await tx.execute('SELECT "name" FROM "SchemaMigration"')).rows.map((r) => r.name))
    if (!userColumns.length) {
      await tx.batch(splitStatements(await readFile(new URL('schema.sql', SQL_DIR), 'utf8')))
      for (const file of files) if (!applied.has(file)) await record(file)
      log('空数据库，已按 schema.sql 建表')
    } else if (!userColumns.includes('credentialVersion')) {
      throw new Error('数据库早于迁移 009，请先按 sql/migrations/README.md 手动升级')
    } else {
      for (const file of files.filter((f) => !applied.has(f))) {
        const statements = await remainingStatements(tx, await readFile(new URL(`migrations/${file}`, SQL_DIR), 'utf8'))
        if (statements.length) await tx.batch(statements)
        await record(file)
        log(`已执行迁移 ${file}`)
      }
    }
    await tx.commit()
  } finally {
    tx.close()
  }

  const tenants = await bootstrapMissingConsoles(db, { apply: true })
  log(`数据库已是最新；本次为 ${tenants.length} 个组织补齐控制台权限`)

  const unlocked = await db.execute(`SELECT COUNT(*) AS n FROM "Tenant"
    WHERE ("suspendedAt" IS NOT NULL OR "archivedAt" IS NOT NULL) AND "platformLockedAt" IS NULL`)
  if (Number(unlocked.rows[0].n)) {
    log(`注意：有 ${unlocked.rows[0].n} 个暂停或归档的组织没有平台锁，负责人可自行解除，处理方法见 README`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { VERCEL, VERCEL_ENV, WORKERS_CI, WORKERS_CI_BRANCH } = process.env
  if ((VERCEL && VERCEL_ENV !== 'production') || (WORKERS_CI && WORKERS_CI_BRANCH !== 'main')) {
    console.log('非生产部署，跳过数据库更新')
  } else {
    const url = process.env.DATABASE_URL?.trim()
    if (!url?.startsWith('libsql:')) {
      console.error('需要 DATABASE_URL 为 LibSQL（libsql://...）')
      process.exit(1)
    }
    const db = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN })
    try {
      await deployDatabase(db)
    } finally {
      db.close()
    }
  }
}
