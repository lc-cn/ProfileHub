'use client'

import { useState } from 'react'
import { useSession } from 'next-auth/react'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { SearchInput } from '@/components/common/search-input'
import { ListSkeleton, LoadFailed } from '@/components/common/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useDebounced, useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import type { AccountSummary } from '@/lib/data-access'
import { requestJson } from '@/lib/request-json'

export function PlatformAccounts() {
  const { data: session } = useSession()
  const { toast } = useToast()
  const [search, setSearch] = useState('')
  const { data, loading, failed, reload } = useResource<{ users: AccountSummary[] }>(
    `/api/platform/users?search=${encodeURIComponent(useDebounced(search))}`
  )
  const [pending, setPending] = useState<AccountSummary | null>(null)

  const columns: Column<AccountSummary>[] = [
    { key: 'name', header: '姓名', role: 'title', cell: (row) => row.name },
    { key: 'email', header: '邮箱', cell: (row) => <span className="break-all">{row.email}</span> },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (row.status ? <Badge variant="success">正常</Badge> : <Badge variant="warning">已停用</Badge>),
    },
    {
      key: 'actions',
      header: '操作',
      role: 'actions',
      cell: (row) =>
        row.id === session?.user?.id ? null : (
          <Button
            variant={row.status ? 'ghost' : 'outline'}
            size="sm"
            className={row.status ? 'text-danger' : undefined}
            aria-label={`${row.status ? '停用' : '恢复'} ${row.name}`}
            onClick={() => setPending(row)}
          >
            {row.status ? '停用' : '恢复'}
          </Button>
        ),
    },
  ]

  return (
    <div className="space-y-4">
      <SearchInput value={search} onChange={setSearch} label="按邮箱、姓名或用户 ID 查找" />
      {failed ? <LoadFailed onRetry={reload} />
        : !data ? <ListSkeleton rows={4} />
        : data.users.length ? <DataTable label="账号列表" columns={columns} rows={data.users} rowKey={(row) => row.id} busy={loading} />
        : <p className="py-6 text-center text-sm text-muted-foreground">没有找到账号</p>}
      <ConfirmDialog
        confirmation={pending && (pending.status ? {
          title: '停用账号',
          description: `停用“${pending.name}”（${pending.email}）？对方会立即退出 ProfileHub，也不能再登录任何已接入的应用。之后可以恢复。`,
          action: '停用账号',
          busyAction: '正在停用…',
        } : {
          title: '恢复账号',
          description: `恢复“${pending.name}”（${pending.email}）？恢复后，对方需要重新登录各个应用。`,
          action: '恢复账号',
          busyAction: '正在恢复…',
          destructive: false,
        })}
        onClose={() => setPending(null)}
        onConfirm={async () => {
          if (!pending) return
          await requestJson(`/api/platform/users/${pending.id}`, { method: 'PATCH', body: { status: !pending.status } })
          toast({ title: pending.status ? '账号已停用' : '账号已恢复' })
          reload()
        }}
      />
    </div>
  )
}
