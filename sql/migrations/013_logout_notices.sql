-- 停用或删除账号后通知已接入的应用（OIDC Back-Channel Logout）
-- 由平台管理员停用的账号，只有平台管理员能恢复
ALTER TABLE "User" ADD COLUMN "platformDisabledAt" DATETIME;

ALTER TABLE "OAuth2Client" ADD COLUMN "backchannelLogoutUri" TEXT;

-- 用户登录过哪些应用；只有这些应用会收到通知
CREATE TABLE IF NOT EXISTS "OAuth2Grant" (
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    PRIMARY KEY ("userId", "clientId"),
    CONSTRAINT "OAuth2Grant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- 待送达的通知；送达或放弃后删除。账号删除后仍须保留，因此没有外键
CREATE TABLE IF NOT EXISTS "LogoutNotice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "toe" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS "LogoutNotice_nextAttemptAt_idx" ON "LogoutNotice"("nextAttemptAt");
CREATE INDEX IF NOT EXISTS "LogoutNotice_sub_idx" ON "LogoutNotice"("sub");

-- 以前没有记录登录过的应用，已有用户视为都登录过，避免漏通知
INSERT OR IGNORE INTO "OAuth2Grant" ("userId", "clientId") SELECT u."id", c."clientId" FROM "User" u CROSS JOIN "OAuth2Client" c;
