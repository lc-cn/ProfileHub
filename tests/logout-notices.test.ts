import { test, before, after, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient, type Client, type InValue } from '@libsql/client'
import { createLocalJWKSet, decodeJwt, jwtVerify } from 'jose'
import { NextRequest } from 'next/server'

const issuer = 'https://idp.example.test'
Object.assign(process.env, {
  NEXTAUTH_URL: issuer, NEXTAUTH_SECRET: 'test-secret-32-characters-minimum-for-oauth',
  SECRETS_ENCRYPTION_KEY: 'a'.repeat(64), RATE_LIMIT_PEPPER: 'b'.repeat(64),
  OAUTH_RSA_PRIVATE_KEY_PEM: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
})

let session: { user: { id: string }; isPlatformAdmin?: boolean } | null = null
let scheduled = 0
mock.module('../src/lib/run-after.ts', { namedExports: { runAfter: () => { scheduled++ } } })
mock.module('../src/auth.ts', { namedExports: { auth: async () => session } })

const accounts = await import('../src/app/api/platform/users/route.ts')
const account = await import('../src/app/api/platform/users/[userId]/route.ts')
const cron = await import('../src/app/api/cron/logout-notices/route.ts')
const data = await import('../src/lib/data-access.ts')
const { deliverDueNotices } = await import('../src/lib/logout-notices.ts')
const { POST: token } = await import('../src/app/oauth/token/route.ts')
const { insertAuthorizationCode, recordGrant } = await import('../src/lib/oauth2/store.ts')
const { normalizeBackchannelLogoutUri } = await import('../src/lib/oauth2/client-uris.ts')
const { getOAuthJwks, signLogoutToken, verifyIdTokenHint } = await import('../src/lib/oauth2/jwt-as.ts')

const globals = globalThis as unknown as { libsql?: Client }
let db: Client
let directory: string
const q = (sql: string, args: InValue[] = []) => db.execute({ sql, args })
const notices = async () => (await q('SELECT * FROM "LogoutNotice" ORDER BY "clientId"')).rows
const now = () => Math.floor(Date.now() / 1000)
const ctx = (userId: string) => ({ params: Promise.resolve({ userId }) })
const setStatus = (userId: string, status: unknown) => account.PATCH(new NextRequest(`${issuer}/api/test`, {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) }), ctx(userId))

type Sent = { url: string; token: string; init: RequestInit }
/** 记录发出的请求，并按给定状态码应答；0 表示连接失败 */
function receiver(status: number): Sent[] {
  const sent: Sent[] = []
  mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    sent.push({ url: String(input), token: (init!.body as URLSearchParams).get('logout_token')!, init: init! })
    if (!status) throw new TypeError('fetch failed')
    return new Response(null, { status })
  })
  return sent
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'profilehub-notice-'))
  db = createClient({ url: `file:${join(directory, 'test.db')}` }); globals.libsql = db
  await db.executeMultiple(await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8'))
  await q(`INSERT INTO "Tenant" (id,name,slug) VALUES ('org','Org','org')`)
  for (const [id, uri] of [['shop', 'https://shop.example.test/logout'], ['quiet', null], ['unused', 'https://unused.example.test/logout']]) {
    await q(`INSERT INTO "Application" (id,name,code,"tenantId") VALUES (?,?,?,'org')`, [id, id, id])
    await q(`INSERT INTO "OAuth2Client" (id,"applicationId","clientId","redirectUrisJson","backchannelLogoutUri") VALUES (?,?,?,'[]',?)`, [id, id, id, uri])
  }
})
beforeEach(async () => {
  for (const t of ['User', 'LogoutNotice', 'OAuth2RefreshToken']) await q(`DELETE FROM "${t}"`)
  for (const id of ['root', 'bob']) await q('INSERT INTO "User" (id,name,email,"updatedAt") VALUES (?,?,?,?)', [id, id, `${id}@example.test`, '2026-01-01T00:00:00.000Z'])
  await recordGrant('bob', 'shop')
  await recordGrant('bob', 'shop')
  await recordGrant('bob', 'quiet')
  await q(`INSERT INTO "OAuth2RefreshToken" (id,"tokenHash","clientId","userId",scope,"expiresAt") VALUES ('r','h','shop','bob','openid','2099-01-01')`)
  session = { user: { id: 'root' }, isPlatformAdmin: true }
  scheduled = 0
})
after(async () => { mock.restoreAll(); db?.close(); delete globals.libsql; if (directory) await rm(directory, { recursive: true, force: true }) })

