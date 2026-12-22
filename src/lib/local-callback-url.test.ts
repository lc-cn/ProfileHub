import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localCallbackUrl } from './local-callback-url.ts'

const origin = 'https://id.example.com'

test('localCallbackUrl keeps same-origin targets including query and hash', () => {
  assert.equal(localCallbackUrl('/oauth/consent?client_id=a&scope=openid#x', origin), '/oauth/consent?client_id=a&scope=openid#x')
  assert.equal(localCallbackUrl(`${origin}/profile`, origin), '/profile')
})

test('localCallbackUrl falls back to the home page for anything else', () => {
  for (const raw of [null, '', 'https://other.example.com/', '//other.example.com', '/.//other.example.com', `${origin}//other.example.com`, 'mailto:a@example.com', 'http://[']) {
    assert.equal(localCallbackUrl(raw, origin), '/')
  }
})
