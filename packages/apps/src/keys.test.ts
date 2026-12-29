import { appCalls, appKeys, getDb } from "@cw/db";
import { reconcileApp } from "@cw/controllers";
import { internal, mkdir, share, writeText } from "@cw/fs";
import { drain } from "@cw/jobs";
import { flushSnapshots } from "@cw/sqlite";
import { serve, type ServerType } from "@hono/node-server";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRunnerApp } from "../../../apps/runner/src/server";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { appAlerts, appHandlers, createAppKey, handleAppRequest, handleHostRequest, listAppKeys, markSilentKeys, removeAppKey, signAppSession } from "./index";

const APP = "/anna/apps/collector";
const SERVER = `
export async function ingest(args, ctx) {
  if (!Array.isArray(args.rows)) throw new Error("rows must be a list");
  await ctx.shared.db.run("create table if not exists rows (source text, v text)");
  for (const v of args.rows) await ctx.shared.db.run("insert into rows values (?, ?)", [ctx.service ? ctx.service.name : "user", v]);
  return { saved: args.rows.length, me: ctx.me };
}
export async function readAll(_a, ctx) { return ctx.shared.db.all("select source, v from rows order by v"); }
export async function mine(_a, ctx) { return ctx.me ? ctx.me.handle : null; }
export async function onFile(file, ctx) {
  if (file.text === "bad") throw new Error("I cannot read this");
  return { name: file.name, text: file.text, from: ctx.service ? ctx.service.name : ctx.me.handle };
}
`;

let anna: TestUser;
let bob: TestUser;
let host: string;
let otherHost: string;
let appId: string;
const servers: ServerType[] = [];

