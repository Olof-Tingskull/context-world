import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { runInSandbox } from "./sandbox";

/** Turns ESM source into the IIFE shape the controller produces (globalThis.__app). */
const bundle = (src: string) => transformSync(src, { format: "iife", globalName: "__app", loader: "ts" }).code;
const meta = { me: { handle: "anna", name: "Anna" }, app: { name: "Test", slug: "test", owner: "anna" } };
const noHost = async () => JSON.stringify({ error: { code: "NO", message: "no host" } });

describe("QuickJS sandbox", () => {
  it("calls an exported async function with args and ctx", async () => {
    const code = bundle(`export async function hello(args: { name: string }, ctx) { console.log("hi", args.name); return { text: "Hello " + args.name, me: ctx.me.handle, app: ctx.app.name }; }`);
    const out = await runInSandbox({ code, fn: "hello", args: { name: "Bob" }, meta, host: noHost });
    expect(out).toEqual({ ok: true, result: { text: "Hello Bob", me: "anna", app: "Test" }, logs: ["[log] hi Bob"] });
  });

  it("forwards host calls and returns their results", async () => {
    const calls: string[] = [];
    const host = async (op: string, payload: string) => {
      calls.push(`${op} ${payload}`);
      return JSON.stringify({ result: [{ n: 1 }] });
    };
    const code = bundle(`export async function list(_a, ctx) { const a = await ctx.shared.db.all("select 1 as n"); const b = await ctx.me.db.get("select ?", [2]); return { a, b }; }`);
    const out = await runInSandbox({ code, fn: "list", args: {}, meta, host });
    expect(out.ok && out.result).toEqual({ a: [{ n: 1 }], b: [{ n: 1 }] });
    expect(calls).toEqual(['db {"scope":"shared","op":"all","sql":"select 1 as n"}', 'db {"scope":"me","op":"get","sql":"select ?","params":[2]}']);
  });

  it("reports errors thrown by app code and host errors", async () => {
    const code = bundle(`export async function bad() { throw new Error("Name is required"); }
      export async function hostFail(_a, ctx) { return ctx.shared.db.all("x"); }`);
    expect(await runInSandbox({ code, fn: "bad", args: {}, meta, host: noHost })).toMatchObject({ ok: false, error: { code: "APP_ERROR", message: "Name is required" } });
    expect(await runInSandbox({ code, fn: "hostFail", args: {}, meta, host: noHost })).toMatchObject({ ok: false, error: { code: "NO", message: "no host" } });
    expect(await runInSandbox({ code, fn: "missing", args: {}, meta, host: noHost })).toMatchObject({ ok: false, error: { message: "No exported function missing" } });
  });

  it("stops endless loops and memory hogs, and has no network or host globals", async () => {
    const code = bundle(`export function spin() { for (;;) {} }
      export function hog() { const a = []; for (;;) a.push("x".repeat(1e6)); }
      export function globals() { return [typeof fetch, typeof require, typeof process, typeof __host, typeof globalThis.__host]; }
      export async function hang() { await new Promise(() => {}); }`);
    const t0 = Date.now();
    expect(await runInSandbox({ code, fn: "spin", args: {}, meta, host: noHost })).toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
    expect(Date.now() - t0).toBeLessThan(7000);
    expect(await runInSandbox({ code, fn: "hog", args: {}, meta, host: noHost })).toMatchObject({ ok: false, error: { code: "OUT_OF_MEMORY" } });
    expect(await runInSandbox({ code, fn: "globals", args: {}, meta, host: noHost })).toMatchObject({ ok: true, result: ["undefined", "undefined", "undefined", "undefined", "undefined"] });
    // A sandbox that never settles times out, and the runner keeps working afterwards.
    expect(await runInSandbox({ code, fn: "hang", args: {}, meta, host: noHost })).toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
    expect(await runInSandbox({ code, fn: "globals", args: {}, meta, host: noHost })).toMatchObject({ ok: true });
  }, 30_000);
});
