import { getUserById } from "@cw/auth";
import { putFile, userActor } from "@cw/fs";
import { flushSnapshots } from "@cw/sqlite";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { handleMcpRequest } from "./server";

let anna: TestUser;
let bob: TestUser;
let id = 0;

async function rpc(user: TestUser, method: string, params: unknown) {
  const full = (await getUserById(user.id))!;
  const req = new Request("http://localhost:4000/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const res = await handleMcpRequest(req, full);
  return (await res.json()) as { result?: any; error?: any };
}

async function call(user: TestUser, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const r = await rpc(user, "tools/call", { name, arguments: args });
  return { text: r.result?.content?.[0]?.text ?? JSON.stringify(r), isError: !!r.result?.isError };
}

beforeAll(async () => {
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
});

describe("MCP server", () => {
  it("initializes with instructions that include memory.md and docs", async () => {
    const r = await rpc(anna, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(r.result.serverInfo.name).toBe("context-world");
    expect(r.result.instructions).toContain("/anna/memory.md");
    expect(r.result.instructions).toContain("Facts and preferences AI agents should remember about @anna");
    const tools = await rpc(anna, "tools/list", {});
    expect(tools.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(
      ["cancel_reminder", "edit", "execute", "grep", "history", "info", "list", "mkdir", "move", "notify", "query", "read", "reminders", "remove", "search", "share", "write"].sort(),
    );
  });

  it("creates a folder, writes markdown and finds it with search", async () => {
    expect((await call(anna, "mkdir", { path: "/anna/recipes", purpose: "Recipes I like" })).text).toContain("Created folder");
    const w = await call(anna, "write", { path: "/anna/recipes/pancakes.md", content: "# Pancakes\n\nFlour, eggs, milk. Fry in butter.\n", expectedVersion: "new", purpose: "Pancake recipe" });
    expect(w.isError).toBe(false);
    const s = await call(anna, "search", { query: "butter eggs" });
    expect(s.text).toContain("/anna/recipes/pancakes.md");
    const r = await call(anna, "read", { path: "/anna/recipes/pancakes.md", offset: 3, limit: 1 });
    expect(r.text).toContain("3\tFlour, eggs, milk. Fry in butter.");
    const e = await call(anna, "edit", { path: "/anna/recipes/pancakes.md", oldStr: "butter", newStr: "oil", expectedVersion: 1 });
    expect(e.text).toContain("version 2");
    const g = await call(anna, "grep", { pattern: "Fry in oil" });
    expect(g.text).toContain("/anna/recipes/pancakes.md:3: Flour, eggs, milk. Fry in oil.");
  });

  it("shows images themselves, no larger than useful, and only to those who may read them", async () => {
    const path = "/anna/recipes/photo.png";
    await putFile(userActor(anna.id), { path, bytes: createCanvas(3200, 1600).toBuffer("image/png"), expectedVersion: "new", via: "web", fileKind: "image", mimeType: "image/png", purpose: "" });
    const r = await rpc(anna, "tools/call", { name: "read", arguments: { path } });
    expect(r.result.content.map((c: { type: string }) => c.type)).toEqual(["text", "image"]);
    const shown = await loadImage(Buffer.from(r.result.content[1].data, "base64"));
    expect([shown.width, shown.height]).toEqual([1568, 784]);
    const other = await rpc(bob, "tools/call", { name: "read", arguments: { path } });
    expect(other.result.isError).toBe(true);
    expect(other.result.content).toHaveLength(1);
  });

  it("returns agent-readable errors", async () => {
    const missing = await call(anna, "write", { path: "/anna/recipes/new.md", content: "x", expectedVersion: "new" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("purpose is required");
    const conflict = await call(anna, "write", { path: "/anna/recipes/pancakes.md", content: "x", expectedVersion: 1 });
    expect(conflict.text).toContain("Error CONFLICT");
    expect(conflict.text).toContain("Fry in oil");
    const forbidden = await call(bob, "read", { path: "/anna/recipes/pancakes.md" });
    expect(forbidden.text).toContain("NOT_FOUND");
  });

  it("shares by handle and creates public links", async () => {
    expect((await call(anna, "share", { path: "/anna/recipes", target: "@bob", access: "read" })).text).toContain("Shared /anna/recipes with @bob");
    expect((await call(bob, "read", { path: "/anna/recipes/pancakes.md" })).isError).toBe(false);
    const link = await call(anna, "share", { path: "/anna/recipes/pancakes.md", target: "link" });
    expect(link.text).toMatch(/http:\/\/localhost:4000\/s\/[\w-]+/);
    const info = JSON.parse((await call(anna, "info", { path: "/anna/recipes" })).text);
    expect(info.acl).toEqual([{ principal: "@bob", principalType: "user", access: "read" }]);
    expect(info.owner).toBe("@anna");
    expect((await call(anna, "share", { path: "/anna/recipes", target: "nobody-here", access: "read" })).text).toContain("No user with handle");
  });

  it("creates and changes a SQLite database with execute", async () => {
    const path = "/anna/recipes/todo.sqlite";
    const ex = (user: TestUser, sql: string, extra: Record<string, unknown> = {}) => call(user, "execute", { path, sql, ...extra });
    expect((await ex(anna, "create table t (id integer primary key, v text)")).text).toContain("pass purpose");
    expect((await ex(anna, "create table t (id integer primary key, v text)", { purpose: "Test" })).text).toContain("Created the database");
    expect((await ex(anna, "insert into t (v) values (?), (?)", { params: ["a", "b"] })).text).toContain("2 row(s) changed");
    expect((await ex(anna, "update t set v = 'c' where id = 1 returning id, v")).text).toBe('1 row(s) changed.\n[{"id":1,"v":"c"}]');
    expect((await call(anna, "query", { path, sql: "select v from t order by id" })).text).toContain('[["c"],["b"]]');
    expect((await ex(anna, "select * from t")).text).toContain("Read with query");
    expect((await ex(anna, "attach 'x' as y")).isError).toBe(true);
    // Bob may read the folder (shared above) but not change or create anything in it.
    expect((await call(bob, "query", { path, sql: "select count(*) from t" })).isError).toBe(false);
    expect((await ex(bob, "delete from t")).text).toContain("not change it");
    expect((await call(bob, "execute", { path: "/anna/recipes/new.sqlite", sql: "create table t (id)", purpose: "x" })).isError).toBe(true);
    expect((await call(anna, "execute", { path: "/anna/appdata/x.sqlite", sql: "create table t (id)", purpose: "x" })).text).toContain("belongs to an app");
    await flushSnapshots();
    expect((await call(anna, "read", { path })).text).toContain("table t (2 rows)");
  });
});
