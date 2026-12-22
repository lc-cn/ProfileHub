import { SESSION_MAX_AGE_SECONDS } from '@/lib/session-policy'
import NextAuth, { CredentialsSignin } from 'next-auth'
import type { NextAuthConfig } from 'next-auth'
import { encode as defaultEncode } from 'next-auth/jwt'
import Credentials from 'next-auth/providers/credentials'
import {
  findUserByEmail,
  getUserByIdGlobal,
  getUserTenantMembership,
  listTenantPermissionCodesForUser,
  resolveJwtTenantClaims,
  upgradePlaintextPassword,
} from '@/lib/data-access'
import type { TenantRole } from '@/lib/data-access'
import {
  applyTenantSwitch,
  readTenantPermissionCodesFromToken,
  type TenantClaimsState,
  type TenantMembershipResolver,
} from '@/lib/auth-token-mutations'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { failureLimitExceeded, passwordFailureLimits, recordFailure } from '@/lib/failure-limit'
import { verifyLoginPassword } from '@/lib/password'
import { LibsqlAdapter } from '@/lib/next-auth-libsql-adapter'
import { getAuthSecret } from '@/lib/auth-secret'
import { getSessionAccountState, getUserCredentialVersion, getUserMfaRow } from '@/lib/security-data-access'

/** 错误码会传到登录页，用于区分“尝试过多”和“密码错误” */
class TooManyAttempts extends CredentialsSignin {
  code = 'too_many_attempts'
}

/** 某人当前在某组织的身份和权限；不是成员时为 null */
const resolveMembership: TenantMembershipResolver = async (userId, tenantId) => {
  const [membership, tenantPermissionCodes] = await Promise.all([
    getUserTenantMembership(userId, tenantId),
    listTenantPermissionCodesForUser(userId, tenantId),
  ])
  return membership && { tenantRole: membership.tenantRole, tenantPermissionCodes }
}

