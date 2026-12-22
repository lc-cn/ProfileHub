'use client'

import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { SIDEBAR_NAV_ACCESS, sidebarTenantLinkVisible } from '@/lib/tenant-dashboard-nav-permissions'
import { PageShell, PageHeader } from '@/components/layout/page-shell'
import { useI18n } from '@/i18n/context'
import { sectionForPath } from '@/components/layout/nav-config'
import { ChevronRight } from 'lucide-react'

export function DashboardView({
  tenantName,
  userCount,
  roleCount,
  permissionCount,
  appCount,
}: {
  tenantName: string
  userCount: number
  roleCount: number
  permissionCount: number
  appCount: number
}) {
  const { t } = useI18n()
  const { data: session } = useSession()
  const tasks = [
    { href: '/applications', key: 'nextApps' },
    { href: '/users', key: 'nextMembers' },
    { href: '/roles', key: 'nextRoles' },
    { href: '/profile?tab=security', key: 'nextSecurity' },
  ].filter(task => {
    const row = SIDEBAR_NAV_ACCESS.find(row => row.href === task.href.split('?')[0])
    return row && sidebarTenantLinkVisible(row, session)
  })

  const stats = [
    { titleKey: 'dashboard.statUsers', value: userCount, href: '/users' },
    { titleKey: 'dashboard.statApps', value: appCount, href: '/applications' },
    { titleKey: 'dashboard.statRoles', value: roleCount, href: '/roles' },
    { titleKey: 'dashboard.statPermissions', value: permissionCount, href: '/permissions' },
  ]

  return (
    <PageShell>
      <PageHeader
        title={tenantName || t('dashboard.title')}
        description={t('dashboard.subtitle')}
      />

      <dl className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {stats.map((stat) => {
          const { icon: Icon, tone } = sectionForPath(stat.href)
          return (
            <div key={stat.titleKey} data-tone={tone} className="soft-card flex flex-col gap-3 p-4 sm:p-5">
              <dt className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                {t(stat.titleKey)}
                <Icon className="size-5 shrink-0 text-tone" aria-hidden />
              </dt>
              <dd className="text-3xl font-semibold tabular-nums leading-9">{stat.value}</dd>
            </div>
          )
        })}
      </dl>

      {tasks.length > 0 ? (
        <section aria-labelledby="next-actions" className="space-y-3">
          <h2 id="next-actions" className="text-base font-semibold leading-6">{t('experience.nextTitle')}</h2>
          <div className="grid gap-3 sm:gap-4 md:grid-cols-2">
            {tasks.map((task) => {
              const { icon: Icon, tone } = sectionForPath(task.href.split('?')[0])
              return (
                <Link key={task.href} href={task.href} data-tone={tone} className="soft-card app-card-link flex items-center gap-4 p-4 sm:p-5">
                  <span className="app-tone-tile size-11"><Icon className="size-5" aria-hidden /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{t(`experience.${task.key}`)}</span>
                    <span className="mt-0.5 block text-sm leading-[1.375rem] text-muted-foreground">{t(`experience.${task.key}Desc`)}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              )
            })}
          </div>
        </section>
      ) : null}
    </PageShell>
  )
}
