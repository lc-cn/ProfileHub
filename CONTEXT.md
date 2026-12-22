# 领域词汇（CONTEXT）

本文件概括 Issue #2（多租户 PRD）引入的概念，供实现与 ADR 引用。

## 租户（Tenant）

组织边界；逻辑多租户通过共享库 + 行级 `tenantId`（及 `UserTenant` 等作用域）实现。

## slug

租户全局唯一、稳定的小写标识（链接、日志、对接）；第一期创建后**不可修改**（改名 / `tenant_slug_history` 不在本期范围）。

## 租户级角色（tenantRole）

`UserTenant.tenantRole`：`owner` | `admin` | `member`。用于**组织治理**（邀请、租户设置等语义预留），与 RBAC 业务角色（`Role` / `UserRole`）正交。每个租户**同时仅一名 owner**（部分唯一索引保障）。治理规则与已守卫 API 清单见 [`docs/governance-matrix.md`](docs/governance-matrix.md)。

## 业务 RBAC（第二波）

租户内 API 在具备成员资格的基础上，按 **`Permission.code`** 校验（`UserRole` → `Role` → `RolePermission`）；缺少权限时 HTTP **403**、`{ "error": "forbidden_permission" }`。每个 `Role` 只属于一个应用，编码创建后固定；应用可以有一个默认角色，没有单独分配角色的人按它计算；角色也可以分配给组织外的人。控制台角色只有 owner 能分配，变更写入 `RoleChangeLog`。详见 [`docs/governance-matrix.md`](docs/governance-matrix.md)。

## 平台管理员（isPlatformAdmin）

`User.isPlatformAdmin`；可进入**无 `currentTenantId`** 的**只读**跨租户总览（`/platform`、`/api/platform/*`）。业务写入仍须先进入目标租户（会话携带 `currentTenantId`）。

## 当前租户上下文

仅通过 **Auth.js JWT / session** 传递 `currentTenantId`（及 `tenantRole`、`isPlatformAdmin`、`tenantPermissionCodes`）；**不**用 Cookie 双写。客户端通过 `update({ currentTenantId })` 切换租户，服务端在 `jwt` 回调中校验 `UserTenant` 成员关系，并 **重新解析** 该租户下生效的 `Permission.code` 写入 token，避免跨租户串用（Issue #10）。当 `currentTenantId` 为 `null`（平台只读 / 未选租户），`tenantRole` 与 `tenantPermissionCodes` **同时** 为 `null`。

## 当前账号与已登录账号

同一浏览器可以登录多个账号，最多 8 个。**当前账号**是 Auth.js 会话 Cookie，所有页面和接口只认它；**已登录账号**另存在加密的 `profilehub.accounts` Cookie（`src/lib/browser-accounts.ts`），只用来切换，不含权限。

- 登录另一个账号会保留原来的账号。切换不等于重新登录，`authTime` 沿用该账号自己的。
- 列出和切换时核对 `status` 与 `credentialVersion`，停用、改密码后的账号不能再切换。
- 等待两步验证的账号不算已登录。
- 退出当前账号后不会自动换到其他账号，由用户在登录页选择。
- 写入会话一律用 `signInOnResponse`，不要直接写会话 Cookie，否则其他账号会丢失。

## 环境变量

- `ALLOW_SELF_SERVICE_TENANT_CREATE`：为 `0` / `false` / `no` / `off` 时禁止通过 `POST /api/tenants` 自助创建租户；否则允许（默认允许，便于演示）。

## 创建组织（租户）的入口

- 未加入任何租户时：登录后进入 **`/no-tenant`**，在自助策略允许时展示**创建表单**（名称 + 可选 slug），提交后调用 `POST /api/tenants` 并 `update({ currentTenantId })` 进入该组织。
- 已加入租户、仍需再建新组织：访问 **`/organizations/new`**（顶栏租户菜单内「新建组织」），无需先切换租户上下文；创建成功后自动切换到新租户。
- 关闭自助创建时：上述表单隐藏说明文案，仅能通过运维/平台侧另行接入（例如后续「仅平台创建」管理 API）。

## 升级说明

存量库执行 `sql/migrations/006_multi_tenant.sql`（或从新库应用聚合后的 `sql/schema.sql`）。务必事先备份。迁移将创建默认租户 `tenant_default`、回填 `Application`/`Role` 的租户列，并通过 `UserTenant` + `SystemConfig.admin_email` 建立 owner 与平台管理员标记。

## 第三波及后续批次（Issue #6）

协作与生命周期可选能力（迁移 **`007_wave3_collaboration.sql`**）：`Tenant.archivedAt` / `suspendedAt`（暂停或归档后租户内 **变更类 API** 返回 `forbidden_tenant_read_only`）；**Invitation**（邀请令牌仅存哈希）；**OwnerTransferRequest**（owner 移交两阶段）。功能开关：`FEATURE_INVITES`、`FEATURE_OWNER_TRANSFER`（设为 `0`/`false`/`off` 关闭对应路由）。归档租户下 **OAuth** 同意页与 **`/oauth/token`** 不再签发新令牌。
