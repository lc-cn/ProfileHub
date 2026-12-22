'use client'

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { DetailHeader, TabNav } from '@/components/layout/detail-header'
import { PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { useI18n } from '@/i18n/context'
import { APPLICATION_TABS } from '@/lib/application-tabs'

export function ApplicationFrame({ id, name, description, enabled, children }: {
  id: string
  name: string
  description: string | null
  enabled: boolean
  children: ReactNode
}) {
  const { t } = useI18n()
  const pathname = usePathname()
  const { can } = useManagementAccess()
  return (
    <PageShell>
      <DetailHeader
        listHref="/applications"
        listLabel={t('applications.title')}
        title={name}
        badges={enabled ? null : <Badge variant="secondary">{t('console.off')}</Badge>}
        description={description || undefined}
      />
      <TabNav
        label={name}
        tabs={APPLICATION_TABS.filter((tab) => can(tab.permission)).map((tab) => {
          const href = `/applications/${id}/${tab.segment}`
          return { href, label: t(tab.labelKey), active: pathname === href || pathname.startsWith(`${href}/`) }
        })}
      />
      {children}
    </PageShell>
  )
}
