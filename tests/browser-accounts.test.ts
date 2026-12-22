import { test, before, after, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient, type Client, type InValue } from '@libsql/client'
import { NextRequest, NextResponse } from 'next/server'

const issuer = 'https://idp.example.test'
Object.assign(process.env, {
  NEXTAUTH_URL: issuer, OAUTH_ISSUER_URL: issuer, NEXTAUTH_SECRET: 'test-secret-32-characters-minimum-for-oauth',
  SECRETS_ENCRYPTION_KEY: 'a'.repeat(64), RATE_LIMIT_PEPPER: 'b'.repeat(64),
})
// auth() 只能在 Next 请求内读取 Cookie；这里只替换“当前是哪个账号在等待第二步”的读取
mock.module('../src/lib/mfa-session-gate.ts', { namedExports: { requireMfaPendingSession: async () => ({ ok: true, userId: 'bob' }) } })
const nextauth = await import('../src/app/api/auth/[...nextauth]/route.ts')
const list = await import('../src/app/api/auth/accounts/route.ts')
const switchTo = await import('../src/app/api/auth/accounts/switch/route.ts')
const signOut = await import('../src/app/api/auth/accounts/signout/route.ts')
const mfa = await import('../src/app/api/auth/mfa/verify/route.ts')
const lib = await import('../src/lib/browser-accounts.ts')
const { startSession } = await import('../src/lib/session-response.ts')
const { hashPassword } = await import('../src/lib/password.ts')
const { hashBackupCode, normalizeBackupCodeInput } = await import('../src/lib/mfa-backup-codes.ts')
const { proxy } = await import('../src/proxy.ts')

const SESSION = '__Secure-authjs.session-token'
const ACCOUNTS = '__Host-profilehub.accounts'
const globals = globalThis as unknown as { libsql?: Client }
const passwordHash = hashPassword('right-password')
let db: Client
let directory: string
const q = (sql: string, args: InValue[] = []) => db.execute({ sql, args })
const now = () => Math.floor(Date.now() / 1000)

/** 像浏览器一样保存 Cookie */
class Browser {
  cookies = new Map<string, string>()
  request(path: string, init: { method?: string; body?: string; type?: string } = {}) {
    return new NextRequest(`${issuer}${path}`, { method: init.method ?? 'GET', body: init.body,
      headers: { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(init.type ? { 'content-type': init.type } : {}) } })
  }
  keep<T extends Response>(res: T): T {
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0]
      const i = pair.indexOf('=')
      if (/max-age=0/i.test(line) || i === pair.length - 1) this.cookies.delete(pair.slice(0, i))
      else this.cookies.set(pair.slice(0, i), pair.slice(i + 1))
    }
    return res
  }
  async csrf(): Promise<string> {
    return (await this.keep(await nextauth.GET(this.request('/api/auth/csrf'))).json()).csrfToken
  }
  async form(path: string, values: Record<string, string>) {
    const body = new URLSearchParams({ csrfToken: await this.csrf(), ...values }).toString()
    return this.keep(await nextauth.POST(this.request(path, { method: 'POST', body, type: 'application/x-www-form-urlencoded' })))
  }
  password(id: string, password = 'right-password') {
    return this.form('/api/auth/callback/credentials', { email: `${id}@example.test`, password })
  }
  async json(route: { POST: (req: NextRequest) => Promise<Response> }, body: object) {
    const payload = JSON.stringify({ csrfToken: await this.csrf(), ...body })
    return this.keep(await route.POST(this.request('/api/auth/x', { method: 'POST', body: payload, type: 'application/json' })))
  }
  async session() {
    return (await nextauth.GET(this.request('/api/auth/session'))).json()
  }
  /** 列表中的账号，当前账号前加 * */
  async accounts(): Promise<string[]> {
    const { accounts } = await (await list.GET(this.request('/api/auth/accounts'))).json()
    return accounts.map((a: { id: string; current: boolean }) => (a.current ? '*' : '') + a.id)
  }
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'profilehub-accounts-'))
  db = createClient({ url: `file:${join(directory, 'test.db')}` }); globals.libsql = db
  await db.executeMultiple(await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8'))
  await q(`INSERT INTO "Tenant" (id,name,slug) VALUES ('t1','One','one'),('t2','Two','two')`)
})
beforeEach(async () => {
  for (const t of ['User', 'RateLimitBucket', 'UserTenant']) await q(`DELETE FROM "${t}"`)
  for (const id of ['alice', 'bob', 'carol']) await q('INSERT INTO "User" (id,name,email,password) VALUES (?,?,?,?)', [id, id, `${id}@example.test`, passwordHash])
})
after(async () => { mock.restoreAll(); db?.close(); delete globals.libsql; if (directory) await rm(directory, { recursive: true, force: true }) })

