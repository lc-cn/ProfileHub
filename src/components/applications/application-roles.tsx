'use client'

import { useState } from 'react'
import { Plus, Shield } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, StatePanel } from '@/components/common/states'
import { RoleAssignments } from '@/components/applications/role-assignments'
import { RoleMatrix } from '@/components/applications/role-matrix'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useRecordForm } from '@/hooks/use-record-form'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { CONSOLE_ADMIN_ROLE_CODE } from '@/lib/console-bootstrap'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

type Permission = { id: string; name: string; code: string; disabled: boolean; feature?: { name: string; application?: { id: string } } }
type Role = {
  id: string
  name: string
  code: string
  isDefault: boolean
  /** 为空表示升级前没有任何权限的旧角色，编辑后归入当前应用 */
  application: { id: string } | null
  description?: string | null
  users: unknown[]
  permissions: { permission: Permission }[]
}

/** 应用的角色和分配情况。system 为控制台自身的应用，只有组织负责人能改，也不能设默认角色。 */
export function ApplicationRoles({ applicationId, system }: { applicationId: string; system: boolean }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const orgRole = access.session?.tenantRole
  const governs = orgRole === 'owner' || (!system && orgRole === 'admin')
  const mayManage = !system || orgRole === 'owner'
  const canCreate = mayManage && access.can(PermissionCodes.ROLE_CREATE)
  const canEdit = mayManage && access.can(PermissionCodes.ROLE_UPDATE)
  const canDelete = mayManage && access.can(PermissionCodes.ROLE_DELETE)

  const { data, loading, failed, reload } = useResource<Role[]>('/api/roles')
  const permissions = useResource<Permission[]>('/api/permissions')
  const roles = (data ?? []).filter((role) => role.application?.id === applicationId)
  const legacy = system || !canEdit ? [] : (data ?? []).filter((role) => !role.application)
  const defaultRole = roles.find((role) => role.isDefault)

  const [permissionFilter, setPermissionFilter] = useState('')
  const [editing, setEditing] = useState<Role | null>(null)
  const [deleting, setDeleting] = useState<Role | null>(null)
  const { form, errors, patch, ...editor } = useRecordForm({
    endpoint: '/api/roles',
    empty: { applicationId, code: '', name: '', description: '', isDefault: false, permissionIds: [] as string[] },
    validate: (values, id) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('roles.colName') }) }),
      ...(id || /^[a-z0-9][a-z0-9_-]*$/.test(values.code) ? {} : { code: t('roles.codeInvalid') }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'roles.updated' : 'roles.created') })
      reload()
    },
  })

  const applicationPermissions = (permissions.data ?? []).filter((permission) => permission.feature?.application?.id === applicationId)
  // 停用的权限不能再加入角色，已有的仍显示，避免保存时被悄悄移除
  const heldIds = new Set(editing?.permissions.map((entry) => entry.permission.id))
  const visiblePermissions = applicationPermissions
    .filter((permission) => !permission.disabled || heldIds.has(permission.id))
    .filter((permission) =>
      `${permission.name} ${permission.code} ${permission.feature?.name}`.toLowerCase().includes(permissionFilter.trim().toLowerCase())
    )
    .sort((a, b) => (a.feature?.name ?? '').localeCompare(b.feature?.name ?? ''))

  function edit(role: Role) {
    setPermissionFilter('')
    setEditing(role)
    editor.edit(role.id, {
      applicationId,
      code: role.code,
      name: role.name,
      description: role.description ?? '',
      isDefault: role.isDefault,
      permissionIds: role.permissions.map((entry) => entry.permission.id),
    })
  }

  const createButton = canCreate ? (
    <Button
      onClick={() => {
        setPermissionFilter('')
        setEditing(null)
        editor.create()
      }}
    >
      <Plus className="size-4" aria-hidden />
      {t('ui.createRole')}
    </Button>
  ) : null

  const columns: Column<Role>[] = [
    {
      key: 'name',
      header: t('roles.colName'),
      role: 'title',
      cell: (role) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words">{role.name}</span>
          {role.isDefault ? <Badge variant="tone">{t('roles.defaultBadge')}</Badge> : null}
        </span>
      ),
    },
    { key: 'code', header: t('roles.colCode'), cell: (role) => role.code, className: 'font-mono text-[0.8125rem] text-muted-foreground' },
    { key: 'description', header: t('roles.colDesc'), cell: (role) => role.description, className: 'text-muted-foreground md:min-w-40' },
    { key: 'users', header: t('roles.colAssigned'), numeric: true, cell: (role) => role.users.length },
    { key: 'permissions', header: t('roles.colPerms'), numeric: true, cell: (role) => role.permissions.filter((entry) => !entry.permission.disabled).length },
    ...(canEdit || canDelete ? [{
      key: 'actions',
      header: t('common.operation'),
      role: 'actions' as const,
      cell: (role: Role) => (
        <RowActions
          name={role.name}
          canEdit={canEdit}
          canDelete={canDelete && !(system && role.code === CONSOLE_ADMIN_ROLE_CODE)}
          deleteLabel={t('ui.deleteRole')}
          onEdit={() => edit(role)}
          onDelete={() => setDeleting(role)}
        />
      ),
    }] : []),
  ]

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-x-4 pr-4 sm:pr-6">
          <CardHeader className="min-w-0 flex-1 basis-64">
            <CardTitle>{t('roles.listTitle')}</CardTitle>
            <CardDescription>{t(system ? 'roles.consoleOwnerOnly' : 'roles.listDesc')}</CardDescription>
          </CardHeader>
          {roles.length > 0 && createButton ? <div className="mb-4 ml-4 sm:mb-0 sm:ml-0 sm:mt-5">{createButton}</div> : null}
        </div>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !data ? (
            <ListSkeleton rows={3} />
          ) : roles.length > 0 ? (
            <DataTable label={t('roles.listTitle')} columns={columns} rows={roles} rowKey={(role) => role.id} busy={loading} />
          ) : (
            <StatePanel icon={Shield} title={t('ui.rolesEmptyTitle')} description={t('ui.rolesEmptyDesc')} action={createButton} />
          )}
        </CardContent>
      </Card>

      {data && roles.length > 0 ? (
        <RoleAssignments
          applicationId={applicationId}
          system={system}
          roles={roles}
          defaultRoleName={defaultRole?.name}
          canAssign={governs && access.can(PermissionCodes.USER_UPDATE)}
          onChanged={reload}
        />
      ) : null}

      {roles.length > 0 && applicationPermissions.length > 0 ? (
        <RoleMatrix applicationId={applicationId} roles={roles} permissions={applicationPermissions.filter((permission) => !permission.disabled)} />
      ) : null}

      {legacy.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('roles.unassigned')}</CardTitle>
            <CardDescription>{t('roles.unassignedHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border">
              {legacy.map((role) => (
                <li key={role.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <span className="min-w-0 break-words text-sm font-medium">{role.name}</span>
                  <Button variant="outline" size="sm" aria-label={t('roles.adoptNamed', { name: role.name })} onClick={() => edit(role)}>{t('roles.adopt')}</Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <FormDialog
        {...editor.dialog}
        title={t(!editor.id ? 'ui.createRole' : editing?.application ? 'roles.editTitle' : 'roles.adopt')}
        submitLabel={t(!editor.id ? 'ui.createRole' : editing?.application ? 'ui.saveChanges' : 'roles.adopt')}
      >
        <Field label={t('roles.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('roles.colCode')} error={errors.code} hint={t('roles.codeHint')} required={!editor.id}>
          {(control) => (
            <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} readOnly={!!editor.id} value={form.code} onChange={(e) => patch({ code: e.target.value })} />
          )}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={2} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
        {!system && governs ? (
          <label className="app-picker-item">
            <Checkbox checked={form.isDefault} onCheckedChange={(checked) => patch({ isDefault: checked === true })} />
            <span className="min-w-0">
              <span className="block font-medium">{t('roles.makeDefault')}</span>
              <span className="block text-[0.8125rem] leading-5 text-muted-foreground">
                {t('roles.makeDefaultHint')}
                {form.isDefault && defaultRole && defaultRole.id !== editor.id ? t('roles.replacesDefault', { name: defaultRole.name }) : ''}
              </span>
            </span>
          </label>
        ) : null}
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
              {t('roles.noPermissions')}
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
                      <span className="block font-medium">{permission.name}{permission.disabled ? <Badge variant="warning" className="ml-2">{t('manifest.disabled')}</Badge> : null}</span>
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
          description: t(deleting.isDefault ? 'roles.deleteDefaultConfirm' : 'roles.deleteConfirm', { name: deleting.name, count: deleting.users.length }),
          action: t('ui.deleteRole'),
        }}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          await requestJson(`/api/roles/${deleting?.id}`, { method: 'DELETE' })
          toast({ title: t('roles.deleted') })
          reload()
        }}
      />
    </>
  )
}
