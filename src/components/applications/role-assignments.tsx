'use client'

import { useState } from 'react'
import { UserPlus, Users } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { Pagination } from '@/components/common/list-toolbar'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

type RoleOption = { id: string; name: string; code: string }
type Assignment = {
  user: { id: string; name: string; email: string; status: boolean }
  /** 不是本组织成员；邮箱只显示一部分 */
  external: boolean
  roles: RoleOption[]
}

/** 单独分配过角色的人，包括组织外的账号 */
export function RoleAssignments({ applicationId, system, roles, defaultRoleName, canAssign, onChanged }: {
  applicationId: string
  system: boolean
  roles: RoleOption[]
  defaultRoleName?: string
  canAssign: boolean
  onChanged: () => void
}) {
  const { t } = useI18n()
  const { toast } = useToast()
  const endpoint = `/api/applications/${applicationId}/assignments`
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const query = useDebounced(search.trim())
  const { data, loading, failed, reload } = useResource<{ items: Assignment[]; total: number; page: number; pageSize: number }>(
    `${endpoint}?${new URLSearchParams({ page: String(page), search: query })}`
  )
  const [editing, setEditing] = useState<Assignment | 'new' | null>(null)
  const [revoking, setRevoking] = useState<Assignment | null>(null)

  function changed(message: string) {
    toast({ title: message })
    reload()
    onChanged()
  }

  const assignButton = canAssign ? (
    <Button variant="outline" onClick={() => setEditing('new')}>
      <UserPlus className="size-4" aria-hidden />
      {t('assignments.add')}
    </Button>
  ) : null

  const columns: Column<Assignment>[] = [
    {
      key: 'name',
      header: t('assignments.colPerson'),
      role: 'title',
      cell: ({ user, external }) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words">{user.name}</span>
          {external ? <Badge variant="secondary">{t('assignments.external')}</Badge> : null}
          {user.status ? null : <Badge variant="warning">{t('console.off')}</Badge>}
        </span>
      ),
    },
    { key: 'email', header: t('assignments.colEmail'), cell: ({ user }) => user.email, className: 'break-all text-muted-foreground' },
    { key: 'roles', header: t('assignments.colRoles'), cell: (item) => item.roles.map((role) => role.name).join(t('assignments.separator')) },
    ...(canAssign ? [{
      key: 'actions',
      header: t('common.operation'),
      role: 'actions' as const,
      cell: (item: Assignment) => (
        <RowActions
          name={item.user.name}
          canEdit
          canDelete
          deleteLabel={t('assignments.revoke')}
          onEdit={() => setEditing(item)}
          onDelete={() => setRevoking(item)}
        />
      ),
    }] : []),
  ]

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-x-4 pr-4 sm:pr-6">
        <CardHeader className="min-w-0 flex-1 basis-64">
          <CardTitle>{t('assignments.title')}</CardTitle>
          <CardDescription>
            {defaultRoleName ? t('assignments.descDefault', { name: defaultRoleName }) : t(system ? 'assignments.descSystem' : 'assignments.descNone')}
          </CardDescription>
        </CardHeader>
        {data && (data.total > 0 || query) && assignButton ? <div className="mb-4 ml-4 sm:mb-0 sm:ml-0 sm:mt-5">{assignButton}</div> : null}
      </div>
      <CardContent className="space-y-3">
        {data && (data.total > 0 || query) ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-72">
              <SearchInput
                value={search}
                onChange={(value) => {
                  setSearch(value)
                  setPage(1)
                }}
                label={t('assignments.search')}
              />
            </div>
            <p role="status" className="ml-auto text-[0.8125rem] tabular-nums text-muted-foreground">{t('ui.resultCount', { count: data.total })}</p>
          </div>
        ) : null}
        {failed ? (
          <LoadFailed onRetry={reload} />
        ) : !data ? (
          <ListSkeleton rows={3} />
        ) : data.items.length > 0 ? (
          <DataTable label={t('assignments.title')} columns={columns} rows={data.items} rowKey={(item) => item.user.id} busy={loading} />
        ) : query ? (
          <NoResults onClear={() => setSearch('')} />
        ) : (
          <StatePanel icon={Users} title={t('assignments.emptyTitle')} description={t('assignments.emptyDesc')} action={assignButton} />
        )}
        {data ? <Pagination page={page} pageCount={Math.ceil(data.total / data.pageSize)} onChange={setPage} /> : null}
      </CardContent>

      {editing ? (
        <AssignDialog
          endpoint={endpoint}
          system={system}
          roles={roles}
          current={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => changed(t('console.rolesSaved'))}
        />
      ) : null}
      <ConfirmDialog
        confirmation={revoking && {
          title: t('assignments.revoke'),
          description: t(defaultRoleName ? 'assignments.revokeToDefault' : 'assignments.revokeConfirm', { name: revoking.user.name, role: defaultRoleName ?? '' }),
          action: t('assignments.revoke'),
        }}
        onClose={() => setRevoking(null)}
        onConfirm={async () => {
          await requestJson(`${endpoint}/${revoking?.user.id}`, { method: 'PUT', body: { roleIds: [] } })
          // 收回本页最后一人后，当前页可能已不存在
          if (data?.items.length === 1 && page > 1) setPage(page - 1)
          changed(t('assignments.revoked'))
        }}
      />
    </Card>
  )
}