test('signing in to another account keeps the first one, and switching needs no new sign-in', async () => {
  const b = new Browser()
  await b.password('alice')
  assert.deepEqual(await b.accounts(), ['*alice'])
  assert.ok(!b.cookies.has(ACCOUNTS), '只有一个账号时不写账号列表')
  await b.password('bob')
  assert.deepEqual(await b.accounts(), ['*bob', 'alice'])
  assert.equal((await b.json(switchTo, { accountId: 'alice' })).status, 200)
  assert.equal((await b.session()).user.id, 'alice')
  assert.deepEqual(await b.accounts(), ['*alice', 'bob'])
  await b.password('bob', 'wrong')
  assert.deepEqual(await b.accounts(), ['*alice', 'bob'], '登录失败不影响已有账号')
  // 其他登录方式走同一处
  b.keep(await startSession(b.request('/x'), () => NextResponse.json({}), 'carol'))
  assert.deepEqual(await b.accounts(), ['*carol', 'alice', 'bob'])
  await b.password('alice')
  assert.deepEqual(await b.accounts(), ['*alice', 'carol', 'bob'], '同一账号不重复')
})

test('each account keeps its own sign-in time and organization', async () => {
  for (const t of ['t1', 't2']) await q('INSERT INTO "UserTenant" ("userId","tenantId","tenantRole","createdAt") VALUES (?,?,?,?)', ['alice', t, 'admin', t])
  const b = new Browser()
  const old = now() - 5000
  const res = NextResponse.json({})
  await lib.signInOnResponse(b.request('/x'), res, { sub: 'alice', credentialVersion: 0, authTime: old, currentTenantId: 't2' })
  b.keep(res)
  await b.password('bob')
  await b.json(switchTo, { accountId: 'alice' })
  const alice = await b.session()
  assert.deepEqual([alice.authTime, alice.currentTenantId, alice.tenantRole], [old, 't2', 'admin'])
  await b.json(switchTo, { accountId: 'bob' })
  const bob = await b.session()
  assert.ok(now() - bob.authTime < 60)
  assert.deepEqual([bob.currentTenantId, bob.tenantRole], [null, null])
  await q(`DELETE FROM "UserTenant" WHERE "tenantId" = 't2'`)
  await b.json(switchTo, { accountId: 'alice' })
  assert.equal((await b.session()).currentTenantId, 't1', '已被移出原来的组织')
})

test('changed passwords, disabled and deleted accounts cannot be switched to', async () => {
  for (const change of [
    `UPDATE "User" SET "credentialVersion" = "credentialVersion" + 1 WHERE id = 'alice'`,
    `UPDATE "User" SET "status" = 0 WHERE id = 'alice'`,
    `DELETE FROM "User" WHERE id = 'alice'`,
  ]) {
    const b = new Browser()
    await b.password('alice')
    await b.password('bob')
    await q(change)
    assert.deepEqual(await b.accounts(), ['*bob'], change)
    const res = await b.json(switchTo, { accountId: 'alice' })
    assert.deepEqual([res.status, (await res.json()).code], [409, 'signed_out'])
    assert.equal((await b.session()).user.id, 'bob')
    assert.ok(!b.cookies.has(ACCOUNTS), '失效的账号从列表移除')
    await q('UPDATE "User" SET "status" = 1, "credentialVersion" = 0')
  }
})

