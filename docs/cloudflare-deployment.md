# 部署到 Cloudflare Workers

ProfileHub 用 [vinext](https://github.com/cloudflare/vinext) 构建成一个 Worker，与 AccessHub 相同。数据库仍是原来的 LibSQL（Turso），不需要搬数据。同一份代码仍可用 `next build` 部署到 Node.js 或 Vercel。

## 与 Vercel 版本的差别

| 项目 | Vercel | Cloudflare |
| --- | --- | --- |
| 构建 | `next build` | `pnpm build:worker` |
| 数据库迁移 | 构建命令里运行 | 部署命令里运行，失败则不发布 |
| 发信 | 任意 SMTP，Resend 走 HTTPS | 只支持 Resend |
| 定时任务 | 每天一次 | 每 5 分钟一次 |
| 来源 IP | `X-Forwarded-For` | `CF-Connecting-IP`，客户端自带的 `X-Forwarded-*` 一律丢弃（`worker/request.ts`） |

**套餐**：免费版每次请求只有 10 毫秒 CPU 时间，校验一次密码（bcrypt）约需 60 到 90 毫秒，超限会返回 1102 错误，因此需要 Workers 付费版。费用按账户收取，同一账户的其他 Worker 共用。

## 首次部署

两边连接同一个数据库、使用同一组密钥，因此可以同时运行，切换前后会话都有效。

1. **复制密钥**。Vercel 的 Secret（原 Sensitive）类型变量导不出来，`vercel env pull` 只会写入占位文字 `[SENSITIVE]`，只有构建和运行时能读到真实的值。因此由 Vercel 的生产构建直接写入 Cloudflare：

   1. 在 Cloudflare 用“编辑 Cloudflare Workers”模板创建一个 API 令牌，只选这一个账户，有效期设为一天。
   2. 在 Vercel 项目的**生产**环境变量里添加 `CLOUDFLARE_API_TOKEN`（Secret 类型）和 `CLOUDFLARE_ACCOUNT_ID`。
   3. 重新部署 `main` 的最新生产部署。构建日志末尾出现“密钥已复制到 Cloudflare”即成功，日志只有变量名。复制失败不影响 Vercel 部署。
   4. 删除 Vercel 上的 `CLOUDFLARE_API_TOKEN`，并在 Cloudflare 撤销这个令牌。

   不要重新生成密钥：换掉 `NEXTAUTH_SECRET`、`OAUTH_JWT_SECRET` 会让所有人重新登录，换掉 `SECRETS_ENCRYPTION_KEY` 会让已开启的验证器动态码全部失效，两边 `RATE_LIMIT_PEPPER` 不同会各自计算限流次数。

   之后在 Vercel 修改了变量，需要同样再复制一次。

2. **连接仓库**。在 Cloudflare 的 Workers 里打开 `profilehub`，Settings → Builds 连接本仓库：

   | 设置 | 值 |
   | --- | --- |
   | 生产分支 | `main` |
   | 非生产分支构建 | 关闭 |
   | 构建命令 | `pnpm run build:worker` |
   | 部署命令 | `pnpm run deploy:worker` |
   | 构建变量（加密） | `DATABASE_URL`、`DATABASE_AUTH_TOKEN`，供数据库迁移使用。读不回 `DATABASE_AUTH_TOKEN` 时，在 Turso 新建一个，旧的不要撤销 |

   pnpm 和 Node.js 的版本由 `package.json` 的 `packageManager` 和 `.node-version` 决定，不用另设变量。

   运行时密钥和构建变量是两处不同的设置，构建时读不到运行时密钥。

3. **在 workers.dev 地址上检查**：`/api/health` 返回 200；`/.well-known/openid-configuration` 的 `issuer` 仍是正式域名，`/.well-known/jwks.json` 与线上完全相同。登录、GitHub 和通行密钥绑定正式域名，在这个地址上不能完整测试。

## 切换域名

`wrangler.jsonc` 里的路由只对开启了代理的 DNS 记录生效。域名记录现在是“仅 DNS”，所以部署本身不影响线上。

1. 确认 workers.dev 上的检查都通过，并且 Vercel 与 Cloudflare 部署的是同一个提交。
2. 在 Cloudflare 的 DNS 页面，把 `profile` 这条 CNAME 记录从“仅 DNS”改为“已代理”。**不要删除或修改它的目标。** 原 TTL 为 5 分钟，之后全部流量进入 Worker。
3. 检查：
   - `/api/health` 返回 200，响应头 `server` 为 `cloudflare`。
   - 切换前已登录的浏览器仍是登录状态。
   - 密码、GitHub、通行密钥各登录一次。
   - 从每个下游应用登录一次。
   - 发一封重设密码邮件。
   - 停用再恢复一个测试账号，确认下游收到通知。

**回退**：把同一条记录改回“仅 DNS”，5 分钟内回到 Vercel。会话和数据不受影响。

## 切换之后

- `workers_dev` 改为 `false`，避免绕过正式域名的防火墙规则。
- 同一域名（zone）下的其他 Worker 不能用普通 `fetch` 访问路由上的 Worker，除非开启 `global_fetch_strictly_public`；推荐用 Service Binding。AccessHub 目前经 `PROFILEHUB_EGRESS` 直接访问 Vercel，**停掉 Vercel 之前必须先把这个绑定改为指向 `profilehub`**，否则 AccessHub 无法登录。
- 稳定运行一段时间后，再停掉 Vercel 上的项目，并删除 `vercel.json`。

## 本地验证

```bash
pnpm build:worker
pnpm test:worker
```

第二条命令在 Cloudflare 的运行环境（workerd）里启动构建产物，配合临时数据库走完登录和 OIDC 流程。升级 `vinext`、`next` 或 `next-auth` 后必须通过。
