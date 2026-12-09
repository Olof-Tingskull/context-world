// The app runner: executes app server functions in QuickJS. It holds no credentials and no database or bucket
// access. Authority comes only from the short-lived host token in each request, which it forwards to the host API.
// Never import @cw/config (or any package that loads .env) here.
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { runInSandbox } from "./sandbox";

const MAX_CONCURRENT = Number(process.env.RUNNER_CONCURRENCY ?? 8);
const MAX_PER_APP = 3;
const HOST_OPS = new Set(["db"]);

/** The app id inside a host token (not verified here: the host API verifies it). Used only for fairness limits. */
function appOf(token: string): string {
  try {
    return String(
      JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString())
        .a ?? "?",
    );
  } catch {
    return "?";
  }
}

export function createRunnerApp(hostApiUrl: string): Hono {
  const codeByHash = new Map<string, string>();
  let running = 0;
  const runningByToken = new Map<string, number>();
  const remember = (hash: string, code: string): void => {
    if (codeByHash.size >= 100)
      codeByHash.delete(codeByHash.keys().next().value!);
    codeByHash.set(hash, code);
  };

  const app = new Hono();
  app.get("/healthz", (c) =>
    c.json({ ok: true, running, cached: codeByHash.size }),
  );

  app.post("/run", async (c) => {
    const body = await c.req
      .json<{
        hash?: string;
        code?: string;
        fn?: string;
        args?: unknown;
        meta?: never;
        token?: string;
      }>()
      .catch(() => null);
    if (!body?.hash || !body.fn || !body.token || !body.meta)
      return c.json(
        {
          ok: false,
          error: {
            code: "INVALID",
            message: "hash, fn, meta and token are required.",
          },
        },
        400,
      );
    if (body.code !== undefined) {
      if (createHash("sha256").update(body.code).digest("hex") !== body.hash)
        return c.json(
          {
            ok: false,
            error: { code: "INVALID", message: "code does not match hash." },
          },
          400,
        );
      remember(body.hash, body.code);
    }
    const code = codeByHash.get(body.hash);
    if (!code) return c.json({ needCode: true }, 409);

    const appId = appOf(body.token);
    if (
      running >= MAX_CONCURRENT ||
      (runningByToken.get(appId) ?? 0) >= MAX_PER_APP
    ) {
      return c.json(
        {
          ok: false,
          error: {
            code: "BUSY",
            message: "The app runtime is busy. Try again in a moment.",
          },
        },
        429,
      );
    }
    running++;
    runningByToken.set(appId, (runningByToken.get(appId) ?? 0) + 1);
    const token = body.token;
    try {
      const outcome = await runInSandbox({
        code,
        fn: body.fn,
        args: body.args,
        meta: body.meta,
        host: async (op, payload) => {
          if (!HOST_OPS.has(op))
            return JSON.stringify({
              error: {
                code: "INVALID",
                message: `Unknown host operation ${op}.`,
              },
            });
          const res = await fetch(`${hostApiUrl}/${op}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: payload,
            signal: AbortSignal.timeout(5000),
          });
          return res.text();
        },
      });
      return c.json(outcome);
    } finally {
      running--;
      const n = (runningByToken.get(appId) ?? 1) - 1;
      if (n <= 0) runningByToken.delete(appId);
      else runningByToken.set(appId, n);
    }
  });

  return app;
}
