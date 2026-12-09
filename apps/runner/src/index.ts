// Entry point of the app runner (see server.ts). Reads only RUNNER_PORT and HOST_API_URL; never loads .env.
import { serve } from "@hono/node-server";
import { createRunnerApp } from "./server";

const PORT = Number(process.env.RUNNER_PORT ?? 4200);
const HOST_API_URL = process.env.HOST_API_URL ?? "http://127.0.0.1:4101";

serve({ fetch: createRunnerApp(HOST_API_URL).fetch, port: PORT, hostname: "127.0.0.1" });
console.log(`[runner] listening on 127.0.0.1:${PORT}, host API ${HOST_API_URL}`);
