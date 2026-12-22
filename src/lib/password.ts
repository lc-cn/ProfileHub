import bcrypt from 'bcryptjs'

export function isPasswordHash(stored: string): boolean {
  return /^\$2[aby]\$/.test(stored)
}

/** 与数据库中存储形式一致：bcrypt 串或历史明文（如种子数据） */
export function verifyStoredPassword(stored: string | null | undefined, plain: string): boolean {
  if (!stored) return false
  if (isPasswordHash(stored)) {
    return bcrypt.compareSync(plain, stored)
  }
  return stored === plain
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, 10)
}

export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 200

/** 账号不存在时也做一次同样耗时的校验，避免通过响应时间判断邮箱是否已注册 */
const PLACEHOLDER_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8Qk1m1kq6n5e3tq0p6o7w0q9kF6a7K'
export function verifyLoginPassword(stored: string | null | undefined, plain: string): boolean {
  if (stored) return verifyStoredPassword(stored, plain)
  verifyStoredPassword(PLACEHOLDER_HASH, plain)
  return false
}
