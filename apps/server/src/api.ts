// REST API for the web UI. Thin: it parses input and calls the shared operations.
import { chooseHandle, enabledProviders, getSessionUser, isHandleAvailable, validateHandle } from "@cw/auth";
import { spend } from "@cw/ai";
import { env } from "@cw/config";
import { FsError, readOriginal, restore, revokeShareLink, setPurpose, trash, userActor } from "@cw/fs";
import { ops } from "@cw/mcp";
import { opsCtx, requireUser, type Vars } from "./context";
import { type Context, Hono } from "hono";
import { errorResponse } from "./http";
import { registerUploadRoutes } from "./upload";
import { registerSessionRoutes } from "./sessions";
import { registerShareRoutes } from "./share";
import { registerChatRoutes } from "./chat";
import { registerNotifyRoutes } from "./notify";
import { readerPageUrl } from "@cw/pages";

export const api = new Hono<Vars>();

api.use("*", async (c, next) => {
  c.set("user", await getSessionUser(c.req.raw.headers));
  await next();
});

api.onError((err, c) => errorResponse(c, err));

api.get("/me", (c) => {
  const user = c.get("user");
  return c.json({ user, providers: enabledProviders, devLogin: env.AUTH_DEV_LOGIN, publicUrl: env.PUBLIC_URL });
});

api.get("/handle/check", async (c) => {
  const handle = c.req.query("handle") ?? "";
  try {
    const h = validateHandle(handle);
    return c.json({ handle: h, available: await isHandleAvailable(h) });
  } catch (err) {
    return c.json({ handle, available: false, error: (err as Error).message });
  }
});

api.post("/handle", async (c) => {
  const user = c.get("user");
  if (!user) throw new FsError("FORBIDDEN", "Log in first.");
  const body = await c.req.json<{ handle?: string }>();
  const updated = await chooseHandle(user.id, body.handle ?? "");
  return c.json({ user: updated });
});

const q = (c: Context, key: string) => c.req.query(key) ?? undefined;
const num = (v: string | undefined) => (v === undefined || v === "" ? undefined : Number(v));

api.get("/fs/list", async (c) => {
  const user = requireUser(c);
  return c.json(await ops.list(opsCtx(user), { path: q(c, "path") ?? "/", depth: num(q(c, "depth")) ?? 1 }));
});

api.get("/fs/read", async (c) => {
  const user = requireUser(c);
  return c.json(await ops.read(opsCtx(user), { path: q(c, "path"), version: num(q(c, "version")) }));
});

/** Original bytes. Only images and PDFs are shown inline; everything else downloads. Never rendered as HTML here. */
api.get("/fs/raw", async (c) => {
  const user = requireUser(c);
  const { read, data } = await readOriginal(userActor(user.id), q(c, "path") ?? "", { version: num(q(c, "version")) });
  const mime = read.node.mimeType ?? "application/octet-stream";
  const inlineOk = (read.node.fileKind === "image" || read.node.fileKind === "pdf") && q(c, "download") !== "1";
  const type = inlineOk ? mime : read.node.fileKind === "text" ? "text/plain; charset=utf-8" : "application/octet-stream";
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `${inlineOk ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(read.node.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'",
      "Cache-Control": "private, max-age=0, must-revalidate",
      ETag: `"${read.contentHash}"`,
    },
  });
});

api.put("/fs/write", async (c) => c.json(await ops.write(opsCtx(requireUser(c)), await c.req.json())));
api.post("/fs/edit", async (c) => c.json(await ops.edit(opsCtx(requireUser(c)), await c.req.json())));
api.post("/fs/mkdir", async (c) => c.json(await ops.mkdir(opsCtx(requireUser(c)), await c.req.json())));
api.post("/fs/move", async (c) => c.json(await ops.move(opsCtx(requireUser(c)), await c.req.json())));
api.post("/fs/remove", async (c) => c.json(await ops.remove(opsCtx(requireUser(c)), await c.req.json())));
api.post("/fs/restore", async (c) => {
  const user = requireUser(c);
  const body = await c.req.json<{ path: string }>();
  return c.json(await restore(userActor(user.id), body.path, { via: "web" }));
});
api.get("/fs/trash", async (c) => {
  const user = requireUser(c);
  return c.json({ items: await trash(userActor(user.id), q(c, "path") ?? `/${user.handle}`) });
});
api.get("/fs/history", async (c) => c.json(await ops.history(opsCtx(requireUser(c)), { path: q(c, "path") })));
api.get("/fs/info", async (c) => c.json(await ops.info(opsCtx(requireUser(c)), { path: q(c, "path") })));
api.post("/fs/purpose", async (c) => {
  const user = requireUser(c);
  const body = await c.req.json<{ path: string; purpose: string }>();
  return c.json(await setPurpose(userActor(user.id), body.path, body.purpose));
});
api.post("/fs/share", async (c) => c.json(await ops.share(opsCtx(requireUser(c)), await c.req.json())));
api.post("/fs/unshare", async (c) => c.json({ removed: await ops.unshare(opsCtx(requireUser(c)), await c.req.json()) }));
api.delete("/fs/links/:id", async (c) => {
  const user = requireUser(c);
  await revokeShareLink(userActor(user.id), c.req.param("id"));
  return c.json({ ok: true });
});
api.get("/fs/search", async (c) =>
  c.json({ hits: await ops.search(opsCtx(requireUser(c)), { query: q(c, "q"), path: q(c, "path"), kind: q(c, "kind"), limit: num(q(c, "limit")) }) }),
);
api.get("/fs/grep", async (c) =>
  c.json(await ops.grep(opsCtx(requireUser(c)), { pattern: q(c, "pattern"), path: q(c, "path"), regex: q(c, "regex") === "1", limit: num(q(c, "limit")) })),
);
/** Model spend for files in your own root (extraction, image descriptions, purposes). */
api.get("/usage", async (c) => {
  const user = requireUser(c);
  return c.json(await spend(Number(c.req.query("days") ?? 30), `/${user.handle}`));
});
/** Changes a .sqlite database in the tree, like the MCP tool execute (used by the dashboard). */
api.post("/fs/execute", async (c) => c.json(await ops.execute(opsCtx(requireUser(c)), await c.req.json())));
api.post("/fs/query", async (c) => c.json(await ops.query(opsCtx(requireUser(c)), await c.req.json())));

/** A fresh URL for a page on its own origin (used by the web UI's page frame). */
api.get("/page-url", async (c) => {
  const user = requireUser(c);
  const path = q(c, "path") ?? "";
  await ops.info(opsCtx(user), { path }); // NOT_FOUND unless the reader can see it
  return c.json({ url: readerPageUrl(user.id, path) });
});

/** Stable link to a page: logs in if needed, then redirects to a fresh reader URL on the page's origin. */
api.get("/page-session", async (c) => {
  const user = c.get("user");
  const path = q(c, "path") ?? "";
  if (!user?.handle) {
    const back = `/api/page-session?path=${encodeURIComponent(path)}`;
    return c.redirect(`${env.PUBLIC_URL}/login?return=${encodeURIComponent(back)}`);
  }
  return c.redirect(readerPageUrl(user.id, path));
});

registerUploadRoutes(api);
registerShareRoutes(api);
registerSessionRoutes(api);
registerChatRoutes(api);
registerNotifyRoutes(api);
