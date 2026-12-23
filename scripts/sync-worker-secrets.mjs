/**
 * 把 Vercel 生产环境变量复制到 Cloudflare Worker，让两边使用同一数据库和同一组密钥，
 * 切换后已登录的会话、两步验证和下游签名都继续有效。只输出变量名，不输出值。
 *
 * Vercel 的 Secret 类型只有构建和运行时能读到，因此在 Vercel 的生产构建里运行（见 vercel.json）：
 * 设置了 CLOUDFLARE_API_TOKEN 才会复制，失败不影响 Vercel 部署。
 *
 *   pnpm worker:sync-secrets --vercel-build
 *
 * 也可以从包含真实值的本机文件复制：
 *
 *   pnpm worker:sync-secrets <文件> [--dry-run]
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
/** `vercel env pull` 写给 Secret 类型变量的占位文字，不是真实的值 */
const PLACEHOLDER = '[SENSITIVE]'
/** Vercel 自己写入的变量，应用不使用 */
const PLATFORM = /^(VERCEL|TURBO|NX)(_|$)/

export function requiredSecrets(jsonc = readFileSync(CONFIG, 'utf8')) {
  return JSON.parse(jsonc.replace(/^\s*\/\/.*$/gm, '')).secrets.required
}

export function planSecrets(source, required = requiredSecrets()) {
  const value = (name) => {
    const text = source[name]?.trim()
    return text === PLACEHOLDER ? undefined : text
  }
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
    // 为空，或只有占位文字
    blank: names.filter((name) => known.has(name) && !value(name)),
    ignored: names.filter((name) => !known.has(name) && !PLATFORM.test(name)),
  }
}

/** 不返回原因时表示应当复制 */
export function vercelBuildSkipReason(env) {
  if (env.VERCEL_ENV !== 'production') return '不是 Vercel 生产构建'
  if (!env.CLOUDFLARE_API_TOKEN?.trim()) return '没有设置 CLOUDFLARE_API_TOKEN'
}

/** 返回是否成功 */
function sync(source, { dryRun = false, listIgnored = true } = {}) {
  const { secrets, problems, blank, ignored } = planSecrets(source)
  console.log(`将复制：${Object.keys(secrets).join('、') || '无'}`)
  if (blank.length) console.log(`没有真实的值（Vercel 的 Secret 类型不能导出）：${blank.join('、')}`)
  if (listIgnored && ignored.length) console.log(`应用不认识，未复制：${ignored.join('、')}`)
  if (problems.length) {
    console.error(`没有改动任何内容：\n- ${problems.join('\n- ')}`)
    return false
  }
  if (dryRun) {
    console.log('试运行，没有改动任何内容。')
    return true
  }
  const result = spawnSync('pnpm', ['exec', 'wrangler', 'secret', 'bulk', '--name', 'profilehub'], {
    input: JSON.stringify(secrets),
    stdio: ['pipe', 'inherit', 'inherit'],
    timeout: 120_000,
  })
  return result.status === 0
}

function main() {
  const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean' }, 'vercel-build': { type: 'boolean' } },
  })
  if (options['vercel-build']) {
    const reason = vercelBuildSkipReason(process.env)
    if (reason) return console.log(`跳过复制密钥到 Cloudflare：${reason}`)
    // 线上仍由 Vercel 提供服务，复制失败不能让它的部署失败
    let copied = false
    try {
      copied = sync(process.env, { listIgnored: false })
    } catch {
      copied = false
    }
    console.log(copied
      ? '密钥已复制到 Cloudflare。请删除 Vercel 上的 CLOUDFLARE_API_TOKEN。'
      : '密钥没有复制到 Cloudflare，原因见上方。Vercel 部署不受影响。')
    return
  }
  if (positionals.length !== 1) {
    console.error('用法：pnpm worker:sync-secrets --vercel-build，或 pnpm worker:sync-secrets <文件> [--dry-run]')
    process.exit(1)
  }
  if (!sync(dotenv.parse(readFileSync(positionals[0])), { dryRun: options['dry-run'] })) process.exit(1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
