'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n/context'
import { Button } from '@/components/ui/button'
import { BrandMark } from '@/components/layout/brand-mark'
import { sectionForPath } from '@/components/layout/nav-config'
import { SIDEBAR_NAV_ACCESS, sidebarTenantLinkVisible } from '@/lib/tenant-dashboard-nav-permissions'

type SidebarNavProps = {
  /** 点击导航链接后回调（用于关闭移动端抽屉） */
  onLinkClick?: () => void
  /** 传入时显示关闭按钮（移动端抽屉） */
  onClose?: () => void
  /** 桌面侧栏收起：仅图标 */
  collapsed?: boolean
  /** 桌面端展开/收起（移动端不传） */
  onToggleCollapse?: () => void
}

const groups = [
  { label: 'experience.groupOrg', paths: ['/', '/organizations/current', '/users'] },
  { label: 'experience.groupApps', paths: ['/applications', '/features', '/permissions', '/roles'] },
  { label: 'experience.groupAccount', paths: ['/profile'] },
  { label: 'experience.groupPlatform', paths: ['/platform', '/system-config'] },
]

export function SidebarNav({ onLinkClick, onClose, collapsed = false, onToggleCollapse }: SidebarNavProps) {
  const pathname = usePathname()
  const { t } = useI18n()
  const { data: session } = useSession()

  const items: { href: string; labelKey: string }[] = SIDEBAR_NAV_ACCESS.filter((row) =>
    sidebarTenantLinkVisible(row, session)
  ).map(({ href, labelKey }) => ({ href, labelKey }))
  if (session?.isPlatformAdmin === true) items.push({ href: '/platform', labelKey: 'nav.platform' })

  const visibleGroups = groups
    .map((group) => ({
      label: group.label,
      items: group.paths.flatMap((href) => items.find((item) => item.href === href) ?? []),
    }))
    .filter((group) => group.items.length > 0)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn('flex h-16 shrink-0 items-center gap-3', collapsed ? 'justify-center' : 'pl-4 pr-2')}>
        <BrandMark />
        <span className={cn('min-w-0 flex-1 truncate text-base font-semibold', collapsed && 'sr-only')}>
          {t('nav.brand')}
        </span>
        {onClose ? (
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label={t('common.closeMenu')}>
            <X className="size-5" aria-hidden />
          </Button>
        ) : null}
      </div>
      <nav aria-label={t('ui.mainNav')} className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2.5 pb-3">
        {visibleGroups.map((group, index) => (
          <div key={group.label} className={cn(index > 0 && (collapsed ? 'mt-2 border-t border-foreground/10 pt-2' : 'mt-4'))}>
            <p className={cn('px-3 pb-1.5 pt-1 text-xs font-medium text-muted-foreground', collapsed && 'sr-only')}>
              {t(group.label)}
            </p>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const { icon: Icon, tone } = sectionForPath(item.href)
                const isActive = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href))
                const label = t(item.labelKey)
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      data-tone={tone}
                      onClick={onLinkClick}
                      aria-current={isActive ? 'page' : undefined}
                      title={collapsed ? label : undefined}
                      className={cn(
                        'flex min-h-11 items-center rounded-xl text-sm transition-colors focus-visible:outline-offset-[-2px] lg:min-h-10',
                        collapsed ? 'justify-center' : 'gap-3 px-3',
                        isActive
                          ? 'bg-tone-soft font-semibold text-tone'
                          : 'text-muted-foreground hover:bg-foreground/6 hover:text-foreground'
                      )}
                    >
                      <Icon className="size-[1.125rem] shrink-0 text-tone" aria-hidden />
                      <span className={cn('min-w-0 truncate', collapsed && 'sr-only')}>{label}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </nav>
      {onToggleCollapse ? (
        <div className={cn('flex shrink-0 border-t border-foreground/10 p-2.5', collapsed ? 'justify-center' : 'justify-end')}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onToggleCollapse}
            aria-label={t(collapsed ? 'nav.expandSidebar' : 'nav.collapseSidebar')}
            title={t(collapsed ? 'nav.expandSidebar' : 'nav.collapseSidebar')}
          >
            {collapsed ? <ChevronRight className="size-4" aria-hidden /> : <ChevronLeft className="size-4" aria-hidden />}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
