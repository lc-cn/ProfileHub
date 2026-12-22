import { Suspense, type ReactNode } from 'react'
import { AuthFallback } from '@/components/layout/auth-frame'

export default function RecoverMfaLayout({ children }: { children: ReactNode }) {
  return <Suspense fallback={<AuthFallback />}>{children}</Suspense>
}
