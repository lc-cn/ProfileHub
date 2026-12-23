import { test, before, after, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { createLocalJWKSet, decodeJwt, jwtVerify } from 'jose'
import { NextRequest, NextResponse } from 'next/server'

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
const permissions = await import('../src/app/api/permissions/route.ts')
const permission = await import('../src/app/api/permissions/[id]/route.ts')
const features = await import('../src/app/api/features/route.ts')
const feature = await import('../src/app/api/features/[id]/route.ts')
const assignments = await import('../src/app/api/applications/[id]/assignments/route.ts')
const assignment = await import('../src/app/api/applications/[id]/assignments/[userId]/route.ts')
const roleChanges = await import('../src/app/api/role-changes/route.ts')
const manifestRoute = await import('../src/app/api/applications/[id]/manifest/route.ts')
const holdersRoute = await import('../src/app/api/applications/[id]/permission-holders/route.ts')
const accessRoute = await import('../src/app/api/users/[id]/access/route.ts')
const tenants = await import('../src/app/api/tenants/route.ts')
const applications = await import('../src/app/api/applications/route.ts')
const application = await import('../src/app/api/applications/[id]/route.ts')
const connectedApps = await import('../src/app/api/profile/applications/route.ts')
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
const { GET: cron } = await import('../src/app/api/cron/logout-notices/route.ts')
const jwt = await import('../src/lib/oauth2/jwt-as.ts')
const data = await import('../src/lib/data-access.ts')
const security = await import('../src/lib/security-data-access.ts')
const { failureLimitExceeded, passwordFailureLimits, recordFailure } = await import('../src/lib/failure-limit.ts')
const { loginApplication } = await import('../src/lib/oauth2/login-application.ts')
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
  consent(form('/api/oauth/consent', { ...authorizeParams(p), account: session?.user.id ?? '', ...extra, action: 'approve' }, { origin: issuer }))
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
  await q(`INSERT INTO "Role" (id,name,code,"tenantId","applicationId") VALUES ('clerk','店员','clerk',?,?)`, [p.tenantId, p.appId])
  await q(`INSERT INTO "RolePermission" ("roleId","permissionId") VALUES ('clerk','p')`)
  await q(`INSERT INTO "UserRole" ("userId","roleId") VALUES ('bob','clerk')`)
  as('bob', p.tenantId)
  assert.equal((await roles.POST(json('POST', { name: 'x' }))).status, 403)
  assert.deepEqual(await data.listTenantPermissionCodesForUser('bob', p.tenantId), [])

  // 同一权限码对业务项目自身可见，且不含控制台或其他应用的数据
  const tokens = await login(p, 'bob')
  const claims = await (await readUserinfo(tokens.access_token)).json()
  assert.deepEqual([claims.permissions, claims.roles, claims.role_codes], [['role:create'], ['店员'], ['clerk']])
  const active = await (await introspect(form('/oauth/introspect', { client_id: p.clientId, client_secret: p.secret, token: tokens.access_token }))).json()
  assert.deepEqual(active.permissions, ['role:create'])
  const owner = await (await readUserinfo((await login(p, 'alice')).access_token)).json()
  assert.deepEqual([owner.permissions, owner.roles, owner.role_codes], [[], [], []])
})

test('a password set by an administrator resets email verification, other edits and own changes do not', async () => {
  const p = await createProject('verified')
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob',?,'member')`, [p.tenantId])
  await q(`UPDATE "User" SET "emailVerified" = '2026-01-01', "managedByTenantId" = ? WHERE id = 'bob'`, [p.tenantId])
  const verified = async () => (await (await readUserinfo((await login(p, 'bob')).access_token)).json()).email_verified
  const edit = async (extra: object) => {
    as('alice', p.tenantId)
    const res = await user.PUT(json('PUT', { name: 'bob', email: 'bob@example.test', status: true, roleIds: [], ...extra }), ctx('bob'))
    assert.equal(res.status, 200)
  }
  await edit({ name: 'Bobby' })
  assert.equal(await verified(), true)
  await data.changeUserPassword('bob', 'chosen-by-bob')
  assert.equal(await verified(), true)
  await edit({ password: 'set-by-admin' })
  assert.equal(await verified(), false)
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
  const shown = await authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams(authorizeParams(p))}`))
  assert.equal(new URL(shown.headers.get('location')!).pathname, '/oauth/consent', '先到同意页说明原因，可以换账号')
  assert.equal(errorOf(await approve(p)), 'access_denied', '提交同意仍被拒绝')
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
  const before010 = schema.replace(/^ +"(accessPolicy|previousClientSecret\w+|platformLockedAt|managedByTenantId|authTime|backchannelLogoutUri|platformDisabledAt|permissionManifestJson|disabledAt)".*\n/gm, '')
    .replace(/CREATE TABLE IF NOT EXISTS "Role" \([^;]+;/, (table) => table.replace(/^ +"(applicationId|code|isDefault)".*\n/gm, '').replace(/,\n +CONSTRAINT "Role_applicationId_fkey".*/, ''))
    .replace(/CREATE[^;]+"RoleChangeLog"[^;]+;/g, '')
    .replace(/CREATE UNIQUE INDEX IF NOT EXISTS "Role_applicationId_name_key"[^;]+;/, 'CREATE UNIQUE INDEX "Role_tenantId_name_key" ON "Role"("tenantId", "name");')
    .replace(/CREATE[^;]+"Role_(applicationId_code_key|applicationId_default_key|tenantId_idx)"[^;]+;/g, '')
    .replace(/CREATE TABLE IF NOT EXISTS "UserRole" \([^;]+;/, (table) => table.replace(/^ +"expiresAt".*\n/m, ''))
    .replace(/CREATE[^;]+"UserRole_expiresAt_idx"[^;]+;/, '')
    .replace(/CREATE TABLE IF NOT EXISTS "(EmailToken|OAuth2Grant|OAuth2Consent|LogoutNotice)"[\s\S]*?\n\);|CREATE INDEX IF NOT EXISTS "(EmailToken|LogoutNotice)_.*/g, '')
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
    assert.deepEqual([await count(old, 'SchemaMigration'), await count(old, 'Application'), await count(old, 'Permission')], [11, 2, 22])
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
  assert.equal((await authorizeWith({ prompt: 'select_account' })).pathname, '/oauth/consent')

  // 同意页显示的账号与当前账号不同（例如在其他标签页换了账号）时不授权，回到同意页重新确认
  withAuthTime(now)
  for (const account of ['alice', '']) {
    const again = new URL((await approve(p, { account })).headers.get('location')!)
    assert.deepEqual([again.origin, again.pathname, again.searchParams.has('code'), again.searchParams.get('client_id')], [issuer, '/oauth/consent', false, p.clientId])
  }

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

test('an app can name the account it expects, and the user is asked once when another one is current', async () => {
  const { signInOnResponse } = await import('../src/lib/browser-accounts.ts')
  const p = await createProject('hint')
  const now = Math.floor(Date.now() / 1000)
  let cookie = ''
  for (const sub of ['alice', 'bob']) {
    const res = NextResponse.json({})
    await signInOnResponse(new NextRequest(issuer, { headers: { cookie } }), res, { sub, credentialVersion: 0, authTime: now, currentTenantId: null })
    cookie = res.cookies.getAll().map((c) => `${c.name}=${c.value}`).join('; ')
  }
  as('bob', null, { authTime: now })
  const visit = async (extra: Record<string, string>) =>
    new URL((await authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams({ ...authorizeParams(p), ...extra })}`, { headers: { cookie } }))).headers.get('location')!)
  const chooser = await visit({ max_age: '600', login_hint: 'alice' })
  assert.deepEqual([chooser.pathname, chooser.searchParams.get('reauth')], ['/login', '1'])
  const back = Object.fromEntries(new URL(chooser.searchParams.get('callbackUrl')!, issuer).searchParams)
  assert.deepEqual([back.login_hint, back.max_age], ['alice', '600'])
  assert.equal((await visit(back)).pathname, '/oauth/consent', '用户选过后不再打断')
  const undisturbed: Record<string, string>[] = [{ max_age: '600', login_hint: 'bob' }, { max_age: '600', login_hint: 'nobody' }, { login_hint: 'alice' }]
  for (const extra of undisturbed) {
    assert.equal((await visit(extra)).pathname, '/oauth/consent', JSON.stringify(extra))
  }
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

