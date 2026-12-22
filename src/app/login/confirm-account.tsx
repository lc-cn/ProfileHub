'use client'

import { useState, type FormEvent } from 'react'
import { getCsrfToken } from 'next-auth/react'
import { startAuthentication } from '@simplewebauthn/browser'
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/types'
import { ArrowLeft, Fingerprint } from 'lucide-react'
import { AccountAvatar, AccountText } from '@/components/accounts/account-list'
import { Field, PasswordInput } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { GithubButton } from '@/components/oauth/github-button'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useI18n } from '@/i18n/context'
import type { ConfirmableAccount, ConfirmMethod } from '@/lib/account-confirm'
import type { LoginApplication } from '@/lib/oauth2/login-application'
import { requestJson, RequestError } from '@/lib/request-json'

/** 验证所选账号的本人，不用再填邮箱。一次只显示一种验证方式，其他方式可切换 */
export function ConfirmAccount({ application, account, callbackUrl, onBack, onUseFullSignIn }: {
  application: LoginApplication | null
  account: ConfirmableAccount
  callbackUrl: string
  onBack: () => void
  onUseFullSignIn: () => void
}) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [method, setMethod] = useState<ConfirmMethod | undefined>(account.methods[0])
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function confirm(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const base = { csrfToken: await getCsrfToken(), accountId: account.id }
      let proof: object = method === 'password' ? { password: value } : { code: value.trim() }
      if (method === 'passkey') {
        const { options, challengeId } = await requestJson<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }>(
          '/api/auth/accounts/confirm/passkey-options',
          { method: 'POST', body: base }
        )
        const credential = (await startAuthentication({ optionsJSON: options })) as AuthenticationResponseJSON
        proof = { passkey: { challengeId, credential } }
      }
      await requestJson('/api/auth/accounts/confirm', { method: 'POST', body: { ...base, kind: method, ...proof } })
      window.location.assign(callbackUrl)
      return
    } catch (failure) {
      setError(method === 'passkey' && !(failure instanceof RequestError) ? t('ui.passkeyCancelled') : errorText(failure))
    }
    setBusy(false)
  }

  function choose(next: ConfirmMethod) {
    setMethod(next)
    setValue('')
    setError('')
  }

  const others = account.methods.filter((m) => m !== method)
  return (
    <AuthFrame application={application} title={t('confirmAccount.title')} description={t('confirmAccount.description')}>
      <div className="app-form-stack">
        <Button type="button" variant="ghost" size="sm" className="-mt-2 self-start text-muted-foreground" disabled={busy} onClick={onBack}>
          <ArrowLeft className="size-4" aria-hidden />
          {t('accounts.backToChoose')}
        </Button>
        <div className="flex min-h-14 items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2.5">
          <AccountAvatar name={account.name || account.email} />
          <AccountText name={account.name} email={account.email} />
        </div>
        <FormAlert>{error}</FormAlert>
        {method === 'github' ? (
          <GithubButton
            className="w-full"
            label={t('confirmAccount.github')}
            request={{ intent: 'confirm', accountId: account.id, callbackUrl }}
            onError={setError}
          />
        ) : method ? (
          <form key={method} onSubmit={confirm} className="app-form-stack">
            {method === 'password' ? (
              <>
                {/* 让密码管理器填入这个账号的密码 */}
                <input type="email" name="email" autoComplete="username" value={account.email} readOnly hidden />
                <Field label={t('common.password')}>
                  {(control) => (
                    <PasswordInput {...control} autoFocus autoComplete="current-password" required value={value} onChange={(e) => setValue(e.target.value)} />
                  )}
                </Field>
              </>
            ) : method === 'totp' ? (
              <Field label={t('mfa.totpLabel')}>
                {(control) => (
                  <Input
                    {...control}
                    autoFocus
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    className="text-center font-mono text-xl tracking-[0.4em] md:text-xl"
                    value={value}
                    onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
                  />
                )}
              </Field>
            ) : method === 'backup' ? (
              <Field label={t('mfa.backupLabel')} hint={t('mfa.backupPlaceholder')}>
                {(control) => (
                  <Input
                    {...control}
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    className="font-mono"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                )}
              </Field>
            ) : null}
            <Button type="submit" className="w-full" loading={busy}>
              {method === 'passkey' && !busy ? <Fingerprint className="size-4" aria-hidden /> : null}
              {t(method === 'passkey' ? (busy ? 'login.passkeyBusy' : 'confirmAccount.passkey') : 'confirmAccount.submit')}
            </Button>
          </form>
        ) : null}
        <section className="space-y-2 border-t border-border pt-5">
          <h2 className="text-sm font-medium text-muted-foreground">{t('ui.otherMethods')}</h2>
          {others.map((m) => (
            <Button key={m} type="button" variant="outline" className="w-full" disabled={busy} onClick={() => choose(m)}>
              {t(`confirmAccount.${m}`)}
            </Button>
          ))}
          <Button type="button" variant="ghost" className="w-full text-muted-foreground" disabled={busy} onClick={onUseFullSignIn}>
            {t('confirmAccount.fullSignIn')}
          </Button>
        </section>
      </div>
    </AuthFrame>
  )
}
