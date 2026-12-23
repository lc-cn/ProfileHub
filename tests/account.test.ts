import { test, before, after, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient, type Client, type InValue } from '@libsql/client'
import { NextRequest, type NextResponse } from 'next/server'
import { decode } from 'next-auth/jwt'
import { signingPasskey } from './signing-passkey.ts'

const issuer = 'https://idp.example.test'
const secret = 'test-secret-32-characters-minimum-for-oauth'
Object.assign(process.env, {
  NEXTAUTH_URL: issuer, NEXTAUTH_SECRET: secret, SECRETS_ENCRYPTION_KEY: 'a'.repeat(64), RATE_LIMIT_PEPPER: 'b'.repeat(64),
})

type TestSession = { user: { id: string; email?: string }; authTime?: number; mfaPending?: boolean; isPlatformAdmin?: boolean } | null
let session: TestSession = null
let mails: { to: string; subject: string; text: string }[] = []
let mailOn = true
let mailFails = false
let duringMail: (() => Promise<unknown>) | null = null
let afterTasks: (() => Promise<unknown>)[] = []
class MailSendError extends Error {}
mock.module('../src/lib/run-after.ts', { namedExports: { runAfter: (task: () => Promise<unknown>) => { afterTasks.push(task) } } })
mock.module('../src/auth.ts', { namedExports: { auth: async () => session } })
mock.module('../src/lib/mailer.ts', { namedExports: {
  MailSendError,
  mailConfigured: () => mailOn,
  sendMail: async (to: string, subject: string, lines: string[]) => {
    if (mailFails) throw new MailSendError()
    await duringMail?.()
    mails.push({ to, subject, text: lines.join('\n') })
  },
} })

const start = await import('../src/app/api/auth/register/start/route.ts')
const complete = await import('../src/app/api/auth/register/complete/route.ts')
const githubStart = await import('../src/app/api/auth/github/start/route.ts')
const githubCallback = await import('../src/app/api/auth/github/callback/route.ts')
const githubUnlink = await import('../src/app/api/security/github/route.ts')
const profile = await import('../src/app/api/profile/route.ts')
const password = await import('../src/app/api/profile/password/route.ts')
const emailRequest = await import('../src/app/api/profile/email/request/route.ts')
const emailConfirm = await import('../src/app/api/profile/email/confirm/route.ts')
const passkeyOptions = await import('../src/app/api/webauthn/register/options/route.ts')
const passkeyRegister = await import('../src/app/api/webauthn/register/verify/route.ts')
const members = await import('../src/app/api/users/[id]/route.ts')
const passkey = await import('../src/app/api/webauthn/credentials/[id]/route.ts')
const loginOptions = await import('../src/app/api/auth/passkey/login-options/route.ts')
const loginVerify = await import('../src/app/api/auth/passkey/login-verify/route.ts')
const recoveryRequest = await import('../src/app/api/auth/mfa/recovery/request/route.ts')
const recoveryConfirm = await import('../src/app/api/auth/mfa/recovery/confirm/route.ts')
const recoveryPending = await import('../src/app/api/security/mfa/recovery/route.ts')
const mfaVerify = await import('../src/app/api/auth/mfa/verify/route.ts')
const mfaPasskeyOptions = await import('../src/app/api/auth/mfa/webauthn-options/route.ts')
const { issueMfaBackupCodes } = await import('../src/lib/mfa-enable-shared.ts')
const resetStart = await import('../src/app/api/auth/password-reset/start/route.ts')
const resetComplete = await import('../src/app/api/auth/password-reset/complete/route.ts')
const totpPrepare = await import('../src/app/api/security/mfa/totp/prepare/route.ts')
const tenants = await import('../src/app/api/tenants/route.ts')
const data = await import('../src/lib/data-access.ts')
const security = await import('../src/lib/security-data-access.ts')
const { sendPasswordRevokedMail } = await import('../src/lib/removed-member-mail.ts')
const { createEmailToken } = await import('../src/lib/email-token.ts')
const { hashPassword, verifyLoginPassword } = await import('../src/lib/password.ts')
const { mailLimits, newAccountLimits, reserveRequest } = await import('../src/lib/failure-limit.ts')

const globals = globalThis as unknown as { libsql?: Client }
let db: Client
let directory: string
const q = (sql: string, args: InValue[] = []) => db.execute({ sql, args })
const now = () => Math.floor(Date.now() / 1000)

const csrfToken = 'csrf'
const csrfCookie = `authjs.csrf-token=${encodeURIComponent(`${csrfToken}|${createHash('sha256').update(csrfToken + secret).digest('hex')}`)}`
const req = (method: string, body: object = {}, cookie = csrfCookie) => new NextRequest(`${issuer}/api/test`, {
  method, headers: { 'content-type': 'application/json', cookie, 'x-forwarded-for': '192.0.2.1' },
  body: JSON.stringify({ csrfToken, ...body }),
})
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const as = (id: string, extra: object = {}) => { session = { user: { id, email: `${id}@example.test` }, ...extra } }
const linkToken = (mail: { text: string }) => new URL(/https:\/\/\S+token=\S+/.exec(mail.text)![0]).searchParams.get('token')!
async function sessionOf(res: NextResponse) {
  const name = '__Secure-authjs.session-token'
  const token = res.cookies.get(name)?.value
  return token ? decode({ token, secret, salt: name }) : null
}
const addPasskey = (id: string, userId: string, canLogin = 1) => q(
  'INSERT INTO "WebAuthnCredential" (id,"userId","credentialId","publicKey",counter,"canLogin","canMfa") VALUES (?,?,?,?,0,?,1)',
  [id, userId, `cred-${id}`, 'x', canLogin])

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'profilehub-account-'))
  db = createClient({ url: `file:${join(directory, 'test.db')}` }); globals.libsql = db
  await db.executeMultiple(await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8'))
})
beforeEach(async () => {
  for (const t of ['User', 'EmailToken', 'RateLimitBucket', 'WebAuthnChallenge']) await q(`DELETE FROM "${t}"`)
  // alice 有密码，bob 没有任何密码
  await q('INSERT INTO "User" (id,name,email,password) VALUES (?,?,?,?)', ['alice', 'Alice', 'alice@example.test', hashPassword('alice-password')])
  await q('INSERT INTO "User" (id,name,email) VALUES (?,?,?)', ['bob', 'Bob', 'bob@example.test'])
  session = null
  mails = []
  afterTasks = []
  mailOn = true
  mailFails = false
  duringMail = null
  Object.assign(process.env, { GITHUB_CLIENT_ID: 'gh-client', GITHUB_CLIENT_SECRET: 'gh-secret' })
  delete process.env.REGISTRATION_OPEN
  delete process.env.ALLOW_SELF_SERVICE_TENANT_CREATE
})
after(async () => { mock.restoreAll(); db?.close(); delete globals.libsql; if (directory) await rm(directory, { recursive: true, force: true }) })

