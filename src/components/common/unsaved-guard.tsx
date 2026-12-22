'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { useI18n } from '@/i18n/context'

/** 有未保存的修改时，点站内链接先确认，关闭或刷新页面由浏览器提醒 */
export function UnsavedGuard({ dirty }: { dirty: boolean }) {
  const { t } = useI18n()
  const router = useRouter()
  const [target, setTarget] = useState<string | null>(null)

  useEffect(() => {
    if (!dirty) return
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
      if (!link || link.target === '_blank' || link.hasAttribute('download') || link.origin !== window.location.origin) return
      if (link.pathname === window.location.pathname && link.search === window.location.search) return
      event.preventDefault()
      // 页面上可能有几张卡片同时未保存，只问一次
      event.stopImmediatePropagation()
      setTarget(link.pathname + link.search + link.hash)
    }
    window.addEventListener('beforeunload', onUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty])

  return (
    <ConfirmDialog
      confirmation={target === null ? null : {
        title: t('console.leaveTitle'),
        description: t('console.leaveDesc'),
        action: t('console.leaveAction'),
      }}
      onClose={() => setTarget(null)}
      onConfirm={async () => {
        if (target) router.push(target)
      }}
    />
  )
}
