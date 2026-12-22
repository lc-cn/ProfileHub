'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DataTable, type Column } from '@/components/common/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useToast } from '@/hooks/use-toast'
import { requestJson } from '@/lib/request-json'

export type PlatformTenantOverviewRow = {
  id: string
  name: string
  slug: string
  createdAt: string
  updatedAt: string
  suspendedAt: string | null
  archivedAt: string | null
  applicationCount: number
  memberCount: number
}

type Operation = 'suspend' | 'unsuspend' | 'archive'

const operations: Record<
  Operation,
  { title: string; description: (name: string) => string; action: string; busyAction: string; done: string; destructive: boolean; body: object }
> = {
  suspend: {
    title: '暂停组织',
    description: (name) => `暂停“${name}”？暂停期间，这个组织不能修改数据，部分登录流程也可能受限。之后可以随时恢复。`,
    action: '暂停组织',
    busyAction: '正在暂停…',
    done: '组织已暂停',
    destructive: true,
    body: { suspended: true },
  },
  unsuspend: {
    title: '恢复组织',
    description: (name) => `恢复“${name}”？恢复后，成员可以继续修改数据。`,
    action: '恢复组织',
    busyAction: '正在恢复…',
    done: '组织已恢复',
    destructive: false,
    body: { suspended: false },
  },
  archive: {
    title: '归档组织',
    description: (name) => `归档“${name}”？归档后这个组织只能查看，目前没有解除归档的功能。`,
    action: '归档组织',
    busyAction: '正在归档…',
    done: '组织已归档',
    destructive: true,
    body: { archived: true },
  },
}

export function PlatformTenantsTable({ rows }: { rows: PlatformTenantOverviewRow[] }) {
  const router = useRouter()
  const { toast } = useToast()
  const [pending, setPending] = useState<{ tenant: PlatformTenantOverviewRow; operation: Operation } | null>(null)
  const copy = pending && operations[pending.operation]

  const columns: Column<PlatformTenantOverviewRow>[] = [
    { key: 'name', header: '名称', role: 'title', cell: (row) => row.name },
    { key: 'slug', header: '组织标识', cell: (row) => row.slug, className: 'font-mono text-[0.8125rem] text-muted-foreground' },
    {
      key: 'status',
      header: '状态',
      cell: (row) =>
        row.archivedAt ? <Badge variant="secondary">已归档</Badge>
        : row.suspendedAt ? <Badge variant="warning">已暂停</Badge>
        : <Badge variant="success">正常</Badge>,
    },
    { key: 'members', header: '成员', numeric: true, cell: (row) => row.memberCount },
    { key: 'applications', header: '应用', numeric: true, cell: (row) => row.applicationCount },
    {
      key: 'createdAt',
      header: '创建时间',
      // 数据库时间有两种写法，统一取日期部分，服务端与浏览器结果一致
      cell: (row) => row.createdAt.slice(0, 10).replaceAll('-', '/'),
      className: 'whitespace-nowrap text-muted-foreground',
    },
    {
      key: 'actions',
      header: '操作',
      role: 'actions',
      cell: (row) =>
        row.archivedAt ? null : (
          <>
            <Button
              variant="outline"
              size="sm"
              aria-label={`${row.suspendedAt ? '恢复' : '暂停'} ${row.name}`}
              onClick={() => setPending({ tenant: row, operation: row.suspendedAt ? 'unsuspend' : 'suspend' })}
            >
              {row.suspendedAt ? '恢复' : '暂停'}
            </Button>
            <Button variant="ghost" size="sm" className="text-danger" aria-label={`归档 ${row.name}`} onClick={() => setPending({ tenant: row, operation: 'archive' })}>
              归档
            </Button>
          </>
        ),
    },
  ]

  return (
    <>
      <DataTable label="组织列表" columns={columns} rows={rows} rowKey={(row) => row.id} />
      <ConfirmDialog
        confirmation={pending && copy && { ...copy, description: copy.description(pending.tenant.name) }}
        onClose={() => setPending(null)}
        onConfirm={async () => {
          if (!pending || !copy) return
          await requestJson(`/api/platform/tenants/${pending.tenant.id}/lifecycle`, { method: 'PATCH', body: copy.body })
          toast({ title: copy.done })
          router.refresh()
        }}
      />
    </>
  )
}
