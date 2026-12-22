'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'
import { docsNavItems, isDocsNavActive } from '@/lib/docs-nav'

export function DocsHeaderNav() {
  const pathname = usePathname()

  return (
    <nav
      className="-mx-1 flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto overscroll-x-contain px-1 pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      aria-label="文档导航"
    >
      {docsNavItems.map((item) => {
        const active = isDocsNavActive(pathname, item.href)
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex min-h-10 shrink-0 items-center rounded-lg px-3 text-sm transition-colors focus-visible:outline-offset-[-2px]',
              active
                ? 'bg-tone-soft font-medium text-tone'
                : 'text-muted-foreground hover:bg-foreground/6 hover:text-foreground'
            )}
          >
            {item.label}
          </Link>
        )
      })}
    </nav>
  )
}
