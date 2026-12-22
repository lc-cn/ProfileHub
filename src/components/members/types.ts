export type TenantRole = 'owner' | 'admin' | 'member'

export type MemberRecord = {
  id: string
  name: string
  email: string
  status: boolean
  tenantRole: TenantRole
  createdAt: string
  /** 当前操作者能否修改该账号的姓名、邮箱、密码和状态 */
  identityEditable: boolean
  roles: { id: string; name: string; expiresAt: string | null; application: { id: string; name: string } | null }[]
}

export const tenantRoleLabel: Record<TenantRole, string> = {
  owner: 'organizationsCurrent.members.roleOwner',
  admin: 'organizationsCurrent.members.roleAdmin',
  member: 'organizationsCurrent.members.roleMember',
}
