-- 应用的默认角色：在本应用没有单独分配角色的人都按它计算，不逐个写入 UserRole
-- 每个应用最多一个。accessPolicy 同时新增取值 role_assigned（仅已分配角色的人可登录），无需改表

ALTER TABLE "Role" ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS "Role_applicationId_default_key" ON "Role"("applicationId") WHERE "isDefault" = 1;
