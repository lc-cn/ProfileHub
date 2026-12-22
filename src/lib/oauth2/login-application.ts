import { getOAuthIssuer } from '@/lib/oauth2/issuer'
import { validateAuthorizeSearchParams } from '@/lib/oauth2/validate-authorize'

/** 登录、注册等页面上说明“正在登录哪个应用”所需的信息 */
export type LoginApplication = { name: string; logoUrl: string | null; host: string }

/**
 * 从登录后的返回地址找出发起登录的应用。只有整个授权请求（含回调地址）通过校验才返回，
 * 否则别人可以借应用的名字伪造登录页；不是从应用进来时返回 null。
 */
export async function loginApplication(callbackUrl: unknown): Promise<LoginApplication | null> {
  if (typeof callbackUrl !== 'string') return null
  try {
    const { origin } = new URL(getOAuthIssuer())
    const url = new URL(callbackUrl, origin)
    if (url.origin !== origin || (url.pathname !== '/oauth/authorize' && url.pathname !== '/oauth/consent')) return null
    const validated = await validateAuthorizeSearchParams(url.searchParams)
    if (!validated.ok) return null
    const { client, redirectUri } = validated.data
    return { name: client.name, logoUrl: client.logoUrl, host: new URL(redirectUri).host }
  } catch {
    return null
  }
}
