"use client";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  baseURL: typeof window !== "undefined" ? window.location.origin : "http://localhost:4000",
  basePath: "/auth",
  // Carries the OAuth authorize request (from MCP clients) through login.
  plugins: [oauthProviderClient()],
});
