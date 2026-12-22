'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { getCsrfToken } from 'next-auth/react'
import { startRegistration } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON, RegistrationResponseJSON } from '@simplewebauthn/types'
import { ChevronDown, KeyRound, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react'
import QRCode from 'qrcode'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { CopyButton } from '@/components/common/copy-button'
import { Field } from '@/components/common/field'
import { FormAlert } from '@/components/common/form-dialog'
import { ListSkeleton, LoadFailed } from '@/components/common/states'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { GithubButton } from '@/components/oauth/github-button'
import { IdentityCard } from '@/components/profile/identity-notice'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useErrorText } from '@/hooks/use-error-text'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { broadcastMfaStatusUpdated } from '@/lib/mfa-status-broadcast'
import { requestJson, RequestError } from '@/lib/request-json'

type Passkey = { id: string; label: string | null; canLogin: boolean; canMfa: boolean; createdAt: string }

type SecurityStatus = {
  hasPassword: boolean
  recentSignIn: boolean
  githubEnabled: boolean
  githubLinked: boolean
  mfaEnabled: boolean
  hasTotp: boolean
  hasMfaPasskey: boolean
  passkeys: Passkey[]
}

async function send<T>(method: 'POST' | 'DELETE', url: string, body: object = {}) {
  return requestJson<T>(url, { method, body: { ...body, csrfToken: await getCsrfToken() } })
}

/** 每个区块各自记录进行中的操作和错误 */
function useAction() {
  const errorText = useErrorText()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function run(name: string, task: () => Promise<void>, describe: (failure: unknown) => string = errorText) {
    if (busy) return
    setBusy(name)
    setError('')
    try {
      await task()
    } catch (failure) {
      setError(describe(failure))
    } finally {
      setBusy(null)
    }
  }

  return { busy, error, setError, run, errorText }
}

