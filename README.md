# ProfileHub

**为多个应用提供统一账号、组织与访问权限管理。**

ProfileHub 是可自行部署的身份与权限管理平台。你可以集中维护用户、组织、角色和应用，并通过 OAuth 2.0 / OpenID Connect 授权码流程，让业务网站接入同一套账号体系。

[客户端接入](docs/oauth-better-auth.md) · [权限模型](docs/governance-matrix.md) · [界面规范](docs/ui-guidelines.md) · [后台布局](docs/console-patterns.md) · [Issues](https://github.com/lc-cn/ProfileHub/issues) · [Apache-2.0](LICENSE)

## 能做什么

| 能力 | 当前实现 |
| --- | --- |
| 账号与安全 | 邮箱注册与验证、GitHub 登录、邮箱密码、Passkey、TOTP 多因素认证及恢复流程 |
| 组织管理 | 多租户、成员邀请、owner/admin/member 治理角色、所有者移交、租户暂停与归档 |
| 业务权限 | 按应用和功能维护权限，给用户分配角色，检查租户内资源访问权限 |
| 应用接入 | 管理 OAuth 客户端、精确回调白名单、允许的 scope 和授权类型 |
| OAuth / OIDC | 授权码、PKCE S256、同意页、Discovery、RS256 ID Token、JWKS、UserInfo |
| Token 与退出 | Refresh Token 轮换与重放检测、刷新令牌吊销、Token 自省、RP 发起退出 |
| 管理界面 | 用户、角色、权限、应用和系统配置；中英文与主题切换 |

组织治理和业务 RBAC 分别管理“谁能管理组织”与“谁能访问业务资源”。具体规则见 [权限矩阵](docs/governance-matrix.md)。

## 与 AccessHub 一起使用

[AccessHub](https://github.com/lc-cn/AccessHub) 管理 API 服务、调用凭据、配额与订阅权益；ProfileHub 提供身份和组织管理。两者可以独立部署，也可以通过 OIDC 连接：

```text
用户 → ProfileHub 登录并同意授权 → AccessHub 建立本地会话 → 访问 API 服务
```

OIDC 接入传递用户身份，不会自动同步两个系统的业务角色、订阅或 API 权限。其他支持相应 OAuth/OIDC 流程的应用也可以接入，Better Auth 的配置示例见 [接入指南](docs/oauth-better-auth.md)。

## 本地开发

准备 Node.js 24、pnpm，以及一个独立的 LibSQL 数据库（例如 Turso）。当前数据库适配要求 `libsql://` 地址，不直接支持 `file:` 本地 SQLite。

```bash
git clone https://github.com/lc-cn/ProfileHub.git
cd ProfileHub
pnpm install
```

在根目录创建 `.env.local`，填入自己的配置：

```dotenv
DATABASE_URL=libsql://your-database.example
DATABASE_AUTH_TOKEN=your-database-token
NEXTAUTH_URL=http://localhost:3000
NEXTAUTH_SECRET=replace-with-a-random-secret
SECRETS_ENCRYPTION_KEY=replace-with-64-hex-characters
RATE_LIMIT_PEPPER=replace-with-another-64-hex-characters
```

`NEXTAUTH_SECRET` 使用独立的强随机值；后两个变量各使用 32 字节随机数据的十六进制表示。不要使用同一个值，也不要提交环境文件。

### 注册与登录方式

以下变量都是可选的。没有配置时对应入口自动隐藏，其他登录方式不受影响：

| 变量 | 作用 |
| --- | --- |
| `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`SMTP_FROM` | 发送注册、邮箱验证、重设密码和两步验证恢复邮件。`SMTP_HOST` 与 `SMTP_FROM` 必填；端口用 `587`（默认）或 `465`，Vercel 不允许连接 `25`。连接必须支持 TLS。`SMTP_HOST` 为 `smtp.resend.com` 时改走 Resend 的 HTTPS 接口，`SMTP_PASS` 填 API key；Cloudflare Workers 上只支持这种方式 |
| `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` | GitHub 登录。在 GitHub 新建 OAuth App，回调地址填 `<NEXTAUTH_URL>/api/auth/github/callback` |
| `REGISTRATION_OPEN` | 设为 `false` 关闭自助注册，包括 GitHub 首次登录建账号；已有账号照常登录。默认开放 |
| `ALLOW_SELF_SERVICE_TENANT_CREATE` | 设为 `true` 允许任何人新建组织，设为 `false` 全部禁止。默认只有平台管理员可以 |

### 停用账号

平台管理员在“平台总览”的“账号”中停用任意账号；组织管理员可以停用由本组织创建并管理的账号。停用后对方不能登录任何已接入的应用，填写了“停用通知地址”的应用会立即收到通知。没有送达的通知由后续请求顺带重试，定时任务（`/api/cron/logout-notices`）兜底：Vercel 每天一次，Cloudflare 每 5 分钟一次。希望重试更及时，可以用外部定时器更频繁地访问这个地址，它不需要鉴权。

### 自助注册说明

自助注册的账号不属于任何组织，也没有控制台权限，但可以登录准入策略为“任何人”（`anyone`，默认值）的应用。只对组织成员开放的应用请改为 `tenant_members`；只对单独分配过角色的人开放时改为 `role_assigned`，默认角色和组织成员身份都不算。

GitHub 邮箱与已有账号相同时不会自动合并，需要先用原来的方式登录，再到“我的账号”的“安全”中绑定。

为 OIDC 生成 RSA 签名密钥，再初始化**空的开发数据库**：

```bash
pnpm run oauth:generate-key
pnpm run db:apply-sql
pnpm run seed
pnpm dev
```

打开 <http://localhost:3000>。密钥脚本生成 3072 位 RSA 私钥并写入 `.env.local`，已有私钥时不会覆盖。生产环境应单独生成密钥，详见 [RSA 配置](docs/oauth-better-auth.md#生成与配置-rsa-私钥)。

种子数据包含管理员 `admin@example.com` / `admin123`，以及使用公开演示密钥的 OAuth 客户端 `rbac_demo_client`。这些数据仅用于开发；对外开放前必须修改管理员密码并删除或重新配置演示客户端。

已有数据库请先阅读 [迁移说明](sql/migrations/README.md)。建表脚本对部分旧版 OAuth 客户端表存在重建逻辑，不能当作无损升级命令直接运行。

## 部署

可构建后以 Node.js 运行，也可部署到 Vercel 或 [Cloudflare Workers](docs/cloudflare-deployment.md)。数据库使用独立的 LibSQL 服务。

```bash
pnpm build
pnpm start
```

部署时配置自己的 HTTPS 站点地址、数据库连接、会话密钥、敏感字段加密密钥及限流 pepper。OIDC 还需要 `OAUTH_RSA_PRIVATE_KEY_B64` 或 `OAUTH_RSA_PRIVATE_KEY_PEM`；Issuer 默认使用 `NEXTAUTH_URL`，需要不同地址时配置 `OAUTH_ISSUER_URL`。

在管理界面为业务应用登记客户端与完整回调地址。业务网站只持有自己的客户端凭据，通过 JWKS 获取公钥，不持有 ProfileHub 的 RSA 私钥。

监控可探测 `/api/health`：数据库结构、签名密钥和限流 pepper 都可用时返回 200，否则返回 503。

### 部署清单

**自动完成（Vercel）**：合并到 `main` 后，生产部署会先构建，再运行 `pnpm run db:deploy`，全部成功才切换到新版本。它会：

- 执行 `sql/migrations/` 中 010 及以后、尚未执行的迁移，并记录在 `SchemaMigration` 表；空数据库则直接按 `schema.sql` 建表。
- 为没有控制台权限的旧组织补齐权限，并授予其负责人。

重复部署会跳过已完成的步骤，预览部署不改动数据库。`DATABASE_URL` 与 `DATABASE_AUTH_TOKEN` 须在 Vercel 的生产环境中可用于构建。其他部署方式请在启动新版本前运行 `pnpm run db:deploy`。

**部署后检查**：

- [ ] 打开 `/api/health`，确认返回 200。`RATE_LIMIT_PEPPER` 缺失或格式不对时登录限流不会生效，该接口会返回 503。
- [ ] 如果部署日志提示有暂停或归档的组织没有平台锁，由平台管理员按下文补锁。

**首次升级到迁移 010 时的注意事项**

**不要直接回滚到迁移 010 之前的版本。** 部署已为旧组织的负责人补齐控制台权限，而旧版本缺少本次加入的权限和账号保护。出现问题请向前修复；必须回滚时，先撤掉这次补上的授权（旧组织的“超级管理员”角色分配）。

**回滚到迁移 015 之前的版本前，先处理登录范围为 `role_assigned` 的应用。** 旧版本不认识这个取值，会当作 `anyone` 对所有人开放。请先改为 `tenant_members` 或停用应用。

**回滚到迁移 016 之前的版本前，先收回有到期时间的角色。** 旧版本不认识到期时间，会当作长期有效。

**被移出组织的人登录不了时。** 组织管理员设的密码会在移出时作废，本人用邮箱重设即可。如果账号上的邮箱收不到邮件，又没有其他登录方式，界面上没有办法恢复，需要核实身份后在数据库里改正该账号的邮箱，再由本人重设。没有配置发信时不会作废密码。

**回滚到迁移 020 之前的版本时注意通行密钥。** 旧版本登录时不检查指纹或 PIN，也不会在移出组织时作废管理员设的密码。

**回滚到迁移 018 之前的版本时注意两步验证。** 旧版本不认识“通过邮件重设的密码”，会允许用它立即申请关闭两步验证，不经过 72 小时等待。

**回滚到迁移 017 之前的版本前，先删除已停用的权限，或确认仍可使用。** 旧版本不认识停用状态，会重新把它们返回给应用。

迁移前已被平台暂停或归档的组织没有平台锁，owner 仍可自行解除。请由平台管理员查出这些组织，确认后逐个补锁：

```sql
SELECT "id", "name", "suspendedAt", "archivedAt" FROM "Tenant"
WHERE ("suspendedAt" IS NOT NULL OR "archivedAt" IS NOT NULL) AND "platformLockedAt" IS NULL;

UPDATE "Tenant" SET "platformLockedAt" = CURRENT_TIMESTAMP WHERE "id" = '<确认由平台处置的组织 id>';
```

升级前已有的账号默认由本人管理，组织管理员不能替他们改邮箱、密码或停用账号。若某个账号确实由组织创建并管理，请由平台管理员确认后逐个补写归属，不要批量回填，因为其中可能有通过邀请加入的人：

```sql
UPDATE "User" SET "managedByTenantId" = '<组织 id>' WHERE "id" = '<确认归该组织管理的用户 id>';
```

所有组织都补齐控制台权限后，应在后续版本移除“组织没有控制台应用时沿用旧权限规则”的兼容逻辑（`CONSOLE_PERMISSION_SCOPE`）。

没有配置 SMTP 时，MFA 恢复链接既不发送，默认也不写入日志，丢失第二因子的用户无法自助恢复；请提醒用户保存备份码。

部署后可通过 `/docs` 和 `/docs/oauth2` 查看无需登录的接入文档。

## 协议范围

- 支持机密客户端，以及强制使用 PKCE S256 的公开客户端。
- OIDC 必须配置 RSA，缺失或无效时不会降级为未验证的身份流程。
- 吊销针对 Refresh Token；已签发的 JWT Access Token 不支持即时吊销。
- RP 发起退出会清理本应用与 IdP 的对应会话流程，不提供所有业务网站的全局单点退出。
- RSA 签名密钥支持新旧公钥并存，可手动平滑更换；不会自动轮换。
- 尚未实现动态客户端注册、`client_credentials`、设备授权、`private_key_jwt` 或 SAML，也不宣称通过 OIDC 一致性认证。

完整行为、兼容性验证及限制见 [OAuth / Better Auth 文档](docs/oauth-better-auth.md)。

## 开发与贡献

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 启动开发服务器 |
| `pnpm build` | 生产构建 |
| `pnpm typecheck` | TypeScript 检查 |
| `pnpm lint` | ESLint 检查 |
| `pnpm test` | 单元与协议测试 |
| `pnpm test:oauth` | OAuth 服务端测试 |
| `pnpm build:worker` | 构建 Cloudflare Workers 版本 |
| `pnpm test:worker` | 在 Workers 运行环境里测试上一步的产物 |
| `pnpm db:deploy` | 执行未完成的迁移并补齐控制台权限（部署时自动运行） |
| `pnpm tenants:bootstrap` | 为已有组织补齐控制台权限（默认仅预览） |

核心代码位于 `src/lib/oauth2/`（协议）、`src/lib/data-access.ts`（数据访问）和 `src/app/`（页面与接口）；数据库结构与增量迁移位于 `sql/`。

欢迎通过 Issue 描述问题与使用场景，通过 Pull Request 提交改进。涉及认证、权限和数据迁移的修改，请附复现步骤、测试和兼容性说明。请勿在公开 Issue 中提交密码、私钥、Token 或用户数据。

## 许可证

Copyright 2026 ProfileHub contributors.

本项目采用 [Apache License 2.0](LICENSE)。第三方依赖遵循各自的许可证。
