'use client'

import { useState } from 'react'
import { getCsrfToken } from 'next-auth/react'
import { useErrorText } from '@/hooks/use-error-text'
import { requestJson } from '@/lib/request-json'

/** 切换或退出这个浏览器里的账号。成功后整页跳转，避免留下上一个账号的数据 */
export function useAccounts() {
  const errorText = useErrorText()
  /** 正在处理的账号 ID；全部退出时为 'all' */
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function run(key: string, path: string, body: object, destination: string): Promise<string | null> {
    if (busy) return null
    setBusy(key)
    setError('')
    try {
      await requestJson(path, { method: 'POST', body: { ...body, csrfToken: await getCsrfToken() } })
      window.location.assign(destination)
      return null
    } catch (failure) {
      const message = errorText(failure)
      setError(message)
      setBusy(null)
      return message
    }
  }

  return {
    busy,
    error,
    switchTo: (accountId: string, destination: string) => run(accountId, '/api/auth/accounts/switch', { accountId }, destination),
    signOutOne: (accountId: string, destination: string) => run(accountId, '/api/auth/accounts/signout', { accountId }, destination),
    signOutAll: (destination = '/login') => run('all', '/api/auth/accounts/signout', { all: true }, destination),
  }
}
