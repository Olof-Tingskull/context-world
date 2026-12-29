import { appHandlers, markSilentKeys } from "@cw/apps";
import { controllerHandlers, enqueueReconcileAll } from "@cw/controllers";
import type { Handler } from "@cw/jobs";
import { notifyHandlers } from "@cw/notify";
import { watchBackups } from "./backups";

const WATCH_MS = 60_000;

/** Notices service keys that should have delivered data by now (the web UI shows them). */
async function watchKeys(): Promise<void> {
  try {
    for (const k of await markSilentKeys()) console.log(`[worker] service key ${k.name} is silent (expected every ${k.expectEveryHours} h)`);
  } catch (err) {
    console.error("[worker] could not check service keys", err);
  }
}

async function checkBackups(): Promise<void> {
  try {
    const problem = await watchBackups();
    if (problem) console.error(`[worker] ${problem}`);
  } catch (err) {
    console.error("[worker] could not check backups", err);
  }
}

/** Controller and app job handlers. Every controlled node is reconciled when the worker starts. */
export async function workerStartup(): Promise<Record<string, Handler>> {
  const n = await enqueueReconcileAll();
  if (n) console.log(`[worker] queued reconcile of ${n} app(s)`);
  await watchKeys();
  setInterval(() => void watchKeys(), WATCH_MS).unref();
  await checkBackups();
  setInterval(() => void checkBackups(), 30 * WATCH_MS).unref();
  return { ...controllerHandlers, ...appHandlers, ...notifyHandlers };
}
