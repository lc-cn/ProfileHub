import type { Metadata } from 'next'
import { Suspense } from 'react'
import { LoginForm } from '@/app/login/login-form'
import { AuthFallback } from '@/components/layout/auth-frame'

export const metadata: Metadata = { title: '登录' }

export default function LoginPage() {
  return (
    <Suspense fallback={<AuthFallback />}>
      <LoginForm />
    </Suspense>
  )
}
