import { createHmac } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { generateAuthenticationOptions } from '@simplewebauthn/server'
import { findUserByEmail } from '@/lib/data-access'
import { getAuthSecret } from '@/lib/auth-secret'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import {
  insertWebAuthnChallenge,
  listWebAuthnCredentials,
  pruneExpiredWebAuthnChallenges,
} from '@/lib/security-data-access'
import { getWebAuthnRpId } from '@/lib/webauthn-rp'

/** 同一邮箱每次得到相同的凭据 ID，避免从变化中看出是占位 */
function decoyCredentialId(email: string): string {
  return createHmac('sha256', getAuthSecret()).update(`passkey-decoy:${email}`).digest('base64url')
}

export async function POST(req: NextRequest) {
  try {
    await pruneExpiredWebAuthnChallenges()
    const body = (await req.json()) as { email?: unknown; csrfToken?: unknown }
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!email || !verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }

    const user = await findUserByEmail(email)
    const creds = user?.status ? (await listWebAuthnCredentials(user.id)).filter((c) => c.canLogin) : []
    // 没有账号或没有通行密钥时，同样返回一份看起来正常的选项，不透露邮箱是否已注册
    const allowed = creds.length ? creds : [{ credentialId: decoyCredentialId(email), transports: '["internal","hybrid"]' }]

    const options = await generateAuthenticationOptions({
      rpID: getWebAuthnRpId(),
      allowCredentials: allowed.map((c) => {
        let transports: ('ble' | 'cable' | 'hybrid' | 'internal' | 'nfc' | 'smart-card' | 'usb')[] | undefined
        if (c.transports) {
          try {
            transports = JSON.parse(c.transports) as ('ble' | 'cable' | 'hybrid' | 'internal' | 'nfc' | 'smart-card' | 'usb')[]
          } catch {
            transports = undefined
          }
        }
        return {
          id: c.credentialId,
          type: 'public-key' as const,
          transports,
        }
      }),
      userVerification: 'preferred',
    })

    const expiresAt = new Date(Date.now() + 300_000).toISOString()
    const challengeId = await insertWebAuthnChallenge({
      challenge: options.challenge,
      userId: null,
      kind: 'authenticate_login',
      email: null,
      metadata: JSON.stringify({ userId: creds.length ? user?.id : undefined }),
      expiresAtIso: expiresAt,
    })

    return NextResponse.json({ options, challengeId })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'Passkey 登录准备失败' }, { status: 500 })
  }
}
