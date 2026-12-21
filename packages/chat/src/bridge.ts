// Loopback MCP bridge: the CLIs reach context-world's own tools here, as the chat's user.
// One listener on 127.0.0.1 (random port) per server process. Each turn gets a private random bearer token that is revoked
// when the turn ends, so a token never outlives its turn and only ever acts as the user who started it.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { getUserById } from "@cw/auth";
import { handleMcpRequest } from "@cw/mcp";
import { serve, type ServerType } from "@hono/node-server";

export const MCP_SERVER_NAME = "cw";

interface Grant {
  userId: string;
  chatId: string;
  tokenHash: Buffer;
  expiresAt: number;
  calls: number;
}

const grants = new Map<string, Grant>(); // key: hex sha256 of the token
let listener: Promise<{ server: ServerType; port: number }> | null = null;

const hash = (token: string) => createHash("sha256").update(token).digest();

function json(status: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), { status, headers: { "content-type": "application/json" } });
}

/** Handles one request to the bridge. Exported for tests. */
export async function bridgeFetch(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname !== "/mcp") return json(404, "Not found.");
  // Browsers send Origin; the CLIs do not. Refuse any page that tries to reach the loopback port.
  if (req.headers.get("origin")) return json(403, "Browser requests are not allowed.");
  if (req.method !== "POST") return json(405, "Use POST (stateless Streamable HTTP).");
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return json(401, "Missing bearer token.");
  const h = hash(token);
  const grant = grants.get(h.toString("hex"));
  if (!grant || !timingSafeEqual(grant.tokenHash, h)) return json(401, "Invalid or revoked token.");
  if (Date.now() > grant.expiresAt) {
    grants.delete(h.toString("hex"));
    return json(401, "Token expired.");
  }
  const user = await getUserById(grant.userId);
  if (!user?.handle) return json(401, "User not found.");
  grant.calls++;
  return handleMcpRequest(req, user);
}

async function start(): Promise<{ server: ServerType; port: number }> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: bridgeFetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => resolve({ server, port: info.port }));
    server.on("error", reject);
  });
}

/** Issues a token for one turn. Call revoke() when the turn ends. */
export async function openBridge(userId: string, chatId: string, ttlMs = 60 * 60_000): Promise<{ url: string; token: string; revoke: () => void; calls: () => number }> {
  listener ??= start();
  const { port } = await listener;
  const token = randomBytes(32).toString("hex");
  const h = hash(token);
  const grant: Grant = { userId, chatId, tokenHash: h, expiresAt: Date.now() + ttlMs, calls: 0 };
  grants.set(h.toString("hex"), grant);
  return { url: `http://127.0.0.1:${port}/mcp`, token, revoke: () => grants.delete(h.toString("hex")), calls: () => grant.calls };
}

/** Closes the listener (tests). */
export async function closeBridge(): Promise<void> {
  if (!listener) return;
  const { server } = await listener;
  listener = null;
  grants.clear();
  await new Promise<void>((r) => server.close(() => r()));
}
