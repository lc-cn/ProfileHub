import type { ReactNode } from 'react'
import Link from 'next/link'
import { DocsHeaderNav } from '@/components/docs/docs-header-nav'
import { BrandMark } from '@/components/layout/brand-mark'
import { Preferences } from '@/components/layout/preferences'
import { Button } from '@/components/ui/button'

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div data-tone="coral" className="min-h-dvh">
      <header className="sticky top-0 z-30 px-3 pt-3 sm:px-6 lg:px-8">
        <div className="glass mx-auto flex max-w-[80rem] flex-col gap-1 rounded-2xl px-3 py-2 lg:flex-row lg:items-center lg:gap-6">
          <div className="flex items-center justify-between gap-3">
            <Link href="/docs" className="flex shrink-0 items-center gap-2.5 rounded-lg font-semibold">
              <BrandMark className="size-8" />
              <span className="max-[359px]:sr-only">产品文档</span>
            </Link>
            <div className="flex items-center gap-2 lg:hidden">
              <Preferences className="max-sm:hidden" />
              <Button asChild size="sm" variant="outline"><Link href="/login">登录</Link></Button>
            </div>
          </div>
          <DocsHeaderNav />
          <div className="ml-auto hidden items-center gap-3 lg:flex">
            <Preferences />
            <Button asChild size="sm" variant="outline"><Link href="/login">登录</Link></Button>
          </div>
        </div>
      </header>
      <main className="min-w-0">{children}</main>
    </div>
  )
}
