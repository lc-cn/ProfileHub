'use client'

import { useRouter } from 'next/navigation'
import { AppWindow, Plus } from 'lucide-react'
import { DataTable, type Column } from '@/components/common/data-table'
import { Field } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { ListToolbar, Pagination } from '@/components/common/list-toolbar'
import { ListSkeleton, LoadFailed, NoResults, StatePanel } from '@/components/common/states'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useListView } from '@/hooks/use-list-view'
import { useRecordForm } from '@/hooks/use-record-form'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import type { ListConfig } from '@/lib/list-view'
import { PermissionCodes } from '@/lib/permission-codes'

interface Application {
  id: string
  name: string
  code: string
  description?: string
  status: boolean
  createdAt: string
  oauthClientId: string | null
  features: { id: string; permissions: { id: string }[] }[]
}

const emptyForm = { name: '', code: '', description: '' }
/** 控制台自身不需要配置登录 */
const loginState = (app: Application) => (app.oauthClientId ? 'ready' : app.code === CONSOLE_APPLICATION_CODE ? null : 'none')
const listConfig: ListConfig<Application> = {
  search: (app) => [app.name, app.code, app.description],
  filters: {
    status: (app, value) => app.status === (value === 'enabled'),
    login: (app, value) => loginState(app) === value,
  },
  sorts: { name: (app) => app.name, createdAt: (app) => app.createdAt },
  defaultSort: '-createdAt',
}
const permissionCount = (app: Application) => app.features.reduce((sum, feature) => sum + feature.permissions.length, 0)

export default function ApplicationsPage() {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const router = useRouter()
  const canCreate = useManagementAccess().can(PermissionCodes.APPLICATION_CREATE)
  const { data: apps, loading, failed, reload } = useResource<Application[]>('/api/applications')
  const { rows, ...view } = useListView(apps, listConfig)

  const { form, errors, patch, ...editor } = useRecordForm<typeof emptyForm, Application>({
    endpoint: '/api/applications',
    empty: emptyForm,
    validate: (values) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('applications.colName') }) }),
      ...(values.code.trim() ? {} : { code: t('ui.required', { field: t('applications.colCode') }) }),
    }),
    onSaved: (_id, app) => {
      toast({ title: t('applications.created') })
      router.push(`/applications/${app.id}/idp`)
    },
  })

  const createButton = (
    <Button disabled={!canCreate} title={canCreate ? undefined : t('experience.readOnly')} onClick={() => editor.create()}>
      <Plus className="size-4" aria-hidden />
      {t('ui.createApp')}
    </Button>
  )

  const columns: Column<Application>[] = [
    {
      key: 'name',
      header: t('applications.colName'),
      role: 'title',
      sortable: true,
      cell: (app) => app.name,
    },
    { key: 'code', header: t('applications.colCode'), cell: (app) => app.code, className: 'font-mono text-[0.8125rem] text-muted-foreground' },
    { key: 'permissions', header: t('console.colPermissions'), numeric: true, cell: permissionCount },
    {
      key: 'login',
      header: t('applications.colOidc'),
      cell: (app) => {
        const state = loginState(app)
        return state && <Badge variant={state === 'ready' ? 'tone' : 'warning'}>{t(state === 'ready' ? 'console.loginReady' : 'ui.noOidc')}</Badge>
      },
    },
    {
      key: 'status',
      header: t('applications.colStatus'),
      cell: (app) => <Badge variant={app.status ? 'success' : 'secondary'}>{t(app.status ? 'console.on' : 'console.off')}</Badge>,
    },
    {
      key: 'createdAt',
      header: t('common.createdAt'),
      sortable: true,
      cell: (app) => new Date(app.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US'),
      className: 'whitespace-nowrap text-muted-foreground md:max-lg:hidden',
    },
  ]

  return (
    <PageShell>
      <PageHeader title={t('applications.title')} description={t('applications.subtitle')} actions={createButton} />

      <Card>
        <CardHeader>
          <ListToolbar
            view={view}
            ready={apps !== null}
            searchLabel={t('applications.searchPlaceholder')}
            filters={[
              { key: 'status', label: t('common.status'), options: [{ value: '', label: t('console.allStatus') }, { value: 'enabled', label: t('console.on') }, { value: 'disabled', label: t('console.off') }] },
              { key: 'login', label: t('applications.colOidc'), options: [{ value: '', label: t('console.allLogin') }, { value: 'ready', label: t('console.loginReady') }, { value: 'none', label: t('ui.noOidc') }] },
            ]}
            sortOptions={[{ value: '-createdAt', label: t('console.newest') }, { value: 'createdAt', label: t('console.oldest') }, { value: 'name', label: t('console.byName') }]}
          />
        </CardHeader>
        <CardContent>
          {failed ? (
            <LoadFailed onRetry={reload} />
          ) : !apps ? (
            <ListSkeleton />
          ) : rows.length > 0 ? (
            <DataTable
              label={t('applications.title')}
              columns={columns}
              rows={rows}
              rowKey={(app) => app.id}
              rowHref={(app) => `/applications/${app.id}`}
              sort={{ value: view.sort, onToggle: view.toggleSort }}
              busy={loading}
            />
          ) : view.narrowed ? (
            <NoResults onClear={view.clear} />
          ) : (
            <StatePanel icon={AppWindow} title={t('ui.appsEmptyTitle')} description={t('ui.appsEmptyDesc')} action={canCreate ? createButton : null} />
          )}
          <Pagination page={view.page} pageCount={view.pageCount} onChange={view.setPage} />
        </CardContent>
      </Card>

      <FormDialog {...editor.dialog} title={t('ui.createApp')} submitLabel={t('ui.createApp')}>
        <Field label={t('applications.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('applications.colCode')} hint={t('console.appCodeHint')} error={errors.code} required>
          {(control) => (
            <Input {...control} className="font-mono" autoCapitalize="none" spellCheck={false} value={form.code} placeholder={t('applications.codePlaceholder')} onChange={(e) => patch({ code: e.target.value })} />
          )}
        </Field>
        <Field label={t('common.description')}>
          {(control) => <Textarea {...control} rows={2} value={form.description} onChange={(e) => patch({ description: e.target.value })} />}
        </Field>
      </FormDialog>
    </PageShell>
  )
}