test('upgrading splits mixed roles by application without changing what anyone may do', async () => {
  const { deployDatabase } = await import('../scripts/deploy-db.mjs')
  const schema = await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8')
  const client = createClient({ url: `file:${join(directory, 'roles.db')}` })
  try {
    await client.executeMultiple(schema)
    // 退回到 014 之前的角色结构
    await client.executeMultiple(`DROP TABLE "RoleChangeLog"; DROP INDEX "Role_applicationId_name_key"; DROP INDEX "Role_applicationId_code_key";
      DROP TABLE "Role";
      CREATE TABLE "Role" ("id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "description" TEXT,
        "tenantId" TEXT NOT NULL REFERENCES "Tenant" ("id") ON DELETE CASCADE,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE UNIQUE INDEX "Role_tenantId_name_key" ON "Role"("tenantId", "name");
      INSERT INTO "Tenant" (id,name,slug) VALUES ('t2','T2','t2'),('t3','T3','t3');
      INSERT INTO "User" (id,name,email) VALUES ('u1','U1','u1@example.test'),('u2','U2','u2@example.test'),('u3','U3','u3@example.test'),('u4','U4','u4@example.test');
      INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('u1','tenant_default','owner'),('u2','tenant_default','admin'),('u3','t2','owner'),('u4','t3','owner');
      INSERT INTO "Application" (id,name,code,"tenantId") VALUES ('console','Console','rbac-admin','tenant_default'),
        ('a','A','a','tenant_default'),('b','B','b','tenant_default'),('c','C','c','t2'),('console2','Console','rbac-admin','t2'),('console3','Console','rbac-admin','t3');
      INSERT INTO "Feature" (id,name,code,"applicationId") VALUES ('fc','f','f','console'),('fa','f','f','a'),('fb','f','f','b'),('f2','f','f','c'),('f3','f','f','console3');
      INSERT INTO "Permission" (id,name,code,"featureId") VALUES ('pc1','x','role:update','fc'),('pc2','x','user:read','fc'),
        ('pa','x','order:read','fa'),('pb','x','order:read','fb'),('p2','x','order:read','f2'),('p3','x','role:update','f3'),('p4','x','user:update','f3');
      INSERT INTO "Role" (id,name,"tenantId") VALUES ('admin','Renamed admin','tenant_default'),('mixed','Mixed','tenant_default'),
        ('single','Single','tenant_default'),('empty','Empty','tenant_default'),('other','Mixed','t2'),('viewer','超级管理员','t2'),('admin3','超级管理员','t3');
      INSERT INTO "RolePermission" ("roleId","permissionId") VALUES ('admin','pc1'),('admin','pc2'),('admin','pa'),
        ('mixed','pa'),('mixed','pb'),('single','pb'),('other','p2'),('admin3','p3'),('admin3','p4');
      INSERT INTO "UserRole" ("userId","roleId") VALUES ('u1','admin'),('u2','mixed'),('u2','single'),('u2','empty'),('u3','other');`)
    const grants = async () => (await client.execute(`SELECT DISTINCT ur."userId" || ' ' || f."applicationId" || ' ' || p."code" AS g FROM "UserRole" ur
      JOIN "RolePermission" rp ON rp."roleId" = ur."roleId" JOIN "Permission" p ON p."id" = rp."permissionId"
      JOIN "Feature" f ON f."id" = p."featureId" ORDER BY 1`)).rows.map((r) => r.g)
    const before = await grants()
    assert.equal(before.length, 6)
    await deployDatabase(client, () => {})
    // 只有缺少控制台管理员角色的负责人会多出权限：t2 没有内置角色，t3 是移交后未获得角色的负责人
    const after = await grants()
    assert.deepEqual(after.filter((g) => !/^u[34] console/.test(String(g))), before)
    assert.deepEqual(after.filter((g) => /^u4 /.test(String(g))), ['u4 console3 role:update', 'u4 console3 user:update'])
    assert.equal(after.filter((g) => /^u3 console2 /.test(String(g))).length, 22)
    const rows = (await client.execute(`SELECT r."id", r."name", r."applicationId", r."code" FROM "Role" r WHERE r."tenantId" = 'tenant_default' OR r."applicationId" = 'c' ORDER BY r."tenantId", r."name", r."applicationId"`)).rows
    assert.deepEqual(rows.map((r) => [r.name, r.applicationId]), [['Mixed', 'c'], ['Empty', null], ['Mixed', 'a'], ['Mixed', 'b'],
      ['Renamed admin', 'a'], ['Renamed admin', 'console'], ['Single', 'b']])
    assert.deepEqual(rows.filter((r) => r.code === 'admin').map((r) => r.id), ['admin'], '改过名的管理员角色仍被识别为内置角色')
    assert.ok(rows.every((r) => r.code), '每个角色都有编码')
    const crossed = await client.execute(`SELECT 1 FROM "RolePermission" rp JOIN "Role" r ON r."id" = rp."roleId"
      JOIN "Permission" p ON p."id" = rp."permissionId" JOIN "Feature" f ON f."id" = p."featureId" WHERE f."applicationId" <> r."applicationId"`)
    assert.equal(crossed.rows.length, 0)
  } finally {
    client.close()
  }
})

/** 组织：alice 负责人，bob 管理员（持有“成员管理”控制台角色，能管理成员和角色），carol 普通成员 */
async function createTeam(slug: string) {
  const p = await createProject(slug)
  const consoleApp = String((await one(`SELECT "id" FROM "Application" WHERE "tenantId" = ? AND "code" = 'rbac-admin'`, [p.tenantId])).id)
  const builtin = String((await one(`SELECT "id" FROM "Role" WHERE "applicationId" = ? AND "code" = 'admin'`, [consoleApp])).id)
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob',?,'admin'),('carol',?,'member')`, [p.tenantId, p.tenantId])
  await q(`INSERT INTO "Feature" (id,name,code,"applicationId") VALUES ('f','Orders','orders',?)`, [p.appId])
  await q(`INSERT INTO "Permission" (id,name,code,"featureId") VALUES ('read','Read','order:read','f'),('refund','Refund','order:refund','f')`)
  const permissionIds = (await q(`SELECT p."id" FROM "Permission" p JOIN "Feature" f ON f."id" = p."featureId"
    WHERE f."applicationId" = ? AND (p."code" LIKE 'user:%' OR p."code" LIKE 'role:%' OR p."code" LIKE 'perm:%' OR p."code" LIKE 'feature:%')`, [consoleApp])).rows.map((r) => String(r.id))
  as('alice', p.tenantId)
  const manager = await roles.POST(json('POST', { applicationId: consoleApp, code: 'manager', name: '成员管理', permissionIds }))
  assert.equal(manager.status, 201)
  const managerId = (await manager.json()).id as string
  assert.equal(await assign('bob', [managerId]), 200)
  return { ...p, consoleApp, builtin, managerId, permissionIds }
}
const assign = async (id: string, roleIds: string[]) =>
  (await user.PUT(json('PUT', { name: id, email: `${id}@example.test`, roleIds }), ctx(id))).status
const codeOf = async (res: Response) => [res.status, (await res.json()).code]

test('organization admins cannot raise their own console access', async () => {
  const t = await createTeam('escalate')
  as('bob', t.tenantId)
  assert.equal(await assign('bob', [t.managerId, t.builtin]), 403)
  assert.equal(await assign('carol', [t.managerId]), 403)
  assert.equal(await assign('alice', []), 403)
  assert.equal((await users.POST(json('POST', { name: 'n', email: 'n@example.test', roleIds: [t.builtin] }))).status, 403)
  assert.equal(await one(`SELECT 1 FROM "User" WHERE email = 'n@example.test'`), undefined, '被拒绝时不留下账号')
  const all = (await q(`SELECT p."id" FROM "Permission" p JOIN "Feature" f ON f."id" = p."featureId" WHERE f."applicationId" = ?`, [t.consoleApp])).rows.map((r) => String(r.id))
  assert.deepEqual(await codeOf(await role.PUT(json('PUT', { name: '成员管理', permissionIds: all }), ctx(t.managerId))), [403, 'forbidden_console_role'])
  assert.deepEqual(await codeOf(await roles.POST(json('POST', { applicationId: t.consoleApp, code: 'x', name: 'x' }))), [403, 'forbidden_console_role'])
  assert.deepEqual(await codeOf(await role.DELETE(json('DELETE'), ctx(t.managerId))), [403, 'forbidden_console_role'])
  assert.deepEqual(await data.listTenantPermissionCodesForUser('bob', t.tenantId),
    (await q(`SELECT "code" FROM "Permission" WHERE "id" IN (${t.permissionIds.map(() => '?').join(',')}) ORDER BY 1`, t.permissionIds)).rows.map((r) => r.code))

  // 不能借重设密码接管持有控制台角色的账号；负责人仍可维护
  as('alice', t.tenantId)
  const eve = String((await (await users.POST(json('POST', { name: 'eve', email: 'eve@example.test', password: 'first', roleIds: [t.builtin] }))).json()).id)
  const reset = () => user.PUT(json('PUT', { name: 'eve', email: 'eve@example.test', password: 'taken' }), ctx(eve))
  as('bob', t.tenantId)
  assert.deepEqual(await codeOf(await reset()), [403, 'forbidden_console_identity'])
  const listed = await (await users.GET(json('GET'))).json() as { id: string; identityEditable: boolean }[]
  assert.equal(listed.find((u) => u.id === eve)?.identityEditable, false)
  as('alice', t.tenantId)
  assert.equal((await reset()).status, 200)
})

