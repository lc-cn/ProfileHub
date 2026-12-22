import { PermissionCodes as P, type PermissionCode } from './permission-codes.ts'

/** 应用详情页的标签。每个标签是 /applications/[id]/<segment> 下的独立页面，没有读权限时不显示。 */
export const APPLICATION_TABS: readonly { segment: string; labelKey: string; permission: PermissionCode }[] = [
  { segment: 'idp', labelKey: 'console.tabLogin', permission: P.OAUTH_CLIENT_READ },
  { segment: 'permissions', labelKey: 'console.tabPermissions', permission: P.FEATURE_READ },
  { segment: 'roles', labelKey: 'console.tabRoles', permission: P.ROLE_READ },
  { segment: 'settings', labelKey: 'console.tabSettings', permission: P.APPLICATION_READ },
]
