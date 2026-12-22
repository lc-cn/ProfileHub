import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { LogoutPanel, SignedOutPanel } from '@/app/logout/logout-panel'
import { listBrowserAccounts } from '@/lib/browser-accounts'
import { verifyLogoutTicket } from '@/lib/oauth2/logout-ticket'
import { getOAuth2ClientByClientId } from '@/lib/oauth2/store'

export const metadata: Metadata = { title: '退出登录', referrer: 'no-referrer' }

/** `ticket` 由 /oauth/logout 校验应用和回跳地址后签发；直接打开本页时没有。 */
export default async function LogoutPage({ searchParams }: { searchParams: Promise<{ ticket?: string | string[] }> }) {
  const { ticket: raw } = await searchParams
  const ticket = typeof raw === 'string' ? raw : ''
  const [session, request, accounts] = await Promise.all([
    auth(),
    ticket ? verifyLogoutTicket(ticket).catch(() => null) : null,
    listBrowserAccounts(await headers()),
  ])
  const completeUrl = request ? `/oauth/logout/complete?ticket=${encodeURIComponent(ticket)}` : null

  // 登录该应用的可能不是当前账号。票据里的 subject 只用来从已登录的账号中选出一个，仍要用户确认
  const account = accounts.find((a) => a.id === request?.subject) ?? session?.user
  if (!account) {
    if (completeUrl) redirect(completeUrl)
    return <SignedOutPanel />
  }

  const client = request?.clientId ? await getOAuth2ClientByClientId(request.clientId) : null
  return (
    <LogoutPanel
      account={{ id: account.id, name: account.name ?? '', email: account.email ?? '' }}
      hasOthers={accounts.some((a) => a.id !== account.id)}
      application={client ? { name: client.name, logoUrl: client.logoUrl } : null}
      afterSignOut={completeUrl ?? '/login'}
    />
  )
}