test('registration creates a verified account without organization or roles, once per link', async () => {
  const res = await start.POST(req('POST', { email: ' New@Example.test ', callbackUrl: '/oauth/authorize?client_id=x' }))
  assert.equal(res.status, 200)
  assert.equal(await data.findUserByEmail('new@example.test'), null)
  assert.equal(mails[0].to, 'new@example.test')
  const token = linkToken(mails[0])
  assert.equal((await q('SELECT * FROM "EmailToken" WHERE "tokenHash" = ?', [token])).rows.length, 0)

  assert.equal((await complete.POST(req('POST', { token, name: 'New', password: 'short' }))).status, 400)
  const body = { token, name: 'New', password: 'long-enough' }
  const results = await Promise.all([complete.POST(req('POST', body)), complete.POST(req('POST', body))])
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 400])
  const done = results.find((r) => r.status === 201)!
  assert.equal((await done.json()).callbackUrl, '/oauth/authorize?client_id=x')

  const user = (await data.findUserByEmail('NEW@example.test'))!
  assert.ok(user.emailVerified)
  assert.equal(user.email, 'new@example.test')
  const claims = (await sessionOf(done))!
  assert.deepEqual([claims.sub, claims.currentTenantId, claims.isPlatformAdmin], [user.id, null, false])
  for (const table of ['UserTenant', 'UserRole']) assert.equal((await q(`SELECT 1 FROM "${table}" WHERE "userId" = ?`, [user.id])).rows.length, 0)

  as(user.id)
  assert.equal((await tenants.POST(req('POST', { name: 'Mine' }))).status, 403)
})

test('registration does not reveal whether an email already has an account', async () => {
  const fresh = await start.POST(req('POST', { email: 'fresh@example.test' }))
  const taken = await start.POST(req('POST', { email: 'ALICE@example.test' }))
  assert.deepEqual([fresh.status, await fresh.text()], [taken.status, await taken.text()])
  assert.equal(mails.length, 2)
  assert.ok(!mails[1].text.includes('token='))
})

test('registration is rate limited, needs mail, and can be closed', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await start.POST(req('POST', { email: 'spam@example.test' }))).status, 200)
  assert.equal((await start.POST(req('POST', { email: 'SPAM@example.test' }))).status, 429)
  assert.equal(mails.length, 3)
  const results = await Promise.all(Array.from({ length: 14 }, (_, i) => reserveRequest(mailLimits(`u${i}@example.test`, '198.51.100.7'))))
  assert.equal(results.filter(Boolean).length, 10)
  assert.equal((await start.POST(req('POST', { email: 'x@example.test' }, ''))).status, 400)
  mailOn = false
  assert.equal((await start.POST(req('POST', { email: 'x@example.test' }))).status, 403)
  mailOn = true
  process.env.REGISTRATION_OPEN = 'false'
  assert.equal((await start.POST(req('POST', { email: 'x@example.test' }))).status, 403)
})

test('one source cannot use up the limits for everyone, and a throttled link stays usable', async () => {
  const from = (ip: string, body: object) => {
    const r = req('POST', body)
    r.headers.set('x-forwarded-for', ip)
    return r
  }
  for (let i = 0; i < 101; i++) await start.POST(from('203.0.113.9', { email: `u${i}@example.test` }))
  assert.equal(mails.length, 10)
  assert.equal((await start.POST(from('198.51.100.1', { email: 'honest@example.test' }))).status, 200)
  const body = { token: linkToken(mails.at(-1)!), name: 'Honest', password: 'long-enough' }

  for (let i = 0; i < 101; i++) {
    assert.equal((await complete.POST(from('203.0.113.9', { ...body, token: 'bogus' }))).status, 400)
  }
  for (let i = 0; i < 20; i++) await reserveRequest(newAccountLimits('203.0.113.9'))
  assert.equal((await complete.POST(from('203.0.113.9', body))).status, 429)
  assert.equal((await complete.POST(from('198.51.100.1', body))).status, 201)
})

test('passkey sign-in fails the same way whether or not the account has one', async () => {
  await addPasskey('login', 'alice')
  const outcomes = []
  for (const email of ['alice@example.test', 'bob@example.test', 'nobody@example.test']) {
    const { challengeId, options } = await (await loginOptions.POST(req('POST', { email }))).json()
    const id = options.allowCredentials[0].id
    for (const credential of [{ id: 'bogus' }, { id, rawId: id, type: 'public-key', response: {} }]) {
      const again = credential.id === 'bogus' ? challengeId : (await (await loginOptions.POST(req('POST', { email }))).json()).challengeId
      const res = await loginVerify.POST(req('POST', { challengeId: again, credential }))
      outcomes.push(`${res.status} ${await res.text()}`)
    }
  }
  assert.deepEqual(new Set(outcomes).size, 1, outcomes.join('\n'))
})

test('two-step recovery sends a link, or says it cannot', async () => {
  await security.upsertUserMfaRow('bob', { mfaEnabled: true })
  for (let i = 0; i < 4; i++) await reserveRequest(mailLimits('bob@example.test', '203.0.113.9'))
  as('bob', { mfaPending: true })
  assert.equal((await recoveryRequest.POST(req('POST'))).status, 200)
  assert.equal(mails[0].to, 'bob@example.test')
  assert.ok(linkToken(mails[0]))
  mailOn = false
  process.env.MFA_RECOVERY_LOG_ONLY = '0'
  assert.equal((await recoveryRequest.POST(req('POST'))).status, 503)
  delete process.env.MFA_RECOVERY_LOG_ONLY
})

