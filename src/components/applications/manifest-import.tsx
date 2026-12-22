'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FileUp } from 'lucide-react'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { useErrorText } from '@/hooks/use-error-text'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import type { ManifestChange, ManifestPlan } from '@/lib/permission-manifest'
import { requestJson, RequestError } from '@/lib/request-json'

const EXAMPLE = JSON.stringify({
  modules: [{ code: 'orders', name: '订单', permissions: [{ code: 'order:read', name: '查看订单' }, { code: 'order:refund', name: '退款' }] }],
  roles: [{ code: 'clerk', name: '店员', permissions: ['order:read'] }],
}, null, 2)
const MAX_FILE_BYTES = 1024 * 1024

const badgeVariants = {
  module_added: 'success', module_updated: 'tone', permission_added: 'success', permission_updated: 'tone',
  permission_disabled: 'warning', permission_restored: 'success', role_added: 'success', role_updated: 'tone',
} as const

/** 导入权限清单：先看差异，确认后才生效 */
export function ManifestImport({ applicationId }: { applicationId: string }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const errorText = useErrorText()
  const router = useRouter()
  const access = useManagementAccess()
  const file = useRef<HTMLInputElement>(null)
  const [source, setSource] = useState('')
  const [preview, setPreview] = useState<{ manifest: unknown; plan: ManifestPlan } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const endpoint = `/api/applications/${applicationId}/manifest`
  const back = `/applications/${applicationId}/permissions`

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      setError(errorText(failure))
      // 现状变了，旧的差异已不能用
      if (failure instanceof RequestError && failure.code === 'manifest_changed') setPreview(null)
    } finally {
      setBusy(false)
    }
  }

  const compare = () => run(async () => {
    let manifest: unknown
    try {
      manifest = JSON.parse(source)
    } catch {
      setError(t('manifest.invalidJson'))
      return
    }
    setPreview({ manifest, plan: await requestJson<ManifestPlan>(endpoint, { method: 'POST', body: { manifest } }) })
  })

  const apply = () => run(async () => {
    if (!preview) return
    await requestJson(endpoint, { method: 'PUT', body: { manifest: preview.manifest, fingerprint: preview.plan.fingerprint } })
    toast({ title: t('manifest.applied') })
    router.push(back)
  })

  async function readFile(picked: File | undefined) {
    if (!picked) return
    setError('')
    if (picked.size > MAX_FILE_BYTES) setError(t('manifest.fileTooLarge'))
    else setSource(await picked.text())
  }

  if (!access.manager) {
    return <p role="alert" className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">{t('manifest.managersOnly')}</p>
  }
  if (preview) {
    return <Review plan={preview.plan} busy={busy} error={error} onBack={() => { setPreview(null); setError('') }} onApply={() => void apply()} />
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('manifest.import')}</CardTitle>
        <CardDescription>{t('manifest.intro')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            void compare()
          }}
        >
          <FormAlert>{error}</FormAlert>
          <Field label={t('manifest.source')} hint={t('manifest.sourceHint')} required>
            {(control) => (
              <Textarea {...control} rows={16} className="font-mono text-[0.8125rem]" autoCapitalize="none" spellCheck={false} placeholder={EXAMPLE} value={source} onChange={(e) => setSource(e.target.value)} />
            )}
          </Field>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            className="hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              void readFile(event.target.files?.[0])
              event.target.value = ''
            }}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" className="mr-auto" onClick={() => file.current?.click()}>
              <FileUp className="size-4" aria-hidden />
              {t('manifest.pickFile')}
            </Button>
            <Button asChild variant="ghost"><Link href={back}>{t('common.cancel')}</Link></Button>
            <Button type="submit" loading={busy} disabled={!source.trim()}>{t('manifest.compare')}</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