test('accounts about to take over the organization are maintained by the owner only', async () => {
  const t = await createTeam('incoming')
  const created = await users.POST(json('POST', { name: 'dan', email: 'dan@example.test', password: 'first' }))
  const dan = String((await created.json()).id)
  const edit = () => user.PUT(json('PUT', { name: 'dan', email: 'dan@example.test', password: 'other' }), ctx(dan))
  as('bob', t.tenantId)
  assert.equal((await edit()).status, 200)
  await data.createOwnerTransferRequest(t.tenantId, 'alice', dan, new Date(Date.now() + 60_000).toISOString())
  assert.deepEqual(await codeOf(await edit()), [403, 'forbidden_console_identity'])
  as('alice', t.tenantId)
  assert.equal((await edit()).status, 200)
})

test('console features and permissions are fixed, and nothing moves between applications', async () => {
  const t = await createTeam('catalog')
  const consoleFeature = String((await one(`SELECT "id" FROM "Feature" WHERE "applicationId" = ? AND "code" = 'user-mgmt'`, [t.consoleApp])).id)
  const consolePermission = t.permissionIds[0]
  const denied = [403, 'forbidden_console_catalog']
  assert.deepEqual(await codeOf(await permissions.POST(json('POST', { name: 'x', code: 'system_config:read', featureId: consoleFeature }))), denied)
  assert.deepEqual(await codeOf(await permission.PUT(json('PUT', { name: 'x', code: 'x:y', featureId: consoleFeature }), ctx(consolePermission))), denied)
  assert.deepEqual(await codeOf(await permission.DELETE(json('DELETE'), ctx(consolePermission))), denied)
  assert.deepEqual(await codeOf(await features.POST(json('POST', { name: 'x', code: 'x', applicationId: t.consoleApp }))), denied)
  assert.deepEqual(await codeOf(await feature.DELETE(json('DELETE'), ctx(consoleFeature))), denied)

  // 移到控制台应用会把业务权限变成控制台权限
  assert.deepEqual(await codeOf(await feature.PUT(json('PUT', { name: 'Orders', code: 'orders', applicationId: t.consoleApp }), ctx('f'))), [400, 'application_fixed'])
  assert.deepEqual(await codeOf(await permission.PUT(json('PUT', { name: 'Read', code: 'order:read', featureId: consoleFeature }), ctx('read'))), denied)

  // 其他组织的功能和权限不可见，也不能改
  const other = await createProject('catalog-other')
  await q(`INSERT INTO "Feature" (id,name,code,"applicationId") VALUES ('mine','Mine','mine',?)`, [other.appId])
  as('alice', other.tenantId)
  assert.equal((await permission.PUT(json('PUT', { name: 'Read', code: 'order:read', featureId: 'mine' }), ctx('read'))).status, 400)
  assert.equal((await feature.PUT(json('PUT', { name: 'Orders', code: 'orders', applicationId: other.appId }), ctx('f'))).status, 400)
  assert.equal((await one(`SELECT "featureId" FROM "Permission" WHERE id = 'read'`)).featureId, 'f')
})

test('roles belong to one application and keep their code', async () => {
  const t = await createTeam('roles')
  const other = await applications.POST(json('POST', { name: 'Blog', code: 'blog' }))
  const blog = (await other.json()).id as string
  const body = { applicationId: t.appId, code: 'clerk', name: '店员', permissionIds: ['read', t.permissionIds[0]] }
  const created = await roles.POST(json('POST', body))
  assert.equal(created.status, 201)
  const clerk = await created.json()
  assert.deepEqual([clerk.code, clerk.application.code, clerk.permissions.length], ['clerk', 'shop', 1], '其他应用的权限不会混入')
  assert.equal((await roles.POST(json('POST', { ...body, name: '另一个' }))).status, 400)
  assert.equal((await roles.POST(json('POST', { ...body, applicationId: blog }))).status, 201, '不同应用可以同名')
  assert.equal((await roles.POST(json('POST', { ...body, code: '店员' }))).status, 400)
  assert.equal((await roles.POST(json('POST', { name: '店员' }))).status, 400)
  const put = (change: object) => role.PUT(json('PUT', { name: '收银员', ...change }), ctx(clerk.id))
  assert.deepEqual(await codeOf(await put({ code: 'cashier' })), [400, 'role_code_fixed'])
  assert.deepEqual(await codeOf(await put({ applicationId: blog })), [400, 'role_application_fixed'])
  assert.equal((await put({ code: 'clerk', applicationId: t.appId })).status, 200)

  // 权限码在应用内唯一；被角色使用后不能改编码
  await q(`INSERT INTO "Feature" (id,name,code,"applicationId") VALUES ('f2','Reports','reports',?)`, [t.appId])
  assert.deepEqual(await codeOf(await permissions.POST(json('POST', { name: 'x', code: 'order:read', featureId: 'f2' }))), [400, 'permission_code_exists'])
  assert.deepEqual(await codeOf(await permission.PUT(json('PUT', { name: 'Read', code: 'order:list', featureId: 'f' }), ctx('read'))), [409, 'permission_code_in_use'])
  assert.equal((await permission.PUT(json('PUT', { name: 'Refund', code: 'order:void', featureId: 'f2' }), ctx('refund'))).status, 200)

  // 改名后下游仍能按编码识别
  as('bob', t.tenantId)
  assert.equal(await assign('carol', [clerk.id]), 200, '管理员可以分配业务应用角色')
  const claims = await (await readUserinfo((await login(t, 'carol')).access_token)).json()
  assert.deepEqual([claims.permissions, claims.roles, claims.role_codes], [['order:read'], ['收银员'], ['clerk']])

  // 升级前没有权限的旧角色：选定应用后才能分配
  await q(`INSERT INTO "Role" (id,name,code,"tenantId") VALUES ('legacy','旧角色','role-1',?)`, [t.tenantId])
  as('bob', t.tenantId)
  assert.equal(await assign('carol', [clerk.id, 'legacy']), 400)
  assert.deepEqual(await codeOf(await role.PUT(json('PUT', { name: '旧角色', applicationId: t.consoleApp }), ctx('legacy'))), [403, 'forbidden_console_role'])
  assert.equal((await role.PUT(json('PUT', { name: '旧角色', applicationId: t.appId }), ctx('legacy'))).status, 200)
  assert.equal(await assign('carol', [clerk.id, 'legacy']), 200)
})

test('members who may edit roles can only pass on permissions they hold', async () => {
  const t = await createTeam('delegate')
  const make = async (code: string, permissionIds: string[]) =>
    (await (await roles.POST(json('POST', { applicationId: t.appId, code, name: code, permissionIds }))).json()).id as string
  const clerk = await make('clerk', ['read'])
  const helper = await make('helper', [])
  assert.equal(await assign('carol', [t.managerId, clerk]), 200)
  as('carol', t.tenantId)
  const put = (id: string, permissionIds: string[]) => role.PUT(json('PUT', { name: 'x', permissionIds }), ctx(id))
  assert.deepEqual(await codeOf(await put(clerk, ['read', 'refund'])), [403, 'forbidden_permission_not_held'])
  assert.equal((await put(helper, ['read'])).status, 200)
  assert.equal(await assign('carol', []), 403, '普通成员不能分配角色')
})

test('the owner always keeps the built-in console role, and a transfer hands it over', async () => {
  const t = await createTeam('owner')
  assert.equal(await assign('alice', []), 403)
  assert.deepEqual(await codeOf(await role.DELETE(json('DELETE'), ctx(t.builtin))), [403, 'forbidden_builtin_role'])
  assert.deepEqual(await codeOf(await role.PUT(json('PUT', { name: 'Admin', permissionIds: [] }), ctx(t.builtin))), [403, 'forbidden_builtin_role'])
  assert.equal((await role.PUT(json('PUT', { name: 'Admin' }), ctx(t.builtin))).status, 200)
  const request = await data.createOwnerTransferRequest(t.tenantId, 'alice', 'carol', new Date(Date.now() + 60_000).toISOString())
  assert.equal(await data.confirmOwnerTransferRequest(request!.id, t.tenantId, 'carol'), 'ok')
  as('carol', t.tenantId)
  assert.equal(await assign('bob', []), 200, '新的负责人可以管理控制台角色')
  assert.equal(await assign('alice', []), 200)
  as('alice', t.tenantId)
  assert.equal((await roles.GET(json('GET'))).status, 403)
})

