import type { Metadata } from 'next'
import { MfaForm } from '@/app/mfa/mfa-form'
import { loginApplication } from '@/lib/oauth2/login-application'

export const metadata: Metadata = { title: '第二步验证' }

export default async function MfaPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string | string[] }> }) {
  return <MfaForm application={await loginApplication((await searchParams).callbackUrl)} />
}
