-- OAuth 客户端：登录准入策略，以及更换 client_secret 时旧密钥的过渡期
-- accessPolicy 取值 anyone（默认，与升级前行为一致）或 tenant_members

ALTER TABLE "OAuth2Client" ADD COLUMN "accessPolicy" TEXT NOT NULL DEFAULT 'anyone';
ALTER TABLE "OAuth2Client" ADD COLUMN "previousClientSecretHash" TEXT;
ALTER TABLE "OAuth2Client" ADD COLUMN "previousClientSecretExpiresAt" TEXT;

-- 平台管理员暂停或归档组织时置位，组织 owner 不能自行解除
ALTER TABLE "Tenant" ADD COLUMN "platformLockedAt" DATETIME;

-- 账号由哪个组织创建并管理：只有该组织的管理员能改其姓名、邮箱、密码和状态
-- 为空表示账号由本人管理。存量账号保持为空，确认归属后由平台管理员补写，步骤见根目录 README
ALTER TABLE "User" ADD COLUMN "managedByTenantId" TEXT;
