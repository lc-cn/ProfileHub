import assert from 'node:assert/strict'
import { test } from 'node:test'
import { explainRedirectMismatch } from './client-uris.ts'

test('explainRedirectMismatch points at the closest registered address', () => {
  const registered = ['https://other.test/cb', 'https://app.test/', 'https://app.test/oauth/cb']
  const cases: [string, string, string | null][] = [
    ['https://app.test/oauth/cb/', 'slash', 'https://app.test/oauth/cb'],
    ['https://app.test', 'slash', 'https://app.test/'],
    ['https://app.test/oauth/cb?x=1', 'query', 'https://app.test/oauth/cb'],
    ['https://app.test/callback', 'path', 'https://app.test/'],
    ['http://app.test/oauth/cb', 'origin', 'https://app.test/'],
    ['https://app.test:8443/oauth/cb', 'origin', 'https://app.test/'],
    ['https://app.test.evil.test/oauth/cb', 'host', null],
    ['not a url', 'invalid', null],
  ]
  for (const [received, kind, closest] of cases) assert.deepEqual(explainRedirectMismatch(received, registered), { kind, closest }, received)
})
