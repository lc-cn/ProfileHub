import { NextResponse } from 'next/server'
import { deliverDueNotices } from '@/lib/logout-notices'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * 补发到期的停用通知，由 vercel.json 每日触发，也可由外部定时器更频繁地调用。
 * 无需鉴权：只处理已到重试时间的通知，重复调用不会多发，也不返回任何数据。
 */
export async function GET() {
  try {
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
