'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { getCsrfToken, signIn } from 'next-auth/react'
import { startAuthentication } from '@simplewebauthn/browser'
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/types'
import { ArrowLeft, BookOpen, ChevronRight, Fingerprint, UserPlus } from 'lucide-react'
import { ConfirmAccount } from '@/app/login/confirm-account'
import { AccountList } from '@/components/accounts/account-list'
import { Field, PasswordInput } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { GithubButton } from '@/components/oauth/github-button'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAccounts } from '@/hooks/use-accounts'
import { useErrorText } from '@/hooks/use-error-text'
import { useI18n } from '@/i18n/context'
import { zh } from '@/i18n/messages/zh'
import type { ConfirmableAccount } from '@/lib/account-confirm'
import type { BrowserAccount } from '@/lib/browser-accounts'
import { localCallbackUrl } from '@/lib/local-callback-url'
import type { LoginApplication } from '@/lib/oauth2/login-application'
import { requestJson, RequestError } from '@/lib/request-json'

function urlErrorKey(code: string): string {
  if (code === 'CredentialsSignin') return 'login.errorCredentials'
  if (code === 'too_many_attempts') return 'login.errorTooMany'
  return code in zh.githubErrors ? `githubErrors.${code}` : 'login.errorGeneric'
}

export function LoginForm({ accounts, confirmable, githubEnabled, registerEnabled, resetEnabled, application }: {
  accounts: BrowserAccount[]
  /** 应用要求重新验证时可选的账号 */
  confirmable: ConfirmableAccount[]
  githubEnabled: boolean
  registerEnabled: boolean
  resetEnabled: boolean
  application: LoginApplication | null
}) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const searchParams = useSearchParams()
  const urlError = searchParams.get('error')
  const reauth = searchParams.get('reauth') === '1'
  const add = searchParams.get('add') === '1'
  // 重新验证时先选账号，再验证所选的那个；添加账号要的是另一个账号，不列出已登录的
  const canChoose = (reauth ? confirmable : accounts).length > 0 && !add
  const [choosing, setChoosing] = useState(canChoose && (reauth || !urlError))
  const [confirming, setConfirming] = useState<ConfirmableAccount>()
  const account = useAccounts()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  // undefined 表示还没提交过，此时显示地址里带回来的错误
  const [error, setError] = useState<string>()
  const shownError =
    error ?? (urlError ? t(urlErrorKey(urlError)) : '')

  async function signInWithPassword(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const res = await signIn('credentials', {
        email: email.trim(),
        password,
        callbackUrl: localCallbackUrl(searchParams.get('callbackUrl'), window.location.origin),
        redirect: false,
      })
      if (res?.error) {
        setError(t(res.code === 'too_many_attempts' ? 'login.errorTooMany' : githubEnabled ? 'login.errorCredentialsGithub' : 'login.errorCredentials'))
      } else if (res?.url) {
        window.location.href = res.url
        return
      }
    } catch {
      setError(t('ui.networkError'))
    }
    setBusy(false)
  }

  async function signInWithPasskey(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const csrfToken = await getCsrfToken()
      const { options, challengeId } = await requestJson<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }>(
        '/api/auth/passkey/login-options',
        { method: 'POST', body: { email: email.trim(), csrfToken } }
      )
      const credential = (await startAuthentication({ optionsJSON: options })) as AuthenticationResponseJSON
      const result = await requestJson<{ mfaPending?: boolean }>('/api/auth/passkey/login-verify', {
        method: 'POST',
        body: { csrfToken, challengeId, credential },
      })
      const callbackUrl = localCallbackUrl(searchParams.get('callbackUrl'), window.location.origin)
      window.location.href = result.mfaPending === true ? `/mfa?callbackUrl=${encodeURIComponent(callbackUrl)}` : callbackUrl
      return
    } catch (failure) {
      setError(failure instanceof RequestError ? errorText(failure) : t('ui.passkeyCancelled'))
    }
    setBusy(false)
  }

  const emailField = (
    <Field label={t('login.email')}>
      {(control) => (
        <Input
          {...control}
          type="email"
          inputMode="email"
          autoComplete="username"
          autoCapitalize="none"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      )}
    </Field>
  )

  if (confirming) {
    return (
      <ConfirmAccount
        application={application}
        account={confirming}
        callbackUrl={localCallbackUrl(searchParams.get('callbackUrl'), window.location.origin)}
        onBack={() => setConfirming(undefined)}
        onUseFullSignIn={() => {
          setEmail(confirming.email)
          setConfirming(undefined)
          setChoosing(false)
        }}
      />
    )
  }

  if (choosing) {
    return (
      <AuthFrame application={application} title={t(reauth ? 'confirmAccount.choose' : 'accounts.choose')} description={t(reauth ? 'confirmAccount.chooseDescription' : 'accounts.chooseDescription')}>
        <div className="space-y-4">
          <FormAlert>{account.error || (reauth ? shownError : '')}</FormAlert>
          <AccountList
            accounts={reauth ? confirmable : accounts}
            busy={account.busy}
            allowCurrent={reauth}
            hintedId={confirmable.find((a) => a.hinted)?.id}
            onSelect={({ id }) => {
              const chosen = confirmable.find((a) => a.id === id)
              if (chosen && !chosen.fresh) setConfirming(chosen)
              else void account.switchTo(id, localCallbackUrl(searchParams.get('callbackUrl'), window.location.origin))
            }}
          />
          <Button type="button" variant="outline" className="w-full" disabled={account.busy !== null} onClick={() => setChoosing(false)}>
            <UserPlus className="size-4" aria-hidden />
            {t('accounts.useAnother')}
          </Button>
          <Button type="button" variant="ghost" className="w-full text-muted-foreground" loading={account.busy === 'all'} disabled={account.busy !== null} onClick={() => void account.signOutAll()}>
            {t('accounts.signOutAll')}
          </Button>
        </div>
      </AuthFrame>
    )
  }

  return (
    <AuthFrame
      application={application}
      title={t(add ? 'accounts.add' : 'login.title')}
      description={t(reauth ? 'login.reauth' : add ? 'accounts.addDescription' : application ? 'login.withProfileHub' : 'nav.tagline', { app: application?.name ?? '' })}
      // 从应用进来的人是来登录的，不向他们推荐接入文档
      footer={application ? undefined :
        <Link href="/docs" data-tone="coral" className="soft-card app-card-link flex items-center gap-4 p-4">
          <span className="app-tone-tile size-10"><BookOpen className="size-5" aria-hidden /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{t('login.docsCtaTitle')}</span>
            <span className="mt-0.5 block text-[0.8125rem] leading-5 text-muted-foreground">{t('login.docsCtaDesc')}</span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </Link>
      }
    >
      {canChoose ? (
        <Button type="button" variant="ghost" size="sm" className="-mt-2 mb-4 text-muted-foreground" disabled={busy} onClick={() => setChoosing(true)}>
          <ArrowLeft className="size-4" aria-hidden />
          {t('accounts.backToChoose')}
        </Button>
      ) : null}
      <Tabs defaultValue="password" onValueChange={() => setError('')}>
        <TabsList className="grid w-full grid-cols-2" aria-label={t('ui.signInMethod')}>
          <TabsTrigger value="password" disabled={busy}>{t('login.modePassword')}</TabsTrigger>
          <TabsTrigger value="passkey" disabled={busy}>{t('login.modePasskey')}</TabsTrigger>
        </TabsList>
        {shownError ? <div className="mt-5"><FormAlert>{shownError}</FormAlert></div> : null}
        <TabsContent value="password" className="mt-5">
          <form onSubmit={signInWithPassword} className="app-form-stack">
            {emailField}
            <Field label={t('common.password')}>
              {(control) => (
                <PasswordInput
                  {...control}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
            <Button type="submit" className="w-full" loading={busy}>{t(busy ? 'login.signingIn' : 'login.signIn')}</Button>
            {resetEnabled ? (
              <p className="text-center text-sm">
                <Link
                  href={searchParams.get('callbackUrl') ? `/reset-password?callbackUrl=${encodeURIComponent(searchParams.get('callbackUrl')!)}` : '/reset-password'}
                  className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
                >
                  {t('resetPassword.link')}
                </Link>
              </p>
            ) : null}
          </form>
        </TabsContent>
        <TabsContent value="passkey" className="mt-5">
          <form onSubmit={signInWithPasskey} className="app-form-stack">
            {emailField}
            <Button type="submit" className="w-full" loading={busy}>
              {busy ? null : <Fingerprint className="size-4" aria-hidden />}
              {t(busy ? 'login.passkeyBusy' : 'login.passkeySignIn')}
            </Button>
          </form>
        </TabsContent>
      </Tabs>
      {githubEnabled ? (
        <>
          <div className="my-5 flex items-center gap-3 text-[0.8125rem] text-muted-foreground" aria-hidden>
            <span className="h-px flex-1 bg-border" />{t('login.orDivider')}<span className="h-px flex-1 bg-border" />
          </div>
          <GithubButton
            className="w-full"
            label={t('login.oauthGithub')}
            request={{ intent: 'login', callbackUrl: searchParams.get('callbackUrl') ?? undefined, reauth, add }}
            disabled={busy}
            onError={setError}
          />
        </>
      ) : null}
      {registerEnabled ? (
        <p className="mt-5 text-center text-sm text-muted-foreground">
          {t('register.noAccount')}{' '}
          <Link
            href={searchParams.get('callbackUrl') ? `/register?callbackUrl=${encodeURIComponent(searchParams.get('callbackUrl')!)}` : '/register'}
            className="text-foreground underline underline-offset-4"
          >
            {t('register.create')}
          </Link>
        </p>
      ) : null}
      <p className="mt-5 text-center text-sm">
        <Link href="/recover/mfa" className="text-muted-foreground underline underline-offset-4 hover:text-foreground">
          {t('login.recoveryLink')}
        </Link>
      </p>
    </AuthFrame>
  )
}