test('signing out of one account leaves the others and never switches by itself', async () => {
  const b = new Browser()
  for (const id of ['alice', 'bob', 'carol']) await b.password(id)
  await b.form('/api/auth/signout', { callbackUrl: '/login' })
  assert.equal(await b.session(), null)
  assert.deepEqual(await b.accounts(), ['bob', 'alice'])
  assert.equal((await b.json(switchTo, { accountId: 'carol' })).status, 409)
  await b.json(switchTo, { accountId: 'alice' })
  await b.json(signOut, { accountId: 'bob' })
  assert.deepEqual(await b.accounts(), ['*alice'])
  await b.password('bob')
  await b.json(signOut, { accountId: 'bob' })
  assert.equal(await b.session(), null)
  assert.deepEqual(await b.accounts(), ['alice'])
  await b.password('bob')
  await b.json(signOut, { all: true })
  assert.deepEqual([await b.session(), await b.accounts(), b.cookies.has(ACCOUNTS)], [null, [], false])
})

test('an account waiting for its second step is not signed in, and does not cost the other account', async () => {
  const salt = 'salt'
  await q('INSERT INTO "UserMfaSecurity" ("userId","mfaEnabled","backupCodesSalt") VALUES (?,1,?)', ['bob', salt])
  const code = normalizeBackupCodeInput('ABCDEFGHJKLMNPQR')!
  await q('INSERT INTO "UserBackupCode" (id,"userId","codeHash") VALUES (?,?,?)', ['c1', 'bob', hashBackupCode(code, 'bob', salt)])
  const b = new Browser()
  await b.password('alice')
  await b.password('bob')
  assert.equal((await b.session()).mfaPending, true)
  assert.deepEqual(await b.accounts(), ['alice'])
  assert.equal((await b.json(switchTo, { accountId: 'bob' })).status, 409)
  const pending = new Map(b.cookies)

  await b.json(switchTo, { accountId: 'alice' })
  assert.deepEqual([(await b.session()).user.id, await b.accounts()], ['alice', ['*alice']])

  b.cookies = pending
  const verified = await b.json(mfa, { kind: 'backup', backupCode: code })
  assert.equal(verified.status, 200, await verified.clone().text())
  assert.deepEqual(await b.accounts(), ['*bob', 'alice'])
})

test('switching and signing out need the CSRF token, and the list cannot be forged', async () => {
  const b = new Browser()
  await b.password('alice')
  await b.password('bob')
  for (const route of [switchTo, signOut]) {
    const body = JSON.stringify({ csrfToken: 'forged', accountId: 'alice' })
    assert.equal((await route.POST(b.request('/x', { method: 'POST', body, type: 'application/json' }))).status, 400)
    assert.equal((await route.POST(b.request('/x', { method: 'POST', body: 'null', type: 'application/json' }))).status, 400)
  }
  // 会话令牌不能冒充账号列表
  b.cookies.set(ACCOUNTS, b.cookies.get(SESSION)!)
  assert.deepEqual(await b.accounts(), ['*bob'])
})

test('leftover chunks of a large session are removed, and the proxy never restores the old session', async () => {
  const b = new Browser()
  await b.password('alice')
  await b.password('bob')
  const token = b.cookies.get(SESSION)!
  b.cookies.delete(SESSION)
  b.cookies.set(`${SESSION}.0`, token.slice(0, 200))
  b.cookies.set(`${SESSION}.1`, token.slice(200))
  assert.deepEqual(await b.accounts(), ['*bob', 'alice'])
  await b.json(switchTo, { accountId: 'alice' })
  assert.deepEqual([...b.cookies.keys()].filter((k) => k.startsWith(SESSION)), [SESSION])
  assert.equal((await b.session()).user.id, 'alice')
  const res = await proxy(b.request('/api/auth/accounts/switch', { method: 'POST' }), undefined as never) as Response
  assert.deepEqual(res.headers.getSetCookie(), [])
})

test('the list is bounded', async () => {
  const b = new Browser()
  for (let i = 0; i < 10; i++) {
    await q('INSERT INTO "User" (id,name,email) VALUES (?,?,?)', [`u${i}`, `u${i}`, `u${i}@example.test`])
    b.keep(await startSession(b.request('/x'), () => NextResponse.json({}), `u${i}`))
  }
  assert.deepEqual(await b.accounts(), ['*u9', 'u8', 'u7', 'u6', 'u5', 'u4', 'u3', 'u2'])
  assert.ok(b.cookies.get(ACCOUNTS)!.length < 3500)
})
