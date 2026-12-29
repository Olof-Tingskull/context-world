import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { appHandlers, handleAppRequest, handleHostRequest, signAppSession } from "@cw/apps";
import { handleReadRequest } from "@cw/chat";
import { env } from "@cw/config";
import { reconcileApp } from "@cw/controllers";
import { getDb, modelCalls } from "@cw/db";
import { internal, mkdir, share, writeText } from "@cw/fs";
import { drain } from "@cw/jobs";
import { flushSnapshots } from "@cw/sqlite";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createRunnerApp } from "../../runner/src/server";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";

/** A one-pixel picture; every shade is a different picture. */
function png(shade: number): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  return Uint8Array.from(Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.from([0, shade]))), chunk("IEND", Buffer.alloc(0))]));
}
const dir = mkdtempSync(path.join(os.tmpdir(), "cw-read-"));
const log = path.join(dir, "log.json");
const answer = path.join(dir, "answer.json");
const servers: ServerType[] = [];
const before = { handle: env.AI_CLAUDE_HANDLE, bin: env.CHAT_CLAUDE_BIN };
let anna: TestUser;
let bob: TestUser;
let host: string;

/** Stands in for the CLI: writes down how it was started and answers with answer.json. */
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env), content: input.message.content }));
console.log(JSON.stringify({ type: "system", subtype: "init" }));
console.log(fs.readFileSync(${JSON.stringify(answer)}, "utf8"));
`;
const reply = (result: Record<string, unknown>) => writeFileSync(answer, JSON.stringify({ type: "result", ...result }));
const send = async (user: TestUser, name: string, bytes: Uint8Array<ArrayBuffer>) => {
  const files = async (init?: RequestInit) => {
    const headers = { cookie: `cw_app=${signAppSession({ u: user.id, h: host })}`, origin: `http://${host}.apps.localhost:4100`, "x-cw-sys": "1" };
    return ((await (await handleAppRequest(new Request(`http://${host}.apps.localhost:4100/__files`, { ...init, headers }), host)).json()) as { files: { name: string }[] }).files;
  };
  const body = new FormData();
  body.append("files", new File([bytes], name), name);
  await files({ method: "POST", body });
  await drain(appHandlers);
  return (await files()).find((f) => f.name === name)!;
};
beforeAll(async () => {
  writeFileSync(path.join(dir, "claude"), FAKE);
  chmodSync(path.join(dir, "claude"), 0o755);
  env.CHAT_CLAUDE_BIN = path.join(dir, "claude");
  env.AI_CLAUDE_HANDLE = "anna";
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
  servers.push(serve({ fetch: (r: Request) => (new URL(r.url).pathname === "/model" ? handleReadRequest(r) : handleHostRequest(r)), port: 4298, hostname: "127.0.0.1" }));
  servers.push(serve({ fetch: createRunnerApp("http://127.0.0.1:4298").fetch, port: 4299, hostname: "127.0.0.1" }));
  const w = { via: "mcp" as const };
  await mkdir(anna.actor, "/anna/apps", "Apps", w);
  await mkdir(anna.actor, "/anna/apps/shop", "Shop", w);
  await mkdir(anna.actor, "/anna/apps/shop/server", "Server", w);
  await writeText(anna.actor, "/anna/apps/shop/server/index.ts", "export async function onFile(file) { return file.data; }", "new", { ...w, purpose: "server" });
  const schema = { type: "object", properties: { total: { type: "number" } }, required: ["total"], additionalProperties: false };
  await writeText(anna.actor, "/anna/apps/shop/app.json", JSON.stringify({ $schema: "sys:app@1", name: "Shop", files: { handler: "onFile", prompt: "Read the receipt.", schema } }), "new", { ...w, purpose: "manifest" });
  await share(anna.actor, "/anna/apps/shop", { type: "everyone" }, "use");
  host = (await reconcileApp((await internal.getLiveNodeByPath("/anna/apps/shop"))!.id))!.host;
});

beforeEach(() => writeFileSync(log, "{}"));

afterAll(async () => {
  env.AI_CLAUDE_HANDLE = before.handle;
  env.CHAT_CLAUDE_BIN = before.bin;
  await flushSnapshots();
  for (const s of servers) s.close();
});

it("reads the owner's photo with Claude, without tools or secrets, and logs the call", async () => {
  reply({ is_error: false, structured_output: { total: 399.23 }, usage: { input_tokens: 2, cache_creation_input_tokens: 98, output_tokens: 7 } });
  expect(await send(anna, "a.png", png(10))).toMatchObject({ status: "done", result: { total: 399.23 } });
  const run = JSON.parse(readFileSync(log, "utf8")) as { args: string[]; env: string[]; content: { type: string; source?: { media_type: string } }[] };
  expect(run.args[run.args.indexOf("--tools") + 1]).toBe("");
  expect(run.args[run.args.indexOf("--model") + 1]).toBe("haiku");
  expect(run.args).toContain("--strict-mcp-config");
  expect(run.env.filter((k) => /SECRET|KEY|DATABASE/.test(k))).toEqual([]);
  expect(run.content.map((c) => c.source?.media_type ?? c.type)).toEqual(["image/jpeg", "text"]);
  expect(await getDb().select().from(modelCalls)).toMatchObject([{ kind: "read_structured", model: "claude:haiku", inputTokens: 100, outputTokens: 7, costUsd: 0 }]);
});

it("never spends the subscription on what other people send", async () => {
  expect(await send(bob, "b.png", png(120))).toMatchObject({ status: "error", error: expect.stringContaining("Images cannot be read") });
  expect(readFileSync(log, "utf8")).toBe("{}");
});

it("says why at once when Claude is not signed in", async () => {
  reply({ is_error: true, result: "Not logged in · Please run /login" });
  expect(await send(anna, "c.png", png(240))).toMatchObject({ status: "error", error: expect.stringContaining("Not logged in") });
});

it("answers only requests with a valid token", async () => {
  const post = (authorization: string) => handleReadRequest(new Request("http://127.0.0.1/model", { method: "POST", headers: { authorization }, body: "{}" }));
  expect((await post("")).status).toBe(401);
  expect((await post(`Bearer ${Date.now() + 1000}.nope`)).status).toBe(401);
});
