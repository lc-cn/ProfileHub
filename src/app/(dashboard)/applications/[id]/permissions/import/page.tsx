import { redirect } from 'next/navigation'
import { TenantReadDeniedPanel } from '@/components/access/tenant-read-denied-panel'
import { ManifestImport } from '@/components/applications/manifest-import'
import { CONSOLE_APPLICATION_CODE } from '@/lib/console-bootstrap'
import { getCurrentApplication } from '@/lib/current-application'
import { PermissionCodes } from '@/lib/permission-codes'

export default async function ImportManifestPage({ params }: { params: Promise<{ id: string }> }) {
  const current = await getCurrentApplication((await params).id, PermissionCodes.FEATURE_READ)
  if (!current) return <TenantReadDeniedPanel embedded permissionCode={PermissionCodes.FEATURE_READ} />
  const { app } = current
  // 控制台应用的权限由系统维护，没有可导入的内容
  if (app.code === CONSOLE_APPLICATION_CODE) redirect(`/applications/${app.id}/permissions`)
  return <ManifestImport key={app.id} applicationId={app.id} />
}