test('every change of access is recorded, including changes caused by deletions', async () => {
  const t = await createTeam('audit')
  const clerk = (await (await roles.POST(json('POST', { applicationId: t.appId, code: 'clerk', name: '店员', permissionIds: ['read', 'refund'] }))).json()).id as string
  await q(`DELETE FROM "RoleChangeLog"`)
  as('bob', t.tenantId)
  await assign('carol', [clerk])
  await assign('carol', [clerk])
  assert.equal((await permission.DELETE(json('DELETE'), ctx('refund'))).status, 200)
  as('alice', t.tenantId)
  assert.equal((await role.PUT(json('PUT', { name: '收银员', permissionIds: ['read'] }), ctx(clerk))).status, 200)
  assert.equal((await application.DELETE(json('DELETE'), ctx(t.appId))).status, 200)
  const read = async (query = '') => (await roleChanges.GET(new NextRequest(`${issuer}/api/role-changes${query}`))).json()
  const log = await read()
  assert.deepEqual(log.items.map((i: { action: string; actor: { id: string }; target: { id: string } | null; role: { name: string }; detail: object }) =>
    [i.action, i.actor.id, i.target?.id ?? null, i.role.name, i.detail]).reverse(), [
    ['granted', 'bob', 'carol', '店员', {}],
    ['role_updated', 'bob', null, '店员', { removed: ['order:refund'] }],
    ['role_updated', 'alice', null, '收银员', { previousName: '店员' }],
    ['revoked', 'alice', 'carol', '收银员', {}],
    ['role_deleted', 'alice', null, '收银员', {}],
  ])
  assert.deepEqual([(await read(`?applicationId=${t.appId}`)).total, (await read('?applicationId=none')).total], [5, 0])
  assert.equal((await roleChanges.GET(new NextRequest(`${issuer}/api/role-changes?page=0`))).status, 400)
  await data.removeUserFromTenant(t.tenantId, 'bob', { userId: 'alice' })
  assert.deepEqual([(await read()).items[0].action, (await read()).items[0].role.name], ['revoked', '成员管理'])
  // 没有功能的应用会随 OAuth 客户端一起删除，其中的角色同样留下记录
  const other = await createProject('audit-client')
  assert.equal((await roles.POST(json('POST', { applicationId: other.appId, code: 'guest', name: '访客' }))).status, 201)
  assert.equal((await oauth.DELETE(json('DELETE'), ctx(other.appId))).status, 200)
  assert.deepEqual([(await read()).items[0].action, (await read()).items[0].role.name], ['role_deleted', '访客'])
  as('carol', t.tenantId)
  assert.equal((await roleChanges.GET(new NextRequest(`${issuer}/api/role-changes`))).status, 403)
})

/** 应用 shop 有默认角色 guest（order:read）和 clerk（order:refund）；dave 是组织外已验证邮箱的账号 */
async function createShop(slug: string, oauthBody: Record<string, unknown> = {}) {
  const p = await createProject(slug, oauthBody)
  await q(`INSERT INTO "UserTenant" ("userId","tenantId","tenantRole") VALUES ('bob',?,'member')`, [p.tenantId])
  await q(`INSERT OR REPLACE INTO "User" (id,name,email,"emailVerified") VALUES ('dave','Dave','dave@example.test','2026-01-01')`)
  await q(`INSERT INTO "Feature" (id,name,code,"applicationId") VALUES ('orders','Orders','orders',?)`, [p.appId])
  await q(`INSERT INTO "Permission" (id,name,code,"featureId") VALUES ('read','Read','order:read','orders'),('refund','Refund','order:refund','orders')`)
  as('alice', p.tenantId)
  const make = async (body: object) => (await (await roles.POST(json('POST', { applicationId: p.appId, ...body }))).json()).id as string
  const guest = await make({ code: 'guest', name: '访客', permissionIds: ['read'], isDefault: true })
  const clerk = await make({ code: 'clerk', name: '店员', permissionIds: ['refund'] })
  const add = async (email: string, roleIds: string[], appId = p.appId, expiresAt?: string | null) =>
    codeOf(await assignments.POST(json('POST', { email, roleIds, expiresAt }), ctx(appId)))
  const set = async (userId: string, roleIds: string[]) =>
    (await assignment.PUT(json('PUT', { roleIds }), { params: Promise.resolve({ id: p.appId, userId }) })).status
  const list = async (query = '') =>
    (await assignments.GET(new NextRequest(`${issuer}/api/test${query}`), ctx(p.appId))).json()
  const claims = async (userId: string) => {
    const body = await (await readUserinfo((await login(p, userId)).access_token)).json()
    as('alice', p.tenantId)
    return [body.permissions, body.role_codes]
  }
  const change = async (userId: string, body: object, appId = p.appId) =>
    codeOf(await assignment.PUT(json('PUT', body), { params: Promise.resolve({ id: appId, userId }) }))
  /** 让某人的角色立即到期 */
  const expire = (userId: string) => q(`UPDATE "UserRole" SET "expiresAt" = ? WHERE "userId" = ?`, [new Date(Date.now() - 1).toISOString(), userId])
  return { ...p, guest, clerk, add, set, list, claims, change, expire }
}

test('the default role covers everyone without a role of their own', async () => {
  const s = await createShop('default-role')
  assert.deepEqual(await s.claims('dave'), [['order:read'], ['guest']])
  assert.equal(Number((await one(`SELECT COUNT(*) AS n FROM "UserRole" WHERE "roleId" = ?`, [s.guest])).n), 0, '不逐个写入')
  assert.deepEqual(await s.add('dave@example.test', [s.clerk]), [201, undefined])
  assert.deepEqual(await s.claims('dave'), [['order:refund'], ['clerk']], '单独分配后不再叠加默认角色')
  assert.equal(await s.set('dave', []), 200)
  assert.deepEqual(await s.claims('dave'), [['order:read'], ['guest']])

  // 每个应用最多一个，换成另一个时记录两边的变化
  await q('DELETE FROM "RoleChangeLog"')
  const put = (id: string, body: object) => role.PUT(json('PUT', { name: 'x', ...body }), ctx(id))
  assert.equal((await put(s.clerk, { name: '店员', isDefault: true })).status, 200)
  const log = await (await roleChanges.GET(new NextRequest(`${issuer}/api/role-changes`))).json()
  assert.deepEqual(log.items.map((i: { role: { id: string }; detail: object }) => [i.role.id, i.detail]).reverse(),
    [[s.guest, { isDefault: false }], [s.clerk, { isDefault: true }]])
  assert.deepEqual(await s.claims('dave'), [['order:refund'], ['clerk']])
  assert.equal((await (await put(s.clerk, { name: '店员' })).json()).isDefault, true, '省略时保持原样')
  assert.equal((await role.DELETE(json('DELETE'), ctx(s.clerk))).status, 200)
  assert.deepEqual(await s.claims('dave'), [[], []])
})

test('only the owner and admins decide what everyone receives', async () => {
  const s = await createShop('default-guard')
  const consoleApp = String((await one(`SELECT id FROM "Application" WHERE "tenantId" = ? AND code = 'rbac-admin'`, [s.tenantId])).id)
  assert.deepEqual(await codeOf(await roles.POST(json('POST', { applicationId: consoleApp, code: 'x', name: 'x', isDefault: true }))), [400, 'forbidden_console_default_role'])
  const editor = (await (await roles.POST(json('POST', { applicationId: consoleApp, code: 'editor', name: '角色维护',
    permissionIds: (await q(`SELECT p.id FROM "Permission" p JOIN "Feature" f ON f.id = p."featureId" WHERE f."applicationId" = ? AND p.code LIKE 'role:%'`, [consoleApp])).rows.map((r) => String(r.id)) }))).json()).id
  assert.deepEqual(await codeOf(await role.PUT(json('PUT', { name: '角色维护', isDefault: true }), ctx(editor))), [400, 'forbidden_console_default_role'])
  await q(`INSERT INTO "UserRole" ("userId","roleId") VALUES ('bob',?),('bob',?)`, [editor, s.clerk])
  as('bob', s.tenantId)
  const put = async (id: string, body: object) => codeOf(await role.PUT(json('PUT', { name: 'y', ...body }), ctx(id)))
  assert.deepEqual(await put(s.guest, { permissionIds: ['read', 'refund'] }), [403, 'forbidden_default_role'], '自己持有的权限也不能给所有人')
  assert.deepEqual(await put(s.guest, { isDefault: false }), [403, 'forbidden_default_role'])
  assert.deepEqual(await codeOf(await roles.POST(json('POST', { applicationId: s.appId, code: 'z', name: 'z', isDefault: true }))), [403, 'forbidden_default_role'])
  assert.equal((await put(s.guest, { permissionIds: ['read'] }))[0], 200, '不扩大范围的修改不受影响')
})

