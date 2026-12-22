import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { confirmIdentity } from '@/lib/identity-check'
import { requireBusinessSession } from '@/lib/console-auth'
import { buildTotpAuthUri, newTotpSecret, resolveTotpIssuer } from '@/lib/mfa-totp'
import { sealSecret } from '@/lib/secrets-aead'
import { getUserMfaRow, insertWebAuthnChallenge, pruneExpiredWebAuthnChallenges } from '@/lib/security-data-access'

export async function POST(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response

    const existing = await getUserMfaRow(gate.userId)
    if (existing?.mfaEnabled) {
      return NextResponse.json({ error: 'MFA 已开启' }, { status: 400 })
    }

    await pruneExpiredWebAuthnChallenges()
    const body = (await req.json()) as { csrfToken?: unknown; password?: unknown }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const denied = await confirmIdentity(req, gate.session, body.password)
    if (denied) return denied

    const secret = newTotpSecret()
    const issuer = await resolveTotpIssuer()
    const otpauthUrl = buildTotpAuthUri({ secret, issuer, accountEmail: gate.session.user.email ?? gate.userId })
    const sealed = sealSecret(secret, `mfa_totp_setup:${gate.userId}`)
    const expiresAt = new Date(Date.now() + 600_000).toISOString()
    const challengeId = await insertWebAuthnChallenge({
      challenge: crypto.randomUUID(),
      userId: gate.userId,
      kind: 'mfa_totp_setup',
      email: null,
      metadata: JSON.stringify({ sealed }),
      expiresAtIso: expiresAt,
    })

    return NextResponse.json({ challengeId, otpauthUrl })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '准备失败' }, { status: 500 })
  }
}
