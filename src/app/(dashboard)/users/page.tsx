'use client'

import { useState } from 'react'
import { Plus, Users } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field, PasswordInput } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { NativeSelect } from '@/components/common/native-select'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useRecordForm } from '@/hooks/use-record-form'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

interface Role {
  id: string
  name: string
}

interface User {
  id: string
  tenantRole: 'owner' | 'admin' | 'member'
  name: string
  email: string
  status: boolean
  createdAt: string
  roles: { role: Role }[]
  /** 当前操作者能否修改该账号的姓名、邮箱、密码和状态；旧接口没有此字段时按可以处理 */
  identityEditable?: boolean
}

interface UserForm {
  tenantRole?: 'admin' | 'member'
  name: string
  email: string
  password: string
  status: boolean
  roleIds: string[]
}

const emptyForm: UserForm = { name: '', email: '', password: '', status: true, roleIds: [] }
const roleLabelKeys = {
  owner: 'organizationsCurrent.members.roleOwner',
  admin: 'organizationsCurrent.members.roleAdmin',
  member: 'organizationsCurrent.members.roleMember',
}

export default function UsersPage() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const canCreate = access.can(PermissionCodes.USER_CREATE) && access.manager
  const canEdit = access.can(PermissionCodes.USER_UPDATE) && access.manager
  const canDelete = access.can(PermissionCodes.USER_DELETE) && access.manager

  const [search, setSearch] = useState('')
  const query = useDebounced(search.trim())
  const { data: users, loading, failed, reload } = useResource<User[]>(`/api/users?search=${encodeURIComponent(query)}`)
  const roles = useResource<Role[]>('/api/roles')
  const [editing, setEditing] = useState<User | null>(null)
  const [removing, setRemoving] = useState<User | null>(null)

  const { form, errors, patch, ...editor } = useRecordForm<UserForm>({
    endpoint: '/api/users',
    empty: emptyForm,
    validate: (values, id) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('users.colName') }) }),
      ...(values.email.trim() ? {} : { email: t('ui.required', { field: t('users.colEmail') }) }),
      ...(id || values.password ? {} : { password: t('ui.required', { field: t('common.password') }) }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'users.updated' : 'users.created') })
      reload()
    },
  })
  const identityLocked = editing?.identityEditable === false

  const createButton = (
    <Button
      disabled={!canCreate}
      title={canCreate ? undefined : t('experience.readOnly')}
      onClick={() => {
        setEditing(null)
        editor.create()
      }}
    >
      <Plus className="size-4" aria-hidden />
      {t('ui.createMember')}
    </Button>
  )

  const columns: Column<User>[] = [
    { key: 'name', header: t('users.colName'), role: 'title', cell: (user) => user.name },
    { key: 'email', header: t('users.colEmail'), cell: (user) => user.email, className: 'text-muted-foreground md:max-w-64 md:break-words' },
    {
      key: 'tenantRole',
      header: t('experience.orgRole'),
      cell: (user) => <Badge variant={user.tenantRole === 'member' ? 'outline' : 'tone'}>{t(roleLabelKeys[user.tenantRole])}</Badge>,
    },
    {
      key: 'roles',
      header: t('users.colRoles'),
      cell: (user) =>
        user.roles.length > 0 ? (
          <span className="flex flex-wrap justify-end gap-1 md:justify-start">
            {user.roles.map(({ role }) => <Badge key={role.id} variant="secondary">{role.name}</Badge>)}
          </span>
        ) : null,
    },
    {
      key: 'status',
      header: t('users.colStatus'),
      cell: (user) => <Badge variant={user.status ? 'success' : 'secondary'}>{t(user.status ? 'common.enabled' : 'common.disabled')}</Badge>,
    },
    {
      key: 'createdAt',
      header: t('common.createdAt'),
      cell: (user) => new Date(user.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US'),
      className: 'whitespace-nowrap text-muted-foreground md:max-xl:hidden',
    },
    {
      key: 'actions',
      header: t('common.operation'),
      role: 'actions',
      cell: (user) => (
        <RowActions
          detach
          name={user.name}
          canEdit={canEdit}
          canDelete={canDelete && user.tenantRole !== 'owner'}
          deleteLabel={t('experience.remove')}
          onEdit={() => {
            setEditing(user)
            editor.edit(user.id, {
              name: user.name,
              email: user.email,
              password: '',
              status: user.status,
              roleIds: user.roles.map(({ role }) => role.id),
              tenantRole: user.tenantRole === 'owner' ? undefined : user.tenantRole,
            })
          }}
          onDelete={() => setRemoving(user)}
        />
      ),
    },
  ]

  return (
    <PageShell>
      <PageHeader title={t('users.title')} description={t('users.subtitle')} actions={createButton} />

      <Card>
        <CardHeader>
          <SearchInput value={search} onChange={setSearch} label={t('users.searchPlaceholder')} />
        </CardHeader>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !users ? (
            <ListSkeleton />
          ) : users.length > 0 ? (
            <DataTable label={t('users.title')} columns={columns} rows={users} rowKey={(user) => user.id} busy={loading} />
          ) : query ? (
            <NoResults onClear={() => setSearch('')} />
          ) : (
            <StatePanel icon={Users} title={t('users.emptyTitle')} description={t('users.emptyDesc')} action={canCreate ? createButton : null} />
          )}
        </CardContent>
      </Card>

      <FormDialog
        {...editor.dialog}
        title={t(editor.id ? 'users.editTitle' : 'users.createTitle')}
        submitLabel={t(editor.id ? 'ui.saveChanges' : 'ui.createMember')}
      >
        <p className="rounded-xl bg-muted px-4 py-3 text-sm leading-[1.375rem] text-muted-foreground">
          {t(identityLocked ? 'ui.identityLocked' : 'experience.accountScope')}
        </p>
        <Field label={t('users.colName')} error={errors.name} required>
          {(control) => <Input {...control} disabled={identityLocked} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('users.colEmail')} error={errors.email} required>
          {(control) => <Input {...control} type="email" autoComplete="off" disabled={identityLocked} value={form.email} onChange={(e) => patch({ email: e.target.value })} />}
        </Field>
        {identityLocked ? null : (
          <>
            <Field label={t(editor.id ? 'common.optionalPassword' : 'common.password')} error={errors.password} required={!editor.id}>
              {(control) => <PasswordInput {...control} autoComplete="new-password" value={form.password} onChange={(e) => patch({ password: e.target.value })} />}
            </Field>
            <div className="flex items-start gap-3">
              <Checkbox id="user-status" className="mt-0.5" aria-describedby="user-status-hint" checked={form.status} onCheckedChange={(checked) => patch({ status: checked === true })} />
              <div className="space-y-1">
                <Label htmlFor="user-status" className="cursor-pointer">{t('common.enabled')}</Label>
                <p id="user-status-hint" className="text-[0.8125rem] leading-5 text-muted-foreground">{t('ui.enabledHint')}</p>
              </div>
            </div>
          </>
        )}
        {form.tenantRole ? (
          <Field label={t('experience.orgRole')}>
            {(control) => (
              <NativeSelect {...control} value={form.tenantRole} onChange={(e) => patch({ tenantRole: e.target.value as 'admin' | 'member' })}>
                <option value="member">{t(roleLabelKeys.member)}</option>
                <option value="admin">{t(roleLabelKeys.admin)}</option>
              </NativeSelect>
            )}
          </Field>
        ) : null}
        <fieldset className="app-form-field">
          <legend className="mb-2 text-sm font-medium">{t('users.assignRoles')}</legend>
          {roles.data && roles.data.length > 0 ? (
            <div className="app-picker-grid">
              {roles.data.map((role) => (
                <label key={role.id} className="app-picker-item">
                  <Checkbox
                    checked={form.roleIds.includes(role.id)}
                    onCheckedChange={(checked) =>
                      patch({ roleIds: checked === true ? [...form.roleIds, role.id] : form.roleIds.filter((id) => id !== role.id) })
                    }
                  />
                  <span className="min-w-0 break-words">{role.name}</span>
                </label>
              ))}
            </div>
          ) : (
            <p className="rounded-xl bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
              {t(roles.failed ? 'ui.loadFailTitle' : roles.data ? 'users.noRoles' : 'common.loading')}
            </p>
          )}
        </fieldset>
      </FormDialog>

      <ConfirmDialog
        confirmation={removing && {
          title: t('experience.remove'),
          description: t('users.deleteConfirm', { name: removing.name }),
          action: t('experience.remove'),
          busyAction: t('ui.removing'),
        }}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          await requestJson(`/api/users/${removing?.id}`, { method: 'DELETE' })
          toast({ title: t('users.deleted') })
          reload()
        }}
      />
    </PageShell>
  )
}
