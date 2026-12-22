'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { CopyButton } from '@/components/common/copy-button'
import { DangerAction, DangerZone } from '@/components/common/danger-zone'
import { Field } from '@/components/common/field'
import { SettingsCard } from '@/components/common/settings-card'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useSettingsForm } from '@/hooks/use-settings-form'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

type App = { id: string; name: string; code: string; description: string; enabled: boolean; connected: boolean }

export function ApplicationSettings({ app, system }: { app: App; system: boolean }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const router = useRouter()
  const { can } = useManagementAccess()
  const canEdit = can(PermissionCodes.APPLICATION_UPDATE)
  const canDelete = can(PermissionCodes.APPLICATION_DELETE)
  const [asking, setAsking] = useState<'toggle' | 'delete' | null>(null)
  const endpoint = `/api/applications/${app.id}`

  const { form, errors, patch, card } = useSettingsForm({
    initial: { name: app.name, code: app.code, description: app.description },
    validate: (values) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('applications.colName') }) }),
      ...(values.code.trim() ? {} : { code: t('ui.required', { field: t('applications.colCode') }) }),
    }),
    save: async (values) => {
      await requestJson(endpoint, { method: 'PUT', body: values })
      toast({ title: t('applications.updated') })
      router.refresh()
    },
  })

  return (
    <div className="w-full max-w-3xl space-y-6">
      <SettingsCard {...card} title={t('console.appProfile')} readOnly={!canEdit}>
        <Field label={t('applications.colName')} hint={t('console.appNameHint')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('applications.colCode')} hint={t(system ? 'console.systemCodeHint' : 'console.codeChangeHint')} error={errors.code} required={!system}>
          {(control) => (
            <div className="flex items-center gap-2">
              <Input {...control} readOnly={system} className={system ? 'bg-muted font-mono' : 'font-mono'} autoCapitalize="none" spellCheck={false} value={form.code} onChange={(e) => patch({ code: e.target.value })} />
              <CopyButton value={form.code} label={`${t('experience.copy')} ${t('applications.colCode')}`} />
            </div>
          )}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={3} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
      </SettingsCard>

      {!system && (canEdit || canDelete) ? (
        <DangerZone>
          {canEdit ? (
            <DangerAction
              title={t(app.enabled ? 'console.disableApp' : 'console.enableApp')}
              description={t(app.enabled ? 'console.disableAppDesc' : 'console.enableAppDesc')}
              action={t(app.enabled ? 'console.disableApp' : 'console.enableApp')}
              danger={app.enabled}
              onClick={() => setAsking('toggle')}
            />
          ) : null}
          {canDelete ? (
            <DangerAction title={t('ui.deleteApp')} description={t('console.deleteAppDesc')} action={t('ui.deleteApp')} onClick={() => setAsking('delete')} />
          ) : null}
        </DangerZone>
      ) : null}

      <ConfirmDialog
        confirmation={asking === 'toggle' ? {
          title: t(app.enabled ? 'console.disableApp' : 'console.enableApp'),
          description: t(app.enabled ? 'console.disableAppConfirm' : 'console.enableAppConfirm', { name: app.name }),
          action: t(app.enabled ? 'console.disableApp' : 'console.enableApp'),
          busyAction: t('experience.saving'),
          destructive: app.enabled,
        } : asking === 'delete' ? {
          title: t('ui.deleteApp'),
          description: t('ui.deleteAppConfirm', { name: app.name }),
          action: t('ui.deleteApp'),
          typeToConfirm: app.connected ? app.name : undefined,
        } : null}
        onClose={() => setAsking(null)}
        onConfirm={async () => {
          if (asking === 'delete') {
            await requestJson(endpoint, { method: 'DELETE' })
            toast({ title: t('applications.deleted') })
            router.replace('/applications')
            return
          }
          // 停用不应顺带提交上方还没保存的修改
          await requestJson(endpoint, { method: 'PUT', body: { name: app.name, code: app.code, description: app.description, status: !app.enabled } })
          toast({ title: t(app.enabled ? 'console.appDisabled' : 'console.appEnabled') })
          router.refresh()
        }}
      />
    </div>
  )
}