export function ProfileSecurityCard() {
  const { t } = useI18n()
  const { data: status, failed, reload } = useResource<SecurityStatus>('/api/security/mfa/status')
  const [backupCodes, setBackupCodes] = useState<string[]>([])
  const [codesOpen, setCodesOpen] = useState(false)
  const [password, setPassword] = useState('')
  const mfaEnabled = status?.mfaEnabled

  useEffect(() => {
    if (mfaEnabled !== undefined) broadcastMfaStatusUpdated({ mfaEnabled })
  }, [mfaEnabled])

  if (failed) return <Card><CardContent><LoadFailed onRetry={reload} /></CardContent></Card>
  if (!status) return <Card><CardContent className="pt-5"><ListSkeleton rows={4} /></CardContent></Card>

  const confirmed = status.hasPassword ? password !== '' : status.recentSignIn

  function showCodes(codes: string[] | undefined) {
    if (!codes?.length) return
    setBackupCodes(codes)
    setCodesOpen(true)
  }

  return (
    <div className="space-y-6">
      <IdentityCard hasPassword={status.hasPassword} recentSignIn={status.recentSignIn} password={password} onPassword={setPassword} />
      <MfaCard status={status} password={password} confirmed={confirmed} onChanged={reload} onCodes={showCodes} />
      <PasskeysCard passkeys={status.passkeys} password={password} confirmed={confirmed} onChanged={reload} />
      {status.githubEnabled || status.githubLinked ? (
        <GithubCard status={status} password={password} confirmed={confirmed} onChanged={reload} />
      ) : null}

      {/* 备份码只显示一次，不能被误触关闭 */}
      <AlertDialog open={codesOpen}>
        <AlertDialogContent onEscapeKeyDown={(e) => e.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('profile.backupCodesTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('ui.backupHint')}</AlertDialogDescription>
          </AlertDialogHeader>
          <ol className="my-4 grid gap-x-6 gap-y-1.5 rounded-xl bg-muted p-4 font-mono text-sm sm:grid-cols-2">
            {backupCodes.map((code) => <li key={code} className="break-all">{code}</li>)}
          </ol>
          <AlertDialogFooter>
            <CopyButton size="default" value={backupCodes.join('\n')} label={t('ui.copyCodes')} text={t('ui.copyCodes')} />
            <AlertDialogAction onClick={() => setCodesOpen(false)}>{t('ui.savedCodes')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

type IdentityProps = { password: string; confirmed: boolean }

function MfaCard({ status, password, confirmed, onChanged, onCodes }: IdentityProps & {
  status: SecurityStatus
  onChanged: () => void
  onCodes: (codes: string[] | undefined) => void
}) {
  const { t } = useI18n()
  const { toast } = useToast()
  const { busy, error, run } = useAction()
  const [setup, setSetup] = useState<{ challengeId: string; otpauthUrl: string; qr: string } | null>(null)
  const [code, setCode] = useState('')
  const [disabling, setDisabling] = useState(false)
  const StatusIcon = status.mfaEnabled ? ShieldCheck : ShieldAlert
  const secret = setup ? new URL(setup.otpauthUrl).searchParams.get('secret') ?? '' : ''

  function finish(codes: string[] | undefined) {
    toast({ title: t('ui.mfaEnabled') })
    setSetup(null)
    setCode('')
    onCodes(codes)
    onChanged()
  }

  const prepare = () =>
    run('prepare', async () => {
      const data = await send<{ challengeId: string; otpauthUrl: string }>('POST', '/api/security/mfa/totp/prepare', { password })
      setSetup({ ...data, qr: await QRCode.toDataURL(data.otpauthUrl, { width: 360, margin: 2 }) })
      setCode('')
    })

  const confirm = () =>
    run('confirm', async () => {
      if (!setup) return
      const data = await send<{ backupCodes?: string[] }>('POST', '/api/security/mfa/totp/confirm', { password, challengeId: setup.challengeId, totpCode: code })
      finish(data.backupCodes)
    })

  const enablePasskey = () =>
    run('passkey', async () => {
      const data = await send<{ backupCodes?: string[] }>('POST', '/api/security/mfa/enable-passkey', { password })
      finish(data.backupCodes)
    })

  const rotate = () =>
    run('rotate', async () => {
      const data = await send<{ backupCodes?: string[] }>('POST', '/api/security/mfa/backup/rotate', { password })
      onCodes(data.backupCodes)
    })

  let body: ReactNode
  if (setup) {
    body = (
      <form className="app-form-stack" onSubmit={(e) => { e.preventDefault(); void confirm() }}>
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          {/* 二维码固定白底，深色模式下也能扫 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qr} alt={t('ui.qrAlt')} width={180} height={180} className="size-45 shrink-0 self-center rounded-2xl border border-border bg-white sm:self-start" />
          <div className="min-w-0 flex-1 space-y-4">
            <p className="text-sm leading-[1.375rem]">{t('ui.scanQr')}</p>
            <details className="group text-sm">
              <summary className="inline-flex list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
                {t('ui.manualSetup')}
                <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
              </summary>
              <div className="mt-3 flex items-center gap-3 rounded-lg bg-muted p-3">
                <code className="min-w-0 flex-1 break-all text-[0.8125rem]">{secret}</code>
                <CopyButton value={secret} label={t('ui.copySecretKey')} />
              </div>
            </details>
            <Field label={t('mfa.totpLabel')}>
              {(control) => (
                <Input
                  {...control}
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  className="max-w-48 font-mono tracking-[0.3em]"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                />
              )}
            </Field>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" loading={busy === 'confirm'} disabled={code.length < 6 || !confirmed}>{t('profile.totpConfirm')}</Button>
          <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => setSetup(null)}>{t('common.cancel')}</Button>
        </div>
      </form>
    )
  } else {
    body = (
      <form className="app-form-stack" onSubmit={(e) => { e.preventDefault(); void (status.mfaEnabled ? rotate() : prepare()) }}>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {status.mfaEnabled ? (
            <>
              <Button type="submit" variant="outline" loading={busy === 'rotate'} disabled={!confirmed || busy !== null}>{t('profile.mfaBackupRotate')}</Button>
              <Button type="button" variant="destructive" disabled={!confirmed || busy !== null} onClick={() => setDisabling(true)}>{t('profile.mfaDisable')}</Button>
            </>
          ) : (
            <>
              <Button type="submit" loading={busy === 'prepare'} disabled={!confirmed || busy !== null}>{t('profile.mfaEnableTotp')}</Button>
              {status.passkeys.some((p) => p.canMfa) ? (
                <Button type="button" variant="outline" loading={busy === 'passkey'} disabled={!confirmed || busy !== null} onClick={() => void enablePasskey()}>
                  {t('profile.mfaEnablePasskey')}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </form>
    )
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{t('ui.twoStep')}</CardTitle>
          <Badge variant={status.mfaEnabled ? 'success' : 'warning'}>
            <StatusIcon className="size-3.5" aria-hidden />
            {t(status.mfaEnabled ? 'profile.mfaOn' : 'profile.mfaOff')}
          </Badge>
        </div>
        <CardDescription>{t('ui.twoStepDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <FormAlert>{error}</FormAlert>
        {body}
      </CardContent>
      <ConfirmDialog
        confirmation={disabling ? { title: t('profile.mfaDisable'), description: t('ui.disableMfaConfirm'), action: t('profile.mfaDisable'), busyAction: t('ui.disablingMfa') } : null}
        onClose={() => setDisabling(false)}
        onConfirm={async () => {
          await send('POST', '/api/security/mfa/disable', { password })
          toast({ title: t('ui.mfaDisabled') })
          onChanged()
        }}
      />
    </Card>
  )
}

function PasskeysCard({ passkeys, password, confirmed, onChanged }: IdentityProps & { passkeys: Passkey[]; onChanged: () => void }) {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const { busy, error, setError, run, errorText } = useAction()
  const [label, setLabel] = useState('')
  const [canLogin, setCanLogin] = useState(true)
  const [canMfa, setCanMfa] = useState(false)
  const [deleting, setDeleting] = useState<Passkey | null>(null)
  const nameOf = (passkey: Passkey) => passkey.label || t('login.modePasskey')

  async function register(e: React.FormEvent) {
    e.preventDefault()
    if (!canLogin && !canMfa) {
      setError(t('ui.passkeyForRequired'))
      return
    }
    await run(
      'register',
      async () => {
        const { options, challengeId } = await send<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string }>(
          'POST',
          '/api/webauthn/register/options',
          { canLogin, canMfa, label, password }
        )
        const credential = (await startRegistration({ optionsJSON: options })) as RegistrationResponseJSON
        await send('POST', '/api/webauthn/register/verify', { challengeId, credential })
        setLabel('')
        toast({ title: t('ui.passkeyAdded') })
        onChanged()
      },
      (failure) => (failure instanceof RequestError ? errorText(failure) : t('ui.passkeyCancelled'))
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('login.modePasskey')}</CardTitle>
        <CardDescription>{t('ui.passkeyDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {passkeys.length > 0 ? (
          <ul aria-label={t('ui.yourPasskeys')} className="divide-y divide-border rounded-xl border border-border">
            {passkeys.map((passkey) => (
              <li key={passkey.id} className="flex items-center gap-3 p-3 sm:px-4">
                <KeyRound className="size-5 shrink-0 text-tone" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">{nameOf(passkey)}</p>
                  <p className="text-[0.8125rem] leading-5 text-muted-foreground">
                    {[passkey.canLogin && t('profile.canLogin'), passkey.canMfa && t('profile.canMfa')].filter(Boolean).join(locale === 'zh' ? '，' : ', ')}
                  </p>
                </div>
                <Button type="button" variant="ghost" size="icon" className="text-danger" aria-label={`${t('common.delete')} ${nameOf(passkey)}`} disabled={!confirmed} onClick={() => setDeleting(passkey)}>
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        <form onSubmit={register} className="app-form-stack">
          <FormAlert>{error}</FormAlert>
          <Field label={t('profile.passkeyLabel')} className="max-w-md">
            {(control) => <Input {...control} value={label} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
          <fieldset className="space-y-1">
            <legend className="mb-1 text-sm font-medium">{t('ui.passkeyFor')}</legend>
            <div className="flex min-h-9 items-center gap-2.5">
              <Checkbox id="pk-login" checked={canLogin} onCheckedChange={(c) => setCanLogin(c === true)} />
              <Label htmlFor="pk-login" className="font-normal">{t('profile.canLogin')}</Label>
            </div>
            <div className="flex min-h-9 items-center gap-2.5">
              <Checkbox id="pk-mfa" checked={canMfa} onCheckedChange={(c) => setCanMfa(c === true)} />
              <Label htmlFor="pk-mfa" className="font-normal">{t('profile.canMfa')}</Label>
            </div>
          </fieldset>
          <Button type="submit" variant="outline" className="sm:self-start" loading={busy === 'register'} disabled={!confirmed}>{t('profile.passkeySave')}</Button>
        </form>
      </CardContent>
      <ConfirmDialog
        confirmation={deleting && { title: t('ui.deletePasskey'), description: t('ui.deletePasskeyConfirm', { name: nameOf(deleting) }), action: t('ui.deletePasskey') }}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return
          await send('DELETE', `/api/webauthn/credentials/${deleting.id}`, { password })
          toast({ title: t('ui.passkeyDeleted') })
          onChanged()
        }}
      />
    </Card>
  )
}

function GithubCard({ status, password, confirmed, onChanged }: IdentityProps & { status: SecurityStatus; onChanged: () => void }) {
  const { t } = useI18n()
  const { toast } = useToast()
  // 从 GitHub 返回时，结果带在地址里
  const result = useSearchParams().get('github')
  const [error, setError] = useState(result && result !== 'linked' ? t(`githubErrors.${result}`) : '')
  const [unlinking, setUnlinking] = useState(false)

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{t('identity.github')}</CardTitle>
          <Badge variant={status.githubLinked ? 'success' : 'outline'}>
            {t(status.githubLinked ? 'identity.linkedState' : 'identity.unlinkedState')}
          </Badge>
        </div>
        <CardDescription>{t('identity.githubDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <FormAlert>{error}</FormAlert>
        {status.githubLinked ? (
          <Button type="button" variant="destructive" disabled={!confirmed} onClick={() => setUnlinking(true)}>{t('identity.unlink')}</Button>
        ) : (
          <GithubButton label={t('identity.link')} request={{ intent: 'link', password }} disabled={!confirmed} onError={setError} />
        )}
      </CardContent>
      <ConfirmDialog
        confirmation={unlinking ? { title: t('identity.unlink'), description: t('identity.unlinkConfirm'), action: t('identity.unlink'), busyAction: t('identity.unlinking') } : null}
        onClose={() => setUnlinking(false)}
        onConfirm={async () => {
          await send('DELETE', '/api/security/github', { password })
          toast({ title: t('identity.unlinked') })
          onChanged()
        }}
      />
    </Card>
  )
}
