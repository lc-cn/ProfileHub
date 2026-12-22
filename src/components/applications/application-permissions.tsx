'use client'

import { useState } from 'react'
import Link from 'next/link'
import { FileUp, Layers, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { BulkBar, BulkConfirmDialog, type BulkItem } from '@/components/common/bulk-actions'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { NativeSelect } from '@/components/common/native-select'
import { RowActions } from '@/components/common/row-actions'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useRecordForm } from '@/hooks/use-record-form'
import { useResource } from '@/hooks/use-resource'
import { useSelection } from '@/hooks/use-selection'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

type Permission = { id: string; name: string; code: string; description?: string | null; featureId: string; disabled: boolean }
type Module = { id: string; name: string; code: string; description?: string | null; createdAt: string; permissions: Permission[] }

/** 应用的功能模块和权限。system 为控制台自身的应用，只能查看。 */
export function ApplicationPermissions({ applicationId, system }: { applicationId: string; system: boolean }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const access = useManagementAccess()
  const can = (code: (typeof PermissionCodes)[keyof typeof PermissionCodes]) => !system && access.can(code)
  const canCreate = can(PermissionCodes.PERM_CREATE)
  const canEdit = can(PermissionCodes.PERM_UPDATE)
  const canDelete = can(PermissionCodes.PERM_DELETE)
  const canCreateModule = can(PermissionCodes.FEATURE_CREATE)
  const canEditModule = can(PermissionCodes.FEATURE_UPDATE)
  const canDeleteModule = can(PermissionCodes.FEATURE_DELETE)

  const canImport = access.manager && [canCreate, canEdit, canCreateModule, canEditModule, can(PermissionCodes.ROLE_CREATE), can(PermissionCodes.ROLE_UPDATE)].every(Boolean)

  const { data, loading, failed, reload } = useResource<Module[]>(`/api/features?applicationId=${encodeURIComponent(applicationId)}`)
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matches = (...texts: string[]) => texts.some((text) => text.toLowerCase().includes(query))
  const modules = (data ?? []).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
  // 模块名匹配时显示整个模块，否则只留下匹配的权限
  const visible = modules
    .map((module) => ({
      module,
      items: !query || matches(module.name, module.code) ? module.permissions : module.permissions.filter((item) => matches(item.name, item.code, item.description ?? '')),
    }))
    .filter(({ module, items }) => !query || items.length > 0 || matches(module.name, module.code))
  const visiblePermissions = visible.flatMap(({ items }) => items)
  const selection = useSelection(visiblePermissions.map((item) => item.id), query)

  const [removing, setRemoving] = useState<{ kind: 'features' | 'permissions'; id: string; name: string; count: number } | null>(null)
  const [bulk, setBulk] = useState<BulkItem[] | null>(null)

  const { form: moduleForm, errors: moduleErrors, patch: patchModule, ...moduleEditor } = useRecordForm({
    endpoint: '/api/features',
    empty: { name: '', code: '', description: '', applicationId },
    validate: (values) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('features.colName') }) }),
      ...(values.code.trim() ? {} : { code: t('ui.required', { field: t('features.colCode') }) }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'features.updated' : 'features.created') })
      reload()
    },
  })
  const { form, errors, patch, ...editor } = useRecordForm({
    endpoint: '/api/permissions',
    empty: { name: '', code: '', description: '', featureId: '' },
    validate: (values) => ({
      ...(values.featureId ? {} : { featureId: t('permissions.selectFeature') }),
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('permissions.colName') }) }),
      ...(values.code.trim() ? {} : { code: t('ui.required', { field: t('permissions.colCode') }) }),
    }),
    onSaved: (id) => {
      toast({ title: t(id ? 'permissions.updated' : 'permissions.created') })
      reload()
    },
  })

  const createModule = canCreateModule ? (
    <Button variant={modules.length > 0 ? 'outline' : 'default'} onClick={() => moduleEditor.create()}>
      <Plus className="size-4" aria-hidden />
      {t('ui.createFeature')}
    </Button>
  ) : null

  const importLink = canImport ? (
    <Button asChild variant="outline">
      <Link href={`/applications/${applicationId}/permissions/import`}><FileUp className="size-4" aria-hidden />{t('manifest.import')}</Link>
    </Button>
  ) : null

  const columns: Column<Permission>[] = [
    {
      key: 'name',
      header: t('permissions.colName'),
      role: 'title',
      cell: (item) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words">{item.name}</span>
          {item.disabled ? <Badge variant="warning" title={t('manifest.disabledHint')}>{t('manifest.disabled')}</Badge> : null}
        </span>
      ),
      className: 'md:w-1/4',
    },
    { key: 'code', header: t('permissions.colCode'), cell: (item) => item.code, className: 'font-mono text-[0.8125rem] text-muted-foreground md:w-1/4' },
    { key: 'description', header: t('permissions.colDesc'), cell: (item) => item.description, className: 'text-muted-foreground' },
    ...(canEdit || canDelete ? [{
      key: 'actions',
      header: t('common.operation'),
      role: 'actions' as const,
      cell: (item: Permission) => (
        <RowActions
          name={item.name}
          canEdit={canEdit}
          canDelete={canDelete}
          deleteLabel={t('ui.deletePermission')}
          onEdit={() => editor.edit(item.id, { name: item.name, code: item.code, description: item.description ?? '', featureId: item.featureId })}
          onDelete={() => setRemoving({ kind: 'permissions', id: item.id, name: item.name, count: 0 })}
        />
      ),
    }] : []),
  ]

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72"><SearchInput value={search} onChange={setSearch} label={t('console.permissionSearch')} /></div>
        <p role="status" className="text-[0.8125rem] tabular-nums text-muted-foreground sm:ml-2">
          {data ? t('console.permissionTotals', { modules: visible.length, count: visiblePermissions.length }) : ''}
        </p>
        {modules.length > 0 ? <div className="ml-auto flex flex-wrap gap-2">{importLink}{createModule}</div> : null}
      </div>
      {system ? <p className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">{t('console.systemReadOnly')}</p> : null}

      {failed ? (
        <Card><LoadFailed onRetry={reload} /></Card>
      ) : !data ? (
        <Card className="px-4 py-2 sm:px-6"><ListSkeleton /></Card>
      ) : modules.length === 0 ? (
        <Card><StatePanel icon={Layers} title={t('ui.featuresEmptyTitle')} description={t('ui.featuresEmptyDesc')} action={<div className="flex flex-wrap justify-center gap-2">{importLink}{createModule}</div>} /></Card>
      ) : visible.length === 0 ? (
        <Card><NoResults onClear={() => setSearch('')} /></Card>
      ) : (
        visible.map(({ module, items }) => (
          <Card key={module.id} role="region" aria-labelledby={`module-${module.id}`}>
            <div className="flex items-start gap-2 px-4 pb-4 pt-5 sm:px-6">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <CardTitle id={`module-${module.id}`} className="min-w-0 break-words">{module.name}</CardTitle>
                  <span className="break-all font-mono text-[0.8125rem] text-muted-foreground">{module.code}</span>
                </div>
                {module.description ? <p className="text-sm text-muted-foreground">{module.description}</p> : null}
              </div>
              {canCreate ? (
                <Button variant="outline" size="sm" aria-label={t('console.addPermissionTo', { name: module.name })} onClick={() => editor.create({ featureId: module.id })}>
                  <Plus className="size-3.5" aria-hidden />
                  {t('ui.createPermission')}
                </Button>
              ) : null}
              {canEditModule || canDeleteModule ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={t('console.moreFor', { name: module.name })}><MoreHorizontal className="size-4" aria-hidden /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      disabled={!canEditModule}
                      className="gap-2"
                      onSelect={() => moduleEditor.edit(module.id, { name: module.name, code: module.code, description: module.description ?? '', applicationId })}
                    >
                      <Pencil className="size-4" aria-hidden />{t('features.editTitle')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!canDeleteModule}
                      className="gap-2 text-danger"
                      onSelect={() => setRemoving({ kind: 'features', id: module.id, name: module.name, count: module.permissions.length })}
                    >
                      <Trash2 className="size-4" aria-hidden />{t('ui.deleteFeature')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
            <CardContent>
              {items.length > 0 ? (
                <DataTable
                  label={module.name}
                  columns={columns}
                  rows={items}
                  rowKey={(item) => item.id}
                  rowName={(item) => item.name}
                  busy={loading}
                  selection={canDelete ? selection : undefined}
                />
              ) : (
                <p className="rounded-xl bg-muted px-4 py-5 text-center text-sm text-muted-foreground">{t('console.moduleEmpty')}</p>
              )}
            </CardContent>
          </Card>
        ))
      )}

      <BulkBar selection={selection}>
        <Button variant="destructive" onClick={() => setBulk(visiblePermissions.filter((item) => selection.has(item.id)).map(({ id, name }) => ({ id, name })))}>{t('ui.deletePermission')}</Button>
      </BulkBar>

      <FormDialog
        {...moduleEditor.dialog}
        title={t(moduleEditor.id ? 'features.editTitle' : 'ui.createFeature')}
        submitLabel={t(moduleEditor.id ? 'ui.saveChanges' : 'ui.createFeature')}
      >
        <Field label={t('features.colName')} error={moduleErrors.name} required>
          {(control) => <Input {...control} value={moduleForm.name} onChange={(e) => patchModule({ name: e.target.value })} />}
        </Field>
        <Field label={t('features.colCode')} error={moduleErrors.code} required>
          {(control) => <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} value={moduleForm.code} placeholder={t('features.codePlaceholder')} onChange={(e) => patchModule({ code: e.target.value })} />}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={2} value={moduleForm.description} onChange={(e) => patchModule({ description: e.target.value })} />}
        </Field>
      </FormDialog>

      <FormDialog
        {...editor.dialog}
        title={t(editor.id ? 'permissions.editTitle' : 'ui.createPermission')}
        submitLabel={t(editor.id ? 'ui.saveChanges' : 'ui.createPermission')}
      >
        <Field label={t('permissions.parentFeature')} error={errors.featureId} required>
          {(control) => (
            <NativeSelect {...control} value={form.featureId} onChange={(e) => patch({ featureId: e.target.value })}>
              {modules.map((module) => <option key={module.id} value={module.id}>{module.name}</option>)}
            </NativeSelect>
          )}
        </Field>
        <Field label={t('permissions.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('permissions.colCode')} hint={t('console.permissionCodeHint')} error={errors.code} required>
          {(control) => <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} value={form.code} placeholder={t('permissions.placeholderCode')} onChange={(e) => patch({ code: e.target.value })} />}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={2} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
      </FormDialog>

      <ConfirmDialog
        confirmation={removing && {
          title: t(removing.kind === 'features' ? 'ui.deleteFeature' : 'ui.deletePermission'),
          description: t(removing.kind === 'features' ? 'ui.deleteFeatureConfirm' : 'ui.deletePermissionConfirm', { name: removing.name, count: removing.count }),
          action: t(removing.kind === 'features' ? 'ui.deleteFeature' : 'ui.deletePermission'),
        }}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          if (!removing) return
          await requestJson(`/api/${removing.kind}/${removing.id}`, { method: 'DELETE' })
          toast({ title: t(removing.kind === 'features' ? 'features.deleted' : 'permissions.deleted') })
          reload()
        }}
      />
      <BulkConfirmDialog
        items={bulk}
        title={t('console.deletePermissions', { count: bulk?.length ?? 0 })}
        description={t('console.deletePermissionsDesc')}
        action={t('ui.deletePermission')}
        onRun={async ({ id }) => {
          await requestJson(`/api/permissions/${id}`, { method: 'DELETE' })
        }}
        onFinish={(failedIds, done) => {
          selection.set(failedIds)
          if (done > 0) {
            toast({ title: t('console.permissionsDeleted', { count: done }) })
            reload()
          }
        }}
        onClose={() => setBulk(null)}
      />
    </>
  )
}