function Review({ plan, busy, error, onBack, onApply }: { plan: ManifestPlan; busy: boolean; error: string; onBack: () => void; onApply: () => void }) {
  const { t } = useI18n()
  const title = useRef<HTMLDivElement>(null)
  // 换到差异这一步后，把焦点移到标题，键盘和读屏用户从这里继续
  useEffect(() => title.current?.focus(), [])
  const list = (items: string[]) => items.join(t('assignments.separator'))

  function affected({ people, everyone }: { people: number; everyone: boolean }) {
    return t(everyone ? 'manifest.affectsEveryone' : 'manifest.affects', { count: people })
  }

  function impact(change: ManifestChange): ReactNode[] {
    switch (change.kind) {
      case 'module_added':
        return [t('manifest.impactModule')]
      case 'module_updated':
      case 'permission_updated':
        return [t('manifest.impactRename')]
      case 'permission_added':
        return [change.roles.length ? t('manifest.impactAddedTo', { roles: list(change.roles) }) : t('manifest.impactAdded')]
      case 'permission_disabled':
        return change.roles.length ? [t('manifest.usedBy', { roles: list(change.roles) }), affected(change), t('manifest.impactDisabled')] : [t('manifest.impactUnused')]
      case 'permission_restored':
        return change.roles.length ? [t('manifest.regainedBy', { roles: list(change.roles) }), affected(change)] : [t('manifest.impactAdded')]
      case 'role_added':
        return [change.permissions.length ? t('manifest.contains', { codes: change.permissions.join(', ') }) : t('manifest.containsNone'), t('manifest.impactRole')]
      case 'role_updated':
        return [
          change.added.length ? t('roleChanges.added', { codes: change.added.join(', ') }) : null,
          change.removed.length ? t('roleChanges.removed', { codes: change.removed.join(', ') }) : null,
          change.added.length || change.removed.length ? affected(change) : t('manifest.impactRename'),
        ].filter(Boolean)
    }
  }

  const columns: Column<ManifestChange>[] = [
    { key: 'kind', header: t('manifest.colChange'), role: 'title', cell: (change) => <Badge variant={badgeVariants[change.kind]}>{t(`manifest.${change.kind}`)}</Badge>, className: 'md:w-32' },
    {
      key: 'content',
      header: t('manifest.colContent'),
      cell: (change) => (
        <span className="block min-w-0">
          <span className="block break-words font-medium">{change.name}</span>
          <span className="block break-all font-mono text-xs text-muted-foreground">{change.code}</span>
          {'previousName' in change && change.previousName ? <span className="block text-xs text-muted-foreground">{t('roleChanges.renamedFrom', { name: change.previousName })}</span> : null}
        </span>
      ),
    },
    {
      key: 'impact',
      header: t('manifest.colImpact'),
      cell: (change) => <span className="min-w-0">{impact(change).map((line, index) => <span key={index} className="block break-words">{line}</span>)}</span>,
      className: 'text-[0.8125rem] leading-5 text-muted-foreground',
    },
  ]
  const untouched = [
    plan.untouched.permissions ? t('manifest.untouchedPermissions', { count: plan.untouched.permissions }) : null,
    plan.untouched.roles ? t('manifest.untouchedRoles', { count: plan.untouched.roles }) : null,
    t('manifest.untouchedAssignments'),
  ].filter(Boolean)

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle ref={title} tabIndex={-1} className="outline-none">{t('manifest.reviewTitle')}</CardTitle>
          <CardDescription>{t(plan.upToDate ? 'manifest.upToDate' : plan.changes.length ? 'manifest.reviewDesc' : 'manifest.nothingToChange', { count: plan.changes.length })}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormAlert>{error}</FormAlert>
          {plan.conflicts.length ? (
            <FormAlert>{plan.conflicts.map((conflict) => <span key={conflict.kind} className="block">{t(`manifest.conflict_${conflict.kind}`, { value: conflict.value })}</span>)}</FormAlert>
          ) : null}
          {plan.changes.length ? <DataTable label={t('manifest.reviewTitle')} columns={columns} rows={plan.changes} rowKey={(change) => `${change.kind} ${change.code}`} /> : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('manifest.keptTitle')}</CardTitle>
          <CardDescription>{t('manifest.keptDesc')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2 text-sm leading-[1.375rem]">
            {plan.kept.map((item) => (
              <li key={`${item.kind} ${item.code}`} className="break-words rounded-xl bg-muted px-4 py-3">
                <span className="font-medium">{item.name}</span>{' '}
                <span className="break-all font-mono text-xs text-muted-foreground">{item.code}</span>
                <span className="block text-muted-foreground">
                  {t(`manifest.kept_${item.kind}_${item.reason}`)}
                  {item.missing?.length ? t('manifest.keptMissing', { codes: item.missing.join(', ') }) : ''}
                </span>
              </li>
            ))}
            {untouched.map((line) => <li key={line} className="px-4 text-muted-foreground">{line}</li>)}
          </ul>
        </CardContent>
      </Card>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={onBack}>{t('manifest.edit')}</Button>
        <Button loading={busy} disabled={plan.upToDate || plan.conflicts.length > 0} onClick={onApply}>
          {t(plan.changes.length ? 'manifest.apply' : 'manifest.accept')}
        </Button>
      </div>
    </>
  )
}
