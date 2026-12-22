'use client'

import { useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n/context'

const CHANNEL = 'profilehub-account'

/**
 * 当前账号由所有标签页共用。在其他标签页换了账号后，本页显示的仍是原账号的数据，
 * 而新的操作会以新账号执行，因此提示刷新。不自动刷新，以免丢失正在填写的内容。
 */
export function AccountChangedNotice() {
  const { t } = useI18n()
  const { data } = useSession()
  const userId = data?.user?.id
  const pageUser = useRef<string | null>(null)
  const [changed, setChanged] = useState(false)

  useEffect(() => {
    if (!userId || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(CHANNEL)
    pageUser.current ??= userId
    const compare = (id: unknown) => setChanged(id !== pageUser.current)
    compare(userId)
    channel.onmessage = (event) => compare(event.data)
    channel.postMessage(userId)
    return () => channel.close()
  }, [userId])

  if (!changed) return null
  return (
    <div role="alert" className="glass glass-strong fixed inset-x-4 bottom-4 z-[70] mx-auto flex max-w-lg flex-wrap items-center gap-3 rounded-2xl p-4 shadow-float">
      <p className="min-w-48 flex-1 text-sm">{t('accounts.changedElsewhere')}</p>
      <Button type="button" onClick={() => window.location.reload()}>{t('accounts.reload')}</Button>
    </div>
  )
}
