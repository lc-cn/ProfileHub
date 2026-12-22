import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { ApplicationSettings } from '@/components/applications/application-settings'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { getCurrentApplication } from '@/lib/current-application'
import { PermissionCodes } from '@/lib/permission-codes'

export default async function ApplicationSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await getCurrentApplication((await params).id, PermissionCodes.APPLICATION_READ)
  if (!current) return <TenantReadDeniedPanel embedded permissionCode={PermissionCodes.APPLICATION_READ} />
  const { app } = current
  return (
    <ApplicationSettings
      key={app.id}
      system={app.code === CONSOLE_APPLICATION_CODE}
      app={{ id: app.id, name: app.name, code: app.code, description: app.description ?? '', enabled: app.status, connected: Boolean(app.oauthClientId) }}
    />
  )
}
