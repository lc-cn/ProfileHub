'use client'

import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Mail, Plus } from 'lucide-react'
import { Field, PasswordInput } from '@/components/common/field'
import { FormDialog } from '@/components/common/form-dialog'
import { TabNav } from '@/components/layout/detail-header'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { InvitationList, InviteDialog } from '@/components/members/invitations'
import { MemberList } from '@/components/members/member-list'
import { useManagementAccess } from '@/components/tenant/management-access'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useRecordForm } from '@/hooks/use-record-form'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { PermissionCodes } from '@/lib/permission-codes'

export function MembersPage({ invites }: { invites: boolean }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const router = useRouter()
  const access = useManagementAccess()
  const canCreate = access.can(PermissionCodes.USER_CREATE) && access.manager
  const tab = useSearchParams().get('tab') === 'invitations' && invites ? 'invitations' : 'members'
  const [inviting, setInviting] = useState(false)
  const [inviteVersion, setInviteVersion] = useState(0)

  const { form, errors, patch, ...editor } = useRecordForm<{ name: string; email: string; password: string }, { id: string }>({
    endpoint: '/api/users',
    empty: { name: '', email: '', password: '' },
    validate: (values) => ({
      ...(values.name.trim() ? {} : { name: t('ui.required', { field: t('users.colName') }) }),
      ...(values.email.trim() ? {} : { email: t('ui.required', { field: t('users.colEmail') }) }),
      ...(values.password ? {} : { password: t('ui.required', { field: t('common.password') }) }),
    }),
    onSaved: (_id, user) => {
      toast({ title: t('users.created') })
      router.push(`/users/${user.id}`)
    },
  })

  return (
    <PageShell>
      <PageHeader
        title={t('users.title')}
        description={t('users.subtitle')}
        actions={canCreate ? (
          <>
            {invites ? (
              <Button variant="outline" onClick={() => setInviting(true)}>
                <Mail className="size-4" aria-hidden />
                {t('console.invite')}
              </Button>
            ) : null}
            <Button onClick={() => editor.create()}>
              <Plus className="size-4" aria-hidden />
              {t('ui.createMember')}
            </Button>
          </>
        ) : undefined}
      />

      {invites ? (
        <TabNav
          label={t('users.title')}
          tabs={[
            { href: '/users', label: t('console.tabMembers'), active: tab === 'members' },
            { href: '/users?tab=invitations', label: t('console.tabInvitations'), active: tab === 'invitations' },
          ]}
        />
      ) : null}

      {tab === 'members' ? <MemberList /> : <InvitationList key={inviteVersion} />}

      <FormDialog {...editor.dialog} title={t('ui.createMember')} submitLabel={t('ui.createMember')}>
        <p className="rounded-xl bg-muted px-4 py-3 text-sm leading-[1.375rem] text-muted-foreground">{t(invites ? 'console.createMemberHint' : 'console.createMemberHintNoInvite')}</p>
        <Field label={t('users.colName')} error={errors.name} required>
          {(control) => <Input {...control} value={form.name} onChange={(e) => patch({ name: e.target.value })} />}
        </Field>
        <Field label={t('users.colEmail')} error={errors.email} required>
          {(control) => <Input {...control} type="email" autoComplete="off" value={form.email} onChange={(e) => patch({ email: e.target.value })} />}
        </Field>
        <Field label={t('console.initialPassword')} error={errors.password} required>
          {(control) => <PasswordInput {...control} autoComplete="new-password" value={form.password} onChange={(e) => patch({ password: e.target.value })} />}
        </Field>
      </FormDialog>

      {inviting ? (
        <InviteDialog
          onClose={(created) => {
            setInviting(false)
            if (!created) return
            setInviteVersion((version) => version + 1)
            router.push('/users?tab=invitations')
          }}
        />
      ) : null}
    </PageShell>
  )
}
