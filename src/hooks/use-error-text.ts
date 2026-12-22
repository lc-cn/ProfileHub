'use client'

import { useCallback } from 'react'
import { useI18n } from '@/i18n/context'
import { RequestError } from '@/lib/request-json'

/** 把请求失败转成给用户看的一句话；接口没给原因时用通用说明 */
export function useErrorText() {
  const { t } = useI18n()
  return useCallback(
    (error: unknown) => {
      if (error instanceof RequestError && error.status !== 0) {
        // 个别接口只返回 create_failed 这类内部代码，不直接显示
        return (/^[a-z_]*$/.test(error.message) ? '' : error.message) || t('console.requestFailed')
      }
      return t('ui.networkError')
    },
    [t]
  )
}
