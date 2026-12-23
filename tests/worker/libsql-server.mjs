/** 测试用的 LibSQL HTTP 服务（Hrana v2 JSON），用 node:sqlite 实现，只覆盖本项目用到的部分。 */
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

const decode = (v) => {
  if (v.type === 'null') return null
  if (v.type === 'integer') return BigInt(v.value)
  return v.type === 'blob' ? Buffer.from(v.base64, 'base64') : v.value
}
const encode = (v) => {
  if (v === null) return { type: 'null' }
  if (typeof v === 'bigint') return { type: 'integer', value: String(v) }
  if (typeof v === 'number') return { type: 'float', value: v }
  return typeof v === 'string' ? { type: 'text', value: v } : { type: 'blob', base64: Buffer.from(v).toString('base64') }
}
const failure = (e) => ({ message: `SQLite error: ${e.message}`, code: e.message.includes('UNIQUE') ? 'SQLITE_CONSTRAINT' : 'SQLITE_ERROR' })

async function execute(stream, stmt) {
  const sql = stmt.sql ?? stream.sqls.get(stmt.sql_id)
  for (let attempt = 0; ; attempt++) {
    try {
      const prepared = stream.db.prepare(sql)
      prepared.setReadBigInts(true)
      const args = (stmt.args ?? []).map(decode)
      const names = prepared.columns().map((c) => c.name)
      const rows = names.length ? prepared.all(...args) : (prepared.run(...args), [])
      const { changes, id } = stream.db.prepare('SELECT changes() AS changes, last_insert_rowid() AS id').get()
      return {
        cols: names.map((name) => ({ name })),
        rows: rows.map((row) => names.map((name) => encode(row[name]))),
        affected_row_count: /^\s*(insert|update|delete)/i.test(sql) ? Number(changes) : 0,
        last_insert_rowid: String(id),
      }
    } catch (e) {
      // 另一个连接持有写锁：让出事件循环，等它提交
      if (!/locked|busy/i.test(e.message) || attempt > 500) throw e
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
}

function holds(condition, results, errors, db) {
  switch (condition?.type) {
    case undefined: return true
    case 'ok': return !!results[condition.step]
    case 'error': return !!errors[condition.step]
    case 'not': return !holds(condition.cond, results, errors, db)
    case 'and': return condition.conds.every((c) => holds(c, results, errors, db))
    case 'or': return condition.conds.some((c) => holds(c, results, errors, db))
    case 'is_autocommit': return !db.isTransaction
    default: throw new Error(`不支持的条件 ${condition.type}`)
  }
}

async function handle(stream, request) {
  switch (request.type) {
    case 'execute': return { result: await execute(stream, request.stmt) }
    case 'sequence': stream.db.exec(request.sql ?? stream.sqls.get(request.sql_id)); return {}
    case 'store_sql': stream.sqls.set(request.sql_id, request.sql); return {}
    case 'close_sql': stream.sqls.delete(request.sql_id); return {}
    case 'close': return {}
    case 'batch': {
      const results = []
      const errors = []
      for (const [i, step] of request.batch.steps.entries()) {
        results[i] = errors[i] = null
        if (!holds(step.condition, results, errors, stream.db)) continue
        try { results[i] = await execute(stream, step.stmt) } catch (e) { errors[i] = failure(e) }
      }
      return { result: { step_results: results, step_errors: errors } }
    }
    default: throw new Error(`不支持的请求 ${request.type}`)
  }
}

export function startLibsqlServer(file) {
  const streams = new Map()
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url !== '/v2/pipeline') return res.writeHead(404).end()
    const { baton, requests } = JSON.parse(body)
    let stream = streams.get(baton)
    if (baton && !stream) return res.writeHead(400).end()
    streams.delete(baton)
    if (!stream) {
      stream = { db: new DatabaseSync(file), sqls: new Map() }
      stream.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON')
    }
    const results = []
    for (const request of requests) {
      try {
        results.push({ type: 'ok', response: { type: request.type, ...(await handle(stream, request)) } })
      } catch (e) {
        results.push({ type: 'error', error: failure(e) })
      }
    }
    let next = null
    if (requests.some((r) => r.type === 'close')) stream.db.close()
    else streams.set(next = randomUUID(), stream)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ baton: next, base_url: null, results }))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}
