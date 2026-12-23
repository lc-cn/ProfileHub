/**
 * 在 Cloudflare 的运行环境（workerd）里启动 `pnpm build:worker` 的产物，走一遍登录和 OIDC 授权码流程。
 * 单元测试跑在 Node 上，发现不了只在 Workers 上出现的问题：连接复用、事务、压缩后的代码、环境变量。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { startLibsqlServer } from './libsql-server.mjs'

const CONFIG = 'dist/server/wrangler.json'
if (!existsSync(CONFIG)) throw new Error('请先运行 pnpm build:worker')

// 配置里有路由时，wrangler dev 会把请求地址改成正式域名
const LOCAL_CONFIG = 'dist/server/wrangler.smoke.json'
await writeFile(LOCAL_CONFIG, JSON.stringify({ ...JSON.parse(readFileSync(CONFIG, 'utf8')), routes: undefined }))

const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
})
const hex = () => randomBytes(32).toString('hex')

const directory = await mkdtemp(join(tmpdir(), 'profilehub-worker-'))
const database = await startLibsqlServer(join(directory, 'test.db'))
const port = await freePort()
const base = `http://localhost:${port}`
const env = {
  DATABASE_URL: `libsql://127.0.0.1:${database.address().port}?tls=0`,
  DATABASE_AUTH_TOKEN: 'test',
  NEXTAUTH_URL: base,
  NEXTAUTH_SECRET: hex(),
  SECRETS_ENCRYPTION_KEY: hex(),
  RATE_LIMIT_PEPPER: hex(),
  OAUTH_RSA_PRIVATE_KEY_B64: Buffer.from(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
}

/** 数据库服务在本进程里，等待子进程时不能阻塞事件循环 */
const run = (...args) => new Promise((resolve, reject) => {
  spawn('node', ['--experimental-strip-types', ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'] })
    .on('exit', (code) => (code ? reject(new Error(`${args[0]} 退出码 ${code}`)) : resolve()))
})

let worker
let log = ''
try {
  await run('scripts/deploy-db.mjs')
  await run('scripts/seed.mjs')
  const envFile = join(directory, 'env')
  await writeFile(envFile, Object.entries(env).map(([k, v]) => `${k}="${v}"\n`).join(''))
  worker = spawn('node_modules/.bin/wrangler', ['dev', '--config', LOCAL_CONFIG, '--env-file', envFile, '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  })
  for (const stream of [worker.stdout, worker.stderr]) stream.on('data', (chunk) => { log += chunk })

  const cookies = new Map()
  const request = async (path, init = {}) => {
    const headers = new Headers(init.headers)
    if (cookies.size) headers.set('cookie', [...cookies].map((c) => c.join('=')).join('; '))
    const res = await fetch(new URL(path, base), { redirect: 'manual', ...init, headers })
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)
      if (value) cookies.set(name, value)
      else cookies.delete(name)
    }
    return res
  }

  const deadline = Date.now() + 60_000
  let health
  while (!health) {
    health = await request('/api/health').catch(() => null)
    if (!health && Date.now() > deadline) throw new Error('Worker 没有启动')
    if (!health) await new Promise((resolve) => setTimeout(resolve, 300))
  }
  assert.deepEqual([health.status, (await health.json()).checks], [200, { database: 'ok', oidc: 'ok', rateLimit: 'ok' }])

  const login = async (password, headers) => {
    const { csrfToken } = await (await request('/api/auth/csrf')).json()
    const res = await request('/api/auth/callback/credentials', {
      method: 'POST', headers: { 'X-Auth-Return-Redirect': '1', ...headers },
      body: new URLSearchParams({ csrfToken, email: 'admin@example.com', password }),
    })
    return (await res.json()).url
  }
  assert.match(await login('wrong'), /error=CredentialsSignin/)
  assert.equal(new URL(await login('admin123')).pathname, '/')
  const session = await (await request('/api/auth/session')).json()
  assert.equal(session.user.email, 'admin@example.com')
  for (const path of ['/', '/users', '/profile', '/docs']) assert.equal((await request(path)).status, 200, path)

  // 数据库写事务
  const created = await request('/api/users', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'U', email: 'u@example.com', password: 'password-1', status: true, roleIds: [] }),
  })
  assert.equal(created.status, 201)

  const redirectUri = 'http://localhost:5173/oauth/callback'
  const verifier = randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    response_type: 'code', client_id: 'rbac_demo_client', redirect_uri: redirectUri, scope: 'openid email', state: 's', nonce: 'n',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })
  assert.match((await request(`/oauth/authorize?${query}`)).headers.get('location'), /\/oauth\/consent\?/)
  const consent = await request('/api/oauth/consent', {
    method: 'POST', headers: { Origin: base }, body: new URLSearchParams([...query, ['action', 'approve'], ['account', session.user.id]]),
  })
  const code = new URL(consent.headers.get('location')).searchParams.get('code')
  const exchange = () => fetch(`${base}/oauth/token`, {
    method: 'POST', headers: { Authorization: `Basic ${btoa('rbac_demo_client:demo_secret_please_change')}` },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }),
  })
  // 同一个授权码并发兑换，只能成功一次
  const exchanges = await Promise.all(Array.from({ length: 4 }, exchange))
  assert.deepEqual(exchanges.map((r) => r.status).sort(), [200, 400, 400, 400])
  const tokens = await exchanges.find((r) => r.ok).json()
  const jwks = createLocalJWKSet(await (await fetch(`${base}/.well-known/jwks.json`)).json())
  const { payload } = await jwtVerify(tokens.id_token, jwks, { issuer: base, audience: 'rbac_demo_client' })
  assert.deepEqual([payload.sub, payload.nonce], [session.user.id, 'n'])

  // 并发请求不能互相等待对方的数据库连接
  const parallel = await Promise.all(Array.from({ length: 30 }, () => fetch(`${base}/api/health`, { signal: AbortSignal.timeout(20_000) })))
  assert.ok(parallel.every((r) => r.status === 200))

  // 每次换一个伪造的来源 IP，仍会触发限流
  let limited = false
  for (let i = 0; i < 12 && !limited; i++) limited = /too_many_attempts/.test(await login('wrong', { 'X-Forwarded-For': `198.51.100.${i}` }))
  assert.ok(limited, '伪造 X-Forwarded-For 绕过了登录限流')

  const scheduled = await fetch(`${base}/cdn-cgi/handler/scheduled`)
  assert.equal(scheduled.status, 200)
  console.log('Worker 冒烟测试通过')
} catch (e) {
  console.error(log.slice(-4000))
  throw e
} finally {
  if (worker?.pid) try { process.kill(-worker.pid) } catch { /* 已退出 */ }
  database.close()
  database.closeAllConnections()
  await rm(LOCAL_CONFIG, { force: true })
  await rm(directory, { recursive: true, force: true })
}
