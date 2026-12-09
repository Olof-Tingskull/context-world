import { oauthProvider } from "@better-auth/oauth-provider";
import { env } from "@cw/config";
import { getDb, schema } from "@cw/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { jwt } from "better-auth/plugins";
import { devLogin } from "./dev-login";

export const AUTH_BASE_PATH = "/auth";
/** OAuth issuer: the main origin plus the auth base path. */
export const ISSUER = `${env.PUBLIC_URL}${AUTH_BASE_PATH}`;
/** The protected resource MCP clients get tokens for (token audience). */
export const MCP_RESOURCE = `${env.PUBLIC_URL}/mcp`;
export const MCP_SCOPES = ["openid", "profile", "email", "offline_access"];

const socialProviders: Record<string, { clientId: string; clientSecret: string }> = {};
if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
  socialProviders.google = { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
}
if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
  socialProviders.github = { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET };
}

export const enabledProviders = Object.keys(socialProviders);

function isLoopback(url: URL): boolean {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname.endsWith(".localhost");
}

export const auth = betterAuth({
  appName: "context-world",
  baseURL: env.PUBLIC_URL,
  basePath: AUTH_BASE_PATH,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.PUBLIC_URL],
  database: drizzleAdapter(getDb(), { provider: "pg", schema: { ...schema } }),
  user: {
    modelName: "users",
    fields: { image: "avatarUrl" },
    additionalFields: { handle: { type: "string", required: false, input: false } },
  },
  session: { modelName: "sessions" },
  account: { modelName: "accounts" },
  verification: { modelName: "verifications" },
  socialProviders,
  // The jwt plugin's /token route is not needed: MCP clients use /oauth2/token.
  disabledPaths: ["/token"],
  rateLimit: { enabled: !env.isTest, window: 60, max: 120 },
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    oauthProvider({
      loginPage: "/login",
      consentPage: "/oauth/consent",
      scopes: MCP_SCOPES,
      resources: [{ identifier: MCP_RESOURCE, name: "context-world MCP" }],
      clientRegistrationDefaultResources: [MCP_RESOURCE],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
      allowInsecureRedirectUri: isLoopback,
    }),
    ...(env.AUTH_DEV_LOGIN ? [devLogin()] : []),
  ],
});

export type Auth = typeof auth;
