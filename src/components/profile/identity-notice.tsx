'use client'

import Link from 'next/link'
import { Field, PasswordInput } from '@/components/common/field'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useI18n } from '@/i18n/context'

/** 没有密码的账号需要刚登录过；提供重新登录的入口，完成后回到原来的标签 */
export function ReauthNotice({ tab }: { tab: string }) {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-muted p-4 text-sm sm:flex-row sm:items-center">
      <p className="flex-1 leading-[1.375rem]">{t('identity.reauth')}</p>
      <Button asChild variant="outline">
        <Link href={`/login?reauth=1&callbackUrl=${encodeURIComponent(`/profile?tab=${tab}`)}`}>{t('identity.reauthAction')}</Link>
      </Button>
    </div>
  )
}

/** “安全”标签下所有操作共用的身份确认 */
export function IdentityCard({ hasPassword, recentSignIn, password, onPassword }: {
  hasPassword: boolean
  recentSignIn: boolean
  password: string
  onPassword: (value: string) => void
}) {
  const { t } = useI18n()
  if (!hasPassword) return recentSignIn ? null : <ReauthNotice tab="security" />
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('identity.title')}</CardTitle>
        <CardDescription>{t('identity.password')}</CardDescription>
      </CardHeader>
      <CardContent>
        <Field label={t('profile.currentPassword')} className="max-w-md">
          {(control) => <PasswordInput {...control} autoComplete="current-password" value={password} onChange={(e) => onPassword(e.target.value)} />}
        </Field>
      </CardContent>
    </Card>
  )
}
