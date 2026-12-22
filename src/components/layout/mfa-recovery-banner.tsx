'use client'

import { useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { getCsrfToken, useSession } from 'next-auth/react'
import { Button } from '@/components/ui/button'
import { useErrorText } from '@/hooks/use-error-text'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

const URL = '/api/security/mfa/recovery'
type Pending = { userId: string; availableAt: string }

/** 有人申请通过邮件关闭两步验证时，提醒已登录的本人，并可直接取消。不能关闭，直到申请取消或失效 */
export function MfaRecoveryBanner() {
  const { t, locale } = useI18n()
  const { data: session } = useSession()
  const { toast } = useToast()
  const errorText = useErrorText()
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const userId = session?.user?.id

  useEffect(() => {
    if (!userId) return
    let active = true
    const load = async () => {
      try {
        const data = await requestJson<{ pending: { availableAt: string } | null }>(URL)
        if (active) setPending(data.pending && { userId, ...data.pending })
      } catch {
        // 提示加载失败不影响页面；下次回到页面时再查
      }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    void load()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [userId])

  if (!pending || pending.userId !== userId) return null

  async function cancel() {
    setBusy(true)
    try {
      await requestJson(URL, { method: 'DELETE', body: { csrfToken: await getCsrfToken() } })
      setPending(null)
      toast({ title: t('mfaRecovery.cancelled') })
    } catch (failure) {
      toast({ title: errorText(failure), variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const date = new Date(pending.availableAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div role="alert" className="mx-auto mt-3 w-full max-w-[80rem] px-4 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-3 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger sm:flex-row sm:items-center">
        <ShieldAlert className="hidden size-4 shrink-0 sm:block" aria-hidden />
        <p className="min-w-0 flex-1 leading-[1.375rem]">{t('mfaRecovery.body', { date })}</p>
        <Button type="button" variant="destructive" size="sm" loading={busy} onClick={() => void cancel()}>{t('mfaRecovery.cancel')}</Button>
      </div>
    </div>
  )
}
