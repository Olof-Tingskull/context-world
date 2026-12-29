// Asks Claude on the server's own sign-in. Only the server process has the sign-in (Claude Code's home folder), so the
// worker asks it over the internal port with a signed, short-lived token. The answering side is @cw/chat (read.ts).
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@cw/config";

export type ClaudePart = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

export interface ClaudeRequest {
  model: string;
  system: string;
  content: ClaudePart[];
  /** JSON Schema the answer must match. */
  schema: Record<string, unknown>;
}

export interface ClaudeAnswer {
  data: unknown;
  inputTokens: number;
  outputTokens: number;
}

/** A failed reading. `final`: trying again right away will not help (not signed in, limit reached). */
export class ReadError extends Error {
  constructor(
    message: string,
    public final = false,
  ) {
    super(message);
  }
}

const TOKEN_TTL_MS = 60_000;
const signature = (exp: string) => createHmac("sha256", createHmac("sha256", env.INTERNAL_SECRET).update("cw-model-token-v1").digest()).update(exp).digest("base64url");

/** Opens POST /model on the internal port for a minute. The runner shares that port but never has INTERNAL_SECRET. */
export function signModelToken(): string {
  const exp = String(Date.now() + TOKEN_TTL_MS);
  return `${exp}.${signature(exp)}`;
}

export function verifyModelToken(raw: string | undefined | null): boolean {
  const [exp, sig] = (raw ?? "").split(".");
  if (!exp || !sig) return false;
  const expected = Buffer.from(signature(exp));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given) && Number(exp) > Date.now();
}

/** Longer than the server lets one reading take, queue included. */
const TIMEOUT_MS = 8 * 60_000;

export async function askClaude(req: ClaudeRequest): Promise<ClaudeAnswer> {
  const res = await fetch(`http://127.0.0.1:${env.INTERNAL_PORT}/model`, {
    method: "POST",
    headers: { authorization: `Bearer ${signModelToken()}`, "content-type": "application/json" },
    body: JSON.stringify(req),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => null)) as (ClaudeAnswer & { error?: { message: string; final: boolean } }) | null;
  if (!res.ok || !body || body.error) throw new ReadError(body?.error?.message ?? `The server answered ${res.status}.`, body?.error?.final ?? false);
  return body;
}
