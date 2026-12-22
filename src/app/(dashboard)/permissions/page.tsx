'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Key, Plus } from 'lucide-react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useRecordForm } from '@/hooks/use-record-form'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'
import { cn } from '@/lib/utils'

interface Application {
  id: string
  name: string
  code: string
}

interface Feature {
  id: string
  name: string
  code: string
  applicationId: string
  application?: Application
}

interface Permission {
  id: string
  name: string
  code: string
  description?: string
  featureId: string
}

const emptyForm = { name: '', code: '', description: '', featureId: '' }

export default function PermissionsPage() {
  const { t } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const canCreate = access.can(PermissionCodes.PERM_CREATE)
  const canEdit = access.can(PermissionCodes.PERM_UPDATE)
  const canDelete = access.can(PermissionCodes.PERM_DELETE)

  const [search, setSearch] = useState('')
  const query = useDebounced(search.trim())
  const permissions = useResource<Permission[]>(`/api/permissions?search=${encodeURIComponent(query)}`)
  const features = useResource<Feature[]>('/api/features')
  const applications = useResource<Application[]>('/api/applications')
  const [expanded, setExpanded] = useState<string[]>([])
  const [deleting, setDeleting] = useState<Permission | null>(null)

  const sources = [permissions, features, applications]
  const failed = sources.some((source) => source.failed)
  const ready = sources.every((source) => source.data)
  const reloadAll = () => sources.forEach((source) => source.reload())

  const { form, errors, patch, ...editor } = useRecordForm({
    endpoint: '/api/permissions',
    empty: emptyForm,
    validate: (values) => ({
      ...(values.featureId ? {} : { featureId: t('permissions.selectFeature') }),
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('permissions.colName') }) }),
      ...(values.code.trim() ? {} : { code: t('ui.required', { field: t('permissions.colCode') }) }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'permissions.updated' : 'permissions.created') })
      permissions.reload()
    },
  })

  // 搜索时只留下有匹配权限的应用和功能，并直接展开
  const groups = (applications.data ?? [])
    .map((app) => {
      const modules = (features.data ?? [])
        .filter((feature) => feature.applicationId === app.id)
        .map((feature) => ({ feature, items: (permissions.data ?? []).filter((permission) => permission.featureId === feature.id) }))
        .filter((module) => !query || module.items.length > 0)
      return { app, modules, total: modules.reduce((sum, module) => sum + module.items.length, 0) }
    })
    .filter((group) => !query || group.total > 0)

  const createButton = (
    <Button disabled={!canCreate} title={canCreate ? undefined : t('experience.readOnly')} onClick={editor.create}>
      <Plus className="size-4" aria-hidden />
      {t('ui.createPermission')}
    </Button>
  )

  const columns: Column<Permission>[] = [
    { key: 'name', header: t('permissions.colName'), role: 'title', cell: (permission) => permission.name, className: 'md:w-1/4' },
    { key: 'code', header: t('permissions.colCode'), cell: (permission) => permission.code, className: 'font-mono text-[0.8125rem] text-muted-foreground md:w-1/4' },
    { key: 'description', header: t('permissions.colDesc'), cell: (permission) => permission.description, className: 'text-muted-foreground' },
    {
      key: 'actions',
      header: t('common.operation'),
      role: 'actions',
      cell: (permission) => (
        <RowActions
          name={permission.name}
          canEdit={canEdit}
          canDelete={canDelete}
          deleteLabel={t('ui.deletePermission')}
          onEdit={() => editor.edit(permission.id, { name: permission.name, code: permission.code, description: permission.description || '', featureId: permission.featureId })}
          onDelete={() => setDeleting(permission)}
        />
      ),
    },
  ]

  return (
    <PageShell>
      <PageHeader title={t('permissions.title')} description={t('permissions.subtitle')} actions={createButton} />

      <SearchInput value={search} onChange={setSearch} label={t('permissions.searchPlaceholder')} />

      {failed ? (
        <div className="soft-card"><LoadFailed onRetry={reloadAll} /></div>
      ) : !ready ? (
        <div className="soft-card px-4 py-2 sm:px-6"><ListSkeleton /></div>
      ) : groups.length === 0 ? (
        <div className="soft-card">
          {query ? (
            <NoResults onClear={() => setSearch('')} />
          ) : (
            <StatePanel
              icon={Key}
              title={t('ui.permissionsEmptyTitle')}
              description={t('ui.permissionsEmptyDesc')}
              action={<Button asChild><Link href="/applications">{t('ui.goToApps')}</Link></Button>}
            />
          )}
        </div>
      ) : (
        <Accordion
          type="multiple"
          value={query ? groups.map((group) => group.app.id) : expanded}
          onValueChange={(value) => !query && setExpanded(value)}
          className={cn('space-y-3 transition-opacity', permissions.loading && 'opacity-55')}
        >
          {groups.map(({ app, modules, total }) => (
            <AccordionItem key={app.id} value={app.id} className="soft-card">
              <AccordionTrigger className="px-4 sm:px-6">
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 break-words font-semibold">{app.name}</span>
                  <span className="font-mono text-[0.8125rem] font-normal text-muted-foreground">{app.code}</span>
                  <Badge variant={total > 0 ? 'tone' : 'secondary'} className="ml-auto">{t('permissions.countBadge', { count: total })}</Badge>
                </span>
              </AccordionTrigger>
              <AccordionContent className="space-y-6 px-4 pb-5 sm:px-6">
                {modules.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('permissions.noFeatures')}</p>
                ) : (
                  modules.map(({ feature, items }) => (
                    <section key={feature.id} className="space-y-3">
                      <h2 className="flex flex-wrap items-baseline gap-2 text-sm font-semibold">
                        {feature.name}
                        <span className="font-mono text-[0.8125rem] font-normal text-muted-foreground">{feature.code}</span>
                      </h2>
                      {items.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t('permissions.noPermissionsUnder')}</p>
                      ) : (
                        <DataTable label={`${app.name} ${feature.name}`} columns={columns} rows={items} rowKey={(permission) => permission.id} />
                      )}
                    </section>
                  ))
                )}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}

      <FormDialog
        {...editor.dialog}
        title={t(editor.id ? 'permissions.editTitle' : 'ui.createPermission')}
        submitLabel={t(editor.id ? 'ui.saveChanges' : 'ui.createPermission')}
      >
        <Field label={t('permissions.parentFeature')} error={errors.featureId} required>
          {(control) => (
            <Select value={form.featureId} onValueChange={(featureId) => patch({ featureId })}>
              <SelectTrigger {...control}>
                <SelectValue placeholder={t('permissions.selectFeature')} />
              </SelectTrigger>
              <SelectContent>
                {features.data?.map((feature) => (
                  <SelectItem key={feature.id} value={feature.id}>
                    {feature.application?.name} / {feature.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field label={t('permissions.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('permissions.colCode')} error={errors.code} required>
          {(control) => (
            <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} value={form.code} placeholder={t('permissions.placeholderCode')} onChange={(e) => patch({ code: e.target.value })} />
          )}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={2} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
      </FormDialog>

      <ConfirmDialog
        confirmation={deleting && {
          title: t('ui.deletePermission'),
          description: t('ui.deletePermissionConfirm', { name: deleting.name }),
          action: t('ui.deletePermission'),
        }}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          await requestJson(`/api/permissions/${deleting?.id}`, { method: 'DELETE' })
          toast({ title: t('permissions.deleted') })
          permissions.reload()
        }}
      />
    </PageShell>
  )
}
