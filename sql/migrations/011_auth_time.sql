-- 授权码记录用户完成登录的时间（Unix 秒），用于 ID Token 的 auth_time
ALTER TABLE "OAuth2AuthorizationCode" ADD COLUMN "authTime" INTEGER;
