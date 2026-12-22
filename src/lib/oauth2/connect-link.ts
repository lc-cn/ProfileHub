/**
 * 接入链接：业务应用给出 `/applications/new?…`，管理员打开后不用照着说明逐项填写。
 * 参数名沿用 OIDC 客户端元数据。只用于预填，所有内容仍由管理员核对后提交，并经过与手填相同的校验。
 */
export type ConnectPrefill = {
  name: string
  code: string
  redirectLines: string
  postLogoutLines: string
  backchannelLogoutUri: string
  clientUri: string
  logoUrl: string
  policyUri: string
  tosUri: string
  confidential: boolean
  /** 链接没有写明时为 null，使用默认勾选 */
  scopes: string[] | null
}

const KNOWN_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'permissions']

export function parseConnectLink(sp: URLSearchParams): ConnectPrefill | null {
  const text = (key: string, max = 2000) => (sp.get(key) ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
  const lines = (key: string) => sp.getAll(key).map((uri) => uri.trim()).filter((uri) => uri && !/\s/.test(uri)).slice(0, 50).join('\n')
  const scope = text('scope')
  const prefill: ConnectPrefill = {
    name: text('client_name', 200),
    code: text('code', 64),
    redirectLines: lines('redirect_uri'),
    postLogoutLines: lines('post_logout_redirect_uri'),
    backchannelLogoutUri: text('backchannel_logout_uri'),
    clientUri: text('client_uri'),
    logoUrl: text('logo_uri'),
    policyUri: text('policy_uri'),
    tosUri: text('tos_uri'),
    confidential: sp.get('token_endpoint_auth_method') !== 'none',
    scopes: scope ? KNOWN_SCOPES.filter((known) => scope.split(' ').includes(known)) : null,
  }
  // 至少要有名称或回调地址，否则不算接入链接
  return prefill.name || prefill.redirectLines ? prefill : null
}

/** 创建应用后带到“接入参数”页的查询串；只保留认识的参数 */
export function connectLinkQuery(sp: URLSearchParams): string {
  const out = new URLSearchParams()
  for (const key of ['client_name', 'redirect_uri', 'post_logout_redirect_uri', 'backchannel_logout_uri', 'client_uri', 'logo_uri',
    'policy_uri', 'tos_uri', 'token_endpoint_auth_method', 'scope']) {
    for (const value of sp.getAll(key)) out.append(key, value)
  }
  return out.toString()
}
