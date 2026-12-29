import type { AddressInfo } from "node:net";
import { appCalls, getDb } from "@cw/db";
import { reconcileApp, type AppMeta } from "@cw/controllers";
import { createShareLink, FsError, internal, mkdir, readFile, share, writeText } from "@cw/fs";
import { flushSnapshots } from "@cw/sqlite";
import { serve, type ServerType } from "@hono/node-server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRunnerApp } from "../../../apps/runner/src/server";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { appSessionTarget, grantByHost, handleAppRequest, handleHostRequest, signAppSession } from "./index";

let anna: TestUser;
let bob: TestUser;
let host: string;
let appId: string;
const servers: ServerType[] = [];

const SERVER = `
import { greet } from "./util";
export async function addEntry(args: { text: string }, ctx) {
  if (!args.text) throw new Error("text is required");
  await ctx.shared.db.run("create table if not exists entries (id integer primary key, who text, text text)");
  await ctx.shared.db.run("insert into entries (who, text) values (?, ?)", [ctx.me ? ctx.me.handle : "visitor", args.text]);
  return { ok: true, greeting: greet(ctx.me ? ctx.me.handle : "visitor") };
}
export async function list(_args, ctx) {
  await ctx.shared.db.run("create table if not exists entries (id integer primary key, who text, text text)");
  return ctx.shared.db.all("select who, text from entries order by id");
}
export async function saveNote(args: { note: string }, ctx) {
  await ctx.me.db.run("create table if not exists notes (note text)");
  await ctx.me.db.run("insert into notes values (?)", [args.note]);
  return ctx.me.db.get("select count(*) as n from notes");
}
export async function whoami(_a, ctx) { return ctx.me; }
export function spin() { for (;;) {} }
export async function escape(_a, ctx) { return ctx.shared.db.run("attach database '/etc/passwd' as x"); }
`;

function req(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  return handleAppRequest(new Request(`http://${host}.apps.localhost:4100${path}`, { ...init, headers }), host);
}

function call(fn: string, args: unknown, cookie?: string, extra: Record<string, string> = {}) {
  return req(`/__call/${fn}`, {
    method: "POST",
    cookie,
    headers: { origin: `http://${host}.apps.localhost:4100`, "x-cw-sys": "1", "content-type": "application/json", ...extra },
    body: JSON.stringify(args),
  });
}

// biome-ignore lint: test responses are loosely typed
const body = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const cookieFor = (userId: string) => `cw_app=${signAppSession({ u: userId, h: host })}`;

beforeAll(async () => {
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
  // In-process runner and host API on the test ports from vitest.config.ts.
  servers.push(serve({ fetch: handleHostRequest, port: 4298, hostname: "127.0.0.1" }));
  servers.push(serve({ fetch: createRunnerApp("http://127.0.0.1:4298").fetch, port: 4299, hostname: "127.0.0.1" }));
  const w = (path: string, content: string) => writeText(anna.actor, path, content, "new", { via: "mcp", purpose: "test" });
  await mkdir(anna.actor, "/anna/apps", "Apps", { via: "mcp" });
  await mkdir(anna.actor, "/anna/apps/Guest Book", "Guestbook app", { via: "mcp" });
  await mkdir(anna.actor, "/anna/apps/Guest Book/server", "Server code", { via: "mcp" });
  await mkdir(anna.actor, "/anna/apps/Guest Book/public", "Frontend", { via: "mcp" });
  await w("/anna/apps/Guest Book/app.json", JSON.stringify({ $schema: "sys:app@1", name: "Guestbook", description: "Sign it", icon: "📖" }));
  await w("/anna/apps/Guest Book/server/index.ts", SERVER);
  await w("/anna/apps/Guest Book/server/util.ts", `export const greet = (who: string): string => "Thanks, " + who + "!";`);
  await w("/anna/apps/Guest Book/public/index.html", '<!doctype html><script src="/sys.js"></script><h1>Guestbook</h1>');
  const folder = await internal.getLiveNodeByPath("/anna/apps/Guest Book");
  appId = folder!.id;
  const meta = (await reconcileApp(appId))!;
  host = meta.host;
});

