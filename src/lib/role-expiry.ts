/**
 * 角色分配仍然有效的 SQL 条件。凡是据此授予访问的查询都必须带上它：
 * 到期的记录由后台清理，清理之前仍留在表里。
 */
export const activeGrant = (alias: string) =>
  `(${alias}."expiresAt" IS NULL OR ${alias}."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