test('people outside the organization can hold application roles, and only safe accounts are accepted', async () => {
  const s = await createShop('outsiders')
  const consoleApp = String((await one(`SELECT id FROM "Application" WHERE "tenantId" = ? AND code = 'rbac-admin'`, [s.tenantId])).id)
  const builtin = String((await one(`SELECT id FROM "Role" WHERE "applicationId" = ? AND code = 'admin'`, [consoleApp])).id)
  await q(`INSERT INTO "User" (id,name,email,"emailVerified","managedByTenantId",status) VALUES
    ('managed','M','managed@example.test','2026-01-01','tenant_default',1),('off','O','off@example.test','2026-01-01',NULL,0)`)
  for (const email of ['nobody@example.test', 'carol@example.test', 'managed@example.test', 'off@example.test']) {
    assert.deepEqual(await s.add(email, [s.clerk]), [404, 'account_not_found'], `${email}：不存在、未验证、由其他组织管理、已停用都不能分配`)
  }
  assert.deepEqual(await s.add('DAVE@example.test', [s.clerk]), [201, undefined])
  assert.deepEqual(await s.add('bob@example.test', [s.clerk]), [201, undefined], '成员不要求验证邮箱')
  assert.deepEqual(await s.add('dave@example.test', [s.guest]), [201, undefined])
  assert.deepEqual(await s.add('dave@example.test', [builtin]), [400, undefined], '角色须属于该应用')
  assert.deepEqual(await s.add('dave@example.test', [builtin], consoleApp), [403, 'forbidden_external_console_role'])
  assert.equal(await s.set('carol', [s.clerk]), 404, '首次分配不能绕过账号检查')

  const all = await s.list()
  assert.deepEqual(all.items.map((i: { user: { id: string; email: string }; external: boolean; roles: { code: string }[] }) =>
    [i.user.id, i.user.email, i.external, i.roles.map((r) => r.code).sort()]), [
    ['dave', 'd***@example.test', true, ['clerk', 'guest']], ['bob', 'bob@example.test', false, ['clerk']]])
  assert.deepEqual([(await s.list('?search=dave@')).total, (await s.list('?search=dav')).total, (await s.list('?search=bob@')).total], [0, 1, 1])
  const listed = await (await roles.GET(json('GET'))).json()
  assert.ok(!JSON.stringify(listed).includes('dave@example.test'), '角色列表也不显示组织外账号的完整邮箱')

  // 只改本应用；其他组织的人看不到也改不了
  await q(`UPDATE "UserTenant" SET "tenantRole" = 'admin' WHERE "userId" = 'bob'`)
  const before = Number((await one(`SELECT COUNT(*) AS n FROM "UserRole" WHERE "userId" = 'alice'`)).n)
  assert.equal(await s.set('alice', [s.clerk]), 200)
  assert.equal(Number((await one(`SELECT COUNT(*) AS n FROM "UserRole" WHERE "userId" = 'alice'`)).n), before + 1, '控制台角色保持不变')
  const other = await createProject('outsiders-2')
  as('alice', other.tenantId)
  assert.equal((await s.add('dave@example.test', [s.clerk]))[0], 404)
  assert.equal(await s.set('dave', []), 404)
  as('bob', s.tenantId)
  assert.equal(await s.set('dave', []), 403, '没有 user:update 权限')
})

test('looking up accounts by email is throttled', async () => {
  const s = await createShop('lookup-limit')
  for (let i = 0; i < 20; i++) assert.equal((await s.add(`n${i}@example.test`, [s.clerk]))[0], 404)
  assert.equal((await s.add('dave@example.test', [s.clerk]))[0], 429)
})

test('applications can admit only people who were given a role', async () => {
  const s = await createShop('assigned', { accessPolicy: 'role_assigned' })
  const attempt = async (userId: string) => {
    as(userId)
    return errorOf(await approve(s))
  }
  assert.deepEqual([await attempt('alice'), await attempt('dave')], ['access_denied', 'access_denied'], '默认角色和成员身份都不算')
  assert.equal(errorOf(await approve(s)), 'access_denied')
  as('alice', s.tenantId)
  await s.add('dave@example.test', [s.clerk])
  const tokens = await login(s, 'dave')
  as('alice', s.tenantId)
  assert.equal(await s.set('dave', []), 200)
  assert.equal((await refresh(s, tokens.refresh_token)).status, 400)
  assert.equal((await readUserinfo(tokens.access_token)).status, 401)
  as('alice', s.tenantId)
  assert.equal((await oauth.PUT(json('PUT', { accessPolicy: 'role_asigned' }), ctx(s.appId))).status, 400, '拼错时不会变成对所有人开放')
  assert.equal((await (await oauth.GET(json('GET'), ctx(s.appId))).json()).accessPolicy, 'role_assigned')
  await q(`UPDATE "OAuth2Client" SET "accessPolicy" = 'future' WHERE "clientId" = ?`, [s.clientId])
  assert.equal(await attempt('dave'), 'access_denied', '无法识别的策略按最严格处理')
})

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

test('an expired role stops counting everywhere at once, and the sweep records it', async () => {
  const s = await createShop('expiry', { accessPolicy: 'role_assigned' })
  await s.add('dave@example.test', [s.clerk], s.appId, inDays(7))
  const tokens = await login(s, 'dave')
  assert.deepEqual((await (await readUserinfo(tokens.access_token)).json()).role_codes, ['clerk'])
  await s.expire('dave')
  assert.equal((await readUserinfo(tokens.access_token)).status, 401)
  assert.equal((await refresh(s, tokens.refresh_token)).status, 400)
  as('alice', s.tenantId)
  assert.equal((await s.list()).total, 0)
  assert.ok(!JSON.stringify(await (await roles.GET(json('GET'))).json()).includes('Dave'))
  assert.equal((await s.change('dave', { roleIds: [s.clerk] }))[0], 404, '到期后须重新按邮箱分配')
  await q(`UPDATE "OAuth2Client" SET "accessPolicy" = 'anyone' WHERE "clientId" = ?`, [s.clientId])
  assert.deepEqual(await s.claims('dave'), [['order:read'], ['guest']], '到期后按默认角色计算')

  const expiredAt = String((await one(`SELECT "expiresAt" FROM "UserRole" WHERE "userId" = 'dave'`)).expiresAt)
  await q('DELETE FROM "RoleChangeLog"')
  assert.equal((await cron()).status, 200)
  assert.equal((await cron()).status, 200)
  assert.equal((await q(`SELECT 1 FROM "UserRole" WHERE "userId" = 'dave'`)).rows.length, 0)
  const log = (await (await roleChanges.GET(new NextRequest(`${issuer}/api/role-changes`))).json()).items
  assert.deepEqual(log.map((i: { action: string; actor: null; target: { id: string }; createdAt: string; detail: object }) =>
    [i.action, i.actor, i.target.id, i.createdAt, i.detail]), [['revoked', null, 'dave', expiredAt, { expired: true }]])
})

test('expired console roles give no console access', async () => {
  const s = await createShop('expiry-console')
  const consoleApp = String((await one(`SELECT id FROM "Application" WHERE "tenantId" = ? AND code = 'rbac-admin'`, [s.tenantId])).id)
  const builtin = String((await one(`SELECT id FROM "Role" WHERE "applicationId" = ? AND code = 'admin'`, [consoleApp])).id)
  assert.deepEqual(await s.add('bob@example.test', [builtin], consoleApp, inDays(1)), [201, undefined])
  as('bob', s.tenantId)
  assert.equal((await roles.GET(json('GET'))).status, 200)
  assert.ok((await data.listTenantPermissionCodesForUser('bob', s.tenantId)).length > 0)
  await s.expire('bob')
  assert.equal((await roles.GET(json('GET'))).status, 403)
  assert.deepEqual(await data.listTenantPermissionCodesForUser('bob', s.tenantId), [])

  // 负责人的内置角色不能有期限；临时持有的人成为负责人后变为长期
  as('alice', s.tenantId)
  assert.deepEqual(await s.change('alice', { roleIds: [builtin], expiresAt: inDays(1) }, consoleApp), [403, 'forbidden_owner_console_role'])
  assert.deepEqual(await s.add('bob@example.test', [builtin], consoleApp, inDays(1)), [201, undefined])
  await q(`UPDATE "UserTenant" SET "tenantRole" = 'admin' WHERE "userId" = 'bob'`)
  as('bob', s.tenantId)
  assert.deepEqual(await s.change('bob', { roleIds: [builtin], expiresAt: null }, consoleApp), [403, 'forbidden_console_role'], '不能给自己延期')
  const request = await data.createOwnerTransferRequest(s.tenantId, 'alice', 'bob', inDays(1))
  assert.equal(await data.confirmOwnerTransferRequest(request!.id, s.tenantId, 'bob'), 'ok')
  assert.equal((await one(`SELECT "expiresAt" FROM "UserRole" WHERE "userId" = 'bob' AND "roleId" = ?`, [builtin])).expiresAt, null)
})

