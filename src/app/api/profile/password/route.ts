import { NextRequest, NextResponse } from 'next/server'
import { changeUserPassword } from '@/lib/data-access'
import { sessionCookieSecure } from '@/lib/auth-cookie'
import { buildSessionJwtClaims } from '@/lib/auth-token-build'
import { SESSION_MAX_AGE, setSessionTokenOnResponse } from '@/lib/session-cookie-set'
import { requireBusinessSession } from '@/lib/console-auth'
import { confirmIdentity } from '@/lib/identity-check'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@/lib/password'

export async function PUT(request: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const userId = gate.userId

    const body = (await request.json()) as { currentPassword?: unknown; newPassword?: unknown }
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
    if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ error: `新密码须为 ${MIN_PASSWORD_LENGTH} 到 ${MAX_PASSWORD_LENGTH} 位` }, { status: 400 })
    }

    // 首次设置密码也要确认本人，否则盗用的会话可以给账号加上密码
    const denied = await confirmIdentity(request, gate.session, body.currentPassword)
    if (denied) return denied
    await changeUserPassword(userId, newPassword)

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
