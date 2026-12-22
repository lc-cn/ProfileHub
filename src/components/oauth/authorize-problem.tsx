'use client'

import { ArrowRight, RotateCw } from 'lucide-react'
import { CopyButton } from '@/components/common/copy-button'
import { AuthFrame } from '@/components/layout/auth-frame'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n/context'
import type { RedirectUriMismatch } from '@/lib/oauth2/client-uris'
import type { AuthorizeProblem } from '@/lib/oauth2/validate-authorize'

function Address({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <dt className="text-[0.8125rem] leading-5 text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-xs">{value}</dd>
    </div>
  )
}

/** 授权请求有误时给人看的说明：先告诉普通用户怎么办，再给管理员可以直接照着改的内容 */
export function AuthorizeProblemView({ code, application, clientId, received, signedIn, retryUrl, manage }: {
  code: AuthorizeProblem['code']
  application: { name: string; logoUrl: string | null; homeUrl: string | null } | null
  clientId: string | null
  /** 应用发来的回调地址。没有核对通过，只能当文字显示 */
  received: string | null
  signedIn: boolean
  retryUrl: string
  /** 只有能查看这个应用接入参数的人才有 */
  manage: (RedirectUriMismatch & { settingsUrl: string; registered: string[] }) | null
}) {
  const { t } = useI18n()
  const app = application?.name ?? t('oauthProblem.thisApp')
  const temporary = code === 'server_error'
  const report = [
    t(`oauthProblem.${code}`, { app }),
    application && `${t('oauth2Clients.colName')}: ${application.name}`,
    clientId && `Client ID: ${clientId}`,
    received && `${t('oauthProblem.received')}: ${received}`,
  ].filter(Boolean).join('\n')

  return (
    <AuthFrame application={application?.logoUrl ? { ...application, host: '' } : null} wide={manage !== null} title={t(temporary ? 'oauthProblem.temporaryTitle' : 'oauthProblem.title', { app })} description={t(`oauthProblem.${code}`, { app })}>
      <div className="space-y-6">
        {manage ? (
          <section aria-labelledby="fix-title" className="space-y-4">
            <h2 id="fix-title" className="text-base font-semibold">{t('oauthProblem.fixTitle')}</h2>
            <p className="text-sm leading-[1.375rem]">{t(`oauthProblem.mismatch_${manage.kind}`)}</p>
            <dl className="space-y-4">
              <Address label={t('oauthProblem.received')} value={received ?? ''} />
              <Address
                label={t(manage.closest ? 'oauthProblem.closest' : 'oauthProblem.registered')}
                value={manage.closest ?? (manage.registered.join('\n') || '—')}
              />
            </dl>
            <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem] text-warning">{t('oauthProblem.verifyHost')}</p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button asChild className="sm:flex-1"><a href={manage.settingsUrl}>{t('oauthProblem.openSettings')}<ArrowRight className="size-4" aria-hidden /></a></Button>
              <CopyButton size="default" value={received ?? ''} label={t('oauthProblem.copyReceived')} text={t('oauthProblem.copyReceived')} />
            </div>
          </section>
        ) : temporary ? null : (
          <section aria-labelledby="next-title" className="space-y-3">
            <h2 id="next-title" className="text-base font-semibold">{t('oauthProblem.nextTitle')}</h2>
            <p className="text-sm leading-[1.375rem]">{t('oauthProblem.next')}</p>
            <CopyButton size="default" value={report} label={t('oauthProblem.copyReport')} text={t('oauthProblem.copyReport')} />
          </section>
        )}

        <div className="flex flex-col gap-3 border-t border-border pt-5">
          <Button asChild variant="outline" className="w-full"><a href={retryUrl}><RotateCw className="size-4" aria-hidden />{t(manage ? 'oauthProblem.retryFixed' : 'oauthProblem.retry')}</a></Button>
          {application?.homeUrl ? (
            <Button asChild variant="ghost" className="w-full text-muted-foreground"><a href={application.homeUrl} rel="noreferrer">{t('oauthProblem.backToApp', { app })}</a></Button>
          ) : null}
        </div>

        {code === 'redirect_uri' && !manage ? (
          <p className="text-[0.8125rem] leading-5 text-muted-foreground">
            {t(signedIn ? 'oauthProblem.adminSwitch' : 'oauthProblem.adminSignIn')}{' '}
            {signedIn ? null : (
              <a href={`/login?callbackUrl=${encodeURIComponent(retryUrl)}`} className="text-foreground underline underline-offset-4">{t('login.signIn')}</a>
            )}
          </p>
        ) : null}
        {manage ? null : (
          <details className="text-sm">
            <summary className="text-muted-foreground">{t('oauthProblem.details')}</summary>
            <p className="mt-2 whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-xs">{report}</p>
          </details>
        )}
      </div>
    </AuthFrame>
  )
}