afterAll(async () => {
  await flushSnapshots();
  for (const s of servers) s.close();
});

describe("app controller", () => {
  it("bundles server code and publishes status on the folder", async () => {
    const meta = (await internal.getNodeById(appId))!.meta as { app: AppMeta };
    expect(meta.app).toMatchObject({ status: "live", name: "Guestbook", slug: "guest-book", owner: "anna", host: "guest-book--anna", version: 1, error: null });
    expect(meta.app.functions.sort()).toEqual(["addEntry", "escape", "list", "saveNote", "spin", "whoami"]);
    // Same source: same bundle, same version.
    expect((await reconcileApp(appId))!.version).toBe(1);
  });

  it("reports build errors with file and line", async () => {
    await mkdir(anna.actor, "/anna/apps/broken", "Broken app", { via: "mcp" });
    await mkdir(anna.actor, "/anna/apps/broken/server", "Server", { via: "mcp" });
    await writeText(anna.actor, "/anna/apps/broken/app.json", JSON.stringify({ $schema: "sys:app@1", name: "Broken" }), "new", { via: "mcp", purpose: "manifest" });
    await writeText(anna.actor, "/anna/apps/broken/server/index.ts", 'import x from "lodash";\nexport const a = (n: number) => n +;\n', "new", { via: "mcp", purpose: "bad" });
    const meta = (await reconcileApp((await internal.getLiveNodeByPath("/anna/apps/broken"))!.id))!;
    expect(meta.status).toBe("error");
    expect(meta.error).toContain("/anna/apps/broken/server/index.ts:");
  });
});

