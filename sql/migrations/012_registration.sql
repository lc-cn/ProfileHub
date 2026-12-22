-- 自助注册与邮箱验证：邮件链接的一次性凭据，只存哈希
CREATE TABLE IF NOT EXISTS "EmailToken" (
    "tokenHash" TEXT NOT NULL PRIMARY KEY,
    "purpose" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "userId" TEXT,
    "callbackUrl" TEXT,
    "expiresAt" INTEGER NOT NULL,
    CONSTRAINT "EmailToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "EmailToken_expiresAt_idx" ON "EmailToken"("expiresAt");

-- 邮箱按不区分大小写查找
CREATE INDEX IF NOT EXISTS "User_email_lower_idx" ON "User"(LOWER("email"));
