import { createResourceServerChallenge } from "@better-auth/oauth-provider";
import { isAPIError } from "better-auth/api";
import { requestToResourceInput, verifyAccessTokenRequest } from "better-auth/oauth2";
import { auth, ISSUER, MCP_RESOURCE } from "./auth";
import { type FullUser, getUserById } from "./users";

/** The logged-in user for a request on the main origin (Better Auth session cookie), or null. */
export async function getSessionUser(headers: Headers): Promise<FullUser | null> {
  const session = await auth.api.getSession({ headers });
  if (!session) return null;
  return (await getUserById(session.user.id)) ?? null;
}

export type McpAuthResult = { ok: true; user: FullUser; scopes: string[] } | { ok: false; response: Response };

async function localJwks() {
  // Reads the signing keys from our own auth instance instead of fetching /auth/jwks over HTTP.
  const res = await auth.api.getJwks();
  return res as unknown as import("jose").JSONWebKeySet;
}

/** Verifies an MCP request's OAuth bearer token (issued by our /auth/oauth2/token). */
export async function verifyMcpRequest(request: Request, resourceUrl = MCP_RESOURCE): Promise<McpAuthResult> {
  try {
    const payload = await verifyAccessTokenRequest(requestToResourceInput(request), {
      jwksFetch: localJwks,
      verifyOptions: { issuer: ISSUER, audience: MCP_RESOURCE },
    });
    const user = payload.sub ? await getUserById(payload.sub) : undefined;
    if (!user) return { ok: false, response: Response.json({ error: "invalid_token", error_description: "Unknown user" }, { status: 401 }) };
    if (!user.handle) {
      return {
        ok: false,
        response: Response.json(
          { error: "handle_required", error_description: "Log in to the web app once and choose a handle before connecting an AI client." },
          { status: 403 },
        ),
      };
    }
    const scopes = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
    return { ok: true, user, scopes };
  } catch (error) {
    if (!isAPIError(error)) throw error;
    const challenge = createResourceServerChallenge(error, resourceUrl, { request });
    const headers = new Headers(challenge?.headers);
    return { ok: false, response: Response.json(error.body ?? { error: "invalid_token" }, { status: error.statusCode, headers }) };
  }
}
