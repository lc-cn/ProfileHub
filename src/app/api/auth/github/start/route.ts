import { NextRequest, NextResponse } from 'next/server'
import { confirmMethods } from '@/lib/account-confirm'
import { verifyAuthCsrf } from '@/lib/auth-csrf'
import { listBrowserAccounts, signedOutResponse } from '@/lib/browser-accounts'
import { requireBusinessSession } from '@/lib/console-auth'
import { githubConfigured, newGithubFlow, saveGithubFlow } from '@/lib/github-login'
import { confirmIdentity } from '@/lib/identity-check'
import { localCallbackUrl } from '@/lib/local-callback-url'
import { getWebAuthnExpectedOrigin } from '@/lib/webauthn-rp'

/** 开始 GitHub 登录、为当前账号绑定 GitHub，或用 GitHub 重新验证已登录的账号；返回要跳转的地址 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>
    if (!verifyAuthCsrf(req.headers.get('cookie'), typeof body.csrfToken === 'string' ? body.csrfToken : '')) {
      return NextResponse.json({ error: '请求无效' }, { status: 400 })
    }
    if (!githubConfigured()) return NextResponse.json({ error: '未开启 GitHub 登录' }, { status: 404 })

    let userId: string | undefined
    if (body.intent === 'link') {
      const gate = await requireBusinessSession()
      if (!gate.ok) return gate.response
      const denied = await confirmIdentity(req, gate.session, body.password)
      if (denied) return denied
      userId = gate.userId
    } else if (body.intent === 'confirm') {
      const account = (await listBrowserAccounts(req.headers)).find((a) => a.id === body.accountId)
      if (!account) return signedOutResponse()
      if (!(await confirmMethods(account.id)).includes('github')) {
        return NextResponse.json({ error: '这个账号不能用 GitHub 验证' }, { status: 400 })
      }
      userId = account.id
    }
    const { flow, url } = newGithubFlow({
      intent: body.intent === 'link' || body.intent === 'confirm' ? body.intent : 'login',
      userId,
      callbackUrl: localCallbackUrl(typeof body.callbackUrl === 'string' ? body.callbackUrl : null, getWebAuthnExpectedOrigin()),
      reauth: body.reauth === true || body.intent === 'confirm',
      add: body.add === true,
    })
    // Cookie 单条上限约 4KB，过长的返回地址会让整个流程失效
    if (flow.callbackUrl.length > 2000) flow.callbackUrl = '/'
    const res = NextResponse.json({ url })
    await saveGithubFlow(req, res, flow)
    return res
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: 'GitHub 登录准备失败' }, { status: 500 })
  }
}
