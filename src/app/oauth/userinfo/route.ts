import { NextRequest, NextResponse } from 'next/server'
import { verifyAccessToken } from '@/lib/oauth2/jwt-as'
import { getApplicationGrants, resolveUsableTokenClient } from '@/lib/oauth2/client-access'
import { getUserClaimsForToken } from '@/lib/oauth2/store'

function invalidToken() {
  return NextResponse.json({ error: 'invalid_token' }, {
    status: 401, headers: { 'Cache-Control': 'no-store', 'WWW-Authenticate': 'Bearer error="invalid_token"' },
  })
}

/**
 * OIDC UserInfo（需 Bearer access_token）。
 */
export async function GET(req: NextRequest) {
  const h = req.headers.get('authorization')
  if (!h || !/^Bearer /i.test(h)) {
    return invalidToken()
  }
  const raw = h.slice(7).trim()
  try {
    const payload = await verifyAccessToken(raw)
    const sub = typeof payload.sub === 'string' ? payload.sub : null
    if (!sub) return invalidToken()

    const claims = await getUserClaimsForToken(sub)
    const client = claims && (await resolveUsableTokenClient(payload.aud, claims.sub))
    if (!claims || !client) return invalidToken()

    const scope = typeof payload.scope === 'string' ? payload.scope : ''
    const out: Record<string, unknown> = { sub: claims.sub }
    if (scope.split(/\s+/).includes('email') && claims.email) {
      out.email = claims.email
      out.email_verified = claims.emailVerified
    }
    if (scope.split(/\s+/).includes('profile')) {
      if (claims.name) out.name = claims.name
      if (claims.picture) out.picture = claims.picture
    }
    if (scope.split(/\s+/).includes('permissions')) {
      Object.assign(out, await getApplicationGrants(claims.sub, client.applicationId))
    }
    return NextResponse.json(out, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return invalidToken()
  }
}

export const POST = GET
