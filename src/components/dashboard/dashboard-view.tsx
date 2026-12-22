'use client'

import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { ChevronRight, CircleCheck } from 'lucide-react'
import { PageShell, PageHeader } from '@/components/layout/page-shell'
import { sectionForPath } from '@/components/layout/nav-config'
import { useManagementAccess } from '@/components/tenant/management-access'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { SIDEBAR_NAV_ACCESS, sidebarTenantLinkVisible } from '@/lib/tenant-dashboard-nav-permissions'

export function DashboardView({ tenantName, userCount, roleCount, appCount, appsWithoutLogin, pendingInvitations, ownerTransfer }: {
  tenantName: string
  userCount: number
  roleCount: number
  appCount: number
  appsWithoutLogin: number
  pendingInvitations: number
  ownerTransfer: boolean
}) {
  const { t } = useI18n()
  const { data: session } = useSession()
  const { can } = useManagementAccess()
  const visible = (href: string) => {
    const row = SIDEBAR_NAV_ACCESS.find((item) => item.href === href.split('?')[0])
    return row !== undefined && sidebarTenantLinkVisible(row, session)
  }

  const attention = [
    { show: ownerTransfer, href: '/organizations/current', title: t('console.todoTransfer'), description: t('console.todoTransferDesc') },
    {
      show: appsWithoutLogin > 0 && can(PermissionCodes.APPLICATION_READ) && can(PermissionCodes.OAUTH_CLIENT_READ),
      href: '/applications?login=none',
      title: t('console.todoLogin', { count: appsWithoutLogin }),
      description: t('console.todoLoginDesc'),
    },
    {
      show: pendingInvitations > 0 && can(PermissionCodes.USER_READ),
      href: '/users?tab=invitations&status=pending',
      title: t('console.todoInvites', { count: pendingInvitations }),
      description: t('console.todoInvitesDesc'),
    },
  ].filter((item) => item.show)

  const stats = [
    { titleKey: 'dashboard.statUsers', value: userCount, href: '/users' },
    { titleKey: 'dashboard.statApps', value: appCount, href: '/applications' },
    { titleKey: 'dashboard.statRoles', value: roleCount, href: '/roles' },
  ]

  const tasks = [
    { href: '/applications', key: 'nextApps' },
    { href: '/users', key: 'nextMembers' },
    { href: '/roles', key: 'nextRoles' },
    { href: '/profile?tab=security', key: 'nextSecurity' },
  ].filter((task) => visible(task.href))

  return (
    <PageShell>
      <PageHeader title={tenantName || t('dashboard.title')} description={t('dashboard.subtitle')} />

      <section aria-labelledby="attention" className="soft-card min-w-0">
        <h2 id="attention" className="px-4 pb-3 pt-5 text-base font-semibold leading-6 sm:px-6">{t('console.todoTitle')}</h2>
        {attention.length > 0 ? (
          <ul className="divide-y divide-border pb-2">
            {attention.map((item) => {
              const { icon: Icon, tone } = sectionForPath(item.href.split('?')[0])
              return (
                <li key={item.href} data-tone={tone}>
                  <Link href={item.href} className="flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-foreground/4 focus-visible:outline-offset-[-2px] sm:px-6">
                    <span className="app-tone-tile size-10"><Icon className="size-5" aria-hidden /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{item.title}</span>
                      <span className="block text-sm leading-[1.375rem] text-muted-foreground">{item.description}</span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="flex items-center gap-2 px-4 pb-5 text-sm text-muted-foreground sm:px-6">
            <CircleCheck className="size-4 shrink-0 text-success" aria-hidden />
            {t('console.todoNone')}
          </p>
        )}
      </section>

      <ul className="grid grid-cols-3 gap-3 sm:gap-4">
        {stats.map((stat) => {
          const { icon: Icon, tone } = sectionForPath(stat.href)
          const content = (
            <>
              <span className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                {t(stat.titleKey)}
                <Icon className="hidden size-5 shrink-0 text-tone sm:block" aria-hidden />
              </span>
              <span className="text-2xl font-semibold tabular-nums leading-9 sm:text-3xl">{stat.value}</span>
            </>
          )
          const layout = 'soft-card flex h-full flex-col gap-2 p-4 sm:p-5'
          return (
            <li key={stat.titleKey} data-tone={tone}>
              {visible(stat.href) ? <Link href={stat.href} className={`${layout} app-card-link`}>{content}</Link> : <div className={layout}>{content}</div>}
            </li>
          )
        })}
      </ul>

      {tasks.length > 0 ? (
        <section aria-labelledby="next-actions" className="space-y-3">
          <h2 id="next-actions" className="text-base font-semibold leading-6">{t('console.shortcuts')}</h2>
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
