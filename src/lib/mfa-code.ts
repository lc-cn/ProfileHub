import { hashBackupCode, normalizeBackupCodeInput } from '@/lib/mfa-backup-codes'
import { matchTotpStep } from '@/lib/mfa-totp'
import { openSecret } from '@/lib/secrets-aead'
import { claimTotpStep, tryConsumeBackupCode, type getUserMfaRow } from '@/lib/security-data-access'

type MfaRow = NonNullable<Awaited<ReturnType<typeof getUserMfaRow>>>

/** 校验并用掉动态码或备份码。校验动态码前须先用 reserveTotpAttempt 占用一次机会 */
export async function spendMfaCode(userId: string, row: MfaRow, kind: 'totp' | 'backup', code: string): Promise<boolean> {
  if (kind === 'backup') {
    const norm = normalizeBackupCodeInput(code)
    return !!norm && !!row.backupCodesSalt && tryConsumeBackupCode(userId, hashBackupCode(norm, userId, row.backupCodesSalt))
  }
  if (!row.totpSecretEnc) return false
  try {
    const step = matchTotpStep(openSecret(row.totpSecretEnc, `user:${userId}:totp`), code)
    return step != null && (await claimTotpStep(userId, step))
  } catch {
    return false
  }
}
