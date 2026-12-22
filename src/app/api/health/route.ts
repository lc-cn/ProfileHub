import { NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { getOAuthIssuer } from '@/lib/oauth2/issuer'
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
  const [database, oidc] = await Promise.all([
    check(() => getDb().execute('SELECT "accessPolicy" FROM "OAuth2Client" LIMIT 1')),
    check(async () => { getOAuthIssuer(); await oauthSigningAlgsSupported() }),
  ])
  const healthy = database === 'ok' && oidc === 'ok'
  return NextResponse.json({ status: healthy ? 'ok' : 'error', checks: { database, oidc } },
    { status: healthy ? 200 : 503, headers: { 'Cache-Control': 'no-store' } })
}
