import { test, before, after, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { createLocalJWKSet, decodeJwt, jwtVerify } from 'jose'
import { NextRequest } from 'next/server'

type TestSession = {
  user: { id: string; email?: string }
  currentTenantId?: string | null
  isPlatformAdmin?: boolean
  mfaPending?: boolean
  authTime?: number
} | null
let session: TestSession = null
const issuer = 'https://idp.example.test'
Object.assign(process.env, {
  NEXTAUTH_URL: issuer, OAUTH_ISSUER_URL: issuer,
  NEXTAUTH_SECRET: 'test-secret-32-characters-minimum-for-oauth',
  SECRETS_ENCRYPTION_KEY: 'a'.repeat(64), RATE_LIMIT_PEPPER: 'b'.repeat(64),
  ALLOW_SELF_SERVICE_TENANT_CREATE: 'true',
})
delete process.env.OAUTH_RSA_PRIVATE_KEY_B64
delete process.env.ENFORCE_RBAC_ON_WRITE
mock.module('../src/lib/run-after.ts', { namedExports: { runAfter: () => {} } })
mock.module('../src/auth.ts', { namedExports: { auth: async () => session } })

const users = await import('../src/app/api/users/route.ts')
const user = await import('../src/app/api/users/[id]/route.ts')
const roles = await import('../src/app/api/roles/route.ts')
const role = await import('../src/app/api/roles/[id]/route.ts')
const tenants = await import('../src/app/api/tenants/route.ts')
const applications = await import('../src/app/api/applications/route.ts')
const application = await import('../src/app/api/applications/[id]/route.ts')
const oauth = await import('../src/app/api/applications/[id]/oauth/route.ts')
const systemConfig = await import('../src/app/api/system-config/route.ts')
const ownerLifecycle = await import('../src/app/api/tenants/[tenantId]/lifecycle/route.ts')
const platformLifecycle = await import('../src/app/api/platform/tenants/[tenantId]/lifecycle/route.ts')
const mfa = await import('../src/app/api/auth/mfa/verify/route.ts')
const { GET: authorize } = await import('../src/app/oauth/authorize/route.ts')
const { POST: consent } = await import('../src/app/api/oauth/consent/route.ts')
const { POST: token } = await import('../src/app/oauth/token/route.ts')
const { GET: userinfo } = await import('../src/app/oauth/userinfo/route.ts')
const { POST: introspect } = await import('../src/app/oauth/introspect/route.ts')
const { GET: health } = await import('../src/app/api/health/route.ts')
const jwt = await import('../src/lib/oauth2/jwt-as.ts')
const data = await import('../src/lib/data-access.ts')
const security = await import('../src/lib/security-data-access.ts')
const { failureLimitExceeded, passwordFailureLimits, recordFailure } = await import('../src/lib/failure-limit.ts')
const { redirectUriProblem } = await import('../src/lib/oauth2/client-uris.ts')
const { sealSecret } = await import('../src/lib/secrets-aead.ts')
const { default: otplib } = await import('otplib')

const globals = globalThis as unknown as { libsql?: Client }
const redirectUri = 'https://shop.example.test/callback'
const verifier = 'a'.repeat(43)
const challenge = createHash('sha256').update(verifier).digest('base64url')
let db: Client
let directory: string
let pem: string

const newPem = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const q = (sql: string, args: (string | number)[] = []) => db.execute({ sql, args })
const one = async (sql: string, args: (string | number)[] = []) => (await q(sql, args)).rows[0]
const json = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`${issuer}/api/test`, { method, headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const form = (path: string, values: Record<string, string>, headers: Record<string, string> = {}) =>
  new NextRequest(`${issuer}${path}`, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(values) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const tenantCtx = (tenantId: string) => ({ params: Promise.resolve({ tenantId }) })
const as = (id: string, currentTenantId: string | null = null, extra: object = {}) => {
  session = { user: { id, email: `${id}@example.test` }, currentTenantId, ...extra }
}

/** 以 alice 的身份新建组织、应用和客户端，返回后续步骤需要的标识 */
async function createProject(slug: string, oauthBody: Record<string, unknown> = {}) {
  as('alice')
  const created = await tenants.POST(json('POST', { name: slug, slug }))
  assert.equal(created.status, 201)
  const tenantId = (await created.json()).tenant.id as string
  as('alice', tenantId)
  const app = await applications.POST(json('POST', { name: 'Shop', code: 'shop' }))
  assert.equal(app.status, 201)
  const appId = (await app.json()).id as string
  const client = await oauth.POST(json('POST', { name: 'Shop', clientId: `client-${slug}`, redirectUris: [redirectUri],
    allowedScopes: 'openid email offline_access permissions', confidential: true, grantRefreshToken: true, ...oauthBody }), ctx(appId))
  assert.equal(client.status, 201)
  const dto = await client.json()
  return { tenantId, appId, clientId: dto.clientId as string, secret: dto.clientSecret as string }
}
type Project = Awaited<ReturnType<typeof createProject>>

const authorizeParams = (p: Project) => ({ client_id: p.clientId, redirect_uri: redirectUri, response_type: 'code',
  scope: 'openid email offline_access permissions', state: 's', code_challenge: challenge, code_challenge_method: 'S256' })
const errorOf = (res: Response) => new URL(res.headers.get('location')!).searchParams.get('error')
const approve = (p: Project, extra: Record<string, string> = {}) =>
  consent(form('/api/oauth/consent', { ...authorizeParams(p), ...extra, action: 'approve' }, { origin: issuer }))
const exchange = (p: Project, code: string, secret = p.secret) => token(form('/oauth/token', { client_id: p.clientId,
  client_secret: secret, grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }))
const refresh = (p: Project, refresh_token: string, secret = p.secret) => token(form('/oauth/token', { client_id: p.clientId,
  client_secret: secret, grant_type: 'refresh_token', refresh_token }))
const readUserinfo = (accessToken: string) => userinfo(new NextRequest(`${issuer}/oauth/userinfo`, {
  headers: { authorization: `Bearer ${accessToken}` } }))
async function login(p: Project, userId: string) {
  as(userId)
  const code = new URL((await approve(p)).headers.get('location')!).searchParams.get('code')
  assert.ok(code)
  const res = await exchange(p, code)
  assert.equal(res.status, 200)
  return await res.json() as { access_token: string; refresh_token: string; id_token: string }
}

before(async () => {
  pem = newPem()
  directory = await mkdtemp(join(tmpdir(), 'profilehub-multi-project-'))
  db = createClient({ url: `file:${join(directory, 'test.db')}` }); globals.libsql = db
  await db.executeMultiple(await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8'))
})
beforeEach(async () => {
  process.env.OAUTH_RSA_PRIVATE_KEY_PEM = pem
  delete process.env.OAUTH_RSA_KID
  delete process.env.OAUTH_RSA_EXTRA_KEYS
  for (const table of ['OAuth2RefreshToken', 'OAuth2AuthorizationCode', 'Application', 'Role', 'UserTenant', 'User', 'RateLimitBucket']) {
    await q(`DELETE FROM "${table}"`)
  }
  await q(`DELETE FROM "Tenant" WHERE "id" <> 'tenant_default'`)
  for (const id of ['alice', 'bob', 'carol']) {
    await q('INSERT INTO "User" (id,name,email,password) VALUES (?,?,?,?)', [id, id, `${id}@example.test`, 'stored-password'])
  }
})
after(async () => { db?.close(); delete globals.libsql; if (directory) await rm(directory, { recursive: true, force: true }) })

test('a new organization is usable right away but cannot touch deployment-wide settings', async () => {
  const p = await createProject('fresh')
  assert.equal((await roles.GET(json('GET'))).status, 200)
  assert.equal((await systemConfig.PUT(json('PUT', { configs: [] }))).status, 403)
  // 重复初始化不产生重复数据
  const before = await one('SELECT COUNT(*) AS n FROM "Permission"')
  const { bootstrapConsoleForTenant } = await import('../src/lib/console-bootstrap.ts')
  await bootstrapConsoleForTenant(db, p.tenantId, 'alice')
  assert.equal(Number((await one('SELECT COUNT(*) AS n FROM "Permission"')).n), Number(before.n))
})

test('organization creation leaves nothing behind when it fails', async () => {
  as('alice')
  await createProject('taken')
  as('alice')
  assert.equal((await tenants.POST(json('POST', { name: 'taken', slug: 'taken' }))).status, 400)
  assert.equal(Number((await one(`SELECT COUNT(*) AS n FROM "Tenant" WHERE "slug" = 'taken'`)).n), 1)
})

test('user and role APIs never return password data', async () => {
  const p = await createProject('hashes')
  for (const res of [await users.GET(json('GET')), await user.GET(json('GET'), ctx('alice')), await roles.GET(json('GET'))]) {
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.ok(text.includes('alice'))
    assert.ok(!text.includes('password') && !text.includes('stored-password'))
  }
  assert.ok(p.tenantId)
})

test('a project permission that reuses a console code grants nothing in the console', async () => {
  const p = await createProject('codes')
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob',?,'member')`, [p.tenantId])
  await q(`INSERT INTO "Feature" (id,name,code,"applicationId") VALUES ('f','Orders','orders',?)`, [p.appId])
  await q(`INSERT INTO "Permission" (id,name,code,"featureId") VALUES ('p','Create role','role:create','f')`)
  await q(`INSERT INTO "Role" (id,name,"tenantId") VALUES ('clerk','店员',?)`, [p.tenantId])
  await q(`INSERT INTO "RolePermission" ("roleId","permissionId") VALUES ('clerk','p')`)
  await q(`INSERT INTO "UserRole" ("userId","roleId") VALUES ('bob','clerk')`)
  as('bob', p.tenantId)
  assert.equal((await roles.POST(json('POST', { name: 'x' }))).status, 403)
  assert.deepEqual(await data.listTenantPermissionCodesForUser('bob', p.tenantId), [])

  // 同一权限码对业务项目自身可见，且不含控制台或其他应用的数据
  const tokens = await login(p, 'bob')
  const claims = await (await readUserinfo(tokens.access_token)).json()
  assert.deepEqual([claims.permissions, claims.roles], [['role:create'], ['店员']])
  const active = await (await introspect(form('/oauth/introspect', { client_id: p.clientId, client_secret: p.secret, token: tokens.access_token }))).json()
  assert.deepEqual(active.permissions, ['role:create'])
  const owner = await (await readUserinfo((await login(p, 'alice')).access_token)).json()
  assert.deepEqual([owner.permissions, owner.roles], [[], []])
})

test('the console application cannot be renamed away, deleted or impersonated', async () => {
  const p = await createProject('reserved')
  const app = (await one(`SELECT "id" FROM "Application" WHERE "tenantId" = ? AND "code" = 'rbac-admin'`, [p.tenantId]))!
  const id = String(app.id)
  assert.equal((await application.PUT(json('PUT', { name: 'Console', code: 'renamed' }), ctx(id))).status, 403)
  assert.equal((await application.DELETE(json('DELETE'), ctx(id))).status, 403)
  assert.equal((await application.PUT(json('PUT', { name: 'Console', code: 'rbac-admin' }), ctx(id))).status, 200)
  assert.equal((await applications.POST(json('POST', { name: 'Fake', code: 'rbac-admin' }))).status, 400)
  assert.equal((await application.PUT(json('PUT', { name: 'Shop', code: 'rbac-admin' }), ctx(p.appId))).status, 403)
})

test('an organization admin edits roles of a shared account but not its global identity', async () => {
  const p = await createProject('shared')
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob',?,'member'),('bob','tenant_default','member'),('carol',?,'member')`, [p.tenantId, p.tenantId])
  const same = { name: 'bob', email: 'bob@example.test', status: true, roleIds: [] }
  assert.equal((await user.PUT(json('PUT', { ...same, tenantRole: 'admin' }), ctx('bob'))).status, 200)
  assert.equal(await data.getUserTenantRole('bob', p.tenantId), 'admin')
  for (const change of [{ password: 'new-password' }, { email: 'x@example.test' }, { status: false }, { name: 'x' }]) {
    const res = await user.PUT(json('PUT', { ...same, ...change, tenantRole: 'member' }), ctx('bob'))
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'forbidden_shared_identity')
  }
  assert.equal(await data.getUserTenantRole('bob', p.tenantId), 'admin', '被拒绝的请求不应部分生效')

  as('bob', p.tenantId)
  await q(`INSERT INTO "UserRole" ("userId","roleId") SELECT 'bob', id FROM "Role" WHERE "tenantId" = ?`, [p.tenantId])
  assert.equal((await user.PUT(json('PUT', { name: 'alice', email: 'alice@example.test', password: 'new-password' }), ctx('alice'))).status, 403)

  // 只属于本组织的账号仍可由管理员维护；停用后会话与刷新令牌一并失效
  await q(`UPDATE "User" SET "managedByTenantId" = ? WHERE id = 'carol'`, [p.tenantId])
  const tokens = await login(p, 'carol')
  as('alice', p.tenantId)
  const before = await security.getSessionAccountState('carol')
  assert.equal((await user.PUT(json('PUT', { name: 'carol', email: 'carol@example.test', status: false }), ctx('carol'))).status, 200)
  const state = await security.getSessionAccountState('carol')
  assert.equal(state?.active, false)
  assert.equal(state?.credentialVersion, before!.credentialVersion + 1)
  assert.equal((await refresh(p, tokens.refresh_token)).status, 400)
  assert.equal((await readUserinfo(tokens.access_token)).status, 401)
})

test('only the organization that created an account manages it, until the person joins or leaves', async () => {
  const p = await createProject('manage')
  const other = await createProject('manage-other')
  const identity = { name: 'Dana', email: 'dana@example.test' }
  as('alice', p.tenantId)
  const dana = String((await (await users.POST(json('POST', { ...identity, password: 'first-password' }))).json()).id)
  const edit = async (tenantId: string, change: object) => {
    as('alice', tenantId)
    return (await user.PUT(json('PUT', { ...identity, ...change }), ctx(dana))).status
  }
  const invite = async (tenantId: string) => {
    const { plainToken } = await data.createInvitationRecord({ tenantId, inviterUserId: 'alice',
      expiresAtIso: new Date(Date.now() + 60_000).toISOString(), emailConstraint: null })
    assert.equal((await data.consumeInvitationByPlainToken(plainToken, dana, identity.email)).ok, true)
  }
  const editable = async (tenantId: string) => {
    as('alice', tenantId)
    const list = await (await users.GET(json('GET'))).json() as { id: string; identityEditable: boolean }[]
    return Object.fromEntries(list.map((u) => [u.id, u.identityEditable]))
  }
  assert.equal(await edit(p.tenantId, { password: 'second-password' }), 200)
  assert.deepEqual(await editable(p.tenantId), { alice: true, [dana]: true })

  await data.removeUserFromTenant(p.tenantId, dana)
  await invite(other.tenantId)
  for (const change of [{ password: 'taken-over' }, { email: 'x@example.test' }, { status: false }]) {
    assert.equal(await edit(other.tenantId, change), 403)
  }
  assert.deepEqual(await editable(other.tenantId), { alice: true, [dana]: false })
  await data.removeUserFromTenant(other.tenantId, dana)
  await invite(p.tenantId)
  assert.equal(await edit(p.tenantId, { password: 'taken-back' }), 403, '重新加入原组织也不恢复管理权')
})

test('omitted fields keep their value and invalid input is rejected with 400', async () => {
  const p = await createProject('partial')
  assert.equal((await application.PUT(json('PUT', { name: 'Shop', code: 'shop', status: false }), ctx(p.appId))).status, 200)
  const renamed = await (await application.PUT(json('PUT', { name: 'Shop 2', code: 'shop' }), ctx(p.appId))).json()
  assert.deepEqual([renamed.name, renamed.status], ['Shop 2', false])
  const adminRole = String((await one('SELECT id FROM "Role" WHERE "tenantId" = ?', [p.tenantId])).id)
  assert.equal((await (await role.PUT(json('PUT', { name: 'Admins' }), ctx(adminRole))).json()).permissions.length, 22)

  const put = (body: object) => oauth.PUT(json('PUT', body), ctx(p.appId))
  assert.equal((await put({ logoUrl: 'https://shop.example.test/logo.png', accessPolicy: 'tenant_members' })).status, 200)
  const dto = await (await put({ redirectUris: [redirectUri, 'http://localhost:5173/callback'] })).json()
  assert.deepEqual([dto.logoUrl, dto.accessPolicy, dto.redirectUris.length], ['https://shop.example.test/logo.png', 'tenant_members', 2])
  for (const body of [{ redirectUris: ['not a url'] }, { redirectUris: [] }, { policyUri: 'javascript:alert(1)' }, { clientSecret: 'short' }]) {
    assert.equal((await put(body)).status, 400)
  }
  for (const body of [{}, { name: ' ', code: 'x' }, { name: 'x' }]) assert.equal((await applications.POST(json('POST', body))).status, 400)
  assert.equal((await users.POST(json('POST', { name: 'x', email: 'nope' }))).status, 400)
  assert.equal((await roles.POST(new NextRequest(`${issuer}/api/roles`, { method: 'POST', body: '{' }))).status, 400)
})

test('redirect URI rules cover web, local and native apps', () => {
  for (const uri of [redirectUri, 'http://localhost:3000/cb', 'http://127.0.0.1/cb', 'http://[::1]:8080/cb', 'com.example.app:/cb']) {
    assert.equal(redirectUriProblem(uri), null, uri)
  }
  for (const uri of ['http://shop.example.test/cb', 'https://*.example.test/cb', 'https://a.test/cb#x', 'https://u:p@a.test/', 'javascript:alert(1)', 'data:text/html,x', '/relative']) {
    assert.notEqual(redirectUriProblem(uri), null, uri)
  }
})

test('disabling an application stops authorization, exchange, refresh and existing access tokens', async () => {
  const p = await createProject('disabled')
  const tokens = await login(p, 'bob')
  const pending = new URL((await approve(p)).headers.get('location')!).searchParams.get('code')!
  await q('UPDATE "Application" SET "status" = 0 WHERE id = ?', [p.appId])
  assert.equal(errorOf(await authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams(authorizeParams(p))}`))), 'unauthorized_client')
  assert.equal(errorOf(await approve(p)), 'unauthorized_client')
  assert.equal((await exchange(p, pending)).status, 400)
  assert.equal((await refresh(p, tokens.refresh_token)).status, 400)
  assert.equal((await readUserinfo(tokens.access_token)).status, 401)
  await q('UPDATE "Application" SET "status" = 1 WHERE id = ?', [p.appId])
  assert.equal((await refresh(p, tokens.refresh_token)).status, 200, '重新启用后原刷新令牌仍可用')
})

test('member-only applications reject outsiders and cut off removed members', async () => {
  const p = await createProject('members', { accessPolicy: 'tenant_members' })
  as('bob')
  assert.equal(errorOf(await authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams(authorizeParams(p))}`))), 'access_denied')
  assert.equal(errorOf(await approve(p)), 'access_denied')
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob',?,'member'),('bob','tenant_default','member')`, [p.tenantId])
  const tokens = await login(p, 'bob')
  await data.removeUserFromTenant(p.tenantId, 'bob')
  assert.equal((await refresh(p, tokens.refresh_token)).status, 400)
  assert.equal((await readUserinfo(tokens.access_token)).status, 401)
})

