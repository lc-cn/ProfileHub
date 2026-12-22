'use client'

import { useState } from 'react'
import { Plus, Shield } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useRecordForm } from '@/hooks/use-record-form'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

interface Permission {
  id: string
  name: string
  code: string
  feature?: { name: string; application?: { name: string } }
}

interface Role {
  id: string
  name: string
  description?: string
  createdAt: string
  users: { user: { id: string; name: string } }[]
  permissions: { permission: Permission }[]
}

const emptyForm = { name: '', description: '', permissionIds: [] as string[] }
const permissionPath = (permission: Permission) =>
  [permission.feature?.application?.name, permission.feature?.name].filter(Boolean).join(' / ')

export default function RolesPage() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const canCreate = access.can(PermissionCodes.ROLE_CREATE)
  const canEdit = access.can(PermissionCodes.ROLE_UPDATE)
  const canDelete = access.can(PermissionCodes.ROLE_DELETE)

  const [search, setSearch] = useState('')
  const query = useDebounced(search.trim())
  const { data: roles, loading, failed, reload } = useResource<Role[]>(`/api/roles?search=${encodeURIComponent(query)}`)
  const permissions = useResource<Permission[]>('/api/permissions')
  const [permissionFilter, setPermissionFilter] = useState('')
  const [deleting, setDeleting] = useState<Role | null>(null)

  const { form, errors, patch, ...editor } = useRecordForm({
    endpoint: '/api/roles',
    empty: emptyForm,
    validate: (values) => (values.name.trim() ? {} : { name: t('ui.required', { field: t('roles.colName') }) }),
    onSaved: (id) => {
      toast({ title: t(id ? 'roles.updated' : 'roles.created') })
      reload()
    },
  })

  const visiblePermissions = (permissions.data ?? [])
    .filter((permission) =>
      `${permission.name} ${permission.code} ${permissionPath(permission)}`.toLowerCase().includes(permissionFilter.trim().toLowerCase())
    )
    .sort((a, b) => permissionPath(a).localeCompare(permissionPath(b)))

  const createButton = (
    <Button
      disabled={!canCreate}
      title={canCreate ? undefined : t('experience.readOnly')}
      onClick={() => {
        setPermissionFilter('')
        editor.create()
      }}
    >
      <Plus className="size-4" aria-hidden />
      {t('ui.createRole')}
    </Button>
  )

  const columns: Column<Role>[] = [
    { key: 'name', header: t('roles.colName'), role: 'title', cell: (role) => role.name },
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
          canEdit={canEdit}
          canDelete={canDelete}
          deleteLabel={t('ui.deleteRole')}
          onEdit={() => {
            setPermissionFilter('')
            editor.edit(role.id, {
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
      <PageHeader title={t('roles.title')} description={t('roles.subtitle')} actions={createButton} />

      <Card>
        <CardHeader>
          <SearchInput value={search} onChange={setSearch} label={t('roles.searchPlaceholder')} />
        </CardHeader>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !roles ? (
            <ListSkeleton />
          ) : roles.length > 0 ? (
            <DataTable label={t('roles.title')} columns={columns} rows={roles} rowKey={(role) => role.id} busy={loading} />
          ) : query ? (
            <NoResults onClear={() => setSearch('')} />
          ) : (
            <StatePanel icon={Shield} title={t('ui.rolesEmptyTitle')} description={t('ui.rolesEmptyDesc')} action={canCreate ? createButton : null} />
          )}
        </CardContent>
      </Card>

      <FormDialog
        {...editor.dialog}
        title={t(editor.id ? 'roles.editTitle' : 'ui.createRole')}
        submitLabel={t(editor.id ? 'ui.saveChanges' : 'ui.createRole')}
      >
        <Field label={t('roles.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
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
          ) : permissions.data.length === 0 ? (
            <p className="rounded-xl bg-muted px-4 py-6 text-center text-sm text-muted-foreground">{t('roles.noPermissions')}</p>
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
                      <span className="block text-xs text-muted-foreground">{permissionPath(permission)}</span>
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
