import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { dashboardAttention } from '@/lib/dashboard-attention'
import { dashboardCounts, getTenantDisplay } from '@/lib/data-access'
import { DashboardView } from '@/components/dashboard/dashboard-view'
import { featureInvitesEnabled, featureOwnerTransferEnabled } from '@/lib/wave3-env'

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  const session = await auth()
  const tid = session?.currentTenantId
  if (!session?.user?.id || !tid) {
    if (session?.isPlatformAdmin) redirect('/platform')
    redirect('/no-tenant')
  }
  const [counts, attention, tenantDisplay] = await Promise.all([
    dashboardCounts(tid),
    dashboardAttention(tid, session.user.id),
    getTenantDisplay(tid),
  ])

  return (
    <DashboardView
      tenantName={tenantDisplay?.name ?? ''}
      userCount={counts.userCount}
      roleCount={counts.roleCount}
      appCount={counts.appCount}
      appsWithoutLogin={attention.appsWithoutLogin}
      pendingInvitations={featureInvitesEnabled() ? attention.pendingInvitations : 0}
      ownerTransfer={featureOwnerTransferEnabled() && attention.ownerTransfer}
    />
  )
}