test('client secrets rotate with an optional overlap', async () => {
  const p = await createProject('secrets')
  const usable = async (secret: string) =>
    (await introspect(form('/oauth/introspect', { client_id: p.clientId, client_secret: secret, token: 'x' }))).status === 200
  const rotate = async (body: object) => (await oauth.PUT(json('PUT', { regenerateSecret: true, ...body }), ctx(p.appId))).json()
  const second = await rotate({ secretGraceHours: 24 })
  assert.ok(second.previousSecretExpiresAt)
  assert.deepEqual([await usable(p.secret), await usable(second.clientSecret)], [true, true])
  await q(`UPDATE "OAuth2Client" SET "previousClientSecretExpiresAt" = '2000-01-01T00:00:00.000Z' WHERE "clientId" = ?`, [p.clientId])
  assert.equal(await usable(p.secret), false)
  const third = await rotate({})
  assert.deepEqual([await usable(second.clientSecret), await usable(third.clientSecret)], [false, true])
})

test('repeated client authentication failures are throttled per client', async () => {
  const p = await createProject('throttle')
  const attempt = (secret: string) => introspect(form('/oauth/introspect', { client_id: p.clientId, client_secret: secret, token: 'x' }))
  for (let i = 0; i < 30; i++) assert.equal((await attempt('wrong')).status, 401)
  const blocked = await attempt(p.secret)
  assert.equal(blocked.status, 429)
  assert.ok(Number(blocked.headers.get('retry-after')) > 0)
})

