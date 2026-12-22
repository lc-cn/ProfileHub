'use client'

import { useEffect } from 'react'
import { CloudAlert } from 'lucide-react'
import { StatePanel } from '@/components/common/states'
import { PageShell } from '@/components/layout/page-shell'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n/context'

export default function DashboardError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n()

  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <PageShell>
      <div className="soft-card">
        <StatePanel
          icon={CloudAlert}
          danger
          role="alert"
          title={t('ui.pageErrorTitle')}
          description={t('ui.pageErrorHint')}
          action={<Button onClick={() => retry()}>{t('ui.retry')}</Button>}
        />
      </div>
    </PageShell>
  )
}
