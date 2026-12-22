import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { listTenantsPlatformOverview } from '@/lib/data-access'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { Card, CardContent } from '@/components/ui/card'
import { PlatformTenantsTable } from './platform-tenants-table'

export const dynamic = 'force-dynamic'

export default async function PlatformOverviewPage() {
  const session = await auth()
  if (!session?.isPlatformAdmin) {
    redirect('/')
  }
  const rows = await listTenantsPlatformOverview()

  return (
    <PageShell>
      <PageHeader title="平台总览" description="查看所有组织，暂停、恢复或归档它们。要修改某个组织的业务数据，请先在顶栏切换到该组织。" />
      <Card>
        <CardContent className="pt-5 sm:pt-6">
          <PlatformTenantsTable rows={rows} />
        </CardContent>
      </Card>
    </PageShell>
  )
}
