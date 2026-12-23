/**
 * 把 Vercel 生产环境变量复制到 Cloudflare Worker，让两边使用同一数据库和同一组密钥，
 * 切换后已登录的会话、两步验证和下游签名都继续有效。只输出变量名，不输出值。
 *
 *   vercel env pull .env.vercel --environment=production
 *   pnpm worker:sync-secrets .env.vercel --dry-run
 *   pnpm worker:sync-secrets .env.vercel
 *   rm .env.vercel
 */
import { spawnSync } from 'node:child_process'
import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import dotenv from 'dotenv'

const CONFIG = new URL('../wrangler.jsonc', import.meta.url)
const OPTIONAL = [
  'ALLOW_SELF_SERVICE_TENANT_CREATE', 'AUTH_SECRET', 'AUTH_URL', 'ENFORCE_RBAC_ON_WRITE', 'FEATURE_INVITES', 'FEATURE_OWNER_TRANSFER',
  'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'MFA_RECOVERY_LOG_ONLY', 'MFA_TOTP_ISSUER', 'OAUTH_ISSUER_URL',
  'OAUTH_JWT_SECRET', 'OAUTH_RSA_EXTRA_KEYS', 'OAUTH_RSA_KID', 'OIDC_EXTRA_POST_LOGOUT_REDIRECT_URIS', 'OIDC_EXTRA_REDIRECT_URIS',
  'REGISTRATION_OPEN', 'SMTP_FROM', 'SMTP_HOST', 'SMTP_PASS', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER',
]
/** Vercel 自己写入的变量，应用不使用 */
const PLATFORM = /^(VERCEL|TURBO|NX)(_|$)/

export function requiredSecrets(jsonc = readFileSync(CONFIG, 'utf8')) {
  return JSON.parse(jsonc.replace(/^\s*\/\/.*$/gm, '')).secrets.required
}

export function planSecrets(source, required = requiredSecrets()) {
  const value = (name) => source[name]?.trim()
  const secrets = {}
  for (const name of [...required, ...OPTIONAL]) if (value(name)) secrets[name] = value(name)
  if (!secrets.OAUTH_RSA_PRIVATE_KEY_B64 && value('OAUTH_RSA_PRIVATE_KEY_PEM')) {
    secrets.OAUTH_RSA_PRIVATE_KEY_B64 = Buffer.from(value('OAUTH_RSA_PRIVATE_KEY_PEM').replace(/\\n/g, '\n')).toString('base64')
  }

  const problems = required.filter((name) => !secrets[name]).map((name) => `缺少 ${name}`)
  const check = (name, ok, message) => { if (secrets[name] && !ok(secrets[name])) problems.push(`${name} ${message}`) }
  check('DATABASE_URL', (v) => v.startsWith('libsql:'), '不是 libsql: 地址')
  check('NEXTAUTH_URL', (v) => /^https:\/\/[^/]+\/?$/.test(v), '不是 https 站点地址')
  check('SECRETS_ENCRYPTION_KEY', (v) => /^[0-9a-f]{64}$/i.test(v), '不是 64 位十六进制')
  check('RATE_LIMIT_PEPPER', (v) => /^[0-9a-f]{64}$/i.test(v), '不是 64 位十六进制')
  check('OAUTH_RSA_PRIVATE_KEY_B64', (v) => {
    try { return createPrivateKey(Buffer.from(v, 'base64').toString()).asymmetricKeyType === 'rsa' } catch { return false }
  }, '不是有效的 RSA 私钥')
  check('SMTP_HOST', (v) => /(^|\.)resend\.com$/i.test(v), '不是 Resend：Workers 上只能通过 Resend 发信')

  const known = new Set([...required, ...OPTIONAL, 'OAUTH_RSA_PRIVATE_KEY_PEM'])
  const names = Object.keys(source)
  return {
    secrets,
    problems,
    // Vercel 的 Secret 类型只能写入、不能读回，拉取时为空
    blank: names.filter((name) => known.has(name) && !value(name)),
    ignored: names.filter((name) => !known.has(name) && !PLATFORM.test(name)),
  }
}

function main() {
  const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { 'dry-run': { type: 'boolean' } } })
  if (positionals.length !== 1) {
    console.error('用法：pnpm worker:sync-secrets <vercel env pull 得到的文件> [--dry-run]')
    process.exit(1)
  }
  const { secrets, problems, blank, ignored } = planSecrets(dotenv.parse(readFileSync(positionals[0])))
  console.log(`将复制：${Object.keys(secrets).join('、') || '无'}`)
  if (blank.length) console.log(`值为空（Vercel 的 Secret 类型读不回来，需要手动填写）：${blank.join('、')}`)
  if (ignored.length) console.log(`应用不认识，未复制：${ignored.join('、')}`)
  if (problems.length) {
    console.error(`没有改动任何内容：\n- ${problems.join('\n- ')}`)
    process.exit(1)
  }
  if (options['dry-run']) return console.log('试运行，没有改动任何内容。')
  const result = spawnSync('pnpm', ['exec', 'wrangler', 'secret', 'bulk', '--name', 'profilehub'], {
    input: JSON.stringify(secrets),
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  process.exit(result.status ?? 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