test('a mail that could not be sent is reported, without revealing who has an account', async () => {
  mailFails = true
  const failures: Response[] = [
    await start.POST(req('POST', { email: 'fresh@example.test' })),
    await start.POST(req('POST', { email: 'alice@example.test' })),
  ]
  as('alice', { authTime: now() })
  failures.push(await emailRequest.POST(req('POST')))
  failures.push(await profile.PATCH(req('PATCH', { name: 'Alice', email: 'next@example.test', password: 'alice-password' })))
  await security.upsertUserMfaRow('alice', { mfaEnabled: true })
  failures.push(await recoveryRequest.POST(req('POST', { email: 'alice@example.test', password: 'alice-password' })))
  for (const res of failures) assert.deepEqual([res.status, (await res.json()).error], [500, '邮件发送失败，请稍后再试'])
  assert.equal((await data.getUserByIdGlobal('alice'))?.email, 'alice@example.test')
})

test('a forgotten password can be reset once by the owner of the mailbox, ending every session', async () => {
  await q(`INSERT INTO "OAuth2RefreshToken" (id,"tokenHash","clientId","userId",scope,"expiresAt") VALUES ('r','h','c','alice','openid','2099-01-01')`)
  const ask = (email: string) => resetStart.POST(req('POST', { email, callbackUrl: '/oauth/authorize?client_id=x' }))
  for (let i = 0; i < 2; i++) assert.equal((await ask('ALICE@example.test')).status, 200)
  assert.equal(mails[0].to, 'alice@example.test')
  const [first, second] = mails.map(linkToken)
  const set = (token: string, newPassword = 'brand-new-password') => resetComplete.POST(req('POST', { token, password: newPassword }))
  assert.equal((await set(first, 'short')).status, 400)
  await q(`INSERT INTO "MfaRecoveryToken" (id,"userId","tokenHash","expiresAt") VALUES ('m','alice','mh','2099-01-01')`)
  const done = await set(first)
  assert.equal(done.status, 200)
  assert.equal((await set(first)).status, 400, '只能用一次')
  assert.equal((await q('SELECT 1 FROM "MfaRecoveryToken"')).rows.length, 0)
  for (const task of afterTasks) await task()
  assert.deepEqual([mails.length, mails[2].to, mails[2].text.includes('token=')], [3, 'alice@example.test', false])
  assert.equal(done.cookies.getAll().length, 0, '不自动登录')
  assert.equal((await done.json()).callbackUrl, '/oauth/authorize?client_id=x')
  assert.equal((await set(second)).status, 400, '其余链接一并失效')

  const user = (await q(`SELECT * FROM "User" WHERE id = 'alice'`)).rows[0]
  assert.ok(verifyLoginPassword(String(user.password), 'brand-new-password'))
  assert.equal(Number(user.credentialVersion), 1)
  assert.ok(user.emailVerified)
  assert.ok((await q(`SELECT "revokedAt" FROM "OAuth2RefreshToken" WHERE id = 'r'`)).rows[0].revokedAt)
  await q('DELETE FROM "OAuth2RefreshToken"')
})

test('asking for a reset reveals nothing, and links die with the account state they were issued for', async () => {
  await q(`UPDATE "User" SET "status" = 0 WHERE id = 'bob'`)
  const answers = []
  for (const email of ['alice@example.test', 'nobody@example.test', 'bob@example.test']) {
    const res = await resetStart.POST(req('POST', { email }))
    answers.push(`${res.status} ${await res.text()}`)
  }
  assert.equal(new Set(answers).size, 1)
  assert.equal(mails.length, 3)
  assert.deepEqual(mails.map((m) => m.text.includes('token=')), [true, false, false])

  const token = linkToken(mails[0])
  const attempt = async (value = token) => (await resetComplete.POST(req('POST', { token: value, password: 'brand-new-password' }))).status
  await q(`UPDATE "User" SET "email" = 'moved@example.test' WHERE id = 'alice'`)
  assert.equal(await attempt(), 400)
  await q(`UPDATE "User" SET "email" = 'alice@example.test', "status" = 0 WHERE id = 'alice'`)
  assert.equal(await attempt(), 400)
  await q(`UPDATE "User" SET "status" = 1 WHERE id = 'alice'`)
  const register = await createEmailToken('register', { email: 'alice@example.test', userId: null, callbackUrl: null })
  const verify = await createEmailToken('verify_email', { email: 'alice@example.test', userId: 'alice', callbackUrl: null })
  assert.deepEqual([await attempt(register), await attempt(verify)], [400, 400], '其他用途的链接不能重设密码')
  await data.changeUserPassword('alice', 'changed-elsewhere')
  assert.equal(await attempt(), 400, '已经改过密码')

  mailOn = false
  assert.equal((await resetStart.POST(req('POST', { email: 'alice@example.test' }))).status, 403)
  mailOn = true
  mailFails = true
  assert.equal((await resetStart.POST(req('POST', { email: 'alice@example.test' }))).status, 500)
  assert.equal((await resetStart.POST(req('POST', { email: 'alice@example.test' }, ''))).status, 400)
})

