// The pages origin: http://<handle>.<PAGES_DOMAIN>. Every root gets its own origin, so pages of different users
// cannot touch each other's storage. Three ways in:
//   /__u/<reader token>/<tree path>   a logged-in reader (token from /api/page-session on the main origin)
//   /__s/<share token>/<relative>     a public link (no login), limited to the linked subtree
//   /__sys/<path under /system>       built-in docs and examples, for anyone
import { getUserByHandle } from "@cw/auth";
import { env, pagesOrigin } from "@cw/config";
import { getDb } from "@cw/db";
import { type Actor, FsError, isUnder, normalizePath, parentPath, readFile, readOriginal, resolvePath, resolveShareLink, rootHandleOf, systemActor, userActor } from "@cw/fs";
import { pageHeaders } from "./csp";
import { cwJs } from "./cwjs";
import { rewriteHtml, type RewriteContext } from "./rewrite";
import { verifyReaderToken } from "./token";

const HTML_TYPES = new Set(["text/html"]);

function text(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...pageHeaders("text/plain; charset=utf-8"), ...extra } });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } });
}

/** Encodes a tree path for a URL, segment by segment. */
export function encodeTreePath(path: string): string {
  return path
    .split("/")
    .map((s) => encodeURIComponent(s).replace(/'/g, "%27"))
    .join("/");
}

/** Main-origin URL that mints a reader token and redirects to the page (works whenever the reader is logged in). */
export function pageSessionUrl(path: string): string {
  return `${env.PUBLIC_URL}/api/page-session?path=${encodeURIComponent(path)}`;
}

function contentType(mime: string | null): string {
  const m = mime ?? "application/octet-stream";
  return m.startsWith("text/") || m === "application/json" || m === "image/svg+xml" || m === "application/xml" ? `${m}; charset=utf-8` : m;
}

interface Mode {
  actor: Actor;
  /** Extra read check for every file (reader tokens: the origin owner must be able to read it too). */
  alsoReadable?: (path: string) => Promise<boolean>;
  /** URL prefix + mapping from tree path to URL (null when unreachable in this mode). */
  url(path: string): string | null;
  /** HTML documents outside this subtree are not run on this origin. */
  documentRoot: string;
  /** Where to send a request for a document outside documentRoot. */
  foreignDocument(path: string): Response;
}

async function canRead(actor: Actor, path: string): Promise<boolean> {
  const r = await resolvePath(getDb(), actor, path);
  return !!r && !r.node.deletedAt && r.eff.canRead;
}

/** Serves the file or folder (index.html) at a tree path in the given mode. */
async function serveTreePath(path: string, mode: Mode, requestedUrlPath: string): Promise<Response> {
  const resolved = await resolvePath(getDb(), mode.actor, path);
  if (!resolved || resolved.node.deletedAt || !resolved.eff.canRead || (mode.alsoReadable && !(await mode.alsoReadable(path)))) {
    return text(404, `Not found: ${path} does not exist or is not readable here.`);
  }
  if (resolved.node.kind === "folder") {
    if (!requestedUrlPath.endsWith("/")) return redirect(`${requestedUrlPath}/`);
    const index = `${path === "/" ? "" : path}/index.html`;
    if (!(await canRead(mode.actor, index))) return text(404, `${path} has no index.html. Open a page file inside it.`);
    return serveTreePath(index, mode, requestedUrlPath + "index.html");
  }
  const mime = resolved.node.mimeType;
  const isDocument = mime !== null && HTML_TYPES.has(mime);
  if (isDocument && !isUnder(path, mode.documentRoot)) return mode.foreignDocument(path);
  if (isDocument) {
    const read = await readFile(mode.actor, path, { full: true });
    const ctx: RewriteContext = {
      dir: parentPath(path),
      url: mode.url,
      data: async (p) => {
        if (!mode.url(p)) return null;
        try {
          if (mode.alsoReadable && !(await mode.alsoReadable(p))) return null;
          const r = await readFile(mode.actor, p, { full: true });
          return r.text;
        } catch (err) {
          if (err instanceof FsError) return null;
          throw err;
        }
      },
    };
    const html = await rewriteHtml(read.text ?? "", ctx);
    return new Response(html, { headers: pageHeaders("text/html; charset=utf-8") });
  }
  const { read, data } = await readOriginal(mode.actor, path);
  const sandbox = mime === "image/svg+xml" && !isUnder(path, mode.documentRoot);
  return new Response(new Uint8Array(data), {
    headers: { ...pageHeaders(contentType(mime), { sandbox, cache: "private, max-age=60" }), ETag: `"${read.contentHash}"` },
  });
}

function splitFirst(rest: string): [string, string] {
  const i = rest.indexOf("/");
  return i < 0 ? [rest, ""] : [rest.slice(0, i), rest.slice(i)];
}

function decodePath(urlPath: string): string | null {
  try {
    return normalizePath(decodeURIComponent(urlPath || "/"));
  } catch {
    return null;
  }
}

/** Handles one request on a pages origin. `handle` is the subdomain. */
export async function handlePagesRequest(req: Request, handle: string): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return text(405, "Pages are read-only. Use an app to save data.");
  const url = new URL(req.url);
  const p = url.pathname;
  try {
    if (p.startsWith("/__u/")) return await serveReader(p, handle);
    if (p.startsWith("/__s/")) return await serveLink(p, handle);
    if (p.startsWith("/__sys/")) return await serveSystem(p, handle);
    if (p === "/cw.js") return new Response(cwJs(), { headers: pageHeaders("text/javascript; charset=utf-8", { cache: "no-cache" }) });
    if (p === "/favicon.ico") return new Response(null, { status: 404 });
    return text(404, `This is the pages origin of @${handle}. Open pages from ${env.PUBLIC_URL} or from a shared link.`);
  } catch (err) {
    if (err instanceof FsError) return text(err.code === "NOT_FOUND" || err.code === "FORBIDDEN" ? 404 : 400, err.message);
    throw err;
  }
}

async function serveReader(p: string, handle: string): Promise<Response> {
  const [rawToken, rest] = splitFirst(p.slice("/__u/".length));
  const path = decodePath(rest);
  if (!path) return text(400, "Malformed path.");
  const check = verifyReaderToken(rawToken);
  if (!check.ok) return check.expired ? redirect(pageSessionUrl(path)) : text(403, "Invalid page token. Open the page again from context-world.");
  const { token } = check;
  if (token.o !== handle) return redirect(pageSessionUrl(path));
  const owner = await getUserByHandle(handle);
  if (!owner) return text(404, `No root /${handle}.`);
  const reader = userActor(token.r);
  const ownerActor = userActor(owner.id);
  const prefix = `/__u/${rawToken}`;
  return serveTreePath(
    path,
    {
      actor: reader,
      // A page may only reach files its author can read too, so a page cannot read a reader's private files.
      alsoReadable: (x) => (isUnder(x, `/${handle}`) ? Promise.resolve(true) : canRead(ownerActor, x)),
      url: (x) => prefix + encodeTreePath(x),
      documentRoot: `/${handle}`,
      // Pages of other roots run on their own origin.
      foreignDocument: (x) => redirect(pageSessionUrl(x)),
    },
    p,
  );
}

async function serveLink(p: string, handle: string): Promise<Response> {
  const [shareToken, rest] = splitFirst(p.slice("/__s/".length));
  const link = await resolveShareLink(shareToken);
  if (!link || rootHandleOf(link.nodePath) !== handle) return text(404, "This link does not exist or was revoked.");
  if (link.access !== "read") return text(403, "This link only allows using an app, not reading files.");
  const linked = await resolvePath(getDb(), systemActor, link.nodePath);
  if (!linked) return text(404, "This link does not exist or was revoked.");
  const isFolder = linked.node.kind === "folder";
  const base = isFolder ? link.nodePath : parentPath(link.nodePath);
  if (!isFolder && (rest === "" || rest === "/")) return redirect(`/__s/${shareToken}/${encodeURIComponent(linked.node.name)}`);
  const rel = decodePath(rest);
  if (!rel) return text(400, "Malformed path.");
  const path = normalizePath(`${base}/${rel}`);
  const prefix = `/__s/${shareToken}`;
  const toUrl = (x: string): string | null => {
    if (isUnder(x, link.nodePath)) return prefix + encodeTreePath(x.slice(base.length) || "/");
    if (isUnder(x, "/system")) return `/__sys${encodeTreePath(x.slice("/system".length))}`;
    return null;
  };
  return serveTreePath(
    path,
    {
      actor: link.actor,
      url: toUrl,
      documentRoot: link.nodePath,
      foreignDocument: () => text(404, "That page is not part of this link."),
    },
    p,
  );
}

async function serveSystem(p: string, handle: string): Promise<Response> {
  const rel = decodePath(p.slice("/__sys".length));
  if (!rel) return text(400, "Malformed path.");
  const path = normalizePath(`/system${rel === "/" ? "" : rel}`);
  const toUrl = (x: string) => (isUnder(x, "/system") ? `/__sys${encodeTreePath(x.slice("/system".length))}` : null);
  return serveTreePath(
    path,
    {
      actor: systemActor,
      url: toUrl,
      // System pages run as documents only on the system origin, never on a user's origin.
      documentRoot: handle === "system" ? "/system" : "/__nowhere__",
      foreignDocument: (x) => redirect(`${pagesOrigin("system")}/__sys${encodeTreePath(x.slice("/system".length))}`),
    },
    p,
  );
}
