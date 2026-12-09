import { getUserById } from "@cw/auth";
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
      ["edit", "grep", "history", "info", "list", "mkdir", "move", "query", "read", "remove", "search", "share", "write"].sort(),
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
});
