'use client'

import { useState } from 'react'
import { getCsrfToken } from 'next-auth/react'
import { AppWindow } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { ListSkeleton, LoadFailed, StatePanel } from '@/components/common/states'
import { ApplicationMark } from '@/components/oauth/application-mark'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import type { ConnectedApp } from '@/lib/oauth2/consent'
import { requestJson } from '@/lib/request-json'

const scopeLabels: Record<string, string> = {
  openid: 'connectedApps.scopeOpenid',
  profile: 'connectedApps.scopeProfile',
  email: 'connectedApps.scopeEmail',
  permissions: 'connectedApps.scopePermissions',
  offline_access: 'connectedApps.scopeOffline',
}

/** 同意过的应用：再次登录时不再询问，可以在这里撤销 */
export function ConnectedAppsCard() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const { data, failed, reload } = useResource<{ applications: ConnectedApp[] }>('/api/profile/applications')
  const [revoking, setRevoking] = useState<ConnectedApp | null>(null)

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('connectedApps.title')}</CardTitle>
        <CardDescription>{t('connectedApps.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {failed ? <LoadFailed onRetry={reload} /> : !data ? <ListSkeleton rows={2} /> : data.applications.length === 0 ? (
          <StatePanel icon={AppWindow} title={t('connectedApps.empty')} description={t('connectedApps.emptyHint')} />
        ) : (
          <ul aria-label={t('connectedApps.title')} className="divide-y divide-border rounded-xl border border-border">
            {data.applications.map((app) => (
              <li key={app.clientId} className="flex flex-wrap items-center gap-3 p-3 sm:flex-nowrap sm:px-4">
                <ApplicationMark logoUrl={app.logoUrl} />
                <div className="min-w-0 flex-1 basis-40">
                  <p className="break-words text-sm font-medium">
                    {app.clientUri ? <a href={app.clientUri} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{app.name}</a> : app.name}
                  </p>
                  <p className="break-words text-[0.8125rem] leading-5 text-muted-foreground">
                    {t('connectedApps.canRead', { scopes: app.scopes.map((scope) => (scopeLabels[scope] ? t(scopeLabels[scope]) : scope)).join(locale === 'zh' ? '、' : ', ') })}
                  </p>
                  {app.createdAt ? <p className="text-[0.8125rem] leading-5 text-muted-foreground">
                    {t('connectedApps.since', { date: new Date(app.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US') })}
                  </p> : null}
                </div>
                <Button type="button" variant="outline" size="sm" className="w-full text-danger sm:w-auto" aria-label={t('connectedApps.revokeApp', { app: app.name })} onClick={() => setRevoking(app)}>
                  {t('connectedApps.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <ConfirmDialog
        confirmation={revoking && {
          title: t('connectedApps.revokeApp', { app: revoking.name }), description: t('connectedApps.revokeConfirm'),
          action: t('connectedApps.revoke'), busyAction: t('connectedApps.revoking'),
        }}
        onClose={() => setRevoking(null)}
        onConfirm={async () => {
          if (!revoking) return
          await requestJson('/api/profile/applications', { method: 'DELETE', body: { clientId: revoking.clientId, csrfToken: await getCsrfToken() } })
          toast({ title: t('connectedApps.revoked') })
          reload()
        }}
      />
    </Card>
  )
}
