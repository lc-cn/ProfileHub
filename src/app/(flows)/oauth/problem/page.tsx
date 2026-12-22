import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { AuthorizeProblemView } from '@/components/oauth/authorize-problem'
import { explainRedirectMismatch } from '@/lib/oauth2/client-uris'
import { oauthAuthorizeRedirectUriAllowlist } from '@/lib/oauth2/redirect-allowlist-env'
import { parseRedirectUris } from '@/lib/oauth2/store'
import { validateAuthorizeSearchParams } from '@/lib/oauth2/validate-authorize'
import { PermissionCodes } from '@/lib/permission-codes'
import { searchParamsFrom, type PageSearchParams } from '@/lib/search-params'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'

export const metadata: Metadata = { title: '无法继续登录', referrer: 'no-referrer' }

/**
 * 授权请求有误、又不能回跳应用时的说明页，不需要登录。
 * 每次打开都重新校验，管理员改好设置后刷新即可继续。这里绝不跳转到未登记的地址，也不把它做成链接。
 */
export default async function OAuthProblemPage({ searchParams }: { searchParams: PageSearchParams }) {
  const sp = await searchParamsFrom(searchParams)
  const validated = await validateAuthorizeSearchParams(sp)
  // 请求已经没有问题，或错误可以交给应用自己处理：回到授权端点
  if (validated.ok || !validated.problem) redirect(`/oauth/authorize?${sp}`)

  const { code, client } = validated.problem
  const received = sp.get('redirect_uri')
  const session = await auth()
  const signedIn = !!session?.user?.id && !session.mfaPending
  // 登记的地址只给能查看这个应用接入参数的人看
  const manages = !!client && signedIn && session.currentTenantId === client.applicationTenantId &&
    sessionHasTenantRead(session, PermissionCodes.APPLICATION_READ) && sessionHasTenantRead(session, PermissionCodes.OAUTH_CLIENT_READ)
  const registered = manages ? oauthAuthorizeRedirectUriAllowlist(parseRedirectUris(client.redirectUrisJson), client.clientId) : []

  return (
    <AuthorizeProblemView
      code={code}
      application={client ? { name: client.name, logoUrl: client.logoUrl, homeUrl: client.clientUri } : null}
      clientId={sp.get('client_id')?.slice(0, 200) ?? null}
      received={received?.slice(0, 2000) ?? null}
      signedIn={signedIn}
      retryUrl={`/oauth/problem?${sp}`}
      manage={manages && received ? { settingsUrl: `/applications/${client.applicationId}/idp#idp-sec-callbacks`, registered, ...explainRedirectMismatch(received, registered) } : null}
    />
  )
}
