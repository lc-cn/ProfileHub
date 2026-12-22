# 租户治理 × RBAC 矩阵（H2）

本文档与 `CONTEXT.md` 术语一致：**第一波（Issue #4）** 收紧租户治理（`UserTenant.tenantRole`）；**第二波（Issue #5）** 在具备当前租户上下文与成员资格的前提下，对租户内业务 API 增加 **Permission.code** 校验。二者关系：**先满足治理（若该路由声明了治理要求），再通过 RBAC（若声明了 permission）**；403 机器码分别为第一波 **`forbidden_*`** 与第二波 **`forbidden_permission`**。

## 策略摘要

| 维度 | 说明 |
|------|------|
| **治理** | `owner` / `admin` / `member`：成员增删、`tenantRole` 等（`/api/users` 写路径） |
| **RBAC** | `Permission.code`（`UserRole` → `Role` → `RolePermission` → `Permission`，且 `Role.tenantId` 与租户一致） |
| **平台管理员** | 无 `currentTenantId` 时可调用 **`/api/platform/*`**（租户列表、租户生命周期 **PATCH** 等，见下表）；进入租户后的业务 API **无豁免**，须具备 `UserTenant` + 对应 permission |
| **旁路开关** | 环境变量 `ENFORCE_RBAC_ON_WRITE`：为 `0` / `false` / `no` / `off` 时 **跳过** 第二波 RBAC（仅运维排障；默认开启） |

**数据源**：治理角色以数据库 `UserTenant` 为准；RBAC 服务端校验以数据库联结查询为准（见 `userHasPermission`）。**会话权限实时更新**：每次读取会话时，`src/auth.ts` 都从数据库重新取得当前组织的成员身份、`tenantRole` 和 `tenantPermissionCodes`；不再是成员时三者一起清空。页面守卫和侧栏使用会话中的值，API 仍由 `guardTenantRbac` 单独校验。

## 平台跨租户 API（`requirePlatformAdmin`）

| Route | Method | Governance | Permission | 备注 |
|-------|--------|------------|------------|------|
| `/api/platform/tenants` | GET | — | — | 租户列表（含 `suspendedAt` / `archivedAt` 等字段） |
| `/api/platform/tenants/[tenantId]/lifecycle` | PATCH | — | — | body 与 `/api/tenants/[tenantId]/lifecycle` 一致；**不支持** `archived: false`（解除归档）；平台暂停或归档后 owner 不能自行解除；持久化复用 `setTenantLifecycleFields`（Issue #18） |

## 路由对照（治理 × Permission）

下列 **`Permission`** 列为第二波所需业务权限码（与 `src/lib/permission-codes.ts`、`scripts/seed.mjs` 一致）。**`Governance`** 列为第一波治理侧要求（仅 `/api/users` 写路径）。