test('disabling an account tells the applications it signed in to, with a verifiable token', async () => {
  assert.equal((await setStatus('bob', false)).status, 200)
  assert.equal(scheduled, 1)
  assert.deepEqual((await notices()).map((n) => [n.clientId, n.sub, n.reason]), [['shop', 'bob', 'disabled']])
  assert.ok((await q('SELECT "revokedAt" FROM "OAuth2RefreshToken"')).rows[0].revokedAt)
  assert.equal(Number((await q(`SELECT "credentialVersion" AS v FROM "User" WHERE id = 'bob'`)).rows[0].v), 1)

  const { id, toe } = (await notices())[0]
  const sent = receiver(204)
  assert.deepEqual(await deliverDueNotices(), { sent: 1, retry: 0 })
  assert.equal(sent[0].url, 'https://shop.example.test/logout')
  assert.equal(sent[0].init.redirect, 'manual')
  const { payload, protectedHeader } = await jwtVerify(sent[0].token, createLocalJWKSet(await getOAuthJwks()), { issuer, audience: 'shop', typ: 'logout+jwt' })
  assert.equal(protectedHeader.alg, 'RS256')
  assert.deepEqual([payload.sub, payload.jti, payload.toe, payload.exp! - payload.iat!], ['bob', id, toe, 120])
  assert.deepEqual(payload.events, {
    'http://schemas.openid.net/event/backchannel-logout': {},
    'https://schemas.openid.net/secevent/risc/event-type/account-disabled': {},
  })
  assert.ok(!('nonce' in payload) && !('sid' in payload))
  assert.equal((await notices()).length, 0)

  // 重复停用不会再通知
  await setStatus('bob', false)
  assert.equal((await notices()).length, 0)
})

test('failed notices are retried as the same event, then given up', async () => {
  await setStatus('bob', false)
  const sent = receiver(302)
  assert.deepEqual(await deliverDueNotices(), { sent: 0, retry: 1 })
  assert.deepEqual(await deliverDueNotices(), { sent: 0, retry: 0 }, '还没到重试时间')
  assert.ok(Number((await notices())[0].nextAttemptAt) >= now() + 9)

  await q('UPDATE "LogoutNotice" SET "nextAttemptAt" = 0')
  const retried = receiver(0)
  await deliverDueNotices()
  const [first, second] = [decodeJwt(sent[0].token), decodeJwt(retried[0].token)]
  assert.deepEqual([second.jti, second.toe], [first.jti, first.toe])

  await q('UPDATE "LogoutNotice" SET "nextAttemptAt" = 0, "toe" = "toe" - 72 * 3600')
  await deliverDueNotices()
  assert.equal((await notices()).length, 0)
})

test('concurrent workers send each notice once', async () => {
  await setStatus('bob', false)
  const sent = receiver(200)
  await Promise.all([deliverDueNotices(), deliverDueNotices(), cron.GET()])
  assert.equal(sent.length, 1)
})

test('restoring an account cancels unsent notices and lets new sign-ins postdate the event', async () => {
  await setStatus('bob', false)
  const toe = Number((await notices())[0].toe)
  assert.equal((await setStatus('bob', true)).status, 200)
  assert.equal((await notices()).length, 0)
  assert.ok(now() > toe)
  assert.equal((await data.getUserByIdGlobal('bob'))?.status, true)
})

test('organization admins disabling a managed account and people deleting theirs also notify', async () => {
  await q(`UPDATE "User" SET "managedByTenantId" = 'org' WHERE id = 'bob'`)
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob','org','member')`)
  const bob = { name: 'bob', email: 'bob@example.test' }
  assert.equal((await data.updateUser('bob', 'org', { ...bob, status: false }, 'root')).ok, true)
  assert.equal((await notices())[0].reason, 'disabled')

  await data.deleteUserAccountGlobally('bob')
  assert.deepEqual((await notices()).map((n) => n.reason).sort(), ['deleted', 'disabled'])
  for (const t of ['OAuth2Grant', 'OAuth2RefreshToken']) assert.equal((await q(`SELECT 1 FROM "${t}"`)).rows.length, 0)
  const sent = receiver(200)
  await deliverDueNotices()
  assert.ok(sent.some(({ token }) => 'https://schemas.openid.net/secevent/risc/event-type/account-purged' in (decodeJwt(token).events as object)))
})

