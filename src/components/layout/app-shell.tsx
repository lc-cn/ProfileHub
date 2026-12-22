'use client'

import { useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Sidebar } from '@/components/layout/sidebar'
import { SidebarNav } from '@/components/layout/sidebar-nav'
import { AppNavbar } from '@/components/layout/app-navbar'
import { MfaEncouragementBanner } from '@/components/layout/mfa-encouragement-banner'
import { MfaRecoveryBanner } from '@/components/layout/mfa-recovery-banner'
import { sectionForPath } from '@/components/layout/nav-config'
import { DialogOverlay } from '@/components/ui/dialog'
import { useSidebarCollapsed } from '@/hooks/use-sidebar-collapsed'
import { useI18n } from '@/i18n/context'

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const pathname = usePathname()
  const { effectiveCollapsed, toggleCollapsed } = useSidebarCollapsed()
  // 记住抽屉是在哪个页面打开的，换页后自然关闭
  const [navOpenAt, setNavOpenAt] = useState<string | null>(null)
  const closeNav = () => setNavOpenAt(null)

  return (
    <div className="flex h-dvh min-w-0 overflow-clip">
      <a
        href="#main-content"
        className="sr-only z-[60] rounded-lg bg-card px-4 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        {t('ui.skipToContent')}
      </a>
      <Sidebar collapsed={effectiveCollapsed} onToggleCollapsed={toggleCollapsed} />

      <DialogPrimitive.Root open={navOpenAt === pathname} onOpenChange={(open) => setNavOpenAt(open ? pathname : null)}>
        <DialogPrimitive.Portal>
          <DialogOverlay className="lg:hidden" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="glass glass-strong fixed inset-y-2 left-2 z-50 flex w-[min(19rem,calc(100vw-4rem))] flex-col overflow-hidden rounded-3xl shadow-float duration-220 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left data-[state=closed]:duration-120 lg:hidden"
          >
            <DialogPrimitive.Title className="sr-only">{t('ui.mainNav')}</DialogPrimitive.Title>
            <SidebarNav onClose={closeNav} onLinkClick={closeNav} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      {/* 顶栏放在滚动容器内，内容从玻璃下方滚过 */}
      <div className="relative min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-y-contain scroll-pb-36 scroll-pt-20 [scrollbar-gutter:stable]">
        <AppNavbar onOpenMobileNav={() => setNavOpenAt(pathname)} />
        <main id="main-content" tabIndex={-1} data-tone={sectionForPath(pathname).tone} className="min-w-0 outline-none">
          <MfaRecoveryBanner />
          <MfaEncouragementBanner />
          {children}
        </main>
      </div>
    </div>
  )
}