describe("app origin", () => {
  it("requires login for the frontend and serves public/ to users who may use the app", async () => {
    const anon = await req("/");
    expect(anon.status).toBe(302);
    expect(anon.headers.get("location")).toBe("/__login?return=%2F");
    const res = await req("/", { cookie: cookieFor(anna.id) });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<h1>Guestbook</h1>");
    expect(res.headers.get("content-security-policy")).toContain("connect-src 'self' https://cdn.jsdelivr.net");
    expect((await req("/sys.js")).status).toBe(200);
    expect((await req("/../server/index.ts", { cookie: cookieFor(anna.id) })).status).toBe(404);
  });

  it("opens only the manifest and icons to anyone, for home screens", async () => {
    const w = (path: string, text: string) => writeText(anna.actor, `/anna/apps/Guest Book/public/${path}`, text, "new", { via: "mcp", purpose: "test" });
    await mkdir(anna.actor, "/anna/apps/Guest Book/public/icons", "Icons", { via: "mcp" });
    await w("manifest.json", '{"name":"Guestbook"}');
    await w("icons/icon.svg", "<svg/>");
    await w("icons/notes.txt", "private");
    for (const path of ["/manifest.json", "/icons/icon.svg"]) {
      const res = await req(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    }
    expect((await req("/icons/missing.png")).status).toBe(404);
    for (const path of ["/icons/notes.txt", "/icons/", "/icons/..%2findex.html", "/icons/..%2f..%2fserver%2findex.svg", "/index.html"]) expect((await req(path)).status, path).toBe(302);
  });

  it("refuses users without use access until shared, then gives them use but not read", async () => {
    expect((await req("/", { cookie: cookieFor(bob.id) })).status).toBe(403);
    expect((await call("list", {}, cookieFor(bob.id))).status).toBe(403);
    await share(anna.actor, "/anna/apps/Guest Book", { type: "everyone" }, "use");
    expect((await req("/", { cookie: cookieFor(bob.id) })).status).toBe(200);
    // use never allows reading files through the file system
    await expect(readFile(bob.actor, "/anna/apps/Guest Book/server/index.ts")).rejects.toBeInstanceOf(FsError);
  });

  it("runs server functions with shared data and logs every call", async () => {
    const r1 = await call("addEntry", { text: "Hello from Anna" }, cookieFor(anna.id));
    expect(await body(r1)).toEqual({ result: { ok: true, greeting: "Thanks, anna!" } });
    await call("addEntry", { text: "Hi, Bob here" }, cookieFor(bob.id));
    const list = await body(call("list", {}, cookieFor(bob.id)));
    expect(list.result).toEqual([
      { who: "anna", text: "Hello from Anna" },
      { who: "bob", text: "Hi, Bob here" },
    ]);
    const bad = await call("addEntry", { text: "" }, cookieFor(bob.id));
    expect(bad.status).toBe(400);
    expect((await body(bad)).error.message).toBe("text is required");
    const logged = await getDb().select().from(appCalls).where(eq(appCalls.appNodeId, appId));
    expect(logged.length).toBeGreaterThanOrEqual(4);
    expect(logged.some((l) => !l.ok && l.error?.includes("text is required"))).toBe(true);
    // Bob cannot read the shared data file through the file system.
    await expect(readFile(bob.actor, "/anna/apps/Guest Book/data/db.sqlite")).rejects.toBeInstanceOf(FsError);
  });

  it("keeps personal data in the caller's own appdata", async () => {
    const res = await body(call("saveNote", { note: "secret" }, cookieFor(bob.id)));
    expect(res.result).toEqual({ n: 1 });
    await flushSnapshots();
    const file = await readFile(bob.actor, "/bob/appdata/anna--guest-book/db.sqlite");
    expect(file.text).toContain("notes");
    await expect(readFile(anna.actor, "/bob/appdata/anna--guest-book/db.sqlite")).rejects.toBeInstanceOf(FsError);
  });

  it("blocks cross-site calls, sandbox escapes and endless loops", async () => {
    expect((await call("list", {}, cookieFor(bob.id), { origin: "http://evil.localhost" })).status).toBe(403);
    expect((await call("list", {}, cookieFor(bob.id), { "x-cw-sys": "" })).status).toBe(403);
    expect((await call("list", {}, undefined)).status).toBe(401);
    const esc = await body(call("escape", {}, cookieFor(anna.id)));
    expect(esc.error.code).toBe("FORBIDDEN");
    const spin = await call("spin", {}, cookieFor(anna.id));
    expect(spin.status).toBe(504);
    expect((await call("nope", {}, cookieFor(anna.id))).status).toBe(404);
  }, 20_000);

  it("lets public-link visitors use the app without a user (ctx.me is null)", async () => {
    const link = await createShareLink(anna.actor, "/anna/apps/Guest Book", "use");
    const enter = await req(`/?link=${link.token}`);
    expect(enter.status).toBe(302);
    const cookie = enter.headers.get("set-cookie")!.split(";")[0]!;
    expect((await body(call("whoami", {}, cookie))).result).toBeNull();
    const me = await body(req("/__me", { cookie }));
    expect(me).toMatchObject({ user: null, via: "link", app: { name: "Guestbook" } });
    // ctx.me is null, so app code that needs a user fails in the sandbox before reaching any data.
    const res = await body(call("saveNote", { note: "x" }, cookie));
    expect(res.error).toMatchObject({ code: "APP_ERROR", message: "cannot read property 'db' of null" });
  });
});

describe("login handshake", () => {
  it("asks for consent once, then hands over a one-time code", async () => {
    const carl = await createUser("carl");
    expect(await appSessionTarget(null, host, "/x")).toContain("/login?return=");
    const first = await appSessionTarget(carl, host, "/x");
    expect(first).toContain("/apps/consent?host=guest-book--anna");
    await grantByHost(carl.id, host);
    const target = new URL(await appSessionTarget(carl, host, "/x"));
    expect(target.host).toBe("guest-book--anna.apps.localhost:4100");
    const done = await req(target.pathname + target.search);
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe("/x");
    expect(done.headers.get("set-cookie")).toMatch(/^cw_app=.+HttpOnly; SameSite=Lax/);
    // A code works once.
    expect((await req(target.pathname + target.search)).status).toBe(400);
    // The owner needs no consent.
    expect(await appSessionTarget(anna, host, "/")).toContain("/__session?code=");
  });
});
