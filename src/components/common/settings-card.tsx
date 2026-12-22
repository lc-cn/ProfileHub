'use client'

import type { ReactNode } from 'react'
import { FormAlert, useFocusFirstInvalid } from '@/components/common/form-dialog'
import { UnsavedGuard } from '@/components/common/unsaved-guard'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useI18n } from '@/i18n/context'

/** 详情页里单独保存的一组设置。没有改动时不能保存。 */
export function SettingsCard({ title, description, readOnly = false, dirty, saving, error, errors, onSubmit, onReset, children }: {
  title: string
  description?: string
  readOnly?: boolean
  dirty: boolean
  saving: boolean
  error: string
  errors: object
  onSubmit: () => void
  onReset: () => void
  children: ReactNode
}) {
  const { t } = useI18n()
  const form = useFocusFirstInvalid(errors)
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        <form
          ref={form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (!saving && dirty && !readOnly) onSubmit()
          }}
        >
          <fieldset disabled={readOnly || saving} className="app-form-stack min-w-0">{children}</fieldset>
          {readOnly ? null : (
            <div className="mt-5 space-y-3 border-t border-border pt-4">
              <FormAlert>{error}</FormAlert>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <p role="status" className="mr-auto text-[0.8125rem] text-muted-foreground">{dirty && !saving ? t('console.unsaved') : ''}</p>
                {dirty ? <Button type="button" variant="outline" disabled={saving} onClick={onReset}>{t('console.discard')}</Button> : null}
                <Button type="submit" loading={saving} disabled={!dirty}>{t(saving ? 'experience.saving' : 'ui.saveChanges')}</Button>
              </div>
            </div>
          )}
        </form>
        <UnsavedGuard dirty={dirty} />
      </CardContent>
    </Card>
  )
}
