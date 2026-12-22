'use client'

import Link from 'next/link'
import { ShieldAlert, X } from 'lucide-react'
import { useSession } from 'next-auth/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '@/i18n/context'
import {
  MFA_STATUS_UPDATED_EVENT,
  type MfaStatusUpdatedDetail,
} from '@/lib/mfa-status-broadcast'
import { Button } from '@/components/ui/button'

const STORAGE_PREFIX = 'rbac:mfaEncourageBannerDismissed:'

function storageKey(userId: string) {
  return `${STORAGE_PREFIX}${userId}`
}

export function MfaEncouragementBanner() {
  const { t } = useI18n()
  const { data: session, status } = useSession()
  const [mfaEnabled, setMfaEnabled] = useState<boolean | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const fetchSeq = useRef(0)

  const userId = session?.user?.id
  const role = session?.tenantRole
  const eligible = role === 'owner' || role === 'admin'

  const refetchMfa = useCallback(async () => {
    if (status !== 'authenticated' || !eligible) {
      setMfaEnabled(null)
      return
    }
    const id = ++fetchSeq.current
    try {
      const res = await fetch('/api/security/mfa/status')
      const data = (await res.json()) as { mfaEnabled?: boolean }
      if (id !== fetchSeq.current) return
      if (typeof data.mfaEnabled === 'boolean') setMfaEnabled(data.mfaEnabled)
      else setMfaEnabled(null)
    } catch {
      if (id === fetchSeq.current) setMfaEnabled(null)
    }
  }, [status, eligible])

  useEffect(() => {
    if (!userId) {
      queueMicrotask(() => setDismissed(false))
      return
    }
    try {
      const v = localStorage.getItem(storageKey(userId)) === '1'
      queueMicrotask(() => setDismissed(v))
    } catch {
      queueMicrotask(() => setDismissed(false))
    }
  }, [userId])

  useEffect(() => {
    queueMicrotask(() => {
      if (status !== 'authenticated' || !eligible || dismissed) {
        setMfaEnabled(null)
        return
      }
      setMfaEnabled(null)
      void refetchMfa()
    })
  }, [status, eligible, dismissed, userId, refetchMfa])

  useEffect(() => {
    const onDetail = (e: Event) => {
      const ce = e as CustomEvent<MfaStatusUpdatedDetail>
      if (typeof ce.detail?.mfaEnabled === 'boolean') setMfaEnabled(ce.detail.mfaEnabled)
    }
    window.addEventListener(MFA_STATUS_UPDATED_EVENT, onDetail as EventListener)
    return () => window.removeEventListener(MFA_STATUS_UPDATED_EVENT, onDetail as EventListener)
  }, [])

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && eligible && !dismissed && status === 'authenticated') {
        void refetchMfa()
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [eligible, dismissed, refetchMfa, status])

  function onDismiss() {
    if (!userId) return
    try {
      localStorage.setItem(storageKey(userId), '1')
    } catch {
      /* ignore */
    }
    setDismissed(true)
  }

  if (status !== 'authenticated' || session?.mfaPending || !eligible || dismissed) {
    return null
  }
  if (mfaEnabled !== false) return null

  return (
    <div
      role="region"
      aria-label={t('mfaBanner.ariaLabel')}
      className="mx-auto mt-3 w-full max-w-[80rem] px-4 sm:px-6 lg:px-8"
    >
      <div className="flex items-center gap-3 rounded-2xl bg-warning-soft py-2 pl-4 pr-2 text-sm text-warning">
        <ShieldAlert className="size-4 shrink-0" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4">
          <p>{t('mfaBanner.body')}</p>
          <Link href="/profile?tab=security" className="rounded-md py-1.5 font-medium underline underline-offset-4 md:py-1">
            {t('mfaBanner.cta')}
          </Link>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-warning"
          onClick={onDismiss}
          aria-label={t('mfaBanner.dismissAria')}
        >
          <X className="size-4" aria-hidden />
        </Button>
      </div>
    </div>
  )
}
