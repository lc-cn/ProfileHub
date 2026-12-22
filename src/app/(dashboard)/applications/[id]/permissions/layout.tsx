import type { ReactNode } from 'react'
import { RequireTenantRead } from '@/components/access/require-tenant-read'
import { PermissionCodes } from '@/lib/permission-codes'

export default function ApplicationPermissionsLayout({ children }: { children: ReactNode }) {
  return <RequireTenantRead embedded permission={PermissionCodes.FEATURE_READ}>{children}</RequireTenantRead>
}
