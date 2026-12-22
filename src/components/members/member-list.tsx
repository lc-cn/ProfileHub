'use client'

import { useState } from 'react'
import { Users } from 'lucide-react'
import { BulkBar, BulkConfirmDialog, type BulkItem } from '@/components/common/bulk-actions'
import { DataTable, type Column } from '@/components/common/data-table'
import { ListToolbar, Pagination } from '@/components/common/list-toolbar'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { tenantRoleLabel, type TenantRole } from '@/components/members/types'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { useListView } from '@/hooks/use-list-view'
import { useResource } from '@/hooks/use-resource'
import { useSelection } from '@/hooks/use-selection'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import type { ListConfig } from '@/lib/list-view'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

type User = {
  id: string
  name: string
  email: string
  status: boolean
  tenantRole: TenantRole
  createdAt: string
  /** 角色归属应用后接口会带上 application，同名角色靠应用名区分 */
  roles: { role: { id: string; name: string; application?: { name: string } | null } }[]
}

const rank: Record<TenantRole, number> = { owner: 0, admin: 1, member: 2 }
const roleName = ({ role }: User['roles'][number]) => (role.application ? `${role.application.name} / ${role.name}` : role.name)
const listConfig: ListConfig<User> = {
  search: (user) => [user.name, user.email, ...user.roles.map(roleName)],
  filters: {
    role: (user, value) => user.tenantRole === value,
    status: (user, value) => user.status === (value === 'enabled'),
  },
  sorts: { name: (user) => user.name, tenantRole: (user) => rank[user.tenantRole], createdAt: (user) => user.createdAt },
  defaultSort: '-createdAt',
}

export function MemberList() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const canRemove = access.can(PermissionCodes.USER_DELETE) && access.manager
  const { data: users, loading, failed, reload } = useResource<User[]>('/api/users')
  const { rows, ...view } = useListView(users, listConfig)
  const [bulk, setBulk] = useState<BulkItem[] | null>(null)

  const blocked = (user: User) =>
    user.tenantRole === 'owner' ? t('console.ownerNotRemovable') : user.id === access.session?.user?.id ? t('console.selfNotRemovable') : null
  const selection = useSelection(rows.filter((user) => !blocked(user)).map((user) => user.id), view.viewKey)

  const columns: Column<User>[] = [
    { key: 'name', header: t('users.colName'), role: 'title', sortable: true, cell: (user) => user.name },
    { key: 'email', header: t('users.colEmail'), cell: (user) => user.email, className: 'text-muted-foreground md:max-w-64 md:break-words' },
    {
      key: 'tenantRole',
      header: t('experience.orgRole'),
      sortable: true,
      cell: (user) => <Badge variant={user.tenantRole === 'member' ? 'outline' : 'tone'}>{t(tenantRoleLabel[user.tenantRole])}</Badge>,
    },
    {
      key: 'roles',
      header: t('users.colRoles'),
      cell: (user) =>
        user.roles.length > 0 ? (
          <span className="flex flex-wrap justify-end gap-1 md:justify-start">
            {user.roles.slice(0, 2).map((item) => <Badge key={item.role.id} variant="secondary" title={roleName(item)}><span className="max-w-40 truncate">{roleName(item)}</span></Badge>)}
            {user.roles.length > 2 ? <Badge variant="secondary" title={user.roles.slice(2).map(roleName).join('\n')}>+{user.roles.length - 2}</Badge> : null}
          </span>
        ) : null,
    },
    {
      key: 'status',
      header: t('users.colStatus'),
      cell: (user) => <Badge variant={user.status ? 'success' : 'secondary'}>{t(user.status ? 'console.on' : 'console.off')}</Badge>,
    },
    {
      key: 'createdAt',
      header: t('common.createdAt'),
      sortable: true,
      cell: (user) => new Date(user.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US'),
      className: 'whitespace-nowrap text-muted-foreground md:max-xl:hidden',
    },
  ]

  return (
    <>
      <Card>
        <CardHeader>
          <ListToolbar
            view={view}
            ready={users !== null}
            searchLabel={t('users.searchPlaceholder')}
            filters={[
              {
                key: 'role',
                label: t('experience.orgRole'),
                options: [{ value: '', label: t('console.allOrgRoles') }, ...(['owner', 'admin', 'member'] as const).map((role) => ({ value: role, label: t(tenantRoleLabel[role]) }))],
              },
              { key: 'status', label: t('common.status'), options: [{ value: '', label: t('console.allStatus') }, { value: 'enabled', label: t('console.on') }, { value: 'disabled', label: t('console.off') }] },
            ]}
            sortOptions={[{ value: '-createdAt', label: t('console.newest') }, { value: 'createdAt', label: t('console.oldest') }, { value: 'name', label: t('console.byName') }, { value: 'tenantRole', label: t('experience.orgRole') }]}
          />
        </CardHeader>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !users ? (
            <ListSkeleton />
          ) : rows.length > 0 ? (
            <DataTable
              label={t('users.title')}
              columns={columns}
              rows={rows}
              rowKey={(user) => user.id}
              rowName={(user) => user.name}
              rowHref={(user) => `/users/${user.id}`}
              sort={{ value: view.sort, onToggle: view.toggleSort }}
              selection={canRemove ? selection : undefined}
              selectBlocked={blocked}
              busy={loading}
            />
          ) : view.narrowed ? (
            <NoResults onClear={view.clear} />
          ) : (
            <StatePanel icon={Users} title={t('users.emptyTitle')} description={t('users.emptyDesc')} />
          )}
          <Pagination page={view.page} pageCount={view.pageCount} onChange={view.setPage} />
        </CardContent>
      </Card>

      <BulkBar selection={selection}>
        <Button variant="destructive" onClick={() => setBulk(rows.filter((user) => selection.has(user.id)).map(({ id, name }) => ({ id, name })))}>{t('experience.remove')}</Button>
      </BulkBar>
      <BulkConfirmDialog
        items={bulk}
        title={t('console.removeMembers', { count: bulk?.length ?? 0 })}
        description={t('console.removeMembersDesc')}
        action={t('experience.remove')}
        onRun={async ({ id }) => {
          await requestJson(`/api/users/${id}`, { method: 'DELETE' })
        }}
        onFinish={(failedIds, done) => {
          selection.set(failedIds)
          if (done > 0) {
            toast({ title: t('console.membersRemoved', { count: done }) })
            reload()
          }
        }}
        onClose={() => setBulk(null)}
      />
    </>
  )
}
