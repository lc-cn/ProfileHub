import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { registerAccount } from '@/lib/data-access'
import { consumeEmailToken, readRegisterEmail } from '@/lib/email-token'
import { newAccountLimits, reserveRequest } from '@/lib/failure-limit'
import { parseJsonBody, registerBody } from '@/lib/request-schemas'
import { insertSecurityAudit } from '@/lib/security-data-access'
import { startSession } from '@/lib/session-response'
import { registrationOpen } from '@/lib/tenant-policy'

/** 注册第二步：凭邮件链接设置姓名和密码，创建账号并登录 */
export async function POST(req: NextRequest) {
  try {
    const { data, response } = await parseJsonBody(req, registerBody)
    if (response) return response
    if (!verifyAuthCsrf(req.headers.get('cookie'), data.csrfToken)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!registrationOpen()) return NextResponse.json({ error: '当前未开放注册' }, { status: 403 })
    const expired = () => NextResponse.json({ error: '链接已失效，请重新注册' }, { status: 400 })
    // 无效链接不占建号名额；被限流时链接也不作废，稍后仍可使用
    if (!(await readRegisterEmail(data.token))) return expired()
    if (!(await reserveRequest(newAccountLimits(clientIpFromHeaders(req.headers))))) {
      return NextResponse.json({ error: '请求过于频繁，请稍后再试' }, { status: 429 })
    }
    const token = await consumeEmailToken('register', data.token)
    if (!token) return expired()
    const userId = await registerAccount({ name: data.name, email: token.email, password: data.password })
    if (!userId) return NextResponse.json({ error: '该邮箱已有账号，请直接登录' }, { status: 400 })
    await insertSecurityAudit(userId, 'account_registered', 'email')
    return startSession(req, () => NextResponse.json({ callbackUrl: token.callbackUrl ?? '/' }, { status: 201 }), userId)
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '注册失败，请稍后再试' }, { status: 500 })
  }
}
