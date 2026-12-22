import { test, before, after, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient, type Client, type InValue } from '@libsql/client'
import { NextRequest, NextResponse } from 'next/server'
import { signingPasskey } from './signing-passkey.ts'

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
const confirm = await import('../src/app/api/auth/accounts/confirm/route.ts')
const confirmOptions = await import('../src/app/api/auth/accounts/confirm/passkey-options/route.ts')
const githubStart = await import('../src/app/api/auth/github/start/route.ts')
const githubCallback = await import('../src/app/api/auth/github/callback/route.ts')
const { listConfirmableAccounts } = await import('../src/lib/account-confirm.ts')
const security = await import('../src/lib/security-data-access.ts')
const { issueMfaBackupCodes } = await import('../src/lib/mfa-enable-shared.ts')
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

/** 登录 alice 和 bob，登录时间都在一小时前；当前账号是 bob */
async function staleBrowser() {
  const b = new Browser()
  const old = now() - 3600
  for (const sub of ['alice', 'bob']) {
    const res = NextResponse.json({})
    await lib.signInOnResponse(b.request('/x'), res, { sub, credentialVersion: 0, authTime: old, currentTenantId: null })
    b.keep(res)
  }
  const listed = (callbackUrl: string) => listConfirmableAccounts(b.request('/x').headers, callbackUrl)
  const times = async () => Object.fromEntries((await listed('/')).map((a) => [a.id, a.authTime === old ? 'old' : now() - a.authTime! < 60 ? 'new' : a.authTime]))
  return { b, listed, times }
}

test('confirming a chosen account renews only its sign-in time and makes it current', async () => {
  const { b, times } = await staleBrowser()
  const tryPassword = async (password: string, accountId = 'alice') => (await b.json(confirm, { accountId, kind: 'password', password })).status
  assert.equal(await tryPassword('wrong'), 400)
  assert.equal(await tryPassword(''), 400)
  assert.equal(await tryPassword('right-password', 'carol'), 409, '没在这个浏览器登录的账号')
  assert.deepEqual([await b.accounts(), await times()], [['*bob', 'alice'], { alice: 'old', bob: 'old' }])
  assert.equal(await tryPassword('right-password'), 200)
  assert.deepEqual([await b.accounts(), await times()], [['*alice', 'bob'], { alice: 'new', bob: 'old' }])

  const forged = JSON.stringify({ csrfToken: 'forged', accountId: 'bob', kind: 'password', password: 'right-password' })
  for (const route of [confirm, confirmOptions]) {
    assert.equal((await route.POST(b.request('/x', { method: 'POST', body: forged, type: 'application/json' }))).status, 400)
  }
  await q(`UPDATE "User" SET "credentialVersion" = 1 WHERE id = 'bob'`)
  assert.equal(await tryPassword('right-password', 'bob'), 409, '改过密码的旧登录不能靠验证恢复')

  for (let i = 0; i < 10; i++) await tryPassword('guess')
  assert.equal(await tryPassword('right-password'), 429)
})

test('accounts with two-step verification are confirmed only by a second-step method', async () => {
  const { b, listed, times } = await staleBrowser()
  await security.upsertUserMfaRow('alice', { mfaEnabled: true })
  const [backup] = await issueMfaBackupCodes('alice')
  const add = async (id: string, userId: string, canMfa: number) => {
    const key = signingPasskey(id, issuer)
    await q('INSERT INTO "WebAuthnCredential" (id,"userId","credentialId","publicKey",counter,"canLogin","canMfa") VALUES (?,?,?,?,0,1,?)', [id, userId, id, key.publicKey, canMfa])
    return key.sign
  }
  const alice = await add('YWxpY2U', 'alice', 1)
  const loginOnly = await add('bG9naW4', 'alice', 0)
  const bob = await add('Ym9i', 'bob', 1)
  assert.deepEqual((await listed('/')).map((a) => [a.id, a.methods]), [['bob', ['passkey', 'password']], ['alice', ['passkey', 'backup']]])

  const send = async (body: object) => (await b.json(confirm, { accountId: 'alice', ...body })).status
  const challenge = async (accountId = 'alice') => {
    const { options, challengeId } = await (await b.json(confirmOptions, { accountId })).json()
    return { options, challengeId }
  }
  assert.equal(await send({ kind: 'password', password: 'right-password' }), 400, '只有密码不够')
  const sent = await challenge()
  assert.deepEqual(sent.options.allowCredentials.map((c: { id: string }) => c.id), ['YWxpY2U'])
  assert.equal(await send({ kind: 'passkey', passkey: { challengeId: sent.challengeId, credential: alice(sent.options.challenge, false) } }), 400, '没有验证指纹或 PIN')
  assert.equal(await send({ kind: 'passkey', passkey: { challengeId: sent.challengeId, credential: alice(sent.options.challenge) } }), 400, '挑战只能用一次')
  for (const [key, of] of [[loginOnly, 'alice'], [bob, 'alice'], [alice, 'bob']] as const) {
    const c = await challenge(of)
    assert.equal(await send({ kind: 'passkey', passkey: { challengeId: c.challengeId, credential: key(c.options.challenge) } }), 400)
  }
  assert.equal((await times()).alice, 'old')

  await q('INSERT INTO "MfaRecoveryToken" (id,"userId","tokenHash","expiresAt") VALUES (?,?,?,?)', ['r', 'alice', 'h', '2999-01-01T00:00:00Z'])
  const c = await challenge()
  assert.equal(await send({ kind: 'passkey', passkey: { challengeId: c.challengeId, credential: alice(c.options.challenge) } }), 200)
  assert.equal((await times()).alice, 'new')
  assert.equal((await q('SELECT 1 FROM "MfaRecoveryToken"')).rows.length, 0)
  assert.equal(await send({ kind: 'backup', code: backup }), 200)
  assert.equal(await send({ kind: 'backup', code: backup }), 400, '备份码只能用一次')
})

