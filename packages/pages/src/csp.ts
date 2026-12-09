import { env } from "@cw/config";

/** Script and style CDNs pages may load from. */
export const PAGE_CDNS = ["https://cdn.jsdelivr.net", "https://unpkg.com", "https://cdnjs.cloudflare.com", "https://esm.sh"];

/**
 * CSP for pages. Scripts only from this origin, inline, or the CDNs. Images and fetches may go to any https URL:
 * a page can only read what its author can read too, so there is nothing of the reader's to leak.
 * Only the web app (PUBLIC_URL) may frame pages.
 */
export function pageCsp(opts: { sandbox?: boolean; app?: boolean } = {}): string {
  const cdns = PAGE_CDNS.join(" ");
  const parts = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${cdns}`,
    `style-src 'self' 'unsafe-inline' ${cdns} https://fonts.googleapis.com`,
    `font-src 'self' data: ${cdns} https://fonts.gstatic.com`,
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    // App frontends receive the caller's app data from their server functions, so they may only talk to their own origin (and CDNs).
    opts.app ? `connect-src 'self' ${cdns}` : "connect-src 'self' data: blob: https:",
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors 'self' ${new URL(env.PUBLIC_URL).origin}`,
  ];
  if (opts.sandbox) parts.push("sandbox allow-scripts allow-popups");
  return parts.join("; ");
}

export function pageHeaders(contentType: string, opts: { sandbox?: boolean; app?: boolean; cache?: string } = {}): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Content-Security-Policy": pageCsp(opts),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": opts.cache ?? "private, no-store",
  };
}