test('password failures are limited per account and address', async () => {
  const limits = passwordFailureLimits('Bob@example.test', '192.0.2.1')
  for (let i = 0; i < 10; i++) { assert.equal(await failureLimitExceeded(limits), null); await recordFailure(limits) }
  assert.ok(await failureLimitExceeded(passwordFailureLimits('bob@example.test', '192.0.2.1')))
  assert.equal(await failureLimitExceeded(passwordFailureLimits('bob@example.test', '192.0.2.2')), null)
})

test('signing keys can be replaced while the previous public key stays published', async () => {
  const oldToken = await jwt.signIdToken({ sub: 'alice', aud: 'client', issuedAt: Math.floor(Date.now() / 1000) })
  const oldAccess = await jwt.signAccessToken({ sub: 'alice', aud: 'client', scope: 'openid' })
  process.env.OAUTH_RSA_PRIVATE_KEY_PEM = newPem()
  process.env.OAUTH_RSA_EXTRA_KEYS = JSON.stringify([{ kid: 'oauth-rsa-1', key: Buffer.from(pem).toString('base64') }])
  await assert.rejects(jwt.getOAuthJwks(), /kid/, '新旧密钥同 kid 必须报错')
  process.env.OAUTH_RSA_KID = 'oauth-rsa-2'
  const jwks = await jwt.getOAuthJwks()
  assert.deepEqual(jwks.keys.map((k) => k.kid), ['oauth-rsa-2', 'oauth-rsa-1'])
  assert.ok(jwks.keys.every((k) => !('d' in k)), '不得发布私钥参数')
  for (const value of [oldToken, await jwt.signIdToken({ sub: 'alice', aud: 'client', issuedAt: Math.floor(Date.now() / 1000) })]) {
    await jwtVerify(value, createLocalJWKSet(jwks), { issuer, audience: 'client' })
    assert.equal((await jwt.verifyIdTokenHint(value)).sub, 'alice')
  }
  assert.equal((await jwt.verifyAccessToken(oldAccess)).sub, 'alice')
  delete process.env.OAUTH_RSA_EXTRA_KEYS
  await assert.rejects(jwt.verifyAccessToken(oldAccess))
})

