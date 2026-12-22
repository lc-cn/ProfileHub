import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

type Auth = { user: { id: string }; currentTenantId?: string | null; isPlatformAdmin?: boolean } | null
let current: Auth = null
mock.module('../src/auth.ts', { namedExports: {
  auth: (handler: (req: NextRequest) => unknown) => async (req: NextRequest) => handler(Object.assign(req, { auth: current })),
} })
const { proxy } = await import('../src/proxy.ts')

async function visit(path: string, auth: Auth) {
  current = auth
  const res = await proxy(new NextRequest(`https://idp.example.test${path}`), undefined as never) as Response
  const location = res.headers.get('location')
  return location ? new URL(location) : null
}
const member: Auth = { user: { id: 'u' }, currentTenantId: null }
const admin: Auth = { user: { id: 'a' }, currentTenantId: null, isPlatformAdmin: true }

test('account security works without an organization, organization data does not', async () => {
  for (const path of ['/profile', '/mfa', '/api/webauthn/register/options', '/api/webauthn/credentials/x', '/api/security/mfa/status']) {
    assert.equal(await visit(path, member), null, path)
    assert.equal(await visit(path, admin), null, path)
    assert.equal((await visit(path, null))?.pathname, '/login', path)
  }
  for (const path of ['/users', '/api/users', '/api/applications', '/api/system-config', '/api/securityx']) {
    assert.equal((await visit(path, member))?.pathname, '/no-tenant', path)
    assert.equal((await visit(path, admin))?.pathname, '/platform', path)
  }
})

test('the sign-in page is reachable again only when a fresh sign-in is requested', async () => {
  assert.equal((await visit('/login?callbackUrl=/profile', member))?.pathname, '/profile')
  assert.equal(await visit('/login?reauth=1&callbackUrl=/profile', member), null)
  assert.equal(await visit('/login?add=1', member), null)
  assert.equal(await visit('/recover/mfa?token=x', null), null)
  for (const auth of [null, member, admin]) assert.equal(await visit('/logout?ticket=x', auth), null)
  const login = (await visit('/oauth/authorize?client_id=c&prompt=login', null))!
  const callback = new URL(login.searchParams.get('callbackUrl')!, login)
  assert.deepEqual([login.pathname, callback.pathname, callback.searchParams.get('prompt')], ['/login', '/oauth/authorize', 'login'])
  assert.ok(Math.abs(Number(callback.searchParams.get('login_after')) - Date.now() / 1000) < 5, '首次登录后不应再要求登录一次')
})
