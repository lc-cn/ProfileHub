'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Field } from '@/components/common/field'
import { FormAlert, useFocusFirstInvalid } from '@/components/common/form-dialog'
import { DetailHeader } from '@/components/layout/detail-header'
import { PageShell } from '@/components/layout/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useI18n } from '@/i18n/context'
import type { ConnectPrefill } from '@/lib/oauth2/connect-link'
import { requestJson } from '@/lib/request-json'

/** 创建应用；从接入链接打开时，名称和下一步的接入参数都已填好 */
export function NewApplication({ prefill, nextQuery }: { prefill: ConnectPrefill | null; nextQuery: string }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const router = useRouter()
  const [name, setName] = useState(prefill?.name ?? '')
  const [code, setCode] = useState(prefill?.code ?? '')
  const [errors, setErrors] = useState<{ name?: string; code?: string }>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const formRef = useFocusFirstInvalid(errors)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    const found = {
      ...(name.trim() ? {} : { name: t('ui.required', { field: t('applications.colName') }) }),
      ...(code.trim() ? {} : { code: t('ui.required', { field: t('applications.colCode') }) }),
    }
    setErrors(found)
    setError('')
    if (Object.keys(found).length > 0) return
    setBusy(true)
    try {
      const app = await requestJson<{ id: string }>('/api/applications', { method: 'POST', body: { name, code } })
      router.replace(`/applications/${app.id}/idp${nextQuery ? `?${nextQuery}` : ''}`)
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <PageShell>
      <DetailHeader listHref="/applications" listLabel={t('applications.title')} title={t('ui.createApp')} />
      <form ref={formRef} noValidate onSubmit={submit} className="soft-card app-form-stack max-w-3xl p-4 sm:p-6">
        {prefill ? <p className="rounded-xl bg-tone-soft px-4 py-3 text-sm leading-[1.375rem]">{t('connect.fromLink')}</p> : null}
        <FormAlert>{error}</FormAlert>
        <Field label={t('applications.colName')} error={errors.name} required>
          {(control) => <Input {...control} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={t('applications.colCode')} hint={t('console.appCodeHint')} error={errors.code} required>
          {(control) => <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} placeholder={t('applications.codePlaceholder')} value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
        {prefill?.redirectLines ? (
          <div className="app-form-field">
            <p className="text-sm font-medium">{t('connect.willReturnTo')}</p>
            <p className="whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-xs">{prefill.redirectLines}</p>
            <p className="text-[0.8125rem] leading-5 text-muted-foreground">{t('connect.checkHost')}</p>
          </div>
        ) : null}
        <Button type="submit" className="w-full sm:w-auto sm:self-start" loading={busy}>{t('connect.createAndContinue')}</Button>
      </form>
    </PageShell>
  )
}
