'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { FormDialog } from '@/components/common/form-dialog'
import { SearchInput } from '@/components/common/search-input'
import type { MemberRecord } from '@/components/members/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { useErrorText } from '@/hooks/use-error-text'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

type Role = { id: string; name: string; description?: string | null; application?: { name: string } | null }

/** 成员的业务角色：平时只显示已有的，分配时在弹窗里挑选 */
export function MemberRoles({ member, canAssign }: { member: MemberRecord; canAssign: boolean }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return (
    <Card>
      <div className="flex items-start justify-between gap-4 pr-4 sm:pr-6">
        <CardHeader className="min-w-0">
          <CardTitle>{t('users.colRoles')}</CardTitle>
          <CardDescription>{t('console.memberRolesDesc')}</CardDescription>
        </CardHeader>
        {canAssign ? <Button variant="outline" className="mt-5" onClick={() => setOpen(true)}>{t('console.assignRoles')}</Button> : null}
      </div>
      <CardContent>
        {member.roles.length > 0 ? (
          <ul className="divide-y divide-border">
            {member.roles.map((role) => <li key={role.id} className="break-words py-3 text-sm font-medium first:pt-0 last:pb-0">{role.name}</li>)}
          </ul>
        ) : (
          <p className="rounded-xl bg-muted px-4 py-5 text-center text-sm text-muted-foreground">{t('console.memberNoRoles')}</p>
        )}
      </CardContent>
      {open ? <AssignDialog member={member} onClose={() => setOpen(false)} /> : null}
    </Card>
  )
}

function AssignDialog({ member, onClose }: { member: MemberRecord; onClose: () => void }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const errorText = useErrorText()
  const router = useRouter()
  const roles = useResource<Role[]>('/api/roles')
  const [search, setSearch] = useState('')
  const [roleIds, setRoleIds] = useState(() => member.roles.map((role) => role.id))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const query = search.trim().toLowerCase()
  const visible = (roles.data ?? []).filter((role) => `${role.name}\n${role.description ?? ''}\n${role.application?.name ?? ''}`.toLowerCase().includes(query))

  async function save() {
    setSaving(true)
    setError('')
    try {
      await requestJson(`/api/users/${member.id}`, { method: 'PUT', body: { name: member.name, email: member.email, roleIds } })
      toast({ title: t('console.rolesSaved') })
      router.refresh()
      onClose()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormDialog open title={t('console.assignRolesTo', { name: member.name })} submitLabel={t('ui.saveChanges')} saving={saving} error={error} errors={{}} canSubmit={roles.data !== null} onClose={onClose} onSubmit={() => void save()}>
      <SearchInput value={search} onChange={setSearch} label={t('roles.searchPlaceholder')} />
      <p role="status" className="text-[0.8125rem] text-muted-foreground">{t('console.rolesSelected', { count: roleIds.length })}</p>
      {visible.length > 0 ? (
        <div className="app-picker-grid">
          {visible.map((role) => (
            <label key={role.id} className="app-picker-item">
              <Checkbox disabled={!role.application && !roleIds.includes(role.id)} checked={roleIds.includes(role.id)} onCheckedChange={(checked) => setRoleIds((prev) => (checked === true ? [...prev, role.id] : prev.filter((id) => id !== role.id)))} />
              <span className="min-w-0 break-words">
                <span className="block">{role.name}</span>
                <span className="block text-[0.8125rem] text-muted-foreground">{role.application?.name ?? t('roles.unassigned')}</span>
              </span>
            </label>
          ))}
        </div>
      ) : (
        <p className="rounded-xl bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
          {t(roles.failed ? 'ui.loadFailTitle' : !roles.data ? 'common.loading' : query ? 'experience.noResults' : 'users.noRoles')}
        </p>
      )}
    </FormDialog>
  )
}
