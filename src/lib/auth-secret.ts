/**
 * 会话签名密钥。生产运行时缺失会直接报错；固定回退值只用于本地开发和构建阶段。
 */
export function getAuthSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim()
  if (secret) return secret
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') {
    throw new Error('生产环境必须设置 NEXTAUTH_SECRET（或 AUTH_SECRET）')
  }
  return 'rbac-template-dev-auth-secret-fallback'
}
