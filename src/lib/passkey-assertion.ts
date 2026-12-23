import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server'
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture } from '@simplewebauthn/types'
import {
  insertWebAuthnChallenge,
  recordWebAuthnUse,
  type getWebAuthnCredentialByCredentialId,
  type WebAuthnChallengeKind,
} from '@/lib/security-data-access'
import { getWebAuthnExpectedOrigin, getWebAuthnRpId } from '@/lib/webauthn-rp'

function parseTransports(raw: string | null): AuthenticatorTransportFuture[] | undefined {
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as AuthenticatorTransportFuture[]
  } catch {
    return undefined
  }
}

/** 生成通行密钥验证选项，并登记 5 分钟内有效的挑战 */
export async function createPasskeyChallenge(params: {
  kind: WebAuthnChallengeKind
  credentials: { credentialId: string; transports: string | null }[]
  userVerification: 'required' | 'preferred'
  /** 只有这个用户能使用该挑战；为空时由 metadata 说明 */
  userId: string | null
  metadata?: string
}) {
  const options = await generateAuthenticationOptions({
    rpID: getWebAuthnRpId(),
    allowCredentials: params.credentials.map((c) => ({ id: c.credentialId, transports: parseTransports(c.transports) })),
    userVerification: params.userVerification,
  })
  const challengeId = await insertWebAuthnChallenge({
    challenge: options.challenge,
    userId: params.userId,
    kind: params.kind,
    email: null,
    metadata: params.metadata ?? null,
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
  })
  return { options, challengeId }
}

/**
 * 核对通行密钥签名并更新计数。调用方须先确认凭据属于该用户、用途相符，并已用掉挑战。
 * 注册时验证过指纹或 PIN 的通行密钥，这里总是要求验证 */
export async function verifyPasskeyAssertion(
  row: NonNullable<Awaited<ReturnType<typeof getWebAuthnCredentialByCredentialId>>>,
  response: AuthenticationResponseJSON,
  expectedChallenge: string,
  requireUserVerification: boolean
): Promise<boolean> {
  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: getWebAuthnExpectedOrigin(),
    expectedRPID: getWebAuthnRpId(),
    credential: {
      id: row.credentialId,
      publicKey: Buffer.from(row.publicKey, 'base64url'),
      counter: row.counter,
      transports: parseTransports(row.transports),
    },
    requireUserVerification: requireUserVerification || row.requiresUserVerification,
  }).catch((e) => {
    // 内容残缺或签名不符时库会抛错
    console.warn('[passkey]', e)
    return null
  })
  if (!result?.verified) return false
  await recordWebAuthnUse(row.credentialId, result.authenticationInfo.newCounter, result.authenticationInfo.userVerified)
  return true
}
