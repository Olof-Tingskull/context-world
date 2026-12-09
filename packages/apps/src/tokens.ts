// Signed tokens for apps: the app-origin session cookie, one-time login codes, and host API tokens for the runner.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "@cw/config";

function key(secret: string, purpose: string): Buffer {
  return createHmac("sha256", secret).update(purpose).digest();
}

function sign(k: Buffer, payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${createHmac("sha256", k).update(body).digest("base64url")}`;
}

function verify<T extends { exp: number }>(k: Buffer, raw: string | undefined | null): T | null {
  if (!raw || raw.length > 2000) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  const expected = Buffer.from(createHmac("sha256", k).update(body).digest("base64url"));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
    return typeof payload.exp === "number" && payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

const sessionKey = () => key(env.BETTER_AUTH_SECRET, "cw-app-session-v1");
const codeKey = () => key(env.BETTER_AUTH_SECRET, "cw-app-login-code-v1");
const hostKey = () => key(env.INTERNAL_SECRET, "cw-host-api-token-v1");

export const APP_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The app-origin session: a user (u) or a public link (l = share token), bound to one app host (h). */
export interface AppSession {
  u?: string;
  l?: string;
  h: string;
  exp: number;
}

export function signAppSession(s: { u?: string; l?: string; h: string }): string {
  return sign(sessionKey(), { ...s, exp: Date.now() + APP_SESSION_TTL_MS });
}

export function verifyAppSession(raw: string | undefined | null, host: string): AppSession | null {
  const s = verify<AppSession>(sessionKey(), raw);
  return s && s.h === host && (s.u || s.l) ? s : null;
}

interface LoginCode {
  u: string;
  h: string;
  n: string;
  exp: number;
}
const usedCodes = new Map<string, number>();

/** One-time code (60 s) that moves a login from the main origin to an app origin. */
export function signLoginCode(userId: string, host: string): string {
  return sign(codeKey(), { u: userId, h: host, n: randomBytes(12).toString("base64url"), exp: Date.now() + 60_000 });
}

/** Returns the user id once; a code cannot be used twice. */
export function redeemLoginCode(raw: string | undefined | null, host: string): string | null {
  const c = verify<LoginCode>(codeKey(), raw);
  if (!c || c.h !== host || usedCodes.has(c.n)) return null;
  const now = Date.now();
  for (const [n, exp] of usedCodes) if (exp < now) usedCodes.delete(n);
  usedCodes.set(c.n, c.exp);
  return c.u;
}

/** Host API token: what one app call may touch (its app, its caller). Short-lived; the runner only passes it on. */
export interface HostToken {
  /** App folder node id. */
  a: string;
  /** Caller user id, or null for visitors via a public link. */
  u: string | null;
  exp: number;
}

export const HOST_TOKEN_TTL_MS = 60_000;

export function signHostToken(appId: string, userId: string | null): string {
  return sign(hostKey(), { a: appId, u: userId, exp: Date.now() + HOST_TOKEN_TTL_MS });
}

export function verifyHostToken(raw: string | undefined | null): HostToken | null {
  return verify<HostToken>(hostKey(), raw);
}
