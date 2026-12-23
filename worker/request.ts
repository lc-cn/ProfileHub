/**
 * 应用从 `x-forwarded-*` 读取来源 IP 和站点地址，而 Cloudflare 会原样转交客户端自带的这些请求头。
 * 进入应用前一律按 Cloudflare 提供的信息重写，否则可以伪造 IP 绕过限流，或伪造域名影响跳转地址。
 */
export function trustedRequest(request: Request): Request {
  const url = new URL(request.url)
  const headers = new Headers(request.headers)
  const ip = headers.get('cf-connecting-ip')
  if (ip) headers.set('x-forwarded-for', ip)
  else headers.delete('x-forwarded-for')
  headers.delete('x-real-ip')
  headers.delete('forwarded')
  headers.set('x-forwarded-host', url.host)
  headers.set('x-forwarded-proto', url.protocol.slice(0, -1))
  return new Request(request, { headers })
}
