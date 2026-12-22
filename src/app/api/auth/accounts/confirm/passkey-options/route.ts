import { NextRequest, NextResponse } from 'next/server'
import { confirmPasskeys } from '@/lib/account-confirm'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { listBrowserAccounts, signedOutResponse } from '@/lib/browser-accounts'
import { createPasskeyChallenge } from '@/lib/passkey-assertion'
import { getUserMfaRow, pruneExpiredWebAuthnChallenges } from '@/lib/security-data-access'

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { csrfToken?: unknown; accountId?: unknown } | null
    const accountId = body?.accountId
    if (typeof accountId !== 'string' || !verifyAuthCsrf(req.headers.get('cookie'), body?.csrfToken as string)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!(await listBrowserAccounts(req.headers)).some((a) => a.id === accountId)) return signedOutResponse()

    await pruneExpiredWebAuthnChallenges()
    const credentials = await confirmPasskeys(accountId, !!(await getUserMfaRow(accountId))?.mfaEnabled)
    if (!credentials.length) return NextResponse.json({ error: '这个账号没有可用的通行密钥' }, { status: 400 })
    return NextResponse.json(await createPasskeyChallenge({
      kind: 'confirm_account', credentials, userVerification: 'required', userId: accountId,
    }))
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '通行密钥验证准备失败' }, { status: 500 })
  }
}
