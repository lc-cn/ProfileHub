import type { OAuth2ClientAdminDto } from '@/lib/oauth2/client-admin'
import type { ConnectPrefill } from '@/lib/oauth2/connect-link'

/** 与 API / 管理端 DTO 一致 */
export type OAuth2ClientDto = OAuth2ClientAdminDto

export type OAuth2ClientFormState = {
  name: string
  clientId: string
  redirectLines: string
  postLogoutLines: string
  backchannelLogoutUri: string
  scopeProfile: boolean
  scopeEmail: boolean
  scopeOffline: boolean
  scopePermissions: boolean
  accessPolicy: OAuth2ClientDto['accessPolicy']
  grantRefreshToken: boolean
  accessTokenTtlSeconds: number
  refreshTokenTtlDays: number
  authorizationCodeTtlMinutes: number
  logoUrl: string
  clientUri: string
  policyUri: string
  tosUri: string
  jwksUri: string
  confidential: boolean
  clientSecret: string
  regenerateSecret: boolean
  secretGraceHours: number
}

export function defaultFormState(): OAuth2ClientFormState {
  return {
    name: '',
    clientId: '',
    redirectLines: '',
    postLogoutLines: '',
    backchannelLogoutUri: '',
    scopeProfile: true,
    scopeEmail: true,
    scopeOffline: true,
    scopePermissions: true,
    accessPolicy: 'anyone',
    grantRefreshToken: true,
    accessTokenTtlSeconds: 3600,
    refreshTokenTtlDays: 30,
    authorizationCodeTtlMinutes: 10,
    logoUrl: '',
    clientUri: '',
    policyUri: '',
    tosUri: '',
    jwksUri: '',
    confidential: true,
    clientSecret: '',
    regenerateSecret: false,
    secretGraceHours: 0,
  }
}

/** 首次配置时的初始内容：接入链接写明的用链接里的，其余用默认值 */
export function initialFormState(name: string, prefill: ConnectPrefill | null | undefined): OAuth2ClientFormState {
  const base = { ...defaultFormState(), name }
  if (!prefill) return base
  const { scopes, ...rest } = prefill
  const has = (scope: string, fallback: boolean) => scopes?.includes(scope) ?? fallback
  return {
    ...base,
    redirectLines: rest.redirectLines,
    postLogoutLines: rest.postLogoutLines,
    backchannelLogoutUri: rest.backchannelLogoutUri,
    clientUri: rest.clientUri,
    logoUrl: rest.logoUrl,
    policyUri: rest.policyUri,
    tosUri: rest.tosUri,
    confidential: rest.confidential,
    scopeProfile: has('profile', base.scopeProfile),
    scopeEmail: has('email', base.scopeEmail),
    scopePermissions: has('permissions', base.scopePermissions),
    scopeOffline: has('offline_access', base.scopeOffline),
    grantRefreshToken: has('offline_access', base.grantRefreshToken),
  }
}

export function scopesFromForm(f: OAuth2ClientFormState): string {
  const parts = ['openid']
  if (f.scopeProfile) parts.push('profile')
  if (f.scopeEmail) parts.push('email')
  if (f.scopeOffline) parts.push('offline_access')
  if (f.scopePermissions) parts.push('permissions')
  return parts.join(' ')
}

export function formStateFromDto(row: OAuth2ClientDto): OAuth2ClientFormState {
  const s = new Set((row.allowedScopes || '').split(/\s+/).filter(Boolean))
  const redirects = Array.isArray(row.redirectUris) ? row.redirectUris : []
  const postLogout = Array.isArray(row.postLogoutRedirectUris) ? row.postLogoutRedirectUris : []
  return {
    name: row.name,
    clientId: row.clientId,
    redirectLines: redirects.join('\n'),
    postLogoutLines: postLogout.join('\n'),
    backchannelLogoutUri: row.backchannelLogoutUri ?? '',
    scopeProfile: s.has('profile'),
    scopeEmail: s.has('email'),
    scopeOffline: s.has('offline_access'),
    scopePermissions: s.has('permissions'),
    accessPolicy: row.accessPolicy,
    grantRefreshToken: row.grantRefreshToken !== false,
    accessTokenTtlSeconds: Number(row.accessTokenTtlSeconds) || 3600,
    refreshTokenTtlDays: Number(row.refreshTokenTtlDays) || 30,
    authorizationCodeTtlMinutes: Number(row.authorizationCodeTtlMinutes) || 10,
    logoUrl: row.logoUrl ?? '',
    clientUri: row.clientUri ?? '',
    policyUri: row.policyUri ?? '',
    tosUri: row.tosUri ?? '',
    jwksUri: row.jwksUri ?? '',
    confidential: !row.isPublic,
    clientSecret: '',
    regenerateSecret: false,
    secretGraceHours: 0,
  }
}
