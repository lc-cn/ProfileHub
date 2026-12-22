import { ApplicationSettings } from '@/components/applications/application-settings'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { requireCurrentApplication } from '@/lib/current-application'

export default async function ApplicationSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { app } = await requireCurrentApplication((await params).id)
  return (
    <ApplicationSettings
      key={app.id}
      system={app.code === CONSOLE_APPLICATION_CODE}
      app={{ id: app.id, name: app.name, code: app.code, description: app.description ?? '', enabled: app.status, connected: Boolean(app.oauthClientId) }}
    />
  )
}
