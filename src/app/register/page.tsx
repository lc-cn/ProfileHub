import type { Metadata } from 'next'
import { RegisterFinish, RegisterStart } from '@/app/register/register-form'
import { readRegisterEmail } from '@/lib/email-token'
import { githubConfigured } from '@/lib/github-login'
import { mailConfigured } from '@/lib/mailer'
import { registrationOpen } from '@/lib/tenant-policy'

// 地址里带有一次性凭据，不能通过 Referer 传给其他站点
export const metadata: Metadata = { title: '创建账号', referrer: 'no-referrer' }

export default async function RegisterPage({ searchParams }: {
  searchParams: Promise<{ token?: string | string[]; callbackUrl?: string | string[] }>
}) {
  const { token, callbackUrl } = await searchParams
  const open = registrationOpen()
  if (typeof token === 'string' && open) {
    return <RegisterFinish token={token} email={await readRegisterEmail(token)} />
  }
  return (
    <RegisterStart
      emailEnabled={open && mailConfigured()}
      githubEnabled={open && githubConfigured()}
      callbackUrl={typeof callbackUrl === 'string' ? callbackUrl : undefined}
    />
  )
}
