import { test, mock } from 'node:test'
import assert from 'node:assert/strict'

let codes: string[] = []
const lookups: string[] = []
mock.module('../auth.ts', { namedExports: { auth: async () => ({ user: { id: 'u' }, currentTenantId: 't', tenantPermissionCodes: codes }) } })
mock.module('./data-access.ts', {
  namedExports: { getApplicationById: async (id: string) => { lookups.push(id); return { id, name: 'Shop' } } },
})
const { getCurrentApplication } = await import('./current-application.ts')

test('没有所需权限时不查询应用', async () => {
  codes = []
  assert.equal(await getCurrentApplication('a'), null)
  codes = ['feature:read']
  assert.equal(await getCurrentApplication('a', 'feature:read'), null)
  codes = ['application:read']
  assert.equal(await getCurrentApplication('a', 'feature:read'), null)
  assert.deepEqual(lookups, [])
})

test('权限齐全时返回应用', async () => {
  codes = ['application:read', 'feature:read']
  assert.equal((await getCurrentApplication('a', 'feature:read'))?.app.name, 'Shop')
  assert.deepEqual(lookups, ['a'])
})