test('adding never shortens a role, editing sets the exact expiry, and stale edits are refused', async () => {
  const s = await createShop('expiry-edit')
  const until = async (roleId = s.clerk) => (await one(`SELECT "expiresAt" FROM "UserRole" WHERE "userId" = 'dave' AND "roleId" = ?`, [roleId]))?.expiresAt
  const [week, month] = [inDays(7), inDays(30)]
  const add = (expiresAt?: string | null) => s.add('dave@example.test', [s.clerk], s.appId, expiresAt)
  await add(week)
  await add(month)
  assert.equal(await until(), month)
  await add(week)
  assert.equal(await until(), month)
  assert.equal((await s.change('dave', { roleIds: [s.clerk, s.guest] }))[0], 200)
  assert.deepEqual([await until(), await until(s.guest)], [month, null], '省略时已有的不变，新增的长期有效')
  assert.equal((await s.change('dave', { roleIds: [s.clerk], expiresAt: week }))[0], 200)
  assert.equal(await until(), week)
  await add()
  assert.equal(await until(), null)
  await add(week)
  assert.equal(await until(), null)
  for (const bad of [inDays(-1), 'tomorrow', '2099-01-01']) assert.equal((await add(bad))[0], 400, bad)
  assert.equal((await s.change('dave', { roleIds: [s.clerk], expiresAt: '2099-01-01T00:00:00+08:00' }))[0], 200)
  assert.equal(await until(), '2098-12-31T16:00:00.000Z')

  // 页面打开期间角色到期，保存时不能把它变成长期
  await s.add('bob@example.test', [s.clerk], s.appId, week)
  await s.expire('bob')
  const stale = { roleIds: [s.clerk], previousRoleIds: [s.clerk] }
  assert.deepEqual(await s.change('bob', stale), [409, 'roles_changed'])
  assert.deepEqual(await codeOf(await user.PUT(json('PUT', { name: String((await one(`SELECT name FROM "User" WHERE id = 'bob'`)).name), email: 'bob@example.test', ...stale }), ctx('bob'))), [409, 'roles_changed'])
  assert.equal((await s.change('bob', { ...stale, previousRoleIds: [] }))[0], 200)
})

type Declared = Record<string, string>
/** 每个模块写成 { 权限编码: 名称 }，每个角色写成 [编码, 名称, 权限编码[]] */
const manifestOf = (modules: Record<string, Declared>, declaredRoles: [string, string, string[]][] = []) => ({
  modules: Object.entries(modules).map(([code, items]) => ({ code, name: code, permissions: Object.entries(items).map(([c, name]) => ({ code: c, name })) })),
  roles: declaredRoles.map(([code, name, codes]) => ({ code, name, permissions: codes })),
})

function manifestClient(appId: string) {
  const preview = async (manifest: unknown) => (await manifestRoute.POST(json('POST', { manifest }), ctx(appId))).json()
  const apply = async (manifest: unknown, fingerprint: string) => codeOf(await manifestRoute.PUT(json('PUT', { manifest, fingerprint }), ctx(appId)))
  const run = async (manifest: unknown) => {
    const plan = await preview(manifest)
    assert.deepEqual(await apply(manifest, plan.fingerprint), [200, undefined])
    return plan
  }
  const kinds = (plan: { changes: { kind: string; code: string }[] }) => plan.changes.map((change) => `${change.kind} ${change.code}`)
  return { preview, apply, run, kinds }
}

test('importing a manifest shows the difference first, then follows the application', async () => {
  const s = await createShop('manifest')
  const m = manifestClient(s.appId)
  const first = manifestOf({ orders: { 'order:read': 'Read', 'order:export': '导出' }, stock: { 'stock:edit': '改库存' } },
    [['keeper', '库管', ['stock:edit', 'order:read']]])
  const plan = await m.preview(first)
  assert.deepEqual(m.kinds(plan), ['module_added stock', 'permission_added order:export', 'permission_added stock:edit', 'role_added keeper'])
  assert.deepEqual(plan.changes.find((c: { code: string }) => c.code === 'stock:edit').roles, ['库管'])
  assert.deepEqual(plan.untouched, { permissions: 1, roles: 2 })
  assert.equal((await one(`SELECT COUNT(*) AS n FROM "Permission" WHERE "code" = 'stock:edit'`)).n, 0, '预览不改动数据')
  assert.deepEqual(await m.apply(first, plan.fingerprint), [200, undefined])
  const keeper = String((await one(`SELECT id FROM "Role" WHERE "code" = 'keeper' AND "applicationId" = ?`, [s.appId])).id)
  await s.add('dave@example.test', [keeper])
  assert.deepEqual(await s.claims('dave'), [['order:read', 'stock:edit'], ['keeper']])
  assert.equal((await m.preview(first)).upToDate, true)

  // 不再声明的权限停用：角色里保留，但不再返回；没有改过的角色跟随清单。自建的 order:refund 和角色不动
  const second = manifestOf({ orders: { 'order:read': '查看订单', 'order:export': '导出' }, stock: { 'stock:view': '看库存' } },
    [['keeper', '仓库管理员', ['stock:view', 'order:read']]])
  const next = await m.preview(second)
  assert.deepEqual(m.kinds(next), ['permission_updated order:read', 'permission_added stock:view', 'permission_disabled stock:edit', 'role_updated keeper'])
  const disabled = next.changes[2]
  assert.deepEqual([disabled.roles, disabled.people, disabled.everyone], [['库管'], 1, false])
  await q('DELETE FROM "RoleChangeLog"')
  await m.run(second)
  assert.deepEqual(await s.claims('dave'), [['order:read', 'stock:view'], ['keeper']])
  assert.deepEqual(JSON.parse(String((await one(`SELECT "detailJson" FROM "RoleChangeLog"`)).detailJson)),
    { added: ['stock:view'], previousName: '库管', disabled: ['stock:edit'] })
  const stockEdit = String((await one(`SELECT p.id FROM "Permission" p JOIN "Feature" f ON f.id = p."featureId" WHERE p."code" = 'stock:edit' AND f."applicationId" = ?`, [s.appId])).id)
  assert.equal((await one(`SELECT COUNT(*) AS n FROM "RolePermission" WHERE "permissionId" = ?`, [stockEdit])).n, 1)
  assert.deepEqual(await codeOf(await role.PUT(json('PUT', { name: '店员', permissionIds: ['refund', stockEdit] }), ctx(s.clerk))), [400, 'permission_disabled'])
  assert.equal((await role.PUT(json('PUT', { name: '仓库管理员' }), ctx(keeper))).status, 200, '已含停用权限的角色仍可编辑')

  // 重新声明后恢复；清单里的角色不要它时，恢复的同时移出角色，不会悄悄还给持有人
  const third = manifestOf({ orders: { 'order:read': '查看订单', 'order:export': '导出' }, stock: { 'stock:view': '看库存', 'stock:edit': '改库存' } },
    [['keeper', '仓库管理员', ['stock:view', 'order:read']]])
  const restored = await m.run(third)
  assert.deepEqual(m.kinds(restored), ['permission_restored stock:edit', 'role_updated keeper'])
  assert.deepEqual([restored.changes[0].roles, restored.changes[0].people], [[], 0])
  assert.deepEqual(await s.claims('dave'), [['order:read', 'stock:view'], ['keeper']])
})

