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

export type RedirectUriMismatch = { kind: 'slash' | 'query' | 'path' | 'origin' | 'host' | 'invalid'; closest: string | null }

/** 收到的回调地址没有登记时，找出最接近的已登记地址和不同之处。只用于提示，不参与是否放行。 */
export function explainRedirectMismatch(received: string, registered: string[]): RedirectUriMismatch {
  const parse = (uri: string) => {
    try {
      return new URL(uri)
    } catch {
      return null
    }
  }
  const got = parse(received)
  if (!got) return { kind: 'invalid', closest: null }
  const trim = (path: string) => path.replace(/\/+$/, '')
  const order = ['slash', 'query', 'path', 'origin'] as const
  let best: { kind: (typeof order)[number]; closest: string } | null = null
  for (const uri of registered) {
    const known = parse(uri)
    if (!known || known.hostname !== got.hostname) continue
    const sameOrigin = known.protocol === got.protocol && known.host === got.host
    const kind = !sameOrigin ? 'origin' : trim(known.pathname) !== trim(got.pathname) ? 'path' : known.search !== got.search ? 'query' : 'slash'
    if (!best || order.indexOf(kind) < order.indexOf(best.kind)) best = { kind, closest: uri }
  }
  return best ?? { kind: 'host', closest: null }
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

/**
 * 停用通知的接收地址。必须是 https，且与某个回调地址同源：
 * 服务器会主动访问它，不能被用来请求与该应用无关的主机。
 */
export function normalizeBackchannelLogoutUri(value: unknown, redirectUris: string[]): string | null {
  const text = value == null ? '' : String(value).trim()
  if (!text) return null
  const problem = redirectUriProblem(text)
  if (problem) throw new OAuthClientInputError(`停用通知地址无效（${problem}）`)
  const { protocol, origin, hostname } = new URL(text)
  if (protocol !== 'https:') throw new OAuthClientInputError('停用通知地址须为 https')
  if (/^\[|^[\d.]+$|(^|\.)localhost$/.test(hostname.replace(/\.+$/, ''))) throw new OAuthClientInputError('停用通知地址须使用公网域名')
  if (!redirectUris.some((uri) => new URL(uri).origin === origin)) {
    throw new OAuthClientInputError('停用通知地址须与某个回调 URI 使用相同的域名和端口')
  }
  return text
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
