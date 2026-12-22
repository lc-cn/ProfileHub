-- 角色归属应用：每个角色只属于一个应用，编码在应用内唯一且创建后不变
-- 旧角色可能混装多个应用的权限，这里按应用拆开，每个人在每个应用里的权限保持不变
-- 没有任何权限的旧角色无法判断归属，applicationId 保持为空，由管理员在角色页选择

ALTER TABLE "Role" ADD COLUMN "applicationId" TEXT REFERENCES "Application" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Role" ADD COLUMN "code" TEXT;

DROP INDEX IF EXISTS "Role_tenantId_name_key";

-- 原角色留给其中一个应用，含控制台权限时优先归控制台
UPDATE "Role" SET "applicationId" = (
  SELECT a."id" FROM "RolePermission" rp
  JOIN "Permission" p ON p."id" = rp."permissionId"
  JOIN "Feature" f ON f."id" = p."featureId"
  JOIN "Application" a ON a."id" = f."applicationId"
  WHERE rp."roleId" = "Role"."id" AND a."tenantId" = "Role"."tenantId"
  ORDER BY (a."code" = 'rbac-admin') DESC, a."id" LIMIT 1
) WHERE "applicationId" IS NULL;

-- 其余每个应用各建一个同名角色
INSERT INTO "Role" ("id", "name", "description", "tenantId", "applicationId", "createdAt", "updatedAt")
SELECT lower(hex(randomblob(16))), r."name", r."description", r."tenantId", a."id", r."createdAt", r."updatedAt"
FROM "Role" r
JOIN "RolePermission" rp ON rp."roleId" = r."id"
JOIN "Permission" p ON p."id" = rp."permissionId"
JOIN "Feature" f ON f."id" = p."featureId"
JOIN "Application" a ON a."id" = f."applicationId" AND a."tenantId" = r."tenantId"
WHERE a."id" <> r."applicationId"
GROUP BY r."id", a."id";

-- 拆分前角色名在组织内唯一，因此同组织同名的角色都来自同一个旧角色
INSERT OR IGNORE INTO "UserRole" ("userId", "roleId", "createdAt")
SELECT ur."userId", c."id", ur."createdAt"
FROM "UserRole" ur
JOIN "Role" r ON r."id" = ur."roleId"
JOIN "Role" c ON c."tenantId" = r."tenantId" AND c."name" = r."name" AND c."id" <> r."id";

INSERT OR IGNORE INTO "RolePermission" ("roleId", "permissionId", "createdAt")
SELECT c."id", rp."permissionId", rp."createdAt"
FROM "RolePermission" rp
JOIN "Role" r ON r."id" = rp."roleId"
JOIN "Permission" p ON p."id" = rp."permissionId"
JOIN "Feature" f ON f."id" = p."featureId"
JOIN "Role" c ON c."tenantId" = r."tenantId" AND c."name" = r."name" AND c."applicationId" = f."applicationId" AND c."id" <> r."id";

DELETE FROM "RolePermission" WHERE NOT EXISTS (
  SELECT 1 FROM "Role" r
  JOIN "Feature" f ON f."applicationId" = r."applicationId"
  JOIN "Permission" p ON p."featureId" = f."id"
  WHERE r."id" = "RolePermission"."roleId" AND p."id" = "RolePermission"."permissionId"
);

-- 控制台应用里能编辑角色的角色中，权限最多的一个作为内置管理员角色，可能已被改名
UPDATE "Role" SET "code" = 'admin' WHERE "code" IS NULL AND "id" = (
  SELECT r."id" FROM "Role" r
  JOIN "Application" a ON a."id" = r."applicationId" AND a."code" = 'rbac-admin'
  JOIN "RolePermission" rp ON rp."roleId" = r."id"
  JOIN "Permission" p ON p."id" = rp."permissionId"
  WHERE r."applicationId" = "Role"."applicationId"
  GROUP BY r."id"
  HAVING SUM(p."code" = 'role:update') > 0
  ORDER BY (r."name" = '超级管理员') DESC, COUNT(*) DESC, r."id" LIMIT 1
);
UPDATE "Role" SET "code" = 'role-' || lower(hex(randomblob(4))) WHERE "code" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "Role_applicationId_name_key" ON "Role"("applicationId", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "Role_applicationId_code_key" ON "Role"("applicationId", "code");
CREATE INDEX IF NOT EXISTS "Role_tenantId_idx" ON "Role"("tenantId");

-- 授权记录：角色、应用和人员以后可能被删除，因此保存名称快照且不设外键
CREATE TABLE IF NOT EXISTS "RoleChangeLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorUserId" TEXT,
    "targetUserId" TEXT,
    "applicationId" TEXT,
    "applicationName" TEXT,
    "roleId" TEXT NOT NULL,
    "roleName" TEXT NOT NULL,
    "detailJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoleChangeLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "RoleChangeLog_tenantId_createdAt_idx" ON "RoleChangeLog"("tenantId", "createdAt");

-- 今后只有组织负责人能分配控制台角色，因此先确保每位现任负责人都持有内置管理员角色
INSERT INTO "RoleChangeLog" ("id", "tenantId", "action", "targetUserId", "applicationId", "applicationName", "roleId", "roleName", "createdAt")
SELECT lower(hex(randomblob(16))), a."tenantId", 'granted', ut."userId", a."id", a."name", r."id", r."name", strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM "Role" r
JOIN "Application" a ON a."id" = r."applicationId" AND a."code" = 'rbac-admin'
JOIN "UserTenant" ut ON ut."tenantId" = a."tenantId" AND ut."tenantRole" = 'owner'
WHERE r."code" = 'admin' AND NOT EXISTS (SELECT 1 FROM "UserRole" ur WHERE ur."userId" = ut."userId" AND ur."roleId" = r."id");
INSERT OR IGNORE INTO "UserRole" ("userId", "roleId", "createdAt")
SELECT ut."userId", r."id", strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM "Role" r
JOIN "Application" a ON a."id" = r."applicationId" AND a."code" = 'rbac-admin'
JOIN "UserTenant" ut ON ut."tenantId" = a."tenantId" AND ut."tenantRole" = 'owner'
WHERE r."code" = 'admin';
