import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { confirmIdentity } from '@/lib/identity-check'
import { requireBusinessSession } from '@/lib/console-auth'
import { issueMfaBackupCodes } from '@/lib/mfa-enable-shared'
import { getUserMfaRow } from '@/lib/security-data-access'

export async function POST(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response

    const cur = await getUserMfaRow(gate.userId)
    if (!cur?.mfaEnabled) {
      return NextResponse.json({ error: 'MFA 未开启' }, { status: 400 })
    }

    const body = (await req.json()) as { csrfToken?: unknown; password?: unknown }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const denied = await confirmIdentity(req, gate.session, body.password)
    if (denied) return denied

    const backupCodes = await issueMfaBackupCodes(gate.userId)
    return NextResponse.json({ ok: true, backupCodes })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '轮换失败' }, { status: 500 })
  }
}