test('a password reset by email keeps two-step verification on and cannot turn it off right away', async () => {
  await security.upsertUserMfaRow('alice', { mfaEnabled: true })
  const resetByMail = async (newPassword: string) => {
    mails = []
    await resetStart.POST(req('POST', { email: 'alice@example.test' }))
    const res = await resetComplete.POST(req('POST', { token: linkToken(mails[0]), password: newPassword }))
    assert.deepEqual([res.status, res.cookies.getAll().length], [200, 0])
  }
  const recover = async (currentPassword: string) => {
    mails = []
    const res = await recoveryRequest.POST(req('POST', { email: 'alice@example.test', password: currentPassword }))
    assert.equal(res.status, 200)
    const waits = !!(await res.json()).availableAt
    const confirmed = await recoveryConfirm.POST(req('POST', { token: linkToken(mails[0]) }))
    return [waits, confirmed.status]
  }
  await resetByMail('from-the-mailbox')
  assert.equal((await security.getUserMfaRow('alice'))?.mfaEnabled, true)
  assert.deepEqual(await recover('from-the-mailbox'), [true, 400])
  // 本人通过两步验证登录后，只取消申请；邮箱和这个密码仍不足以马上关闭两步验证
  await security.onMfaPassed('alice')
  assert.deepEqual(await recover('from-the-mailbox'), [true, 400])
  await q(`UPDATE "MfaRecoveryToken" SET "createdAt" = ?`, [new Date(Date.now() - 73 * 3600_000).toISOString()])
  assert.equal((await recoveryConfirm.POST(req('POST', { token: linkToken(mails[0]) }))).status, 200)

  // 登录后自己改过密码，恢复为立即可用
  await security.upsertUserMfaRow('alice', { mfaEnabled: true })
  await q('DELETE FROM "RateLimitBucket"')
  await resetByMail('from-the-mailbox')
  await data.changeUserPassword('alice', 'chosen-after-signing-in')
  assert.deepEqual(await recover('chosen-after-signing-in'), [false, 200])
})

/** 注册一个真实可用的通行密钥，返回对挑战签名的方法 */
async function addSigningPasskey(id: string, userId: string) {
  const passkey = signingPasskey(id, issuer)
  await q('INSERT INTO "WebAuthnCredential" (id,"userId","credentialId","publicKey",counter,"canLogin","canMfa") VALUES (?,?,?,?,0,1,1)',
    [id, userId, id, passkey.publicKey])
  return passkey.sign
}

test('using up the authenticator attempts does not lock the owner out of backup codes and passkeys', async () => {
  await security.upsertUserMfaRow('bob', { mfaEnabled: true })
  const [backup] = await issueMfaBackupCodes('bob')
  const signChallenge = await addSigningPasskey('c2lnbmluZy1rZXk', 'bob')
  const verify = async (body: object) => (await mfaVerify.POST(req('POST', body))).status
  const exhaust = async () => {
    let status = 0
    for (let i = 0; i < 20 && status !== 429; i++) status = await verify({ kind: 'totp', totp: '000000' })
    assert.equal(status, 429)
  }
  const pending = async () => (await q('SELECT 1 FROM "MfaRecoveryToken"')).rows.length
  as('bob', { mfaPending: true })
  for (const kind of ['backup', 'passkey']) {
    assert.equal((await recoveryRequest.POST(req('POST'))).status, 200)
    await exhaust()
    assert.equal(await verify({ kind: 'backup', backupCode: 'WRONGCODEWRONGCO' }), 400)
    assert.equal(await pending(), 1)
    if (kind === 'backup') {
      assert.equal(await verify({ kind, backupCode: backup }), 200)
    } else {
      const { options, challengeId } = await (await mfaPasskeyOptions.POST(req('POST'))).json()
      assert.equal(await verify({ kind, passkey: { challengeId, credential: signChallenge(options.challenge) } }), 200)
    }
    assert.equal(await pending(), 0, '恢复申请已取消')
  }
})

test('a reset link stops working when the account changes or an administrator sets the password meanwhile', async () => {
  const real = db.transaction.bind(db)
  const link = async () => {
    mails = []
    await resetStart.POST(req('POST', { email: 'alice@example.test' }))
    return linkToken(mails[0])
  }
  for (const change of [`"email" = 'other@example.test'`, `"status" = 0`]) {
    await q('DELETE FROM "RateLimitBucket"')
    const token = await link()
    // 恰好在检查链接之后、写入之前发生
    let changed = false
    db.transaction = (async (mode: 'write') => {
      if (!changed) { changed = true; await q(`UPDATE "User" SET ${change} WHERE id = 'alice'`) }
      return real(mode)
    }) as typeof db.transaction
    try {
      assert.equal((await resetComplete.POST(req('POST', { token, password: 'brand-new-password' }))).status, 400)
    } finally {
      db.transaction = real
    }
    const user = (await q(`SELECT * FROM "User" WHERE id = 'alice'`)).rows[0]
    assert.ok(changed && verifyLoginPassword(String(user.password), 'alice-password') && user.emailVerified == null)
    await q(`UPDATE "User" SET "email" = 'alice@example.test', "status" = 1 WHERE id = 'alice'`)
  }

  await q(`INSERT INTO "Tenant" (id,name,slug) VALUES ('rt','RT','rt')`)
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob','rt','owner'),('alice','rt','member')`)
  await q(`UPDATE "User" SET "managedByTenantId" = 'rt' WHERE id = 'alice'`)
  const token = await link()
  const saved = await data.updateUser('alice', 'rt', { name: 'Alice', email: 'alice@example.test', password: 'set-by-admin' }, 'bob')
  assert.ok(saved.ok)
  assert.equal((await resetComplete.POST(req('POST', { token, password: 'brand-new-password' }))).status, 400)
  await q(`DELETE FROM "UserTenant" WHERE "tenantId" = 'rt'`)
  await q(`UPDATE "User" SET "managedByTenantId" = NULL WHERE id = 'alice'`)
  await q(`DELETE FROM "Tenant" WHERE id = 'rt'`)
})

test('organization admins cannot reuse an email in another letter case', async () => {
  await q(`INSERT INTO "Tenant" (id,name,slug) VALUES ('org','Org','org')`)
  assert.equal(await data.createUser({ tenantId: 'org', name: 'X', email: 'ALICE@example.test' }, { userId: 'nobody' }), null)
  const user = (await data.createUser({ tenantId: 'org', name: 'X', email: 'x@example.test' }, { userId: 'nobody' }))!
  const change = (email: string) => data.updateUser(user.id, 'org', { name: 'X', email }, 'admin')
  assert.deepEqual(await change('BOB@example.test'), { ok: false, error: 'email_taken' })
  assert.equal((await change('X@example.test')).ok, true)
  await q(`DELETE FROM "Tenant"`)
})

