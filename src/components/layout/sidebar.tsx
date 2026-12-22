'use client'

import { cn } from '@/lib/utils'
import { SidebarNav } from '@/components/layout/sidebar-nav'

type SidebarProps = {
  collapsed: boolean
  onToggleCollapsed: () => void
}

/** 桌面端玻璃侧栏；1024 以下由 AppShell 内抽屉承载 */
export function Sidebar({ collapsed, onToggleCollapsed }: SidebarProps) {
  return (
    <aside
      className={cn(
        'glass my-3 ml-3 hidden shrink-0 flex-col overflow-hidden rounded-3xl transition-[width] duration-220 ease-out lg:flex',
        collapsed ? 'w-[4.5rem]' : 'w-60'
      )}
    >
      <SidebarNav collapsed={collapsed} onToggleCollapse={onToggleCollapsed} />
    </aside>
  )
}
