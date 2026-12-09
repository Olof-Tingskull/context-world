// Reader tokens for the pages origin: who is reading (r), on whose origin (o), until when (exp).
// They live in the URL path, so the pages origin needs no cookies.
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@cw/config";

export interface ReaderToken {
  /** Reader user id. */
  r: string;
  /** Handle of the root whose origin this token is valid on. */
  o: string;
  /** Expiry, ms since epoch. */
  exp: number;
}

export const READER_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function key(): Buffer {
  return createHmac("sha256", env.BETTER_AUTH_SECRET).update("cw-pages-reader-token-v1").digest();
}

function sign(body: string): string {
  return createHmac("sha256", key()).update(body).digest("base64url");
}

export function signReaderToken(readerId: string, originHandle: string, ttlMs = READER_TOKEN_TTL_MS): string {
  const body = Buffer.from(JSON.stringify({ r: readerId, o: originHandle, exp: Date.now() + ttlMs } satisfies ReaderToken)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export type TokenCheck = { ok: true; token: ReaderToken } | { ok: false; expired: boolean };

export function verifyReaderToken(raw: string): TokenCheck {
  const [body, sig] = raw.split(".");
  if (!body || !sig || raw.length > 600) return { ok: false, expired: false };
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, expired: false };
  let token: ReaderToken;
  try {
    token = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, expired: false };
  }
  if (typeof token.r !== "string" || typeof token.o !== "string" || typeof token.exp !== "number") return { ok: false, expired: false };
  if (token.exp < Date.now()) return { ok: false, expired: true };
  return { ok: true, token };
}
