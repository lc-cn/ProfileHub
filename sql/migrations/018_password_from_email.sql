-- 当前密码是否通过邮件链接重设而来。这样的密码不能证明邮箱以外的身份，
-- 用它申请关闭两步验证时要过等待期；本人登录后改密，或管理员设置密码后清零

ALTER TABLE "User" ADD COLUMN "passwordFromEmail" BOOLEAN NOT NULL DEFAULT false;
