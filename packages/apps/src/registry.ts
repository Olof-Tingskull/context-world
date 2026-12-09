import type { AppMeta } from "@cw/controllers";
import { getDb } from "@cw/db";
import { type Actor, internal, type NodeRow, resolvePath } from "@cw/fs";

export interface AppRecord {
  folder: NodeRow;
  meta: AppMeta;
}

function record(folder: NodeRow | undefined): AppRecord | null {
  if (!folder || folder.deletedAt) return null;
  const meta = (folder.meta as { app?: AppMeta }).app;
  return meta ? { folder, meta } : null;
}

/** The app served at a host (<slug>--<owner>), or null. */
export async function findApp(host: string): Promise<AppRecord | null> {
  if (!/^[a-z0-9-]{1,80}$/.test(host)) return null;
  return record(await internal.findByMetaField("app", "host", host));
}

export async function findAppById(id: string): Promise<AppRecord | null> {
  return record(await internal.getNodeById(id));
}

/** Whether an actor may use the app (load its frontend and call its server functions). */
export async function canUseApp(actor: Actor, app: AppRecord): Promise<boolean> {
  const r = await resolvePath(getDb(), actor, app.folder.path);
  return !!r && r.eff.canUse;
}

export async function isAppOwner(actor: Actor, app: AppRecord): Promise<boolean> {
  const r = await resolvePath(getDb(), actor, app.folder.path);
  return !!r && r.eff.owner;
}
