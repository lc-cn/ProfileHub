'use client'

import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { getCsrfToken, signOut } from 'next-auth/react'
import { startAuthentication } from '@simplewebauthn/browser'
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/types'
import { ChevronDown, Fingerprint } from 'lucide-react'
import { Field } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/use-error-text'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { localCallbackUrl } from '@/lib/local-callback-url'
import type { LoginApplication } from '@/lib/oauth2/login-application'
import { requestJson, RequestError } from '@/lib/request-json'

type Action = 'totp' | 'backup' | 'passkey' | 'recovery'

export function MfaForm({ application }: { application: LoginApplication | null }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const { toast } = useToast()
  const router = useRouter()
  const searchParams = useSearchParams()

  const [totp, setTotp] = useState('')
  const [backup, setBackup] = useState('')
  const [busy, setBusy] = useState<Action | null>(null)
  const [error, setError] = useState('')

  async function run(action: Action, task: (csrfToken: string | undefined) => Promise<void>) {
    if (busy) return
    setBusy(action)
    setError('')
    try {
      await task(await getCsrfToken())
    } catch (failure) {
      setError(action === 'passkey' && !(failure instanceof RequestError) ? t('ui.passkeyCancelled') : errorText(failure))
    } finally {
      setBusy(null)
    }
  }

  async function verify(body: object) {
    await requestJson('/api/auth/mfa/verify', { method: 'POST', body })
    // 整页跳转：授权端点可能直接转到应用的域名
    window.location.replace(localCallbackUrl(searchParams.get('callbackUrl'), window.location.origin))
  }

  const verifyPasskey = () =>
    run('passkey', async (csrfToken) => {
      const { options, challengeId } = await requestJson<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }>(
        '/api/auth/mfa/webauthn-options',
        { method: 'POST', body: { csrfToken } }
      )
      const credential = (await startAuthentication({ optionsJSON: options })) as AuthenticationResponseJSON
      await verify({ csrfToken, kind: 'passkey', passkey: { challengeId, credential } })
    })

  const requestRecovery = () =>
    run('recovery', async (csrfToken) => {
      try {
        await requestJson('/api/auth/mfa/recovery/request', { method: 'POST', body: { csrfToken } })
        toast({ title: t('mfa.recoveryWaiting') })
      } catch (failure) {
        if (!(failure instanceof RequestError && failure.code === 'password_required')) throw failure
        // 有密码的账号要先输入邮箱和密码
        router.push('/recover/mfa')
      }
    })

  return (
    <AuthFrame application={application} title={t('mfa.title')} description={t('mfa.subtitle')}>
      <div className="app-form-stack">
        <FormAlert>{error}</FormAlert>
        <form
          className="app-form-stack"
          onSubmit={(e) => {
            e.preventDefault()
            void run('totp', (csrfToken) => verify({ csrfToken, kind: 'totp', totp }))
          }}
        >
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
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
              />
            )}
          </Field>
          <Button type="submit" className="w-full" loading={busy === 'totp'} disabled={busy !== null || totp.length < 6}>
            {t('mfa.verifyTotp')}
          </Button>
        </form>

        <section className="space-y-3 border-t border-border pt-5">
          <h2 className="text-sm font-medium text-muted-foreground">{t('ui.otherMethods')}</h2>
          <Button type="button" variant="outline" className="w-full" loading={busy === 'passkey'} disabled={busy !== null} onClick={() => void verifyPasskey()}>
            {busy === 'passkey' ? null : <Fingerprint className="size-4" aria-hidden />}
            {t('mfa.usePasskey')}
          </Button>
          <details className="group rounded-lg border border-border">
            <summary className="flex min-h-11 list-none items-center justify-between gap-2 px-4 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
              {t('mfa.verifyBackup')}
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <form
              className="space-y-3 px-4 pb-4 pt-1"
              onSubmit={(e) => {
                e.preventDefault()
                void run('backup', (csrfToken) => verify({ csrfToken, kind: 'backup', backupCode: backup.trim() }))
              }}
            >
              <Field label={t('mfa.backupLabel')} hint={t('mfa.backupPlaceholder')}>
                {(control) => (
                  <Input
                    {...control}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    className="font-mono"
                    value={backup}
                    onChange={(e) => setBackup(e.target.value)}
                  />
                )}
              </Field>
              <Button type="submit" variant="secondary" className="w-full" loading={busy === 'backup'} disabled={busy !== null || !backup.trim()}>
                {t('ui.verify')}
              </Button>
            </form>
          </details>
        </section>

        <div className="flex flex-col gap-1 border-t border-border pt-4">
          <Button type="button" variant="ghost" loading={busy === 'recovery'} disabled={busy !== null} onClick={() => void requestRecovery()}>
            {t('mfa.requestRecovery')}
          </Button>
          <Button type="button" variant="ghost" className="text-muted-foreground" onClick={() => void signOut({ callbackUrl: '/login' })}>
            {t('mfa.signOut')}
          </Button>
        </div>
      </div>
    </AuthFrame>
  )
}
