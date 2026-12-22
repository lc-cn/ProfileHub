/** 解析环境变量中的多行 / 逗号分隔 URI 列表（去重前逐项 trim）。 */
export function parseEnvRedirectUriList(raw: string | undefined | null): string[] {
  if (raw == null) return []
  const s = String(raw).trim()
  if (!s) return []
  return s
    .split(/[\n,]+/)
    .map((x) => x.trim())
    .filter(Boolean)
}

/**
 * 环境变量中的条目默认对所有客户端生效；写成 `client_id|uri` 则只对该客户端生效。
 * 接入多个项目时应使用后一种写法，避免一个项目的地址被其他项目的授权请求使用。
 */
function envUrisForClient(raw: string | undefined, clientId?: string): string[] {
  return parseEnvRedirectUriList(raw).flatMap((entry) => {
    const bar = entry.indexOf('|')
    if (bar < 0) return [entry]
    return entry.slice(0, bar).trim() === clientId ? [entry.slice(bar + 1).trim()] : []
  })
}

/**
 * 授权端点 redirect_uri 白名单：数据库登记项 + 进程环境变量（按部署区分，不必改共享库）。
 * @see OIDC_EXTRA_REDIRECT_URIS
 */
export function oauthAuthorizeRedirectUriAllowlist(storedUris: string[], clientId?: string): string[] {
  const extra = envUrisForClient(process.env.OIDC_EXTRA_REDIRECT_URIS, clientId)
  return [...new Set([...storedUris, ...extra])]
}

/**
 * RP 登出 post_logout_redirect_uri 白名单：数据库 + 环境变量扩展。
 * @see OIDC_EXTRA_POST_LOGOUT_REDIRECT_URIS
 */
export function oauthPostLogoutRedirectUriAllowlist(storedUris: string[], clientId?: string): string[] {
  const extra = envUrisForClient(process.env.OIDC_EXTRA_POST_LOGOUT_REDIRECT_URIS, clientId)
  return [...new Set([...storedUris, ...extra])]
}
