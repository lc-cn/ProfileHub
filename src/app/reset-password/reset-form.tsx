'use client'

import { useState } from 'react'
import Link from 'next/link'
import { getCsrfToken } from 'next-auth/react'
import { Field, PasswordInput } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

const loginHref = (callbackUrl?: string | null) =>
  callbackUrl ? `/login?callbackUrl=${encodeURIComponent(callbackUrl)}` : '/login'

export function ResetStart({ enabled, callbackUrl }: { enabled: boolean; callbackUrl?: string }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [email, setEmail] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await requestJson('/api/auth/password-reset/start', {
        method: 'POST',
        body: { email, callbackUrl, csrfToken: await getCsrfToken() },
      })
      setSentTo(email.trim())
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const back = (
    <p className="text-center text-sm">
      <Link href={loginHref(callbackUrl)} className="text-muted-foreground underline underline-offset-4 hover:text-foreground">{t('ui.backToLogin')}</Link>
    </p>
  )

  if (sentTo) {
    return (
      <AuthFrame title={t('register.sentTitle')}>
        <div className="app-form-stack">
          <p role="status" className="break-words text-sm leading-[1.375rem]">{t('resetPassword.sent', { email: sentTo })}</p>
          <Button variant="outline" className="w-full" onClick={() => setSentTo('')}>{t('register.changeEmail')}</Button>
          {back}
        </div>
      </AuthFrame>
    )
  }

  return (
    <AuthFrame title={t('resetPassword.title')} description={t(enabled ? 'resetPassword.intro' : 'resetPassword.closed')}>
      <div className="app-form-stack">
        {enabled ? (
          <form onSubmit={submit} className="app-form-stack">
            <FormAlert>{error}</FormAlert>
            <Field label={t('login.email')}>
              {(control) => (
                <Input {...control} type="email" inputMode="email" autoComplete="username" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value)} />
              )}
            </Field>
            <Button type="submit" className="w-full" loading={busy}>{t(busy ? 'register.sending' : 'resetPassword.send')}</Button>
          </form>
        ) : null}
        {back}
      </div>
    </AuthFrame>
  )
}

export function ResetFinish({ token, email, mfaRequired }: { token: string; email: string | null; mfaRequired: boolean }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ callbackUrl: string | null }>()

  if (done) {
    return (
      <AuthFrame title={t('resetPassword.doneTitle')} description={t('resetPassword.done')}>
        <Button asChild className="w-full"><Link href={loginHref(done.callbackUrl)}>{t('login.signIn')}</Link></Button>
      </AuthFrame>
    )
  }
  if (!email) {
    return (
      <AuthFrame title={t('register.expiredTitle')} description={t('resetPassword.expired')}>
        <Button asChild className="w-full"><Link href="/reset-password">{t('resetPassword.again')}</Link></Button>
      </AuthFrame>
    )
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      setDone(await requestJson<{ callbackUrl: string | null }>('/api/auth/password-reset/complete', {
        method: 'POST',
        body: { token, password, code: mfaRequired ? code : undefined, csrfToken: await getCsrfToken() },
      }))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthFrame title={t('resetPassword.finishTitle')} description={t('resetPassword.finishIntro', { email })}>
      <form onSubmit={submit} className="app-form-stack">
        <FormAlert>{error}</FormAlert>
        {/* 让密码管理器更新正确邮箱下的密码 */}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <Field label={t('resetPassword.password')} hint={t('register.passwordHint')}>
          {(control) => <PasswordInput {...control} autoComplete="new-password" required minLength={8} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {mfaRequired ? (
          <Field label={t('resetPassword.code')} hint={t('resetPassword.codeHint')}>
            {(control) => <Input {...control} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} required maxLength={64} value={code} onChange={(e) => setCode(e.target.value)} />}
          </Field>
        ) : null}
        <Button type="submit" className="w-full" loading={busy}>{t(busy ? 'experience.saving' : 'resetPassword.submit')}</Button>
      </form>
    </AuthFrame>
  )
}
