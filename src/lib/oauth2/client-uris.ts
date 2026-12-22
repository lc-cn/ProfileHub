export class OAuthClientInputError extends Error {}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const MAX_URIS = 50
const MAX_LENGTH = 2000

function isLoopback(host: string) {
  return LOOPBACK.has(host) || host.endsWith('.localhost')
}

/** 返回不可登记的原因；合法时返回 null。 */
export function redirectUriProblem(uri: string): string | null {
  if (uri.length > MAX_LENGTH) return '地址过长'
  if (uri.includes('*')) return '不支持通配符'
  if (uri.includes('#')) return '不能包含 # 片段'
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return '不是有效的完整地址'
  }
  if (url.username || url.password) return '不能包含用户名或密码'
  if (url.protocol === 'https:') return null
  if (url.protocol === 'http:') return isLoopback(url.hostname) ? null : '仅本机地址可使用 http，其余须为 https'
  // RFC 8252：原生应用使用反向域名形式的私有协议，例如 com.example.app:/callback
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol) ? null : '协议不受支持'
}

/**
 * 规整并校验回调地址。只校验本次新增的地址，
 * 避免历史登记的地址不符合新规则时，连其他字段也无法保存。
 */
export function normalizeRedirectUris(value: unknown, existing: string[] = []): string[] {
  if (value != null && !Array.isArray(value)) throw new OAuthClientInputError('回调 URI 须为列表')
  const uris = [...new Set(((value ?? []) as unknown[]).map((u) => (typeof u === 'string' ? u.trim() : '')).filter(Boolean))]
  if (uris.length > MAX_URIS) throw new OAuthClientInputError(`回调 URI 最多 ${MAX_URIS} 个`)
  for (const uri of uris) {
    const problem = existing.includes(uri) ? null : redirectUriProblem(uri)
    if (problem) throw new OAuthClientInputError(`回调 URI 无效（${problem}）：${uri.slice(0, 200)}`)
  }
  return uris
}

/** 展示用链接会渲染到同意页，只接受 http(s)。 */
export function normalizeDisplayUrl(value: unknown, label: string): string | null {
  const text = value == null ? '' : String(value).trim()
  if (!text) return null
  try {
    const { protocol } = new URL(text)
    if (text.length <= MAX_LENGTH && (protocol === 'https:' || protocol === 'http:')) return text
  } catch {
    /* 统一在下方报错 */
  }
  throw new OAuthClientInputError(`${label}须为有效的 http(s) 地址`)
}
