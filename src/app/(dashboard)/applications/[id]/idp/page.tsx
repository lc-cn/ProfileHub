import { getOAuth2ClientAdminById } from '@/lib/oauth2/client-admin'
import { requireCurrentApplication } from '@/lib/current-application'
import { ApplicationIdpFormPage } from '../../application-idp-form-page'

type PageProps = { params: Promise<{ id: string }> }

export default async function ApplicationIdpPage({ params }: PageProps) {
  const { app } = await requireCurrentApplication((await params).id)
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
