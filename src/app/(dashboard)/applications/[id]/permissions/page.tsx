import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { ApplicationPermissions } from '@/components/applications/application-permissions'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { getCurrentApplication } from '@/lib/current-application'
import { PermissionCodes } from '@/lib/permission-codes'

export default async function ApplicationPermissionsPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await getCurrentApplication((await params).id, PermissionCodes.FEATURE_READ)
  if (!current) return <TenantReadDeniedPanel embedded permissionCode={PermissionCodes.FEATURE_READ} />
  const { app } = current
  return <ApplicationPermissions key={app.id} applicationId={app.id} system={app.code === CONSOLE_APPLICATION_CODE} />
}
