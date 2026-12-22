import type { Metadata } from 'next'
import Link from 'next/link'
import { DocsArticle } from '@/components/docs/docs-article'

export const metadata: Metadata = {
  title: '权限与治理',
  description: '租户治理（UserTenant.tenantRole）与第二波 RBAC（Permission.code）的关系、403 机器码与运维旁路开关。',
}

export default function DocsRbacPage() {
  return (
    <DocsArticle
      title="权限与治理"
      description="先满足组织治理规则（若路由声明了治理要求），再校验业务权限码（若声明了 permission）。二者数据来源不同，请勿混用。"
    >
      <section className="space-y-4">
        <h2 className="docs-article-h2">两波能力如何叠加</h2>
        <p>
          <strong className="text-foreground">第一波（治理）</strong>：针对部分用户管理写路径，要求调用者在目标租户下具备{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">owner</code> 或{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">admin</code> 等条件（例如不可删除 owner）。不满足时返回 HTTP 403，机器码形如{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">forbidden_*</code>。
        </p>
        <p>
          <strong className="text-foreground">第二波（RBAC）</strong>：在已具备当前租户成员资格的前提下，按{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">Permission.code</code> 校验（联结路径：UserRole → Role → RolePermission → Permission，且 Role 的 tenantId 与当前租户一致）。不满足时返回 HTTP 403，JSON 中常见{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">forbidden_permission</code>。
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="docs-article-h2">权限码一览（与种子数据一致）</h2>
        <p>业务权限码在源码中定义为常量，便于与 API 守卫对照：</p>
        <ul className="list-disc space-y-2 pl-5 font-mono text-[0.8125rem] text-foreground/90">
          <li>user:read / create / update / delete</li>
          <li>role:read / create / update / delete</li>
          <li>perm:read / create / update / delete</li>
          <li>application:read / create / update / delete</li>
          <li>feature:read / create / update / delete（应用下的功能模块实体）</li>
          <li>oauth_client:read / write（含密钥等敏感字段）</li>
          <li>system_config:read / update</li>
        </ul>
        <p>
          完整路由 × 方法 × 治理 × Permission 对照表见仓库内{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">docs/governance-matrix.md</code> 与{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">src/lib/tenant-route-permissions.ts</code>。
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="docs-article-h2">角色与授权规则</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>每个角色只属于一个应用，只能包含该应用的权限。一个人在同一应用可以有多个角色，权限取合集。</li>
          <li>角色名可以修改，角色编码创建后固定。接入的应用请按编码判断角色。</li>
          <li>控制台角色能管理整个组织，只有组织负责人能修改和分配；组织管理员负责业务应用的角色。</li>
          <li>组织负责人始终保留内置的控制台管理员角色，移交组织时新负责人会自动获得。</li>
          <li>
            分配、收回和修改角色都会留下授权记录，可在控制台查看，或通过{' '}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">GET /api/role-changes</code> 读取。
          </li>
        </ul>
      </section>

      <section className="space-y-4">
        <h2 className="docs-article-h2">平台管理员与「无租户」会话</h2>
        <p>
          标记为平台管理员（<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">User.isPlatformAdmin</code>）的账号，在<strong className="text-foreground">未选择</strong>{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">currentTenantId</code> 时，仅可访问<strong className="text-foreground">只读</strong>的跨租户平台 API（
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">/platform</code>、
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">/api/platform/*</code>）。进入某一租户后，<strong className="text-foreground">不享受 RBAC 豁免</strong>，仍须具备该租户的{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">UserTenant</code> 成员关系及对应 permission。
        </p>
        <p>
          个人资料、租户列表与自助创建租户等路由属于<strong className="text-foreground">账户或入驻流程</strong>，不按上表 permission 守卫；OAuth 协议端点另有独立流程，见{' '}
          <Link className="font-medium text-primary underline-offset-4 hover:underline" href="/docs/oauth2">
            OIDC 接入指南
          </Link>
          。
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="docs-article-h2">运维旁路：ENFORCE_RBAC_ON_WRITE</h2>
        <p>
          环境变量 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">ENFORCE_RBAC_ON_WRITE</code> 为关闭值时，可<strong className="text-foreground">跳过</strong>第二波租户内 permission 校验（仅用于排障；生产默认值应为开启）。第一波治理规则不受影响。
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="docs-article-h2">升级与种子</h2>
        <p>
          合并包含新 permission 的代码后，请在目标环境执行一次幂等种子（例如 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">pnpm run seed</code>）或等价 SQL，为默认租户「超级管理员」角色绑定全量权限，避免升级后无法操作后台。详见{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">docs/governance-matrix.md</code> 末尾说明。
        </p>
      </section>
    </DocsArticle>
  )
}
