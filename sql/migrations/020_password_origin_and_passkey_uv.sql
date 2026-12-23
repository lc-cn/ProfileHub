-- 当前密码由哪个组织的管理员设置；本人改过或重设过后清空。成员被移出该组织时，这样的密码作废
ALTER TABLE "User" ADD COLUMN "passwordSetByTenantId" TEXT;

-- 存量账号只处理能确定的：由组织创建，且密码从未改过
UPDATE "User" SET "passwordSetByTenantId" = "managedByTenantId"
WHERE "managedByTenantId" IS NOT NULL AND "credentialVersion" = 0 AND TRIM(COALESCE("password", '')) <> '';

-- 注册时已验证指纹或 PIN 的通行密钥，每次登录都要验证；存量的不要求
ALTER TABLE "WebAuthnCredential" ADD COLUMN "requiresUserVerification" BOOLEAN NOT NULL DEFAULT false;

-- 最近一次使用时验证了指纹或 PIN 的时间，用来判断存量通行密钥是否支持
ALTER TABLE "WebAuthnCredential" ADD COLUMN "userVerifiedAt" DATETIME;
