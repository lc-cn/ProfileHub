/** 接口返回的错误；网络不通时 status 为 0 */
export class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = 'RequestError'
  }
}

export async function requestJson<T>(url: string, init?: Omit<RequestInit, 'body'> & { body?: unknown }): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      ...(init?.body === undefined
        ? { body: undefined }
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new RequestError('', 0)
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: unknown; code?: unknown }) | null
  if (!response.ok || data === null) {
    throw new RequestError(
      typeof data?.error === 'string' ? data.error : '',
      response.status,
      typeof data?.code === 'string' ? data.code : undefined
    )
  }
  return data
}
