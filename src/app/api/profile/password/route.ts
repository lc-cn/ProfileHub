import { NextRequest, NextResponse } from 'next/server'
import { changeUserPassword } from '@/lib/data-access'
import { sessionCookieSecure } from '@/lib/auth-cookie'
import { buildSessionJwtClaims } from '@/lib/auth-token-build'
import { SESSION_MAX_AGE, setSessionTokenOnResponse } from '@/lib/session-cookie-set'
import { requireBusinessSession } from '@/lib/console-auth'

export async function PUT(request: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const userId = gate.userId

    const body = (await request.json()) as { currentPassword?: unknown; newPassword?: unknown }
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
    if (newPassword.length < 6) return NextResponse.json({ error: '新密码至少 6 位' }, { status: 400 })

    const currentPassword =
      typeof body.currentPassword === 'string' ? body.currentPassword : undefined

    const r = await changeUserPassword(userId, {
      currentPassword,
      newPassword,
    })

    if (r.error === 'not_found') return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    if (r.error === 'invalid_current') return NextResponse.json({ error: '当前密码不正确' }, { status: 400 })

    // 其他设备的会话已随改密失效；为当前会话换发新凭据，避免本人被登出
    const { currentTenantId, tenantRole, tenantPermissionCodes, authTime } = gate.session
    const claims = await buildSessionJwtClaims(userId)
    const res = NextResponse.json({ ok: true })
    await setSessionTokenOnResponse(
      res,
      // 改密不等于重新登录（首次设置密码时并未验证身份），登录时间保持不变
      { ...claims, currentTenantId, tenantRole, tenantPermissionCodes, authTime },
      { secure: sessionCookieSecure(request), maxAgeSec: SESSION_MAX_AGE }
    )
    return res
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '修改密码失败' }, { status: 500 })
  }
}
