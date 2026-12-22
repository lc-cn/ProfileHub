import { NextRequest, NextResponse } from 'next/server'
import {
  deleteUserAccountGlobally,
  getUserByIdGlobal,
  updateUserSelfProfile,
} from '@/lib/data-access'
import { clientIpFromHeaders } from '@/lib/client-ip'
import { requireBusinessSession } from '@/lib/console-auth'
import { requestEmailVerification } from '@/lib/email-change'
import { confirmIdentity, signedInRecently } from '@/lib/identity-check'
import { sendNoticesNow } from '@/lib/logout-notices'
import { MailSendError, mailConfigured } from '@/lib/mailer'
import { emailField } from '@/lib/request-schemas'

export async function GET() {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const userId = gate.userId

    const user = await getUserByIdGlobal(userId)
    if (!user) return NextResponse.json({ error: '用户不存在' }, { status: 404 })

    const hasPassword = !!(user.password && user.password.trim())

    return NextResponse.json({
      mailEnabled: mailConfigured(),
      recentSignIn: signedInRecently(gate.session),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified != null,
        image: user.image,
        avatar: user.avatar,
        hasPassword,
      },
    })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '获取资料失败' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const userId = gate.userId

    const body = (await request.json()) as {
      name?: unknown
      email?: unknown
      image?: unknown
      avatar?: unknown
      password?: unknown
    }

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return NextResponse.json({ error: '姓名不能为空' }, { status: 400 })

    let email = typeof body.email === 'string' ? body.email.trim() : undefined
    const image = body.image === null || typeof body.image === 'string' ? body.image : undefined
    const avatar = body.avatar === null || typeof body.avatar === 'string' ? body.avatar : undefined

    // 改邮箱要先确认本人；能发邮件时，新邮箱点击确认链接后才生效
    let emailPending: string | null = null
    if (email !== undefined) {
      const current = await getUserByIdGlobal(userId)
      if (!current) return NextResponse.json({ error: '用户不存在' }, { status: 404 })
      if (email !== current.email) {
        const parsed = emailField.safeParse(email)
        if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
        const denied = await confirmIdentity(request, gate.session, body.password)
        if (denied) return denied
        if (mailConfigured()) {
          if (!(await requestEmailVerification(userId, email, clientIpFromHeaders(request.headers)))) {
            return NextResponse.json({ error: '请求过于频繁，请稍后再试' }, { status: 429 })
          }
          emailPending = email
          email = undefined
        }
      }
    }

    const r = await updateUserSelfProfile(userId, {
      name,
      ...(email !== undefined ? { email } : {}),
      ...(image !== undefined ? { image } : {}),
      ...(avatar !== undefined ? { avatar } : {}),
    })

    if (r.error === 'not_found') return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    if (r.error === 'email_taken') return NextResponse.json({ error: '邮箱已被占用' }, { status: 400 })

    const user = await getUserByIdGlobal(userId)
    if (!user) return NextResponse.json({ error: '用户不存在' }, { status: 404 })

    const profileImage = user.image ?? user.avatar ?? null

    return NextResponse.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified != null,
        image: user.image,
        avatar: user.avatar,
        hasPassword: !!(user.password && user.password.trim()),
      },
      emailPending,
      sessionPatch: {
        name: user.name,
        email: user.email,
        image: profileImage,
      },
    })
  } catch (e) {
    console.error(e)
    if (e instanceof MailSendError) return NextResponse.json({ error: '邮件发送失败，请稍后再试' }, { status: 500 })
    return NextResponse.json({ error: '更新资料失败' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const gate = await requireBusinessSession()
    if (!gate.ok) return gate.response
    const userId = gate.userId

    const body = (await request.json()) as { password?: unknown; confirmEmail?: unknown }
    const confirmEmail = typeof body.confirmEmail === 'string' ? body.confirmEmail.trim().toLowerCase() : ''

    const user = await getUserByIdGlobal(userId)
    if (user && !user.password?.trim() && confirmEmail !== user.email.toLowerCase()) {
      return NextResponse.json({ error: '验证失败，请检查确认邮箱' }, { status: 400 })
    }
    const denied = await confirmIdentity(request, gate.session, body.password)
    if (denied) return denied

    await deleteUserAccountGlobally(userId)
    sendNoticesNow()
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error(e)
    return NextResponse.json({ error: '注销失败' }, { status: 500 })
  }
}
