import { NextRequest, NextResponse } from 'next/server'
import { listBrowserAccounts } from '@/lib/browser-accounts'

/** 当前浏览器里已登录的账号 */
export async function GET(req: NextRequest) {
  try {
    return NextResponse.json({ accounts: await listBrowserAccounts(req.headers) }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '读取账号列表失败' }, { status: 500 })
  }
}
