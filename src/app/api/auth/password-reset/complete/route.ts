import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { resetPasswordWithToken } from '@/lib/data-access'
import { parseJsonBody, resetPasswordBody } from '@/lib/request-schemas'
import { insertSecurityAudit } from '@/lib/security-data-access'

/** 忘记密码第二步：凭邮件链接设置新密码。不自动登录，两步验证照常要求 */
export async function POST(req: NextRequest) {
  try {
    const { data, response } = await parseJsonBody(req, resetPasswordBody)
    if (response) return response
    if (!verifyAuthCsrf(req.headers.get('cookie'), data.csrfToken)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const result = await resetPasswordWithToken(data.token, data.password)
    if (!result) return NextResponse.json({ error: '链接已失效，请重新申请' }, { status: 400 })
    await insertSecurityAudit(result.userId, 'password_reset', 'email')
    return NextResponse.json({ callbackUrl: result.callbackUrl })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '重设密码失败，请稍后再试' }, { status: 500 })
  }
}
