-- 角色分配可以设到期时间（UTC，ISO 8601）；为空表示长期有效
-- 到期后查询立即不再计入，记录由每日任务或下一次授权变更清理，并写入授权记录

ALTER TABLE "UserRole" ADD COLUMN "expiresAt" DATETIME;
CREATE INDEX IF NOT EXISTS "UserRole_expiresAt_idx" ON "UserRole"("expiresAt") WHERE "expiresAt" IS NOT NULL;
