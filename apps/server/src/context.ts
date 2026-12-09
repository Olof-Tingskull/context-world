import type { FullUser } from "@cw/auth";
import { FsError, userActor } from "@cw/fs";
import type { OpsContext } from "@cw/mcp";
import type { Context } from "hono";

export type Vars = { Variables: { user: FullUser | null } };

export function requireUser(c: Context<Vars>): FullUser {
  const user = c.get("user");
  if (!user) throw new FsError("FORBIDDEN", "Log in first.");
  if (!user.handle) throw new FsError("FORBIDDEN", "Choose a handle first.");
  return user;
}

export function opsCtx(user: FullUser): OpsContext {
  return { actor: userActor(user.id), userId: user.id, via: "web" };
}
