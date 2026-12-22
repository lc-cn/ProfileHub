import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { LoginForm } from '@/app/login/login-form'
import { AuthFallback } from '@/components/layout/auth-frame'
import { listConfirmableAccounts } from '@/lib/account-confirm'
import { listBrowserAccounts } from '@/lib/browser-accounts'
import { githubConfigured } from '@/lib/github-login'
import { mailConfigured } from '@/lib/mailer'
import { loginApplication } from '@/lib/oauth2/login-application'
import { registrationAvailable } from '@/lib/registration'

export const metadata: Metadata = { title: '登录' }

type SearchParams = Promise<Record<string, string | string[] | undefined>>

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  // 登录方式取决于运行时的环境变量，不能在构建时固定
  await connection()
  const githubEnabled = githubConfigured()
  const { reauth, callbackUrl } = await searchParams
  const requestHeaders = await headers()
  return (
    <Suspense fallback={<AuthFallback />}>
      <LoginForm
        accounts={reauth === '1' ? [] : await listBrowserAccounts(requestHeaders)}
        confirmable={reauth === '1' ? await listConfirmableAccounts(requestHeaders, typeof callbackUrl === 'string' ? callbackUrl : null) : []}
        githubEnabled={githubEnabled}
        registerEnabled={registrationAvailable()}
        application={await loginApplication(callbackUrl)}
        resetEnabled={mailConfigured()}
      />
    </Suspense>
  )
}
