'use client'

import { useState } from 'react'
import { Users } from 'lucide-react'
import { DataTable, type Column } from '@/components/common/data-table'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useI18n } from '@/i18n/context'
import {
  ORGANIZATIONS_CURRENT_MEMBERS_PAGE_SIZE,
  ORGANIZATIONS_CURRENT_MEMBERS_SEARCH_DEBOUNCE_MS,
} from '@/lib/organizations-current-members-params'
import type { TenantRole } from '@/lib/data-access'

type MemberRow = {
  userId: string
  displayName: string
  email: string
  tenantRole: TenantRole
}

type MembersPayload = {
  items: MemberRow[]
  total: number
  page: number
  pageSize: number
}

function roleLabelKey(role: TenantRole): string {
  if (role === 'owner') return 'organizationsCurrent.members.roleOwner'
  if (role === 'admin') return 'organizationsCurrent.members.roleAdmin'
  return 'organizationsCurrent.members.roleMember'
}

export function CurrentOrganizationMembersSection({ currentUserId }: { currentUserId: string }) {
  const { t } = useI18n()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const query = useDebounced(search.trim(), ORGANIZATIONS_CURRENT_MEMBERS_SEARCH_DEBOUNCE_MS)
  const params = new URLSearchParams({ page: String(page), ...(query ? { q: query } : {}) })
  const { data, loading, failed, reload } = useResource<MembersPayload>(`/api/organizations/current/members?${params}`)
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / ORGANIZATIONS_CURRENT_MEMBERS_PAGE_SIZE))

  function changeSearch(value: string) {
    setSearch(value)
    setPage(1)
  }

  const columns: Column<MemberRow>[] = [
    {
      key: 'name',
      header: t('organizationsCurrent.members.colDisplayName'),
      role: 'title',
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-2">
          {row.displayName}
          {row.userId === currentUserId ? <Badge>{t('organizationsCurrent.members.youBadge')}</Badge> : null}
        </span>
      ),
    },
    { key: 'email', header: t('organizationsCurrent.members.colEmail'), cell: (row) => row.email, className: 'text-muted-foreground' },
    { key: 'role', header: t('organizationsCurrent.members.colRole'), cell: (row) => t(roleLabelKey(row.tenantRole)) },
  ]

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('organizationsCurrent.members.title')}</CardTitle>
        <CardDescription>{t('organizationsCurrent.members.subtitle')}</CardDescription>
        <div className="pt-3">
          <SearchInput value={search} onChange={changeSearch} label={t('organizationsCurrent.members.searchPlaceholder')} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <LoadFailed onRetry={reload} />
        ) : !data ? (
          <ListSkeleton />
        ) : data.items.length > 0 ? (
          <DataTable label={t('organizationsCurrent.members.title')} columns={columns} rows={data.items} rowKey={(row) => row.userId} busy={loading} />
        ) : query ? (
          <NoResults onClear={() => changeSearch('')} />
        ) : (
          <StatePanel icon={Users} title={t('organizationsCurrent.members.emptyNoSearch')} />
        )}

        {data && data.total > 0 ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[0.8125rem] text-muted-foreground" aria-live="polite">
              {t('organizationsCurrent.members.pageInfo', { page: data.page, totalPages, total: data.total })}
            </p>
            {totalPages > 1 ? (
              <div className="grid grid-cols-2 gap-2 sm:flex">
                <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  {t('organizationsCurrent.members.prevPage')}
                </Button>
                <Button variant="outline" size="sm" disabled={page >= totalPages || loading} onClick={() => setPage((p) => p + 1)}>
                  {t('organizationsCurrent.members.nextPage')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
