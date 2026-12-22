import { NextRequest, NextResponse } from 'next/server'
import { listBrowserAccounts } from '@/lib/browser-accounts'
import { getServerAuthSession } from '@/lib/session'
import { verifyLogoutTicket } from '@/lib/oauth2/logout-ticket'

const seeOther = (target: string | URL) => NextResponse.redirect(target, { status: 303, headers: {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
} })

/** 退出完成后回到应用。还没退出、票据无效或过期时回到确认页，由它显示当前状态。 */
export async function GET(req: NextRequest) {
  const confirm = new URL('/logout', req.nextUrl.origin)
  const raw = req.nextUrl.searchParams.get('ticket') || ''
  const ticket = await verifyLogoutTicket(raw).catch(() => null)
  if (!ticket) return seeOther(confirm)
  const currentId = (await getServerAuthSession())?.user?.id
  const { subject } = ticket
  // 知道该退出哪个账号时，只看那个账号；其他账号可以保持登录
  const signedIn = subject
    ? currentId === subject || (await listBrowserAccounts(req.headers)).some((a) => a.id === subject)
    : !!currentId
  if (signedIn) {
    confirm.searchParams.set('ticket', raw)
    return seeOther(confirm)
  }
  return seeOther(ticket.target)
}
