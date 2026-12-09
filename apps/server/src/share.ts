// Public share links for the web viewer (/s/<token>): no login, limited to the linked subtree.
import { pagesOrigin } from "@cw/config";
import { FsError, info, isUnder, list, normalizePath, parentPath, readFile, readOriginal, resolveShareLink, rootHandleOf } from "@cw/fs";
import type { Hono } from "hono";
import { clientIp, rateLimited } from "./http";
import type { Vars } from "./context";

async function linkOr404(token: string) {
  const link = await resolveShareLink(token);
  if (!link) throw new FsError("NOT_FOUND", "This link does not exist or was revoked.");
  if (link.access !== "read") throw new FsError("FORBIDDEN", "This link only allows using an app, not reading files.");
  return link;
}

function pathIn(link: { nodePath: string }, raw: string | undefined): string {
  const p = normalizePath(raw || link.nodePath);
  if (!isUnder(p, link.nodePath)) throw new FsError("NOT_FOUND", `${p} is not part of this link.`);
  return p;
}

export function registerShareRoutes(api: Hono<Vars>): void {
  api.use("/s/*", async (c, next) => {
    if (rateLimited(`share:${clientIp(c)}`, 600)) return c.json({ error: { code: "RATE_LIMITED", message: "Too many requests. Wait a minute." } }, 429);
    await next();
  });
  api.get("/s/:token", async (c) => {
    const link = await linkOr404(c.req.param("token"));
    const path = pathIn(link, c.req.query("path"));
    const meta = await info(link.actor, path);
    const rootInfo = path === link.nodePath ? meta : await info(link.actor, link.nodePath);
    // HTML files in the link open on the pages origin: <pagesBase>/<path relative to base>.
    const base = rootInfo.node.kind === "folder" ? link.nodePath : parentPath(link.nodePath);
    const shared = { root: link.nodePath, base, pagesBase: `${pagesOrigin(rootHandleOf(link.nodePath)!)}/__s/${c.req.param("token")}` };
    if (meta.node.kind === "folder") return c.json({ ...shared, node: meta.node, entries: (await list(link.actor, path, 1)).entries });
    const read = await readFile(link.actor, path, { full: true });
    return c.json({ ...shared, node: meta.node, file: read });
  });
  api.get("/s/:token/raw", async (c) => {
    const link = await linkOr404(c.req.param("token"));
    const { read, data } = await readOriginal(link.actor, pathIn(link, c.req.query("path")));
    const inline = read.node.fileKind === "image" || read.node.fileKind === "pdf";
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": inline ? (read.node.mimeType ?? "application/octet-stream") : "application/octet-stream",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(read.node.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "private, max-age=60",
      },
    });
  });
}
