import { afterEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { trustedRequest } from '../worker/request.ts'
import { mailConfigured, MailSendError, sendMail } from '../src/lib/mailer.ts'
import { planSecrets, requiredSecrets, vercelBuildSkipReason } from '../scripts/sync-worker-secrets.mjs'

const SMTP = ['SMTP_HOST', 'SMTP_FROM', 'SMTP_USER', 'SMTP_PASS'] as const
afterEach(() => { mock.restoreAll(); for (const name of SMTP) delete process.env[name] })

test('Worker 入口只采信 Cloudflare 提供的来源 IP 和域名', async () => {
  const spoofed = { 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '1.1.1.1', forwarded: 'for=1.1.1.1', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'http' }
  const direct = trustedRequest(new Request('https://id.test/login?a=1', {
    method: 'POST', body: 'x=1', headers: { ...spoofed, 'cf-connecting-ip': '203.0.113.7', cookie: 'a=b' },
  }))
  assert.equal(direct.headers.get('x-forwarded-for'), '203.0.113.7')
  assert.equal(direct.headers.get('x-real-ip'), null)
  assert.equal(direct.headers.get('forwarded'), null)
  assert.equal(direct.headers.get('x-forwarded-host'), 'id.test')
  assert.equal(direct.headers.get('x-forwarded-proto'), 'https')
  assert.equal(direct.headers.get('cookie'), 'a=b')
  assert.equal(`${direct.method} ${direct.url} ${await direct.text()}`, 'POST https://id.test/login?a=1 x=1')
  // 其他 Worker 通过 Service Binding 调用时没有来源 IP
  assert.equal(trustedRequest(new Request('https://id.test/', { headers: spoofed })).headers.get('x-forwarded-for'), null)
})

test('SMTP_HOST 为 Resend 时走 HTTPS 接口，失败信息不带密钥和收件人', async () => {
  Object.assign(process.env, { SMTP_HOST: 'smtp.resend.com', SMTP_FROM: 'ProfileHub <no-reply@id.test>', SMTP_USER: 'resend', SMTP_PASS: 're_key' })
  assert.equal(mailConfigured(), true)
  const calls: { url: string; init: RequestInit }[] = []
  let status = 200
  mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return Response.json({ message: 'user@x.test is not allowed' }, { status })
  })
  await sendMail('user@x.test', '主题', ['第一段', '第二段'])
  assert.equal(calls[0].url, 'https://api.resend.com/emails')
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer re_key')
  assert.ok(new Headers(calls[0].init.headers).get('user-agent'))
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    from: 'ProfileHub <no-reply@id.test>', to: ['user@x.test'], subject: '主题', text: '第一段\n\n第二段',
  })
  status = 403
  await assert.rejects(sendMail('user@x.test', '主题', ['正文']), (e: Error) =>
    e instanceof MailSendError && !/re_key|user@x\.test/.test(`${e.message} ${(e.cause as Error).message}`))
  process.env.SMTP_PASS = 're_bad\nkey'
  await assert.rejects(sendMail('user@x.test', '主题', ['正文']), (e: Error) => e instanceof MailSendError && !e.message.includes('re_bad'))
  process.env.SMTP_PASS = 're_key'
  await assert.rejects(sendMail('user@x.test, other@x.test', '主题', ['正文']), MailSendError)
  assert.equal(calls.length, 2)
})

test('复制密钥：缺少或格式不对时拒绝，PEM 私钥转成 Base64，不认识的变量只报名字', () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  const source: Record<string, string> = {
    DATABASE_URL: 'libsql://db.test', DATABASE_AUTH_TOKEN: 't', NEXTAUTH_URL: 'https://id.test', NEXTAUTH_SECRET: 's'.repeat(32),
    SECRETS_ENCRYPTION_KEY: 'a'.repeat(64), RATE_LIMIT_PEPPER: 'b'.repeat(64), OAUTH_RSA_PRIVATE_KEY_PEM: pem.replace(/\n/g, '\\n'),
    GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: '', VERCEL_ENV: 'production', OTHER: 'x',
  }
  const plan = planSecrets(source)
  assert.deepEqual(plan.problems, [])
  assert.deepEqual(requiredSecrets().filter((name: string) => !(name in plan.secrets)), [])
  assert.equal(Buffer.from(plan.secrets.OAUTH_RSA_PRIVATE_KEY_B64, 'base64').toString().trim(), pem.trim())
  assert.deepEqual([plan.blank, plan.ignored], [['GITHUB_CLIENT_SECRET'], ['OTHER']])
  const bad = planSecrets({ ...source, NEXTAUTH_SECRET: '', NEXTAUTH_URL: 'http://localhost:3000', RATE_LIMIT_PEPPER: 'short' })
  assert.deepEqual(bad.problems, ['缺少 NEXTAUTH_SECRET', 'NEXTAUTH_URL 不是 https 站点地址', 'RATE_LIMIT_PEPPER 不是 64 位十六进制'])

  // vercel env pull 给 Secret 类型写的是占位文字，不能当成真实的值复制
  const pulled = planSecrets({ ...source, NEXTAUTH_SECRET: '[SENSITIVE]', SMTP_PASS: '[SENSITIVE]' })
  assert.deepEqual(pulled.problems, ['缺少 NEXTAUTH_SECRET'])
  assert.deepEqual([...pulled.blank].sort(), ['GITHUB_CLIENT_SECRET', 'NEXTAUTH_SECRET', 'SMTP_PASS'])
  assert.ok(!('SMTP_PASS' in pulled.secrets) && !('NEXTAUTH_SECRET' in pulled.secrets))
})

test('Vercel 构建只在生产环境且提供了 Cloudflare 令牌时复制密钥', () => {
  assert.equal(vercelBuildSkipReason({ VERCEL_ENV: 'production', CLOUDFLARE_API_TOKEN: 't' }), undefined)
  assert.ok(vercelBuildSkipReason({ VERCEL_ENV: 'preview', CLOUDFLARE_API_TOKEN: 't' }))
  assert.ok(vercelBuildSkipReason({ VERCEL_ENV: 'production' }))
})
