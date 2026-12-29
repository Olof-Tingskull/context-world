// App server calls: the server sends the bundle and a scoped host token to the runner, and logs every call. Owns app_calls.
import { env } from "@cw/config";
import { appCalls, getDb } from "@cw/db";
import { getObject } from "@cw/storage";
import type { AppRecord } from "./registry";
import { signHostToken } from "./tokens";

export interface Caller {
  userId: string | null;
  handle: string | null;
  name: string | null;
  /** Set when a program calls with a service key instead of a user. */
  service?: { name: string } | null;
}

export interface CallError {
  code: string;
  message: string;
}

export type CallResult = { ok: true; result: unknown; ms: number; logs: string[] } | { ok: false; error: CallError; ms: number; logs: string[] };

export const FN_NAME = /^[A-Za-z_$][\w$]{0,63}$/;
const MAX_ARGS_BYTES = 1024 * 1024;

const bundles = new Map<string, string>();
async function bundleCode(key: string, hash: string): Promise<string> {
  const cached = bundles.get(hash);
  if (cached) return cached;
  const code = (await getObject(key)).toString("utf8");
  if (bundles.size > 100) bundles.delete(bundles.keys().next().value!);
  bundles.set(hash, code);
  return code;
}

interface RunnerReply {
  ok?: boolean;
  needCode?: boolean;
  result?: unknown;
  error?: CallError;
  logs?: string[];
}

async function postRunner(body: Record<string, unknown>): Promise<RunnerReply> {
  const res = await fetch(`${env.RUNNER_URL}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 409) return { needCode: true };
  const text = await res.text();
  try {
    return JSON.parse(text) as RunnerReply;
  } catch {
    return { ok: false, error: { code: "RUNNER_ERROR", message: `The app runtime answered ${res.status}.` } };
  }
}

async function logCall(app: AppRecord, caller: Caller, fn: string, ok: boolean, ms: number, error: string | null): Promise<void> {
  await getDb()
    .insert(appCalls)
    .values({ appNodeId: app.folder.id, callerId: caller.userId, keyName: caller.service?.name ?? null, fn, ok, ms, error: error?.slice(0, 2000) ?? null })
    .catch((err) => console.error("[apps] could not log call", err));
}

/** Calls an exported server function of an app as `caller`. Permission checks happen before this. */
export async function callApp(app: AppRecord, caller: Caller, fn: string, args: unknown): Promise<CallResult> {
  const started = Date.now();
  const done = async (r: { ok: true; result: unknown } | { ok: false; error: CallError }, logs: string[] = []): Promise<CallResult> => {
    const ms = Date.now() - started;
    await logCall(app, caller, fn, r.ok, ms, r.ok ? null : `${r.error.code}: ${r.error.message}`);
    return { ...r, ms, logs };
  };
  if (!FN_NAME.test(fn)) return done({ ok: false, error: { code: "INVALID", message: `"${fn}" is not a valid function name.` } });
  const { meta } = app;
  if (meta.status !== "live") return done({ ok: false, error: { code: "APP_NOT_READY", message: `The app has an error: ${meta.error ?? "not built yet"}` } });
  if (!meta.bundleKey || !meta.bundleHash) return done({ ok: false, error: { code: "NO_SERVER", message: "This app has no server code (server/index.ts)." } });
  if (!meta.functions.includes(fn)) {
    return done({ ok: false, error: { code: "NOT_FOUND", message: `The app has no server function "${fn}". Exported: ${meta.functions.join(", ") || "none"}.` } });
  }
  const argsJson = JSON.stringify(args ?? null);
  if (argsJson.length > MAX_ARGS_BYTES) return done({ ok: false, error: { code: "TOO_LARGE", message: "Arguments are larger than 1 MB." } });

  const body: Record<string, unknown> = {
    hash: meta.bundleHash,
    fn,
    args: JSON.parse(argsJson),
    meta: {
      me: caller.userId ? { handle: caller.handle, name: caller.name } : null,
      service: caller.service ? { name: caller.service.name } : null,
      app: { name: meta.name, slug: meta.slug, owner: meta.owner, version: meta.version },
    },
    token: signHostToken(app.folder.id, caller.userId),
  };
  try {
    let reply = await postRunner(body);
    if (reply.needCode) reply = await postRunner({ ...body, code: await bundleCode(meta.bundleKey, meta.bundleHash) });
    if (reply.ok) return done({ ok: true, result: reply.result ?? null }, reply.logs);
    return done({ ok: false, error: reply.error ?? { code: "RUNNER_ERROR", message: "Unknown runtime error." } }, reply.logs);
  } catch (err) {
    const timedOut = (err as Error).name === "TimeoutError";
    return done({
      ok: false,
      error: timedOut
        ? { code: "TIMEOUT", message: "The app runtime did not answer in time." }
        : { code: "RUNNER_UNAVAILABLE", message: "The app runtime is not reachable. Is the runner running (pnpm dev)?" },
    });
  }
}
