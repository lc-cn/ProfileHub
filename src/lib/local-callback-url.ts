/** 只允许回到本站；其他地址一律回首页 */
export function localCallbackUrl(raw: string | null, origin: string): string {
  if (!raw) return '/'
  try {
    const url = new URL(raw, origin)
    return url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : '/'
  } catch {
    return '/'
  }
}
