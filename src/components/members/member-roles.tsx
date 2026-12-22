'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { FormDialog } from '@/components/common/form-dialog'
import { HeldRoles } from '@/components/common/role-expiry'
import { SearchInput } from '@/components/common/search-input'
import { useManagementAccess } from '@/components/tenant/management-access'
import type { MemberRecord } from '@/components/members/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { useErrorText } from '@/hooks/use-error-text'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { requestJson } from '@/lib/request-json'

type Application = { id: string; name: string; code: string }
type Role = { id: string; name: string; description?: string | null; application: Application | null }

/** 按应用分组，没有所属应用的旧角色放在最后 */
function byApplication<Item extends { application: { id: string; name: string } | null }>(items: Item[]) {
  const groups = new Map<string, { application: Item['application']; items: Item[] }>()
  for (const item of items) {
    const key = item.application?.id ?? ''
    const group: { application: Item['application']; items: Item[] } = groups.get(key) ?? { application: item.application, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) =>
    Number(!a.application) - Number(!b.application) || (a.application?.name ?? '').localeCompare(b.application?.name ?? ''))
}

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
            {byApplication(member.roles).map(({ application, items }) => (
              <li key={application?.id ?? ''} className="space-y-0.5 py-3 first:pt-0 last:pb-0">
                <p className="break-words text-[0.8125rem] text-muted-foreground">{application?.name ?? t('roles.unassigned')}</p>
                <p className="break-words text-sm font-medium"><HeldRoles roles={items} /></p>
              </li>
            ))}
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
  const isOwner = useManagementAccess().session?.tenantRole === 'owner'
  const roles = useResource<Role[]>('/api/roles')
  const [search, setSearch] = useState('')
  const [roleIds, setRoleIds] = useState(() => member.roles.map((role) => role.id))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const query = search.trim().toLowerCase()
  const visible = (roles.data ?? []).filter((role) => `${role.name}\n${role.description ?? ''}\n${role.application?.name ?? ''}`.toLowerCase().includes(query))

  const isConsole = (role: Role) => role.application?.code === CONSOLE_APPLICATION_CODE
  const grantsConsole = (roles.data ?? []).some((role) =>
    isConsole(role) && roleIds.includes(role.id) && !member.roles.some((held) => held.id === role.id))
  // 控制台角色只有组织负责人能改；没有所属应用的旧角色只能收回
  const locked = (role: Role) => (isConsole(role) && !isOwner) || (!role.application && !roleIds.includes(role.id))

  async function save() {
    setSaving(true)
    setError('')
    try {
      await requestJson(`/api/users/${member.id}`, { method: 'PUT', body: { name: member.name, email: member.email, roleIds, previousRoleIds: member.roles.map((role) => role.id) } })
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
      {grantsConsole ? <p role="status" className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem]">{t('assignments.consoleWarning')}</p> : null}
      {visible.length > 0 ? byApplication(visible).map(({ application, items }) => (
        <fieldset key={application?.id ?? ''} className="app-form-field">
          <legend className="mb-2 text-sm font-medium">{application?.name ?? t('roles.unassigned')}</legend>
          {items.some(isConsole) && !isOwner ? <p className="mb-2 text-[0.8125rem] text-muted-foreground">{t('roles.consoleOwnerOnly')}</p> : null}
          <div className="app-picker-grid">
          {items.map((role) => (
            <label key={role.id} className="app-picker-item">
              <Checkbox disabled={locked(role)} checked={roleIds.includes(role.id)} onCheckedChange={(checked) => setRoleIds((prev) => (checked === true ? [...prev, role.id] : prev.filter((id) => id !== role.id)))} />
              <span className="min-w-0 break-words">
                <span className="block">{role.name}</span>
                {role.description ? <span className="block text-[0.8125rem] text-muted-foreground">{role.description}</span> : null}
              </span>
            </label>
          ))}
          </div>
        </fieldset>
      )) : (
        <p className="rounded-xl bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
          {t(roles.failed ? 'ui.loadFailTitle' : !roles.data ? 'common.loading' : query ? 'experience.noResults' : 'users.noRoles')}
        </p>
      )}
    </FormDialog>
  )
}
