'use client'

import Link from 'next/link'
import { CopyButton } from '@/components/common/copy-button'
import { useI18n } from '@/i18n/context'

export function ConnectionDetails({ issuer, clientId, callbacks }: { issuer: string; clientId: string; callbacks: string[] }) {
  const { t } = useI18n()
  const rows = [
    ['Issuer', issuer],
    [t('experience.discovery'), issuer ? `${issuer}/.well-known/openid-configuration` : ''],
    ['Client ID', clientId],
    [t('oauth2Clients.redirectUris'), callbacks.join('\n')],
  ]
  return <section className="soft-card space-y-4 p-4 sm:p-6" aria-labelledby="connection-title">
    <h2 id="connection-title" className="text-base font-semibold">{t('experience.connectionTitle')}</h2>
    <p className="text-sm text-muted-foreground">{t('experience.connectionHint')}</p>
    <dl className="divide-y divide-border">{rows.map(([label, value]) => <div key={label} className="py-3 first:pt-0">
      <dt className="text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="mt-1 flex items-center gap-3"><code className="min-w-0 flex-1 whitespace-pre-wrap break-all text-sm">{value || '—'}</code><CopyButton value={value} label={`${t('experience.copy')} ${label}`} /></dd>
    </div>)}</dl>
    <Link href="/docs/oauth2" className="inline-block text-sm font-medium text-primary underline underline-offset-4">{t('experience.guide')}</Link>
  </section>
}
