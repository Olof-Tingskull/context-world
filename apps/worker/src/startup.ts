import { controllerHandlers, enqueueReconcileAll } from "@cw/controllers";
import type { Handler } from "@cw/jobs";

/** Controller job handlers. Every controlled node is reconciled when the worker starts. */
export async function workerStartup(): Promise<Record<string, Handler>> {
  const n = await enqueueReconcileAll();
  if (n) console.log(`[worker] queued reconcile of ${n} app(s)`);
  return controllerHandlers;
}
