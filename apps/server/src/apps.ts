// App origins: http://<slug>--<owner>.<APPS_DOMAIN>. The logic lives in @cw/apps.
import { handleAppRequest } from "@cw/apps";
import { domainHost, env } from "@cw/config";
import { Hono } from "hono";
import { clientIp, rateLimited } from "./http";

const suffix = `.${domainHost(env.APPS_DOMAIN)}`;

export const appsApp = new Hono();
appsApp.onError((err, c) => {
  console.error("[apps] unexpected error", err);
  return c.text("Internal error", 500);
});
appsApp.all("*", async (c) => {
  const host = (c.req.header("host") ?? "").split(":")[0]!.toLowerCase();
  const appHost = host.endsWith(suffix) ? host.slice(0, -suffix.length) : "";
  if (rateLimited(`apps:${clientIp(c)}`, 1200)) return c.text("Too many requests. Wait a minute.", 429);
  return handleAppRequest(c.req.raw, appHost);
});
