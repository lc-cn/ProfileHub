'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Plus, ScrollText, Shield } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { NativeSelect } from '@/components/common/native-select'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useRecordForm } from '@/hooks/use-record-form'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { CONSOLE_ADMIN_ROLE_CODE, CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'
import { cn } from '@/lib/utils'

interface Application {
  id: string
  name: string
  code: string
}

interface Permission {
  id: string
  name: string
  code: string
  feature?: { name: string; application?: Application }
}

interface Role {
  id: string
  name: string
  code: string
  /** 为空表示升级前没有任何权限的旧角色，编辑时补选应用 */
  application: Application | null
  description?: string
  createdAt: string
  users: { user: { id: string; name: string } }[]
  permissions: { permission: Permission }[]
}

const emptyForm = { applicationId: '', code: '', name: '', description: '', permissionIds: [] as string[] }

export default function RolesPage() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const canCreate = access.can(PermissionCodes.ROLE_CREATE)
  const canEdit = access.can(PermissionCodes.ROLE_UPDATE)
  const canDelete = access.can(PermissionCodes.ROLE_DELETE)
  // 控制台角色能管理整个组织，只有组织负责人能改
  const mayManage = (application: Application | null) =>
    application?.code !== CONSOLE_APPLICATION_CODE || access.session?.tenantRole === 'owner'

  const [search, setSearch] = useState('')
  const query = useDebounced(search.trim())
  const { data: roles, loading, failed, reload } = useResource<Role[]>(`/api/roles?search=${encodeURIComponent(query)}`)
  const permissions = useResource<Permission[]>('/api/permissions')
  const applications = useResource<Application[]>('/api/applications')
  const [permissionFilter, setPermissionFilter] = useState('')
  const [deleting, setDeleting] = useState<Role | null>(null)
  const [editing, setEditing] = useState<Role | null>(null)

  const { form, errors, patch, ...editor } = useRecordForm({
    endpoint: '/api/roles',
    empty: emptyForm,
    validate: (values, id) => ({
      ...(values.applicationId ? {} : { applicationId: t('features.selectApp') }),
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('roles.colName') }) }),
      ...(id || /^[a-z0-9][a-z0-9_-]*$/.test(values.code) ? {} : { code: t('roles.codeInvalid') }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'roles.updated' : 'roles.created') })
      reload()
    },
  })

  // 接口已按应用排序，相同应用的角色相邻
  const groups: { application: Application | null; items: Role[] }[] = []
  for (const role of roles ?? []) {
    const last = groups.at(-1)
    if (last && last.application?.id === role.application?.id) last.items.push(role)
    else groups.push({ application: role.application, items: [role] })
  }
  // 没有应用读权限时，从可见的权限里得出应用
  const knownApplications = applications.data ??
    [...new Map((permissions.data ?? []).flatMap(({ feature }) => (feature?.application ? [[feature.application.id, feature.application] as const] : []))).values()]
  const selectable = knownApplications.filter(mayManage)
  const applicationFixed = !!editing?.application

  const applicationPermissions = (permissions.data ?? []).filter((permission) => permission.feature?.application?.id === form.applicationId)
  const visiblePermissions = applicationPermissions
    .filter((permission) =>
      `${permission.name} ${permission.code} ${permission.feature?.name}`.toLowerCase().includes(permissionFilter.trim().toLowerCase())
    )
    .sort((a, b) => (a.feature?.name ?? '').localeCompare(b.feature?.name ?? ''))

  const createButton = (
    <Button
      disabled={!canCreate}
      title={canCreate ? undefined : t('experience.readOnly')}
      onClick={() => {
        setPermissionFilter('')
        setEditing(null)
        editor.create()
      }}
    >
      <Plus className="size-4" aria-hidden />
      {t('ui.createRole')}
    </Button>
  )

  const columns: Column<Role>[] = [
    { key: 'name', header: t('roles.colName'), role: 'title', cell: (role) => role.name },
    { key: 'code', header: t('roles.colCode'), cell: (role) => role.code, className: 'font-mono text-[0.8125rem] text-muted-foreground' },
    { key: 'description', header: t('roles.colDesc'), cell: (role) => role.description, className: 'text-muted-foreground md:min-w-40' },
    { key: 'users', header: t('roles.colUsers'), numeric: true, cell: (role) => role.users.length },
    { key: 'permissions', header: t('roles.colPerms'), numeric: true, cell: (role) => role.permissions.length },
    {
      key: 'createdAt',
      header: t('common.createdAt'),
      cell: (role) => new Date(role.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US'),
      className: 'whitespace-nowrap text-muted-foreground',
    },
    {
      key: 'actions',
      header: t('common.operation'),
      role: 'actions',
      cell: (role) => (
        <RowActions
          name={role.name}
          canEdit={canEdit && mayManage(role.application)}
          canDelete={canDelete && mayManage(role.application) &&
            !(role.application?.code === CONSOLE_APPLICATION_CODE && role.code === CONSOLE_ADMIN_ROLE_CODE)}
          deleteLabel={t('ui.deleteRole')}
          onEdit={() => {
            setPermissionFilter('')
            setEditing(role)
            editor.edit(role.id, {
              applicationId: role.application?.id ?? '',
              code: role.code,
              name: role.name,
              description: role.description || '',
              permissionIds: role.permissions.map((entry) => entry.permission.id),
            })
          }}
          onDelete={() => setDeleting(role)}
        />
      ),
    },
  ]

  return (
    <PageShell>
      <PageHeader
        title={t('roles.title')}
        description={t('roles.subtitle')}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/role-changes">
                <ScrollText className="size-4" aria-hidden />
                {t('roleChanges.title')}
              </Link>
            </Button>
            {createButton}
          </>
        }
      />

      <SearchInput value={search} onChange={setSearch} label={t('roles.searchPlaceholder')} />

      {failed ? (
        <div className="soft-card"><LoadFailed onRetry={reload} /></div>
      ) : !roles ? (
        <div className="soft-card px-4 py-2 sm:px-6"><ListSkeleton /></div>
      ) : groups.length === 0 ? (
        <div className="soft-card">
          {query ? (
            <NoResults onClear={() => setSearch('')} />
          ) : (
            <StatePanel icon={Shield} title={t('ui.rolesEmptyTitle')} description={t('ui.rolesEmptyDesc')} action={canCreate ? createButton : null} />
          )}
        </div>
      ) : (
        <div className={cn('space-y-4 transition-opacity', loading && 'opacity-55')}>
          {groups.map(({ application, items }) => {
            const name = application?.name ?? t('roles.unassigned')
            const hint = !application ? t('roles.unassignedHint') : mayManage(application) ? null : t('roles.consoleOwnerOnly')
            return (
              <section key={application?.id ?? ''} aria-label={name} className="soft-card px-4 py-4 sm:px-6">
                <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2 text-base font-semibold">
                  <span className="min-w-0 break-words">{name}</span>
                  {application ? <span className="font-mono text-[0.8125rem] font-normal text-muted-foreground">{application.code}</span> : null}
                  <Badge variant="secondary" className="ml-auto">{t('roles.countBadge', { count: items.length })}</Badge>
                </h2>
                {hint ? <p className="pb-2 text-[0.8125rem] leading-5 text-muted-foreground">{hint}</p> : null}
                <DataTable label={name} columns={columns} rows={items} rowKey={(role) => role.id} />
              </section>
            )
          })}
        </div>
      )}

      <FormDialog
        {...editor.dialog}
        title={t(editor.id ? 'roles.editTitle' : 'ui.createRole')}
        submitLabel={t(editor.id ? 'ui.saveChanges' : 'ui.createRole')}
      >
        <Field label={t('roles.colApplication')} error={errors.applicationId} hint={applicationFixed ? undefined : t('roles.applicationHint')} required>
          {(control) => (
            <NativeSelect
              {...control}
              disabled={applicationFixed}
              value={form.applicationId}
              onChange={(e) => patch({ applicationId: e.target.value, permissionIds: [] })}
            >
              <option value="">{t('features.selectApp')}</option>
              {(editing?.application ? [editing.application] : selectable).map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
            </NativeSelect>
          )}
        </Field>
        <Field label={t('roles.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('roles.colCode')} error={errors.code} hint={t('roles.codeHint')} required={!editor.id}>
          {(control) => (
            <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} readOnly={!!editor.id} value={form.code} onChange={(e) => patch({ code: e.target.value })} />
          )}
        </Field>
        <Field label={t('roles.colDesc')}>
          {(control) => <Textarea {...control} rows={2} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
        <fieldset className="app-form-field">
          <legend className="mb-2 flex w-full items-baseline justify-between gap-3 text-sm font-medium">
            {t('roles.assignPermissions')}
            <span className="text-[0.8125rem] font-normal text-muted-foreground" aria-live="polite">
              {t('experience.selected', { count: form.permissionIds.length })}
            </span>
          </legend>
          {permissions.failed ? (
            <LoadFailed onRetry={permissions.reload} />
          ) : !permissions.data ? (
            <ListSkeleton rows={3} />
          ) : applicationPermissions.length === 0 ? (
            <p className="rounded-xl bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
              {t(form.applicationId ? 'roles.noPermissions' : 'roles.pickApplicationFirst')}
            </p>
          ) : (
            <>
              <SearchInput value={permissionFilter} onChange={setPermissionFilter} label={t('experience.permissionSearch')} />
              <div className="app-picker-grid">
                {visiblePermissions.map((permission) => (
                  <label key={permission.id} className="app-picker-item">
                    <Checkbox
                      checked={form.permissionIds.includes(permission.id)}
                      onCheckedChange={(checked) =>
                        patch({
                          permissionIds: checked === true
                            ? [...form.permissionIds, permission.id]
                            : form.permissionIds.filter((id) => id !== permission.id),
                        })
                      }
                    />
                    <span className="min-w-0 break-words">
                      <span className="block text-xs text-muted-foreground">{permission.feature?.name}</span>
                      <span className="block font-medium">{permission.name}</span>
                      <span className="block font-mono text-xs text-muted-foreground">{permission.code}</span>
                    </span>
                  </label>
                ))}
                {visiblePermissions.length === 0 ? (
                  <p className="col-span-full py-6 text-center text-sm text-muted-foreground">{t('experience.noResults')}</p>
                ) : null}
              </div>
            </>
          )}
        </fieldset>
      </FormDialog>

      <ConfirmDialog
        confirmation={deleting && {
          title: t('ui.deleteRole'),
          description: t('roles.deleteConfirm', { name: deleting.name, count: deleting.users.length }),
          action: t('ui.deleteRole'),
        }}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          await requestJson(`/api/roles/${deleting?.id}`, { method: 'DELETE' })
          toast({ title: t('roles.deleted') })
          reload()
        }}
      />
    </PageShell>
  )
}