test('a manifest never overrides what was changed in the console', async () => {
  const s = await createShop('manifest-manual')
  const m = manifestClient(s.appId)
  const declare = (extra: Declared, codes: string[], name = '库管') => manifestOf({ stock: { 'stock:view': '看库存', 'stock:edit': '改库存', ...extra } },
    [['keeper', name, codes], ['temp', '临时工', ['stock:view']]])
  await m.run(declare({}, ['stock:view']))
  const roleId = async (code: string) => String((await one(`SELECT id FROM "Role" WHERE "code" = ? AND "applicationId" = ?`, [code, s.appId])).id)
  const [keeper, temp] = [await roleId('keeper'), await roleId('temp')]
  const stock = await one(`SELECT p.id, f.id AS f FROM "Permission" p JOIN "Feature" f ON f.id = p."featureId" WHERE p."code" = 'stock:view' AND f."applicationId" = ?`, [s.appId])
  const [view, feature] = [String(stock.id), String(stock.f)]
  assert.equal((await role.PUT(json('PUT', { name: '老王专用', permissionIds: [view, 'refund'] }), ctx(keeper))).status, 200)
  assert.equal((await permission.PUT(json('PUT', { name: '自己起的名', code: 'stock:view', featureId: feature }), ctx(view))).status, 200)
  assert.equal((await role.DELETE(json('DELETE'), ctx(temp))).status, 200)

  const next = declare({ 'stock:count': '盘点' }, ['stock:view', 'stock:count'], '仓管')
  const plan = await m.run(next)
  assert.deepEqual(m.kinds(plan), ['permission_added stock:count'])
  assert.deepEqual(plan.kept.map((k: { kind: string; reason: string; missing?: string[] }) => [k.kind, k.reason, k.missing]), [
    ['permission', 'edited', undefined], ['role', 'deleted', undefined], ['role', 'edited', ['stock:count']],
  ])
  const again = await m.preview(next)
  assert.deepEqual([again.changes, again.upToDate, again.kept.length], [[], true, 3], '保留的内容以后仍会提示')
  const held = await db.execute({ sql: `SELECT p."code" FROM "RolePermission" rp JOIN "Permission" p ON p.id = rp."permissionId" WHERE rp."roleId" = ? ORDER BY 1`, args: [keeper] })
  assert.deepEqual(held.rows.map((r) => r.code), ['order:refund', 'stock:view'])
})

test('a manifest is refused when it is stale, conflicting, malformed or sent by the wrong person', async () => {
  const s = await createShop('manifest-guard')
  const m = manifestClient(s.appId)
  const manifest = manifestOf({ stock: { 'stock:view': '看库存' } }, [['keeper', '库管', ['stock:view']]])
  const { fingerprint } = await m.preview(manifest)
  assert.deepEqual(await m.apply(manifestOf({ stock: { 'stock:view': '看库存', 'stock:all': '全部' } }), fingerprint), [409, 'manifest_changed'], '不能用看过的差异导入另一份清单')
  await q(`INSERT INTO "Feature" (id,name,code,"applicationId") VALUES ('mine','我的','stock',?)`, [s.appId])
  assert.deepEqual(await m.apply(manifest, fingerprint), [409, 'manifest_changed'])

  const clash = manifestOf({ stock: { 'stock:view': '看库存' } }, [['keeper', '店员', []]])
  const plan = await m.preview(clash)
  assert.deepEqual(plan.conflicts, [{ kind: 'role_name', value: '店员' }])
  assert.deepEqual(await m.apply(clash, plan.fingerprint), [409, 'manifest_conflict'])

  for (const [bad, pattern] of [
    [null, /格式不正确/], [{}, /modules/], [{ ...manifest, defaultRole: 'x' }, /defaultRole/],
    [manifestOf({ a: { x: '1' }, b: { x: '2' } }), /x 重复/], [manifestOf({ a: {} }, [['r', 'R', ['nope']]]), /nope/],
    [manifestOf({ a: { x: '' } }), /modules\[1\]\.permissions\[1\]\.name/],
  ] as const) {
    const response = await manifestRoute.POST(json('POST', { manifest: bad }), ctx(s.appId))
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, pattern)
  }

  const consoleApp = String((await one(`SELECT id FROM "Application" WHERE "tenantId" = ? AND "code" = 'rbac-admin'`, [s.tenantId])).id)
  assert.deepEqual(await codeOf(await manifestRoute.POST(json('POST', { manifest }), ctx(consoleApp))), [403, 'forbidden_console_catalog'])
  const builtin = String((await one(`SELECT id FROM "Role" WHERE "applicationId" = ? AND "code" = 'admin'`, [consoleApp])).id)
  await s.add('bob@example.test', [builtin], consoleApp)
  as('bob', s.tenantId)
  for (const response of [await manifestRoute.POST(json('POST', { manifest }), ctx(s.appId)), await manifestRoute.PUT(json('PUT', { manifest, fingerprint }), ctx(s.appId))]) {
    assert.equal(response.status, 403, '普通成员即使有全部控制台权限也不能导入')
  }
  const other = await createProject('manifest-other')
  as('alice', s.tenantId)
  assert.equal((await manifestRoute.POST(json('POST', { manifest }), ctx(other.appId))).status, 404)
})

test('access queries answer who holds a permission and why someone does or does not', async () => {
  const s = await createShop('who')
  const who = async (permissionId: string, appId = s.appId) =>
    holdersRoute.GET(new NextRequest(`${issuer}/api/test?permissionId=${permissionId}`), ctx(appId))
  const access = async (userId: string) => {
    const response = await accessRoute.GET(json('GET'), ctx(userId))
    if (response.status !== 200) return response.status
    const shop = (await response.json()).find((a: { application: { id: string } }) => a.application.id === s.appId)
    return [shop.roles.map((r: { name: string }) => r.name), shop.defaultRole?.name ?? null,
      shop.permissions.map((p: { code: string; granted: boolean; roles: string[] }) => [p.code, p.granted, p.roles])]
  }
  await s.add('dave@example.test', [s.clerk, s.guest], s.appId, inDays(7))
  const refund = await (await who('refund')).json()
  assert.deepEqual([refund.total, refund.byDefault, refund.roles.map((r: { name: string }) => r.name)], [1, null, ['店员']])
  const [dave] = refund.items
  assert.deepEqual([dave.user.id, dave.external, dave.via.length, dave.via[0].grantedBy.id, dave.roleIds.length], ['dave', true, 1, 'alice', 2])
  assert.notEqual(dave.user.email, 'dave@example.test', '组织外的邮箱只显示一部分')
  const read = await (await who('read')).json()
  assert.deepEqual([read.total, read.byDefault], [1, { role: '访客', members: 2 }])

  assert.deepEqual(await access('bob'), [[], '访客', [['order:read', true, ['访客']], ['order:refund', false, ['店员']]]])
  await s.add('bob@example.test', [s.clerk])
  assert.deepEqual(await access('bob'), [['店员'], null, [['order:read', false, ['访客']], ['order:refund', true, ['店员']]]])
  await s.expire('bob')
  assert.equal((await access('bob') as unknown[])[1], '访客')
  await s.expire('dave')
  assert.equal((await (await who('refund')).json()).total, 0, '到期的不算')

  assert.equal(await access('dave'), 404, '只能查本组织成员')
  const other = await createProject('who-other')
  as('alice', s.tenantId)
  assert.equal((await who('refund', other.appId)).status, 404)
  assert.equal((await who('nope')).status, 404)
  as('bob', s.tenantId)
  assert.deepEqual([(await who('read')).status, await access('bob')], [403, 403])
})

test('sign-in problems are explained before the user signs in', async () => {
  const p = await createProject('problem')
  session = null
  const visit = (params: Record<string, string>, accept = 'text/html') =>
    authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams(params)}`, { headers: { accept } }))
  const good = authorizeParams(p)
  const evil = { ...good, redirect_uri: 'https://evil.example.test/cb' }

  const page = await visit(evil)
  const target = new URL(page.headers.get('location')!)
  assert.deepEqual([page.status, target.origin, target.pathname], [303, issuer, '/oauth/problem'], '未登记的地址只在本站说明，不跳过去')
  const api = await visit(evil, 'application/json')
  assert.deepEqual([api.status, api.headers.get('location')], [400, null])
  assert.equal(new URL((await visit({ ...good, client_id: 'missing' })).headers.get('location')!).pathname, '/oauth/problem')

  const login = new URL((await visit({ ...good, prompt: 'login' })).headers.get('location')!)
  const callback = new URL(login.searchParams.get('callbackUrl')!, issuer)
  assert.deepEqual([login.pathname, callback.pathname, callback.searchParams.get('prompt')], ['/login', '/oauth/authorize', 'login'])
  assert.ok(Math.abs(Number(callback.searchParams.get('login_after')) - Date.now() / 1000) < 5, '首次登录后不应再要求登录一次')

  const scope = await visit({ ...good, scope: 'openid profile email' })
  assert.equal(errorOf(scope), 'invalid_scope')
  const reason = new URL(scope.headers.get('location')!).searchParams.get('error_description')!
  assert.ok(reason.includes('profile') && !reason.includes('email'), '只列出没有勾选的那几项')
})

test('an expired session on the consent page leads back to sign-in and issues no code', async () => {
  const p = await createProject('expired-consent')
  session = null
  const res = await approve(p)
  const target = new URL(res.headers.get('location')!)
  assert.deepEqual([res.status, target.origin, target.pathname, target.searchParams.get('code')], [303, issuer, '/oauth/authorize', null])
  as('bob', null, { mfaPending: true })
  assert.equal(new URL((await approve(p)).headers.get('location')!).pathname, '/oauth/authorize')
})

test('prompt=create opens registration once, then resumes the same authorization', async () => {
  const p = await createProject('create')
  const visit = (prompt: string) => authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams({ ...authorizeParams(p), prompt })}`))
  session = null
  assert.equal(new URL((await visit('create')).headers.get('location')!).pathname, '/oauth/authorize', '没有可用的注册方式时按普通登录处理')
  Object.assign(process.env, { GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'y' })
  try {
    for (const signedIn of [false, true]) {
      if (signedIn) as('bob')
      else session = null
      const register = new URL((await visit('create')).headers.get('location')!)
      const back = new URL(register.searchParams.get('callbackUrl')!, issuer)
      assert.deepEqual([register.origin, register.pathname, back.pathname], [issuer, '/register', '/oauth/authorize'])
      assert.deepEqual([back.searchParams.has('prompt'), back.searchParams.get('state'), back.searchParams.get('redirect_uri')], [false, 's', redirectUri])
    }
    const both = new URL((await visit('create select_account')).headers.get('location')!)
    assert.equal(new URL(both.searchParams.get('callbackUrl')!, issuer).searchParams.get('prompt'), 'select_account')
  } finally {
    delete process.env.GITHUB_CLIENT_ID
    delete process.env.GITHUB_CLIENT_SECRET
  }
})

