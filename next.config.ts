import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@libsql/client"],
  // 浏览器内的公开客户端（PKCE）需要跨域访问协议端点。这些端点只认 Bearer / 客户端凭据，不读取
  // Cookie，且未开启 Allow-Credentials，因此允许任意来源。
  async headers() {
    const cors = [
      { key: "Access-Control-Allow-Origin", value: "*" },
      { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
      { key: "Access-Control-Allow-Headers", value: "Authorization, Content-Type" },
      { key: "Access-Control-Max-Age", value: "86400" },
    ];
    const security = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ];
    const corsPaths = [
      "/.well-known/openid-configuration",
      "/.well-known/jwks.json",
      "/oauth/token",
      "/oauth/userinfo",
      "/oauth/revoke",
    ];
    return [
      { source: "/:path*", headers: security },
      ...corsPaths.map((source) => ({ source, headers: cors })),
    ];
  },
  async redirects() {
    return [
      { source: "/oauth2-clients", destination: "/applications", permanent: false },
      { source: "/oauth2-clients/new", destination: "/applications", permanent: false },
      { source: "/oauth2-clients/:id/edit", destination: "/applications/:id/idp", permanent: false },
    ];
  },
};

export default nextConfig;
