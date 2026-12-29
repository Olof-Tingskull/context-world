// The main origin (proxied by the web app): /auth, /.well-known, /mcp, /api.
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { auth, ISSUER, MCP_RESOURCE, MCP_SCOPES, verifyMcpRequest } from "@cw/auth";
import { env } from "@cw/config";
import { handleMcpRequest } from "@cw/mcp";
import { Hono } from "hono";
import { api } from "./api";
import { clientIp, rateLimited, tooMany } from "./http";

export const mainApp = new Hono();

mainApp.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
});

// Better Auth: social login, sessions, OAuth 2.1 provider for MCP clients (/auth/oauth2/*), JWKS.
mainApp.on(["GET", "POST"], "/auth/*", (c) => {
  if (c.req.method === "POST" && rateLimited(`auth:${clientIp(c)}`, 60)) return tooMany(c, "login attempts");
  return auth.handler(c.req.raw);
});

// OAuth discovery for MCP clients (RFC 8414 / RFC 9728).
const asMetadata = oauthProviderAuthServerMetadata(auth, { headers: { "Access-Control-Allow-Origin": "*" } });
const oidcMetadata = oauthProviderOpenIdConfigMetadata(auth, { headers: { "Access-Control-Allow-Origin": "*" } });
mainApp.get("/.well-known/oauth-authorization-server", (c) => asMetadata(c.req.raw));
mainApp.get("/.well-known/oauth-authorization-server/auth", (c) => asMetadata(c.req.raw));
mainApp.get("/.well-known/openid-configuration", (c) => oidcMetadata(c.req.raw));
mainApp.get("/.well-known/openid-configuration/auth", (c) => oidcMetadata(c.req.raw));

const protectedResource = () => ({
  resource: MCP_RESOURCE,
  authorization_servers: [ISSUER],
  bearer_methods_supported: ["header"],
  scopes_supported: MCP_SCOPES,
  resource_name: "context-world",
  resource_documentation: `${env.PUBLIC_URL}/settings`,
});
mainApp.get("/.well-known/oauth-protected-resource", (c) => c.json(protectedResource(), 200, { "Access-Control-Allow-Origin": "*" }));
mainApp.get("/.well-known/oauth-protected-resource/mcp", (c) => c.json(protectedResource(), 200, { "Access-Control-Allow-Origin": "*" }));

// MCP: Streamable HTTP, stateless, bound to the OAuth-authenticated user.
mainApp.all("/mcp", async (c) => {
  if (c.req.method === "GET" || c.req.method === "DELETE") {
    // Stateless server: no standalone SSE stream and no sessions to delete.
    return c.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }, 405, { Allow: "POST" });
  }
  const result = await verifyMcpRequest(c.req.raw);
  if (!result.ok) return result.response;
  if (rateLimited(`mcp:${result.user.id}`, 600)) return tooMany(c, "MCP requests");
  return handleMcpRequest(c.req.raw, result.user);
});

// Pages, apps and other sites on the same domain count as same-site, so the session cookie follows their requests.
// Browsers always send Origin with writes: only the web app itself may make them.
mainApp.use("/api/*", async (c, next) => {
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(env.PUBLIC_URL).origin && !["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    return c.json({ error: { code: "FORBIDDEN", message: "This request came from another site. Use the web app or MCP." } }, 403);
  }
  await next();
});
mainApp.route("/api", api);

mainApp.get("/healthz", (c) => c.json({ ok: true }));