/** current 为空表示按邮箱给一个人分配；已有的角色会保留 */
function AssignDialog({ endpoint, system, roles, current, onClose, onSaved }: {
  endpoint: string
  system: boolean
  roles: RoleOption[]
  current: Assignment | null
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [email, setEmail] = useState('')
  const [roleIds, setRoleIds] = useState(() => current?.roles.map((role) => role.id) ?? [])
  const [errors, setErrors] = useState<{ email?: string }>({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function submit() {
    if (!current && !/^[^\s@]+@[^\s@]+$/.test(email.trim())) {
      setErrors({ email: t('console.inviteEmailInvalid') })
      return
    }
    setSaving(true)
    setError('')
    try {
      await (current
        ? requestJson(`${endpoint}/${current.user.id}`, { method: 'PUT', body: { roleIds } })
        : requestJson(endpoint, { method: 'POST', body: { email: email.trim(), roleIds } }))
      onSaved()
      onClose()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormDialog
      open
      title={current ? t('console.assignRolesTo', { name: current.user.name }) : t('assignments.add')}
      submitLabel={current ? t('ui.saveChanges') : t('assignments.add')}
      saving={saving}
      error={error}
      errors={errors}
      canSubmit={roleIds.length > 0}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {system ? <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem]">{t('assignments.consoleWarning')}</p> : null}
      {current ? null : (
        <Field label={t('assignments.colEmail')} hint={t(system ? 'assignments.emailHintSystem' : 'assignments.emailHint')} error={errors.email} required>
          {(control) => (
            <Input
              {...control}
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value)
                setErrors({})
              }}
            />
          )}
        </Field>
      )}
      <fieldset className="app-form-field">
        <legend className="mb-2 flex w-full items-baseline justify-between gap-3 text-sm font-medium">
          {t('assignments.colRoles')}
          <span className="text-[0.8125rem] font-normal text-muted-foreground" aria-live="polite">{t('console.rolesSelected', { count: roleIds.length })}</span>
        </legend>
        <div className="app-picker-grid">
          {roles.map((role) => (
            <label key={role.id} className="app-picker-item">
              <Checkbox
                checked={roleIds.includes(role.id)}
                onCheckedChange={(checked) => setRoleIds((prev) => (checked === true ? [...prev, role.id] : prev.filter((id) => id !== role.id)))}
              />
              <span className="min-w-0 break-words">
                <span className="block font-medium">{role.name}</span>
                <span className="block font-mono text-xs text-muted-foreground">{role.code}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </FormDialog>
  )
}
