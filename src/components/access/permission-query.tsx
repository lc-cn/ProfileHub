'use client'

import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { KeyRound, Users } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { Pagination } from '@/components/common/list-toolbar'
import { NativeSelect } from '@/components/common/native-select'
import { formatExpiry, GrantSource } from '@/components/common/role-expiry'
import { ListSkeleton, LoadFailed, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { writeParams } from '@/hooks/use-list-view'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import type { PermissionHolders } from '@/lib/access-queries'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

type Permission = { id: string; name: string; code: string; disabled: boolean }
type Application = { id: string; name: string; system: boolean; modules: { id: string; name: string; permissions: Permission[] }[] }
type Holder = PermissionHolders['items'][number]

/** 谁有某个权限、通过哪个角色得到。应用、权限和页码都在地址里，可以收藏和分享。 */
export function PermissionQuery({ applications }: { applications: Application[] }) {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const params = useSearchParams()
  const [revoking, setRevoking] = useState<Holder | null>(null)

  const application = applications.find((app) => app.id === params.get('application')) ?? applications[0]
  const permissions = application?.modules.flatMap((module) => module.permissions) ?? []
  const permission = permissions.find((item) => item.id === params.get('permission')) ??
    permissions.find((item) => !item.disabled) ?? permissions[0]
  const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1)
  const { data, loading, failed, reload } = useResource<PermissionHolders>(permission
    ? `/api/applications/${application.id}/permission-holders?${new URLSearchParams({ permissionId: permission.id, page: String(page) })}`
    : null)

  const orgRole = access.session?.tenantRole
  const canRevoke = access.can(PermissionCodes.USER_UPDATE) && (orgRole === 'owner' || (orgRole === 'admin' && !application?.system))
  const names = (items: { name: string }[]) => items.map((item) => item.name).join(t('assignments.separator'))

  const columns: Column<Holder>[] = [
    {
      key: 'name',
      header: t('assignments.colPerson'),
      role: 'title',
      cell: ({ user, external }) => (
        <span className="block min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words">{user.name}</span>
            {external ? <Badge variant="secondary">{t('assignments.external')}</Badge> : null}
            {user.status ? null : <Badge variant="warning">{t('console.off')}</Badge>}
          </span>
          <span className="block break-all text-xs font-normal text-muted-foreground">{user.email}</span>
        </span>
      ),
    },
    { key: 'via', header: t('accessQuery.colVia'), cell: ({ via }) => names(via) },
    {
      key: 'granted',
      header: t('accessQuery.colGranted'),
      cell: ({ via }) => <span className="min-w-0">{via.map((role) => <span key={role.id} className="block"><GrantSource role={role} /></span>)}</span>,
      className: 'text-[0.8125rem] leading-5 text-muted-foreground',
    },
    {
      key: 'expires',
      header: t('expiry.label'),
      cell: ({ via }) => (
        <span className="min-w-0">
          {via.map((role) => <span key={role.id} className="block">{role.expiresAt ? t('expiry.until', { time: formatExpiry(role.expiresAt, locale) }) : t('expiry.never')}</span>)}
        </span>
      ),
      className: 'text-[0.8125rem] leading-5 text-muted-foreground',
    },
    ...(canRevoke ? [{
      key: 'actions',
      header: t('common.operation'),
      role: 'actions' as const,
      cell: (holder: Holder) => (
        <Button variant="outline" size="sm" aria-label={t('accessQuery.revokeFrom', { name: holder.user.name })} onClick={() => setRevoking(holder)}>
          {t('assignments.revoke')}
        </Button>
      ),
    }] : []),
  ]

  return (
    <PageShell>
      <PageHeader title={t('accessQuery.title')} description={t('accessQuery.subtitle')} />
      <Card>
        <CardHeader className="grid gap-4 space-y-0 sm:grid-cols-2">
          <Field label={t('roles.colApplication')} hint={t('accessQuery.applicationHint')}>
            {(control) => (
              <NativeSelect {...control} value={application?.id ?? ''} onChange={(e) => writeParams({ application: e.target.value, permission: '', page: '' }, 'push')}>
                {applications.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
              </NativeSelect>
            )}
          </Field>
          <Field label={t('accessQuery.permission')} hint={data && permission ? (data.roles.length ? t('accessQuery.containedBy', { roles: names(data.roles) }) : t('accessQuery.containedByNone')) : ' '}>
            {(control) => (
              <NativeSelect {...control} disabled={!permission} value={permission?.id ?? ''} onChange={(e) => writeParams({ application: application.id, permission: e.target.value, page: '' }, 'push')}>
                {application?.modules.map((module) => (
                  <optgroup key={module.id} label={module.name}>
                    {module.permissions.map((item) => (
                      <option key={item.id} value={item.id}>{`${item.name} · ${item.code}${item.disabled ? ` (${t('manifest.disabled')})` : ''}`}</option>
                    ))}
                  </optgroup>
                ))}
              </NativeSelect>
            )}
          </Field>
        </CardHeader>
        <CardContent className="space-y-4">
          {data?.disabled ? <p role="status" className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem]">{t('accessQuery.disabledNote')}</p> : null}
          {data?.byDefault ? (
            <p role="status" className="rounded-xl bg-jade-soft px-4 py-3 text-sm leading-[1.375rem]">
              {t('accessQuery.byDefault', { role: data.byDefault.role, count: data.byDefault.members })}
            </p>
          ) : null}
          {!permission ? (
            <StatePanel icon={KeyRound} title={t('accessQuery.noPermissions')} description={t('accessQuery.noPermissionsDesc')} />
          ) : failed ? (
            <LoadFailed onRetry={reload} />
          ) : !data ? (
            <ListSkeleton />
          ) : data.items.length > 0 ? (
            <>
              <p role="status" className="text-[0.8125rem] tabular-nums text-muted-foreground">{t('accessQuery.total', { count: data.total })}</p>
              <DataTable label={t('accessQuery.title')} columns={columns} rows={data.items} rowKey={(holder) => holder.user.id} busy={loading} />
              <Pagination page={data.page} pageCount={Math.ceil(data.total / data.pageSize)} onChange={(next) => writeParams({ page: next > 1 ? String(next) : '' }, 'push')} />
            </>
          ) : (
            <StatePanel icon={Users} title={t('accessQuery.emptyTitle')} description={t(data.byDefault ? 'accessQuery.emptyDefault' : 'accessQuery.emptyDesc')} />
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        confirmation={revoking && {
          title: t('assignments.revoke'),
          description: t('accessQuery.revokeConfirm', { name: revoking.user.name, roles: names(revoking.via) }) +
            (data?.byDefault && revoking.via.length === revoking.roleIds.length ? t('accessQuery.revokeStillDefault', { role: data.byDefault.role }) : ''),
          action: t('assignments.revoke'),
        }}
        onClose={() => setRevoking(null)}
        onConfirm={async () => {
          if (!revoking) return
          const removed = new Set(revoking.via.map((role) => role.id))
          await requestJson(`/api/applications/${application.id}/assignments/${revoking.user.id}`, {
            method: 'PUT',
            body: { roleIds: revoking.roleIds.filter((id) => !removed.has(id)), previousRoleIds: revoking.roleIds },
          })
          toast({ title: t('assignments.revoked') })
          // 收回了本页最后一人时回到上一页
          if (data?.items.length === 1 && page > 1) writeParams({ page: page > 2 ? String(page - 1) : '' }, 'replace')
          else reload()
        }}
      />
    </PageShell>
  )
}
