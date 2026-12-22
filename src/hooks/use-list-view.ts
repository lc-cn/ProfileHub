'use client'

import { useEffect, useMemo, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { applyListView, nextSort, type ListConfig } from '@/lib/list-view'

const storageKey = (path: string) => `list:${path}`

/** 从详情页返回列表时，恢复离开前的筛选和页码 */
export function rememberedListHref(path: string) {
  try {
    return path + (sessionStorage.getItem(storageKey(path)) ?? '')
  } catch {
    return path
  }
}

export function writeParams(changes: Record<string, string>, mode: 'push' | 'replace') {
  const params = new URLSearchParams(window.location.search)
  for (const [key, value] of Object.entries(changes)) {
    if (value) params.set(key, value)
    else params.delete(key)
  }
  const query = params.toString()
  const url = window.location.pathname + (query ? `?${query}` : '')
  if (mode === 'push') window.history.pushState(null, '', url)
  else window.history.replaceState(null, '', url)
}

/** 列表的搜索、筛选、排序和页码，全部保存在地址里。config 须在组件外定义。 */
export function useListView<Row>(rows: Row[] | null, config: ListConfig<Row>) {
  const pathname = usePathname()
  const params = useSearchParams()
  const urlQuery = params.get('q') ?? ''
  const [text, setText] = useState(urlQuery)
  const [seenQuery, setSeenQuery] = useState(urlQuery)
  // 后退、前进或点菜单改变了地址时，同步到输入框
  if (urlQuery !== seenQuery) {
    setSeenQuery(urlQuery)
    if (urlQuery !== text.trim()) setText(urlQuery)
  }

  useEffect(() => {
    const next = text.trim()
    if (next === urlQuery) return
    const timer = setTimeout(() => writeParams({ q: next, page: '' }, 'replace'), 250)
    return () => clearTimeout(timer)
  }, [text, urlQuery])

  const search = params.toString()
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey(pathname), search ? `?${search}` : '')
    } catch {
      // 存储不可用时只是不恢复筛选
    }
  }, [pathname, search])

  const defaultSort = config.defaultSort ?? ''
  const sort = params.get('sort') ?? defaultSort
  const requestedPage = Number(params.get('page') ?? 1)
  const q = text.trim()
  const filterKeys = Object.keys(config.filters ?? {})
  const filters = Object.fromEntries(filterKeys.map((key) => [key, params.get(key) ?? '']))
  const filterState = JSON.stringify(filters)
  const view = useMemo(
    () => applyListView(rows ?? [], config, { q, filters: JSON.parse(filterState), sort, page: q === urlQuery ? requestedPage : 1 }),
    [rows, config, q, urlQuery, filterState, sort, requestedPage]
  )

  return {
    ...view,
    text,
    setText,
    filters,
    setFilter: (key: string, value: string) => writeParams({ [key]: value, page: '' }, 'push'),
    sort,
    setSort: (value: string) => writeParams({ sort: value === defaultSort ? '' : value, page: '' }, 'push'),
    toggleSort: (key: string) => {
      const value = nextSort(sort, key)
      writeParams({ sort: value === defaultSort ? '' : value, page: '' }, 'push')
    },
    setPage: (page: number) => writeParams({ page: page > 1 ? String(page) : '' }, 'push'),
    narrowed: Boolean(q) || Object.values(filters).some(Boolean),
    clear: () => {
      setText('')
      writeParams({ q: '', page: '', ...Object.fromEntries(filterKeys.map((key) => [key, ''])) }, 'push')
    },
    /** 查看条件的标识；变化后清空勾选，避免误操作看不见的行 */
    viewKey: `${q}|${filterState}|${sort}|${view.page}`,
  }
}

export type ListView = Omit<ReturnType<typeof useListView>, 'rows'>