/** 模拟 GitHub 的响应，走完一次往返 */
type GithubUser = { id: number; login?: string; emails?: { email: string; primary: boolean; verified: boolean }[] }
async function github(user: GithubUser, body: object = {}, change: (url: URL) => void = () => {}) {
  const started = await githubStart.POST(req('POST', body))
  if (started.status !== 200) return started
  const auth = new URL((await started.json()).url)
  assert.equal(auth.searchParams.get('prompt'), 'select_account')
  const flow = started.cookies.get('profilehub.github-login')!
  mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/access_token')) {
      const sent = new URLSearchParams(String(init?.body))
      assert.equal(createHash('sha256').update(sent.get('code_verifier')!).digest('base64url'), auth.searchParams.get('code_challenge'))
      return Response.json({ access_token: 'gh-token' })
    }
    if (url.endsWith('/user')) return Response.json({ login: 'octo', ...user })
    if (url.endsWith('/user/emails')) return Response.json(user.emails ?? [])
    throw new Error(url)
  })
  const back = new URL(`${issuer}/api/auth/github/callback?code=c`)
  back.searchParams.set('state', auth.searchParams.get('state')!)
  change(back)
  return githubCallback.GET(new NextRequest(back, { headers: { cookie: `${flow.name}=${flow.value}`, 'x-forwarded-for': '192.0.2.1' } }))
}
const verified = (email: string) => [{ email, primary: true, verified: true }]
const target = (res: Response) => new URL(res.headers.get('location')!)

test('first GitHub sign-in creates an account, later ones return to it even if the email changes', async () => {
  const first = await github({ id: 7, emails: verified('Octo@Example.test') }, { callbackUrl: '/profile' })
  assert.equal(target(first).pathname, '/profile')
  const id = (await sessionOf(first))!.sub
  assert.ok((await data.findUserByEmail('octo@example.test'))?.emailVerified)
  const again = await github({ id: 7, emails: verified('alice@example.test') })
  assert.equal((await sessionOf(again))!.sub, id)
  await q('UPDATE "User" SET "status" = 0 WHERE "id" = ?', [id!])
  const disabled = await github({ id: 7 })
  assert.equal(await sessionOf(disabled), null)
})

test('GitHub sign-in never merges into an existing account by email', async () => {
  const res = await github({ id: 8, emails: verified('ALICE@example.test') })
  assert.equal(target(res).searchParams.get('error'), 'github_email_taken')
  assert.equal(await sessionOf(res), null)
  assert.equal((await q('SELECT 1 FROM "Account"')).rows.length, 0)

  const unverified = await github({ id: 9, emails: [{ email: 'z@example.test', primary: true, verified: false }] })
  assert.equal(target(unverified).searchParams.get('error'), 'github_no_email')
  process.env.REGISTRATION_OPEN = 'false'
  assert.equal(target(await github({ id: 9, emails: verified('z@example.test') })).searchParams.get('error'), 'github_no_account')
})

test('GitHub callback rejects a foreign state and off-site destinations', async () => {
  const res = await github({ id: 7, emails: verified('octo@example.test') }, {}, (url) => url.searchParams.set('state', 'other'))
  assert.equal(target(res).searchParams.get('error'), 'github_expired')
  assert.equal(await sessionOf(res), null)
  const offsite = await github({ id: 7, emails: verified('octo@example.test') }, { callbackUrl: '/.//evil.example/' })
  assert.equal(target(offsite).href, `${issuer}/`)
})

test('GitHub sign-in still requires the second step when it is enabled', async () => {
  await q(`INSERT INTO "Account" (id,"userId",type,provider,"providerAccountId") VALUES ('a','alice','oauth','github','7')`)
  await security.upsertUserMfaRow('alice', { mfaEnabled: true })
  const res = await github({ id: 7 }, { callbackUrl: '/profile' })
  assert.equal(target(res).pathname, '/mfa')
  assert.equal((await sessionOf(res))!.mfaPending, true)
})

test('linking GitHub needs the owner, stays with whoever started it, and keeps one sign-in method', async () => {
  assert.equal((await githubStart.POST(req('POST', { intent: 'link' }))).status, 401)
  as('alice', { authTime: now() })
  assert.equal((await github({ id: 7 }, { intent: 'link', password: 'wrong' })).status, 400)
  const swapped = await github({ id: 7 }, { intent: 'link', password: 'alice-password' }, () => as('bob'))
  assert.equal(target(swapped).searchParams.get('github'), 'github_expired')
  as('alice')
  assert.equal(target(await github({ id: 7 }, { intent: 'link', password: 'alice-password' })).searchParams.get('github'), 'linked')
  assert.equal(target(await github({ id: 8 }, { intent: 'link', password: 'alice-password' })).searchParams.get('github'), 'github_already_linked')
  as('bob', { authTime: now() })
  assert.equal(target(await github({ id: 7 }, { intent: 'link' })).searchParams.get('github'), 'github_in_use')
  assert.equal(target(await github({ id: 9 }, { intent: 'link' })).searchParams.get('github'), 'linked')
  assert.equal((await githubUnlink.DELETE(req('DELETE'))).status, 409)
  await addPasskey('mfa-only', 'bob', 0)
  assert.equal((await githubUnlink.DELETE(req('DELETE'))).status, 409)
  await addPasskey('login', 'bob')
  assert.equal((await githubUnlink.DELETE(req('DELETE'))).status, 200)
  // 现在通行密钥是最后一种方式
  assert.equal((await passkey.DELETE(req('DELETE'), ctx('login'))).status, 409)
  assert.equal((await passkey.PATCH(req('PATCH', { canLogin: false }), ctx('login'))).status, 409)
  assert.equal((await passkey.DELETE(req('DELETE'), ctx('mfa-only'))).status, 200)
})