test('deleting an application removes its tokens so a recreated client_id starts clean', async () => {
  const p = await createProject('recreate')
  const tokens = await login(p, 'alice')
  as('alice', p.tenantId)
  assert.equal((await application.DELETE(json('DELETE'), ctx(p.appId))).status, 200)
  assert.equal(Number((await one('SELECT COUNT(*) AS n FROM "OAuth2RefreshToken"')).n), 0)
  assert.equal((await readUserinfo(tokens.access_token)).status, 401)
})

test('only the platform can lift a platform suspension', async () => {
  const p = await createProject('lifecycle')
  const set = (route: typeof ownerLifecycle, body: object) => route.PATCH(json('PATCH', body), tenantCtx(p.tenantId))
  assert.equal((await set(ownerLifecycle, { suspended: true })).status, 200)
  assert.equal((await set(ownerLifecycle, { suspended: false })).status, 200)
  as('carol', null, { isPlatformAdmin: true })
  assert.equal((await set(platformLifecycle, { suspended: true })).status, 200)
  as('alice', p.tenantId)
  assert.equal((await set(ownerLifecycle, { suspended: false })).status, 403)
  as('carol', null, { isPlatformAdmin: true })
  assert.equal((await set(platformLifecycle, { suspended: false })).status, 200)
  assert.equal((await one('SELECT "platformLockedAt" FROM "Tenant" WHERE id = ?', [p.tenantId])).platformLockedAt, null)
})

