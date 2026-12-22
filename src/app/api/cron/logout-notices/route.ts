import { NextResponse } from 'next/server'
import { deliverDueNotices } from '@/lib/logout-notices'
import { sweepExpiredGrants } from '@/lib/role-policy'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * 清理到期的角色分配，并补发到期的停用通知，由 vercel.json 每日触发，也可由外部定时器更频繁地调用。
 * 无需鉴权：只处理已到期的分配和已到重试时间的通知，重复调用没有额外效果，也不返回任何数据。
 */
export async function GET() {
  try {
    // 清理失败不影响权限（到期的分配查询时已不计入），也不能妨碍补发通知
    await sweepExpiredGrants().catch((e) => console.error('[role-expiry]', e))
    const deadline = Date.now() + 40_000
    for (;;) {
      const { sent, retry } = await deliverDueNotices()
      if (sent + retry === 0 || Date.now() > deadline) break
    }
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '处理失败' }, { status: 500 })
  }
}
