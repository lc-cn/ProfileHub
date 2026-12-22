'use client'

import type { ReactNode } from 'react'
import { CloudAlert, SearchX, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n/context'
import { cn } from '@/lib/utils'

/** 空、无结果、出错等状态的统一版式 */
export function StatePanel({ icon: Icon, title, description, action, role, danger = false }: {
  icon: LucideIcon
  title: string
  description?: string
  action?: ReactNode
  role?: 'alert' | 'status'
  danger?: boolean
}) {
  return (
    <div role={role} className="flex flex-col items-center gap-4 px-4 py-12 text-center">
      <span className={cn('app-tone-tile size-12', danger && 'bg-danger-soft! text-danger!')}>
        <Icon className="size-6" aria-hidden />
      </span>
      <div className="max-w-sm space-y-1">
        <p className="text-base font-semibold">{title}</p>
        {description ? <p className="text-sm leading-[1.375rem] text-muted-foreground">{description}</p> : null}
      </div>
      {action}
    </div>
  )
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n()
  return (
    <StatePanel
      icon={CloudAlert}
      danger
      role="alert"
      title={t('ui.loadFailTitle')}
      description={t('ui.loadFailHint')}
      action={<Button variant="outline" onClick={onRetry}>{t('ui.retry')}</Button>}
    />
  )
}

export function NoResults({ onClear }: { onClear: () => void }) {
  const { t } = useI18n()
  return (
    <StatePanel
      icon={SearchX}
      role="status"
      title={t('experience.noResults')}
      description={t('experience.searchHint')}
      action={<Button variant="outline" onClick={onClear}>{t('experience.clearSearch')}</Button>}
    />
  )
}

/** 首次加载时的占位，行数接近真实列表 */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  const { t } = useI18n()
  return (
    <div role="status" className="space-y-2">
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-4 py-3 md:px-4" aria-hidden>
          <span className="app-skeleton h-4 w-32" />
          <span className="app-skeleton hidden h-4 flex-1 md:block" />
          <span className="app-skeleton ml-auto h-6 w-16 rounded-full" />
        </div>
      ))}
    </div>
  )
}
