'use client'

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { sectionForPath } from '@/components/layout/nav-config'
import { cn } from '@/lib/utils'

export type PageMainVariant = 'wide' | 'narrow'

/**
 * 主内容版心：`wide` 列表/表格全宽策略；`narrow` 表单与引导定宽居中（globals `.app-page--narrow`）。
 */
export function PageMain({
  children,
  className,
  variant = 'wide',
}: {
  children: ReactNode
  className?: string
  variant?: PageMainVariant
}) {
  return (
    <div
      data-page-main={variant}
      className={cn(
        'app-page',
        variant === 'narrow' && 'app-page--narrow',
        className
      )}
    >
      {children}
    </div>
  )
}

/**
 * 应用内页统一容器：最大宽度、页边距、区块纵向节奏（与 globals.css `.app-page` 配套）。
 * 等价于 `<PageMain variant={mainVariant} …>`。
 */
export function PageShell({
  children,
  className,
  mainVariant = 'wide',
}: {
  children: ReactNode
  className?: string
  /** 版心宽窄（默认全站列表类 wide） */
  mainVariant?: PageMainVariant
}) {
  return (
    <PageMain variant={mainVariant} className={className}>
      {children}
    </PageMain>
  )
}

/** 页顶标题区：标题、副文案、主操作（与 `.app-page-header` 配套） */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  const { icon: Icon } = sectionForPath(usePathname())
  return (
    <header className={cn('app-page-header', className)}>
      <div className="flex min-w-0 items-start gap-3.5">
      <span className="app-tone-tile size-10 sm:size-12">
        <Icon className="size-5 sm:size-6" aria-hidden />
      </span>
      <div className="min-w-0 space-y-1">
        <h1 className="app-page-title">{title}</h1>
        {description != null ? (
          typeof description === 'string' ? (
            <p className="app-page-desc">{description}</p>
          ) : (
            <div className="app-page-desc">{description}</div>
          )
        ) : null}
      </div>
      </div>
      {actions ? <div className="app-page-header-actions">{actions}</div> : null}
    </header>
  )
}
