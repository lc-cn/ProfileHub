import { NextRequest, NextResponse } from 'next/server'
import {
  clampAccessTokenTtlSeconds,
  clampRefreshTokenTtlDays,
  clientAllowsGrant,
  consumeAuthorizationCode,
  getUserClaimsForToken,
  lookupRefreshTokenActive,
  scopesAllowed,
  insertRefreshTokenRow,
  isPublicClient,
  newRefreshTokenPlain,
  recordGrant,
  takeRefreshTokenForRotation,
  type OAuth2ClientRow,
} from '@/lib/oauth2/store'
import { retryNoticesInBackground } from '@/lib/logout-notices'
import { authenticateOAuthClient, readOAuthForm, oauthJsonError as jsonError } from '@/lib/oauth2/request'
import { signAccessToken, signIdToken } from '@/lib/oauth2/jwt-as'
import { tokenIssuanceDenied } from '@/lib/oauth2/client-access'

async function issueAccessAndId(
  client: OAuth2ClientRow,
  userId: string,
  scope: string,
  nonce: string | null,
  authTime: number | null,
  issuedAt: number
) {
  const claims = await getUserClaimsForToken(userId)
  if (!claims) return null

  const accessTtl = clampAccessTokenTtlSeconds(client)
  const accessToken = await signAccessToken({
    sub: claims.sub,
    aud: client.clientId,
    scope,
    expiresInSeconds: accessTtl,
  })

  const wantIdToken = scope.split(/\s+/).includes('openid')
  let idToken: string | undefined
  if (wantIdToken) {
    const idPayload: Parameters<typeof signIdToken>[0] = {
      sub: claims.sub,
      aud: client.clientId,
      nonce,
      authTime,
      issuedAt,
      expiresInSeconds: accessTtl,
    }
    if (scope.split(/\s+/).includes('email') && claims.email) {
      idPayload.email = claims.email
      idPayload.emailVerified = claims.emailVerified
    }
    if (scope.split(/\s+/).includes('profile')) {
      if (claims.name) idPayload.name = claims.name
      if (claims.picture) idPayload.picture = claims.picture
    }
    idToken = await signIdToken(idPayload)
  }

  return { accessToken, idToken, scope, claims, expiresIn: accessTtl }
}

/** 不需要刷新令牌时返回 undefined；用户已撤销授权时返回 null */
async function maybeIssueRefreshToken(client: OAuth2ClientRow, userId: string, scope: string) {
  if (!scope.split(/\s+/).includes('offline_access')) return undefined
  if (!clientAllowsGrant(client, 'refresh_token')) return undefined
  const plain = newRefreshTokenPlain()
  const days = clampRefreshTokenTtlDays(client)
  const exp = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
  const stored = await insertRefreshTokenRow({
    plainToken: plain,
    clientId: client.clientId,
    userId,
    scope,
    expiresAtIso: exp,
  })
  return stored ? plain : null
}

async function handleAuthorizationCode(client: OAuth2ClientRow, body: URLSearchParams) {
  const code = body.get('code')
  const redirectUri = body.get('redirect_uri')
  const clientId = client.clientId
  const codeVerifier = body.get('code_verifier')

  if (!code || !redirectUri || !clientId) {
    return jsonError(400, 'invalid_request', '缺少 code、redirect_uri 或 client_id')
  }

  if (!clientAllowsGrant(client, 'authorization_code')) {
    return jsonError(400, 'unauthorized_client', '该客户端未启用授权码流程')
  }

  const consumed = await consumeAuthorizationCode(code, {
    clientId, redirectUri, codeVerifier, requirePkce: isPublicClient(client),
  })
  if (!consumed) return jsonError(400, 'invalid_grant', '授权码无效、已使用或 PKCE 校验失败')

  const denied = await tokenIssuanceDenied(client, consumed.userId)
  if (denied) return jsonError(400, 'invalid_grant', denied)

  // 先取签发时间，再记录登录，最后核对账号状态。记录和停用都要取得写锁：
  // 停用在后，则签发时间不晚于停用时间，且应用会收到通知；停用在前，则下面会发现账号不可用
  const issuedAt = Math.floor(Date.now() / 1000)
  await recordGrant(consumed.userId, clientId)
  const bundle = await issueAccessAndId(client, consumed.userId, consumed.scope, consumed.nonce, consumed.authTime, issuedAt)
  if (!bundle) return jsonError(400, 'invalid_grant', '用户不可用')

  const refreshToken = await maybeIssueRefreshToken(client, bundle.claims.sub, bundle.scope)
  if (refreshToken === null) return jsonError(400, 'invalid_grant', '用户已撤销授权')

  return NextResponse.json(
    {
      access_token: bundle.accessToken,
      token_type: 'Bearer',
      expires_in: bundle.expiresIn,
      scope: bundle.scope,
      ...(bundle.idToken ? { id_token: bundle.idToken } : {}),
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
    },
    { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } }
  )
}

