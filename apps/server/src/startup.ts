// Process-level wiring: controller triggers and the internal host API for the runner.
import { handleHostRequest } from "@cw/apps";
import { markInterrupted } from "@cw/chat";
import { env } from "@cw/config";
import { enqueueReconcileAll, startControllerTriggers } from "@cw/controllers";
import { serve } from "@hono/node-server";

export async function startup(): Promise<void> {
  startControllerTriggers();
  // Chat turns run in this process; any left "running" by a previous process were cut off.
  const interrupted = await markInterrupted();
  if (interrupted) console.log(`[server] marked ${interrupted} interrupted chat turn(s)`);
  await enqueueReconcileAll();
  // Only on loopback: the runner reaches it with a short-lived token per call.
  serve({ fetch: handleHostRequest, port: env.INTERNAL_PORT, hostname: "127.0.0.1" }, (info) => {
    console.log(`[server] internal host API on 127.0.0.1:${info.port}`);
  });
}
