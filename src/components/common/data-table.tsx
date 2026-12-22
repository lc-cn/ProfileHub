import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export type Column<Row> = {
  key: string
  header: string
  cell: (row: Row) => ReactNode
  /** title：手机卡片的标题；actions：卡片底部的操作区 */
  role?: 'title' | 'actions'
  numeric?: boolean
  className?: string
}

const isEmpty = (value: ReactNode) => value === null || value === undefined || value === ''

/**
 * 数据表。768 以下每行显示为一张卡片，列名来自 header（样式见 globals.css 的 .app-table）。
 * 改变 display 会让部分浏览器丢掉表格语义，所以显式写出 role。
 */
export function DataTable<Row>({ label, columns, rows, rowKey, busy = false }: {
  label: string
  columns: Column<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  /** 正在刷新：保留旧内容并降低透明度 */
  busy?: boolean
}) {
  return (
    <div className="md:overflow-x-auto">
      <table role="table" aria-label={label} aria-busy={busy} className={cn('app-table transition-opacity', busy && 'opacity-55')}>
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => (
              <th key={column.key} role="columnheader" scope="col" className={cn((column.numeric || column.role === 'actions') && 'text-right')}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={rowKey(row)} role="row">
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
                    ) : isEmpty(content) && column.role !== 'actions' ? <span className="text-muted-foreground">—</span> : content}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
