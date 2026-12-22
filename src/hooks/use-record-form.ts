'use client'

import { useState } from 'react'
import { useErrorText } from '@/hooks/use-error-text'
import { requestJson } from '@/lib/request-json'

export type FieldErrors<Form> = Partial<Record<keyof Form, string>>

/** 列表页“新建 / 编辑”弹窗的状态。id 为 null 表示新建。 */
export function useRecordForm<Form extends object, Saved = unknown>({ endpoint, empty, validate, onSaved }: {
  endpoint: string
  empty: Form
  validate: (form: Form, id: string | null) => FieldErrors<Form>
  /** id 为 null 表示新建；saved 是接口返回的记录 */
  onSaved: (id: string | null, saved: Saved) => void
}) {
  const errorText = useErrorText()
  const [open, setOpen] = useState(false)
  const [id, setId] = useState<string | null>(null)
  const [form, setForm] = useState(empty)
  const [errors, setErrors] = useState<FieldErrors<Form>>({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  function start(nextId: string | null, next: Form) {
    setId(nextId)
    setForm(next)
    setErrors({})
    setError('')
    setOpen(true)
  }

  async function submit() {
    const found = validate(form, id)
    setErrors(found)
    setError('')
    if (Object.values(found).some(Boolean)) return
    setSaving(true)
    try {
      const saved = await requestJson<Saved>(id ? `${endpoint}/${id}` : endpoint, { method: id ? 'PUT' : 'POST', body: form })
      setOpen(false)
      onSaved(id, saved)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  return {
    id,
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
    create: (preset?: Partial<Form>) => start(null, { ...empty, ...preset }),
    edit: (recordId: string, values: Form) => start(recordId, values),
    dialog: { open, saving, error, errors, onClose: () => setOpen(false), onSubmit: () => void submit() },
  }
}
