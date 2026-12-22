import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { requireMfaPendingSession } from '@/lib/mfa-session-gate'
import { createPasskeyChallenge } from '@/lib/passkey-assertion'
import { listWebAuthnCredentials, pruneExpiredWebAuthnChallenges } from '@/lib/security-data-access'

export async function POST(req: NextRequest) {
  try {
    const gate = await requireMfaPendingSession()
    if (!gate.ok) return gate.response

    await pruneExpiredWebAuthnChallenges()
    const body = (await req.json()) as { csrfToken?: unknown }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }

    const creds = await listWebAuthnCredentials(gate.userId)
    const mfaCreds = creds.filter((c) => c.canMfa)
    if (!mfaCreds.length) {
      return NextResponse.json({ error: '未注册可用于 MFA 的 Passkey' }, { status: 400 })
    }

    return NextResponse.json(await createPasskeyChallenge({
      kind: 'authenticate_mfa', credentials: mfaCreds, userVerification: 'required', userId: gate.userId,
    }))
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'MFA Passkey 选项生成失败' }, { status: 500 })
  }
}
