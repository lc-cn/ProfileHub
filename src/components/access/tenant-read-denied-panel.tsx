'use client'

import { ShieldAlert } from 'lucide-react'
import { PageShell, PageHeader } from '@/components/layout/page-shell'
import { useI18n } from '@/i18n/context'

export function TenantReadDeniedPanel({ permissionCode, embedded = false }: { permissionCode: string; embedded?: boolean }) {
  const { t } = useI18n()
  const panel = (
    <div role="alert" className="soft-card flex items-center gap-4 p-4 sm:p-6">
      <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-warning-soft text-warning">
        <ShieldAlert className="size-5" aria-hidden />
      </div>
      <div className="min-w-0 space-y-1 text-sm leading-relaxed text-muted-foreground">
        {embedded ? <p>{t('access.tenantReadDeniedBody')}</p> : null}
        <p>
          <span className="font-medium text-foreground">{t('access.tenantReadDeniedCodeLabel')}</span>{' '}
          <code className="break-all rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">{permissionCode}</code>
        </p>
      </div>
    </div>
  )
  if (embedded) return panel
  return (
    <PageShell>
      <PageHeader title={t('access.tenantReadDeniedTitle')} description={t('access.tenantReadDeniedBody')} />
      {panel}
    </PageShell>
  )
}
