'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { CopyButton } from '@/components/common/copy-button'
import { DangerAction, DangerZone } from '@/components/common/danger-zone'
import { Field, PasswordInput } from '@/components/common/field'
import { NativeSelect } from '@/components/common/native-select'
import { SettingsCard } from '@/components/common/settings-card'
import { DetailHeader } from '@/components/layout/detail-header'
import { PageShell } from '@/components/layout/page-shell'
import { MemberAccess } from '@/components/members/member-access'
import { MemberRoles } from '@/components/members/member-roles'
import { tenantRoleLabel, type MemberRecord } from '@/components/members/types'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useSettingsForm } from '@/hooks/use-settings-form'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'
import { requestJson } from '@/lib/request-json'

export function MemberDetail({ member, self }: { member: MemberRecord; self: boolean }) {
  const { t, locale } = useI18n()
  const { toast } = useToast()
  const router = useRouter()
  const access = useManagementAccess()
  const canEdit = access.can(PermissionCodes.USER_UPDATE) && access.manager
  const canRemove = access.can(PermissionCodes.USER_DELETE) && access.manager && member.tenantRole !== 'owner'
  // 停用自己会立刻失去登录，不在这里提供
  const canToggle = canEdit && member.identityEditable && !self
  const [asking, setAsking] = useState<'toggle' | 'remove' | null>(null)

  /** 接口要求每次都带姓名和邮箱，未改动时传原值 */
  const update = async (changes: object) => {
    await requestJson(`/api/users/${member.id}`, { method: 'PUT', body: { name: member.name, email: member.email, ...changes } })
    router.refresh()
  }

  const account = useSettingsForm({
    initial: { name: member.name, email: member.email, password: '' },
    validate: (values) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('users.colName') }) }),
      ...(values.email.trim() ? {} : { email: t('ui.required', { field: t('users.colEmail') }) }),
    }),
    save: async (values) => {
      await update(values)
      toast({ title: t('users.updated') })
    },
    afterSave: (values) => ({ ...values, password: '' }),
  })
  const identity = useSettingsForm({
    initial: { tenantRole: member.tenantRole },
    save: async (values) => {
      await update(values)
      toast({ title: t('console.orgRoleSaved') })
    },
  })

  const facts = [
    { label: t('experience.orgRole'), value: t(tenantRoleLabel[member.tenantRole]) },
    { label: t('users.colRoles'), value: t('ui.resultCount', { count: member.roles.length }) },
    // 服务端与浏览器时区不同，日期以浏览器为准
    { label: t('common.createdAt'), value: <span suppressHydrationWarning>{new Date(member.createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US')}</span> },
  ]

  return (
    <PageShell>
      <DetailHeader
        listHref="/users"
        listLabel={t('users.title')}
        title={member.name}
        badges={<>
          {self ? <Badge>{t('organizationsCurrent.members.youBadge')}</Badge> : null}
          {member.status ? null : <Badge variant="secondary">{t('console.off')}</Badge>}
        </>}
        description={member.email}
      />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <MemberRoles member={member} canAssign={canEdit} />
          {access.can(PermissionCodes.ROLE_READ) ? (
            <MemberAccess key={JSON.stringify(member.roles)} memberId={member.id} active={member.status} />
          ) : null}

          <SettingsCard
            {...account.card}
            title={t('console.accountProfile')}
            description={t(member.identityEditable ? 'console.accountProfileDesc' : 'console.accountLocked')}
            readOnly={!canEdit || !member.identityEditable}
          >
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label={t('users.colName')} error={account.errors.name} required>
                {(control) => <Input {...control} value={account.form.name} onChange={(e) => account.patch({ name: e.target.value })} />}
              </Field>
              <Field label={t('users.colEmail')} error={account.errors.email} required>
                {(control) => <Input {...control} type="email" autoComplete="off" value={account.form.email} onChange={(e) => account.patch({ email: e.target.value })} />}
              </Field>
            </div>
            {canEdit && member.identityEditable ? (
              <Field label={t('common.optionalPassword')} hint={t('console.passwordHint')}>
                {(control) => <PasswordInput {...control} autoComplete="new-password" value={account.form.password} onChange={(e) => account.patch({ password: e.target.value })} />}
              </Field>
            ) : null}
          </SettingsCard>

          {member.tenantRole === 'owner' ? null : (
            <SettingsCard {...identity.card} title={t('experience.orgRole')} description={t('console.orgRoleDesc')} readOnly={!canEdit}>
              <Field label={t('experience.orgRole')} className="sm:max-w-xs">
                {(control) => (
                  <NativeSelect {...control} value={identity.form.tenantRole} onChange={(e) => identity.patch({ tenantRole: e.target.value as 'admin' | 'member' })}>
                    <option value="member">{t(tenantRoleLabel.member)}</option>
                    <option value="admin">{t(tenantRoleLabel.admin)}</option>
                  </NativeSelect>
                )}
              </Field>
            </SettingsCard>
          )}

          {canToggle || canRemove ? (
            <DangerZone>
              {canToggle ? (
                <DangerAction
                  title={t(member.status ? 'console.disableMember' : 'console.enableMember')}
                  description={t(member.status ? 'console.disableMemberDesc' : 'console.enableMemberDesc')}
                  action={t(member.status ? 'console.disableMember' : 'console.enableMember')}
                  danger={member.status}
                  onClick={() => setAsking('toggle')}
                />
              ) : null}
              {canRemove ? (
                <DangerAction title={t('experience.remove')} description={t('console.removeMemberDesc')} action={t('experience.remove')} onClick={() => setAsking('remove')} />
              ) : null}
            </DangerZone>
          ) : null}
        </div>

        <Card className="max-xl:order-first">
          <CardHeader className="max-xl:sr-only"><CardTitle>{t('console.summary')}</CardTitle></CardHeader>
          <CardContent className="max-xl:pt-5">
            <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4 xl:grid-cols-1">
              {facts.map(({ label, value }) => (
                <div key={label} className="space-y-0.5">
                  <dt className="text-[0.8125rem] text-muted-foreground">{label}</dt>
                  <dd className="font-medium">{value}</dd>
                </div>
              ))}
              <div className="min-w-0 space-y-0.5">
                <dt className="text-[0.8125rem] text-muted-foreground">{t('console.memberId')}</dt>
                <dd className="flex items-center gap-1">
                  <span className="min-w-0 truncate font-mono text-[0.8125rem]" title={member.id}>{member.id}</span>
                  <CopyButton value={member.id} label={`${t('experience.copy')} ${t('console.memberId')}`} />
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>

      <ConfirmDialog
        confirmation={asking === 'toggle' ? {
          title: t(member.status ? 'console.disableMember' : 'console.enableMember'),
          description: t(member.status ? 'console.disableMemberConfirm' : 'console.enableMemberConfirm', { name: member.name }),
          action: t(member.status ? 'console.disableMember' : 'console.enableMember'),
          busyAction: t('experience.saving'),
          destructive: member.status,
        } : asking === 'remove' ? {
          title: t('experience.remove'),
          description: t('users.deleteConfirm', { name: member.name }),
          action: t('experience.remove'),
          busyAction: t('ui.removing'),
        } : null}
        onClose={() => setAsking(null)}
        onConfirm={async () => {
          if (asking === 'remove') {
            await requestJson(`/api/users/${member.id}`, { method: 'DELETE' })
            toast({ title: t('users.deleted') })
            router.replace('/users')
            return
          }
          await update({ status: !member.status })
          toast({ title: t(member.status ? 'console.memberDisabled' : 'console.memberEnabled') })
        }}
      />
    </PageShell>
  )
}
