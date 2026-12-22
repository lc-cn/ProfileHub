import { notFound, redirect } from 'next/navigation'
import { auth } from '@/auth'
import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { MemberDetail } from '@/components/members/member-detail'
import type { MemberRecord } from '@/components/members/types'
import { getUserById, listUsers } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'

export default async function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user?.id || !session.currentTenantId) redirect('/no-tenant')
  // 布局守卫不会阻止页面执行，取数据前先检查
  if (!sessionHasTenantRead(session, PermissionCodes.USER_READ)) return <TenantReadDeniedPanel permissionCode={PermissionCodes.USER_READ} />
  const { id } = await params
  const found = await getUserById(id, session.currentTenantId)
  if (!found) notFound()
  // 能否改账号资料的规则只在列表查询里计算，按邮箱缩小范围后取同一个人，不另写一份判断
  const member = (await listUsers(session.currentTenantId, found.email, session.user.id)).find((user) => user.id === id)
  if (!member) notFound()

  return (
    <MemberDetail
      key={member.id}
      self={member.id === session.user.id}
      member={{
        id: member.id,
        name: member.name,
        email: member.email,
        status: member.status,
        tenantRole: member.tenantRole ?? 'member',
        createdAt: member.createdAt,
        identityEditable: member.identityEditable,
        roles: (member.roles as { expiresAt: string | null; role: MemberRecord['roles'][number] }[]).map(({ role, expiresAt }) => ({
          id: role.id,
          name: role.name,
          expiresAt,
          application: role.application && { id: role.application.id, name: role.application.name },
        })),
      }}
    />
  )
}
