'use client'

import Link from 'next/link'
import { Compass } from 'lucide-react'
import { StatePanel } from '@/components/common/states'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n/context'

export function NotFoundPanel() {
  const { t } = useI18n()
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-10 sm:py-16">
      <div className="soft-card">
        <h1 className="sr-only">{t('ui.notFoundTitle')}</h1>
        <StatePanel
          icon={Compass}
          title={t('ui.notFoundTitle')}
          description={t('ui.notFoundHint')}
          action={<Button asChild><Link href="/">{t('ui.backHome')}</Link></Button>}
        />
      </div>
    </div>
  )
}
