'use client'

import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { PageHeader } from '@/components/layout/page-shell'
import { rememberedListHref } from '@/hooks/use-list-view'
import { useI18n } from '@/i18n/context'
import { cn } from '@/lib/utils'

/** 详情页顶部：返回列表的面包屑、名称、状态和主操作 */
export function DetailHeader({ listHref, listLabel, title, badges, description, actions }: {
  listHref: string
  listLabel: string
  title: string
  badges?: ReactNode
  description?: ReactNode
  actions?: ReactNode
}) {
  const { t } = useI18n()
  const router = useRouter()

  function backToList(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    router.push(rememberedListHref(listHref))
  }

  return (
    <div className="space-y-2">
      <nav aria-label={t('ui.breadcrumb')} className="flex min-w-0 items-center gap-2 text-[0.8125rem] leading-5 text-muted-foreground">
        <Link href={listHref} onClick={backToList} className="-my-1 shrink-0 rounded py-1 underline-offset-4 hover:text-foreground hover:underline">{listLabel}</Link>
        <span aria-hidden>/</span>
        <span className="truncate text-foreground" aria-current="page">{title}</span>
      </nav>
      <PageHeader
        title={<span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"><span className="min-w-0 break-words">{title}</span>{badges}</span>}
        description={description}
        actions={actions}
      />
    </div>
  )
}

/** 链接形式的标签页，可以刷新、收藏和后退；手机上横向滑动 */
export function TabNav({ label, tabs }: { label: string; tabs: { href: string; label: string; active: boolean; count?: number }[] }) {
  const list = useRef<HTMLElement>(null)
  const active = tabs.find((tab) => tab.active)?.href

  useEffect(() => {
    const nav = list.current
    const current = nav?.querySelector<HTMLElement>('[aria-current="page"]')
    if (nav && current) nav.scrollLeft = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2
  }, [active])

  return (
    <nav ref={list} aria-label={label} className="relative -mx-4 flex overflow-x-auto border-b border-border px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={tab.active ? 'page' : undefined}
          className={cn(
            '-mb-px flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-4 text-sm transition-colors focus-visible:outline-offset-[-2px]',
            tab.active ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
          )}
        >
          {tab.label}
          {tab.count === undefined ? null : <span className="tabular-nums">{tab.count}</span>}
        </Link>
      ))}
    </nav>
  )
}
