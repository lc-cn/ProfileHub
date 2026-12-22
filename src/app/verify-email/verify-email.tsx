'use client'

import { useState } from 'react'
import Link from 'next/link'
import { getCsrfToken, useSession } from 'next-auth/react'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { Button } from '@/components/ui/button'
import { useErrorText } from '@/hooks/use-error-text'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

/** 由用户点击确认，而不是打开即生效：邮件安全扫描会自动打开链接 */
export function VerifyEmail({ token }: { token: string }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const { data: session, update } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')

  async function confirm() {
    setBusy(true)
    setError('')
    try {
      const result = await requestJson<{ email: string }>('/api/profile/email/confirm', {
        method: 'POST',
        body: { token, csrfToken: await getCsrfToken() },
      })
      setEmail(result.email)
      await update({})
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const back = <Button asChild variant="outline" className="w-full"><Link href="/profile">{t('verifyEmail.back')}</Link></Button>

  if (email) return <AuthFrame title={t('verifyEmail.done')} description={email}>{back}</AuthFrame>

  return (
    <AuthFrame title={t('verifyEmail.title')} description={t('verifyEmail.intro')}>
      <div className="app-form-stack">
        <FormAlert>{error || (token ? '' : t('verifyEmail.missing'))}</FormAlert>
        {session?.user ? (
          <p className="break-words rounded-xl bg-muted px-4 py-3 text-sm">{session.user.name}<br /><span className="text-muted-foreground">{session.user.email}</span></p>
        ) : null}
        <Button className="w-full" loading={busy} disabled={!token} onClick={() => void confirm()}>
          {t(busy ? 'verifyEmail.confirming' : 'verifyEmail.confirm')}
        </Button>
        {back}
      </div>
    </AuthFrame>
  )
}
