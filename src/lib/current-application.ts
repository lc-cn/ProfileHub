import { cache } from 'react'
import { notFound, redirect } from 'next/navigation'
import { auth } from '@/auth'
import { getApplicationById } from '@/lib/data-access'

/** 应用详情的框架和各标签页共用，同一次请求只查一次。 */
export const requireCurrentApplication = cache(async (id: string) => {
  const session = await auth()
  if (!session?.currentTenantId) redirect('/no-tenant')
  const app = await getApplicationById(id, session.currentTenantId)
  if (!app) notFound()
  return { app, session }
})
