import type { ReactNode } from 'react'
import { ApplicationFrame } from '@/components/applications/application-frame'
import { requireCurrentApplication } from '@/lib/current-application'

export default async function ApplicationLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { app } = await requireCurrentApplication((await params).id)
  return (
    <ApplicationFrame id={app.id} name={app.name} description={app.description} enabled={app.status}>
      {children}
    </ApplicationFrame>
  )
}
