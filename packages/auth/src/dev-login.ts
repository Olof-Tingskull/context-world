import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

/**
 * Local development only (AUTH_DEV_LOGIN=1): sign in as "<name>@dev.local" without a password.
 * Lets you test with several users without Google/GitHub credentials. Never enable in production.
 */
export function devLogin(): BetterAuthPlugin {
  return {
    id: "dev-login",
    endpoints: {
      devLogin: createAuthEndpoint(
        "/dev-login",
        { method: "POST", body: z.object({ name: z.string().min(1).max(40), oauth_query: z.string().optional() }) },
        async (ctx) => {
          const name = ctx.body.name.trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
          if (!name) return ctx.json({ error: "Invalid name" }, { status: 400 });
          const email = `${name}@dev.local`;
          const found = await ctx.context.internalAdapter.findUserByEmail(email);
          const user = found?.user ?? (await ctx.context.internalAdapter.createUser({ email, name, emailVerified: true }, { method: "dev-login" }));
          const session = await ctx.context.internalAdapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ ok: true, userId: user.id });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
