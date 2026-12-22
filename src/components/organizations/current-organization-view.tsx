'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { useI18n } from '@/i18n/context'
import type { TenantLifecycleDisplay } from '@/lib/tenant-lifecycle-display'
import { CurrentOrganizationMembersSection } from '@/components/organizations/current-organization-members-section'

type Props = {
  name: string
  slug: string
  lifecycle: TenantLifecycleDisplay
  currentUserId: string
  showMembers: boolean
  invites: boolean
  children?: ReactNode
}

function lifecycleMessageKey(l: TenantLifecycleDisplay): string {
  if (l === 'archived') return 'organizationsCurrent.lifecycleArchived'
  if (l === 'suspended') return 'organizationsCurrent.lifecycleSuspended'
  return 'organizationsCurrent.lifecycleActive'
}

export function CurrentOrganizationView({
  name,
  slug,
  lifecycle,
  currentUserId,
  showMembers,
  invites,
  children,
}: Props) {
  const { t } = useI18n()

  return (
    <PageShell mainVariant={showMembers ? 'wide' : 'narrow'}>
      <PageHeader title={t('organizationsCurrent.title')} description={t('organizationsCurrent.subtitle')} />
      <Card>
        <CardContent className="pt-5 sm:pt-6">
          <dl className="grid gap-5 sm:grid-cols-3">
            <div className="space-y-1">
              <dt className="text-[0.8125rem] text-muted-foreground">{t('organizationsCurrent.fieldName')}</dt>
              <dd className="break-words font-medium">{name}</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-[0.8125rem] text-muted-foreground">{t('organizationsCurrent.fieldSlug')}</dt>
              <dd className="break-all font-mono text-sm">{slug}</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-[0.8125rem] text-muted-foreground">{t('organizationsCurrent.fieldLifecycle')}</dt>
              <dd>
                <Badge variant={lifecycle === 'archived' ? 'secondary' : lifecycle === 'suspended' ? 'warning' : 'success'}>
                  {t(lifecycleMessageKey(lifecycle))}
                </Badge>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
      {showMembers ? <CurrentOrganizationMembersSection currentUserId={currentUserId} /> : null}
      {children}
      {invites ? (
        <p className="text-sm text-muted-foreground">
          {t('console.haveInvite')}{' '}
          <Link href="/invitations" className="font-medium text-primary underline underline-offset-4">{t('console.acceptInvite')}</Link>
        </p>
      ) : null}
    </PageShell>
  )
}
