'use client'

import { useState } from 'react'
import Link from 'next/link'
import { getCsrfToken } from 'next-auth/react'
import { Field, PasswordInput } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { GithubButton } from '@/components/oauth/github-button'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useI18n } from '@/i18n/context'
import { localCallbackUrl } from '@/lib/local-callback-url'
import type { LoginApplication } from '@/lib/oauth2/login-application'
import { requestJson } from '@/lib/request-json'

export function RegisterStart({ emailEnabled, githubEnabled, callbackUrl, application }: {
  emailEnabled: boolean
  githubEnabled: boolean
  callbackUrl?: string
  application: LoginApplication | null
}) {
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
      await requestJson('/api/auth/register/start', {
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

  if (sentTo) {
    return (
      <AuthFrame application={application} title={t('register.sentTitle')}>
        <p role="status" className="break-words text-sm leading-[1.375rem]">{t('register.sent', { email: sentTo })}</p>
        <p className="mt-3 text-sm leading-[1.375rem] text-muted-foreground">{application ? t('register.sameBrowser', { app: application.name }) : t('register.sentExisting')}</p>
        <Button variant="outline" className="mt-6 w-full" onClick={() => setSentTo('')}>{t('register.changeEmail')}</Button>
        <div className="mt-5"><LoginLink callbackUrl={callbackUrl} /></div>
      </AuthFrame>
    )
  }

  return (
    <AuthFrame application={application} title={t('register.title')} description={emailEnabled ? t(application ? 'register.introForApp' : 'register.intro', { app: application?.name ?? '' }) : undefined}>
      <div className="app-form-stack">
        <FormAlert>{error}</FormAlert>
        {emailEnabled ? (
          <form onSubmit={submit} className="app-form-stack">
            <Field label={t('login.email')}>
              {(control) => (
                <Input {...control} type="email" inputMode="email" autoComplete="email" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value)} />
              )}
            </Field>
            <Button type="submit" className="w-full" loading={busy}>{t(busy ? 'register.sending' : 'register.send')}</Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">{t('register.closed')}</p>
        )}
        {githubEnabled ? (
          <GithubButton className="w-full" label={t('register.github')} request={{ intent: 'login', callbackUrl }} disabled={busy} onError={setError} />
        ) : null}
        <LoginLink callbackUrl={callbackUrl} />
      </div>
    </AuthFrame>
  )
}

function LoginLink({ callbackUrl }: { callbackUrl?: string }) {
  const { t } = useI18n()
  return (
    <p className="text-center text-sm text-muted-foreground">
      {t('register.haveAccount')}{' '}
      <Link href={callbackUrl ? `/login?callbackUrl=${encodeURIComponent(callbackUrl)}` : '/login'} className="text-foreground underline underline-offset-4">
        {t('login.signIn')}
      </Link>
    </p>
  )
}

export function RegisterFinish({ token, email, application }: { token: string; email: string | null; application: LoginApplication | null }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!email) {
    return (
      <AuthFrame title={t('register.expiredTitle')} description={t('register.expired')}>
        <Button asChild className="w-full"><Link href="/register">{t('register.again')}</Link></Button>
      </AuthFrame>
    )
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const { callbackUrl } = await requestJson<{ callbackUrl: string }>('/api/auth/register/complete', {
        method: 'POST',
        body: { token, name, password, csrfToken: await getCsrfToken() },
      })
      window.location.replace(localCallbackUrl(callbackUrl, window.location.origin))
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <AuthFrame application={application} title={t('register.finishTitle')} description={t('register.finishIntro', { email })}>
      <form onSubmit={submit} className="app-form-stack">
        <FormAlert>{error}</FormAlert>
        {/* 让密码管理器把新密码存到正确的邮箱下 */}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <Field label={t('register.name')}>
          {(control) => <Input {...control} autoComplete="name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={t('register.password')} hint={t('register.passwordHint')}>
          {(control) => <PasswordInput {...control} autoComplete="new-password" required minLength={8} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <Button type="submit" className="w-full" loading={busy}>{t(busy ? 'register.submitting' : application ? 'register.submitForApp' : 'register.submit')}</Button>
      </form>
    </AuthFrame>
  )
}
