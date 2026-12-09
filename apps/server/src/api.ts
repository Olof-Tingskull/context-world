// REST API for the web UI. Thin: it parses input and calls the shared operations.
import { chooseHandle, enabledProviders, type FullUser, getSessionUser, isHandleAvailable, validateHandle } from "@cw/auth";
import { env } from "@cw/config";
import { FsError, readOriginal, restore, revokeShareLink, setPurpose, trash, userActor } from "@cw/fs";
import { ops, type OpsContext } from "@cw/mcp";
import { type Context, Hono } from "hono";
import { errorResponse } from "./http";
import { registerUploadRoutes } from "./upload";
import { registerSessionRoutes } from "./sessions";

type Vars = { Variables: { user: FullUser | null } };
export const api = new Hono<Vars>();

api.use("*", async (c, next) => {
  c.set("user", await getSessionUser(c.req.raw.headers));
  await next();
});

api.onError((err, c) => errorResponse(c, err));

export function requireUser(c: Context<Vars>): FullUser {
  const user = c.get("user");
  if (!user) throw new FsError("FORBIDDEN", "Log in first.");
  if (!user.handle) throw new FsError("FORBIDDEN", "Choose a handle first.");
  return user;
}

export function opsCtx(user: FullUser): OpsContext {
  return { actor: userActor(user.id), userId: user.id, via: "web" };
}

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
api.post("/fs/query", async (c) => c.json(await ops.query(opsCtx(requireUser(c)), await c.req.json())));

registerUploadRoutes(api);
registerSessionRoutes(api);
