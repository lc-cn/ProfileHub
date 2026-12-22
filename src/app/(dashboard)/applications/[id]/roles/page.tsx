import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { ApplicationRoles } from '@/components/applications/application-roles'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { getCurrentApplication } from '@/lib/current-application'
import { PermissionCodes } from '@/lib/permission-codes'

export default async function ApplicationRolesPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await getCurrentApplication((await params).id, PermissionCodes.ROLE_READ)
  if (!current) return <TenantReadDeniedPanel embedded permissionCode={PermissionCodes.ROLE_READ} />
  const { app } = current
  return <ApplicationRoles key={app.id} applicationId={app.id} system={app.code === CONSOLE_APPLICATION_CODE} />
}
