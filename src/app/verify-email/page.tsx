import type { Metadata } from 'next'
import { VerifyEmail } from '@/app/verify-email/verify-email'

export const metadata: Metadata = { title: '验证邮箱', referrer: 'no-referrer' }

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams
  return <VerifyEmail token={typeof token === 'string' ? token : ''} />
}
