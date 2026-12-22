import type { Metadata } from 'next'
import Link from 'next/link'
import type { LucideIcon } from 'lucide-react'
import type { Tone } from '@/components/layout/nav-config'
import {
  BookOpen,
  Building2,
  Lock,
  Monitor,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react'

export const metadata: Metadata = {
  title: '产品文档',
  description:
    '多租户 RBAC 管理控制台、系统与平台能力、控制台身份安全，以及内置 OAuth2/OIDC 授权服务器说明。公开查阅，无需登录。',
}

type DocCard = {
  href: string
  title: string
  description: string
  icon: LucideIcon
  tone: Tone
}

const docCards: DocCard[] = [
  {
    href: '/docs/overview',
    tone: 'coral',
    title: '产品概述',
    description: '能力地图、公开文档与控制台的关系、领域词汇与源码线索。',
    icon: Sparkles,
  },
  {
    href: '/docs/tenants',
    tone: 'jade',
    title: '多租户与组织',
    description: '租户与 slug、成员与 tenantRole、创建组织、只读租户与 OAuth 行为、可选邀请与 owner 移交。',
    icon: Building2,
  },
  {
    href: '/docs/rbac',
    tone: 'amber',
    title: '权限与治理',
    description: '治理规则与 Permission.code 两波叠加、403 机器码、平台管理员、ENFORCE_RBAC_ON_WRITE 与升级种子。',
    icon: ShieldCheck,
  },
  {
    href: '/docs/console',
    tone: 'aqua',
    title: '管理控制台',
    description: '仪表盘、个人中心、用户、角色、权限、应用与 OIDC、功能模块、系统配置等菜单职责。',
    icon: Monitor,
  },
  {
    href: '/docs/system-platform',
    tone: 'moss',
    title: '系统与平台',
    description: '系统配置页与平台管理员只读跨租户总览（/platform）的边界。',
    icon: SlidersHorizontal,
  },
  {
    href: '/docs/security',
    tone: 'rose',
    title: '身份与安全',
    description: '控制台登录（密码、Passkey、MFA）、恢复与加密相关环境变量、与会话租户切换。',
    icon: Lock,
  },
  {
    href: '/docs/oauth2',
    tone: 'aqua',
    title: 'OIDC / OAuth2 接入指南',
    description: 'Discovery、授权码与 PKCE、令牌与刷新、UserInfo、吊销与自省、登出与安全清单（长文）。',
    icon: BookOpen,
  },
]

export default function DocsHomePage() {
  return (
    <div className="mx-auto w-full max-w-5xl space-y-10 px-4 py-10 sm:px-6 sm:py-14">
      <header className="space-y-3">
        <h1 className="text-3xl font-semibold leading-10">产品文档</h1>
        <p className="max-w-[40rem] leading-7 text-muted-foreground">
          了解如何管理组织、成员和权限，以及怎样把业务系统接入统一登录。所有页面都不需要登录。
        </p>
      </header>

      <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4">
        {docCards.map(({ href, title, description, icon: Icon, tone }) => (
          <li key={href} className="last:sm:col-span-2">
            <Link href={href} data-tone={tone} className="soft-card app-card-link flex h-full items-start gap-4 p-4 sm:p-6">
              <span className="app-tone-tile size-11"><Icon className="size-5" aria-hidden /></span>
              <span className="min-w-0 space-y-1">
                <span className="block text-base font-semibold">{title}</span>
                <span className="block text-sm leading-[1.375rem] text-muted-foreground">{description}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <footer className="space-y-2 border-t border-border pt-6 text-sm leading-[1.375rem] text-muted-foreground">
        <p>涉及密钥、回调地址和生产数据的操作，请在控制台中由有权限的账号完成。</p>
        <p>按页面查权限：仓库内的 <code className="break-all rounded bg-muted px-1.5 py-0.5 text-[0.8125rem]">docs/governance-matrix.md</code></p>
      </footer>
    </div>
  )
}