| Route | Method | Governance | Permission | 备注 |
|-------|--------|------------|------------|------|
| `/api/users` | GET | — | `user:read` | |
| `/api/users` | POST | owner / admin | `user:create` | 分配控制台角色时仅 owner |
| `/api/users/[id]` | GET | — | `user:read` | |
| `/api/users/[id]` | PUT | owner / admin | `user:update` | 含 `tenantRole`（admin↔member）时亦须满足治理规则；姓名、邮箱、密码、状态仅在账号由本组织创建、从未接受邀请或被移出组织、且不是 owner / 平台管理员时可改，其余账号仅本人可改（`GET /api/users` 以 `identityEditable` 标出），否则 403 `code: forbidden_shared_identity`；对方持有控制台角色或有待确认的组织移交时只有 owner 可改，否则 403 `code: forbidden_console_identity` |
| `/api/users/[id]` | DELETE | owner / admin；不可删 owner | `user:delete` | |
| `/api/roles` | GET | — | `role:read` | |
| `/api/roles` | POST | 控制台角色仅 owner | `role:create` | 必须指定 `applicationId` 和 `code` |
| `/api/roles/[id]` | GET | — | `role:read` | |
| `/api/roles/[id]` | PUT | 控制台角色仅 owner | `role:update` | 应用和编码创建后固定 |
| `/api/roles/[id]` | DELETE | 控制台角色仅 owner | `role:delete` | 内置管理员角色不能删除 |
| `/api/role-changes` | GET | — | `role:read` | 授权记录，可按 `applicationId` 筛选 |
| `/api/permissions` | GET | — | `perm:read` | |
| `/api/permissions` | POST | 控制台应用只读 | `perm:create` | |
| `/api/permissions/[id]` | GET | — | `perm:read` | |
| `/api/permissions/[id]` | PUT | 控制台应用只读 | `perm:update` | |
| `/api/permissions/[id]` | DELETE | 控制台应用只读 | `perm:delete` | |
| `/api/applications` | GET | — | `application:read` | |
| `/api/applications` | POST | — | `application:create` | |
| `/api/applications/[id]` | GET | — | `application:read` | |
| `/api/applications/[id]` | PUT | — | `application:update` | |
| `/api/applications/[id]` | DELETE | — | `application:delete` | |
| `/api/features` | GET | — | `feature:read` | 指应用下 **Feature** 实体（功能模块） |
| `/api/features` | POST | 控制台应用只读 | `feature:create` | |
| `/api/features/[id]` | GET | — | `feature:read` | |
| `/api/features/[id]` | PUT | 控制台应用只读 | `feature:update` | |
| `/api/features/[id]` | DELETE | 控制台应用只读 | `feature:delete` | |
| `/api/applications/[id]/oauth` | GET | — | `oauth_client:read` | 响应含密钥相关字段，敏感 |
| `/api/applications/[id]/oauth` | POST | — | `oauth_client:write` | |
| `/api/applications/[id]/oauth` | PUT | — | `oauth_client:write` | |
| `/api/applications/[id]/oauth` | DELETE | — | `oauth_client:write` | |
| `/api/applications/[id]/assignments` | GET | — | `role:read` | 单独分配过角色的人；组织外账号的邮箱只显示一部分 |
| `/api/applications/[id]/assignments` | POST | owner / admin | `user:update` | 按邮箱加角色，已有的保留；可带 `expiresAt`，对已有角色只延长不缩短；控制台角色仅 owner，且只能给成员 |
| `/api/applications/[id]/assignments/[userId]` | PUT | owner / admin | `user:update` | 改为给定的角色，空列表表示全部收回；`expiresAt` 用于全部所给角色，省略时已有的不变；带 `previousRoleIds` 时，角色已被别人改动或已到期则返回 409 `roles_changed` |
| `/api/applications/[id]/permission-holders` | GET | — | `role:read` | 谁有某个权限（`permissionId`）、通过哪个角色；组织外账号的邮箱只显示一部分 |
| `/api/applications/[id]/manifest` | POST / PUT | owner / admin | `feature`、`permission`、`role` 的 `create` 与 `update` | 预览 / 导入权限清单，见 `docs/permission-manifest.md`；控制台应用不可用 |
| `/api/users/[id]/access` | GET | — | `user:read` 与 `role:read` | 成员在各应用的角色、权限及来源 |
| `/api/system-config` | GET | — | `system_config:read` | |
| `/api/system-config` | PUT | 平台管理员 | `system_config:update` | 配置对整个部署生效 |

### 未纳入本矩阵的租户相关路由（刻意）

- **`/api/profile*`**、**`/api/tenants`**（租户列表/自助创建）：个人账户或创建租户流程，不按上表 permission 守卫。
- **`/api/platform/*`**：平台跨租户路由（见上文 **平台跨租户 API**）；由 `requirePlatformAdmin` 守卫，**不**走租户内 `Permission.code` 校验。
- **OAuth 协议端点**（`/api/oauth/consent`、`/oauth/*` 等）：授权流程，不使用上表。

### 控制台权限与业务权限

控制台鉴权只认组织内编码为 `rbac-admin` 的「控制台应用」名下的权限码。业务应用可以自由使用 `user:read` 之类的编码，不会因此获得控制台权限；业务应用通过 `permissions` scope 读取自己的权限。组织内没有控制台应用时沿用旧规则（匹配任意应用）。

新建组织会自动创建控制台应用、权限目录和「超级管理员」角色并授予 owner，其中不含 `system_config:*`。

### 角色与授权规则

规则集中在 `src/lib/role-policy.ts`，检查和写入在同一个事务内完成。拒绝时返回 `{ "error": 中文说明, "code": 稳定编码 }`。

