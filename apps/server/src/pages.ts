// Pages origin: http://<handle>.<PAGES_DOMAIN>. The logic lives in @cw/pages.
import { domainHost, env } from "@cw/config";
import { handlePagesRequest } from "@cw/pages";
import { Hono } from "hono";
import { clientIp, rateLimited } from "./http";

const suffix = `.${domainHost(env.PAGES_DOMAIN)}`;

export const pagesApp = new Hono();
pagesApp.all("*", async (c) => {
  const host = (c.req.header("host") ?? "").split(":")[0]!.toLowerCase();
  const handle = host.endsWith(suffix) ? host.slice(0, -suffix.length) : "";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/.test(handle)) return c.text("Unknown pages origin.", 404);
  if (rateLimited(`pages:${clientIp(c)}`, 1200)) return c.text("Too many requests. Wait a minute.", 429);
  return handlePagesRequest(c.req.raw, handle);
});
