import { ApplicationPermissions } from '@/components/applications/application-permissions'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { requireCurrentApplication } from '@/lib/current-application'

export default async function ApplicationPermissionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { app } = await requireCurrentApplication((await params).id)
  return <ApplicationPermissions key={app.id} applicationId={app.id} system={app.code === CONSOLE_APPLICATION_CODE} />
}
