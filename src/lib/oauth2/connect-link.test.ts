import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectLinkQuery, parseConnectLink } from './connect-link.ts'

test('a setup link prefills only the values it knows', () => {
  const sp = new URLSearchParams('client_name=Shop&code=shop&redirect_uri=https://a.test/cb&redirect_uri=https://b.test/cb&scope=openid permissions evil&access_policy=anyone')
  const prefill = parseConnectLink(sp)!
  assert.equal(prefill.redirectLines, 'https://a.test/cb\nhttps://b.test/cb')
  assert.deepEqual([prefill.name, prefill.code, prefill.confidential, prefill.scopes], ['Shop', 'shop', true, ['openid', 'permissions']])
  assert.equal(parseConnectLink(new URLSearchParams(connectLinkQuery(sp)))!.redirectLines, prefill.redirectLines, '带到下一步后内容不变')
  assert.ok(!connectLinkQuery(sp).includes('access_policy'))
  assert.equal(parseConnectLink(new URLSearchParams('client_name=App&token_endpoint_auth_method=none'))!.confidential, false)
  assert.equal(parseConnectLink(new URLSearchParams('client_name=App'))!.scopes, null)
})

test('a setup link cannot hide an extra address on the same line', () => {
  const sp = new URLSearchParams([['redirect_uri', 'https://a.test/cb\nhttps://evil.test/cb'], ['client_name', 'x']])
  assert.equal(parseConnectLink(sp)!.redirectLines, '')
  assert.equal(parseConnectLink(new URLSearchParams('q=1')), null)
})