- **角色只属于一个应用**，只能包含该应用的权限。同一应用可以给一个人多个角色，权限取合集；不同应用可以有同名角色。
- **角色名可改，编码（`Role.code`）和所属应用创建后固定。** 下游按 `role_codes` 判断角色。
- **权限码在应用内唯一**，已被角色使用后不能改；功能和权限不能移到其他应用。
- **控制台角色只有 owner 能创建、修改、删除、分配和收回。** 组织管理员只管理业务应用的角色。管理员移出成员时，对方的控制台角色随成员关系一起收回。
- **控制台应用的功能和权限只读**，由系统维护。
- **owner 始终持有内置管理员角色**（控制台应用中编码为 `admin` 的角色，可以改名）。移交组织时，新 owner 自动获得它；原 owner 的角色不变，由新 owner 决定是否收回。迁移 014 为当时没有该角色的现任 owner 补上。
- 不是 owner / admin 的成员即使有 `role:update`，也只能往角色里加入自己在该应用已有的权限。
- **每个应用最多一个默认角色**（`Role.isDefault`）。在本应用没有单独分配角色的人按它计算，查询时得出，不写入 `UserRole`；分配过任意角色后不再叠加。它对所有能登录的人生效，因此只有 owner / admin 能指定它或给它增加权限，控制台应用不能设置。
- **角色可以分配给组织外的人**，仅限业务应用。按完整邮箱查找，对方须已验证邮箱、未停用、且不由其他组织管理。找不到时统一返回 `account_not_found`，不说明原因，失败次数过多会限流。
- **角色可以设到期时间**（`UserRole.expiresAt`，UTC，空为长期）。到期后所有查询立即不再计入，对方改按默认角色计算；登录范围为 `role_assigned` 时不能再登录。记录由每日任务 `/api/cron/logout-notices` 或下一次授权变更清理，授权记录中的操作者为“系统”，时间为到期时间。owner 的内置管理员角色不能设期限。新增读取 `UserRole` 来授予访问的查询时，必须加上 `src/lib/role-expiry.ts` 的条件。
- **应用可以用权限清单声明权限**（`docs/permission-manifest.md`）。清单不再包含的权限停用（`Permission.disabledAt`）：角色里仍保留，但不再返回给应用，也不能再加入角色。后台改过的内容不会被清单覆盖。
- 升级前没有任何权限的旧角色无法判断归属，`applicationId` 为空，选定应用后才能分配。

每次分配、收回以及角色的新建、修改和删除都写入 `RoleChangeLog`，与变更同时成功或失败。随应用、功能或权限删除而发生的变化也会记录；本人注销账号不逐条记录。

## 占位（模块已有，路由待接）

| 能力 | 说明 |
|------|------|
| 删除租户 | `canDeleteTenant`（仅 owner）；删除租户 API 若新增应同时考虑治理与 RBAC |

## 升级与种子

第二波新增 permission 码已写入 **`scripts/seed.mjs`**；默认租户 **`超级管理员`** 角色绑定 **全部** permission，`owner` 用户绑定该角色，避免升级后无法操作后台。**存量库**请在合并代码后执行一次 `pnpm run seed`（幂等 upsert）或编写等价增量 SQL 写入新 `Permission` / `RolePermission` 行。

## 相关代码

- Permission 常量：`src/lib/permission-codes.ts`
- RBAC 查询：`userHasPermission` / `listTenantPermissionCodesForUser`（`src/lib/data-access.ts`）
- 路由守卫：`guardTenantRbac`（`src/lib/rbac-server.ts`）
- JWT/Session 注入与切租刷新：`resolveJwtTenantClaims`、`applyTenantSwitch`（`src/lib/auth-token-mutations.ts`、`src/auth.ts`）
- 开关：`enforceTenantRbac`（`src/lib/rbac-env.ts`）
- 审计清单：`src/lib/tenant-route-permissions.ts`
- 平台管理员 API 门闸：`checkPlatformAdminApiAccess`（`src/lib/platform-admin-gate.ts`）
- 租户生命周期 PATCH body：`parseTenantLifecyclePatchBody`（`src/lib/tenant-lifecycle-patch.ts`）
- 单测：`pnpm test`