test('new passkeys must verify a fingerprint or PIN every time, older ones are only recorded', async () => {
  as('alice')
  const key = signingPasskey('bmV3LWtleQ', issuer)
  const register = async (verified: boolean) => {
    const { options, challengeId } = await (await passkeyOptions.POST(req('POST', { canLogin: true, password: 'alice-password' }))).json()
    assert.equal(options.authenticatorSelection.userVerification, 'required')
    return (await passkeyRegister.POST(req('POST', { challengeId, credential: key.register(options.challenge, verified) }))).status
  }
  assert.equal(await register(false), 400)
  assert.equal((await q('SELECT 1 FROM "WebAuthnCredential" WHERE "userId" = ?', ['alice'])).rows.length, 0)
  assert.equal(await register(true), 200)
  const signOld = await addSigningPasskey('b2xkLWtleQ', 'bob')
  const login = async (id: string, credential: (challenge: string) => object) => {
    const { options, challengeId } = await (await loginOptions.POST(req('POST', { email: `${id}@example.test` }))).json()
    return (await loginVerify.POST(req('POST', { challengeId, credential: credential(options.challenge) }))).status
  }
  const seen = async (id: string) => (await q('SELECT "userVerifiedAt" AS t FROM "WebAuthnCredential" WHERE "userId" = ?', [id])).rows[0].t
  assert.deepEqual([await login('alice', (c) => key.sign(c, false)), await login('alice', (c) => key.sign(c))], [400, 200])
  assert.equal(await login('bob', (c) => signOld(c, false)), 200)
  assert.equal(await seen('bob'), null)
  assert.equal(await login('bob', (c) => signOld(c)), 200)
  assert.ok(await seen('bob'))
  assert.equal(await login('bob', (c) => signOld(c, false)), 200, '存量通行密钥不因用过一次指纹就被要求')
})

test('leaving an organization ends the password its administrator set, but not one the person chose', async () => {
  await q(`INSERT OR IGNORE INTO "Tenant" (id,name,slug) VALUES ('t1','One','one'),('t2','Two','two')`)
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('alice','t1','owner')`)
  const actor = { userId: 'alice' }
  const create = async (name: string) => (await data.createUser({ tenantId: 't1', name, email: `${name}@example.test`, password: 'set-by-admin' }, actor))!.id
  const state = async (id: string) => {
    const row = (await q('SELECT "password","credentialVersion" AS v FROM "User" WHERE id = ?', [id])).rows[0]
    return [row.password !== null, Number(row.v)]
  }
  const remove = async (id: string, tenant = 't1') => data.removeUserFromTenant(tenant, id, actor, { revokePassword: true })

  const untouched = await create('untouched')
  await q('INSERT INTO "OAuth2RefreshToken" (id,"tokenHash","clientId","userId","scope","expiresAt") VALUES (?,?,?,?,?,?)', ['rt', 'h', 'c', untouched, 'openid', '2999-01-01'])
  await q('INSERT INTO "OAuth2AuthorizationCode" (id,code,"clientId","userId","redirectUri","scope","expiresAt") VALUES (?,?,?,?,?,?,?)', ['ac', 'x', 'c', untouched, 'https://r.test', 'openid', '2999-01-01'])
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES (?,'t2','member')`, [untouched])
  assert.equal((await remove(untouched, 't2')).notifyEmail, null, '离开的不是设密码的组织')
  assert.deepEqual(await state(untouched), [true, 0])
  assert.equal((await remove(untouched)).notifyEmail, 'untouched@example.test')
  assert.deepEqual(await state(untouched), [false, 1])
  assert.ok((await q('SELECT "revokedAt" AS t FROM "OAuth2RefreshToken"')).rows[0].t)
  assert.equal((await q('SELECT 1 FROM "OAuth2AuthorizationCode"')).rows.length, 0, '还没兑换的授权码也失效')

  const changed = await create('changed')
  await data.changeUserPassword(changed, 'my-own-password')
  assert.equal((await remove(changed)).notifyEmail, null)
  assert.deepEqual(await state(changed), [true, 1])

  // 本人改过后，管理员又重设
  const again = await create('again')
  await data.changeUserPassword(again, 'my-own-password')
  assert.ok((await data.updateUser(again, 't1', { name: 'again', email: 'again@example.test', password: 'set-by-admin' }, 'alice')).ok)
  assert.ok((await data.updateUser(again, 't1', { name: 'renamed', email: 'again@example.test' }, 'alice')).ok)
  assert.equal((await remove(again)).notifyEmail, 'again@example.test')

  const disabled = await create('disabled')
  await q('UPDATE "User" SET "status" = 0 WHERE id = ?', [disabled])
  assert.equal((await remove(disabled)).notifyEmail, null, '已停用的账号不发邮件')
  assert.equal((await state(disabled))[0], false)
})

