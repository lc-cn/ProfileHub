'use client'

import { useState } from 'react'
import { useErrorText } from '@/hooks/use-error-text'
import type { FieldErrors } from '@/hooks/use-record-form'

/**
 * 设置卡片的表单状态。initial 来自服务端；刷新后若用户没有改动就跟随新值，有改动则保留输入。
 */
export function useSettingsForm<Form extends object>({ initial, validate, save, afterSave }: {
  initial: Form
  validate?: (form: Form) => FieldErrors<Form>
  save: (form: Form) => Promise<void>
  /** 保存后表单应有的内容，例如清空密码 */
  afterSave?: (form: Form) => Form
}) {
  const errorText = useErrorText()
  const incoming = JSON.stringify(initial)
  const [seen, setSeen] = useState(incoming)
  const [base, setBase] = useState(initial)
  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState<FieldErrors<Form>>({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(form) !== JSON.stringify(base)

  if (incoming !== seen) {
    setSeen(incoming)
    setBase(initial)
    if (!dirty) setForm(initial)
  }

  async function submit() {
    const found = validate?.(form) ?? {}
    setErrors(found)
    setError('')
    if (Object.values(found).some(Boolean)) return
    setSaving(true)
    try {
      await save(form)
      const saved = afterSave?.(form) ?? form
      setBase(saved)
      setForm(saved)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  return {
    form,
    errors,
    patch: (changes: Partial<Form>) => {
      setForm((prev) => ({ ...prev, ...changes }))
      setErrors((prev) => {
        const next = { ...prev }
        for (const key of Object.keys(changes) as (keyof Form)[]) delete next[key]
        return next
      })
    },
    card: {
      dirty,
      saving,
      error,
      errors,
      onSubmit: () => void submit(),
      onReset: () => {
        setForm(base)
        setErrors({})
        setError('')
      },
    },
  }
}
