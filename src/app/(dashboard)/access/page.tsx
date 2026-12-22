import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { PermissionQuery } from '@/components/access/permission-query'
import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { listApplications } from '@/lib/data-access'
import { PermissionCodes } from '@/lib/permission-codes'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'

export default async function AccessPage() {
  const session = await auth()
  if (!session?.currentTenantId) redirect('/no-tenant')
  for (const permission of [PermissionCodes.ROLE_READ, PermissionCodes.APPLICATION_READ]) {
    if (!sessionHasTenantRead(session, permission)) return <TenantReadDeniedPanel permissionCode={permission} />
  }
  const applications = (await listApplications(session.currentTenantId, ''))
    .map((app) => ({
      id: app.id,
      name: app.name,
      system: app.code === CONSOLE_APPLICATION_CODE,
      modules: app.features.map((module) => ({
        id: module.id,
        name: module.name,
        permissions: (module as typeof module & { permissions: { id: string; name: string; code: string; disabled: boolean }[] }).permissions
          .map(({ id, name, code, disabled }) => ({ id, name, code, disabled })),
      })).filter((module) => module.permissions.length > 0),
    }))
    // 业务应用在前，控制台自己的应用放最后
    .sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name, 'zh-CN'))
  return <PermissionQuery key={session.currentTenantId} applications={applications} />
}
