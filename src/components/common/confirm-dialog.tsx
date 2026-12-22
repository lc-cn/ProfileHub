'use client'

import { useId, useState, type ReactNode } from 'react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/i18n/context'
import { useErrorText } from '@/hooks/use-error-text'

type Confirmation = { title: string; description: ReactNode; action: string; busyAction?: string; destructive?: boolean; /** 影响他人且不能恢复时，要求输入对象名称 */ typeToConfirm?: string }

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
  const [typed, setTyped] = useState('')
  const inputId = useId()
  // 关闭动画期间继续显示原来的内容
  const [shown, setShown] = useState(confirmation)
  if (confirmation && confirmation !== shown) setShown(confirmation)

  const locked = shown?.typeToConfirm !== undefined && typed.trim() !== shown.typeToConfirm.trim()

  function close() {
    if (busy) return
    setError('')
    setTyped('')
    onClose()
  }

  async function confirm() {
    if (busy || locked) return
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      setTyped('')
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
          {shown?.typeToConfirm === undefined ? null : (
            <form
              className="app-form-field pt-2 text-left"
              onSubmit={(event) => {
                event.preventDefault()
                void confirm()
              }}
            >
              <Label htmlFor={inputId}>{t('console.typeToConfirm', { name: shown.typeToConfirm })}</Label>
              <Input id={inputId} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} value={typed} onChange={(event) => setTyped(event.target.value)} />
            </form>
          )}
          <FormAlert>{error}</FormAlert>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t('common.cancel')}</AlertDialogCancel>
          <Button variant={shown?.destructive === false ? 'default' : 'destructive'} loading={busy} disabled={locked} onClick={() => void confirm()}>
            {busy ? shown?.busyAction ?? t('ui.deleting') : shown?.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
