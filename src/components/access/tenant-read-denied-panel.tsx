'use client'

import { ShieldAlert } from 'lucide-react'
import { PageShell, PageHeader } from '@/components/layout/page-shell'
import { useI18n } from '@/i18n/context'

export function TenantReadDeniedPanel({ permissionCode }: { permissionCode: string }) {
  const { t } = useI18n()
  return (
    <PageShell>
      <PageHeader title={t('access.tenantReadDeniedTitle')} description={t('access.tenantReadDeniedBody')} />
      <div
        role="alert"
        aria-live="polite"
        className="soft-card flex items-center gap-4 p-4 sm:p-6"
      >
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-warning-soft text-warning">
          <ShieldAlert className="h-5 w-5" aria-hidden />
        </div>
        <p className="min-w-0 text-sm leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground">{t('access.tenantReadDeniedCodeLabel')}</span>{' '}
          <code className="break-all rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">
            {permissionCode}
          </code>
        </p>
      </div>
    </PageShell>
  )
}
