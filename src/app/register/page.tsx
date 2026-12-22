import type { Metadata } from 'next'
import { RegisterFinish, RegisterStart } from '@/app/register/register-form'
import { readRegisterToken } from '@/lib/email-token'
import { githubConfigured } from '@/lib/github-login'
import { mailConfigured } from '@/lib/mailer'
import { loginApplication } from '@/lib/oauth2/login-application'
import { registrationOpen } from '@/lib/tenant-policy'

// 地址里带有一次性凭据，不能通过 Referer 传给其他站点
export const metadata: Metadata = { title: '创建账号', referrer: 'no-referrer' }

export default async function RegisterPage({ searchParams }: {
  searchParams: Promise<{ token?: string | string[]; callbackUrl?: string | string[] }>
}) {
  const { token, callbackUrl } = await searchParams
  const open = registrationOpen()
  if (typeof token === 'string' && open) {
    const link = await readRegisterToken(token)
    return <RegisterFinish token={token} email={link?.email ?? null} application={await loginApplication(link?.callbackUrl)} />
  }
  return (
    <RegisterStart
      emailEnabled={open && mailConfigured()}
      githubEnabled={open && githubConfigured()}
      application={await loginApplication(callbackUrl)}
      callbackUrl={typeof callbackUrl === 'string' ? callbackUrl : undefined}
    />
  )
}
