'use client'

import { useState } from 'react'
import { useSession } from 'next-auth/react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults } from '@/components/common/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import type { AccountSummary } from '@/lib/data-access'
import { requestJson } from '@/lib/request-json'

export function PlatformAccounts() {
  const { t } = useI18n()
  const { data: session } = useSession()
  const { toast } = useToast()
  const [search, setSearch] = useState('')
  const { data, loading, failed, reload } = useResource<{ users: AccountSummary[] }>(
    `/api/platform/users?search=${encodeURIComponent(useDebounced(search))}`
  )
  const [pending, setPending] = useState<AccountSummary | null>(null)

  const columns: Column<AccountSummary>[] = [
    { key: 'name', header: t('platform.accountName'), role: 'title', cell: (row) => row.name },
    { key: 'email', header: t('login.email'), cell: (row) => <span className="break-all">{row.email}</span> },
    {
      key: 'status',
      header: t('common.status'),
      cell: (row) => (row.status ? <Badge variant="success">{t('platform.active')}</Badge> : <Badge variant="warning">{t('platform.accountDisabled')}</Badge>),
    },
    {
      key: 'actions',
      header: t('common.operation'),
      role: 'actions',
      cell: (row) =>
        row.id === session?.user?.id ? null : (
          <Button
            variant={row.status ? 'ghost' : 'outline'}
            size="sm"
            className={row.status ? 'text-danger' : undefined}
            aria-label={`${t(row.status ? 'platform.disableAccount' : 'platform.restoreAccount')} ${row.name}`}
            onClick={() => setPending(row)}
          >
            {t(row.status ? 'platform.disableShort' : 'platform.resumeShort')}
          </Button>
        ),
    },
  ]

  const operation = pending?.status ? 'disableAccount' : 'restoreAccount'
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('platform.accounts')}</CardTitle>
        <CardDescription>{t('platform.accountsHint')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SearchInput value={search} onChange={setSearch} label={t('platform.searchAccounts')} />
        {failed ? <LoadFailed onRetry={reload} />
          : !data ? <ListSkeleton rows={4} />
          : data.users.length ? <DataTable label={t('platform.accounts')} columns={columns} rows={data.users} rowKey={(row) => row.id} busy={loading} />
          : <NoResults onClear={() => setSearch('')} />}
      </CardContent>
      <ConfirmDialog
        confirmation={pending && {
          title: t(`platform.${operation}`),
          description: t(`platform.${operation}Confirm`, { name: pending.name, email: pending.email }),
          action: t(`platform.${operation}`),
          busyAction: t('experience.saving'),
          destructive: pending.status,
        }}
        onClose={() => setPending(null)}
        onConfirm={async () => {
          if (!pending) return
          await requestJson(`/api/platform/users/${pending.id}`, { method: 'PATCH', body: { status: !pending.status } })
          toast({ title: t(`platform.${operation}Done`) })
          reload()
        }}
      />
    </Card>
  )
}
