import { redirect } from 'next/navigation'
import { APPLICATION_TABS } from '@/lib/application-tabs'
import { getCurrentApplication } from '@/lib/current-application'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'

/** 进入第一个有权限查看的标签 */
export default async function ApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const current = await getCurrentApplication(id)
  if (!current) return null
  const tab = APPLICATION_TABS.find(({ permission }) => sessionHasTenantRead(current.session, permission))
  redirect(`/applications/${id}/${tab?.segment ?? 'settings'}`)
}
