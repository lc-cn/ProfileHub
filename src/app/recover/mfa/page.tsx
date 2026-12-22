'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { getCsrfToken } from 'next-auth/react'
import { Field, PasswordInput } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

export default function RecoverMfaPage() {
  const { t } = useI18n()
  const errorText = useErrorText()
  const { toast } = useToast()
  const router = useRouter()
  const token = useSearchParams().get('token') ?? ''

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  async function post(path: string, body: object, onDone: (data: { message?: string; availableAt?: string }) => void) {
    if (busy) return
    setBusy(true)
    setError('')
    setSent('')
    try {
      const csrfToken = await getCsrfToken()
      const data = await requestJson<{ message?: string; availableAt?: string }>(path, { method: 'POST', body: { ...body, csrfToken } })
      onDone(data)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const back = (
    <p className="text-center text-sm">
      <Link href="/login" className="text-muted-foreground underline underline-offset-4 hover:text-foreground">{t('ui.backToLogin')}</Link>
    </p>
  )

  if (token) {
    return (
      <AuthFrame title={t('recover.title')} description={t('recover.warning')}>
        <div className="app-form-stack">
          <FormAlert>{error}</FormAlert>
          <Button
            variant="destructive"
            className="h-auto min-h-11 w-full whitespace-normal py-2"
            loading={busy}
            onClick={() =>
              void post('/api/auth/mfa/recovery/confirm', { token }, (data) => {
                toast({ title: data.message ?? t('recover.done') })
                router.replace('/login')
              })
            }
          >
            {t('recover.confirm')}
          </Button>
          {back}
        </div>
      </AuthFrame>
    )
  }

  return (
    <AuthFrame title={t('recover.title')} description={t('recover.requestIntro')}>
      <form
        className="app-form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          void post('/api/auth/mfa/recovery/request', { email: email.trim(), password }, (data) =>
            setSent(t(data.availableAt ? 'mfa.recoveryWaiting' : 'mfa.recoveryRequested'))
          )
        }}
      >
        <FormAlert>{error}</FormAlert>
        {sent ? <p role="status" className="rounded-xl bg-success-soft px-4 py-3 text-sm leading-[1.375rem] text-success">{sent}</p> : null}
        <Field label={t('login.email')}>
          {(control) => <Input {...control} type="email" autoComplete="username" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label={t('common.password')}>
          {(control) => <PasswordInput {...control} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <Button type="submit" className="w-full" loading={busy}>{t('mfa.requestRecovery')}</Button>
        {back}
      </form>
    </AuthFrame>
  )
}
