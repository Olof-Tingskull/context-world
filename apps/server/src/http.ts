import { FsError, httpStatusFor } from "@cw/fs";
import type { Context } from "hono";

/** Maps domain errors to JSON responses: { error: { code, message, details } }. */
export function errorResponse(c: Context, err: unknown): Response {
  if (err instanceof FsError) {
    return c.json({ error: { code: err.code, message: err.message, details: err.details } }, httpStatusFor[err.code] as 400);
  }
  if (err instanceof SyntaxError) {
    return c.json({ error: { code: "INVALID", message: `Invalid JSON body: ${err.message}` } }, 400);
  }
  console.error("[server] unexpected error", err);
  return c.json({ error: { code: "INTERNAL", message: "Internal error" } }, 500);
}

/** Fixed-window in-memory rate limiter (single server process in v0). */
const windows = new Map<string, { start: number; count: number }>();

export function rateLimited(key: string, max: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const w = windows.get(key);
  if (!w || now - w.start > windowMs) {
    windows.set(key, { start: now, count: 1 });
    if (windows.size > 50_000) {
      for (const [k, v] of windows) if (now - v.start > windowMs) windows.delete(k);
    }
    return false;
  }
  w.count++;
  return w.count > max;
}

export function tooMany(c: Context, what: string): Response {
  return c.json({ error: { code: "RATE_LIMITED", message: `Too many ${what}. Wait a minute and try again.` } }, 429);
}

export function clientIp(c: Context): string {
  // Behind the Cloudflare tunnel only cf-connecting-ip is set by Cloudflare; the first x-forwarded-for entry can be forged.
  return c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
}
