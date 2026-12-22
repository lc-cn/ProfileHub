'use client'

import { AppWindow } from 'lucide-react'
import { useI18n } from '@/i18n/context'
import type { LoginApplication } from '@/lib/oauth2/login-application'

export function ApplicationMark({ logoUrl }: { logoUrl: string | null | undefined }) {
  return logoUrl ? (
    // 图标是接入方的外部地址，不走图片优化代理
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logoUrl} alt="" width={40} height={40} referrerPolicy="no-referrer" className="size-10 shrink-0 rounded-lg object-contain" />
  ) : (
    <span data-tone="aqua" className="app-tone-tile size-10"><AppWindow className="size-5" aria-hidden /></span>
  )
}

/** 登录、注册等页面顶部的说明：正在登录哪个应用，完成后回到哪里 */
export function ApplicationStrip({ application }: { application: LoginApplication }) {
  const { t } = useI18n()
  return (
    <div className="mb-6 flex items-center gap-3 rounded-2xl bg-muted p-3">
      <ApplicationMark logoUrl={application.logoUrl} />
      <div className="min-w-0">
        <p className="break-words text-sm font-medium">{application.name}</p>
        {application.host ? <p className="break-all text-[0.8125rem] leading-5 text-muted-foreground">{t('login.returnTo', { host: application.host })}</p> : null}
      </div>
    </div>
  )
}
