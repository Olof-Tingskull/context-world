// The internal host API (127.0.0.1:INTERNAL_PORT). The runner calls it on behalf of app code, with a host token
// that names the app and the caller. It is the only way app code reaches data.
import { getUserById } from "@cw/auth";
import { FsError, internal, mkdir, type NodeRow, systemActor } from "@cw/fs";
import * as sqlite from "@cw/sqlite";
import { findAppById } from "./registry";
import { verifyHostToken } from "./tokens";

const MAX_BODY = 1024 * 1024;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fail(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

async function ensureFolder(path: string, purpose: string): Promise<void> {
  if (await internal.getLiveNodeByPath(path)) return;
  await mkdir(systemActor, path, purpose, { via: "app" });
}

/** The database a scope points to: the app's shared data/db.sqlite, or the caller's appdata/<owner>--<app>/db.sqlite. */
async function databaseFor(appId: string, userId: string | null, scope: string): Promise<NodeRow> {
  const app = await findAppById(appId);
  if (!app) throw new FsError("NOT_FOUND", "The app no longer exists.");
  const { folder, meta } = app;
  if (scope === "shared") {
    await ensureFolder(`${folder.path}/data`, `Data of the app ${meta.name}, written by its server code`);
    return sqlite.ensureDatabase(`${folder.path}/data/db.sqlite`, `Shared database of the app ${meta.name}`);
  }
  if (scope === "me") {
    if (!userId) throw new FsError("FORBIDDEN", "ctx.me is null: this visitor is not logged in (public link). Use ctx.shared or ask them to log in with sys.login().");
    const user = await getUserById(userId);
    if (!user?.handle) throw new FsError("FORBIDDEN", "The caller has no root yet.");
    const dir = `/${user.handle}/appdata/${meta.owner}--${meta.slug}`;
    await ensureFolder(`/${user.handle}/appdata`, "Personal data stored by apps, one folder per app (<owner>--<app>)");
    await ensureFolder(dir, `Data the app ${meta.name} (by @${meta.owner}) keeps for @${user.handle}`);
    return sqlite.ensureDatabase(`${dir}/db.sqlite`, `Personal database of the app ${meta.name} for @${user.handle}`);
  }
  throw new FsError("INVALID", `Unknown database scope "${scope}".`);
}

export async function handleHostRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (req.method !== "POST") return fail(405, "INVALID", "POST only.");
  const token = verifyHostToken(req.headers.get("authorization")?.replace(/^Bearer\s+/i, ""));
  if (!token) return fail(401, "UNAUTHORIZED", "Missing or expired host token. Calls only work while the app function runs.");
  const raw = await req.text();
  if (raw.length > MAX_BODY) return fail(413, "TOO_LARGE", "Request larger than 1 MB.");
  let body: { scope?: string; op?: string; sql?: string; params?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "INVALID", "Invalid JSON.");
  }
  try {
    if (url.pathname === "/db") {
      const node = await databaseFor(token.a, token.u, String(body.scope));
      const params = body.params as sqlite.SqlParams | undefined;
      const sql = String(body.sql ?? "");
      if (body.op === "run") return json(200, { result: await sqlite.run(node, sql, params) });
      if (body.op === "all") return json(200, { result: await sqlite.all(node, sql, params) });
      if (body.op === "get") return json(200, { result: (await sqlite.get(node, sql, params)) ?? null });
      return fail(400, "INVALID", `Unknown db operation "${body.op}". Use run, all or get.`);
    }
    return fail(404, "NOT_FOUND", `Unknown host API ${url.pathname}.`);
  } catch (err) {
    if (err instanceof FsError) return fail(err.code === "FORBIDDEN" ? 403 : 400, err.code, err.message);
    console.error("[host] unexpected error", err);
    return fail(500, "INTERNAL", "Internal error in the host API.");
  }
}
