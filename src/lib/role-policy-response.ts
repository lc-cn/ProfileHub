import { NextResponse } from 'next/server'
import { RolePolicyError } from '@/lib/role-policy'

/** 角色规则拒绝时的响应：`error` 给人看，`code` 供程序判断。不是规则拒绝时返回 null。 */
export function rolePolicyResponse(error: unknown): NextResponse | null {
  if (!(error instanceof RolePolicyError)) return null
  return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
}