test('second-factor attempts are limited per user and codes work once', async () => {
  const { authenticator } = otplib
  const secret = authenticator.generateSecret()
  await q('INSERT INTO "UserMfaSecurity" ("userId","mfaEnabled","totpSecretEnc") VALUES (?,1,?)', ['bob', sealSecret(secret, 'user:bob:totp')])
  as('bob', null, { mfaPending: true })
  const csrf = createHash('sha256').update('t' + process.env.NEXTAUTH_SECRET).digest('hex')
  const attempt = (totp: string, ip: string) => mfa.POST(json('POST', { csrfToken: 't', kind: 'totp', totp },
    { cookie: `authjs.csrf-token=t%7C${csrf}`, 'x-forwarded-for': ip }))
  const good = authenticator.generate(secret)
  assert.equal((await attempt(good, '192.0.2.1')).status, 200)
  assert.equal((await attempt(good, '192.0.2.1')).status, 400, '同一验证码不可重放')
  const bad = good === '000000' ? '111111' : '000000'
  for (let i = 2; i <= 5; i++) assert.equal((await attempt(bad, `192.0.2.${i}`)).status, 400)
  assert.equal((await attempt(bad, '192.0.2.99')).status, 429)
})

test('health reports readiness without details', async (t) => {
  assert.deepEqual(await (await health()).json(), { status: 'ok', checks: { database: 'ok', oidc: 'ok', rateLimit: 'ok' } })
  delete process.env.OAUTH_RSA_PRIVATE_KEY_PEM
  const pepper = process.env.RATE_LIMIT_PEPPER
  process.env.RATE_LIMIT_PEPPER = 'not-hex'
  t.after(() => { process.env.RATE_LIMIT_PEPPER = pepper })
  const failing = await health()
  assert.equal(failing.status, 503)
  assert.deepEqual(await failing.json(), { status: 'error', checks: { database: 'ok', oidc: 'error', rateLimit: 'error' } })
})

