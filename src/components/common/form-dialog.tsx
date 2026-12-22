'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useI18n } from '@/i18n/context'

/** 聚焦第一个出错的字段，让键盘和读屏用户直接到达问题处 */
export function useFocusFirstInvalid(errors: object) {
  const ref = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (Object.keys(errors).length > 0) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [errors])
  return ref
}

export function FormAlert({ children }: { children?: ReactNode }) {
  if (!children) return null
  return <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm leading-[1.375rem] text-danger">{children}</p>
}

/** 弹窗表单：回车提交，提交中不能关闭，失败原因留在弹窗内 */
export function FormDialog({ open, title, submitLabel, savingLabel, destructive = false, saving, error, errors, canSubmit = true, onClose, onSubmit, children }: {
  open: boolean
  title: string
  submitLabel: string
  savingLabel?: string
  destructive?: boolean
  saving: boolean
  error?: string
  errors: object
  canSubmit?: boolean
  onClose: () => void
  onSubmit: () => void
  children: ReactNode
}) {
  const { t } = useI18n()
  const form = useFocusFirstInvalid(errors)
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          ref={form}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            if (!saving && canSubmit) onSubmit()
          }}
        >
          <div className="app-dialog-body">
            <FormAlert>{error}</FormAlert>
            {children}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} loading={saving} disabled={!canSubmit}>{saving ? savingLabel ?? t('experience.saving') : submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
