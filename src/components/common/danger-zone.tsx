'use client'

import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useI18n } from '@/i18n/context'

/** 详情页最底部集中放置的危险操作 */
export function DangerZone({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  return (
    <Card className="border-danger/35 [--glow:0%]">
      <CardHeader><CardTitle>{t('console.dangerTitle')}</CardTitle></CardHeader>
      <CardContent><div className="divide-y divide-border">{children}</div></CardContent>
    </Card>
  )
}

export function DangerAction({ title, description, action, danger = true, disabled = false, onClick }: {
  title: string
  description: string
  action: string
  danger?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <div className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-[0.8125rem] leading-5 text-muted-foreground">{description}</p>
      </div>
      <Button variant="outline" disabled={disabled} className={danger ? 'border-danger/50 text-danger hover:border-danger hover:bg-danger-soft' : undefined} onClick={onClick}>{action}</Button>
    </div>
  )
}
