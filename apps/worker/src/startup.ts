import type { Handler } from "@cw/jobs";

/** Extra job handlers and startup work (controllers are added in milestone 6). */
export async function workerStartup(): Promise<Record<string, Handler>> {
  return {};
}
