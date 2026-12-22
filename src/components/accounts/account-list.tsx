'use client'

import { Check, ChevronRight, LoaderCircle } from 'lucide-react'
import { useI18n } from '@/i18n/context'
import type { BrowserAccount } from '@/lib/browser-accounts'
import { cn } from '@/lib/utils'

export function AccountAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full bg-rose-soft text-sm font-semibold text-rose', className)} aria-hidden>
      {Array.from(name)[0]}
    </span>
  )
}

export function AccountText({ name, email }: { name: string; email: string }) {
  return (
    <span className="min-w-0 flex-1 text-left">
      <span className="block truncate text-sm font-medium">{name}</span>
      <span className="block truncate text-[0.8125rem] leading-5 text-muted-foreground">{email}</span>
    </span>
  )
}

/** 选择一个已登录的账号。`allowCurrent` 时当前账号也可以选；`hintedId` 是应用正在使用的账号 */
export function AccountList({ accounts, busy, onSelect, allowCurrent = false, hintedId }: {
  accounts: BrowserAccount[]
  busy: string | null
  onSelect: (account: BrowserAccount) => void
  allowCurrent?: boolean
  hintedId?: string
}) {
  const { t } = useI18n()
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
      {accounts.map((account) => (
        <li key={account.id}>
          <button
            type="button"
            aria-current={account.current ? 'true' : undefined}
            disabled={busy !== null || (account.current && !allowCurrent)}
            onClick={() => onSelect(account)}
            className={cn(
              'flex min-h-14 w-full items-center gap-3 px-4 py-2.5 transition-colors duration-120 focus-visible:-outline-offset-2',
              account.current ? 'bg-rose-soft/50' : 'hover:bg-muted disabled:opacity-60'
            )}
          >
            <AccountAvatar name={account.name || account.email} />
            <AccountText name={account.name} email={account.email} />
            {account.id === hintedId ? <span className="shrink-0 text-xs text-muted-foreground">{t('confirmAccount.hinted')}</span> : null}
            {busy === account.id ? (
              <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
            ) : account.current ? (
              <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-rose"><Check className="size-4" aria-hidden />{t('accounts.current')}</span>
            ) : (
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}
