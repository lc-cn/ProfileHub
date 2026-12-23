import handler from 'vinext/server/fetch-handler'
import { trustedRequest } from './request'

type Env = Record<string, unknown>
type Context = { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void }

const worker = {
  fetch(request: Request, env: Env, ctx: Context) {
    return handler.fetch(trustedRequest(request), env, ctx)
  },

  /** 代替 vercel.json 的每日任务：清理到期的角色，并补发没有送达的停用通知 */
  async scheduled(_event: unknown, env: Env, ctx: Context) {
    const response = await handler.fetch(new Request('https://worker.internal/api/cron/logout-notices'), env, ctx)
    if (!response.ok) throw new Error(`定时任务返回 ${response.status}`)
  },
}

export default worker
