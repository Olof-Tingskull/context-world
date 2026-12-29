// App origins: http://<slug>--<owner>.<APPS_DOMAIN>. Serves public/, /sys.js, the login handshake and /__call.
import { getUserById } from "@cw/auth";
import { appsOrigin, env } from "@cw/config";
import { type Actor, FsError, internal, isUnder, normalizePath, resolveShareLink, userActor } from "@cw/fs";
import { pageHeaders } from "@cw/pages";
import { type Caller, type CallResult, callApp } from "./calls";
import { findFile, listFiles, MAX_FILE_BYTES, receiveFile } from "./files";
import { recordKeyUse, verifyAppKey } from "./keys";
import { type AppRecord, canUseApp, findApp } from "./registry";
import { SYS_JS } from "./sysjs";
import { redeemLoginCode, signAppSession, verifyAppSession, APP_SESSION_TTL_MS } from "./tokens";

const COOKIE = "cw_app";
const calls = new Map<string, { start: number; count: number }>();
const CALLS_PER_MINUTE = 120;

function rateLimited(key: string): boolean {
  const now = Date.now();
  const w = calls.get(key);
  if (!w || now - w.start > 60_000) {
    calls.set(key, { start: now, count: 1 });
    if (calls.size > 20_000) for (const [k, v] of calls) if (now - v.start > 60_000) calls.delete(k);
    return false;
  }
  return ++w.count > CALLS_PER_MINUTE;
}

function headers(contentType: string, extra: Record<string, string> = {}): Record<string, string> {
  return { ...pageHeaders(contentType, { app: true }), ...extra };
}

function html(status: number, title: string, body: string): Response {
  const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:15px system-ui;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#292524"><h1 style="font-size:1.2rem">${esc(title)}</h1><p>${body}</p></body>`;
  return new Response(page, { status, headers: headers("text/html; charset=utf-8") });
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: headers("application/json; charset=utf-8", extra) });
}

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...extra } });
}

