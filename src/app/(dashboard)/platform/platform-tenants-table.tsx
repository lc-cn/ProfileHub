'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Archive, Building2, MoreHorizontal } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { ListToolbar, Pagination } from '@/components/common/list-toolbar'
import { NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useListView } from '@/hooks/use-list-view'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import type { ListConfig } from '@/lib/list-view'
import { requestJson } from '@/lib/request-json'
import { PlatformAccounts } from './platform-accounts'

type Tenant = {
  id: string
  name: string
  slug: string
  createdAt: string
  suspendedAt: string | null
  archivedAt: string | null
  applicationCount: number
  memberCount: number
}
type Operation = 'suspend' | 'resume' | 'archive'

const operationBody: Record<Operation, object> = {
  suspend: { suspended: true },
  resume: { suspended: false },
  archive: { archived: true },
}
const stateOf = (tenant: Tenant) => (tenant.archivedAt ? 'archived' : tenant.suspendedAt ? 'suspended' : 'active')
const stateLabel = {
  active: 'platform.active',
  suspended: 'organizationsCurrent.lifecycleSuspended',
  archived: 'organizationsCurrent.lifecycleArchived',
}
const stateVariant = { active: 'success', suspended: 'warning', archived: 'secondary' } as const
const listConfig: ListConfig<Tenant> = {
  search: (tenant) => [tenant.name, tenant.slug],
  filters: { status: (tenant, value) => stateOf(tenant) === value },
  sorts: {
    name: (tenant) => tenant.name,
    members: (tenant) => tenant.memberCount,
    applications: (tenant) => tenant.applicationCount,
    createdAt: (tenant) => tenant.createdAt,
  },
  defaultSort: '-createdAt',
}

export function PlatformTenantsView({ tenants }: { tenants: Tenant[] }) {
  const { t } = useI18n()
  const router = useRouter()
  const { toast } = useToast()
  const { rows, ...view } = useListView(tenants, listConfig)
  const [pending, setPending] = useState<{ tenant: Tenant; operation: Operation } | null>(null)

  const columns: Column<Tenant>[] = [
    { key: 'name', header: t('common.name'), role: 'title', sortable: true, cell: (tenant) => tenant.name },
    { key: 'slug', header: t('organizationsCurrent.fieldSlug'), cell: (tenant) => tenant.slug, className: 'font-mono text-[0.8125rem] text-muted-foreground' },
    { key: 'status', header: t('common.status'), cell: (tenant) => <Badge variant={stateVariant[stateOf(tenant)]}>{t(stateLabel[stateOf(tenant)])}</Badge> },
    { key: 'members', header: t('platform.members'), numeric: true, sortable: true, cell: (tenant) => tenant.memberCount },
    { key: 'applications', header: t('platform.applications'), numeric: true, sortable: true, cell: (tenant) => tenant.applicationCount },
    {
      key: 'createdAt',
      header: t('common.createdAt'),
      sortable: true,
      // 数据库时间有两种写法，统一取日期部分，服务端与浏览器结果一致
      cell: (tenant) => tenant.createdAt.slice(0, 10).replaceAll('-', '/'),
      className: 'whitespace-nowrap text-muted-foreground md:max-lg:hidden',
    },
    {
      key: 'actions',
      header: t('common.operation'),
      role: 'actions',
      cell: (tenant) => {
        if (tenant.archivedAt) return null
        const operation = tenant.suspendedAt ? 'resume' : 'suspend'
        return (
          <>
            <Button variant="outline" size="sm" aria-label={`${t(`platform.${operation}`)} ${tenant.name}`} onClick={() => setPending({ tenant, operation })}>{t(`platform.${operation}Short`)}</Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t('console.moreFor', { name: tenant.name })}><MoreHorizontal className="size-4" aria-hidden /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem className="gap-2 text-danger" onSelect={() => setPending({ tenant, operation: 'archive' })}>
                  <Archive className="size-4" aria-hidden />{t('platform.archive')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )
      },
    },
  ]

  return (
    <PageShell>
      <PageHeader title={t('nav.platform')} description={t('platform.subtitle')} />
      <Card>
        <CardHeader>
          <ListToolbar
            view={view}
            searchLabel={t('platform.search')}
            filters={[{
              key: 'status',
              label: t('common.status'),
              options: [{ value: '', label: t('console.allStatus') }, ...(['active', 'suspended', 'archived'] as const).map((state) => ({ value: state, label: t(stateLabel[state]) }))],
            }]}
            sortOptions={[{ value: '-createdAt', label: t('console.newest') }, { value: 'createdAt', label: t('console.oldest') }, { value: 'name', label: t('console.byName') }, { value: '-members', label: t('platform.mostMembers') }]}
          />
        </CardHeader>
        <CardContent>
          {rows.length > 0 ? (
            <DataTable label={t('nav.platform')} columns={columns} rows={rows} rowKey={(tenant) => tenant.id} sort={{ value: view.sort, onToggle: view.toggleSort }} />
          ) : view.narrowed ? (
            <NoResults onClear={view.clear} />
          ) : (
            <StatePanel icon={Building2} title={t('platform.empty')} />
          )}
          <Pagination page={view.page} pageCount={view.pageCount} onChange={view.setPage} />
        </CardContent>
      </Card>
      <PlatformAccounts />
      <ConfirmDialog
        confirmation={pending && {
          title: t(`platform.${pending.operation}`),
          description: t(`platform.${pending.operation}Confirm`, { name: pending.tenant.name }),
          action: t(`platform.${pending.operation}`),
          busyAction: t('experience.saving'),
          destructive: pending.operation !== 'resume',
          typeToConfirm: pending.operation === 'archive' ? pending.tenant.name : undefined,
        }}
        onClose={() => setPending(null)}
        onConfirm={async () => {
          if (!pending) return
          await requestJson(`/api/platform/tenants/${pending.tenant.id}/lifecycle`, { method: 'PATCH', body: operationBody[pending.operation] })
          toast({ title: t(`platform.${pending.operation}Done`) })
          router.refresh()
        }}
      />
    </PageShell>
  )
}
