import type { AuthenticationResponseJSON } from '@simplewebauthn/types'
import { listBrowserAccounts, type BrowserAccount } from '@/lib/browser-accounts'
import { getUserByIdGlobal } from '@/lib/data-access'
import { failureLimitExceeded, passwordFailureLimits, recordFailure } from '@/lib/failure-limit'
import { githubConfigured } from '@/lib/github-login'
import { localCallbackUrl } from '@/lib/local-callback-url'
import { spendMfaCode } from '@/lib/mfa-code'
import { matchesLoginHint, parseReauthRequest, reauthRequired } from '@/lib/oauth2/reauth'
import { verifyPasskeyAssertion } from '@/lib/passkey-assertion'
import { verifyStoredPassword } from '@/lib/password'
import {
  consumeWebAuthnChallenge,
  getUserMfaRow,
  getWebAuthnCredentialByCredentialId,
  hasGithubLinked,
  listWebAuthnCredentials,
  onMfaPassed,
  reserveTotpAttempt,
} from '@/lib/security-data-access'

/**
 * 重新验证这个浏览器里已登录的账号，不必整页重新登录。
 *
 * 已有的会话加上一次本人验证即可。开启两步验证的账号只接受第二步的验证方式：
 * 只知道密码，或浏览器里恰好登录着 GitHub，都不足以通过。
 */
export type ConfirmMethod = 'passkey' | 'password' | 'github' | 'totp' | 'backup'

export type ConfirmableAccount = BrowserAccount & {
  methods: ConfirmMethod[]
  /** 发起登录的应用指明的账号；只影响显示 */
  hinted: boolean
  /** 上次验证仍符合应用要求，选中后不必再验证 */
  fresh: boolean
}

/** 能用来重新验证该账号的通行密钥 */
export async function confirmPasskeys(userId: string, mfaEnabled: boolean) {
  return (await listWebAuthnCredentials(userId)).filter((c) => (mfaEnabled ? c.canMfa : c.canLogin))
}

export async function confirmMethods(userId: string): Promise<ConfirmMethod[]> {
  const [user, mfa, github] = await Promise.all([getUserByIdGlobal(userId), getUserMfaRow(userId), hasGithubLinked(userId)])
  const mfaEnabled = !!mfa?.mfaEnabled
  const methods: ConfirmMethod[] = (await confirmPasskeys(userId, mfaEnabled)).length ? ['passkey'] : []
  if (mfaEnabled) {
    if (mfa?.totpSecretEnc) methods.push('totp')
    if (mfa?.backupCodesSalt) methods.push('backup')
  } else {
    if (user?.password?.trim()) methods.push('password')
    if (github && githubConfigured()) methods.push('github')
  }
  return methods
}

/** 重新验证时可选的账号；应用用 `login_hint` 指明的（账号 ID 或邮箱）排在最前 */
export async function listConfirmableAccounts(headers: Headers, callbackUrl: string | null): Promise<ConfirmableAccount[]> {
  const origin = 'http://local'
  const target = new URL(localCallbackUrl(callbackUrl, origin), origin)
  const params = target.pathname === '/oauth/authorize' ? target.searchParams : new URLSearchParams()
  const reauth = params.size ? parseReauthRequest(params) : null
  const accounts = await Promise.all((await listBrowserAccounts(headers)).map(async (account) => ({
    ...account,
    methods: await confirmMethods(account.id),
    hinted: matchesLoginHint(params, account),
    fresh: !!reauth && !reauthRequired(reauth, account.authTime),
  })))
  return accounts.sort((a, b) => Number(b.hinted) - Number(a.hinted))
}

export type ConfirmInput = {
  kind?: unknown
  password?: unknown
  code?: unknown
  passkey?: { challengeId?: unknown; credential?: AuthenticationResponseJSON }
}

/** 核对本人；调用前须确认该账号已在这个浏览器登录。GitHub 要跳转，由回调处理 */
export async function confirmOwner(userId: string, input: ConfirmInput, ip: string): Promise<'ok' | 'failed' | 'limited'> {
  const method = (await confirmMethods(userId)).find((m) => m === input.kind)
  const code = typeof input.code === 'string' ? input.code : ''
  let ok = false

  if (method === 'password') {
    const user = await getUserByIdGlobal(userId)
    if (!user) return 'failed'
    const limits = passwordFailureLimits(user.email, ip)
    if ((await failureLimitExceeded(limits)) != null) return 'limited'
    ok = typeof input.password === 'string' && !!input.password && verifyStoredPassword(user.password, input.password)
    if (!ok) await recordFailure(limits)
  } else if (method === 'totp' || method === 'backup') {
    if (method === 'totp' && !(await reserveTotpAttempt(userId, Math.floor(Date.now() / 1000)))) return 'limited'
    const mfa = await getUserMfaRow(userId)
    ok = !!mfa?.mfaEnabled && (await spendMfaCode(userId, mfa, method, code))
  } else if (method === 'passkey') {
    const { challengeId, credential } = input.passkey ?? {}
    if (typeof challengeId !== 'string' || !credential) return 'failed'
    const consumed = await consumeWebAuthnChallenge(challengeId, 'confirm_account')
    const row = await getWebAuthnCredentialByCredentialId(String(credential.id))
    const mfaEnabled = !!(await getUserMfaRow(userId))?.mfaEnabled
    ok = consumed?.userId === userId && row?.userId === userId && (mfaEnabled ? row.canMfa : row.canLogin) &&
      (await verifyPasskeyAssertion(row, credential, consumed.challenge, true))
  }
  if (!ok) return 'failed'
  // 与登录时通过第二步相同：清零失败次数，并取消未使用的恢复申请
  if (method !== 'password' && (await getUserMfaRow(userId))?.mfaEnabled) await onMfaPassed(userId)
  return 'ok'
}
