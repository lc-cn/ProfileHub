-- OAuth 客户端：登录准入策略，以及更换 client_secret 时旧密钥的过渡期
-- accessPolicy 取值 anyone（默认，与升级前行为一致）或 tenant_members

ALTER TABLE "OAuth2Client" ADD COLUMN "accessPolicy" TEXT NOT NULL DEFAULT 'anyone';
ALTER TABLE "OAuth2Client" ADD COLUMN "previousClientSecretHash" TEXT;
ALTER TABLE "OAuth2Client" ADD COLUMN "previousClientSecretExpiresAt" TEXT;

-- 平台管理员暂停或归档组织时置位，组织 owner 不能自行解除
ALTER TABLE "Tenant" ADD COLUMN "platformLockedAt" DATETIME;
