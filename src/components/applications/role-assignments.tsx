'use client'

import { useState } from 'react'
import { UserPlus, Users } from 'lucide-react'
import { BulkBar, BulkConfirmDialog, type BulkItem } from '@/components/common/bulk-actions'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { Pagination } from '@/components/common/list-toolbar'
import { expiryMissing, expiryValue, ExpiryField, HeldRoles, type ExpiryChoice } from '@/components/common/role-expiry'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { useErrorText } from '@/hooks/use-error-text'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useSelection } from '@/hooks/use-selection'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

type RoleOption = { id: string; name: string; code: string }
type Assignment = {
  user: { id: string; name: string; email: string; status: boolean }
  /** 不是本组织成员；邮箱只显示一部分 */
  external: boolean
  roles: (RoleOption & { expiresAt: string | null })[]
}

/** 一次最多分配的人数；接口按失败次数限流，见 assignments 路由 */
const MAX_PEOPLE = 50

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
  const [bulk, setBulk] = useState<BulkItem[] | null>(null)
  const items = data?.items ?? []
  const selection = useSelection(items.map((item) => item.user.id), `${page}\n${query}`)
  const revokeAll = (userId?: string) => requestJson(`${endpoint}/${userId}`, { method: 'PUT', body: { roleIds: [] } })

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
    { key: 'roles', header: t('assignments.colRoles'), cell: (item) => <span><HeldRoles roles={item.roles} /></span> },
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
    <>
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
            <DataTable label={t('assignments.title')} columns={columns} rows={data.items} rowKey={(item) => item.user.id} rowName={(item) => item.user.name} busy={loading} selection={canAssign ? selection : undefined} />
          ) : query ? (
            <NoResults onClear={() => setSearch('')} />
          ) : (
            <StatePanel icon={Users} title={t('assignments.emptyTitle')} description={t('assignments.emptyDesc')} action={assignButton} />
          )}
          {data ? <Pagination page={page} pageCount={Math.ceil(data.total / data.pageSize)} onChange={setPage} /> : null}
        </CardContent>

        <BulkConfirmDialog
          items={bulk}
          title={t('assignments.revokeMany', { count: bulk?.length ?? 0 })}
          description={t(defaultRoleName ? 'assignments.revokeManyToDefault' : 'assignments.revokeManyConfirm', { role: defaultRoleName ?? '' })}
          action={t('assignments.revoke')}
          onRun={async ({ id }) => {
            await revokeAll(id)
          }}
          onFinish={(failedIds, done) => {
            selection.set(failedIds)
            if (done === 0) return
            if (done === items.length && page > 1) setPage(page - 1)
            changed(t('assignments.revokedMany', { count: done }))
          }}
          onClose={() => setBulk(null)}
        />
        {editing ? (
          <AssignDialog
            endpoint={endpoint}
            system={system}
            roles={roles}
            current={editing === 'new' ? null : editing}
            onClose={() => setEditing(null)}
            onSaved={(count) => changed(count > 1 ? t('assignments.addedMany', { count }) : t('console.rolesSaved'))}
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
            await revokeAll(revoking?.user.id)
            // 收回本页最后一人后，当前页可能已不存在
            if (data?.items.length === 1 && page > 1) setPage(page - 1)
            changed(t('assignments.revoked'))
          }}
        />
      </Card>
      <BulkBar selection={selection}>
        <Button variant="destructive" onClick={() => setBulk(items.filter((item) => selection.has(item.user.id)).map(({ user }) => ({ id: user.id, name: user.name })))}>
          {t('assignments.revoke')}
        </Button>
      </BulkBar>
    </>
  )
}

