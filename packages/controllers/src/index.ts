// Controllers and their reconcile loop. Only system schemas have controllers (today: apps).
// The server queues reconciles when files change; the worker runs them, and reconciles everything on start.
import { onChange } from "@cw/fs";
import { enqueue, type Handler, type Job } from "@cw/jobs";
import { internal } from "@cw/fs";
import { APP_SCHEMA_PATH, appsAffectedBy, reconcileApp } from "./app";

export * from "./app";
export { BundleError, bundleServer } from "./bundle";

const RECONCILE_APP = "reconcile_app";
const DEBOUNCE_MS = 300;

async function queueApp(folderId: string): Promise<void> {
  await enqueue(RECONCILE_APP, { folderId }, { key: `${RECONCILE_APP}:${folderId}`, delayMs: DEBOUNCE_MS });
}

/** Server side: queue reconciles for the apps a change touches. Returns an unsubscribe function. */
export function startControllerTriggers(): () => void {
  return onChange(async (events) => {
    const ids = new Set<string>();
    for (const e of events) {
      const folderish = e.type !== "write";
      for (const p of [e.path, e.oldPath]) if (p) for (const id of await appsAffectedBy(p, folderish)) ids.add(id);
    }
    for (const id of ids) await queueApp(id);
  });
}

/** Queues a reconcile of every app (and of folders that still carry stale app status). */
export async function enqueueReconcileAll(): Promise<number> {
  const ids = new Set<string>();
  for (const m of await internal.nodesWithSchema(APP_SCHEMA_PATH)) if (m.parentId) ids.add(m.parentId);
  for (const n of await internal.nodesWithMetaKey("app")) ids.add(n.id);
  for (const id of ids) await queueApp(id);
  return ids.size;
}

export const controllerHandlers: Record<string, Handler> = {
  [RECONCILE_APP]: async (job: Job) => {
    await reconcileApp(String(job.payload.folderId));
  },
};
