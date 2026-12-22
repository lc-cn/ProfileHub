'use client'

import { useCallback } from 'react'
import { useI18n } from '@/i18n/context'
import { RequestError } from '@/lib/request-json'

/** 把请求失败转成给用户看的一句话；接口没给原因时用通用说明 */
export function useErrorText() {
  const { t } = useI18n()
  return useCallback(
    (error: unknown) => {
      if (error instanceof RequestError && error.status !== 0) return error.message || t('ui.loadFailHint')
      return t('ui.networkError')
    },
    [t]
  )
}
