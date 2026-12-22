import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { LoginForm } from '@/app/login/login-form'
import { AuthFallback } from '@/components/layout/auth-frame'
import { listBrowserAccounts } from '@/lib/browser-accounts'
import { githubConfigured } from '@/lib/github-login'
import { mailConfigured } from '@/lib/mailer'
import { registrationOpen } from '@/lib/tenant-policy'

export const metadata: Metadata = { title: '登录' }

export default async function LoginPage() {
  // 登录方式取决于运行时的环境变量，不能在构建时固定
  await connection()
  const githubEnabled = githubConfigured()
  return (
    <Suspense fallback={<AuthFallback />}>
      <LoginForm
        accounts={await listBrowserAccounts(await headers())}
        githubEnabled={githubEnabled}
        registerEnabled={registrationOpen() && (githubEnabled || mailConfigured())}
        resetEnabled={mailConfigured()}
      />
    </Suspense>
  )
}