const providers: NextAuthConfig['providers'] = [
  Credentials({
    id: 'credentials',
    name: 'credentials',
    credentials: {
      email: { label: 'Email', type: 'email' },
      password: { label: 'Password', type: 'password' },
    },
    async authorize(credentials, request) {
      const email = typeof credentials?.email === 'string' ? credentials.email.trim() : ''
      const password = typeof credentials?.password === 'string' ? credentials.password : ''
      if (!email || !password) return null

      const limits = passwordFailureLimits(email, clientIpFromHeaders(request.headers))
      if ((await failureLimitExceeded(limits)) != null) throw new TooManyAttempts()

      const user = await findUserByEmail(email)
      const passwordOk = verifyLoginPassword(user?.password, password)
      if (!user?.password || !user.status || !passwordOk) {
        await recordFailure(limits)
        return null
      }
      await upgradePlaintextPassword(user.id, user.password, password)

      const profileImage = user.image ?? user.avatar ?? undefined
      const mfaRow = await getUserMfaRow(user.id)

      return {
        id: user.id,
        name: user.name,
        email: user.email,
        image: profileImage,
        requiresMfa: !!(mfaRow?.mfaEnabled ?? false),
      }
    },
  }),
]

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: LibsqlAdapter(),
  trustHost: true,
  // NEXTAUTH_URL / AUTH_URL 与当前浏览器 origin 不一致时，NextAuth v5 仍会把 /api/auth 请求改写到
  // 该变量，导致本地跳到生产。开发换端口请在 .env.local 覆盖 NEXTAUTH_URL。
  secret: getAuthSecret(),
  session: {
    strategy: 'jwt',
    maxAge: SESSION_MAX_AGE_SECONDS,
  },
  pages: {
    signIn: '/login',
    signOut: '/logout',
    // 登录页会显示 error 参数对应的提示
    error: '/login',
    verifyRequest: '/login',
  },
  providers,
  jwt: {
    encode: async (params) => {
      const token = params.token as { mfaPending?: boolean; mfaDeadline?: number } | undefined
      if (token?.mfaPending === true && typeof token.mfaDeadline === 'number') {
        const nowSec = Math.floor(Date.now() / 1000)
        const maxAge = Math.max(1, token.mfaDeadline - nowSec)
        return defaultEncode({ ...params, maxAge })
      }
      return defaultEncode(params)
    },
  },
  callbacks: {
    async redirect({ url, baseUrl }) {
      if (url.startsWith('/')) return `${baseUrl}${url}`
      try {
        const u = new URL(url)
        const b = new URL(baseUrl)
        if (u.origin === b.origin) return url
        if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return url
      } catch {
        /* ignore */
      }
      return baseUrl
    },
    async jwt({ token, user, trigger, session }) {
      if (user?.id) {
        const u = user as { requiresMfa?: boolean }
        token.sub = user.id
        token.authTime = Math.floor(Date.now() / 1000)
        token.id = user.id
        token.name = user.name ?? undefined
        token.email = user.email ?? undefined
        token.picture = user.image ?? undefined
        const claims = await resolveJwtTenantClaims(user.id)
        token.currentTenantId = claims.currentTenantId
        token.isPlatformAdmin = claims.isPlatformAdmin
        token.tenantRole = claims.tenantRole
        token.tenantPermissionCodes = claims.tenantPermissionCodes
        token.credentialVersion = await getUserCredentialVersion(user.id)
        if (u.requiresMfa) {
          token.mfaPending = true
          token.mfaDeadline = Math.floor(Date.now() / 1000) + 600
        } else {
          delete token.mfaPending
          delete token.mfaDeadline
        }
      }
      if (token.sub && !user?.id) {
        // 每次读取会话都以数据库为准：账号被删除、停用、改密后旧会话立即失效；
        // 平台管理员身份、组织成员身份和权限实时生效，页面据此决定能否取数据，不能沿用登录时的快照
        const userId = String(token.sub)
        const tid = typeof token.currentTenantId === 'string' ? token.currentTenantId : null
        const [account, membership] = await Promise.all([
          getSessionAccountState(userId),
          tid ? resolveMembership(userId, tid) : null,
        ])
        if (!account?.active) return null
        if (token.credentialVersion === undefined) {
          token.credentialVersion = account.credentialVersion
        } else if (token.credentialVersion !== account.credentialVersion) {
          return null
        }
        token.isPlatformAdmin = account.isPlatformAdmin
        token.currentTenantId = membership ? tid : null
        token.tenantRole = membership?.tenantRole ?? null
        token.tenantPermissionCodes = membership?.tenantPermissionCodes ?? null
      }
      if (trigger === 'update' && session && typeof session === 'object') {
        const s = session as { currentTenantId?: string | null }
        // 客户端只能触发刷新，资料一律取自数据库，不采信提交的内容
        const profile = token.sub ? await getUserByIdGlobal(String(token.sub)) : null
        if (profile) {
          token.name = profile.name
          token.email = profile.email
          token.picture = profile.image ?? profile.avatar ?? undefined
        }
        if ('currentTenantId' in s && token.sub) {
          const userId = String(token.sub)
          const before: TenantClaimsState = {
            currentTenantId:
              typeof token.currentTenantId === 'string' ? token.currentTenantId : null,
            tenantRole:
              token.tenantRole === 'owner' ||
              token.tenantRole === 'admin' ||
              token.tenantRole === 'member'
                ? (token.tenantRole as TenantRole)
                : null,
            tenantPermissionCodes: readTenantPermissionCodesFromToken(
              token.tenantPermissionCodes
            ),
          }
          const next = await applyTenantSwitch(
            before,
            { userId, rawTenantId: s.currentTenantId },
            resolveMembership
          )
          token.currentTenantId = next.currentTenantId
          token.tenantRole = next.tenantRole
          token.tenantPermissionCodes = next.tenantPermissionCodes
        }
      }
      return token
    },
    async session({ session, token }) {
      if (session.user && token.sub) {
        session.user.id = token.sub
        if (token.name != null) session.user.name = token.name as string
        if (token.email != null) session.user.email = token.email as string
        if (token.picture != null) session.user.image = token.picture as string
      }
      const tid = typeof token.currentTenantId === 'string' ? token.currentTenantId : null
      session.currentTenantId = tid
      session.isPlatformAdmin = !!token.isPlatformAdmin
      const tr = token.tenantRole
      session.tenantRole =
        tid && (tr === 'owner' || tr === 'admin' || tr === 'member') ? (tr as TenantRole) : null
      // 无 currentTenantId 一律不向 session 暴露 tenantPermissionCodes，
      // 防止「平台只读 / 未选租户」会话错误地携带前一租户的 RBAC 权限（Issue #10）。
      session.tenantPermissionCodes = tid
        ? readTenantPermissionCodesFromToken(token.tenantPermissionCodes)
        : null
      session.mfaPending = !!token.mfaPending
      if (typeof token.authTime === 'number') session.authTime = token.authTime
      return session
    },
  },
})
