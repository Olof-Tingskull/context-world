import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

// What the PDF reader loads while it runs (components/PdfView.tsx), from our own origin and under the version's own address.
const pdfjs = join(process.cwd(), "node_modules/pdfjs-dist");
if (existsSync(pdfjs)) {
  const { version } = JSON.parse(readFileSync(join(pdfjs, "package.json"), "utf8")) as { version: string };
  const to = join(process.cwd(), "public/pdfjs", version);
  if (!existsSync(to) && process.env.NEXT_PHASE !== "phase-production-server") {
    rmSync(join(process.cwd(), "public/pdfjs"), { recursive: true, force: true });
    for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) cpSync(join(pdfjs, dir), join(to, dir), { recursive: true });
    cpSync(join(pdfjs, "build/pdf.worker.min.mjs"), join(to, "pdf.worker.min.mjs"));
  }
}

const SERVER = process.env.SERVER_INTERNAL_URL ?? "http://127.0.0.1:4100";
const PAGES = process.env.PAGES_DOMAIN ?? "pages.localhost:4100";
const APPS = process.env.APPS_DOMAIN ?? "apps.localhost:4100";
const SCHEME = process.env.ORIGIN_SCHEME ?? "http";
const isDev = process.env.NODE_ENV !== "production";

// The main origin never embeds anything except pages (from their own origin) and is never framed itself.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  `frame-src 'self' ${SCHEME}://*.${PAGES} ${SCHEME}://*.${APPS}`,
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
  // On a public address plain http is only an entrance to https.
  async redirects() {
    const moved = { source: "/todo", destination: "/dashboard", permanent: false };
    if (SCHEME !== "https" || !process.env.PUBLIC_URL) return [moved];
    return [moved, { source: "/:path*", has: [{ type: "header", key: "x-forwarded-proto", value: "http" }], destination: `${process.env.PUBLIC_URL}/:path*`, permanent: true }];
  },
  async headers() {
    return [
      // Cloudflare and browsers cache .js by extension; an old service worker would linger.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          ...(SCHEME === "https" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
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
