import type { ReactNode } from 'react'
import { ApplicationFrame } from '@/components/applications/application-frame'
import { getCurrentApplication } from '@/lib/current-application'

export default async function ApplicationLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const current = await getCurrentApplication((await params).id)
  // 上层布局会显示无权限面板
  if (!current) return null
  const { app } = current
  return (
    <ApplicationFrame id={app.id} name={app.name} description={app.description} enabled={app.status}>
      {children}
    </ApplicationFrame>
  )
}
