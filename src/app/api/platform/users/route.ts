import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { searchAccounts } from '@/lib/data-access'
import { requirePlatformAdmin } from '@/lib/tenant-server'

/** 平台管理员按邮箱、姓名或用户 ID 查找账号 */
export async function GET(request: NextRequest) {
  try {
    const denied = requirePlatformAdmin(await auth())
    if (denied) return denied
    const search = request.nextUrl.searchParams.get('search')?.trim().slice(0, 200) ?? ''
    return NextResponse.json({ users: await searchAccounts(search) })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '获取账号失败' }, { status: 500 })
  }
}
