import { NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { getOAuthIssuer } from '@/lib/oauth2/issuer'
import { getRateLimitPepperHex } from '@/lib/secrets-env'
import { oauthSigningAlgsSupported } from '@/lib/oauth2/jwt-as'

export const dynamic = 'force-dynamic'

async function check(fn: () => Promise<unknown>): Promise<'ok' | 'error'> {
  try {
    await fn()
    return 'ok'
  } catch (e) {
    console.error('[health]', e)
    return 'error'
  }
}

/** 供部署平台和监控探测；只返回状态，不暴露错误细节。 */
export async function GET() {
  const [database, oidc, rateLimit] = await Promise.all([
    check(() => getDb().batch([
      'SELECT "accessPolicy" FROM "OAuth2Client" LIMIT 1',
      'SELECT "authTime" FROM "OAuth2AuthorizationCode" LIMIT 1',
      'SELECT 1 FROM "EmailToken" LIMIT 1',
      'SELECT 1 FROM "LogoutNotice" LIMIT 1',
      'SELECT "applicationId", "isDefault" FROM "Role" LIMIT 1',
      'SELECT "expiresAt" FROM "UserRole" LIMIT 1',
      'SELECT "permissionManifestJson" FROM "Application" LIMIT 1',
      'SELECT "disabledAt" FROM "Permission" LIMIT 1',
      'SELECT "passwordSetByTenantId" FROM "User" LIMIT 1',
      'SELECT "requiresUserVerification" FROM "WebAuthnCredential" LIMIT 1',
    ])),
    check(async () => { getOAuthIssuer(); await oauthSigningAlgsSupported() }),
    // 缺少 pepper 时登录限流会放行，必须在部署检查中暴露出来
    check(async () => getRateLimitPepperHex()),
  ])
  const healthy = database === 'ok' && oidc === 'ok' && rateLimit === 'ok'
  return NextResponse.json({ status: healthy ? 'ok' : 'error', checks: { database, oidc, rateLimit } },
    { status: healthy ? 200 : 503, headers: { 'Cache-Control': 'no-store' } })
}
