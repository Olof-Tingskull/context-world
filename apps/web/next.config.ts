import type { NextConfig } from "next";

const SERVER = process.env.SERVER_INTERNAL_URL ?? "http://127.0.0.1:4100";
const PAGES = process.env.PAGES_DOMAIN ?? "pages.localhost:4100";
const APPS = process.env.APPS_DOMAIN ?? "apps.localhost:4100";
const isDev = process.env.NODE_ENV !== "production";

// The main origin never embeds anything except pages (from their own origin) and is never framed itself.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  `frame-src 'self' http://*.${PAGES} http://*.${APPS}`,
  "object-src 'self'",
  `connect-src 'self'${isDev ? " ws: http://localhost:*" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com https://github.com http://localhost:* http://127.0.0.1:*",
].join("; ");

const nextConfig: NextConfig = {
  // The server handles auth, API and MCP; the web app is the main origin and proxies them.
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${SERVER}/api/:path*` },
      { source: "/auth/:path*", destination: `${SERVER}/auth/:path*` },
      { source: "/mcp", destination: `${SERVER}/mcp` },
      { source: "/.well-known/:path*", destination: `${SERVER}/.well-known/:path*` },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  skipTrailingSlashRedirect: true,
};

export default nextConfig;