function cookieHeader(value: string, maxAgeMs: number): string {
  const secure = env.ORIGIN_SCHEME === "https" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`;
}

function readCookie(req: Request): string | null {
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return null;
}

/** A path on this origin to return to after login: same-origin, absolute path only. */
export function safeReturn(raw: string | null | undefined): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/\\") ? raw : "/";
}

interface Visitor {
  actor: Actor;
  caller: Caller;
  via: "user" | "link";
}

async function visitorFor(req: Request, app: AppRecord, host: string): Promise<Visitor | null> {
  const session = verifyAppSession(readCookie(req), host);
  if (!session) return null;
  if (session.u) {
    const user = await getUserById(session.u);
    if (!user?.handle) return null;
    return { actor: userActor(user.id), caller: { userId: user.id, handle: user.handle, name: user.name }, via: "user" };
  }
  const link = await resolveShareLink(session.l!);
  if (!link || !isUnder(app.folder.path, link.nodePath)) return null;
  return { actor: link.actor, caller: { userId: null, handle: null, name: null }, via: "link" };
}

const STATUS_FOR: Record<string, number> = { INVALID: 400, APP_ERROR: 400, NOT_FOUND: 404, FORBIDDEN: 403, TOO_LARGE: 413, TIMEOUT: 504, APP_NOT_READY: 503, NO_SERVER: 404, UNSUPPORTED: 415, BUSY: 503, RUNNER_UNAVAILABLE: 503 };

/**
 * What a phone or browser fetches to show the app as a tab or on the home screen. It does so without the login cookie,
 * so these few files are open to anyone: public/manifest.json and images directly in public/icons/.
 */
const OPEN_FILES = /^\/(manifest\.json|icons\/[\w-]+\.(png|svg|webp))$/;

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_API_BYTES = 1024 * 1024 + 1024;
const MAX_FILES_PER_REQUEST = 20;
const MAX_UPLOAD_BYTES = 3 * MAX_FILE_BYTES;

function callResponse(res: CallResult): Response {
  if (res.ok) return json(200, { result: res.result }, NO_STORE);
  return json(STATUS_FOR[res.error.code] ?? 502, { error: res.error }, NO_STORE);
}

function errorJson(err: unknown): Response {
  if (!(err instanceof FsError)) throw err;
  return json(STATUS_FOR[err.code] ?? 400, { error: { code: err.code, message: err.message } }, NO_STORE);
}

/** Reads a request body, giving up as soon as it is larger than `max`. */
async function readBody(req: Request, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () => new FsError("TOO_LARGE", `The request is larger than ${Math.floor(max / 1024 / 1024)} MB. Send it in smaller parts.`);
  if (Number(req.headers.get("content-length") ?? 0) > max) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > max) throw tooLarge();
      chunks.push(chunk);
    }
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** POST /__files: stores every file in a multipart form (any field name). One bad file does not stop the others. */
async function receiveFiles(req: Request, app: AppRecord, sender: { userId: string | null; keyName: string | null }): Promise<{ response: Response; error: string | null }> {
  const refuse = (err: unknown) => ({ response: errorJson(err), error: (err as Error).message });
  let files: File[];
  try {
    const type = req.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("multipart/form-data")) throw new FsError("INVALID", "Send the files as multipart/form-data, e.g. curl -F file=@receipt.jpg.");
    const body = await readBody(req, MAX_UPLOAD_BYTES);
    const form = await new Response(body, { headers: { "content-type": type } }).formData().catch(() => {
      throw new FsError("INVALID", "The multipart form could not be read.");
    });
    files = [...form.values()].filter((v): v is File => typeof v !== "string");
    if (!files.length) throw new FsError("INVALID", "The form has no files.");
    if (files.length > MAX_FILES_PER_REQUEST) throw new FsError("INVALID", `Send at most ${MAX_FILES_PER_REQUEST} files at a time.`);
  } catch (err) {
    return refuse(err);
  }
  const again = new URL(req.url).searchParams.get("again") === "1";
  const results: Record<string, unknown>[] = [];
  const errors: string[] = [];
  for (const f of files) {
    try {
      results.push({ ...(await receiveFile(app, sender, f.name, new Uint8Array(await f.arrayBuffer()), again)) });
    } catch (err) {
      if (!(err instanceof FsError)) throw err;
      if (files.length === 1) return refuse(err);
      errors.push(err.message);
      results.push({ name: f.name, error: err.message });
    }
  }
  return { response: json(200, { files: results }, NO_STORE), error: errors.length ? errors.join(" ") : null };
}

/** Requests with a service key: POST /__api/<fn> and POST /__files. */
async function handleKeyRequest(req: Request, app: AppRecord, host: string, path: string): Promise<Response> {
  const key = await verifyAppKey(app, req.headers.get("authorization"));
  if (!key) return json(401, { error: { code: "UNAUTHORIZED", message: "Send a valid service key for this app: Authorization: Bearer cwk_... The app's owner creates keys on the app's folder in context-world." } }, NO_STORE);
  if (req.method !== "POST") return json(405, { error: { code: "INVALID", message: "Use POST." } }, NO_STORE);
  if (rateLimited(`${host}:key:${key.id}`)) return json(429, { error: { code: "RATE_LIMITED", message: "Too many calls. Wait a minute." } }, NO_STORE);

  if (path === "/__files") {
    const { response, error } = await receiveFiles(req, app, { userId: null, keyName: key.name });
    await recordKeyUse(key.id, error);
    return response;
  }
  const fn = path.slice("/__api/".length);
  const open = app.meta.api ?? [];
  if (!open.includes(fn)) {
    const message = `${app.meta.name} does not open "${fn.slice(0, 64)}" to service keys. Open: ${open.join(", ") || "none"} ("api" in app.json).`;
    await recordKeyUse(key.id, message);
    return json(404, { error: { code: "NOT_FOUND", message } }, NO_STORE);
  }
  let args: unknown;
  try {
    const text = new TextDecoder().decode(await readBody(req, MAX_API_BYTES));
    args = text ? JSON.parse(text) : {};
  } catch (err) {
    const e = err instanceof FsError ? err : new FsError("INVALID", "The request body must be JSON.");
    await recordKeyUse(key.id, e.message);
    return errorJson(e);
  }
  const res = await callApp(app, { userId: null, handle: null, name: null, service: { name: key.name } }, fn, args);
  await recordKeyUse(key.id, res.ok ? null : `${res.error.code}: ${res.error.message}`);
  return callResponse(res);
}

export async function handleAppRequest(req: Request, host: string): Promise<Response> {
  const app = await findApp(host);
  if (!app) return html(404, "No app here", `There is no app at this address. Apps live at &lt;app&gt;--&lt;owner&gt;.${esc(env.APPS_DOMAIN)}.`);
  const url = new URL(req.url);
  const path = url.pathname;
  const origin = appsOrigin(host);

  if (path === "/sys.js") return new Response(SYS_JS, { headers: headers("text/javascript; charset=utf-8", { "Cache-Control": "public, max-age=300" }) });

  if (path.startsWith("/__api/") || (path === "/__files" && req.headers.has("authorization"))) return handleKeyRequest(req, app, host, path);

  if (path === "/__login") {
    const back = safeReturn(url.searchParams.get("return"));
    return redirect(`${env.PUBLIC_URL}/api/app-session?host=${encodeURIComponent(host)}&return=${encodeURIComponent(back)}`);
  }

  if (path === "/__session") {
    const userId = redeemLoginCode(url.searchParams.get("code"), host);
    if (!userId) return html(400, "Login link expired", `That login link was already used or has expired. <a href="/__login">Log in again</a>.`);
    return redirect(safeReturn(url.searchParams.get("return")), { "Set-Cookie": cookieHeader(signAppSession({ u: userId, h: host }), APP_SESSION_TTL_MS) });
  }

  if (path === "/__logout") return redirect("/__bye", { "Set-Cookie": cookieHeader("", 0) });
  if (path === "/__bye") return html(200, "Logged out", `You left ${esc(app.meta.name)}. <a href="/__login">Log in again</a>.`);

  // A public link: remember it in this origin's cookie, then continue without the token in the URL.
  const linkToken = url.searchParams.get("link");
  if (linkToken && (req.method === "GET" || req.method === "HEAD")) {
    const link = await resolveShareLink(linkToken);
    if (!link || !isUnder(app.folder.path, link.nodePath)) return html(404, "Link not valid", "This link does not exist or was revoked.");
    url.searchParams.delete("link");
    return redirect(url.pathname + url.search, { "Set-Cookie": cookieHeader(signAppSession({ l: linkToken, h: host }), APP_SESSION_TTL_MS) });
  }

  if (OPEN_FILES.test(path) && (req.method === "GET" || req.method === "HEAD")) return serveStatic(app, path, "public, max-age=3600");

  const visitor = await visitorFor(req, app, host);
  const allowed = visitor ? await canUseApp(visitor.actor, app) : false;
  const appInfo = { name: app.meta.name, description: app.meta.description, icon: app.meta.icon, owner: app.meta.owner, version: app.meta.version };

  if (path === "/__me") {
    return json(200, { user: allowed && visitor?.caller.userId ? { handle: visitor.caller.handle, name: visitor.caller.name } : null, via: allowed ? visitor!.via : null, app: appInfo }, { "Cache-Control": "no-store" });
  }

  if (path.startsWith("/__call/")) {
    if (req.method !== "POST") return json(405, { error: { code: "INVALID", message: "Use POST (sys.call does this)." } });
    // CSRF: same-origin requests only, with a header a cross-site form cannot send.
    if (req.headers.get("origin") !== origin || req.headers.get("x-cw-sys") !== "1") {
      return json(403, { error: { code: "FORBIDDEN", message: "Calls must come from this app's own pages through sys.call." } });
    }
    if (!visitor) return json(401, { error: { code: "LOGIN_REQUIRED", message: "Log in first (sys.login())." } });
    if (!allowed) return json(403, { error: { code: "FORBIDDEN", message: `You do not have access to ${app.meta.name}.` } });
    if (rateLimited(`${host}:${visitor.caller.userId ?? `link:${readCookie(req)?.slice(0, 40)}`}`)) {
      return json(429, { error: { code: "RATE_LIMITED", message: "Too many calls. Wait a minute." } });
    }
    let args: unknown;
    try {
      const text = await req.text();
      args = text ? JSON.parse(text) : {};
    } catch {
      return json(400, { error: { code: "INVALID", message: "The request body must be JSON." } });
    }
    let fn: string;
    try {
      fn = decodeURIComponent(path.slice("/__call/".length));
    } catch {
      return json(400, { error: { code: "INVALID", message: "Malformed function name." } });
    }
    return callResponse(await callApp(app, visitor.caller, fn, args));
  }

  if (path === "/__files" || path.startsWith("/__files/")) {
    const userId = visitor?.caller.userId;
    if (!userId) return json(401, { error: { code: "LOGIN_REQUIRED", message: "Log in first (sys.login()). Files need a logged-in user." } }, NO_STORE);
    if (!allowed) return json(403, { error: { code: "FORBIDDEN", message: `You do not have access to ${app.meta.name}.` } }, NO_STORE);
    if (path !== "/__files") {
      const node = await findFile(app, userId, path.slice("/__files/".length));
      if (!node) return json(404, { error: { code: "NOT_FOUND", message: "No such file." } }, NO_STORE);
      const inline = node.fileKind === "image" || node.fileKind === "pdf";
      return new Response(new Uint8Array(await internal.readCurrentBytes(node)), { headers: headers(inline ? node.mimeType! : "text/plain; charset=utf-8", { "Cache-Control": "private, no-cache" }) });
    }
    if (req.method === "GET") return json(200, { files: await listFiles(app, userId) }, NO_STORE);
    if (req.method !== "POST") return json(405, { error: { code: "INVALID", message: "Use GET or POST (sys.files and sys.upload do this)." } });
    if (req.headers.get("origin") !== origin || req.headers.get("x-cw-sys") !== "1") {
      return json(403, { error: { code: "FORBIDDEN", message: "Uploads must come from this app's own pages through sys.upload." } });
    }
    if (rateLimited(`${host}:files:${userId}`)) return json(429, { error: { code: "RATE_LIMITED", message: "Too many uploads. Wait a minute." } }, NO_STORE);
    return (await receiveFiles(req, app, { userId, keyName: null })).response;
  }

  if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: { code: "INVALID", message: "Only GET for files; use sys.call for server functions." } });
  if (!visitor) return redirect(`/__login?return=${encodeURIComponent(path + url.search)}`);
  if (!allowed) return html(403, "No access", `You do not have access to ${esc(app.meta.name)}. Ask @${esc(app.meta.owner)} to share it with you.`);
  return serveStatic(app, path);
}

async function serveStatic(app: AppRecord, urlPath: string, cache = "private, no-cache"): Promise<Response> {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    return html(400, "Bad path", "Malformed path.");
  }
  if (rel.endsWith("/")) rel += "index.html";
  let treePath: string;
  try {
    treePath = normalizePath(`${app.folder.path}/public${rel}`);
  } catch (err) {
    return html(400, "Bad path", esc(err instanceof FsError ? err.message : "Malformed path."));
  }
  const node = await internal.getLiveNodeByPath(treePath);
  if (!node) {
    if (rel === "/index.html") {
      return html(200, app.meta.name, `This app has no <code>public/index.html</code> yet.${app.meta.status === "error" ? ` Build error: <pre>${esc(app.meta.error ?? "")}</pre>` : ""}`);
    }
    return html(404, "Not found", `${esc(rel)} is not part of this app.`);
  }
  if (node.kind === "folder") return redirect(`${urlPath}/`);
  const bytes = await internal.readCurrentBytes(node);
  const mime = node.mimeType ?? "application/octet-stream";
  const type = mime.startsWith("text/") || mime === "application/json" || mime === "image/svg+xml" ? `${mime}; charset=utf-8` : mime;
  return new Response(new Uint8Array(bytes), { headers: headers(type, { "Cache-Control": cache }) });
}
