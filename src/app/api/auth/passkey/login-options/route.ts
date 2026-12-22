import { createHmac } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { findUserByEmail } from '@/lib/data-access'
import { getAuthSecret } from '@/lib/auth-secret'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { createPasskeyChallenge } from '@/lib/passkey-assertion'
import { listWebAuthnCredentials, pruneExpiredWebAuthnChallenges } from '@/lib/security-data-access'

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

    return NextResponse.json(await createPasskeyChallenge({
      kind: 'authenticate_login', credentials: allowed, userVerification: 'preferred', userId: null,
      metadata: JSON.stringify({ userId: creds.length ? user?.id : undefined }),
    }))
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'Passkey 登录准备失败' }, { status: 500 })
  }
}
