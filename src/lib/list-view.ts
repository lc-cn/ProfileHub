/** 列表的筛选、排序和分页，纯函数，便于单测。 */
type SortValue = string | number
export type ListConfig<Row> = {
  /** 参与搜索的文字 */
  search: (row: Row) => (string | null | undefined)[]
  filters?: Record<string, (row: Row, value: string) => boolean>
  sorts?: Record<string, (row: Row) => SortValue>
  /** 如 `-createdAt`，减号表示倒序 */
  defaultSort?: string
}
export type ListState = { q: string; filters: Record<string, string>; sort: string; page: number }

export const PAGE_SIZE = 20

export function parseSort(sort: string) {
  const descending = sort.startsWith('-')
  return { key: descending ? sort.slice(1) : sort, descending }
}

/** 点列头：先按升序，再点变倒序 */
export function nextSort(current: string, key: string) {
  return current === key ? `-${key}` : key
}

export function applyListView<Row>(rows: Row[], config: ListConfig<Row>, state: ListState) {
  const words = state.q.toLowerCase().split(/\s+/).filter(Boolean)
  const matched = rows.filter((row) => {
    const text = config.search(row).join('\n').toLowerCase()
    return words.every((word) => text.includes(word)) &&
      Object.entries(state.filters).every(([key, value]) => !value || (config.filters?.[key]?.(row, value) ?? true))
  })
  const { key, descending } = parseSort(state.sort)
  const read = config.sorts?.[key]
  const sorted = read
    ? matched.toSorted((a, b) => {
        const [x, y] = [read(a), read(b)]
        const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'zh-CN', { numeric: true })
        return descending ? -order : order
      })
    : matched
  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE))
  // 地址里的页码可能已经超出范围（例如刚删完最后一页）
  const page = Math.min(Math.max(1, Math.trunc(state.page) || 1), pageCount)
  return { rows: sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: sorted.length, page, pageCount }
}
