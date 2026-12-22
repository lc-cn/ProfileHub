'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { Menu, User, LogOut, CircleUser, Building2, Check, ChevronsUpDown, Landmark, Plus, UserPlus } from 'lucide-react'
import { useSession, signOut } from 'next-auth/react'
import { useEffect, useId, useMemo, useState } from 'react'
import { AccountAvatar, AccountText } from '@/components/accounts/account-list'
import { Preferences } from '@/components/layout/preferences'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { requestJson } from '@/lib/request-json'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n/context'
import { useAccounts } from '@/hooks/use-accounts'
import { useToast } from '@/hooks/use-toast'
import type { BrowserAccount } from '@/lib/browser-accounts'
import { SIDEBAR_NAV_ACCESS, sidebarTenantLinkVisible } from '@/lib/tenant-dashboard-nav-permissions'

type AppNavbarProps = {
  onOpenMobileNav?: () => void
}

export function AppNavbar({ onOpenMobileNav }: AppNavbarProps) {
  const router = useRouter()
  const pathname = usePathname()
  const { t } = useI18n()
  const { toast } = useToast()
  const { data: session, status, update } = useSession()
  const [tenants, setTenants] = useState<{ id: string; name: string; slug: string }[]>([])
  const [allowSelfServiceCreate, setAllowSelfServiceCreate] = useState(false)
  const [tenantFilter, setTenantFilter] = useState('')
  const tenantMenuTitleId = useId()

  useEffect(() => {
    if (status !== 'authenticated') return
    let cancelled = false
    fetch('/api/tenants')
      .then((r) => r.json())
      .then((d: { tenants?: { id: string; name: string; slug: string }[]; allowSelfServiceCreate?: boolean }) => {
        if (!cancelled) {
          if (Array.isArray(d.tenants)) setTenants(d.tenants)
          setAllowSelfServiceCreate(d.allowSelfServiceCreate === true)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [status, session?.currentTenantId])

  const userId = session?.user?.id
  const [otherAccounts, setOtherAccounts] = useState<BrowserAccount[]>([])
  const accountSwitch = useAccounts()
  useEffect(() => {
    if (!userId) return
    let cancelled = false
    requestJson<{ accounts: BrowserAccount[] }>('/api/auth/accounts')
      .then(({ accounts }) => {
        if (!cancelled) setOtherAccounts(accounts.filter((a) => a.id !== userId))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [userId])

  // “我的账号”和邀请页与组织无关，换账号后留在原页；其他页面新账号未必能打开，回到首页
  const stay = pathname === '/profile' || pathname === '/invitations'
  async function report(result: Promise<string | null>) {
    const message = await result
    if (message) toast({ title: message, variant: 'destructive' })
  }

  const currentTenant = tenants.find((x) => x.id === session?.currentTenantId)
  const tenantLabel = currentTenant?.name ?? session?.currentTenantId ?? '—'

  const currentOrgRow = SIDEBAR_NAV_ACCESS.find((r) => r.href === '/organizations/current')!
  const showTenantMenuOrganizationInfo = sidebarTenantLinkVisible(currentOrgRow, session)

  const filteredTenants = useMemo(() => {
    const q = tenantFilter.trim().toLowerCase()
    if (!q) return tenants
    return tenants.filter(
      (ten) => ten.name.toLowerCase().includes(q) || ten.slug.toLowerCase().includes(q)
    )
  }, [tenants, tenantFilter])

  async function switchTenant(tenantId: string) {
    if (tenantId === session?.currentTenantId) return
    try {
      await update({ currentTenantId: tenantId })
      router.refresh()
    } catch {
      toast({ title: t('ui.switchFailed'), variant: 'destructive' })
    }
  }

  const showTenantMenu =
    status === 'authenticated' && session?.user && (tenants.length > 0 || allowSelfServiceCreate)

  return (
    <header className="sticky top-0 z-30 px-2 pt-2 sm:px-4 lg:px-3 lg:pt-3">
      <div className="glass flex h-14 items-center gap-1.5 rounded-3xl px-1.5 sm:gap-2 sm:px-2.5">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="rounded-full lg:hidden"
          onClick={onOpenMobileNav}
          aria-label={t('common.openMenu')}
        >
          <Menu className="size-5" aria-hidden />
        </Button>

        <div className="flex min-w-0 flex-1 items-center gap-2">
            {showTenantMenu ? (
              <>
                <DropdownMenu
                  onOpenChange={(open) => {
                    if (open) setTenantFilter('')
                  }}
                >
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-w-0 max-w-full shrink rounded-full px-3 sm:max-w-72"
                      aria-label={`${t('nav.tenantSwitcher')}: ${tenantLabel}`}
                    >
                      <Building2 className="size-4 text-jade" aria-hidden />
                      <span className="truncate">
                        {tenants.length === 0 ? t('nav.createOrganizationShort') : tenantLabel}
                      </span>
                      <ChevronsUpDown className="size-3.5 text-muted-foreground" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-72 max-w-[calc(100vw-1rem)] p-0"
                    aria-labelledby={tenantMenuTitleId}
                  >
                    <div className="px-3 pt-2.5 pb-1">
                      <p id={tenantMenuTitleId} className="text-xs font-semibold text-muted-foreground">
                        {t('nav.tenantSwitcher')}
                      </p>
                    </div>
                    {tenants.length > 0 ? (
                      <div
                        className="border-b border-border px-3 pb-2 pt-1"
                        onPointerDown={(e) => e.preventDefault()}
                      >
                        <Input
                          value={tenantFilter}
                          onChange={(e) => setTenantFilter(e.target.value)}
                          onKeyDown={(e) => e.stopPropagation()}
                          placeholder={t('nav.findOrganizationPlaceholder')}
                          aria-label={t('nav.findOrganizationPlaceholder')}
                          
                          autoComplete="off"
                        />
                      </div>
                    ) : null}
                    <div className="max-h-[min(50vh,260px)] overflow-y-auto p-1">
                      {tenants.length === 0 ? null : filteredTenants.length === 0 ? (
                        <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                          {t('nav.noMatchingOrganizations')}
                        </div>
                      ) : (
                        filteredTenants.map((ten) => {
                          const isCurrent = session?.currentTenantId === ten.id
                          return (
                            <DropdownMenuItem
                              key={ten.id}
                              aria-current={isCurrent ? 'true' : undefined}
                              className={cn(
                                'cursor-pointer gap-2 rounded-lg',
                                isCurrent && 'bg-jade-soft font-medium text-jade'
                              )}
                              onSelect={() => {
                                void switchTenant(ten.id)
                              }}
                            >
                              {isCurrent ? (
                                <Check className="h-4 w-4 shrink-0" aria-hidden />
                              ) : (
                                <span className="inline-block w-4 shrink-0" aria-hidden />
                              )}
                              <span className="min-w-0 flex-1 truncate">{ten.name}</span>
                              <span className="max-w-24 shrink-0 truncate font-mono text-xs text-muted-foreground">
                                {ten.slug}
                              </span>
                            </DropdownMenuItem>
                          )
                        })
                      )}
                    </div>
                    {showTenantMenuOrganizationInfo || allowSelfServiceCreate ? (
                      <>
                        <DropdownMenuSeparator className="my-0" />
                        <div className="p-1">
                          {showTenantMenuOrganizationInfo ? (
                            <DropdownMenuItem asChild className="cursor-pointer gap-2 rounded-lg">
                              <Link href="/organizations/current" className="flex w-full items-center gap-2">
                                <Landmark className="h-4 w-4 shrink-0 opacity-80" aria-hidden />
                                {t('nav.organizationInfo')}
                              </Link>
                            </DropdownMenuItem>
                          ) : null}
                          {allowSelfServiceCreate ? (
                            <DropdownMenuItem asChild className="cursor-pointer gap-2 rounded-lg">
                              <Link href="/organizations/new" className="flex w-full items-center gap-2">
                                <Plus className="h-4 w-4 shrink-0 opacity-80" aria-hidden />
                                {t('nav.createOrganization')}
                              </Link>
                            </DropdownMenuItem>
                          ) : null}
                        </div>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : null}
        </div>

        <Preferences className="hidden sm:flex" />
            {status === 'authenticated' && session?.user ? (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="rounded-full bg-rose-soft text-rose hover:bg-rose-soft"
                      aria-label={t('nav.openUserMenu')}
                    >
                      {session.user.name ? <span className="text-sm font-semibold" aria-hidden>{Array.from(session.user.name)[0]}</span> : <User className="size-4" aria-hidden />}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-1rem)]">
                    <DropdownMenuLabel className="font-normal">
                      <div className="flex flex-col space-y-1">
                        {session.user.name ? (
                          <p className="text-sm font-medium leading-none text-foreground">{session.user.name}</p>
                        ) : null}
                        {session.user.email ? (
                          <p className="truncate text-xs leading-snug text-muted-foreground">{session.user.email}</p>
                        ) : null}
                        {!session.user.name && !session.user.email ? (
                          <p className="text-sm text-muted-foreground">—</p>
                        ) : null}
                      </div>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild className="cursor-pointer gap-2">
                      <Link href="/profile" className="flex items-center gap-2">
                        <CircleUser className="h-4 w-4" />
                        {t('nav.profile')}
                      </Link>
                    </DropdownMenuItem>
                    <div className="px-2.5 py-2 sm:hidden">
                      <Preferences />
                    </div>
                    <DropdownMenuSeparator />
                    {otherAccounts.length > 0 ? (
                      <div role="group" aria-label={t('accounts.switchTo')} className="max-h-[min(40vh,240px)] overflow-y-auto">
                        <p className="px-2.5 pb-1 pt-1.5 text-xs font-semibold text-muted-foreground" aria-hidden>{t('accounts.switchTo')}</p>
                        {otherAccounts.map((account) => (
                          <DropdownMenuItem
                            key={account.id}
                            className="cursor-pointer gap-2.5"
                            disabled={accountSwitch.busy !== null}
                            onSelect={() => void report(accountSwitch.switchTo(account.id, stay ? pathname : '/'))}
                          >
                            <AccountAvatar name={account.name || account.email} className="size-8" />
                            <AccountText name={account.name} email={account.email} />
                          </DropdownMenuItem>
                        ))}
                      </div>
                    ) : null}
                    <DropdownMenuItem asChild className="cursor-pointer gap-2">
                      <a href={`/login?add=1${stay ? `&callbackUrl=${encodeURIComponent(pathname)}` : ''}`}>
                        <UserPlus className="h-4 w-4" />
                        {t('accounts.add')}
                      </a>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="cursor-pointer gap-2 text-danger"
                      onSelect={() => signOut({ callbackUrl: '/login' })}
                    >
                      <LogOut className="h-4 w-4" />
                      {t(otherAccounts.length > 0 ? 'accounts.signOutCurrent' : 'common.signOut')}
                    </DropdownMenuItem>
                    {otherAccounts.length > 0 ? (
                      <DropdownMenuItem
                        className="cursor-pointer gap-2 text-danger"
                        onSelect={() => void report(accountSwitch.signOutAll())}
                      >
                        <LogOut className="h-4 w-4" />
                        {t('accounts.signOutAll')}
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : null}
      </div>
    </header>
  )
}
