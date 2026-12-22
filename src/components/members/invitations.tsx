'use client'

import { useEffect, useState } from 'react'
import { Mail } from 'lucide-react'
import { CopyButton } from '@/components/common/copy-button'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { ListToolbar, Pagination } from '@/components/common/list-toolbar'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useListView } from '@/hooks/use-list-view'
import { useResource } from '@/hooks/use-resource'
import { useManagementAccess } from '@/components/tenant/management-access'
import { useI18n } from '@/i18n/context'
import type { ListConfig } from '@/lib/list-view'
import { requestJson } from '@/lib/request-json'

type Invitation = { id: string; emailConstraint: string | null; consumedAt: string | null; expiresAt: string; createdAt: string }

const stateOf = (item: Invitation) => (item.consumedAt ? 'accepted' : new Date(item.expiresAt).getTime() <= Date.now() ? 'expired' : 'pending')
const listConfig: ListConfig<Invitation> = {
  search: (item) => [item.emailConstraint],
  filters: { status: (item, value) => stateOf(item) === value },
  sorts: { createdAt: (item) => item.createdAt, expiresAt: (item) => item.expiresAt },
  defaultSort: '-createdAt',
}
const stateLabel = { pending: 'console.invitePending', accepted: 'console.inviteAccepted', expired: 'console.inviteExpired' }
const stateVariant = { pending: 'warning', accepted: 'success', expired: 'secondary' } as const

export function InvitationList() {
  const { t, locale } = useI18n()
  const tenantId = useManagementAccess().session?.currentTenantId
  const { data, loading, failed, reload } = useResource<{ invitations: Invitation[] }>(tenantId ? `/api/tenants/${tenantId}/invitations` : null)
  const { rows, ...view } = useListView(data?.invitations ?? null, listConfig)
  const date = (value: string) => {
    const at = new Date(value)
    const tag = locale === 'zh' ? 'zh-CN' : 'en-US'
    return <time dateTime={value} title={at.toLocaleString(tag)}>{at.toLocaleDateString(tag)}</time>
  }

  const columns: Column<Invitation>[] = [
    { key: 'email', header: t('console.inviteEmail'), role: 'title', cell: (item) => item.emailConstraint ?? t('console.inviteAnyEmail') },
    { key: 'status', header: t('common.status'), cell: (item) => <Badge variant={stateVariant[stateOf(item)]}>{t(stateLabel[stateOf(item)])}</Badge> },
    { key: 'createdAt', header: t('common.createdAt'), sortable: true, cell: (item) => date(item.createdAt), className: 'text-muted-foreground' },
    { key: 'expiresAt', header: t('console.expiresAt'), sortable: true, cell: (item) => date(item.expiresAt), className: 'text-muted-foreground' },
  ]

  return (
    <Card>
      <CardHeader>
        <ListToolbar
          view={view}
          ready={data !== null}
          searchLabel={t('console.inviteSearch')}
          filters={[{
            key: 'status',
            label: t('common.status'),
            options: [{ value: '', label: t('console.allStatus') }, ...(['pending', 'accepted', 'expired'] as const).map((state) => ({ value: state, label: t(stateLabel[state]) }))],
          }]}
          sortOptions={[{ value: '-createdAt', label: t('console.newest') }, { value: 'createdAt', label: t('console.oldest') }, { value: 'expiresAt', label: t('console.expiresAt') }]}
        />
      </CardHeader>
      <CardContent>
        {failed ? (
          <LoadFailed onRetry={reload} />
        ) : !data ? (
          <ListSkeleton rows={3} />
        ) : rows.length > 0 ? (
          <DataTable label={t('console.tabInvitations')} columns={columns} rows={rows} rowKey={(item) => item.id} sort={{ value: view.sort, onToggle: view.toggleSort }} busy={loading} />
        ) : view.narrowed ? (
          <NoResults onClear={view.clear} />
        ) : (
          <StatePanel icon={Mail} title={t('console.inviteEmptyTitle')} description={t('console.inviteDesc')} />
        )}
        <Pagination page={view.page} pageCount={view.pageCount} onChange={view.setPage} />
      </CardContent>
    </Card>
  )
}

/** 填写邮箱后在同一个弹窗里给出邀请码，邀请码只显示这一次 */
export function InviteDialog({ onClose }: { onClose: (created: boolean) => void }) {
  const { t, locale } = useI18n()
  const errorText = useErrorText()
  const tenantId = useManagementAccess().session?.currentTenantId
  const [email, setEmail] = useState('')
  const [fieldErrors, setFieldErrors] = useState<{ email?: string }>({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [issued, setIssued] = useState<{ token: string; expiresAt: string } | null>(null)

  useEffect(() => {
    if (!issued) return
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [issued])

  async function submit() {
    const value = email.trim()
    if (!/^[^\s@]+@[^\s@]+$/.test(value)) {
      setFieldErrors({ email: t('console.inviteEmailInvalid') })
      return
    }
    setSaving(true)
    setError('')
    try {
      setIssued(await requestJson(`/api/tenants/${tenantId}/invitations`, { method: 'POST', body: { email: value, expiresInDays: 7 } }))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  if (issued) {
    return (
      <Dialog open>
        <DialogContent aria-describedby={undefined} className="sm:max-w-xl [&>button]:hidden" onEscapeKeyDown={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>{t('console.inviteReady')}</DialogTitle></DialogHeader>
          <div className="app-dialog-body">
            <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem]">
              {t('console.inviteOnce', { email: email.trim(), date: new Date(issued.expiresAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US') })}
            </p>
            <div className="flex items-center gap-2">
              <Input aria-label={t('console.inviteCode')} readOnly className="font-mono" value={issued.token} onFocus={(e) => e.target.select()} />
              <CopyButton value={issued.token} label={t('console.copyInvite')} />
            </div>
          </div>
          <DialogFooter><Button onClick={() => onClose(true)}>{t('ui.savedCodes')}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <FormDialog open title={t('console.invite')} submitLabel={t('console.createInvite')} saving={saving} error={error} errors={fieldErrors} onClose={() => onClose(false)} onSubmit={() => void submit()}>
      <p className="rounded-xl bg-muted px-4 py-3 text-sm leading-[1.375rem] text-muted-foreground">{t('console.inviteDesc')}</p>
      <Field label={t('console.inviteEmail')} error={fieldErrors.email} required>
        {(control) => (
          <Input
            {...control}
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value)
              setFieldErrors({})
            }}
          />
        )}
      </Field>
    </FormDialog>
  )
}
