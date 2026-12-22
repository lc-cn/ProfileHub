'use client'

import { useState, type ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { FormAlert } from '@/components/common/form-dialog'
import { useI18n } from '@/i18n/context'
import { useErrorText } from '@/hooks/use-error-text'

type Confirmation = { title: string; description: ReactNode; action: string; busyAction?: string; destructive?: boolean }

/** 二次确认。请求完成前不关闭，失败原因留在弹窗内；onConfirm 抛错即视为失败 */
export function ConfirmDialog({ confirmation, onClose, onConfirm }: {
  confirmation: Confirmation | null
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 关闭动画期间继续显示原来的内容
  const [shown, setShown] = useState(confirmation)
  if (confirmation && confirmation !== shown) setShown(confirmation)

  function close() {
    if (busy) return
    setError('')
    onClose()
  }

  async function confirm() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      onClose()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AlertDialog open={confirmation !== null} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{shown?.title}</AlertDialogTitle>
          <AlertDialogDescription>{shown?.description}</AlertDialogDescription>
          <FormAlert>{error}</FormAlert>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t('common.cancel')}</AlertDialogCancel>
          <Button variant={shown?.destructive === false ? 'default' : 'destructive'} loading={busy} onClick={() => void confirm()}>
            {busy ? shown?.busyAction ?? t('ui.deleting') : shown?.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
