'use client'

import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { NativeSelect } from '@/components/common/native-select'
import { GrantSource, HeldRoles } from '@/components/common/role-expiry'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed } from '@/components/common/states'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useResource } from '@/hooks/use-resource'
import { useI18n } from '@/i18n/context'
import type { MemberAccess as Access } from '@/lib/access-queries'
import { cn } from '@/lib/utils'

/** 某个成员在一个应用里能做什么、因为哪个角色，以及没有的权限要靠哪个角色 */
export function MemberAccess({ memberId, active }: { memberId: string; active: boolean }) {
  const { t } = useI18n()
  const { data, failed, reload } = useResource<Access>(`/api/users/${memberId}/access`)
  const [chosen, setChosen] = useState('')
  const [search, setSearch] = useState('')
  const applications = (data ?? []).filter((item) => item.permissions.length > 0 || item.roles.length > 0)
  // 默认先看有权限的应用
  const current = applications.find((item) => item.application.id === chosen) ??
    applications.find((item) => item.permissions.some((permission) => permission.granted)) ?? applications[0]
  const query = search.trim().toLowerCase()
  const visible = (current?.permissions ?? [])
    .filter((item) => `${item.name}\n${item.code}\n${item.module}`.toLowerCase().includes(query))
    .toSorted((a, b) => Number(b.granted) - Number(a.granted))
  const list = (names: string[]) => names.join(t('assignments.separator'))

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('accessQuery.memberTitle')}</CardTitle>
        <CardDescription>{t('accessQuery.memberDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <LoadFailed onRetry={reload} />
        ) : !data ? (
          <ListSkeleton rows={3} />
        ) : !current ? (
          <p className="rounded-xl bg-muted px-4 py-5 text-center text-sm text-muted-foreground">{t('accessQuery.memberNothing')}</p>
        ) : (
          <>
            {active ? null : <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm leading-[1.375rem]">{t('accessQuery.memberInactive')}</p>}
            <div className="flex flex-wrap gap-2">
              <div className="w-full sm:w-56">
                <NativeSelect aria-label={t('roles.colApplication')} value={current.application.id} onChange={(e) => setChosen(e.target.value)}>
                  {applications.map(({ application }) => <option key={application.id} value={application.id}>{application.name}</option>)}
                </NativeSelect>
              </div>
              <div className="w-full sm:w-64"><SearchInput value={search} onChange={setSearch} label={t('experience.permissionSearch')} /></div>
            </div>
            <div className="rounded-xl bg-muted px-4 py-3 text-sm leading-[1.375rem]">
              {current.roles.length > 0 ? current.roles.map((role) => (
                <p key={role.id} className="break-words">
                  <span className="font-medium"><HeldRoles roles={[role]} /></span>{' '}
                  <span className="text-[0.8125rem] text-muted-foreground"><GrantSource role={role} /></span>
                </p>
              )) : t(current.defaultRole ? 'accessQuery.memberDefault' : 'accessQuery.memberNoRole', { role: current.defaultRole?.name ?? '' })}
            </div>
            {visible.length > 0 ? (
              <ul className="divide-y divide-border">
                {visible.map((item) => {
                  const Icon = item.granted ? Check : X
                  return (
                    <li key={item.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                      <span className={cn('mt-0.5 grid size-6 shrink-0 place-items-center rounded-full', item.granted ? 'bg-jade-soft text-jade' : 'bg-muted text-muted-foreground')}>
                        <Icon className="size-3.5" aria-hidden />
                        <span className="sr-only">{t(item.granted ? 'matrix.has' : 'matrix.hasNot')}</span>
                      </span>
                      <span className="min-w-0 text-sm">
                        <span className="block break-words font-medium">{item.name} <span className="break-all font-mono text-xs font-normal text-muted-foreground">{item.code}</span></span>
                        <span className="block break-words text-[0.8125rem] leading-5 text-muted-foreground">
                          {item.granted
                            ? t('accessQuery.because', { roles: list(item.roles) })
                            : item.roles.length ? t('accessQuery.wouldNeed', { roles: list(item.roles) }) : t('accessQuery.noRoleHasIt')}
                        </span>
                      </span>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="rounded-xl bg-muted px-4 py-5 text-center text-sm text-muted-foreground">{t(query ? 'experience.noResults' : 'roles.noPermissions')}</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
