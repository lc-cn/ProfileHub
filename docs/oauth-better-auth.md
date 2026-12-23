# Better Auth 接入与 OAuth Server 行为

本项目以 NextAuth 维护登录会话，自建 OAuth/OIDC Server 对外提供身份。业务网站可通过 Better Auth 的 Generic OAuth 插件接入，无需替换本项目的认证框架。

## 部署与升级

- 配置 `OAUTH_ISSUER_URL`（或 `NEXTAUTH_URL`）为 IdP 的外部根地址，生产使用 HTTPS。
- OIDC 现在必须配置至少 2048 位的 RSA PKCS8 私钥，变量为 `OAUTH_RSA_PRIVATE_KEY_PEM`，或 PEM 的 Base64 编码 `OAUTH_RSA_PRIVATE_KEY_B64`。B64 优先。配置错误会失败，不静默降级。私钥应在部署环境的 Secret 管理中保存。
- 配置强随机 `NEXTAUTH_SECRET`，用于控制台会话及短期登出回调票据。所有实例保持一致。
- 此次不增加数据库表；复用现有 `OAuth2RefreshToken.replacedById`。旧库须已应用 migration 003 或当前 schema。
- 原 HS256 ID Token 不再继续签发，也不能作为新的 logout hint。升级后客户端应重新登录。
- 签名密钥可以平滑更换，步骤见 [更换签名密钥](#更换签名密钥)。

在控制台的应用配置中创建机密客户端，登记业务网站的完整回调地址：

`https://app.example.com/api/auth/callback/profilehub`

允许 `openid profile email`，需要刷新时再允许 `offline_access` 并启用 refresh_token grant。登记所需登出回调，例如 `https://app.example.com/login`。

## 生成与配置 RSA 私钥

在 ProfileHub 根目录运行：

```bash
pnpm run oauth:generate-key
```

命令生成 **3072 位 RSA、PKCS8 PEM**，转成单行 Base64 后写入 `.env.local` 的 `OAUTH_RSA_PRIVATE_KEY_B64`，文件权限设为 `600`。已有 RSA 私钥时拒绝覆盖；不会输出私钥。`.env.local` 已被 Git 忽略。也可指定另一个受保护的环境文件：

```bash
node scripts/generate-oauth-key.mjs /private/tmp/idp-keys.env
```

生成使用 Node.js 的 [generateKeyPairSync](https://nodejs.org/api/crypto.html#cryptogeneratekeypairsynctype-options)。Base64 仅用于方便环境变量配置，不是加密。

- **本地**：Next.js 启动时读取 `.env.local`，修改后重启 IdP。
- **部署**：将该文件中 `OAUTH_RSA_PRIVATE_KEY_B64=` 后的整行值复制到 IdP 部署项目的同名服务端环境变量，再重新部署。不要带变量名前缀或额外引号。生产环境应单独生成并保存一把密钥，不复用测试密钥。
- **客户端 l2cl**：不配置 RSA 私钥，也不需要手动复制公钥。它从 Discovery 的 `jwks_uri` 自动获取公钥进行验签。
- **两个 Secret 不同**：`NEXTAUTH_SECRET` 保护 IdP 会话；`PROFILEHUB_CLIENT_SECRET` 是控制台给 l2cl 注册的客户端密钥；二者均不是 RSA 私钥。

启动 IdP 后验证以下公开端点：

```bash
curl --fail http://localhost:3000/.well-known/openid-configuration
curl --fail http://localhost:3000/.well-known/jwks.json
```

第一项应包含 `jwks_uri` 和 RS256，第二项应包含 RSA 公钥的 `n`、`e`、`kid`；不会包含私钥参数 `d`。

### 更换签名密钥

JWKS 响应允许缓存 1 小时，因此先发布新公钥，再切换签名：

1. 生成新密钥到单独文件：`node scripts/generate-oauth-key.mjs /private/tmp/idp-keys-new.env`。
2. 保持当前私钥不变，设置 `OAUTH_RSA_EXTRA_KEYS=[{"kid":"oauth-rsa-2","key":"<新密钥的 Base64>"}]` 并部署，等待 1 小时以上，让下游缓存到新公钥。`key` 可以只放公钥。
3. 把 `OAUTH_RSA_PRIVATE_KEY_B64` 换成新私钥，设置 `OAUTH_RSA_KID=oauth-rsa-2`，并把 `OAUTH_RSA_EXTRA_KEYS` 改为旧密钥（`kid` 用 `oauth-rsa-1`），再部署。
4. 等最长的访问令牌有效期过去（上限 24 小时）后，删除 `OAUTH_RSA_EXTRA_KEYS`。

新旧密钥使用相同 `kid` 时服务会报错，避免下游用错公钥。JWKS 只发布公钥。下游应按 `kid` 从 JWKS 取公钥，不要写死。

## 接入多个项目

每个项目建一个应用和一个独立客户端，不要共用凭据。接入配置页提供以下选项：

| 选项 | 行为 |
| --- | --- |
| 谁可以登录 | 默认所有 ProfileHub 用户。设为“仅本组织成员”后，其他用户会看到原因并可以换账号，取消后回跳 `error=access_denied`；成员被移出后，下一次刷新返回 `invalid_grant`。设为“仅已分配角色的人”（`role_assigned`）后，只有在本应用单独分配过角色的人能登录，默认角色不算；收回全部角色或角色到期后，刷新、UserInfo 和自省立即失效。 |
| 启用 / 停用应用 | 停用后立即停止授权、换令牌和刷新，UserInfo 与自省也不再接受已签发的令牌。重新启用后，未过期的刷新令牌可继续使用。已签发的 JWT 若由下游自行验签，仍有效到过期。 |
| `permissions` scope | 可选。UserInfo 和自省返回 `permissions`（用户在**本应用**下的权限码）、`roles`（在本应用中的角色名）与 `role_codes`（对应的角色编码）。`roles` 也包含没有任何权限的角色。没有在本应用单独分配角色的人，按应用的默认角色返回；没有默认角色时三个数组都为空。应用的权限清单不再声明而被停用的权限不返回（见 `docs/permission-manifest.md`）。角色名可能被改，不能按 `roles` 授权，请用 `role_codes` 或 `permissions`；两个数组各自排序，不按位置对应。不写入 ID Token，重新读取 UserInfo 即得到最新值。 |
| 停用通知地址 | 可选。账号被停用或删除后立即通知应用，见[停用与删除账号的通知](#停用与删除账号的通知)。 |
| 更换 Secret | 可让旧 Secret 继续有效 24 小时或 7 天，便于不停机切换。Secret 已泄露时选择立即失效。 |

- 用 `(iss, sub)` 作为用户的唯一标识。`sub` 是稳定的 ProfileHub 用户 ID；用户被移出组织后账号保留，`sub` 不变。
- 邮箱只用于展示和联系，用户可以更换。自助注册和 GitHub 建立的账号邮箱已验证；组织管理员可以用任意邮箱创建账号，`email_verified` 为 false 时邮箱归属未经验证，**不得按邮箱匹配、合并已有账号或授予权限**。
- 回调地址须为 https，本机地址可用 http，原生应用可用 `com.example.app:/callback` 形式的私有协议；不支持通配符和 `#`。
- `OIDC_EXTRA_REDIRECT_URIS`、`OIDC_EXTRA_POST_LOGOUT_REDIRECT_URIS` 中的条目请写成 `client_id|uri`，只对该客户端生效。不带前缀的旧写法对所有客户端生效，接入多个项目时应避免使用。
- 浏览器内的公开客户端（PKCE）可以跨域访问 Discovery、JWKS、Token、UserInfo 和 Revoke 端点。
- 同一客户端从同一地址连续认证失败 30 次后，Token 等端点返回 429 和 `Retry-After`，最长 10 分钟。

### 接入链接

业务应用可以给管理员一个链接，省去逐项抄写。管理员登录 ProfileHub 后打开，创建应用和“接入参数”页会预先填好，核对后保存：

```text
<ProfileHub>/applications/new?client_name=示例&code=example&redirect_uri=https://app.example.com/auth/callback&post_logout_redirect_uri=https://app.example.com/&scope=openid profile email permissions
```

- 参数值需要 URL 编码。可用参数：`client_name`、`code`、`redirect_uri`（可重复）、`post_logout_redirect_uri`（可重复）、`backchannel_logout_uri`、`client_uri`、`logo_uri`、`policy_uri`、`tos_uri`、`scope`、`token_endpoint_auth_method=none`（没有后端的公开客户端）。其他参数忽略。
- 链接只预填，不会自动保存，也不能改动已有的接入配置。“谁可以登录”不能由链接指定。不要把 Secret 放进链接。

## 停用与删除账号的通知

账号在 ProfileHub 停用后，不能再登录任何应用：刷新令牌返回 `invalid_grant`，自省返回 `active: false`，UserInfo 拒绝已签发的令牌。应用自己的会话和 API Key 不受 ProfileHub 控制，需要接收通知来处理。

通知遵循 [OIDC Back-Channel Logout 1.0](https://openid.net/specs/openid-connect-backchannel-1_0.html)。在接入配置页填写“停用通知地址”，须为 https，且与某个回调 URI 同域名同端口。ProfileHub 向它发送 `POST`，正文为 `application/x-www-form-urlencoded`，只有一个字段 `logout_token`，不跟随跳转，5 秒超时。ProfileHub 不检查域名解析到的地址；自建部署若能访问内网，请在出站网络上限制。

`logout_token` 是 RS256 签名的 JWT，头部 `typ` 为 `logout+jwt`，公钥来自 JWKS：

| 声明 | 含义 |
| --- | --- |
| `iss`、`aud` | 与 ID Token 相同；`aud` 是你的 `client_id` |
| `sub` | 用户 ID。没有 `sid`，表示该用户的全部会话 |
| `iat`、`exp` | 本次签发和过期时间，有效期 2 分钟，每次重试重新签发 |
| `jti` | 事件标识，同一事件的所有重试相同 |
| `toe` | 停用或删除发生的时间（Unix 秒），重试时不变。所有通知都有 |
| `events` | 必含 `http://schemas.openid.net/event/backchannel-logout`。停用时另含 `https://schemas.openid.net/secevent/risc/event-type/account-disabled`，删除时另含 `https://schemas.openid.net/secevent/risc/event-type/account-purged` |

接收方的处理：

1. 校验签名、`typ`、`iss`、`aud`、`exp` 和 `events`；带 `nonce` 的一律拒绝。遇到未知的 `kid` 时重新读取一次 JWKS。
2. 结束该 `(iss, sub)` 在 `toe` 及之前建立的会话。停用和删除时，还要暂停该用户本人的长期凭据，例如 API Key。
3. 处理必须幂等，按 `jti` 去重。如果该用户已有 `iat` 晚于 `toe` 的登录，说明通知晚到，不要再暂停。
4. 成功返回 200 或 204。没有对应用户时也返回 200。令牌无效返回 400。其他状态都视为失败并重试。

恢复账号不发通知，尚未送达的停用通知会取消。用户重新登录，且 ID Token 的 `iat` 严格大于 `toe` 时，即可解除由停用造成的暂停；ProfileHub 保证恢复后签发的 `iat` 满足这一点。已删除的 `sub` 不会再次出现。

失败后约 10 秒、40 秒各重试一次，之后间隔依次不少于 5 分钟、30 分钟、2 小时、6 小时、12 小时，总时长 72 小时。这些重试由后续请求顺带触发，没有请求时由每日任务补发，所以实际间隔可能更长。请保留有限的会话时长作为兜底。

签名密钥轮换时，旧公钥在 JWKS 中保留到运维移除 `OAUTH_RSA_EXTRA_KEYS` 为止。登出令牌只有 2 分钟有效期，总是用当前密钥签名，不依赖旧公钥。

首次登录时间早于此功能上线的用户，也会通知到所有当时已有的应用，因此应用可能收到从未登录过的 `sub`。

## 与 lc-cn/AccessHub 联调

本机目录为 `/path/to/AccessHub`，已安装 Better Auth 1.7.4。新增 `lib/profilehub-oauth.ts`，只有三项 PROFILEHUB 环境变量完整配置后才注册 provider 并显示“使用 ProfileHub 登录”。GitHub / 爱发电保持原配置；账号仍禁止隐式合并，不会按同邮箱自动链接旧账号。

建议本地端口如下：

| 配置 | ProfileHub（IdP） | AccessHub（业务网站） |
| --- | --- | --- |
| 地址 | `http://localhost:3000` | `http://localhost:3001` |
| 启动 | `pnpm dev --port 3000` | `pnpm dev --port 3001` |
| 站点环境变量 | `NEXTAUTH_URL=http://localhost:3000`、`OAUTH_ISSUER_URL=http://localhost:3000` | `BETTER_AUTH_URL=http://localhost:3001` |

IdP 另需自己的测试 Turso 数据库连接和 `NEXTAUTH_SECRET`；本次生成脚本只配置 RSA，不自动选择数据库。不要把 l2cl 的 PostgreSQL 连接填给 IdP。

在 IdP 控制台给 l2cl 创建机密客户端：

- redirect URI：`http://localhost:3001/api/auth/callback/profilehub`
- post-logout redirect URI：`http://localhost:3001/login`
- scopes：`openid profile email offline_access`
- grants：authorization_code 和 refresh_token

把控制台产生的客户端凭据放入 l2cl 的 `.env.local`：

```dotenv
BETTER_AUTH_URL=http://localhost:3001
PROFILEHUB_ISSUER_URL=http://localhost:3000
PROFILEHUB_CLIENT_ID=控制台生成的client_id
PROFILEHUB_CLIENT_SECRET=控制台一次性展示的client_secret
```

先启动 IdP 并确认 Discovery 正常，再启动/重启 l2cl；Better Auth 在初始化时执行 Discovery。浏览器进入 l2cl `/login`，选择统一账号，完成 IdP 登录及同意后返回。退出登录会进入 IdP 确认页，然后返回 l2cl `/login`。

可重复执行隔离协议联调（在 ProfileHub 中）：

```bash
L2CL_PATH=/path/to/AccessHub pnpm run test:oauth
```

联调加载 l2cl 实际安装的 Better Auth 和 `lib/profilehub-oauth.ts` 配置，覆盖 Discovery → PKCE/nonce → 同意 → JWKS 验签 → 创建会话 → 刷新 → RP 登出。测试使用临时 LibSQL 和 Better Auth 内存适配器，HTTP fetch 转发到真实 IdP Route Handler；不连接外部服务，不使用两边生产数据库。该测试不覆盖浏览器渲染、网络代理、l2cl PostgreSQL hook 或实际部署 Cookie 行为。

Better Auth 1.7.4 的 `/refresh-token` 使用账号记录的 `accountId`，不是 `providerId`。联调已按安装版本验证。

## Better Auth 客户端示例

以下选项对照 Better Auth 当前 [Generic OAuth 官方文档](https://better-auth.com/docs/plugins/generic-oauth)。请在客户端锁定版本后验证其配置类型。

```ts
import { betterAuth } from 'better-auth'
import { genericOAuth } from 'better-auth/plugins'

export const auth = betterAuth({
  baseURL: 'https://app.example.com',
  // 保留业务网站自己的 database 等配置。
  plugins: [
    genericOAuth({
      config: [{
        providerId: 'profilehub',
        clientId: process.env.PROFILEHUB_CLIENT_ID!,
        clientSecret: process.env.PROFILEHUB_CLIENT_SECRET!,
        discoveryUrl: 'https://idp.example.com/.well-known/openid-configuration',
        requireIdTokenVerification: true,
        pkce: true,
        scopes: ['openid', 'profile', 'email', 'offline_access'],
        postLogoutRedirectURI: 'https://app.example.com/login',
      }],
    }),
  ],
})
```

不要将机密客户端 Secret 放进浏览器。公开客户端使用 PKCE S256 并省略 client_secret。ID Token 和 UserInfo 返回一致的 sub；email_verified 来自用户的真实 emailVerified 字段，不会因用户存在就标为已验证。

## 协议行为

- Discovery 宣告 RS256、JWKS、S256、query 响应模式，以及 basic/post/none 客户端认证。
- 授权成功和错误回跳包含 RFC 9207 `iss`；同意页 POST 通过 303 变为客户端 GET 回调。Consent POST 校验 Origin。
- 授权码只存哈希。客户端认证先于授权码消费；code、client、redirect URI、PKCE 全部匹配后，原子删除保证只能兑换一次。
- Refresh Token 轮换使用事务，旧值失效与新值入库同时成功。过期时间沿用首次签发时间；scope 只能缩减，不能扩大。
- 再次使用已轮换 Token 会吊销其后续刷新令牌。没有并发重试宽限窗口；客户端应串行刷新，收到 invalid_grant 后重新登录。
- `/oauth/revoke` 要求客户端身份且只处理该客户端的 Refresh Token 及后续轮换令牌。JWT Access Token 不支持即时吊销；显式 `token_type_hint=access_token` 返回 unsupported_token_type，已签发 Access Token 仍可使用到过期。
- `/oauth/introspect` 仅允许机密客户端检查自己的 Token；禁用用户的 Token 返回 inactive。
- `/oauth/logout` 支持 client_id 或已验证的 id_token_hint（允许过期的有效签名 ID Token），校验登记回调后进入 `/logout` 确认页（未登录时直接回跳）。同一浏览器登录了多个账号时，默认退出 id_token_hint 里的账号，因此建议带上它；用户也可以选择退出全部账号。清除会话后经本站签名票据回调再回到外站并返回 state；不传回调仍会登出。登出不吊销现有 OAuth Token，也不清除其他 RP 的本地会话。
- 授权端点先校验请求再引导登录。回调地址未登记、Client ID 不存在或参数不完整时，**不会跳转到请求里的地址**：浏览器进入 `/oauth/problem` 说明页，其他调用方得到 JSON 400。说明页只对能查看该应用接入参数的人显示已登记的地址和不同之处，改好后可从该页继续登录。
- 带 `prompt=create` 时直接打开注册页，邮箱验证或 GitHub 注册完成后回到原来的授权请求；注册没有开放时按普通登录处理。只有 Discovery 的 `prompt_values_supported` 含 `create` 时才应显示注册入口。邮件链接 30 分钟内有效，下游保存 `state` 的时间应更长。
- 当前账号不在允许登录的范围内时，先在同意页说明原因并允许换账号；用户取消后才以 `error=access_denied` 回跳。
- 用户同意后会记住应用和同意过的信息，再次登录同一应用时不经同意页，直接带着授权码回到应用。以下情况仍会询问：请求了没同意过的 scope；带 `prompt` 或 `max_age`；`login_hint` 指的不是当前账号；浏览器里登录了多个账号；当前账号不能登录该应用；公开客户端。用户可以在“我的账号 → 已授权应用”撤销，撤销会同时使该应用持有的 Refresh Token 和未兑换的授权码失效，已签发的 Access Token 仍可用到过期。应用提供“换个账号登录”时应带 `prompt=select_account`，否则可能直接回到原来的账号。
- prompt=none 始终返回 consent_required；非 query response_mode 明确拒绝。
- 同一浏览器可以同时登录多个 ProfileHub 账号。登录了多个账号时，每次授权都由用户在同意页确认或更换账号，`max_age`、`prompt=login` 按所选账号各自的登录时间判断。带 `prompt=select_account` 时，即使只登录了一个账号也会提供“使用其他账号”。下游不需要改动，但**不能假定同一浏览器两次授权得到相同的 `sub`**，绑定、重新验证身份时都要核对。
- 要求重新验证时，ProfileHub 先列出这个浏览器里已登录的账号，用户选一个，再只验证这个账号（通行密钥、密码、GitHub；开启两步验证的账号用通行密钥、动态码或备份码），不用重新填邮箱。带 `max_age` 时，时限内验证过的账号选中后直接通过；带 `prompt=login` 时每次都要验证。可带 `login_hint=<sub>`，让对应的账号排在最前并标明应用正在使用；它登录着但不是当前账号时，会先让用户选一次。`login_hint` 只影响显示，下游仍须核对 `sub`。
- 敏感操作前可要求用户重新登录：授权请求带 `prompt=login`，或用 `max_age=<秒>` 限制登录时长。ID Token 的 `auth_time` 是用户完成登录（含两步验证）或上述重新验证的 Unix 时间。**请求参数会经过用户的浏览器，可能被改动，下游必须自行校验**：ID Token 签名、`nonce`、`sub` 与当前用户一致，并且 `auth_time` 不早于发起请求的时间（或在 `max_age` 之内）；缺少 `auth_time` 时视为未通过。刷新令牌得到的 ID Token 不含 `auth_time`，不能用来证明重新登录。`auth_time` 只表示用户刚完成过登录，方式可能是密码、Passkey 或 GitHub，不代表重新输入过密码。

## 验证与边界

`pnpm run test:oauth` 使用临时本地 LibSQL 数据库，测试真实 Route Handler、RSA/JWKS 验签、nonce、公开/机密客户端、授权码并发消费、Refresh 轮换与重放、客户端隔离、Consent 回跳和登出票据。只有登录会话读取被替换为测试会话，不连接生产数据库。

测试使用 Node 24 的模块解析钩子及实验性模块 mock。`pnpm test` 包含 OAuth 测试及原有测试。

这不是完整 OAuth Provider 产品对等实现。尚未实现 client_credentials、动态客户端注册、resource audience、private_key_jwt，以及 JWT 即时吊销。已完成下述生产 HTTP 链路验收；浏览器目前仅确认登录入口渲染，尚未完成完整浏览器点击式 E2E。本地及生产冒烟测试不等于 OIDC 认证或远程 Turso 并发压力验收。

## 生产部署记录（2026-09-17）

- IdP：`https://auth.liucl.cn`，Vercel 项目 `liucl/rbac-template`。
- RP：`https://l2cl.link`，Cloudflare Worker `accesshub`。
- Client ID：`l2cl-production`。
- Callback：`https://l2cl.link/api/auth/callback/rbac`。
- Logout callback：`https://l2cl.link/login`。
- 生产 RSA 单独生成，保存在 Vercel 的生产 Secret `OAUTH_RSA_PRIVATE_KEY_B64`；本机恢复副本是 Git 忽略的 `.env.oauth-production.local`（600 权限）。不要用开发 `.env.local` 的 RSA 替换它。
- 客户端配置在 Cloudflare 运行时 Secret：`RBAC_ISSUER_URL`、`RBAC_CLIENT_ID`、`RBAC_CLIENT_SECRET`，没有写入 l2cl 的本地数据库配置。
- 发布前 IdP 回滚版本：`https://rbac-template-ck6ga19in-liucl.vercel.app`；RP 回滚版本：`261a86d4-fd6d-4e98-8323-83fd49e4c806`。新增 RBAC Secret 不被旧版代码使用；回滚应用不要删除现有数据库数据或重置会话密钥。

### 发布和实测结果

- IdP 发布：`rbac-template-a92qy1azl-liucl.vercel.app`，已绑定 `auth.liucl.cn`。
- RP 发布：Worker `accesshub`，版本 `e3a2677f-94ba-47a0-a783-cb782571d973`。
- 生产发现并修复：Better Auth 在创建实例时执行 Discovery；Cloudflare Workers 不允许模块全局初始化期间发起网络请求。l2cl 改为首次请求时创建并缓存 Auth 实例，避免 Provider 被初始化失败永久跳过。保留 `requireIdTokenVerification: true`。
- 真实 HTTPS 请求验证：IdP 凭据登录、Discovery/JWKS、PKCE/nonce、同意页及 303 回调、Better Auth 建号/会话、PostgreSQL 建号 hook/默认 API Key、Refresh 轮换、UserInfo、RP 退出、IdP 确认退出及带 state 的返回，全部通过。
- 使用独立 Cookie 容器和专用非管理员测试账号，没有操作已有浏览器账号。浏览器确认“使用统一账号登录”入口可见；上述完整链路由 HTTP 脚本执行。
- 测试后已禁用 IdP 测试账号、销毁测试密码、撤销其刷新令牌，删除 RP 测试账号及其 Account/Session/API Key。正式客户端及生产密钥保留。
