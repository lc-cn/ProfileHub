import { cache } from 'react'
import { notFound, redirect } from 'next/navigation'
import { auth } from '@/auth'
import { getApplicationById } from '@/lib/data-access'
import { PermissionCodes, type PermissionCode } from '@/lib/permission-codes'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'

/** 同一次请求内，框架和标签页只查一次。 */
const findApplication = cache(getApplicationById)

/**
 * 应用详情的框架和各标签页共用。没有查看应用的权限，或缺少标签页另外要求的 `permission` 时返回 null，不查询数据。
 * 布局守卫只决定显示什么，不会阻止页面执行，所以每个页面都要在取数据前自己检查。
 */
export async function getCurrentApplication(id: string, permission: PermissionCode = PermissionCodes.APPLICATION_READ) {
  const session = await auth()
  if (!session?.currentTenantId) redirect('/no-tenant')
  if (!sessionHasTenantRead(session, PermissionCodes.APPLICATION_READ) || !sessionHasTenantRead(session, permission)) return null
  const app = await findApplication(id, session.currentTenantId)
  if (!app) notFound()
  return { app, session }
}
