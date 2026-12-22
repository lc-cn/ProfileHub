'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import { requestJson } from '@/lib/request-json'

/** 停止输入一段时间后才更新，避免每个字都发请求 */
export function useDebounced<T>(value: T, delay = 300): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return settled
}

type Loaded<T> = { data: T | null; tenantId: string | null | undefined; request: string; failed: boolean }

/**
 * 读取接口数据。地址变化时取消旧请求并保留旧内容；切换组织后立即丢弃旧组织的数据。
 */
export function useResource<T>(url: string | null) {
  const { data: session } = useSession()
  const tenantId = session?.currentTenantId
  const [version, setVersion] = useState(0)
  const [loaded, setLoaded] = useState<Loaded<T>>({ data: null, tenantId: undefined, request: '', failed: false })
  const request = `${tenantId ?? ''} ${version} ${url ?? ''}`

  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    requestJson<T>(url, { signal: controller.signal })
      .then((data) => setLoaded({ data, tenantId, request, failed: false }))
      .catch(() => {
        if (controller.signal.aborted) return
        setLoaded((prev) => ({ data: prev.tenantId === tenantId ? prev.data : null, tenantId, request, failed: true }))
      })
    return () => controller.abort()
  }, [url, tenantId, request])

  const reload = useCallback(() => setVersion((v) => v + 1), [])
  const settled = loaded.request === request
  return {
    data: loaded.tenantId === tenantId ? loaded.data : null,
    loading: url !== null && !settled,
    failed: settled && loaded.failed,
    reload,
  }
}
