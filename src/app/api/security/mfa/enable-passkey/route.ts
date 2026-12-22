import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { confirmIdentity } from '@/lib/identity-check'
import { requireBusinessSession } from '@/lib/console-auth'
import { issueMfaBackupCodes } from '@/lib/mfa-enable-shared'
import { getUserMfaRow, listWebAuthnCredentials, upsertUserMfaRow } from '@/lib/security-data-access'

/** 第二因子为 MFA Passkey：至少一把 canMfa 凭据后，确认本人身份即可开启 MFA */
export async function POST(req: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response

    const cur = await getUserMfaRow(gate.userId)
    if (cur?.mfaEnabled) {
      return NextResponse.json({ error: 'MFA 已开启' }, { status: 400 })
    }

    const passkeys = await listWebAuthnCredentials(gate.userId)
    if (!passkeys.some((p) => p.canMfa)) {
      return NextResponse.json({ error: '请先注册用途包含「MFA」的 Passkey' }, { status: 400 })
    }

    const body = (await req.json()) as { csrfToken?: unknown; password?: unknown }
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : ''
    if (!verifyAuthCsrf(req.headers.get('cookie'), csrf)) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    const denied = await confirmIdentity(req, gate.session, body.password)
    if (denied) return denied

    await upsertUserMfaRow(gate.userId, { mfaEnabled: true, totpSecretEnc: null, backupCodesSalt: null })
    const backupCodes = await issueMfaBackupCodes(gate.userId)

    return NextResponse.json({ ok: true, backupCodes })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '开启失败' }, { status: 500 })
  }
}
