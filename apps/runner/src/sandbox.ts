// Runs one app server function in a fresh QuickJS runtime: 64 MB memory, 5 s wall time, no network, no files.
// The only way out is __host(op, payload), which this process forwards to the host API with the call's token.
// This file must never import @cw/config or anything with database or bucket credentials.
import { newQuickJSWASMModule, type QuickJSContext, type QuickJSDeferredPromise, type QuickJSHandle, type QuickJSWASMModule, RELEASE_SYNC } from "quickjs-emscripten";

export const LIMITS = { memoryBytes: 64 * 1024 * 1024, stackBytes: 1024 * 1024, wallMs: 5000, resultBytes: 1024 * 1024, logBytes: 16 * 1024 };

export interface Job {
  code: string;
  fn: string;
  args: unknown;
  meta: { me: { handle: string; name: string } | null; service?: { name: string } | null; app: Record<string, unknown> };
  /** Forwards a host operation; app code never sees the token behind it. */
  host: (op: string, payload: string) => Promise<string>;
}

export type Outcome = { ok: true; result: unknown; logs: string[] } | { ok: false; error: { code: string; message: string }; logs: string[] };

// Builds ctx inside the sandbox. Host operations are JSON in, JSON out.
const PRELUDE = `
(() => {
  const host = globalThis.__host;
  delete globalThis.__host;
  const call = async (op, payload) => {
    const reply = JSON.parse(await host(op, JSON.stringify(payload)));
    if (reply.error) { const e = new Error(reply.error.message); e.code = reply.error.code; throw e; }
    return reply.result;
  };
  const db = (scope) => Object.freeze({
    run: (sql, params) => call("db", { scope, op: "run", sql, params }),
    all: (sql, params) => call("db", { scope, op: "all", sql, params }),
    get: (sql, params) => call("db", { scope, op: "get", sql, params }),
  });
  globalThis.__invoke = async (fn, argsJson, metaJson) => {
    const meta = JSON.parse(metaJson);
    const mod = globalThis.__app || {};
    const f = typeof mod[fn] === "function" ? mod[fn] : mod.default && typeof mod.default[fn] === "function" ? mod.default[fn] : null;
    if (!f) throw new Error("No exported function " + fn);
    const ctx = Object.freeze({
      me: meta.me ? Object.freeze({ handle: meta.me.handle, name: meta.me.name, db: db("me") }) : null,
      service: meta.service ? Object.freeze({ name: meta.service.name }) : null,
      shared: Object.freeze({ db: db("shared") }),
      app: Object.freeze(meta.app),
    });
    const result = await f(JSON.parse(argsJson), ctx);
    return JSON.stringify(result === undefined ? null : result);
  };
})();
`;

let modulePromise: Promise<QuickJSWASMModule> | null = null;
function quickjs(): Promise<QuickJSWASMModule> {
  modulePromise ??= newQuickJSWASMModule(RELEASE_SYNC);
  return modulePromise;
}

class Timeout extends Error {}

function describe(vm: QuickJSContext, handle: QuickJSHandle): { code: string; message: string } {
  const v = vm.dump(handle) as { name?: string; message?: string; code?: string } | string;
  if (typeof v === "object" && v) {
    const message = String(v.message ?? v.name ?? "Error");
    if (/interrupted/i.test(message)) return { code: "TIMEOUT", message: `The function ran longer than ${LIMITS.wallMs / 1000} seconds.` };
    if (/out of memory/i.test(message)) return { code: "OUT_OF_MEMORY", message: `The function used more than ${LIMITS.memoryBytes / 1024 / 1024} MB.` };
    return { code: v.code ? String(v.code) : "APP_ERROR", message };
  }
  return { code: "APP_ERROR", message: String(v) };
}

