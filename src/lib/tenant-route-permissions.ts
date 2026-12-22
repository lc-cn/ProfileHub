/**
 * Issue #5：租户内路由与 Permission.code 的对照（审计用单一清单）。
 * Handler 内实际仍以各 route 调用的 `guardTenantRbac` / `PermissionCodes` 为准。
 */
import { PermissionCodes as P } from './permission-codes.ts'

export const TENANT_ROUTE_PERMISSION_AUDIT = [
  { method: 'GET', route: '/api/organizations/current', permission: '—', governance: 'UserTenant 成员；会话 currentTenantId' },
  { method: 'GET', route: '/api/organizations/current/members', permission: '—', governance: 'UserTenant 成员；会话 currentTenantId' },
  { method: 'GET', route: '/api/users', permission: P.USER_READ, governance: '—' },
  { method: 'POST', route: '/api/users', permission: P.USER_CREATE, governance: 'owner|admin; 含控制台角色时仅 owner' },
  { method: 'GET', route: '/api/users/[id]', permission: P.USER_READ, governance: '—' },
  { method: 'PUT', route: '/api/users/[id]', permission: P.USER_UPDATE, governance: 'owner|admin; 控制台角色及其持有人的账号信息仅 owner' },
  { method: 'DELETE', route: '/api/users/[id]', permission: P.USER_DELETE, governance: 'owner|admin; 不可删 owner' },

  { method: 'GET', route: '/api/roles', permission: P.ROLE_READ, governance: '—' },
  { method: 'POST', route: '/api/roles', permission: P.ROLE_CREATE, governance: '控制台角色仅 owner; 普通成员只能加入自己已有的权限' },
  { method: 'GET', route: '/api/roles/[id]', permission: P.ROLE_READ, governance: '—' },
  { method: 'PUT', route: '/api/roles/[id]', permission: P.ROLE_UPDATE, governance: '控制台角色仅 owner; 普通成员只能加入自己已有的权限' },
  { method: 'DELETE', route: '/api/roles/[id]', permission: P.ROLE_DELETE, governance: '控制台角色仅 owner' },

  { method: 'GET', route: '/api/role-changes', permission: P.ROLE_READ, governance: '—' },

  { method: 'GET', route: '/api/permissions', permission: P.PERM_READ, governance: '—' },
  { method: 'POST', route: '/api/permissions', permission: P.PERM_CREATE, governance: '控制台应用只读' },
  { method: 'GET', route: '/api/permissions/[id]', permission: P.PERM_READ, governance: '—' },
  { method: 'PUT', route: '/api/permissions/[id]', permission: P.PERM_UPDATE, governance: '控制台应用只读' },
  { method: 'DELETE', route: '/api/permissions/[id]', permission: P.PERM_DELETE, governance: '控制台应用只读' },

  { method: 'GET', route: '/api/applications', permission: P.APPLICATION_READ, governance: '—' },
  { method: 'POST', route: '/api/applications', permission: P.APPLICATION_CREATE, governance: '—' },
  { method: 'GET', route: '/api/applications/[id]', permission: P.APPLICATION_READ, governance: '—' },
  { method: 'PUT', route: '/api/applications/[id]', permission: P.APPLICATION_UPDATE, governance: '—' },
  { method: 'DELETE', route: '/api/applications/[id]', permission: P.APPLICATION_DELETE, governance: '—' },

  { method: 'GET', route: '/api/features', permission: P.FEATURE_READ, governance: '—' },
  { method: 'POST', route: '/api/features', permission: P.FEATURE_CREATE, governance: '控制台应用只读' },
  { method: 'GET', route: '/api/features/[id]', permission: P.FEATURE_READ, governance: '—' },
  { method: 'PUT', route: '/api/features/[id]', permission: P.FEATURE_UPDATE, governance: '控制台应用只读' },
  { method: 'DELETE', route: '/api/features/[id]', permission: P.FEATURE_DELETE, governance: '控制台应用只读' },

  { method: 'GET', route: '/api/applications/[id]/oauth', permission: P.OAUTH_CLIENT_READ, governance: '—', notes: '密钥敏感' },
  { method: 'POST', route: '/api/applications/[id]/oauth', permission: P.OAUTH_CLIENT_WRITE, governance: '—' },
  { method: 'PUT', route: '/api/applications/[id]/oauth', permission: P.OAUTH_CLIENT_WRITE, governance: '—' },
  { method: 'DELETE', route: '/api/applications/[id]/oauth', permission: P.OAUTH_CLIENT_WRITE, governance: '—' },

  { method: 'GET', route: '/api/applications/[id]/assignments', permission: P.ROLE_READ, governance: '—' },
  { method: 'POST', route: '/api/applications/[id]/assignments', permission: P.USER_UPDATE, governance: 'owner|admin; 控制台角色仅 owner，且只能给成员' },
  { method: 'PUT', route: '/api/applications/[id]/assignments/[userId]', permission: P.USER_UPDATE, governance: 'owner|admin; 控制台角色仅 owner' },

  { method: 'GET', route: '/api/applications/[id]/permission-holders', permission: P.ROLE_READ, governance: '—' },
  { method: 'POST', route: '/api/applications/[id]/manifest', permission: P.ROLE_UPDATE, governance: 'owner|admin; 控制台应用只读', notes: '只预览差异；另需功能、权限、角色的新建与修改权限' },
  { method: 'PUT', route: '/api/applications/[id]/manifest', permission: P.ROLE_UPDATE, governance: 'owner|admin; 控制台应用只读', notes: '按预览过的差异导入；权限要求同上' },
  { method: 'GET', route: '/api/users/[id]/access', permission: P.ROLE_READ, governance: '—', notes: '另需 user:read' },

  { method: 'GET', route: '/api/system-config', permission: P.SYSTEM_CONFIG_READ, governance: '—' },
  { method: 'PUT', route: '/api/system-config', permission: P.SYSTEM_CONFIG_UPDATE, governance: '平台管理员' },

  { method: 'GET', route: '/api/tenants/[tenantId]/invitations', permission: P.USER_READ, governance: '—' },
  { method: 'POST', route: '/api/tenants/[tenantId]/invitations', permission: P.USER_CREATE, governance: 'owner|admin' },
  { method: 'PATCH', route: '/api/tenants/[tenantId]/lifecycle', permission: '—', governance: 'owner only' },
  { method: 'GET', route: '/api/tenants/[tenantId]/owner-transfer', permission: '—', governance: '当前组织成员；负责人查看全部，其余仅查看自己接收的请求' },
  { method: 'POST', route: '/api/tenants/[tenantId]/owner-transfer', permission: '—', governance: 'owner only' },
  { method: 'POST', route: '/api/tenants/[tenantId]/owner-transfer/confirm', permission: '—', governance: '受邀用户' },
  { method: 'POST', route: '/api/invitations/accept', permission: '—', governance: '登录用户；无租户上下文' },
] as const
