import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { listTenantsPlatformOverview } from '@/lib/data-access'
import { PageHeader, PageShell } from '@/components/layout/page-shell'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { PlatformAccounts } from './platform-accounts'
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
      <PageHeader title="平台总览" description="管理所有组织和账号。要修改某个组织的业务数据，请先在顶栏切换到该组织。" />
      <Card>
        <CardHeader>
          <CardTitle>组织</CardTitle>
        </CardHeader>
        <CardContent>
          <PlatformTenantsTable rows={rows} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>账号</CardTitle>
          <CardDescription>停用后，对方不能登录 ProfileHub 和任何已接入的应用。显示最近的 50 个账号，可搜索更早的。</CardDescription>
        </CardHeader>
        <CardContent>
          <PlatformAccounts />
        </CardContent>
      </Card>
    </PageShell>
  )
}