test('removing a member mails them only when mail works, and never locks them out without it', async () => {
  await q(`INSERT OR IGNORE INTO "Tenant" (id,name,slug) VALUES ('t1','One','one')`)
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('alice','t1','owner')`)
  const { bootstrapMissingConsoles } = await import('../src/lib/console-bootstrap.ts')
  await bootstrapMissingConsoles(db, { apply: true })
  as('alice', { currentTenantId: 't1', tenantRole: 'owner' })
  const create = async (name: string) => (await data.createUser({ tenantId: 't1', name, email: `${name}@example.test`, password: 'set-by-admin' }, { userId: 'alice' }))!.id
  const canSignIn = async (id: string) => (await q('SELECT "password" AS p FROM "User" WHERE id = ?', [id])).rows[0].p !== null

  mailOn = false
  const first = await create('first')
  assert.equal((await members.DELETE(req('DELETE'), ctx(first))).status, 200)
  assert.deepEqual([afterTasks.length, await canSignIn(first)], [0, true])
  mailOn = true
  const second = await create('second')
  const res = await members.DELETE(req('DELETE'), ctx(second))
  assert.equal(res.status, 200, await res.clone().text())
  assert.deepEqual([afterTasks.length, await canSignIn(second)], [1, false])
  await afterTasks[0]()
  assert.equal(mails[0].to, 'second@example.test')
  assert.match(mails[0].text, /https:\/\/idp\.example\.test\/reset-password/)
  mailFails = true
  await sendPasswordRevokedMail('second@example.test', 'alice')
  mailFails = false

  // 批量移出：每个人都收到，且不占用同一网络申请重设密码的名额
  afterTasks = []
  mails = []
  for (let i = 0; i < 14; i++) assert.equal((await members.DELETE(req('DELETE'), ctx(await create(`bulk${i}`)))).status, 200)
  for (const task of afterTasks) await task()
  assert.equal(mails.length, 14)
  assert.equal((await resetStart.POST(req('POST', { email: 'bulk0@example.test' }))).status, 200)
})

test('the upgrade marks only passwords known to come from an administrator', async () => {
  const add = (id: string, tenant: string | null, version: number, password: string | null) =>
    q('INSERT INTO "User" (id,name,email,password,"managedByTenantId","credentialVersion") VALUES (?,?,?,?,?,?)', [id, id, `${id}@x.test`, password, tenant, version])
  await add('initial', 't1', 0, 'x'); await add('changed', 't1', 1, 'x'); await add('own', null, 0, 'x'); await add('none', 't1', 0, null)
  const sql = await readFile(new URL('../sql/migrations/020_password_origin_and_passkey_uv.sql', import.meta.url), 'utf8')
  await q(sql.split(';').find((s) => s.includes('UPDATE "User"'))!)
  assert.deepEqual((await q('SELECT id FROM "User" WHERE "passwordSetByTenantId" IS NOT NULL')).rows.map((r) => r.id), ['initial'])
})

test('changing sign-in methods needs the password, or a recent sign-in for accounts without one', async () => {
  const attempts = (extra: object) => Promise.all([
    passkeyOptions.POST(req('POST', { canLogin: true, ...extra })),
    totpPrepare.POST(req('POST', extra)),
    profile.PATCH(req('PATCH', { name: 'N', email: 'next@example.test', ...extra })),
  ].map(async (r) => (await r).status))

  as('bob')
  assert.deepEqual(await attempts({}), [403, 403, 403])
  as('bob', { authTime: now() - 601 })
  assert.deepEqual(await attempts({ password: '' }), [403, 403, 403])
  assert.equal((await password.PUT(req('PUT', { newPassword: 'stolen-session' }))).status, 403)
  assert.equal((await profile.DELETE(req('DELETE', { confirmEmail: 'bob@example.test' }))).status, 403)
  as('bob', { authTime: now() - 60 })
  assert.deepEqual(await attempts({}), [200, 200, 200])

  // 有密码的账号，刚登录过也要输入密码
  as('alice', { authTime: now() })
  assert.deepEqual(await attempts({}), [400, 400, 400])
  assert.deepEqual(await attempts({ password: 'alice-password' }), [200, 200, 200])
  assert.equal((await password.PUT(req('PUT', { currentPassword: 'x', newPassword: 'new-password' }))).status, 400)
  assert.equal((await password.PUT(req('PUT', { currentPassword: 'alice-password', newPassword: 'new-password' }))).status, 200)
  for (let i = 0; i < 10; i++) await passkeyOptions.POST(req('POST', { canLogin: true, password: 'guess' }))
  assert.equal((await passkeyOptions.POST(req('POST', { canLogin: true, password: 'new-password' }))).status, 429)
})

test('a new email takes effect only after its owner confirms while signed in as the requester', async () => {
  as('bob', { authTime: now() })
  const res = await profile.PATCH(req('PATCH', { name: 'Bob', email: 'New-Bob@example.test' }))
  assert.equal((await res.json()).emailPending, 'New-Bob@example.test')
  assert.equal((await data.getUserByIdGlobal('bob'))!.email, 'bob@example.test')
  const token = linkToken(mails[0])
  as('alice')
  assert.equal((await emailConfirm.POST(req('POST', { token }))).status, 400)
  as('bob')
  assert.equal((await emailConfirm.POST(req('POST', { token }))).status, 200)
  const bob = (await data.getUserByIdGlobal('bob'))!
  assert.deepEqual([bob.email, !!bob.emailVerified], ['new-bob@example.test', true])
  assert.equal(mails.at(-1)!.to, 'bob@example.test')
  assert.equal((await emailConfirm.POST(req('POST', { token }))).status, 400)

  // 邮箱已属于别人：响应相同，但邮件里没有链接
  as('bob', { authTime: now() })
  const taken = await profile.PATCH(req('PATCH', { name: 'Bob', email: 'alice@example.test' }))
  assert.equal(taken.status, 200)
  assert.ok(!mails.at(-1)!.text.includes('token='))

  as('alice')
  assert.equal((await emailRequest.POST(req('POST'))).status, 200)
  assert.equal((await emailConfirm.POST(req('POST', { token: linkToken(mails.at(-1)!) }))).status, 200)
  assert.ok((await data.getUserByIdGlobal('alice'))!.emailVerified)
})

test('passkey sign-in options look the same for unknown emails and lead nowhere', async () => {
  await addPasskey('login', 'alice')
  const ask = async (email: string) => {
    const res = await loginOptions.POST(req('POST', { email }))
    assert.equal(res.status, 200)
    return res.json()
  }
  const real = await ask('alice@example.test')
  const unknown = await ask('nobody@example.test')
  assert.deepEqual(Object.keys(unknown.options).sort(), Object.keys(real.options).sort())
  assert.equal(unknown.options.allowCredentials.length, 1)
  assert.equal((await ask('nobody@example.test')).options.allowCredentials[0].id, unknown.options.allowCredentials[0].id)
  const res = await loginVerify.POST(req('POST', { challengeId: unknown.challengeId, credential: { id: 'cred-login' } }))
  assert.equal(res.status, 400)
})

test('an account with a password must give it before two-step recovery', async () => {
  await security.upsertUserMfaRow('alice', { mfaEnabled: true })
  as('alice', { mfaPending: true })
  const refused = await recoveryRequest.POST(req('POST'))
  assert.deepEqual([refused.status, (await refused.json()).code, mails.length], [403, 'password_required', 0])
  assert.equal((await recoveryRequest.POST(req('POST', { email: 'alice@example.test', password: 'wrong' }))).status, 400)
  assert.equal((await recoveryRequest.POST(req('POST', { email: 'alice@example.test', password: 'alice-password' }))).status, 200)
  const confirm = () => recoveryConfirm.POST(req('POST', { token: linkToken(mails[0]) }))
  assert.deepEqual([(await confirm()).status, (await confirm()).status], [200, 400])
  assert.equal(await security.getUserMfaRow('alice'), null)
})

test('two-step recovery without a password waits, and passing two-step verification cancels it', async () => {
  await security.upsertUserMfaRow('bob', { mfaEnabled: true })
  as('bob', { mfaPending: true })
  const request = async () => {
    mails = []
    const res = await recoveryRequest.POST(req('POST'))
    assert.equal(res.status, 200)
    return { token: linkToken(mails[0]), availableAt: (await res.json()).availableAt as string }
  }
  const confirm = async (token: string) => (await recoveryConfirm.POST(req('POST', { token }))).status
  const age = (hours: number) => q(`UPDATE "MfaRecoveryToken" SET "createdAt" = ?, "expiresAt" = ?`,
    [new Date(Date.now() - hours * 3600_000).toISOString(), new Date(Date.now() + (120 - hours) * 3600_000).toISOString()])

  const first = await request()
  assert.equal(await confirm(first.token), 400)
  await age(71)
  assert.equal(await confirm(first.token), 400)
  const second = await request()
  assert.ok(Date.parse(second.availableAt) - Date.now() < 3700_000, '重复申请不重新计时')
  assert.equal(await confirm(first.token), 400, '旧链接作废')
  await age(73)
  await security.onMfaPassed('bob')
  assert.equal(await confirm(second.token), 400, '本人通过两步验证后取消')
  assert.equal((await security.getUserMfaRow('bob'))?.mfaEnabled, true)

  const third = await request()
  await age(121)
  assert.equal(await confirm(third.token), 400, '过期')
  await age(73)
  assert.equal(await confirm(third.token), 200)
  assert.equal(await security.getUserMfaRow('bob'), null)
})

test('the signed-in owner sees and cancels a pending recovery, and unsent mail starts no waiting period', async () => {
  await security.upsertUserMfaRow('bob', { mfaEnabled: true })
  const pending = async () => (await (await recoveryPending.GET()).json()).pending
  as('bob', { mfaPending: true })
  mailFails = true
  assert.equal((await recoveryRequest.POST(req('POST'))).status, 500)
  assert.equal((await q('SELECT 1 FROM "MfaRecoveryToken"')).rows.length, 0)
  mailFails = false
  const { availableAt } = await (await recoveryRequest.POST(req('POST'))).json()
  assert.equal((await recoveryPending.GET()).status, 403, '还没通过两步验证时不能查看或取消')
  assert.equal((await recoveryPending.DELETE(req('DELETE'))).status, 403)

  // 再次申请但邮件没有发出：原来的链接和计时不变
  mailFails = true
  const before = (await q('SELECT "tokenHash" FROM "MfaRecoveryToken"')).rows[0].tokenHash
  assert.equal((await recoveryRequest.POST(req('POST'))).status, 500)
  assert.equal((await q('SELECT "tokenHash" FROM "MfaRecoveryToken"')).rows[0].tokenHash, before)

  as('alice')
  assert.equal(await pending(), null)
  assert.equal((await recoveryPending.DELETE(req('DELETE'))).status, 200)
  as('bob')
  assert.ok(Math.abs(Date.parse((await pending()).availableAt) - Date.parse(availableAt)) < 5000)
  assert.equal((await recoveryPending.DELETE(req('DELETE', {}, ''))).status, 400)
  assert.equal((await recoveryPending.DELETE(req('DELETE'))).status, 200)
  assert.equal(await pending(), null)
  assert.equal((await recoveryConfirm.POST(req('POST', { token: linkToken(mails[0]) }))).status, 400)
})

test('a recovery link is not registered when the account changes while the mail is being sent', async () => {
  for (const id of ['alice', 'bob']) await security.upsertUserMfaRow(id, { mfaEnabled: true })
  const attempt = async (id: string, body: object, change: () => Promise<unknown>) => {
    mails = []
    duringMail = change
    as(id, { mfaPending: true })
    assert.equal((await recoveryRequest.POST(req('POST', body))).status, 409)
    duringMail = null
    assert.equal((await recoveryConfirm.POST(req('POST', { token: linkToken(mails[0]) }))).status, 400)
    assert.equal((await security.getUserMfaRow(id))?.mfaEnabled, true)
  }
  const byPassword = { email: 'alice@example.test', password: 'alice-password' }
  await attempt('alice', byPassword, () => q(`UPDATE "User" SET "email" = 'moved@example.test' WHERE id = 'alice'`))
  await q(`UPDATE "User" SET "email" = 'alice@example.test' WHERE id = 'alice'`)
  await attempt('alice', byPassword, () => data.changeUserPassword('alice', 'brand-new-password'))
  await attempt('bob', {}, () => data.changeUserPassword('bob', 'first-password'))
})

test('two-step recovery never removes the only way to sign in', async () => {
  await addPasskey('login', 'bob')
  await addPasskey('mfa', 'bob', 0)
  await addPasskey('alice-key', 'alice')
  await security.nuclearMfaRecoveryForUser('bob')
  await security.nuclearMfaRecoveryForUser('alice')
  const left = (await q('SELECT id,"canMfa" FROM "WebAuthnCredential"')).rows.map((r) => [r.id, Number(r.canMfa)])
  assert.deepEqual(left, [['login', 0]])
})

test('emails differing only in case are treated as the same address', async () => {
  assert.equal(await data.registerAccount({ name: 'X', email: 'Alice@Example.test' }), null)
  await q(`INSERT INTO "User" (id,name,email) VALUES ('dup','Dup','ALICE@example.test')`)
  assert.equal((await data.findUserByEmail('ALICE@example.test'))!.id, 'dup')
  assert.equal((await data.findUserByEmail('alice@example.test'))!.id, 'alice')
  assert.equal(await data.findUserByEmail('Alice@Example.test'), null)
})
