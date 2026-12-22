'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AppWindow, Plug, Plus } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useRecordForm } from '@/hooks/use-record-form'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'

interface Application {
  id: string
  name: string
  code: string
  description?: string
  status: boolean
  createdAt: string
  oauthClientId: string | null
  features: { id: string; name: string }[]
}

const emptyForm = { name: '', code: '', description: '', status: true }

export default function ApplicationsPage() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const canCreate = access.can(PermissionCodes.APPLICATION_CREATE)
  const canEdit = access.can(PermissionCodes.APPLICATION_UPDATE)
  const canDelete = access.can(PermissionCodes.APPLICATION_DELETE)
  const canManageIdp = sessionHasTenantRead(access.session, PermissionCodes.OAUTH_CLIENT_READ)

  const [search, setSearch] = useState('')
  const query = useDebounced(search.trim())
  const { data: apps, loading, failed, reload } = useResource<Application[]>(`/api/applications?search=${encodeURIComponent(query)}`)
  const [deleting, setDeleting] = useState<Application | null>(null)

  const { form, errors, patch, ...editor } = useRecordForm({
    endpoint: '/api/applications',
    empty: emptyForm,
    validate: (values) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('applications.colName') }) }),
      ...(values.code.trim() ? {} : { code: t('ui.required', { field: t('applications.colCode') }) }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'applications.updated' : 'applications.created') })
      reload()
    },
  })

  const createButton = (
    <Button disabled={!canCreate} title={canCreate ? undefined : t('experience.readOnly')} onClick={editor.create}>
      <Plus className="size-4" aria-hidden />
      {t('ui.createApp')}
    </Button>
  )

  const columns: Column<Application>[] = [
    { key: 'name', header: t('applications.colName'), role: 'title', cell: (app) => app.name },
    { key: 'code', header: t('applications.colCode'), cell: (app) => app.code, className: 'font-mono text-[0.8125rem] text-muted-foreground' },
    { key: 'description', header: t('applications.colDesc'), cell: (app) => app.description, className: 'text-muted-foreground md:min-w-40' },
    { key: 'features', header: t('applications.colFeatures'), numeric: true, cell: (app) => app.features.length },
    {
      key: 'status',
      header: t('applications.colStatus'),
      cell: (app) => <Badge variant={app.status ? 'success' : 'secondary'}>{t(app.status ? 'common.enabled' : 'common.disabled')}</Badge>,
    },
    {
      key: 'createdAt',
      header: t('common.createdAt'),
      cell: (app) => new Date(app.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US'),
      className: 'whitespace-nowrap text-muted-foreground md:max-xl:hidden',
    },
    {
      key: 'oidc',
      header: t('applications.colOidc'),
      cell: (app) =>
        canManageIdp ? (
          <Button variant="outline" size="sm" asChild>
            <Link href={`/applications/${app.id}/idp`} aria-label={`${t(app.oauthClientId ? 'applications.idpManage' : 'applications.idpConfigure')} ${app.name}`}>
              <Plug className="size-3.5" aria-hidden />
              {t(app.oauthClientId ? 'applications.idpManage' : 'applications.idpConfigure')}
            </Link>
          </Button>
        ) : null,
    },
    {
      key: 'actions',
      header: t('common.operation'),
      role: 'actions',
      cell: (app) => (
        <RowActions
          name={app.name}
          canEdit={canEdit}
          canDelete={canDelete}
          deleteLabel={t('ui.deleteApp')}
          onEdit={() => editor.edit(app.id, { name: app.name, code: app.code, description: app.description || '', status: app.status })}
          onDelete={() => setDeleting(app)}
        />
      ),
    },
  ]

  return (
    <PageShell>
      <PageHeader title={t('applications.title')} description={t('applications.subtitle')} actions={createButton} />

      <Card>
        <CardHeader>
          <SearchInput value={search} onChange={setSearch} label={t('applications.searchPlaceholder')} />
        </CardHeader>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !apps ? (
            <ListSkeleton />
          ) : apps.length > 0 ? (
            <DataTable label={t('applications.title')} columns={columns} rows={apps} rowKey={(app) => app.id} busy={loading} />
          ) : query ? (
            <NoResults onClear={() => setSearch('')} />
          ) : (
            <StatePanel icon={AppWindow} title={t('ui.appsEmptyTitle')} description={t('ui.appsEmptyDesc')} action={canCreate ? createButton : null} />
          )}
        </CardContent>
      </Card>

      <FormDialog
        {...editor.dialog}
        title={t(editor.id ? 'applications.editTitle' : 'ui.createApp')}
        submitLabel={t(editor.id ? 'ui.saveChanges' : 'ui.createApp')}
      >
        <Field label={t('applications.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('applications.colCode')} error={errors.code} required>
          {(control) => (
            <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} value={form.code} placeholder={t('applications.codePlaceholder')} onChange={(e) => patch({ code: e.target.value })} />
          )}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={2} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
        <div className="flex items-center gap-3">
          <Checkbox id="app-status" checked={form.status} onCheckedChange={(checked) => patch({ status: checked === true })} />
          <Label htmlFor="app-status" className="cursor-pointer">{t('common.enabled')}</Label>
        </div>
      </FormDialog>

      <ConfirmDialog
        confirmation={deleting && {
          title: t('ui.deleteApp'),
          description: t('ui.deleteAppConfirm', { name: deleting.name }),
          action: t('ui.deleteApp'),
        }}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          await requestJson(`/api/applications/${deleting?.id}`, { method: 'DELETE' })
          toast({ title: t('applications.deleted') })
          reload()
        }}
      />
    </PageShell>
  )
}
