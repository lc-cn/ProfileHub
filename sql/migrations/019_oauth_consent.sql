-- 用户同意过哪些应用读取哪些信息；再次登录时据此跳过同意页
-- 不能用 OAuth2Grant 代替：它含有迁移 013 为存量用户补写的行，不代表用户同意过
CREATE TABLE IF NOT EXISTS "OAuth2Consent" (
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL,
    PRIMARY KEY ("userId", "clientId", "scope"),
    CONSTRAINT "OAuth2Consent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