/** current 为空表示按邮箱分配，可以一次填多人；已有的角色会保留 */
function AssignDialog({ endpoint, system, roles, current, onClose, onSaved }: {
  endpoint: string
  system: boolean
  roles: RoleOption[]
  current: Assignment | null
  onClose: () => void
  onSaved: (count: number) => void
}) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [emails, setEmails] = useState('')
  const [roleIds, setRoleIds] = useState(() => current?.roles.map((role) => role.id) ?? [])
  const [expiry, setExpiry] = useState<ExpiryChoice>({ mode: current ? 'keep' : 'never', date: '' })
  const [errors, setErrors] = useState<{ email?: string; date?: string }>({})
  const [error, setError] = useState('')
  const [failures, setFailures] = useState<{ email: string; reason: string }[]>([])
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  /** 逐人分配；失败的留在输入框里，改好后可以直接重试 */
  async function addPeople(people: string[], expiresAt: string | null | undefined) {
    const failed: typeof failures = []
    for (const [index, email] of people.entries()) {
      setProgress({ done: index, total: people.length })
      try {
        await requestJson(endpoint, { method: 'POST', body: { email, roleIds, expiresAt } })
      } catch (failure) {
        failed.push({ email, reason: errorText(failure) })
      }
    }
    const done = people.length - failed.length
    setFailures(failed)
    setEmails(failed.map(({ email }) => email).join('\n'))
    if (done > 0) onSaved(done)
    if (failed.length === 0) onClose()
  }

  async function submit() {
    const people = [...new Set(emails.split(/[\s,;，；、]+/).filter(Boolean))]
    const invalid = people.find((email) => !/^[^\s@]+@[^\s@]+$/.test(email))
    const problems = {
      ...(current ? {} : people.length === 0 ? { email: t('console.inviteEmailInvalid') }
        : invalid ? { email: t('assignments.emailInvalid', { email: invalid }) }
        : people.length > MAX_PEOPLE ? { email: t('assignments.tooMany', { max: MAX_PEOPLE }) } : {}),
      ...(expiryMissing(expiry) ? { date: t('expiry.dateInvalid') } : {}),
    }
    setErrors(problems)
    if (Object.keys(problems).length > 0) return
    const expiresAt = expiryValue(expiry)
    setProgress({ done: 0, total: people.length })
    setError('')
    setFailures([])
    try {
      if (current) {
        await requestJson(`${endpoint}/${current.user.id}`, {
          method: 'PUT',
          body: { roleIds, expiresAt, previousRoleIds: current.roles.map((role) => role.id) },
        })
        onSaved(1)
        onClose()
      } else {
        await addPeople(people, expiresAt)
      }
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setProgress(null)
    }
  }

  return (
    <FormDialog
      open
      title={current ? t('console.assignRolesTo', { name: current.user.name }) : t('assignments.add')}
      submitLabel={current ? t('ui.saveChanges') : t('assignments.add')}
      saving={progress !== null}
      savingLabel={progress && progress.total > 1 ? t('console.bulkProgress', progress) : undefined}
      error={error}
      errors={errors}
      canSubmit={roleIds.length > 0}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {system ? <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem]">{t('assignments.consoleWarning')}</p> : null}
      {failures.length > 0 ? (
        <div role="alert" className="space-y-1 rounded-xl bg-danger-soft px-4 py-3 text-sm leading-[1.375rem]">
          <p className="font-medium text-danger">{t('console.bulkFailed', { count: failures.length })}</p>
          <ul className="max-h-40 space-y-1 overflow-y-auto">
            {failures.map((item) => <li key={item.email} className="break-words"><span className="break-all font-medium">{item.email}</span><span className="block">{item.reason}</span></li>)}
          </ul>
        </div>
      ) : null}
      {current ? null : (
        <Field label={t('assignments.colEmail')} hint={t(system ? 'assignments.emailHintSystem' : 'assignments.emailHint', { max: MAX_PEOPLE })} error={errors.email} required>
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={emails}
              onChange={(e) => {
                setEmails(e.target.value)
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
      <ExpiryField value={expiry} onChange={setExpiry} allowKeep={!!current} error={errors.date} />
    </FormDialog>
  )
}
