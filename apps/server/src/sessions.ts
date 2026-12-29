// Main-origin routes for the app login handshake, consent and service keys (logic in @cw/apps).
import { appAlerts, appConsentInfo, appSessionTarget, createAppKey, grantByHost, listAppKeys, removeAppKey, revokeByHost } from "@cw/apps";
import { FsError, userActor } from "@cw/fs";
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

  // Service keys are managed by people in the web UI only: there is no MCP tool, so agents never see one.
  api.get("/app-keys", async (c) => c.json({ keys: await listAppKeys(userActor(requireUser(c).id), c.req.query("path") ?? "") }));
  api.post("/app-keys", async (c) => {
    const user = requireUser(c);
    const { path, name, expectEveryHours } = await c.req.json<{ path: string; name: string; expectEveryHours?: number | null }>();
    c.header("Cache-Control", "no-store");
    return c.json(await createAppKey(userActor(user.id), path, { name, expectEveryHours }));
  });
  api.delete("/app-keys/:id", async (c) => {
    await removeAppKey(userActor(requireUser(c).id), c.req.param("id"));
    return c.json({ ok: true });
  });
  /** Service keys that have gone silent, for the bell in the web UI. */
  api.get("/app-alerts", async (c) => c.json({ alerts: await appAlerts(requireUser(c).id) }));
}