test('deployment upgrades old, partly migrated and empty databases, and can be repeated', async () => {
  const { deployDatabase } = await import('../scripts/deploy-db.mjs')
  const schema = await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8')
  const before010 = schema.replace(/^ +"(accessPolicy|previousClientSecret\w+|platformLockedAt|managedByTenantId|authTime|backchannelLogoutUri|platformDisabledAt)".*\n/gm, '')
    .replace(/CREATE TABLE IF NOT EXISTS "(EmailToken|OAuth2Grant|LogoutNotice)"[\s\S]*?\n\);|CREATE INDEX IF NOT EXISTS "(EmailToken|LogoutNotice)_.*/g, '')
  const columns = async (client: Client) => (await client.execute(`SELECT t.name AS t, c.name AS c FROM sqlite_master t, pragma_table_info(t.name) c
    WHERE t.type = 'table' AND t.name NOT IN ('SchemaMigration','sqlite_sequence') ORDER BY 1, 2`)).rows.map((r) => `${r.t}.${r.c}`)
  const count = async (client: Client, table: string) => Number((await client.execute(`SELECT COUNT(*) AS n FROM "${table}"`)).rows[0].n)
  const withDb = async (name: string, run: (client: Client) => Promise<void>) => {
    const client = createClient({ url: `file:${join(directory, `${name}.db`)}` })
    try { await run(client) } finally { client.close() }
  }

  await withDb('old', async (old) => {
    await old.executeMultiple(before010)
    await old.executeMultiple(`INSERT INTO "User" (id,name,email) VALUES ('owner','Owner','owner@example.test');
      INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('owner','tenant_default','owner');
      INSERT INTO "Application" (id,name,code,"tenantId") VALUES ('a','a','a','tenant_default');
      INSERT INTO "OAuth2Client" (id,"applicationId","clientId","redirectUrisJson") VALUES ('o','a','c','[]');`)
    await old.execute(`ALTER TABLE "Tenant" ADD COLUMN "platformLockedAt" DATETIME`)
    await deployDatabase(old, () => {})
    assert.deepEqual(await columns(old), await columns(db))
    assert.equal((await old.execute('SELECT "accessPolicy" FROM "OAuth2Client"')).rows[0].accessPolicy, 'anyone')
    assert.deepEqual([await count(old, 'Permission'), await count(old, 'RolePermission'), await count(old, 'UserRole')], [22, 22, 1])
    await deployDatabase(old, () => {})
    assert.deepEqual([await count(old, 'SchemaMigration'), await count(old, 'Application'), await count(old, 'Permission')], [4, 2, 22])
    // 升级前登录过哪些应用没有记录，按全部登录过处理
    assert.equal(await count(old, 'OAuth2Grant'), 1)
  })
  await withDb('empty', async (empty) => {
    await deployDatabase(empty, () => {})
    await deployDatabase(empty, () => {})
    assert.deepEqual(await columns(empty), await columns(db))
  })
  await withDb('ancient', async (ancient) => {
    await ancient.execute('CREATE TABLE "User" ("id" TEXT PRIMARY KEY)')
    await assert.rejects(deployDatabase(ancient, () => {}), /009/)
    assert.equal((await ancient.execute(`SELECT 1 FROM sqlite_master WHERE name = 'SchemaMigration'`)).rows.length, 0)
  })
})

