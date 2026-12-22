'use client'

import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { CreateOrganizationForm } from '@/components/tenant/create-organization-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { PageShell } from '@/components/layout/page-shell'
import { useI18n } from '@/i18n/context'

/** 已登录但未加入任何租户（且非平台管理员）时的引导页 */
export default function NoTenantPage() {
  const { data: session } = useSession()
  const { t } = useI18n()

  return (
    <PageShell mainVariant="narrow">
      <>
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">{t('noTenant.title')}</CardTitle>
            <CardDescription className="leading-[1.375rem]">
              {t('noTenant.description')}
              {session?.user?.email ? (
                <span className="mt-2 block font-mono text-xs text-foreground/80">{session.user.email}</span>
              ) : null}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-8">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl bg-muted p-4">
                <p className="text-sm font-semibold text-foreground">{t('noTenant.stepInviteTitle')}</p>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t('noTenant.stepInviteBody')}</p>
                <Button asChild variant="outline" className="mt-3"><Link href="/invitations">{t('noTenant.stepInviteTitle')}</Link></Button>
              </div>
              <div className="rounded-xl bg-muted p-4">
                <p className="text-sm font-semibold text-foreground">{t('noTenant.stepSelfTitle')}</p>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t('noTenant.stepSelfBody')}</p>
              </div>
            </div>

            <div className="space-y-4 border-t border-border pt-6">
              <CreateOrganizationForm />
            </div>

            <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:gap-3">
              <Button variant="outline" asChild>
                <Link href="/profile">{t('noTenant.manageAccount')}</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </>
    </PageShell>
  )
}
