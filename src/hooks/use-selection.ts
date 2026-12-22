'use client'

import { useEffect, useState } from 'react'

/** 批量操作的勾选状态。viewKey 变化（搜索、筛选、翻页）后自动清空。 */
export function useSelection(selectable: string[], viewKey = '') {
  const [state, setState] = useState({ viewKey, ids: [] as string[] })
  const ids = state.viewKey === viewKey ? state.ids.filter((id) => selectable.includes(id)) : []
  const set = (next: string[]) => setState({ viewKey, ids: next })
  const active = ids.length > 0

  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      // 弹窗和菜单自己处理 Esc
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      setState((prev) => ({ ...prev, ids: [] }))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  return {
    ids,
    set,
    clear: () => set([]),
    has: (id: string) => ids.includes(id),
    toggle: (id: string) => set(ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]),
    /** 这组行全选、半选或未选 */
    stateOf: (group: string[]): boolean | 'indeterminate' => {
      const count = group.filter((id) => ids.includes(id)).length
      return count === 0 ? false : count === group.length ? true : 'indeterminate'
    },
    toggleAll: (group: string[]) =>
      set(group.every((id) => ids.includes(id)) ? ids.filter((id) => !group.includes(id)) : [...new Set([...ids, ...group])]),
  }
}

export type Selection = ReturnType<typeof useSelection>
