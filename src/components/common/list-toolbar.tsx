'use client'

import { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { NativeSelect } from '@/components/common/native-select'
import { SearchInput } from '@/components/common/search-input'
import { Button } from '@/components/ui/button'
import type { ListView } from '@/hooks/use-list-view'
import { useI18n } from '@/i18n/context'

type Option = { value: string; label: string }

/** 列表上方的搜索、筛选和数量。按 / 聚焦搜索框。 */
export function ListToolbar({ view, searchLabel, filters = [], sortOptions = [], ready = true }: {
  view: ListView
  searchLabel: string
  filters?: { key: string; label: string; options: Option[] }[]
  /** 手机上没有表头，用下拉代替点列头排序 */
  sortOptions?: Option[]
  ready?: boolean
}) {
  const { t } = useI18n()
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="alertdialog"]')) return
      event.preventDefault()
      root.current?.querySelector('input')?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div ref={root} className="flex flex-wrap items-center gap-2">
      <div className="w-full sm:w-72"><SearchInput value={view.text} onChange={view.setText} label={searchLabel} /></div>
      {filters.map(({ key, label, options }) => (
        <div key={key} className="min-w-32 flex-1 sm:flex-none">
          <NativeSelect aria-label={label} value={view.filters[key]} onChange={(event) => view.setFilter(key, event.target.value)}>
            {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </NativeSelect>
        </div>
      ))}
      {sortOptions.length > 0 ? (
        <div className="min-w-32 flex-1 md:hidden">
          <NativeSelect aria-label={t('console.sortBy')} value={view.sort} onChange={(event) => view.setSort(event.target.value)}>
            {sortOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </NativeSelect>
        </div>
      ) : null}
      {view.narrowed ? <Button variant="ghost" onClick={view.clear}>{t('console.clearFilters')}</Button> : null}
      <p role="status" className="ml-auto whitespace-nowrap text-[0.8125rem] tabular-nums text-muted-foreground">
        {ready ? t('ui.resultCount', { count: view.total }) : ''}
      </p>
    </div>
  )
}

export function Pagination({ page, pageCount, onChange }: { page: number; pageCount: number; onChange: (page: number) => void }) {
  const { t } = useI18n()
  if (pageCount <= 1) return null
  return (
    <nav aria-label={t('console.pagination')} className="mt-4 flex items-center justify-end gap-2">
      <p className="mr-2 text-[0.8125rem] tabular-nums text-muted-foreground" aria-live="polite">{t('console.pageOf', { page, total: pageCount })}</p>
      <Button variant="outline" size="icon-sm" aria-label={t('organizationsCurrent.members.prevPage')} disabled={page <= 1} onClick={() => onChange(page - 1)}><ChevronLeft className="size-4" aria-hidden /></Button>
      <Button variant="outline" size="icon-sm" aria-label={t('organizationsCurrent.members.nextPage')} disabled={page >= pageCount} onClick={() => onChange(page + 1)}><ChevronRight className="size-4" aria-hidden /></Button>
    </nav>
  )
}
