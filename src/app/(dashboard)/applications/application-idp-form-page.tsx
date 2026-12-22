'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { KeyRound } from 'lucide-react'
import { CopyButton } from '@/components/common/copy-button'
import { Field, PasswordInput, type ControlProps } from '@/components/common/field'
import { FormAlert, useFocusFirstInvalid } from '@/components/common/form-dialog'
import { NativeSelect } from '@/components/common/native-select'
import { ConnectionDetails } from '@/components/oauth/connection-details'
import { UnsavedGuard } from '@/components/common/unsaved-guard'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Button } from '@/components/ui/button'
import { CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useErrorText } from '@/hooks/use-error-text'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { redirectUriProblem } from '@/lib/oauth2/client-uris'
import type { ConnectPrefill } from '@/lib/oauth2/connect-link'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'
import {
  formStateFromDto,
  initialFormState,
  scopesFromForm,
  type OAuth2ClientDto,
  type OAuth2ClientFormState,
} from './oauth-idp-types'

type FormKey = keyof OAuth2ClientFormState
type KeysOf<Value> = { [K in FormKey]: OAuth2ClientFormState[K] extends Value ? K : never }[FormKey]
type Errors = Partial<Record<FormKey, string>>

const ttlRanges = {
  accessTokenTtlSeconds: [300, 86400],
  refreshTokenTtlDays: [1, 365],
  authorizationCodeTtlMinutes: [1, 60],
} as const

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="soft-card min-w-0 scroll-mt-24">
      <CardHeader><CardTitle id={`${id}-title`}>{title}</CardTitle></CardHeader>
      <CardContent className="app-form-stack">{children}</CardContent>
    </section>
  )
}

function CheckboxRow({ id, label, hint, checked, disabled, onChange }: {
  id: string
  label: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onChange?: (checked: boolean) => void
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onCheckedChange={(value) => onChange?.(value === true)}
      />
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id} className="font-normal leading-[1.375rem]">{label}</Label>
        {hint ? <p id={`${id}-hint`} className="text-[0.8125rem] leading-5 text-muted-foreground">{hint}</p> : null}
      </div>
    </div>
  )
}

