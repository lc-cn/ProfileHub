import { createPrivateKey, createPublicKey } from 'node:crypto'
import { compactVerify, decodeProtectedHeader, exportJWK, importPKCS8, importSPKI, jwtVerify, SignJWT, type JWTPayload, type JWK } from 'jose'
import { getOAuthIssuer } from '@/lib/oauth2/issuer'

/** 默认值保持不变，让已缓存 JWKS 的下游不受升级影响；更换签名密钥时必须同时换一个新的 kid。 */
function currentKid(): string {
  return process.env.OAUTH_RSA_KID?.trim() || 'oauth-rsa-1'
}

const isPem = (s: string) => s.includes('-----BEGIN')

type VerificationKey = { kid: string; publicSpkiPem: string }
let extraCache: { raw: string; keys: VerificationKey[] } | undefined

/**
 * 轮换重叠期内额外发布的验签公钥。`OAUTH_RSA_EXTRA_KEYS` 为 JSON：
 * `[{"kid":"oauth-rsa-1","key":"<PEM 或其 Base64，公钥私钥均可>"}]`，只会对外发布公钥。
 */
function getExtraKeys(): VerificationKey[] {
  const raw = process.env.OAUTH_RSA_EXTRA_KEYS?.trim()
  if (!raw) return []
  if (extraCache?.raw === raw) return extraCache.keys
  try {
    const entries = JSON.parse(raw) as { kid?: unknown; key?: unknown }[]
    const keys = entries.map(({ kid, key }) => {
      if (typeof kid !== 'string' || !kid.trim() || typeof key !== 'string') throw new Error('invalid entry')
      const pem = isPem(key) ? key.replace(/\\n/g, '\n') : Buffer.from(key, 'base64').toString('utf8')
      const publicKey = createPublicKey(pem)
      if (publicKey.asymmetricKeyType !== 'rsa') throw new Error('not RSA')
      return { kid: kid.trim(), publicSpkiPem: publicKey.export({ type: 'spki', format: 'pem' }) as string }
    })
    if (new Set(keys.map((k) => k.kid)).size !== keys.length) throw new Error('duplicate kid')
    extraCache = { raw, keys }
    return keys
  } catch {
    throw new Error('OAUTH_RSA_EXTRA_KEYS 无效，须为 [{"kid","key"}] 形式的 JSON，且 kid 不重复')
  }
}

/** 当前签名公钥在前，其后为轮换重叠期的公钥。 */
async function getVerificationKeys(): Promise<VerificationKey[]> {
  const rsa = await getRsaMaterial()
  if (!rsa) return []
  const current = { kid: currentKid(), publicSpkiPem: rsa.publicSpkiPem }
  const extra = getExtraKeys()
  const clash = extra.find((k) => k.kid === current.kid)
  if (clash && clash.publicSpkiPem !== current.publicSpkiPem) {
    throw new Error('新旧签名密钥使用了相同的 kid，请为新密钥设置不同的 OAUTH_RSA_KID')
  }
  return [current, ...extra.filter((k) => k.kid !== current.kid)]
}

async function verificationKeyFor(token: string) {
  const { kid } = decodeProtectedHeader(token)
  const keys = await getVerificationKeys()
  const match = kid ? keys.find((k) => k.kid === kid) : keys[0]
  if (!match) throw new Error('unknown signing key')
  return importSPKI(match.publicSpkiPem, 'RS256')
}

function loadPemPrivate(): string | null {
  const b64 = process.env.OAUTH_RSA_PRIVATE_KEY_B64?.trim()
  if (b64) {
    try {
      return Buffer.from(b64, 'base64').toString('utf8')
    } catch {
      return null
    }
  }
  const pem = process.env.OAUTH_RSA_PRIVATE_KEY_PEM?.trim()
  if (pem) {
    return pem.replace(/\\n/g, '\n')
  }
  return null
}

type RsaCached = { privateKey: Awaited<ReturnType<typeof importPKCS8>>; publicSpkiPem: string }
let rsaCache: { pem: string; material: RsaCached } | undefined

async function getRsaMaterial(): Promise<RsaCached | null> {
  const pem = loadPemPrivate()
  if (!pem) return null
  if (rsaCache?.pem === pem) return rsaCache.material
  try {
    const pk = createPrivateKey(pem)
    const publicSpkiPem = createPublicKey(pk).export({ type: 'spki', format: 'pem' }) as string
    const privateKey = await importPKCS8(pem, 'RS256')
    const material = { privateKey, publicSpkiPem }
    rsaCache = { pem, material }
    return material
  } catch {
    throw new Error('OAuth RSA 私钥无效，必须配置有效的 PKCS8 RSA 私钥')
  }
}

function secretKey(): Uint8Array {
  const raw = (process.env.OAUTH_JWT_SECRET || process.env.NEXTAUTH_SECRET || '').trim()
  if (raw.length < 32) {
    throw new Error('OAUTH_JWT_SECRET 或 NEXTAUTH_SECRET 须至少 32 字符，用于签发 OAuth2 access_token / id_token')
  }
  return new TextEncoder().encode(raw)
}

/** Discovery：当前支持的 id_token / access_token 签名算法列表 */
export async function oauthSigningAlgsSupported(): Promise<string[]> {
  if (!(await getVerificationKeys()).length) throw new Error('OIDC 需要配置 OAUTH_RSA_PRIVATE_KEY_PEM 或 OAUTH_RSA_PRIVATE_KEY_B64')
  return ['RS256']
}

export async function getOAuthJwks(): Promise<{ keys: JWK[] }> {
  const keys = await getVerificationKeys()
  return {
    keys: await Promise.all(keys.map(async ({ kid, publicSpkiPem }) => ({
      ...(await exportJWK(await importSPKI(publicSpkiPem, 'RS256'))), kid, use: 'sig', alg: 'RS256',
    }))),
  }
}

