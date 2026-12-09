// App origins: http://<slug>--<owner>.<APPS_DOMAIN>. Serves public/, /sys.js, the login handshake and /__call.
import { getUserById } from "@cw/auth";
import { appsOrigin, env } from "@cw/config";
import { type Actor, FsError, internal, isUnder, normalizePath, resolveShareLink, userActor } from "@cw/fs";
import { pageHeaders } from "@cw/pages";
import { type Caller, callApp } from "./calls";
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

const STATUS_FOR: Record<string, number> = { INVALID: 400, APP_ERROR: 400, NOT_FOUND: 404, FORBIDDEN: 403, TOO_LARGE: 413, TIMEOUT: 504, APP_NOT_READY: 503, NO_SERVER: 404 };

export async function handleAppRequest(req: Request, host: string): Promise<Response> {
  const app = await findApp(host);
  if (!app) return html(404, "No app here", `There is no app at this address. Apps live at &lt;app&gt;--&lt;owner&gt;.${esc(env.APPS_DOMAIN)}.`);
  const url = new URL(req.url);
  const path = url.pathname;
  const origin = appsOrigin(host);

  if (path === "/sys.js") return new Response(SYS_JS, { headers: headers("text/javascript; charset=utf-8", { "Cache-Control": "public, max-age=300" }) });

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
    const res = await callApp(app, visitor.caller, fn, args);
    if (res.ok) return json(200, { result: res.result }, { "Cache-Control": "no-store" });
    return json(STATUS_FOR[res.error.code] ?? 502, { error: res.error }, { "Cache-Control": "no-store" });
  }

  if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: { code: "INVALID", message: "Only GET for files; use sys.call for server functions." } });
  if (!visitor) return redirect(`/__login?return=${encodeURIComponent(path + url.search)}`);
  if (!allowed) return html(403, "No access", `You do not have access to ${esc(app.meta.name)}. Ask @${esc(app.meta.owner)} to share it with you.`);
  return serveStatic(app, path);
}

async function serveStatic(app: AppRecord, urlPath: string): Promise<Response> {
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
  return new Response(new Uint8Array(bytes), { headers: headers(type, { "Cache-Control": "no-cache" }) });
}