export async function runInSandbox(job: Job): Promise<Outcome> {
  const QuickJS = await quickjs();
  const deadline = Date.now() + LIMITS.wallMs;
  const logs: string[] = [];
  let logBytes = 0;
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(LIMITS.memoryBytes);
  runtime.setMaxStackSize(LIMITS.stackBytes);
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const vm = runtime.newContext();
  const deferreds = new Set<QuickJSDeferredPromise>();
  let disposed = false;

  try {
    const consoleObj = vm.newObject();
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      const fn = vm.newFunction(level, (...args) => {
        const line = args
          .map((a) => {
            const v = vm.dump(a);
            return typeof v === "string" ? v : JSON.stringify(v);
          })
          .join(" ");
        if (logBytes < LIMITS.logBytes) {
          logs.push(`[${level}] ${line}`.slice(0, 2000));
          logBytes += line.length;
        }
      });
      vm.setProp(consoleObj, level, fn);
      fn.dispose();
    }
    vm.setProp(vm.global, "console", consoleObj);
    consoleObj.dispose();

    const hostFn = vm.newFunction("__host", (opH, payloadH) => {
      const op = vm.getString(opH);
      const payload = vm.getString(payloadH);
      const deferred = vm.newPromise();
      deferreds.add(deferred);
      job
        .host(op, payload)
        .then(
          (text) => {
            if (disposed) return;
            const s = vm.newString(text);
            deferred.resolve(s);
            s.dispose();
          },
          (err) => {
            if (disposed) return;
            const s = vm.newString(JSON.stringify({ error: { code: "HOST_ERROR", message: String((err as Error)?.message ?? err) } }));
            deferred.resolve(s);
            s.dispose();
          },
        )
        .finally(() => {
          deferreds.delete(deferred);
          if (!disposed) {
            deferred.dispose();
            runtime.executePendingJobs();
          }
        });
      return deferred.handle;
    });
    vm.setProp(vm.global, "__host", hostFn);
    hostFn.dispose();

    vm.unwrapResult(vm.evalCode(PRELUDE, "prelude.js")).dispose();
    const loaded = vm.evalCode(job.code, "app.js");
    if (loaded.error) {
      const e = describe(vm, loaded.error);
      loaded.error.dispose();
      return { ok: false, error: { code: e.code === "APP_ERROR" ? "LOAD_ERROR" : e.code, message: `Loading the server code failed: ${e.message}` }, logs };
    }
    loaded.value.dispose();

    const invoke = vm.getProp(vm.global, "__invoke");
    const fnH = vm.newString(job.fn);
    const argsH = vm.newString(JSON.stringify(job.args ?? null));
    const metaH = vm.newString(JSON.stringify(job.meta));
    const called = vm.callFunction(invoke, vm.undefined, fnH, argsH, metaH);
    for (const h of [invoke, fnH, argsH, metaH]) h.dispose();
    if (called.error) {
      const e = describe(vm, called.error);
      called.error.dispose();
      return { ok: false, error: e, logs };
    }
    const settledPromise = vm.resolvePromise(called.value);
    called.value.dispose();
    runtime.executePendingJobs();

    let timer: NodeJS.Timeout | undefined;
    const settled = await Promise.race([
      settledPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Timeout()), Math.max(0, deadline - Date.now()));
      }),
    ]).finally(() => clearTimeout(timer));

    if (settled.error) {
      const e = describe(vm, settled.error);
      settled.error.dispose();
      return { ok: false, error: e, logs };
    }
    const json = vm.getString(settled.value);
    settled.value.dispose();
    if (json.length > LIMITS.resultBytes) return { ok: false, error: { code: "TOO_LARGE", message: "The result is larger than 1 MB." }, logs };
    return { ok: true, result: JSON.parse(json), logs };
  } catch (err) {
    if (err instanceof Timeout) return { ok: false, error: { code: "TIMEOUT", message: `The function did not finish within ${LIMITS.wallMs / 1000} seconds.` }, logs };
    return { ok: false, error: { code: "RUNTIME_ERROR", message: String((err as Error)?.message ?? err) }, logs };
  } finally {
    disposed = true;
    try {
      for (const d of deferreds) d.dispose();
      vm.dispose();
      runtime.dispose();
    } catch (err) {
      // A runtime with leaked handles can abort the WASM instance; start a fresh one for the next call.
      console.error("[runner] sandbox dispose failed, recreating QuickJS:", (err as Error).message);
      modulePromise = null;
    }
  }
}
