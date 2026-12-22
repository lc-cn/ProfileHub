import type { Metadata } from 'next'
import { ResetFinish, ResetStart } from '@/app/reset-password/reset-form'
import { readResetToken } from '@/lib/email-token'
import { mailConfigured } from '@/lib/mailer'
import { loginApplication } from '@/lib/oauth2/login-application'

// 地址里带有一次性凭据，不能通过 Referer 传给其他站点
export const metadata: Metadata = { title: '重设密码', referrer: 'no-referrer' }

export default async function ResetPasswordPage({ searchParams }: {
  searchParams: Promise<{ token?: string | string[]; callbackUrl?: string | string[] }>
}) {
  const { token, callbackUrl } = await searchParams
  if (typeof token === 'string') {
    const link = await readResetToken(token)
    return <ResetFinish token={token} email={link?.email ?? null} application={await loginApplication(link?.callbackUrl)} />
  }
  return <ResetStart application={await loginApplication(callbackUrl)} enabled={mailConfigured()} callbackUrl={typeof callbackUrl === 'string' ? callbackUrl : undefined} />
}