function ttlSeconds(raw?: number | null): number {
  const n = raw == null || !Number.isFinite(raw) ? 3600 : Math.floor(raw)
  return Math.min(86400, Math.max(300, n))
}

export async function signAccessToken(params: {
  sub: string
  aud: string
  scope: string
  /** 秒，默认 3600，范围 300–86400 */
  expiresInSeconds?: number | null
}): Promise<string> {
  const issuer = getOAuthIssuer()
  const expUnix = Math.floor(Date.now() / 1000) + ttlSeconds(params.expiresInSeconds ?? undefined)
  const rsa = await getRsaMaterial()
  if (rsa) {
    return new SignJWT({ scope: params.scope, token_use: 'access' })
      .setProtectedHeader({ alg: 'RS256', kid: currentKid() })
      .setIssuer(issuer)
      .setSubject(params.sub)
      .setAudience(params.aud)
      .setIssuedAt()
      .setExpirationTime(expUnix)
      .sign(rsa.privateKey)
  }
  return new SignJWT({ scope: params.scope, token_use: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setSubject(params.sub)
    .setAudience(params.aud)
    .setIssuedAt()
    .setExpirationTime(expUnix)
    .sign(secretKey())
}

export async function signIdToken(params: {
  sub: string
  aud: string
  nonce?: string | null
  authTime?: number | null
  /** 须在核对账号状态之前取得，保证不晚于随后发生的停用 */
  issuedAt: number
  email?: string
  emailVerified?: boolean
  name?: string
  picture?: string
  /** 与 access_token 对齐；秒，默认 3600，范围 300–86400 */
  expiresInSeconds?: number | null
}): Promise<string> {
  const issuer = getOAuthIssuer()
  const body: Record<string, unknown> = {}
  if (params.email != null) body.email = params.email
  if (params.emailVerified != null) body.email_verified = params.emailVerified
  if (params.name != null) body.name = params.name
  if (params.picture != null) body.picture = params.picture
  if (params.nonce) body.nonce = params.nonce
  if (params.authTime != null) body.auth_time = params.authTime

  const expUnix = params.issuedAt + ttlSeconds(params.expiresInSeconds ?? undefined)
  const rsa = await getRsaMaterial()
  if (rsa) {
    return new SignJWT(body)
      .setProtectedHeader({ alg: 'RS256', kid: currentKid() })
      .setIssuer(issuer)
      .setSubject(params.sub)
      .setAudience(params.aud)
      .setIssuedAt(params.issuedAt)
      .setExpirationTime(expUnix)
      .sign(rsa.privateKey)
  }
  throw new Error('OIDC ID Token 签发需要配置 RSA 私钥')
}

export type LogoutReason = 'disabled' | 'deleted'

const RISC = 'https://schemas.openid.net/secevent/risc/event-type'

/**
 * OIDC Back-Channel Logout 令牌。没有 nonce 和 sid，表示该用户的全部会话。
 * 重试时 `jti` 与 `toe`（事件发生时间）不变，接收方据此去重并忽略晚到的通知。
 */
export async function signLogoutToken(params: {
  jti: string
  sub: string
  aud: string
  toe: number
  reason: LogoutReason
}): Promise<string> {
  const rsa = await getRsaMaterial()
  if (!rsa) throw new Error('登出通知需要配置 RSA 私钥')
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({
    toe: params.toe,
    events: {
      'http://schemas.openid.net/event/backchannel-logout': {},
      [`${RISC}/${params.reason === 'deleted' ? 'account-purged' : 'account-disabled'}`]: {},
    },
  })
    .setProtectedHeader({ alg: 'RS256', kid: currentKid(), typ: 'logout+jwt' })
    .setIssuer(getOAuthIssuer())
    .setSubject(params.sub)
    .setAudience(params.aud)
    .setJti(params.jti)
    .setIssuedAt(now)
    .setExpirationTime(now + 120)
    .sign(rsa.privateKey)
}

/** Logout hints may be expired, but must still be signed ID tokens for this issuer. */
export async function verifyIdTokenHint(token: string): Promise<JWTPayload> {
  const verified = await compactVerify(token, await verificationKeyFor(token), { algorithms: ['RS256'] })
  const payload = JSON.parse(new TextDecoder().decode(verified.payload)) as JWTPayload
  if (payload.iss !== getOAuthIssuer() || typeof payload.sub !== 'string' ||
      typeof payload.aud !== 'string' || typeof payload.exp !== 'number' ||
      typeof payload.iat !== 'number' || payload.token_use != null || payload.events != null) throw new Error('invalid ID token hint')
  return payload
}

export async function verifyAccessToken(token: string): Promise<JWTPayload> {
  const issuer = getOAuthIssuer()
  let alg: string
  try {
    alg = decodeProtectedHeader(token).alg ?? ''
  } catch {
    throw new Error('invalid token')
  }
  if (alg === 'RS256') {
    const { payload } = await jwtVerify(token, await verificationKeyFor(token), {
      issuer,
      algorithms: ['RS256'],
    })
    if (payload.token_use !== 'access') throw new Error('invalid token type')
    return payload
  }
  // 只在未配置 RSA 时才会签发 HS256；配置后一律拒绝
  if (alg === 'HS256' && !(await getRsaMaterial())) {
    const { payload } = await jwtVerify(token, secretKey(), {
      issuer,
      algorithms: ['HS256'],
    })
    if (payload.token_use !== 'access') throw new Error('invalid token type')
    return payload
  }
  throw new Error('unsupported alg')
}
