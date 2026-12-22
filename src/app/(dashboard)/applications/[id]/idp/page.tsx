import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { getOAuth2ClientAdminById } from '@/lib/oauth2/client-admin'
import { getCurrentApplication } from '@/lib/current-application'
import { PermissionCodes } from '@/lib/permission-codes'
import { ApplicationIdpFormPage } from '../../application-idp-form-page'

type PageProps = { params: Promise<{ id: string }> }

export default async function ApplicationIdpPage({ params }: PageProps) {
  const current = await getCurrentApplication((await params).id, PermissionCodes.OAUTH_CLIENT_READ)
  if (!current) return <TenantReadDeniedPanel embedded permissionCode={PermissionCodes.OAUTH_CLIENT_READ} />
  const { app } = current
  const dto = await getOAuth2ClientAdminById(app.id)

  return (
    <ApplicationIdpFormPage
      key={app.id}
      issuer={(process.env.OAUTH_ISSUER_URL || process.env.NEXTAUTH_URL || '').trim().replace(/\/+$/, '')}
      applicationId={app.id}
      applicationName={app.name}
      mode={dto ? 'edit' : 'create'}
      initialRow={dto}
    />
  )
}