const req = (path: string, init: RequestInit = {}, h = host) => handleAppRequest(new Request(`http://${h}.apps.localhost:4100${path}`, init), h);
// biome-ignore lint: test responses are loosely typed
const body = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const withKey = (key: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${key}`, ...extra });
const post = (key: string, fn: string, args: unknown, h = host) => req(`/__api/${fn}`, { method: "POST", headers: withKey(key), body: JSON.stringify(args) }, h);
const session = (u: TestUser) => ({ cookie: `cw_app=${signAppSession({ u: u.id, h: host })}`, origin: `http://${host}.apps.localhost:4100`, "x-cw-sys": "1" });

function form(...files: [string, string | Uint8Array<ArrayBuffer>][]): FormData {
  const f = new FormData();
  for (const [name, content] of files) f.append("files", new File([content], name), name);
  return f;
}

async function makeApp(path: string, manifest: Record<string, unknown>, server = SERVER) {
  await mkdir(anna.actor, path, "Test app", { via: "mcp" });
  await mkdir(anna.actor, `${path}/server`, "Server", { via: "mcp" });
  await writeText(anna.actor, `${path}/server/index.ts`, server, "new", { via: "mcp", purpose: "server" });
  await writeText(anna.actor, `${path}/app.json`, JSON.stringify({ $schema: "sys:app@1", name: "Collector", ...manifest }), "new", { via: "mcp", purpose: "manifest" });
  const id = (await internal.getLiveNodeByPath(path))!.id;
  return { id, meta: (await reconcileApp(id))! };
}

beforeAll(async () => {
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
  servers.push(serve({ fetch: handleHostRequest, port: 4298, hostname: "127.0.0.1" }));
  servers.push(serve({ fetch: createRunnerApp("http://127.0.0.1:4298").fetch, port: 4299, hostname: "127.0.0.1" }));
  await mkdir(anna.actor, "/anna/apps", "Apps", { via: "mcp" });
  const a = await makeApp(APP, { api: ["ingest"], files: { handler: "onFile" } });
  appId = a.id;
  host = a.meta.host;
  otherHost = (await makeApp("/anna/apps/other", { api: ["ingest"] })).meta.host;
  await share(anna.actor, APP, { type: "everyone" }, "use");
});

afterAll(async () => {
  await flushSnapshots();
  for (const s of servers) s.close();
});

describe("service keys", () => {
  it("lets only the app's owner manage keys, and never stores or lists the key itself", async () => {
    await expect(createAppKey(bob.actor, APP, { name: "x" })).rejects.toThrow(/Only the owner/);
    await expect(createAppKey(anna.actor, APP, { name: "Bad name!" })).rejects.toThrow(/lowercase/);
    await expect(createAppKey(anna.actor, "/anna/apps", { name: "x" })).rejects.toThrow(/not an app/);
    const { key, info } = await createAppKey(anna.actor, APP, { name: "bank" });
    await expect(createAppKey(anna.actor, APP, { name: "bank" })).rejects.toThrow(/already has a key/);
    expect(JSON.stringify([info, await listAppKeys(anna.actor, APP), await getDb().select().from(appKeys)])).not.toContain(key);
    await expect(removeAppKey(bob.actor, info.id)).rejects.toThrow(/Only the owner/);
  });

  it("opens only the functions in api, as ctx.service and never as a user", async () => {
    const { key } = await createAppKey(anna.actor, APP, { name: "swedbank" });
    const ok = await post(key, "ingest", { rows: ["a", "b"] });
    expect(ok.status).toBe(200);
    expect(await body(ok)).toEqual({ result: { saved: 2, me: null } });
    const closed = await post(key, "readAll", {});
    expect(closed.status).toBe(404);
    expect((await body(closed)).error.message).toContain('does not open "readAll"');
    // A key does not open the frontend, the browser's call route or the file list.
    expect((await req("/", { headers: withKey(key) })).status).toBe(302);
    expect((await req("/__call/readAll", { method: "POST", headers: { ...withKey(key), origin: `http://${host}.apps.localhost:4100`, "x-cw-sys": "1" }, body: "{}" })).status).toBe(401);
    expect((await req("/__files", { headers: withKey(key) })).status).toBe(405);
    const rows = await body(req("/__call/readAll", { method: "POST", headers: session(anna), body: "{}" }));
    expect(rows.result).toEqual([{ source: "swedbank", v: "a" }, { source: "swedbank", v: "b" }]);
    const logged = await getDb().select().from(appCalls).where(eq(appCalls.appNodeId, appId));
    expect(logged.some((l) => l.keyName === "swedbank" && l.callerId === null && l.fn === "ingest" && l.ok)).toBe(true);
  });

  it("refuses missing, wrong, removed and other apps' keys, and bad bodies", async () => {
    const { key, info } = await createAppKey(anna.actor, APP, { name: "temp" });
    expect((await req("/__api/ingest", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await post("cwk_nope", "ingest", {})).status).toBe(401);
    expect((await post(key, "ingest", { rows: [] }, otherHost)).status).toBe(401);
    expect((await req("/__api/ingest", { method: "POST", headers: withKey(key), body: "{oops" })).status).toBe(400);
    expect((await req("/__api/ingest", { method: "POST", headers: withKey(key), body: `"${"x".repeat(1_100_000)}"` })).status).toBe(413);
    expect((await req("/__api/ingest", { headers: withKey(key) })).status).toBe(405);
    await removeAppKey(anna.actor, info.id);
    expect((await post(key, "ingest", { rows: [] })).status).toBe(401);
  });

  it("reports app.json that opens a function the server does not export", async () => {
    const { meta } = await makeApp("/anna/apps/typo", { api: ["ingset"] });
    expect(meta).toMatchObject({ status: "error" });
    expect(meta.error).toContain("ingset");
  });
});

describe("the watch", () => {
  it("marks a key silent once, shows it to the owner, and clears it on the next delivery", async () => {
    const { key, info } = await createAppKey(anna.actor, APP, { name: "daily", expectEveryHours: 24 });
    expect(await markSilentKeys()).toEqual([]);
    await getDb().update(appKeys).set({ createdAt: sql`now() - interval '25 hours'` }).where(eq(appKeys.id, info.id));
    expect((await markSilentKeys()).map((k) => k.name)).toEqual(["daily"]);
    expect(await markSilentKeys()).toEqual([]);
    expect((await appAlerts(anna.id)).map((a) => a.message)).toEqual(["daily has never delivered data to Collector (expected every 24 h)."]);
    expect(await appAlerts(bob.id)).toEqual([]);
    // A failed call is not a delivery; it explains the silence.
    expect((await post(key, "ingest", {})).status).toBe(400);
    expect((await appAlerts(anna.id))[0]!.message).toContain("rows must be a list");
    await post(key, "ingest", { rows: [] });
    expect(await appAlerts(anna.id)).toEqual([]);
  });
});

describe("files sent to an app", () => {
  it("stores the original, runs the handler in the background and reports the result", async () => {
    const { key } = await createAppKey(anna.actor, APP, { name: "phone" });
    // "Å" in Windows-1252, as bank exports often are.
    const sent = await body(req("/__files", { method: "POST", headers: withKey(key), body: form(["Köp.CSV", new Uint8Array([0xc5, 0x3b, 0x31])]) }));
    expect(sent.files).toMatchObject([{ name: "Köp.csv", status: "queued", duplicate: false }]);
    await drain(appHandlers);
    const files = (await body(req("/__files", { headers: session(anna) }))).files;
    expect(files).toMatchObject([{ name: "Köp.csv", status: "done", result: { text: "Å;1", from: "phone" } }]);
    const again = await body(req("/__files", { method: "POST", headers: withKey(key), body: form(["other.csv", new Uint8Array([0xc5, 0x3b, 0x31])]) }));
    expect(again.files).toMatchObject([{ id: files[0].id, duplicate: true, status: "done" }]);
    const reread = await body(req("/__files?again=1", { method: "POST", headers: withKey(key), body: form(["other.csv", new Uint8Array([0xc5, 0x3b, 0x31])]) }));
    expect(reread.files).toMatchObject([{ id: files[0].id, duplicate: false, status: "queued" }]);
    await drain(appHandlers);
    const node = (await internal.getNodeById(files[0].id))!;
    expect(node.path).toMatch(/^\/anna\/apps\/collector\/data\/files\/Köp-[0-9a-f]{8}\.csv$/);
  });

  it("shows people only their own files, except the owner", async () => {
    const res = await body(req("/__files", { method: "POST", headers: session(bob), body: form(["bob.txt", "hi"], ["bob.docx", "PK\u0003\u0004"]) }));
    expect(res.files[0]).toMatchObject({ name: "bob.txt", status: "queued" });
    expect(res.files[1].error).toContain("cannot be uploaded");
    await drain(appHandlers);
    const list = async (u: TestUser) => (await body(req("/__files", { headers: session(u) }))).files;
    expect((await list(bob)).map((f: { name: string }) => f.name)).toEqual(["bob.txt"]);
    const all = await list(anna);
    expect(all).toHaveLength(2);
    const annas = all.find((f: { name: string }) => f.name !== "bob.txt");
    expect((await req(`/__files/${annas.id}`, { headers: session(bob) })).status).toBe(404);
    const raw = await req(`/__files/${annas.id}`, { headers: session(anna) });
    expect(raw.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await raw.text()).toBe("Å;1");
  });

  it("reports handler errors and unreadable images, and refuses cross-site uploads", async () => {
    const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));
    await req("/__files", { method: "POST", headers: session(anna), body: form(["bad.txt", "bad"], ["shot", png]) });
    await drain(appHandlers);
    const files = (await body(req("/__files", { headers: session(anna) }))).files as { name: string; status: string; error: string }[];
    expect(files.find((f) => f.name === "bad.txt")).toMatchObject({ status: "error", error: "I cannot read this" });
    expect(files.find((f) => f.name === "shot.png")).toMatchObject({ status: "error", error: expect.stringContaining("OPENAI_API_KEY") });
    expect((await req("/__files", { method: "POST", headers: { ...session(anna), origin: "http://evil.localhost" }, body: form(["a.txt", "a"]) })).status).toBe(403);
    expect((await req("/__files", { method: "POST", body: form(["a.txt", "a"]) })).status).toBe(401);
    const other = await createAppKey(anna.actor, "/anna/apps/other", { name: "k" });
    expect((await req("/__files", { method: "POST", headers: withKey(other.key), body: form(["a.txt", "a"]) }, otherHost)).status).toBe(415);
  });
});
