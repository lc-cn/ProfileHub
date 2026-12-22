import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { auth } from '@/auth'
import { setAccountStatus } from '@/lib/data-access'
import { sendNoticesNow } from '@/lib/logout-notices'
import { parseJsonBody } from '@/lib/request-schemas'
import { insertSecurityAudit } from '@/lib/security-data-access'
import { requirePlatformAdmin } from '@/lib/tenant-server'

const statusBody = z.object({ status: z.boolean({ error: '缺少 status' }) })

/** 停用或恢复账号，对所有已接入的应用生效 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  try {
    const session = await auth()
    const denied = requirePlatformAdmin(session)
    if (denied) return denied
    const { userId } = await params
    if (userId === session?.user?.id) return NextResponse.json({ error: '不能停用自己的账号' }, { status: 400 })
    const { data, response } = await parseJsonBody(request, statusBody)
    if (response) return response
    const result = await setAccountStatus(userId, data.status)
    if (result === 'not_found') return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    if (result === 'changed') {
      await insertSecurityAudit(userId, data.status ? 'account_enabled' : 'account_disabled', JSON.stringify({ by: session?.user?.id }))
      if (!data.status) sendNoticesNow()
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '操作失败' }, { status: 500 })
  }
}
