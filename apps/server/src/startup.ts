// Process-level wiring: controller triggers and the internal host API for the runner.
import { handleHostRequest } from "@cw/apps";
import { handleReadRequest, markInterrupted } from "@cw/chat";
import { env } from "@cw/config";
import { enqueueReconcileAll, startControllerTriggers } from "@cw/controllers";
import { serve } from "@hono/node-server";

export async function startup(): Promise<void> {
  startControllerTriggers();
  // Chat turns run in this process; any left "running" by a previous process were cut off.
  const interrupted = await markInterrupted();
  if (interrupted) console.log(`[server] marked ${interrupted} interrupted chat turn(s)`);
  await enqueueReconcileAll();
  // Only on loopback: the runner (app code's data) and the worker (/model) reach it with short-lived tokens, each its own kind.
  const internal = (req: Request) => (new URL(req.url).pathname === "/model" ? handleReadRequest(req) : handleHostRequest(req));
  serve({ fetch: internal, port: env.INTERNAL_PORT, hostname: "127.0.0.1" }, (info) => {
    console.log(`[server] internal host API on 127.0.0.1:${info.port}`);
  });
}
