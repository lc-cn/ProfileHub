'use client'

import type { ReactNode } from 'react'
import { BrandMark } from '@/components/layout/brand-mark'
import { Preferences } from '@/components/layout/preferences'
import { useI18n } from '@/i18n/context'
import { cn } from '@/lib/utils'

/** 登录、验证、授权等控制台外页面的统一外框 */
export function AuthFrame({ title, description, children, footer, wide = false }: {
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  const { t } = useI18n()
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <span className="flex min-w-0 items-center gap-2.5 font-semibold">
          <BrandMark className="size-8" />
          <span className="truncate max-[359px]:sr-only">{t('nav.brand')}</span>
        </span>
        <Preferences />
      </header>
      <main className={cn('mx-auto flex w-full flex-1 flex-col justify-center gap-6 px-4 pb-16 pt-4', wide ? 'max-w-xl' : 'max-w-md')}>
        <div className="glass glass-strong rounded-3xl p-5 sm:p-8">
          <h1 className="break-words text-2xl font-semibold leading-8">{title}</h1>
          {description ? <p className="mt-1.5 text-sm leading-[1.375rem] text-muted-foreground">{description}</p> : null}
          <div className="mt-6">{children}</div>
        </div>
        {footer}
      </main>
    </div>
  )
}

export function AuthFallback() {
  const { t } = useI18n()
  return (
    <div role="status" className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 px-4">
      <span className="sr-only">{t('common.loading')}</span>
      <div className="app-skeleton h-8 w-40" aria-hidden />
      <div className="app-skeleton h-64 rounded-3xl" aria-hidden />
    </div>
  )
}
