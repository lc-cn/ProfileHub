import { OwnerTransfer } from '@/components/organizations/owner-transfer'
import { featureInvitesEnabled, featureOwnerTransferEnabled } from '@/lib/wave3-env'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'
import { PermissionCodes } from '@/lib/permission-codes'
import { notFound, redirect } from 'next/navigation'
import { auth } from '@/auth'
import { getTenantCurrentSummaryForMember } from '@/lib/data-access'
import { redirectPathWhenMissingCurrentTenant } from '@/lib/organizations-current-redirect'
import { CurrentOrganizationView } from '@/components/organizations/current-organization-view'

export const dynamic = 'force-dynamic'

export default async function CurrentOrganizationPage() {
  const session = await auth()
  if (!session?.user?.id) {
    redirect('/login?callbackUrl=%2Forganizations%2Fcurrent')
  }
  const tid = session.currentTenantId ?? null
  if (!tid) {
    redirect(redirectPathWhenMissingCurrentTenant(!!session.isPlatformAdmin))
  }
  const summary = await getTenantCurrentSummaryForMember(session.user.id, tid)
  if (!summary) {
    notFound()
  }
  return (
    <CurrentOrganizationView
      name={summary.name}
      slug={summary.slug}
      lifecycle={summary.lifecycle}
      currentUserId={session.user.id}
      // 有成员管理权限的人在“成员”页查看，这里不重复列出
      showMembers={!sessionHasTenantRead(session, PermissionCodes.USER_READ)}
      invites={featureInvitesEnabled()}
    >
      {featureOwnerTransferEnabled() ? (
        <OwnerTransfer key={tid} tenantId={tid} organizationName={summary.name} userId={session.user.id} owner={session.tenantRole === 'owner'} />
      ) : null}
    </CurrentOrganizationView>
  )
}
