'use client'

import Link from 'next/link'
import { Check, CircleUserRound, UserPlus } from 'lucide-react'
import { AccountList } from '@/components/accounts/account-list'
import { useAccounts } from '@/hooks/use-accounts'
import { useI18n } from '@/i18n/context'
import { Button } from '@/components/ui/button'
import { FormAlert } from '@/components/common/form-dialog'
import { AuthFrame } from '@/components/layout/auth-frame'
import type { BrowserAccount } from '@/lib/browser-accounts'

const scopeDescriptions: Record<string, [string, string]> = {
  openid: ['确认你的身份，并向应用提供账号标识。', 'Confirm your identity and share your account identifier.'],
  profile: ['读取你的基本资料，例如姓名和头像。', 'Read your basic profile, such as your name and picture.'],
  email: ['读取你的邮箱地址及邮箱验证状态。', 'Read your email address and its verification status.'],
  permissions: ['读取你在此应用中的角色和权限。', 'Read your roles and permissions in this application.'],
  offline_access: ['允许应用在访问令牌过期后使用刷新令牌继续访问已同意的信息，直到刷新令牌过期或被撤销。', 'Let the app renew access to the information you approve until its refresh token expires or is revoked.'],
}

export function ConsentView({ applicationName, logoUri, account, accounts, allowed, choose, addAccountUrl, redirectUri, fields, links }: {
  applicationName: string; logoUri?: string | null; account: { id: string; label: string }
  /** 这个浏览器里已登录的账号 */
  accounts: BrowserAccount[]
  /** 当前账号能否登录该应用 */
  allowed: boolean
  /** 应用要求用户选择账号 */
  choose: boolean
  addAccountUrl: string; redirectUri: string; fields: Record<string, string>
  links: { href: string; kind: 'home' | 'privacy' | 'terms' }[]
}) {
  const { locale, t } = useI18n()
  const zh = locale === 'zh'
  const accountSwitch = useAccounts()
  const several = accounts.length > 1
  const destination = new URL(redirectUri).host
  const labels = { home: zh ? '应用主页' : 'Application website', privacy: zh ? '隐私政策' : 'Privacy policy', terms: zh ? '服务条款' : 'Terms' }
  return (
    <AuthFrame
      wide
      title={zh ? `登录 ${applicationName}` : `Sign in to ${applicationName}`}
      description={zh ? '检查应用请求的信息，确认后继续。' : 'Review the information requested by this application before continuing.'}
    >
      <div className="space-y-6">
        <div className="flex items-center gap-3 rounded-2xl bg-muted p-4">
          {logoUri ? (
            // Application logos are external client metadata, so avoid the image optimization proxy.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUri} alt="" width={40} height={40} referrerPolicy="no-referrer" className="size-10 shrink-0 rounded-lg object-contain" />
          ) : (
            <span data-tone="rose" className="app-tone-tile size-10"><CircleUserRound className="size-5" aria-hidden /></span>
          )}
          <div className="min-w-0">
            <p className="text-[0.8125rem] text-muted-foreground">{zh ? '正在使用的账号' : 'Your account'}</p>
            <p className="break-all font-medium">{account.label}</p>
          </div>
        </div>
        <FormAlert>{accountSwitch.error}</FormAlert>
        {allowed ? null : (
          <p role="alert" className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">
            {zh ? '当前账号不在该应用允许登录的范围内，请换一个账号。' : 'This account is not allowed to sign in to the application. Choose another account.'}
          </p>
        )}
        {several || choose || !allowed ? (
          <section aria-labelledby="choose-account" className="space-y-3">
            <h2 id="choose-account" className="text-base font-semibold">{t('accounts.switchTo')}</h2>
            {several ? (
              <AccountList
                accounts={accounts}
                busy={accountSwitch.busy}
                onSelect={({ id }) => void accountSwitch.switchTo(id, `/oauth/authorize?${new URLSearchParams(fields)}`)}
              />
            ) : null}
            <Button asChild variant="outline" className="w-full">
              <a href={addAccountUrl}><UserPlus className="size-4" aria-hidden />{t('accounts.useAnother')}</a>
            </Button>
          </section>
        ) : null}
        {allowed ? <section aria-labelledby="requested-access">
          <h2 id="requested-access" className="text-base font-semibold">{zh ? '此应用请求以下访问权限' : 'This application requests access to'}</h2>
          <ul className="mt-2 divide-y divide-border">
            {fields.scope.split(/\s+/).filter(Boolean).map((scope) => (
              <li key={scope} className="flex gap-3 py-3 text-sm leading-[1.375rem]">
                <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                <div className="min-w-0">
                  <p>{scopeDescriptions[scope]?.[zh ? 0 : 1] || (zh ? `应用请求自定义权限：${scope}。如不确定用途，请联系应用提供方。` : `The app requests a custom permission: ${scope}. Contact its provider if you are unsure what it allows.`)}</p>
                  <code className="mt-0.5 block break-all text-xs text-muted-foreground">{scope}</code>
                </div>
              </li>
            ))}
          </ul>
        </section> : null}
        <div className="space-y-2 text-sm">
          <p>{zh ? '授权后返回：' : 'Continue to: '}<strong className="break-all font-semibold">{destination}</strong></p>
          <details>
            <summary className="text-muted-foreground">{zh ? '查看完整回调地址' : 'Full callback URL'}</summary>
            <p className="mt-2 break-all rounded-lg bg-muted p-3 font-mono text-xs">{redirectUri}</p>
          </details>
          {links.length > 0 ? (
            <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
              {links.map((link) => <a key={link.kind} href={link.href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-4">{labels[link.kind]}</a>)}
            </div>
          ) : null}
        </div>
        <form method="post" action="/api/oauth/consent" className="flex flex-col gap-3 sm:flex-row-reverse">
          {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          <input type="hidden" name="account" value={account.id} />
          {allowed ? <Button type="submit" name="action" value="approve" className="sm:flex-1">{zh ? '同意并继续' : 'Allow and continue'}</Button> : null}
          <Button type="submit" name="action" value="deny" variant="outline" className="sm:flex-1">{zh ? '取消登录' : 'Cancel sign-in'}</Button>
        </form>
      </div>
    </AuthFrame>
  )
}

export function ConsentInvalid() {
  const zh = useI18n().locale === 'zh'
  return (
    <AuthFrame
      title={zh ? '无法继续登录' : 'Sign-in cannot continue'}
      description={zh ? '应用发来的登录请求不完整或未通过校验。' : 'The sign-in request from the application is incomplete or failed validation.'}
    >
      <p className="text-sm leading-[1.375rem]">
        {zh ? '请回到原应用重新登录。如果一直出现，请让应用的管理员检查 client_id、redirect_uri 和 PKCE 配置。' : 'Go back to the application and sign in again. If this keeps happening, ask its administrator to check the client_id, redirect_uri and PKCE settings.'}
      </p>
      <Button asChild variant="outline" className="mt-6 w-full"><Link href="/">{zh ? '返回首页' : 'Back to home'}</Link></Button>
    </AuthFrame>
  )
}
