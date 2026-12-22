import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { ConsentView } from '@/components/oauth/consent-view'
import { listBrowserAccounts } from '@/lib/browser-accounts'
import { userMayAccessClient } from '@/lib/oauth2/client-access'
import { authorizeCallbackPath, selectAccountRequested } from '@/lib/oauth2/reauth'
import { validateAuthorizeSearchParams } from '@/lib/oauth2/validate-authorize'
import { getOAuth2ClientByClientId, isPublicClient } from '@/lib/oauth2/store'

type SearchParams = Record<string, string | string[] | undefined>

export default async function OAuthConsentPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const raw = await searchParams
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') sp.set(k, v)
    else if (Array.isArray(v) && v[0]) sp.set(k, v[0])
  }

  const validated = await validateAuthorizeSearchParams(sp)
  // 由授权端点说明原因，或带着错误回到应用
  if (!validated.ok) redirect(`/oauth/authorize?${sp}`)

  const { client, clientId, redirectUri, scope, state, codeChallenge, codeChallengeMethod, nonce, responseType } =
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
  for (const key of ['prompt', 'max_age', 'login_after', 'login_hint']) {
    const value = sp.get(key)
    if (value) fields[key] = value
  }
  const links: { href: string; kind: 'home' | 'privacy' | 'terms' }[] = []
  if (row?.clientUri) links.push({ href: row.clientUri, kind: 'home' })
  if (row?.policyUri) links.push({ href: row.policyUri, kind: 'privacy' })
  if (row?.tosUri) links.push({ href: row.tosUri, kind: 'terms' })
  const userId = session?.user?.id ?? ''
  const addAccountUrl = `/login?${new URLSearchParams({ add: '1', callbackUrl: authorizeCallbackPath(new URLSearchParams(fields).toString()) })}`
  return <ConsentView logoUri={row?.logoUrl} applicationName={appName}
    account={{ id: userId, label: session?.user?.email || session?.user?.name || '' }}
    accounts={await listBrowserAccounts(await headers())} allowed={!!userId && (await userMayAccessClient(client, userId))}
    accessPolicy={client.accessPolicy} choose={selectAccountRequested(sp)} remembers={!isPublicClient(client)} addAccountUrl={addAccountUrl} redirectUri={redirectUri} fields={fields} links={links} />
}
