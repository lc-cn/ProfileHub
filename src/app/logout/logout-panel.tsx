'use client'

import Link from 'next/link'
import { AppWindow, LogOut, User } from 'lucide-react'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import { Button } from '@/components/ui/button'
import { useAccounts } from '@/hooks/use-accounts'
import { useI18n } from '@/i18n/context'

type Props = {
  account: { id: string; name: string; email: string }
  /** 这个浏览器还登录了其他账号 */
  hasOthers: boolean
  /** 发起退出的应用；用户自己打开本页时为 null */
  application: { name: string; logoUrl: string | null } | null
  /** 站内地址：回到应用的中转地址，或登录页 */
  afterSignOut: string
}

export function LogoutPanel({ account, hasOthers, application, afterSignOut }: Props) {
  const { t } = useI18n()
  const { busy, error, signOutOne, signOutAll } = useAccounts()

  return (
    <AuthFrame
      title={t('logout.title')}
      description={application ? t('logout.requestedBy', { name: application.name }) : t('logout.intro')}
    >
      <div className="app-form-stack">
        <FormAlert>{error}</FormAlert>
        <div className="divide-y divide-border rounded-2xl bg-muted px-4">
          <div className="flex items-center gap-3 py-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-rose-soft font-semibold text-rose" aria-hidden>
              {account.name ? Array.from(account.name)[0] : <User className="size-5" />}
            </span>
            <div className="min-w-0">
              <p className="break-words font-medium">{account.name || account.email}</p>
              {account.name && account.email ? <p className="break-all text-sm text-muted-foreground">{account.email}</p> : null}
            </div>
          </div>
          {application ? (
            <div className="flex items-center gap-3 py-4">
              {application.logoUrl ? (
                // 应用图标是外部地址，不经过图片优化代理
                // eslint-disable-next-line @next/next/no-img-element
                <img src={application.logoUrl} alt="" width={40} height={40} referrerPolicy="no-referrer" className="size-10 shrink-0 rounded-lg object-contain" />
              ) : (
                <span data-tone="aqua" className="app-tone-tile size-10"><AppWindow className="size-5" aria-hidden /></span>
              )}
              <div className="min-w-0">
                <p className="text-[0.8125rem] text-muted-foreground">{t('logout.from')}</p>
                <p className="break-words font-medium">{application.name}</p>
              </div>
            </div>
          ) : null}
        </div>
        <p className="text-sm leading-[1.375rem] text-muted-foreground">{t(hasOthers ? 'logout.scopeOne' : 'logout.scope')}</p>
        <div className="flex flex-col gap-3 sm:flex-row-reverse">
          <Button className="sm:flex-1" loading={busy === account.id} disabled={busy !== null} onClick={() => void signOutOne(account.id, afterSignOut)}>
            {busy === account.id ? null : <LogOut className="size-4" aria-hidden />}
            {t(busy === account.id ? 'logout.confirming' : hasOthers ? 'logout.confirmOne' : 'logout.confirm')}
          </Button>
          <Button asChild variant="outline" className="sm:flex-1"><Link href="/">{t('logout.stay')}</Link></Button>
        </div>
        {hasOthers ? (
          <Button variant="ghost" className="w-full text-danger" loading={busy === 'all'} disabled={busy !== null} onClick={() => void signOutAll(afterSignOut)}>
            {t('accounts.signOutAll')}
          </Button>
        ) : null}
      </div>
    </AuthFrame>
  )
}

export function SignedOutPanel() {
  const { t } = useI18n()
  return (
    <AuthFrame title={t('logout.done')} description={t('logout.doneHint')}>
      <Button asChild className="w-full"><Link href="/login">{t('logout.signInAgain')}</Link></Button>
    </AuthFrame>
  )
}
