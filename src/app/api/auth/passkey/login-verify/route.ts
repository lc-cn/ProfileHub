import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthenticationResponse } from '@simplewebauthn/server'
import type { AuthenticationResponseJSON } from '@simplewebauthn/types'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import {
  consumeWebAuthnChallenge,
  getWebAuthnCredentialByCredentialId,
  pruneExpiredWebAuthnChallenges,
  updateWebAuthnCredentialCounter,
} from '@/lib/security-data-access'
import { startSession } from '@/lib/session-response'
import { getWebAuthnExpectedOrigin, getWebAuthnRpId } from '@/lib/webauthn-rp'

export async function POST(req: NextRequest) {
  try {
    await pruneExpiredWebAuthnChallenges()
    const body = (await req.json()) as {
      csrfToken?: unknown
      challengeId?: unknown
      credential?: AuthenticationResponseJSON
    }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    const challengeId = typeof body.challengeId === 'string' ? body.challengeId : ''
    const credential = body.credential
    if (!credential || !challengeId || !verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }

    const consumed = await consumeWebAuthnChallenge(challengeId, 'authenticate_login')
    if (!consumed || !consumed.metadata) {
      return NextResponse.json({ error: '挑战已过期，请重试' }, { status: 400 })
    }
    // 以下失败一律返回同一结果，避免看出邮箱是否存在、是否有登录用的 Passkey
    const invalid = () => NextResponse.json({ error: 'Passkey 验证失败' }, { status: 400 })
    let userId: string
    try {
      const meta = JSON.parse(consumed.metadata) as { userId?: string }
      if (!meta.userId) throw new Error('no user')
      userId = meta.userId
    } catch {
      return invalid()
    }

    const credId = credential.id
    const row = await getWebAuthnCredentialByCredentialId(credId)
    if (!row || row.userId !== userId || !row.canLogin) {
      return invalid()
    }

    const verified = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: consumed.challenge,
      expectedOrigin: getWebAuthnExpectedOrigin(),
      expectedRPID: getWebAuthnRpId(),
      credential: {
        id: row.credentialId,
        publicKey: Buffer.from(row.publicKey, 'base64url'),
        counter: row.counter,
        transports: row.transports ? (JSON.parse(row.transports) as ('ble' | 'internal' | 'usb' | 'hybrid' | 'nfc' | 'cable' | 'smart-card')[]) : [],
      },
      requireUserVerification: false,
    }).catch((e) => {
      // 内容残缺或签名不符时库会抛错
      console.warn('[passkey-login]', e)
      return null
    })

    if (!verified?.verified) return invalid()

    await updateWebAuthnCredentialCounter(row.credentialId, verified.authenticationInfo.newCounter)

    return startSession(req, (mfaPending) => NextResponse.json({ ok: true, mfaPending }), userId)
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'Passkey 登录失败' }, { status: 500 })
  }
}
