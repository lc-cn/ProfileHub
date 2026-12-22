import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { dashboardAttention } from '@/lib/dashboard-attention'
import { dashboardCounts, getTenantDisplay } from '@/lib/data-access'
import { DashboardView } from '@/components/dashboard/dashboard-view'
import { PermissionCodes } from '@/lib/permission-codes'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'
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

  // 没有查看权限的数量不下发到页面，不只是在界面上隐藏
  const canSeeApps = sessionHasTenantRead(session, PermissionCodes.APPLICATION_READ) && sessionHasTenantRead(session, PermissionCodes.OAUTH_CLIENT_READ)
  const canSeeInvitations = featureInvitesEnabled() && sessionHasTenantRead(session, PermissionCodes.USER_READ)

  return (
    <DashboardView
      tenantName={tenantDisplay?.name ?? ''}
      userCount={counts.userCount}
      roleCount={counts.roleCount}
      appCount={counts.appCount}
      appsWithoutLogin={canSeeApps ? attention.appsWithoutLogin : 0}
      pendingInvitations={canSeeInvitations ? attention.pendingInvitations : 0}
      ownerTransfer={featureOwnerTransferEnabled() && attention.ownerTransfer}
    />
  )
}
