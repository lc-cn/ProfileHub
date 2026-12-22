'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Layers, Plus } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useRecordForm } from '@/hooks/use-record-form'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

interface Application {
  id: string
  name: string
}

interface Feature {
  id: string
  name: string
  code: string
  description?: string
  applicationId: string
  application?: Application
  permissions: { id: string }[]
  createdAt: string
}

const emptyForm = { name: '', code: '', description: '', applicationId: '' }

export default function FeaturesPage() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const canCreate = access.can(PermissionCodes.FEATURE_CREATE)
  const canEdit = access.can(PermissionCodes.FEATURE_UPDATE)
  const canDelete = access.can(PermissionCodes.FEATURE_DELETE)

  const [search, setSearch] = useState('')
  const query = useDebounced(search.trim())
  const { data: features, loading, failed, reload } = useResource<Feature[]>(`/api/features?search=${encodeURIComponent(query)}`)
  const applications = useResource<Application[]>('/api/applications')
  const [deleting, setDeleting] = useState<Feature | null>(null)

  const { form, errors, patch, ...editor } = useRecordForm({
    endpoint: '/api/features',
    empty: emptyForm,
    validate: (values) => ({
      ...(values.applicationId ? {} : { applicationId: t('features.selectApp') }),
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('features.colName') }) }),
      ...(values.code.trim() ? {} : { code: t('ui.required', { field: t('features.colCode') }) }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'features.updated' : 'features.created') })
      reload()
    },
  })

  const createButton = (
    <Button disabled={!canCreate} title={canCreate ? undefined : t('experience.readOnly')} onClick={editor.create}>
      <Plus className="size-4" aria-hidden />
      {t('ui.createFeature')}
    </Button>
  )

  const columns: Column<Feature>[] = [
    { key: 'name', header: t('features.colName'), role: 'title', cell: (feature) => feature.name },
    { key: 'code', header: t('features.colCode'), cell: (feature) => feature.code, className: 'font-mono text-[0.8125rem] text-muted-foreground' },
    { key: 'app', header: t('features.colApp'), cell: (feature) => feature.application && <Badge variant="tone">{feature.application.name}</Badge> },
    { key: 'description', header: t('features.colDesc'), cell: (feature) => feature.description, className: 'text-muted-foreground md:min-w-40' },
    { key: 'permissions', header: t('features.colPerms'), numeric: true, cell: (feature) => feature.permissions.length },
    {
      key: 'createdAt',
      header: t('common.createdAt'),
      cell: (feature) => new Date(feature.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US'),
      className: 'whitespace-nowrap text-muted-foreground md:max-xl:hidden',
    },
    {
      key: 'actions',
      header: t('common.operation'),
      role: 'actions',
      cell: (feature) => (
        <RowActions
          name={feature.name}
          canEdit={canEdit}
          canDelete={canDelete}
          deleteLabel={t('ui.deleteFeature')}
          onEdit={() => editor.edit(feature.id, { name: feature.name, code: feature.code, description: feature.description || '', applicationId: feature.applicationId })}
          onDelete={() => setDeleting(feature)}
        />
      ),
    },
  ]

  return (
    <PageShell>
      <PageHeader title={t('features.title')} description={t('features.subtitle')} actions={createButton} />

      <Card>
        <CardHeader>
          <SearchInput value={search} onChange={setSearch} label={t('features.searchPlaceholder')} />
        </CardHeader>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !features ? (
            <ListSkeleton />
          ) : features.length > 0 ? (
            <DataTable label={t('features.title')} columns={columns} rows={features} rowKey={(feature) => feature.id} busy={loading} />
          ) : query ? (
            <NoResults onClear={() => setSearch('')} />
          ) : (
            <StatePanel
              icon={Layers}
              title={t('ui.featuresEmptyTitle')}
              description={t('ui.featuresEmptyDesc')}
              action={applications.data?.length === 0 ? <Button asChild><Link href="/applications">{t('ui.goToApps')}</Link></Button> : canCreate ? createButton : null}
            />
          )}
        </CardContent>
      </Card>

      <FormDialog
        {...editor.dialog}
        title={t(editor.id ? 'features.editTitle' : 'ui.createFeature')}
        submitLabel={t(editor.id ? 'ui.saveChanges' : 'ui.createFeature')}
      >
        <Field label={t('features.colApp')} error={errors.applicationId} required>
          {(control) => (
            <Select value={form.applicationId} onValueChange={(applicationId) => patch({ applicationId })}>
              <SelectTrigger {...control}>
                <SelectValue placeholder={t('features.selectApp')} />
              </SelectTrigger>
              <SelectContent>
                {applications.data?.map((app) => <SelectItem key={app.id} value={app.id}>{app.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field label={t('features.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('features.colCode')} error={errors.code} required>
          {(control) => (
            <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} value={form.code} placeholder={t('features.codePlaceholder')} onChange={(e) => patch({ code: e.target.value })} />
          )}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={2} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
      </FormDialog>

      <ConfirmDialog
        confirmation={deleting && {
          title: t('ui.deleteFeature'),
          description: t('ui.deleteFeatureConfirm', { name: deleting.name, count: deleting.permissions.length }),
          action: t('ui.deleteFeature'),
        }}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          await requestJson(`/api/features/${deleting?.id}`, { method: 'DELETE' })
          toast({ title: t('features.deleted') })
          reload()
        }}
      />
    </PageShell>
  )
}
