import type { Metadata } from 'next'
import { auth } from '@/auth'
import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { NewApplication } from '@/components/applications/new-application'
import { connectLinkQuery, parseConnectLink } from '@/lib/oauth2/connect-link'
import { PermissionCodes } from '@/lib/permission-codes'
import { searchParamsFrom, type PageSearchParams } from '@/lib/search-params'
import { sessionHasTenantRead } from '@/lib/tenant-dashboard-nav-permissions'

export const metadata: Metadata = { title: '创建应用' }

/** 接入链接的落地页：业务应用把要登记的内容写在地址里 */
export default async function NewApplicationPage({ searchParams }: { searchParams: PageSearchParams }) {
  const session = await auth()
  if (!sessionHasTenantRead(session, PermissionCodes.APPLICATION_CREATE)) {
    return <TenantReadDeniedPanel permissionCode={PermissionCodes.APPLICATION_CREATE} />
  }
  const sp = await searchParamsFrom(searchParams)
  return <NewApplication prefill={parseConnectLink(sp)} nextQuery={connectLinkQuery(sp)} />
}
