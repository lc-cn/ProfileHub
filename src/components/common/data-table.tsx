'use client'

import type { MouseEvent, ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import type { Selection } from '@/hooks/use-selection'
import { useI18n } from '@/i18n/context'
import { parseSort } from '@/lib/list-view'
import { cn } from '@/lib/utils'

export type Column<Row> = {
  key: string
  header: string
  cell: (row: Row) => ReactNode
  /** title：手机卡片的标题；actions：卡片底部的操作区 */
  role?: 'title' | 'actions'
  numeric?: boolean
  /** 可按此列排序，key 要与列表配置里的排序名一致 */
  sortable?: boolean
  className?: string
}

const isEmpty = (value: ReactNode) => value === null || value === undefined || value === ''
const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [role="checkbox"]'

/**
 * 数据表。768 以下每行显示为一张卡片，列名来自 header（样式见 globals.css 的 .app-table）。
 * 改变 display 会让部分浏览器丢掉表格语义，所以显式写出 role。
 */
export function DataTable<Row>({ label, columns, rows, rowKey, busy = false, rowHref, sort, selection, selectBlocked, rowName }: {
  label: string
  columns: Column<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  /** 正在刷新：保留旧内容并降低透明度 */
  busy?: boolean
  /** 整行进入详情。名称是真正的链接，点行内空白处只是鼠标便利 */
  rowHref?: (row: Row) => string
  sort?: { value: string; onToggle: (key: string) => void }
  selection?: Selection
  /** 不能参与批量操作的原因；返回 null 表示可以勾选 */
  selectBlocked?: (row: Row) => string | null
  /** 勾选框的无障碍名称 */
  rowName?: (row: Row) => string
}) {
  const { t } = useI18n()
  const router = useRouter()
  const sorted = parseSort(sort?.value ?? '')
  const selectableIds = selection ? rows.filter((row) => !selectBlocked?.(row)).map(rowKey) : []

  function openRow(event: MouseEvent<HTMLTableRowElement>, row: Row) {
    if (!rowHref || event.defaultPrevented || !(event.target instanceof Element)) return
    // 菜单和弹窗渲染在表格外，但点击事件仍会传到这里
    if (!event.currentTarget.contains(event.target) || event.target.closest(INTERACTIVE)) return
    if (window.getSelection()?.toString()) return
    if (event.metaKey || event.ctrlKey) window.open(rowHref(row), '_blank', 'noopener')
    else router.push(rowHref(row))
  }

  return (
    <div className="md:overflow-x-auto">
      <table role="table" aria-label={label} aria-busy={busy} data-selectable={Boolean(selection)} className={cn('app-table transition-opacity', busy && 'opacity-55')}>
        <thead role="rowgroup">
          <tr role="row">
            {selection ? (
              <th role="columnheader" scope="col" className="w-12">
                <Checkbox
                  className="block"
                  aria-label={t('console.selectPage')}
                  disabled={selectableIds.length === 0}
                  checked={selection.stateOf(selectableIds)}
                  onCheckedChange={() => selection.toggleAll(selectableIds)}
                />
              </th>
            ) : null}
            {columns.map((column) => {
              const active = column.sortable && sort && sorted.key === column.key
              const SortIcon = active ? (sorted.descending ? ArrowDown : ArrowUp) : ChevronsUpDown
              return (
                <th
                  key={column.key}
                  role="columnheader"
                  scope="col"
                  aria-sort={active ? (sorted.descending ? 'descending' : 'ascending') : undefined}
                  className={cn((column.numeric || column.role === 'actions') && 'text-right', column.className?.match(/\S*:hidden\b/g))}
                >
                  {column.sortable && sort ? (
                    <button type="button" onClick={() => sort.onToggle(column.key)} className={cn('-mx-1.5 inline-flex min-h-7 items-center gap-1 rounded-md px-1.5 hover:text-foreground', active && 'text-foreground')}>
                      {column.header}
                      <SortIcon className={cn('size-3.5', !active && 'opacity-55')} aria-hidden />
                    </button>
                  ) : column.role === 'actions' ? <span className="sr-only">{column.header}</span> : column.header}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => {
            const id = rowKey(row)
            const blocked = selection ? selectBlocked?.(row) ?? null : null
            return (
              <tr
                key={id}
                role="row"
                data-selected={selection?.has(id) || undefined}
                onClick={rowHref ? (event) => openRow(event, row) : undefined}
                className={cn(rowHref && 'cursor-pointer')}
              >
                {selection ? (
                  <td role="cell" data-role="select" title={blocked ?? undefined}>
                    <Checkbox
                      className="block"
                      aria-label={t('console.selectRow', { name: rowName?.(row) ?? id }) + (blocked ? `（${blocked}）` : '')}
                      disabled={blocked !== null}
                      checked={selection.has(id)}
                      onCheckedChange={() => selection.toggle(id)}
                    />
                  </td>
                ) : null}
                {columns.map((column) => {
                  const content = column.cell(row)
                  return (
                    <td
                      key={column.key}
                      role="cell"
                      data-label={column.header}
                      data-role={column.role}
                      data-empty={isEmpty(content)}
                      className={cn(
                        column.role === 'title' && 'font-medium',
                        column.numeric && 'tabular-nums md:text-right',
                        column.className
                      )}
                    >
                      {column.role === 'actions' && !isEmpty(content) ? (
                        <div className="flex flex-wrap items-center justify-end gap-1 md:flex-nowrap">{content}</div>
                      ) : isEmpty(content) && column.role !== 'actions' ? (
                        <span className="text-muted-foreground">—</span>
                      ) : column.role === 'title' && rowHref ? (
                        <Link href={rowHref(row)} className="rounded underline-offset-4 hover:underline">{content}</Link>
                      ) : content}
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
