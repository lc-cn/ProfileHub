-- 权限清单：保存最近一次导入的清单，下次导入时据此分辨哪些内容在后台改过
-- 应用不再声明的权限先停用：角色里仍保留它，但不再返回给应用

ALTER TABLE "Application" ADD COLUMN "permissionManifestJson" TEXT;
ALTER TABLE "Permission" ADD COLUMN "disabledAt" DATETIME;
-- 权限查询按人和角色找最近一次分配
CREATE INDEX IF NOT EXISTS "RoleChangeLog_target_role_idx" ON "RoleChangeLog"("targetUserId", "roleId");
