import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { listTenantsPlatformOverview } from '@/lib/data-access'
import { PlatformTenantsView } from './platform-tenants-table'

export const dynamic = 'force-dynamic'

export default async function PlatformOverviewPage() {
  const session = await auth()
  if (!session?.isPlatformAdmin) {
    redirect('/')
  }
  return <PlatformTenantsView tenants={await listTenantsPlatformOverview()} />
}
