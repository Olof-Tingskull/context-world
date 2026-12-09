// Placeholder until milestone 6: the QuickJS app runner.
import { serve } from "@hono/node-server";
import { Hono } from "hono";

const app = new Hono();
app.get("/healthz", (c) => c.json({ ok: true }));
const port = Number(process.env.RUNNER_PORT ?? 4200);
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" });
console.log(`[runner] listening on 127.0.0.1:${port}`);
