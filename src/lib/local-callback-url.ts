/** 只允许回到本站；其他地址一律回首页 */
export function localCallbackUrl(raw: string | null, origin: string): string {
  if (!raw) return '/'
  try {
    const url = new URL(raw, origin)
    const path = `${url.pathname}${url.search}${url.hash}`
    // 以 // 开头的路径会被浏览器当成其他站点
    return url.origin === origin && !path.startsWith('//') ? path : '/'
  } catch {
    return '/'
  }
}
