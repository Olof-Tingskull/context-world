// Notification settings for the web UI: this browser's push subscription, a test and the waiting reminders.
import { addDevice, notify, removeDevice, scheduled, vapidKeys } from "@cw/notify";
import { ops } from "@cw/mcp";
import type { Hono } from "hono";
import { opsCtx, requireUser, type Vars } from "./context";
import { rateLimited, tooMany } from "./http";

export function registerNotifyRoutes(api: Hono<Vars>): void {
  api.get("/notify", async (c) => {
    const { actor } = opsCtx(requireUser(c));
    return c.json({ publicKey: vapidKeys().publicKey, reminders: await scheduled(actor) });
  });
  api.post("/notify/devices", async (c) => {
    return c.json({ added: await addDevice(opsCtx(requireUser(c)).actor, ops.parseDevice(await c.req.json())) });
  });
  api.post("/notify/devices/remove", async (c) => {
    const body = await c.req.json<{ endpoint?: string }>();
    await removeDevice(opsCtx(requireUser(c)).actor, String(body.endpoint ?? ""));
    return c.json({ ok: true });
  });
  api.post("/notify/test", async (c) => {
    const user = requireUser(c);
    if (rateLimited(`notify-test:${user.id}`, 10)) return tooMany(c, "test notifications");
    await notify(opsCtx(user).actor, { title: "context-world", body: "Notifications work on this device." });
    return c.json({ ok: true });
  });
  api.delete("/notify/reminders/:id", async (c) => c.json(await ops.cancelReminder(opsCtx(requireUser(c)), { id: c.req.param("id") })));
}
