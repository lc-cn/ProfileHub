'use client'

import { useState } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DangerAction, DangerZone } from '@/components/common/danger-zone'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { SearchInput } from '@/components/common/search-input'
import { LoadFailed } from '@/components/common/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

type Transfer = { id: string; toUserId: string; status: string; expiresAt: string; recipientName: string; recipientEmail: string }
type Member = { userId: string; displayName: string; email: string; tenantRole: string }

function stateOf(request: Transfer) {
  if (request.status === 'completed') return 'transferDone'
  if (request.status === 'cancelled') return 'transferCancelled'
  return new Date(request.expiresAt).getTime() <= Date.now() ? 'inviteExpired' : 'transferPending'
}

/** 负责人移交：负责人发起，接收人确认后生效 */
export function OwnerTransfer({ tenantId, organizationName, userId, owner }: { tenantId: string; organizationName: string; userId: string; owner: boolean }) {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const { update } = useSession()
  const router = useRouter()
  const base = `/api/tenants/${tenantId}/owner-transfer`
  const { data, failed, reload } = useResource<{ requests: Transfer[] }>(base)
  const [choosing, setChoosing] = useState(false)
  const [accepting, setAccepting] = useState<Transfer | null>(null)
  const requests = data?.requests ?? []

  return (
    <>
      {failed ? <Card><LoadFailed onRetry={reload} /></Card> : requests.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('console.transferRequests')}</CardTitle>
            <CardDescription>{t('console.transferRequestsDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border">
              {requests.map((request) => {
                const state = stateOf(request)
                return (
                  <li key={request.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="break-words font-medium">{request.recipientName}</p>
                      <p className="break-all text-muted-foreground">{request.recipientEmail}</p>
                    </div>
                    <span className="text-[0.8125rem] text-muted-foreground">{t('console.expiresOn', { date: new Date(request.expiresAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US') })}</span>
                    <Badge variant={state === 'transferPending' ? 'warning' : state === 'transferDone' ? 'success' : 'secondary'}>{t(`console.${state}`)}</Badge>
                    {state === 'transferPending' && request.toUserId === userId ? <Button onClick={() => setAccepting(request)}>{t('console.transferAccept')}</Button> : null}
                  </li>
                )
              })}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {owner ? (
        <DangerZone>
          <DangerAction title={t('console.transfer')} description={t('console.transferDesc')} action={t('console.transfer')} onClick={() => setChoosing(true)} />
        </DangerZone>
      ) : null}

      {choosing ? (
        <TransferDialog
          endpoint={base}
          organizationName={organizationName}
          onClose={(created) => {
            setChoosing(false)
            if (!created) return
            toast({ title: t('console.transferCreated') })
            reload()
          }}
        />
      ) : null}
      <ConfirmDialog
        confirmation={accepting && {
          title: t('console.transferAccept'),
          description: t('console.transferAcceptConfirm', { name: organizationName }),
          action: t('console.transferAccept'),
          busyAction: t('experience.saving'),
          destructive: false,
        }}
        onClose={() => setAccepting(null)}
        onConfirm={async () => {
          await requestJson(`${base}/confirm`, { method: 'POST', body: { requestId: accepting?.id } })
          await update()
          toast({ title: t('console.transferAccepted') })
          router.refresh()
          reload()
        }}
      />
    </>
  )
}

function TransferDialog({ endpoint, organizationName, onClose }: { endpoint: string; organizationName: string; onClose: (created: boolean) => void }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [search, setSearch] = useState('')
  const query = useDebounced(search.trim())
  const members = useResource<{ items: Member[] }>(`/api/organizations/current/members?q=${encodeURIComponent(query)}`)
  const candidates = (members.data?.items ?? []).filter((member) => member.tenantRole !== 'owner')
  const [target, setTarget] = useState('')
  const [typed, setTyped] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const chosen = candidates.some((member) => member.userId === target)

  async function submit() {
    setSaving(true)
    setError('')
    try {
      await requestJson(endpoint, { method: 'POST', body: { toUserId: target, expiresInDays: 7 } })
      onClose(true)
    } catch (failure) {
      setError(errorText(failure))
      setSaving(false)
    }
  }

  return (
    <FormDialog
      open
      destructive
      title={t('console.transfer')}
      submitLabel={t('console.transferStart')}
      saving={saving}
      error={error}
      errors={{}}
      canSubmit={chosen && typed.trim() === organizationName.trim()}
      onClose={() => onClose(false)}
      onSubmit={() => void submit()}
    >
      <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem]">{t('console.transferPrepare')}</p>
      <p className="text-sm leading-[1.375rem] text-muted-foreground">{t('console.transferWarning')}</p>
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-2 text-sm font-medium">{t('console.transferTo')}</legend>
        <SearchInput value={search} onChange={setSearch} label={t('organizationsCurrent.members.searchPlaceholder')} />
        <div className="max-h-56 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-card">
          {candidates.map((member) => (
            <label key={member.userId} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted has-checked:bg-jade-soft">
              <input type="radio" name="transfer-to" className="size-4 shrink-0 accent-primary" checked={target === member.userId} onChange={() => setTarget(member.userId)} />
              <span className="min-w-0"><span className="block break-words font-medium">{member.displayName}</span><span className="block break-all text-muted-foreground">{member.email}</span></span>
            </label>
          ))}
          {candidates.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {t(members.failed ? 'ui.loadFailTitle' : !members.data ? 'common.loading' : query ? 'experience.noResults' : 'console.transferNoCandidate')}
            </p>
          ) : null}
        </div>
      </fieldset>
      <Field label={t('console.typeToConfirm', { name: organizationName })}>
        {(control) => <Input {...control} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />}
      </Field>
    </FormDialog>
  )
}