test('only platform admins can find and disable accounts, and never themselves', async () => {
  const search = (text: string) => accounts.GET(new NextRequest(`${issuer}/api/platform/users?search=${encodeURIComponent(text)}`))
  const found = await (await search('BOB@')).json()
  assert.deepEqual(found.users, [{ id: 'bob', name: 'bob', email: 'bob@example.test', status: true }])
  assert.equal((await (await search('%')).json()).users.length, 0)
  assert.equal((await setStatus('root', false)).status, 400)
  assert.equal((await setStatus('missing', false)).status, 404)
  assert.equal((await setStatus('bob', 'no')).status, 400)
  session = { user: { id: 'bob' } }
  assert.equal((await search('')).status, 403)
  assert.equal((await setStatus('root', false)).status, 403)
  session = null
  assert.ok((await setStatus('root', false)).status >= 401)
  assert.equal((await notices()).length, 0)
})

test('notice address must be public https on the same origin as a redirect URI', () => {
  const redirects = ['https://shop.example.test/callback', 'http://localhost:3000/cb', 'https://127.0.0.1/cb', 'https://localhost/cb', 'https://localhost./cb']
  assert.equal(normalizeBackchannelLogoutUri(' https://shop.example.test/logout?a=1 ', redirects), 'https://shop.example.test/logout?a=1')
  assert.equal(normalizeBackchannelLogoutUri('', redirects), null)
  for (const uri of ['http://shop.example.test/logout', 'https://shop.example.test:8443/logout', 'https://other.example.test/logout',
    'https://u:p@shop.example.test/logout', 'https://shop.example.test/logout#x', 'http://localhost:3000/logout',
    'https://127.0.0.1/logout', 'https://localhost/logout', 'https://[::1]/logout', 'https://localhost./logout', 'not a url']) {
    assert.throws(() => normalizeBackchannelLogoutUri(uri, redirects), Error, uri)
  }
})

test('accounts disabled by the platform can only be restored by the platform', async () => {
  await q(`UPDATE "User" SET "managedByTenantId" = 'org' WHERE id = 'bob'`)
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob','org','member')`)
  const byOrg = (status: boolean) => data.updateUser('bob', 'org', { name: 'bob', email: 'bob@example.test', status }, 'orgadmin')
  assert.equal((await byOrg(false)).ok, true)
  assert.equal((await byOrg(true)).ok, true)
  await byOrg(false)
  assert.equal((await setStatus('bob', false)).status, 200)
  assert.deepEqual(await byOrg(true), { ok: false, error: 'platform_disabled' })
  assert.equal((await setStatus('bob', true)).status, 200)
  await byOrg(false)
  assert.equal((await byOrg(true)).ok, true)
})

test('an ID token issued while the account is being disabled never postdates the event', async () => {
  const verifier = 'v'.repeat(50)
  await q(`UPDATE "OAuth2Client" SET "redirectUrisJson" = '["https://shop.example.test/cb"]', "clientSecretHash" = NULL WHERE id = 'shop'`)
  await insertAuthorizationCode({ code: 'code', clientId: 'shop', userId: 'bob', redirectUri: 'https://shop.example.test/cb', scope: 'openid',
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'), codeChallengeMethod: 'S256', nonce: null, authTime: 1,
    expiresAtIso: new Date(Date.now() + 60_000).toISOString() })
  // 在核对账号之后、签名之前停用，并跨过一秒
  const execute = db.execute.bind(db)
  let granted = false
  let disabled = false
  const patched = mock.method(db, 'execute', async (stmt: { sql: string }) => {
    const result = await execute(stmt)
    if (stmt.sql.includes('"OAuth2Grant"')) granted = true
    else if (granted && !disabled && stmt.sql.includes('FROM "User"')) {
      disabled = true
      await setStatus('bob', false)
      await new Promise((resolve) => setTimeout(resolve, 1100))
    }
    return result
  })
  const res = await token(new NextRequest(`${issuer}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: 'code', redirect_uri: 'https://shop.example.test/cb', client_id: 'shop', code_verifier: verifier }) }))
  patched.mock.restore()
  assert.ok(disabled)
  assert.equal(res.status, 200)
  assert.ok(decodeJwt((await res.json()).id_token).iat! <= Number((await notices())[0].toe))
})

test('a logout token is not accepted as an ID token hint', async () => {
  await assert.rejects(verifyIdTokenHint(await signLogoutToken({ jti: 'j', sub: 'bob', aud: 'shop', toe: 1, reason: 'disabled' })))
})

test('deleting an application drops its pending notices and sign-in records', async () => {
  await setStatus('bob', false)
  assert.equal((await notices()).length, 1)
  await data.deleteApplication('shop', 'org', { userId: 'root' })
  assert.equal((await notices()).length, 0)
  assert.equal((await q(`SELECT 1 FROM "OAuth2Grant" WHERE "clientId" = 'shop'`)).rows.length, 0)
})