export function ApplicationIdpFormPage({ applicationId, issuer, applicationName, mode, initialRow, prefill }: {
  applicationId: string
  issuer: string
  applicationName: string
  mode: 'create' | 'edit'
  initialRow?: OAuth2ClientDto | null
  prefill?: ConnectPrefill | null
}) {
  const { t, locale } = useI18n()
  const canWrite = useManagementAccess().can(PermissionCodes.OAUTH_CLIENT_WRITE)
  const { toast } = useToast()
  const errorText = useErrorText()
  const router = useRouter()
  const [base, setBase] = useState<OAuth2ClientFormState>(() =>
    initialRow ? formStateFromDto(initialRow) : initialFormState(applicationName, prefill)
  )
  const [form, setForm] = useState(base)
  const dirty = JSON.stringify(form) !== JSON.stringify(base)
  const [issued, setIssued] = useState<{ clientId: string; clientSecret: string }>()
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [error, setError] = useState('')
  const formRef = useFocusFirstInvalid(errors)
  const issuedRef = useRef<HTMLElement>(null)
  // 凭据显示在页面顶部，而保存按钮在底部：保存后带用户过去，避免错过只显示一次的内容
  useEffect(() => {
    if (!issued) return
    issuedRef.current?.scrollIntoView({ block: 'start' })
    issuedRef.current?.focus({ preventScroll: true })
  }, [issued])
  const credentials = issued
    ? `OIDC_ISSUER=${issuer}\nOIDC_CLIENT_ID=${issued.clientId}\nOIDC_CLIENT_SECRET=${issued.clientSecret}`
    : ''
  const errorCount = Object.keys(errors).length

  const sections = [
    { id: 'idp-sec-basic', label: t('oauth2Clients.sectionBasic') },
    { id: 'idp-sec-callbacks', label: t('oauth2Clients.sectionCallbacks') },
    { id: 'idp-sec-security', label: t('oauth2Clients.sectionSecurity') },
    { id: 'idp-sec-branding', label: t('oauth2Clients.sectionBranding') },
  ]

  function patch(changes: Partial<OAuth2ClientFormState>) {
    setForm((prev) => ({ ...prev, ...changes }))
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !(key in changes))))
  }

  function validate(): Errors {
    const found: Errors = {}
    if (!form.name.trim()) found.name = t('ui.required', { field: t('oauth2Clients.colName') })
    if (!form.redirectLines.trim()) found.redirectLines = t('ui.required', { field: t('oauth2Clients.redirectUris') })
    // 已登记的地址可能不符合后来的规则，只检查新填的
    for (const [key, saved] of [['redirectLines', initialRow?.redirectUris], ['postLogoutLines', initialRow?.postLogoutRedirectUris]] as const) {
      form[key].split('\n').some((line, index) => {
        const uri = line.trim()
        const problem = uri && !saved?.includes(uri) ? redirectUriProblem(uri) : null
        if (problem) found[key] = t('connect.badLine', { line: index + 1, reason: locale === 'zh' ? problem : 'enter a full https:// address without wildcards or #' })
        return Boolean(problem)
      })
    }
    for (const key of ['backchannelLogoutUri', 'logoUrl', 'clientUri', 'policyUri', 'tosUri'] as const) {
      if (form[key].trim() && !/^https?:\/\/[^\s/]+/i.test(form[key].trim())) found[key] = t('ui.invalidUrl')
    }
    for (const [key, [min, max]] of Object.entries(ttlRanges) as [keyof typeof ttlRanges, readonly [number, number]][]) {
      if (!(form[key] >= min && form[key] <= max)) found[key] = t('ui.numberRange', { min, max })
    }
    return found
  }

  const buildPayload = () => {
    const redirectUris = form.redirectLines
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    const postLogoutRedirectUris = form.postLogoutLines
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    const allowedScopes = scopesFromForm(form)
    return {
      name: form.name,
      clientId: form.clientId.trim() || undefined,
      redirectUris,
      postLogoutRedirectUris,
      allowedScopes,
      confidential: form.confidential,
      clientSecret: form.confidential && form.clientSecret.trim() ? form.clientSecret.trim() : undefined,
      regenerateSecret: form.regenerateSecret,
      secretGraceHours: form.secretGraceHours,
      accessPolicy: form.accessPolicy,
      backchannelLogoutUri: form.backchannelLogoutUri.trim() || null,
      logoUrl: form.logoUrl.trim() || null,
      clientUri: form.clientUri.trim() || null,
      policyUri: form.policyUri.trim() || null,
      tosUri: form.tosUri.trim() || null,
      jwksUri: form.jwksUri.trim() || null,
      grantRefreshToken: form.grantRefreshToken,
      accessTokenTtlSeconds: form.accessTokenTtlSeconds,
      refreshTokenTtlDays: form.refreshTokenTtlDays,
      authorizationCodeTtlMinutes: form.authorizationCodeTtlMinutes,
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!canWrite || busy) return
    const found = validate()
    setErrors(found)
    setError('')
    if (Object.keys(found).length > 0) return
    setBusy(true)
    try {
      const data = await requestJson<{ clientId: string; clientSecret?: string }>(`/api/applications/${applicationId}/oauth`, {
        method: mode === 'edit' ? 'PUT' : 'POST',
        body: buildPayload(),
      })
      toast({ title: t(mode === 'edit' ? 'oauth2Clients.updated' : 'oauth2Clients.created') })
      setIssued(data.clientSecret ? { clientId: data.clientId, clientSecret: data.clientSecret } : undefined)
      const saved = { ...form, clientSecret: '', regenerateSecret: false, secretGraceHours: 0 }
      setForm(saved)
      setBase(saved)
      router.refresh()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const text = (key: KeysOf<string>, control: ControlProps, props?: React.ComponentProps<typeof Input>) => (
    <Input {...control} {...props} value={form[key]} onChange={(e) => patch({ [key]: e.target.value })} />
  )
  const url = (key: KeysOf<string>, label: string, hint?: string) => (
    <Field label={label} hint={hint} error={errors[key]}>
      {(control) => text(key, control, { type: 'url', inputMode: 'url', placeholder: 'https://' })}
    </Field>
  )
  const number = (key: keyof typeof ttlRanges, label: string, hint: string) => (
    <Field label={label} hint={hint} error={errors[key]}>
      {(control) => (
        <Input
          {...control}
          type="number"
          inputMode="numeric"
          min={ttlRanges[key][0]}
          max={ttlRanges[key][1]}
          value={Number.isNaN(form[key]) ? '' : form[key]}
          onChange={(e) => patch({ [key]: e.target.valueAsNumber })}
        />
      )}
    </Field>
  )

  return (
    <div className="w-full max-w-5xl space-y-6">
      <UnsavedGuard dirty={dirty} />
      {canWrite ? null : <p role="status" className="rounded-xl bg-muted px-4 py-3 text-sm">{t('experience.readOnly')}</p>}

      {mode === 'create' && !issued ? (
        <section aria-labelledby="connect-steps" className="soft-card space-y-3 p-4 sm:p-6">
          <h2 id="connect-steps" className="text-base font-semibold">{t('connect.stepsTitle')}</h2>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-[1.375rem] marker:text-muted-foreground">
            <li>{t('connect.step1')}</li>
            <li>{t('connect.step2')}</li>
            <li>{t('connect.step3')}</li>
          </ol>
          {prefill ? <p className="rounded-xl bg-tone-soft px-4 py-3 text-sm leading-[1.375rem]">{t('connect.prefilled')}</p> : null}
        </section>
      ) : null}

      {issued ? (
        <section ref={issuedRef} tabIndex={-1} role="alert" className="scroll-mt-28 space-y-4 rounded-2xl bg-warning-soft p-4 sm:p-6">
          <div className="flex items-start gap-3 text-warning">
            <KeyRound className="mt-0.5 size-5 shrink-0" aria-hidden />
            <p className="font-medium">{t('oauth2Clients.secretOnce')}</p>
          </div>
          <code className="block whitespace-pre-wrap break-all rounded-lg bg-card p-3 text-sm">{credentials}</code>
          <div className="flex flex-wrap gap-2">
            <CopyButton size="default" value={credentials} label={t('connect.copyAll')} text={t('connect.copyAll')} />
            <CopyButton size="default" value={issued.clientSecret} label={t('oauth2Clients.copySecret')} text={t('oauth2Clients.copySecret')} />
            <Button type="button" onClick={() => setIssued(undefined)}>{t('oauth2Clients.savedSecretContinue')}</Button>
          </div>
        </section>
      ) : null}

      {initialRow ? <ConnectionDetails issuer={issuer} clientId={initialRow.clientId} callbacks={initialRow.redirectUris} scopes={initialRow.allowedScopes} /> : null}

      <div className="gap-10 lg:grid lg:grid-cols-[10rem_minmax(0,1fr)] lg:items-start">
        <nav aria-label={t('oauth2Clients.navSections')} className="sticky top-24 hidden flex-col gap-1 lg:flex">
          {sections.map(({ id, label }) => (
            <a key={id} href={`#${id}`} className="rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-tone-soft hover:text-tone">{label}</a>
          ))}
        </nav>

        <form ref={formRef} noValidate onSubmit={save} className="min-w-0">
          <fieldset disabled={!canWrite || busy} className="min-w-0 space-y-6">
            <Section {...sections[0]} title={sections[0].label}>
              <Field label={t('oauth2Clients.colName')} hint={t('oauth2Clients.hintName')} error={errors.name} required>
                {(control) => text('name', control)}
              </Field>
              <Field label={t('oauth2Clients.colClientId')} hint={t('oauth2Clients.hintClientId')}>
                {(control) =>
                  initialRow ? (
                    <Input {...control} readOnly className="bg-muted font-mono" value={initialRow.clientId} />
                  ) : (
                    text('clientId', control, { className: 'font-mono', placeholder: t('oauth2Clients.clientIdPlaceholder'), autoComplete: 'off' })
                  )
                }
              </Field>
            </Section>

            <Section {...sections[1]} title={sections[1].label}>
              <Field label={t('oauth2Clients.redirectUris')} hint={t('oauth2Clients.hintRedirect')} error={errors.redirectLines} required>
                {(control) => (
                  <Textarea {...control} rows={4} className="font-mono text-[0.8125rem]" placeholder="https://app.example.com/oauth/callback" value={form.redirectLines} onChange={(e) => patch({ redirectLines: e.target.value })} />
                )}
              </Field>
              <Field label={t('oauth2Clients.postLogoutUris')} hint={t('oauth2Clients.hintPostLogout')} error={errors.postLogoutLines}>
                {(control) => (
                  <Textarea {...control} rows={3} className="font-mono text-[0.8125rem]" placeholder="https://app.example.com/" value={form.postLogoutLines} onChange={(e) => patch({ postLogoutLines: e.target.value })} />
                )}
              </Field>
              {url('backchannelLogoutUri', t('oauth2Clients.backchannelLogoutUri'), t('oauth2Clients.hintBackchannelLogout'))}
            </Section>

            <Section {...sections[2]} title={sections[2].label}>
              <Field label={t('oauth2Clients.accessPolicy')} hint={t('oauth2Clients.hintAccessPolicy')}>
                {(control) => (
                  <NativeSelect {...control} value={form.accessPolicy} onChange={(e) => patch({ accessPolicy: e.target.value as OAuth2ClientFormState['accessPolicy'] })}>
                    <option value="anyone">{t('oauth2Clients.accessAnyone')}</option>
                    <option value="tenant_members">{t('oauth2Clients.accessTenantMembers')}</option>
                    <option value="role_assigned">{t('oauth2Clients.accessRoleAssigned')}</option>
                  </NativeSelect>
                )}
              </Field>

              <fieldset className="min-w-0">
                <legend className="text-sm font-medium">{t('oauth2Clients.colScopes')}</legend>
                <p className="mb-1 text-[0.8125rem] leading-5 text-muted-foreground">{t('oauth2Clients.hintScopes')}</p>
                <CheckboxRow id="scope-openid" label={t('oauth2Clients.scopeOpenid')} checked disabled />
                <CheckboxRow id="scope-profile" label={t('oauth2Clients.scopeProfile')} checked={form.scopeProfile} onChange={(scopeProfile) => patch({ scopeProfile })} />
                <CheckboxRow id="scope-email" label={t('oauth2Clients.scopeEmail')} checked={form.scopeEmail} onChange={(scopeEmail) => patch({ scopeEmail })} />
                <CheckboxRow id="scope-permissions" label={t('oauth2Clients.scopePermissions')} hint={t('oauth2Clients.hintScopePermissions')} checked={form.scopePermissions} onChange={(scopePermissions) => patch({ scopePermissions })} />
                <CheckboxRow id="scope-offline" label={t('oauth2Clients.scopeOffline')} checked={form.scopeOffline} disabled={!form.grantRefreshToken} onChange={(scopeOffline) => patch({ scopeOffline })} />
              </fieldset>

              <div className="border-t border-border pt-4">
                <CheckboxRow
                  id="grant-refresh"
                  label={t('oauth2Clients.grantRefresh')}
                  hint={t('oauth2Clients.hintGrantRefresh')}
                  checked={form.grantRefreshToken}
                  onChange={(grantRefreshToken) => patch({ grantRefreshToken, ...(grantRefreshToken ? {} : { scopeOffline: false }) })}
                />
                <CheckboxRow id="confidential" label={t('oauth2Clients.confidential')} hint={t('oauth2Clients.hintConfidential')} checked={form.confidential} onChange={(confidential) => patch({ confidential })} />
              </div>

              {form.confidential ? (
                <div className="app-form-stack rounded-xl bg-muted p-4">
                  <Field label={t(initialRow ? 'oauth2Clients.newSecretOptional' : 'oauth2Clients.optionalSecret')}>
                    {(control) => (
                      <PasswordInput
                        {...control}
                        autoComplete="new-password"
                        placeholder={initialRow ? undefined : t('oauth2Clients.secretPlaceholder')}
                        value={form.clientSecret}
                        onChange={(e) => patch({ clientSecret: e.target.value })}
                      />
                    )}
                  </Field>
                  {initialRow ? (
                    <CheckboxRow id="regenerate-secret" label={t('oauth2Clients.regenerateSecret')} checked={form.regenerateSecret} onChange={(regenerateSecret) => patch({ regenerateSecret })} />
                  ) : null}
                  {initialRow && !initialRow.isPublic && (form.regenerateSecret || form.clientSecret.trim()) ? (
                    <Field label={t('oauth2Clients.secretGrace')} hint={t('oauth2Clients.hintSecretGrace')}>
                      {(control) => (
                        <NativeSelect {...control} value={form.secretGraceHours} onChange={(e) => patch({ secretGraceHours: Number(e.target.value) })}>
                          <option value={0}>{t('oauth2Clients.secretGraceNone')}</option>
                          <option value={24}>{t('oauth2Clients.secretGraceDay')}</option>
                          <option value={168}>{t('oauth2Clients.secretGraceWeek')}</option>
                        </NativeSelect>
                      )}
                    </Field>
                  ) : null}
                  {initialRow?.previousSecretExpiresAt ? (
                    // 服务端与浏览器时区不同，时间文字以浏览器为准
                    <p className="text-sm text-muted-foreground" suppressHydrationWarning>
                      {t('oauth2Clients.previousSecretUntil')} {new Date(initialRow.previousSecretExpiresAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en')}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {/* 收起时也要能看到并聚焦里面的错误 */}
              <details open={Object.keys(ttlRanges).some((key) => key in errors) || undefined} className="rounded-xl border border-border p-4">
                <summary className="text-sm font-medium">{t('oauth2Clients.sectionAdvanced')}</summary>
                <div className="mt-4 grid gap-5 sm:grid-cols-3">
                  {number('accessTokenTtlSeconds', t('oauth2Clients.accessTokenTtl'), t('oauth2Clients.hintAccessTtl'))}
                  {number('refreshTokenTtlDays', t('oauth2Clients.refreshTokenTtl'), t('oauth2Clients.hintRefreshTtl'))}
                  {number('authorizationCodeTtlMinutes', t('oauth2Clients.authCodeTtl'), t('oauth2Clients.hintCodeTtl'))}
                </div>
              </details>
            </Section>

            <Section {...sections[3]} title={sections[3].label}>
              <div className="flex items-start gap-4">
                {/^https:\/\//i.test(form.logoUrl.trim()) ? (
                  // 图标是接入方的外部地址，不走图片优化代理
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={form.logoUrl}
                    src={form.logoUrl.trim()}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="size-16 shrink-0 rounded-xl border border-border bg-card object-contain"
                    onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                  />
                ) : null}
                <div className="min-w-0 flex-1">{url('logoUrl', t('oauth2Clients.logoUrl'), t('oauth2Clients.hintLogo'))}</div>
              </div>
              {url('clientUri', t('oauth2Clients.clientUri'))}
              <div className="grid gap-5 sm:grid-cols-2">
                {url('policyUri', t('oauth2Clients.policyUri'))}
                {url('tosUri', t('oauth2Clients.tosUri'))}
              </div>
            </Section>
          </fieldset>

          {canWrite ? (
            <div className="glass glass-strong sticky bottom-4 z-10 mt-6 space-y-3 rounded-2xl p-3 sm:px-4">
              <FormAlert>{error || (errorCount > 0 ? t('ui.unsavedFields', { count: errorCount }) : '')}</FormAlert>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
                <p role="status" className="col-span-2 text-[0.8125rem] text-muted-foreground sm:mr-auto sm:self-center">{dirty && !busy ? t('console.unsaved') : ''}</p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!dirty || busy}
                  onClick={() => {
                    setForm(base)
                    setErrors({})
                    setError('')
                  }}
                >
                  {t('console.discard')}
                </Button>
                <Button type="submit" loading={busy} disabled={Boolean(issued) || (mode === 'edit' && !dirty)}>{busy ? t('experience.saving') : t('common.save')}</Button>
              </div>
            </div>
          ) : null}
        </form>
      </div>
    </div>
  )
}
