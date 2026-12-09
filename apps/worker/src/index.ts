// Job queue consumer. Runs extraction, vision and purpose jobs (and controller reconciles, see startup.ts).
import { closeDb } from "@cw/db";
import { extractHandlers } from "@cw/extract";
import { type Handler, releaseStale, runOnce } from "@cw/jobs";
import { workerStartup } from "./startup";

const CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 3);
const IDLE_MS = 500;

const handlers: Record<string, Handler> = { ...extractHandlers, ...(await workerStartup()) };
let stopping = false;

async function loop(n: number): Promise<void> {
  while (!stopping) {
    let worked = false;
    try {
      worked = await runOnce(handlers);
    } catch (err) {
      console.error(`[worker ${n}] queue error`, err);
    }
    if (!worked) await new Promise((r) => setTimeout(r, IDLE_MS));
  }
}

await releaseStale();
setInterval(() => void releaseStale().catch(() => {}), 60_000).unref();
console.log(`[worker] consuming ${Object.keys(handlers).join(", ")} with concurrency ${CONCURRENCY}`);

const loops = Array.from({ length: CONCURRENCY }, (_, i) => loop(i));
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    stopping = true;
    await Promise.race([Promise.all(loops), new Promise((r) => setTimeout(r, 5000))]);
    await closeDb();
    process.exit(0);
  });
}
