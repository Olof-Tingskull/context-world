import path from "node:path";
import { ensureSystemUser, ensureUserRoots } from "@cw/auth";
import { env, originKind, repoRoot } from "@cw/config";
import { ensureSystemTree } from "@cw/fs";
import { ensureBucket } from "@cw/storage";
import { serve } from "@hono/node-server";
import { appsApp } from "./apps";
import { mainApp } from "./main";
import { pagesApp } from "./pages";
import { startup } from "./startup";

await ensureBucket();
await ensureSystemUser();
const { written } = await ensureSystemTree(path.join(repoRoot, "system"));
if (written.length) console.log(`[server] synced ${written.length} system files`);
await ensureUserRoots();
await startup();

/** Routes by Host: pages and apps each live on their own origins; everything else is the main origin. */
function route(req: Request): Response | Promise<Response> {
  if (env.ORIGIN_SCHEME === "https" && req.headers.get("x-forwarded-proto") === "http") {
    const url = new URL(req.url);
    return Response.redirect(`https://${req.headers.get("host")}${url.pathname}${url.search}`, 308);
  }
  const kind = originKind(req.headers.get("host") ?? "");
  if (kind === "pages") return pagesApp.fetch(req);
  if (kind === "apps") return appsApp.fetch(req);
  return mainApp.fetch(req);
}

serve({ fetch: route, port: env.SERVER_PORT, hostname: "127.0.0.1" }, (info) => {
  console.log(`[server] listening on http://127.0.0.1:${info.port} (main via ${env.PUBLIC_URL}, pages *.${env.PAGES_DOMAIN}, apps *.${env.APPS_DOMAIN})`);
});
