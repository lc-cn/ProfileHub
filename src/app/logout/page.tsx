import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { LogoutPanel, SignedOutPanel } from '@/app/logout/logout-panel'
import { verifyLogoutTicket } from '@/lib/oauth2/logout-ticket'
import { getOAuth2ClientByClientId } from '@/lib/oauth2/store'

export const metadata: Metadata = { title: '退出登录', referrer: 'no-referrer' }

/** `ticket` 由 /oauth/logout 校验应用和回跳地址后签发；直接打开本页时没有。 */
export default async function LogoutPage({ searchParams }: { searchParams: Promise<{ ticket?: string | string[] }> }) {
  const { ticket: raw } = await searchParams
  const ticket = typeof raw === 'string' ? raw : ''
  const [session, request] = await Promise.all([auth(), ticket ? verifyLogoutTicket(ticket).catch(() => null) : null])
  const completeUrl = request ? `/oauth/logout/complete?ticket=${encodeURIComponent(ticket)}` : null

  if (!session?.user) {
    if (completeUrl) redirect(completeUrl)
    return <SignedOutPanel />
  }

  const client = request?.clientId ? await getOAuth2ClientByClientId(request.clientId) : null
  return (
    <LogoutPanel
      account={{ name: session.user.name ?? '', email: session.user.email ?? '' }}
      application={client ? { name: client.name, logoUrl: client.logoUrl } : null}
      afterSignOut={completeUrl ?? '/login'}
    />
  )
}
