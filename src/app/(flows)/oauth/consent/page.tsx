import { auth } from '@/auth'
import { ConsentInvalid, ConsentView } from '@/components/oauth/consent-view'
import { validateAuthorizeSearchParams } from '@/lib/oauth2/validate-authorize'
import { getOAuth2ClientByClientId } from '@/lib/oauth2/store'

type SearchParams = Record<string, string | string[] | undefined>

export default async function OAuthConsentPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const raw = await searchParams
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') sp.set(k, v)
    else if (Array.isArray(v) && v[0]) sp.set(k, v[0])
  }

  const validated = await validateAuthorizeSearchParams(sp)
  if (!validated.ok) {
    return <ConsentInvalid />
  }

  const { clientId, redirectUri, scope, state, codeChallenge, codeChallengeMethod, nonce, responseType } =
    validated.data
  const row = await getOAuth2ClientByClientId(clientId)
  const appName = row?.name ?? clientId
  const session = await auth()
  const fields: Record<string, string> = {
    response_type: responseType, client_id: clientId, redirect_uri: redirectUri, scope,
  }
  if (state) fields.state = state
  if (codeChallenge) fields.code_challenge = codeChallenge
  if (codeChallengeMethod) fields.code_challenge_method = codeChallengeMethod
  if (nonce) fields.nonce = nonce
  for (const key of ['prompt', 'max_age', 'login_after']) {
    const value = sp.get(key)
    if (value) fields[key] = value
  }
  const links: { href: string; kind: 'home' | 'privacy' | 'terms' }[] = []
  if (row?.clientUri) links.push({ href: row.clientUri, kind: 'home' })
  if (row?.policyUri) links.push({ href: row.policyUri, kind: 'privacy' })
  if (row?.tosUri) links.push({ href: row.tosUri, kind: 'terms' })
  return <ConsentView logoUri={row?.logoUrl} applicationName={appName} account={session?.user?.email || session?.user?.name || ''} redirectUri={redirectUri} fields={fields} links={links} />
}