test('applications can require a fresh sign-in and verify when it happened', async () => {
  const p = await createProject('reauth')
  const now = Math.floor(Date.now() / 1000)
  const authorizeWith = async (extra: Record<string, string>) =>
    new URL((await authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams({ ...authorizeParams(p), ...extra })}`))).headers.get('location')!)
  const withAuthTime = (authTime?: number) => as('bob', null, authTime === undefined ? {} : { authTime })

  withAuthTime(now - 3600)
  assert.equal((await authorizeWith({})).pathname, '/oauth/consent')
  assert.equal((await authorizeWith({ max_age: '7200' })).pathname, '/oauth/consent')
  const mustSignIn: Record<string, string>[] = [{ prompt: 'login' }, { max_age: '60' }, { max_age: '0' }, { prompt: 'login consent' },
    { prompt: 'login', login_after: String(now - 3600) }, { prompt: 'login', login_after: String(now + 60) }]
  for (const extra of mustSignIn) {
    const login = await authorizeWith(extra)
    assert.deepEqual([login.pathname, login.searchParams.get('reauth')], ['/login', '1'], JSON.stringify(extra))
  }
  withAuthTime(undefined)
  assert.equal((await authorizeWith({ max_age: '7200' })).pathname, '/login', '没有登录时间的旧会话须重新登录')
  assert.equal((await authorizeWith({ max_age: '-1' })).searchParams.get('error'), 'invalid_request')
  assert.equal((await authorizeWith({ prompt: 'select_account' })).searchParams.get('error'), 'invalid_request')

  // 重新登录后带着本站写入的时间回来，不再重复要求；同意时再次检查
  withAuthTime(now - 3600)
  const callback = new URL((await authorizeWith({ prompt: 'login' })).searchParams.get('callbackUrl')!, issuer)
  const back = Object.fromEntries(callback.searchParams)
  assert.equal(new URL((await approve(p, back)).headers.get('location')!).pathname, '/login')
  withAuthTime(Number(back.login_after))
  assert.equal((await authorizeWith(back)).pathname, '/oauth/consent')
  const code = new URL((await approve(p, back)).headers.get('location')!).searchParams.get('code')!
  const tokens = await (await exchange(p, code)).json()
  assert.equal(decodeJwt(tokens.id_token).auth_time, Number(back.login_after))
  assert.ok(await one('SELECT 1 FROM "OAuth2Grant" WHERE "userId" = ? AND "clientId" = ?', ['bob', p.clientId]))
  const refreshed = await (await refresh(p, tokens.refresh_token)).json()
  assert.equal(decodeJwt(refreshed.id_token).auth_time, undefined)
})

test('the account notice address follows the redirect URIs and is advertised', async () => {
  const uri = 'https://shop.example.test/logout'
  const p = await createProject('notice', { backchannelLogoutUri: uri })
  as('alice', p.tenantId)
  const update = (body: object) => oauth.PUT(json('PUT', body), ctx(p.appId))
  const stored = async () => (await one('SELECT "backchannelLogoutUri" AS uri FROM "OAuth2Client" WHERE "clientId" = ?', [p.clientId])).uri
  assert.equal((await (await update({ name: 'Renamed' })).json()).backchannelLogoutUri, uri)
  assert.equal((await update({ redirectUris: ['https://moved.example.test/callback'] })).status, 400)
  assert.equal(await stored(), uri)
  assert.equal((await update({ backchannelLogoutUri: '' })).status, 200)
  assert.equal(await stored(), null)
})
