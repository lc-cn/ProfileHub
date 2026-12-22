import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { requireBusinessSession } from '@/lib/console-auth'
import { getUserByIdGlobal } from '@/lib/data-access'
import { requestEmailVerification } from '@/lib/email-change'
import { mailConfigured } from '@/lib/mailer'

/** 为当前邮箱发送验证链接 */
export async function POST(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const body = (await req.json()) as { csrfToken?: unknown }
    if (!verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!mailConfigured()) return NextResponse.json({ error: '当前未开启邮件服务' }, { status: 403 })
    const user = await getUserByIdGlobal(gate.userId)
    if (!user) return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    if (!(await requestEmailVerification(user.id, user.email, clientIpFromHeaders(req.headers)))) {
      return NextResponse.json({ error: '请求过于频繁，请稍后再试' }, { status: 429 })
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '邮件发送失败，请稍后再试' }, { status: 500 })
  }
}