async function handleRefreshToken(client: OAuth2ClientRow, body: URLSearchParams) {
  const refreshToken = body.get('refresh_token')
  const clientId = client.clientId

  if (!refreshToken || !clientId) {
    return jsonError(400, 'invalid_request', '缺少 refresh_token 或 client_id')
  }

  if (!clientAllowsGrant(client, 'refresh_token')) {
    return jsonError(400, 'unauthorized_client', '该客户端未启用 refresh_token 授权')
  }

  const row = await lookupRefreshTokenActive(refreshToken)
  const newRefresh = newRefreshTokenPlain()
  if (!row) {
    await takeRefreshTokenForRotation(refreshToken, clientId, { plainToken: newRefresh, scope: '' })
    return jsonError(400, 'invalid_grant', 'refresh_token 无效或已吊销')
  }
  if (row.clientId !== clientId) return jsonError(400, 'invalid_grant')
  const denied = await tokenIssuanceDenied(client, row.userId)
  if (denied) return jsonError(400, 'invalid_grant', denied)
  const scope = body.has('scope') ? body.get('scope')!.trim() : row.scope
  if (!scope || !scopesAllowed(scope, row.scope) || !scopesAllowed(scope, client.allowedScopes)) {
    return jsonError(400, 'invalid_scope')
  }
  // 刷新不代表用户重新登录，因此不返回 auth_time
  // 签发时间早于轮换；停用会吊销刷新令牌，使轮换失败
  const bundle = await issueAccessAndId(client, row.userId, scope, null, null, Math.floor(Date.now() / 1000))
  if (!bundle) return jsonError(400, 'invalid_grant', '用户不可用')
  const rotated = await takeRefreshTokenForRotation(refreshToken, clientId, { plainToken: newRefresh, scope })
  if (!rotated) return jsonError(400, 'invalid_grant', 'refresh_token 已使用')

  return NextResponse.json(
    {
      access_token: bundle.accessToken,
      token_type: 'Bearer',
      expires_in: bundle.expiresIn,
      scope: bundle.scope,
      refresh_token: newRefresh,
      ...(bundle.idToken ? { id_token: bundle.idToken } : {}),
    },
    { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } }
  )
}

/**
 * OAuth2 令牌端点（授权码换 token、refresh_token）。
 * @see RFC 6749 §4.1.3、§6、OpenID Connect Core
 */
export async function POST(req: NextRequest) {
  try {
    const body = await readOAuthForm(req)
    if (body instanceof NextResponse) return body
    const authentication = await authenticateOAuthClient(req, body)
    if (authentication.response) return authentication.response
    retryNoticesInBackground()
    const grantType = body.get('grant_type')
    if (grantType === 'authorization_code') return await handleAuthorizationCode(authentication.client!, body)
    if (grantType === 'refresh_token') return await handleRefreshToken(authentication.client!, body)
    return jsonError(400, 'unsupported_grant_type')
  } catch (e) {
    console.error('[oauth/token]', e)
    return jsonError(500, 'server_error')
  }
}
