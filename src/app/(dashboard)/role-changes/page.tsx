'use client'

import { useState } from 'react'
import { ScrollText } from 'lucide-react'
import { DataTable, type Column } from '@/components/common/data-table'
import { formatExpiry } from '@/components/common/role-expiry'
import { NativeSelect } from '@/components/common/native-select'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { useResource } from '@/hooks/use-resource'
import { useI18n } from '@/i18n/context'

type Person = { id: string; name: string | null } | null

interface RoleChange {
  id: string
  action: 'granted' | 'expiry_changed' | 'revoked' | 'role_created' | 'role_updated' | 'role_deleted'
  createdAt: string
  actor: Person
  target: Person
  application: { id: string; name: string } | null
  role: { id: string; name: string }
  detail: { added?: string[]; removed?: string[]; disabled?: string[]; restored?: string[]; previousName?: string; isDefault?: boolean; expiresAt?: string | null; expired?: true }
}

type RoleChanges = { items: RoleChange[]; total: number; page: number; pageSize: number }

const badgeVariants = {
  granted: 'success',
  expiry_changed: 'tone',
  revoked: 'warning',
  role_created: 'tone',
  role_updated: 'tone',
  role_deleted: 'warning',
} as const

export default function RoleChangesPage() {
  const { t, locale } = useI18n()
  const [applicationId, setApplicationId] = useState('')
  const [page, setPage] = useState(1)
  const params = new URLSearchParams({ page: String(page), ...(applicationId ? { applicationId } : {}) })
  const { data, loading, failed, reload } = useResource<RoleChanges>(`/api/role-changes?${params}`)
  const roles = useResource<{ application: { id: string; name: string } | null }[]>('/api/roles')
  const applications = [...new Map((roles.data ?? []).flatMap(({ application }) => (application ? [[application.id, application.name]] : [])))]
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  const personName = (person: Person) => (person ? person.name ?? t('roleChanges.deletedAccount') : t('roleChanges.system'))

  function details({ detail }: RoleChange) {
    const parts = [
      detail.previousName && t('roleChanges.renamedFrom', { name: detail.previousName }),
      detail.added?.length && t('roleChanges.added', { codes: detail.added.join(', ') }),
      detail.removed?.length && t('roleChanges.removed', { codes: detail.removed.join(', ') }),
      detail.disabled?.length && t('roleChanges.disabled', { codes: detail.disabled.join(', ') }),
      detail.restored?.length && t('roleChanges.restored', { codes: detail.restored.join(', ') }),
      detail.isDefault !== undefined && t(detail.isDefault ? 'roleChanges.setDefault' : 'roleChanges.unsetDefault'),
      detail.expiresAt !== undefined && (detail.expiresAt ? t('expiry.until', { time: formatExpiry(detail.expiresAt, locale) }) : t('expiry.never')),
      detail.expired && t('expiry.expired'),
    ].filter(Boolean)
    if (!parts.length) return null
    return <span className="min-w-0">{parts.map((part) => <span key={part as string} className="block break-words">{part}</span>)}</span>
  }

  const columns: Column<RoleChange>[] = [
    {
      key: 'action',
      header: t('roleChanges.colAction'),
      role: 'title',
      cell: (change) => (
        <span className="flex flex-wrap items-center gap-2">
          <Badge variant={badgeVariants[change.action]}>{t(`roleChanges.${change.action}`)}</Badge>
          <span className="min-w-0 break-words">{change.role.name}</span>
        </span>
      ),
    },
    { key: 'application', header: t('roles.colApplication'), cell: (change) => change.application?.name },
    { key: 'target', header: t('roleChanges.colTarget'), cell: (change) => change.target && personName(change.target) },
    { key: 'detail', header: t('roleChanges.colDetail'), cell: details, className: 'text-[0.8125rem] leading-5 text-muted-foreground md:max-w-80' },
    { key: 'actor', header: t('roleChanges.colActor'), cell: (change) => personName(change.actor) },
    {
      key: 'createdAt',
      header: t('roleChanges.colTime'),
      cell: (change) => new Date(change.createdAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }),
      className: 'whitespace-nowrap text-muted-foreground',
    },
  ]

  return (
    <PageShell>
      <PageHeader title={t('roleChanges.title')} description={t('roleChanges.subtitle')} />
      <Card>
        <CardHeader>
          <div className="w-full sm:w-64">
            <NativeSelect
              aria-label={t('roles.colApplication')}
              value={applicationId}
              onChange={(e) => {
                setApplicationId(e.target.value)
                setPage(1)
              }}
            >
              <option value="">{t('roleChanges.allApplications')}</option>
              {applications.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </NativeSelect>
          </div>
        </CardHeader>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !data ? (
            <ListSkeleton />
          ) : data.items.length > 0 ? (
            <DataTable label={t('roleChanges.title')} columns={columns} rows={data.items} rowKey={(change) => change.id} busy={loading} />
          ) : applicationId ? (
            <NoResults onClear={() => setApplicationId('')} />
          ) : (
            <StatePanel icon={ScrollText} title={t('roleChanges.emptyTitle')} description={t('roleChanges.emptyDesc')} />
          )}
          {data && totalPages > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 text-sm text-muted-foreground">
              <span aria-live="polite">{t('organizationsCurrent.members.pageInfo', { page: data.page, totalPages, total: data.total })}</span>
              <span className="flex gap-2">
                <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>{t('organizationsCurrent.members.prevPage')}</Button>
                <Button variant="outline" size="sm" disabled={page >= totalPages || loading} onClick={() => setPage(page + 1)}>{t('organizationsCurrent.members.nextPage')}</Button>
              </span>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </PageShell>
  )
}
