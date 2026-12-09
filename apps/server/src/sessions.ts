// Main-origin routes for the app login handshake and consent (logic in @cw/apps).
import { appConsentInfo, appSessionTarget, grantByHost, revokeByHost } from "@cw/apps";
import { FsError } from "@cw/fs";
import type { Hono } from "hono";
import { requireUser, type Vars } from "./context";

export function registerSessionRoutes(api: Hono<Vars>): void {
  /** Starts or continues an app login: login if needed, consent if needed, then back to the app with a one-time code. */
  api.get("/app-session", async (c) => {
    const host = c.req.query("host") ?? "";
    try {
      return c.redirect(await appSessionTarget(c.get("user"), host, c.req.query("return")));
    } catch (err) {
      if (!(err instanceof FsError)) throw err;
      return c.html(`<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;max-width:36rem;margin:4rem auto"><h1 style="font-size:1.2rem">Cannot open the app</h1><p>${err.message.replace(/[<>&]/g, "")}</p><p><a href="/">Back to context-world</a></p></body>`, err.code === "NOT_FOUND" ? 404 : 403);
    }
  });
  api.get("/app-info", async (c) => c.json(await appConsentInfo(requireUser(c), c.req.query("host") ?? "")));
  api.post("/app-grants", async (c) => {
    const user = requireUser(c);
    const { host } = await c.req.json<{ host: string }>();
    await grantByHost(user.id, host);
    return c.json({ ok: true });
  });
  api.delete("/app-grants", async (c) => {
    const user = requireUser(c);
    const { host } = await c.req.json<{ host: string }>();
    await revokeByHost(user.id, host);
    return c.json({ ok: true });
  });
}