test('the sign-in page names an application only for a fully valid request', async () => {
  const p = await createProject('context')
  const path = (extra: object = {}, base = '/oauth/authorize') => `${base}?${new URLSearchParams({ ...authorizeParams(p), ...extra })}`
  assert.deepEqual(await loginApplication(path()), { name: 'Shop', logoUrl: null, host: 'shop.example.test' })
  for (const callback of [null, '/profile', path({ redirect_uri: 'https://evil.example.test/cb' }), path({ client_id: 'missing' }),
    `https://evil.example.test${path()}`, path({}, '/profile')]) {
    assert.equal(await loginApplication(callback), null, String(callback))
  }
})

test('an app the user approved before is entered directly, and everything uncertain is asked again', async () => {
  const { signInOnResponse } = await import('../src/lib/browser-accounts.ts')
  const p = await createProject('remember')
  const now = Math.floor(Date.now() / 1000)
  const signIn = async (sub: string, cookie = '') => {
    const res = NextResponse.json({})
    await signInOnResponse(new NextRequest(issuer, { headers: { cookie } }), res, { sub, credentialVersion: 0, authTime: now - 60, currentTenantId: null })
    as(sub, null, { authTime: now - 60 })
    return res.cookies.getAll().map((c) => `${c.name}=${c.value}`).join('; ')
  }
  const visit = async (cookie: string, extra: Record<string, string> = {}) => {
    const res = await authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams({ ...authorizeParams(p), ...extra })}`, { headers: { cookie } }))
    return new URL(res.headers.get('location')!)
  }
  const asked = async (cookie: string, extra: Record<string, string> = {}) => {
    const { pathname, searchParams } = await visit(cookie, extra)
    assert.ok(['/oauth/consent', '/login'].includes(pathname) && !searchParams.has('code'), `${pathname} ${JSON.stringify(extra)}`)
  }

  const bob = await signIn('bob')
  // 迁移 013 补写的登录记录不是同意
  await q('INSERT OR IGNORE INTO "OAuth2Grant" ("userId","clientId") VALUES (?,?)', ['bob', p.clientId])
  await asked(bob)
  await approve(p, { scope: 'openid email' })
  await asked(bob) // 比同意过的多
  const direct = await visit(bob, { scope: 'email openid', nonce: 'n1' })
  assert.deepEqual([direct.origin + direct.pathname, direct.searchParams.get('state'), direct.searchParams.get('iss')], [redirectUri, 's', issuer])
  const claims = decodeJwt((await (await exchange(p, direct.searchParams.get('code')!)).json()).id_token)
  assert.deepEqual([claims.sub, claims.nonce, claims.auth_time], ['bob', 'n1', now - 60])

  await approve(p)
  assert.ok((await visit(bob)).searchParams.has('code'))
  assert.ok((await visit(bob, { login_hint: 'bob@example.test' })).searchParams.has('code'))
  const mustAsk: Record<string, string>[] = [{ prompt: 'consent' }, { prompt: 'select_account' }, { prompt: 'login' }, { prompt: '' },
    { max_age: '3600' }, { prompt: 'login', login_after: String(now - 120) }, { login_hint: 'alice' }]
  for (const extra of mustAsk) await asked(bob, extra)
  assert.equal((await visit(bob, { prompt: 'none' })).searchParams.get('error'), 'consent_required')
  const wrong = await authorize(new NextRequest(`${issuer}/oauth/authorize?${new URLSearchParams({ ...authorizeParams(p), redirect_uri: 'https://evil.example.test/' })}`, { headers: { cookie: bob } }))
  assert.deepEqual([wrong.status, wrong.headers.get('location')], [400, null])

  // 没有账号列表可核对、两步验证未完成、登录了两个账号，都要询问
  await asked('')
  as('bob', null, { mfaPending: true })
  assert.equal((await visit(bob)).pathname, '/mfa')
  const both = await signIn('bob', await signIn('alice'))
  await asked(both)
  // 别人的同意不算
  await asked(await signIn('alice'))

  await signIn('bob')
  await q(`UPDATE "OAuth2Client" SET "accessPolicy" = 'tenant_members' WHERE "clientId" = ?`, [p.clientId])
  await asked(bob)
  await q(`UPDATE "OAuth2Client" SET "accessPolicy" = 'anyone', "clientSecretHash" = NULL WHERE "clientId" = ?`, [p.clientId])
  await asked(bob) // 公开客户端
})

test('authorized apps can be listed and revoked by their owner only', async () => {
  const p = await createProject('revoke')
  const tokens = await login(p, 'bob')
  const others = await login(p, 'carol')
  const csrfToken = 'csrf'
  const cookie = `authjs.csrf-token=${csrfToken}|${createHash('sha256').update(csrfToken + process.env.NEXTAUTH_SECRET).digest('hex')}`
  const revoke = (body: object, headers = { cookie }) => connectedApps.DELETE(json('DELETE', body, headers))
  const list = async () => (await (await connectedApps.GET()).json()).applications as { clientId: string; name: string; scopes: string[] }[]

  as('alice')
  assert.deepEqual(await list(), [])
  assert.equal((await revoke({ clientId: p.clientId, csrfToken })).status, 404)
  as('bob')
  const [app] = await list()
  assert.deepEqual([app.clientId, app.name, app.scopes.sort()], [p.clientId, 'Shop', ['email', 'offline_access', 'openid', 'permissions']])
  assert.equal((await revoke({ clientId: p.clientId })).status, 400)
  const pending = new URL((await approve(p)).headers.get('location')!).searchParams.get('code')!
  assert.equal((await revoke({ clientId: p.clientId, csrfToken })).status, 200)
  assert.deepEqual(await list(), [])
  assert.equal((await exchange(p, pending)).status, 400)
  assert.equal((await refresh(p, tokens.refresh_token)).status, 400)
  assert.equal((await refresh(p, others.refresh_token)).status, 200)
  assert.ok(await one('SELECT 1 FROM "OAuth2Grant" WHERE "userId" = ? AND "clientId" = ?', ['bob', p.clientId]), '停用账号时仍要通知')
  assert.equal(Number((await one(`SELECT COUNT(*) AS n FROM "SecurityAuditEvent" WHERE "kind" = 'app_consent_revoked' AND "userId" = 'bob'`)).n), 1)
  assert.equal((await revoke({ clientId: p.clientId, csrfToken })).status, 404)

  // 兑换途中撤销：不留下刷新令牌
  const code = new URL((await approve(p)).headers.get('location')!).searchParams.get('code')!
  await q('DELETE FROM "OAuth2Consent" WHERE "userId" = ?', ['bob'])
  const late = await exchange(p, code)
  assert.deepEqual([late.status, (await late.json()).error], [400, 'invalid_grant'])
  assert.deepEqual(await list(), [])
  // 有同意记录之前就登录过的应用，也能看到和撤销
  const old = await login(p, 'bob')
  await q('DELETE FROM "OAuth2Consent" WHERE "userId" = ?', ['bob'])
  assert.deepEqual((await list()).map((a) => [a.clientId, a.scopes.length]), [[p.clientId, 4]])
  assert.equal((await revoke({ clientId: p.clientId, csrfToken })).status, 200)
  assert.equal((await refresh(p, old.refresh_token)).status, 400)
  assert.deepEqual(await list(), [])

  as('alice', p.tenantId)
  assert.equal((await application.DELETE(json('DELETE'), ctx(p.appId))).status, 200)
  assert.equal(Number((await one('SELECT COUNT(*) AS n FROM "OAuth2Consent"')).n), 0)
})
