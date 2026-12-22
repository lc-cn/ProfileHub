'use client'

import Link from 'next/link'
import { Check } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useI18n } from '@/i18n/context'

type Permission = { id: string; name: string; code: string; feature?: { name: string } }
type Role = { id: string; name: string; isDefault: boolean; permissions: { permission: { id: string } }[] }

/** 角色对照表：每行一个权限，每列一个角色。角色多时横向滚动，权限名固定在左侧。 */
export function RoleMatrix({ applicationId, roles, permissions }: { applicationId: string; roles: Role[]; permissions: Permission[] }) {
  const { t } = useI18n()
  const columns = roles.map((role) => ({ ...role, held: new Set(role.permissions.map((entry) => entry.permission.id)) }))
  const modules = [...new Set(permissions.map((permission) => permission.feature?.name ?? ''))]
    .map((name) => [name, permissions.filter((permission) => (permission.feature?.name ?? '') === name)] as const)
  const sticky = 'sticky left-0 z-[1] bg-card'
  return (
    <Card>
      <CardHeader>
        <CardTitle id="role-matrix">{t('matrix.title')}</CardTitle>
        <CardDescription>{t('matrix.desc')}</CardDescription>
      </CardHeader>
      <CardContent>
        <div role="region" aria-labelledby="role-matrix" tabIndex={0} className="relative max-h-[70dvh] overflow-auto rounded-xl border border-border">
          <table className="w-full border-separate border-spacing-0 text-left text-sm">
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 top-0 z-[3] min-w-36 bg-muted px-4 py-2.5 text-xs font-medium text-muted-foreground">{t('permissions.colName')}</th>
                {columns.map((role) => (
                  <th key={role.id} scope="col" className="sticky top-0 z-[2] min-w-24 max-w-40 bg-muted px-3 py-2.5 text-center text-xs font-medium">
                    <span className="block break-words">{role.name}</span>
                    {role.isDefault ? <Badge variant="tone" className="mt-1">{t('roles.defaultBadge')}</Badge> : null}
                  </th>
                ))}
              </tr>
            </thead>
            {modules.map(([module, items]) => (
              <tbody key={module}>
                <tr>
                  <th scope="rowgroup" colSpan={columns.length + 1} className="border-t border-border bg-card px-4 pb-1 pt-3 text-xs font-medium text-muted-foreground">
                    <span className="sticky left-4">{module}</span>
                  </th>
                </tr>
                {items.map((permission) => (
                  <tr key={permission.id}>
                    <th scope="row" className={`${sticky} max-w-48 px-4 py-2.5 font-normal sm:max-w-72`}>
                      <Link
                        href={`/access?${new URLSearchParams({ application: applicationId, permission: permission.id })}`}
                        className="block break-words rounded font-medium underline-offset-4 hover:underline"
                      >
                        {permission.name}
                      </Link>
                      <span className="block break-all font-mono text-xs text-muted-foreground">{permission.code}</span>
                    </th>
                    {columns.map((role) => (
                      <td key={role.id} className="px-3 py-2.5 text-center">
                        {role.held.has(permission.id) ? (
                          <span className="inline-grid size-7 place-items-center rounded-full bg-jade-soft text-jade">
                            <Check className="size-4" aria-hidden />
                            <span className="sr-only">{t('matrix.has')}</span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground"><span aria-hidden>–</span><span className="sr-only">{t('matrix.hasNot')}</span></span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </CardContent>
    </Card>
  )
}
