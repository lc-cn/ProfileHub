'use client'

import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { CreateOrganizationForm } from '@/components/tenant/create-organization-form'
import { Card, CardContent } from '@/components/ui/card'
import { useI18n } from '@/i18n/context'

export function NewOrganizationView() {
  const { t } = useI18n()
  return (
    <PageShell mainVariant="narrow">
      <PageHeader title={t('nav.createOrganization')} description={t('ui.newOrgDesc')} />
      <Card>
        <CardContent className="pt-5 sm:pt-6">
          <CreateOrganizationForm />
        </CardContent>
      </Card>
    </PageShell>
  )
}
