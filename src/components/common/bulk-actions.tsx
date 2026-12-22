'use client'

import { useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { Selection } from '@/hooks/use-selection'
import { useErrorText } from '@/hooks/use-error-text'
import { useI18n } from '@/i18n/context'

/** 勾选后出现在列表底部的操作条 */
export function BulkBar({ selection, children }: { selection: Selection; children: ReactNode }) {
  const { t } = useI18n()
  const count = selection.ids.length
  return (
    <>
      <p role="status" className="sr-only">{count > 0 ? t('console.selected', { count }) : ''}</p>
      {count > 0 ? (
        <div className="glass glass-strong sticky bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 mx-auto flex w-full items-center gap-2 rounded-2xl p-2 pl-4 shadow-float duration-160 animate-in fade-in-0 slide-in-from-bottom-2 sm:w-auto">
          <span className="mr-auto whitespace-nowrap text-sm font-medium tabular-nums sm:mr-4">{t('console.selected', { count })}</span>
          {children}
          <Button variant="ghost" size="icon" aria-label={t('console.clearSelection')} title={t('console.clearSelection')} onClick={selection.clear}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      ) : null}
    </>
  )
}

export type BulkItem = { id: string; name: string }
type Failure = BulkItem & { reason: string }

/** 逐项执行批量操作：显示进度，失败的留下原因，可以只重试失败的 */
export function BulkConfirmDialog({ items, title, description, action, onRun, onFinish, onClose }: {
  /** null 表示关闭 */
  items: BulkItem[] | null
  title: string
  description: string
  action: string
  onRun: (item: BulkItem) => Promise<void>
  /** 每轮结束后调用，failedIds 为空表示全部成功 */
  onFinish: (failedIds: string[], doneCount: number) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [done, setDone] = useState<number | null>(null)
  const [failures, setFailures] = useState<Failure[]>([])
  const [shown, setShown] = useState<BulkItem[]>([])
  if (items && items !== shown && done === null && failures.length === 0) setShown(items)
  const busy = done !== null
  const pending: BulkItem[] = failures.length > 0 ? failures : shown

  function close() {
    if (busy) return
    setFailures([])
    onClose()
  }

  async function run() {
    const queue = pending
    const failed: Failure[] = []
    setDone(0)
    for (const [index, item] of queue.entries()) {
      try {
        await onRun(item)
      } catch (failure) {
        failed.push({ id: item.id, name: item.name, reason: errorText(failure) })
      }
      setDone(index + 1)
    }
    setDone(null)
    setFailures(failed)
    onFinish(failed.map(({ id }) => id), queue.length - failed.length)
    if (failed.length === 0) onClose()
  }

  return (
    <AlertDialog open={items !== null} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {failures.length > 0 && !busy ? t('console.bulkFailed', { count: failures.length }) : description}
          </AlertDialogDescription>
          <ul className="max-h-[40dvh] space-y-1 overflow-y-auto rounded-xl bg-muted px-4 py-3 text-left text-sm">
            {failures.length > 0
              ? failures.map((item) => (
                  <li key={item.id} className="py-0.5"><span className="font-medium">{item.name}</span><span className="block text-danger">{item.reason}</span></li>
                ))
              : pending.slice(0, 5).map((item) => <li key={item.id} className="break-words">{item.name}</li>)}
            {failures.length === 0 && pending.length > 5 ? <li className="text-muted-foreground">{t('console.andMore', { count: pending.length })}</li> : null}
          </ul>
          {busy ? (
            <div className="space-y-2">
              <p role="status" className="text-sm tabular-nums">{t('console.bulkProgress', { done, total: pending.length })}</p>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${(done / pending.length) * 100}%` }} />
              </div>
            </div>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>{t(failures.length > 0 ? 'ui.close' : 'common.cancel')}</Button>
          <Button variant="destructive" loading={busy} onClick={() => void run()}>{failures.length > 0 && !busy ? t('console.retryFailed') : action}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