test('the account the app names comes first, and one confirmed recently enough needs no new check', async () => {
  const { b, listed } = await staleBrowser()
  const summary = async (query: string) => (await listed(`/oauth/authorize?${query}`)).map((a) => [a.id, a.hinted, a.fresh])
  assert.deepEqual(await summary('max_age=600&login_hint=alice'), [['alice', true, false], ['bob', false, false]])
  assert.deepEqual(await summary('max_age=600&login_hint=nobody'), [['bob', false, false], ['alice', false, false]])
  assert.deepEqual(await summary('max_age=7200&login_hint=ALICE@example.test'), [['alice', true, true], ['bob', false, true]])
  await b.json(confirm, { accountId: 'bob', kind: 'password', password: 'right-password' })
  assert.deepEqual(await summary('max_age=600'), [['bob', false, true], ['alice', false, false]])
  assert.deepEqual(await summary('prompt=login'), [['bob', false, false], ['alice', false, false]], 'prompt=login 每次都要验证')
  assert.ok((await listed('/profile?max_age=600')).every((a) => !a.fresh))
  assert.ok((await listed('https://evil.example/oauth/authorize?max_age=600')).every((a) => !a.fresh))
})

test('GitHub confirms only the account it is linked to', async () => {
  Object.assign(process.env, { GITHUB_CLIENT_ID: 'gh-client', GITHUB_CLIENT_SECRET: 'gh-secret' })
  const { b, times } = await staleBrowser()
  await q(`INSERT INTO "Account" (id,"userId",type,provider,"providerAccountId") VALUES ('a','alice','oauth','github','7'),('b','bob','oauth','github','8')`)
  const roundTrip = async (githubId: number, during: () => Promise<unknown> = async () => {}) => {
    const started = await b.json(githubStart, { intent: 'confirm', accountId: 'alice', callbackUrl: '/oauth/authorize?x=1' })
    if (started.status !== 200) return started.status
    const state = new URL((await started.json()).url).searchParams.get('state')!
    mock.method(globalThis, 'fetch', async (url: string | URL) => Response.json(String(url).endsWith('/user') ? { id: githubId, login: 'octo' } : { access_token: 't' }))
    await during()
    const res = b.keep(await githubCallback.GET(b.request(`/api/auth/github/callback?code=c&state=${state}`)))
    const to = new URL(res.headers.get('location')!)
    return [to.pathname, to.searchParams.get('error'), to.searchParams.get('reauth')]
  }
  assert.deepEqual(await roundTrip(8), ['/login', 'github_other_account', '1'])
  assert.deepEqual(await roundTrip(99), ['/login', 'github_other_account', '1'])
  assert.deepEqual(await roundTrip(7, () => security.upsertUserMfaRow('alice', { mfaEnabled: true })), ['/login', 'github_failed', '1'])
  assert.equal(await roundTrip(7), 400, '开启两步验证后不能只用 GitHub')
  assert.deepEqual([await b.accounts(), await times()], [['*bob', 'alice'], { alice: 'old', bob: 'old' }])
  await security.upsertUserMfaRow('alice', { mfaEnabled: false })
  assert.deepEqual(await roundTrip(7), ['/oauth/authorize', null, null])
  assert.deepEqual([await b.accounts(), await times()], [['*alice', 'bob'], { alice: 'new', bob: 'old' }])
})
