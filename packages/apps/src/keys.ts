// Service keys: how programs outside context-world (collectors, phone shortcuts) call an app. Owns app_keys.
// A key opens only the functions listed under "api" in one app's app.json, plus sending it files. It never acts as a
// user, cannot read the file system and cannot reach other apps. Only the app's owner can create or remove keys.
import { createHash, randomBytes } from "node:crypto";
import { appKeys, getDb } from "@cw/db";
import { type Actor, FsError, internal, normalizePath } from "@cw/fs";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { type AppRecord, canUseApp, findAppById, isAppOwner } from "./registry";

const PREFIX = "cwk_";
const KEY_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_KEYS_PER_APP = 50;

export interface AppKeyInfo {
  id: string;
  name: string;
  expectEveryHours: number | null;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  silentSince: string | null;
  createdAt: string;
}

type Row = typeof appKeys.$inferSelect;

function toInfo(r: Row): AppKeyInfo {
  return {
    id: r.id,
    name: r.name,
    expectEveryHours: r.expectEveryHours,
    lastOkAt: r.lastOkAt?.toISOString() ?? null,
    lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
    lastError: r.lastError,
    silentSince: r.silentSince?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

const hashKey = (raw: string) => createHash("sha256").update(raw).digest("hex");

async function ownedApp(actor: Actor, app: AppRecord | null, what: string): Promise<AppRecord> {
  if (!app || !(await canUseApp(actor, app))) throw new FsError("NOT_FOUND", `${what} is not an app you can see.`);
  if (!(await isAppOwner(actor, app))) throw new FsError("FORBIDDEN", `Only the owner of ${app.meta.name} can manage its service keys.`);
  return app;
}

async function ownedAppAt(actor: Actor, path: string): Promise<AppRecord> {
  const p = normalizePath(path);
  const node = await internal.getLiveNodeByPath(p);
  return ownedApp(actor, node ? await findAppById(node.id) : null, p);
}

/** Creates a key and returns it. This is the only time the key itself is available. */
export async function createAppKey(
  actor: Actor,
  path: string,
  input: { name: string; expectEveryHours?: number | null },
): Promise<{ key: string; info: AppKeyInfo }> {
  const app = await ownedAppAt(actor, path);
  const name = String(input.name ?? "").trim().toLowerCase();
  if (!KEY_NAME.test(name)) throw new FsError("INVALID", "A key name is 1-40 lowercase letters, digits or hyphens, e.g. swedbank or my-phone.");
  const hours = input.expectEveryHours ?? null;
  if (hours !== null && (!Number.isInteger(hours) || hours < 1 || hours > 24 * 366)) throw new FsError("INVALID", "expectEveryHours must be a whole number of hours from 1 to 8784, or empty.");
  const existing = await getDb().select({ name: appKeys.name }).from(appKeys).where(eq(appKeys.appNodeId, app.folder.id));
  if (existing.some((k) => k.name === name)) throw new FsError("EXISTS", `${app.meta.name} already has a key named ${name}. Remove it first to replace it.`);
  if (existing.length >= MAX_KEYS_PER_APP) throw new FsError("INVALID", `An app can have at most ${MAX_KEYS_PER_APP} keys.`);
  const key = PREFIX + randomBytes(32).toString("base64url");
  const rows = await getDb()
    .insert(appKeys)
    .values({ appNodeId: app.folder.id, name, keyHash: hashKey(key), expectEveryHours: hours, createdBy: actor.kind === "user" ? actor.userId : null })
    .onConflictDoNothing()
    .returning();
  if (!rows[0]) throw new FsError("EXISTS", `${app.meta.name} already has a key named ${name}.`);
  return { key, info: toInfo(rows[0]) };
}

export async function listAppKeys(actor: Actor, path: string): Promise<AppKeyInfo[]> {
  const app = await ownedAppAt(actor, path);
  return (await getDb().select().from(appKeys).where(eq(appKeys.appNodeId, app.folder.id)).orderBy(asc(appKeys.name))).map(toInfo);
}

/** Removes a key. Programs using it are refused from now on. */
export async function removeAppKey(actor: Actor, id: string): Promise<void> {
  const row = /^[0-9a-f-]{36}$/i.test(id) ? (await getDb().select().from(appKeys).where(eq(appKeys.id, id)))[0] : undefined;
  if (!row) throw new FsError("NOT_FOUND", "No such key.");
  await ownedApp(actor, await findAppById(row.appNodeId), "This key's app");
  await getDb().delete(appKeys).where(eq(appKeys.id, id));
}

/** The key in an Authorization header, if it is valid for this app. */
export async function verifyAppKey(app: AppRecord, authorization: string | null): Promise<{ id: string; name: string } | null> {
  const raw = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!raw?.startsWith(PREFIX) || raw.length > 200) return null;
  const row = (
    await getDb()
      .select({ id: appKeys.id, name: appKeys.name })
      .from(appKeys)
      .where(and(eq(appKeys.keyHash, hashKey(raw)), eq(appKeys.appNodeId, app.folder.id)))
  )[0];
  return row ?? null;
}

/** Records how a call with a key went. A successful one ends the key's silence. Times come from the database clock. */
export async function recordKeyUse(id: string, error: string | null): Promise<void> {
  await getDb()
    .update(appKeys)
    .set(error === null ? { lastOkAt: sql`now()`, silentSince: null, lastError: null } : { lastErrorAt: sql`now()`, lastError: error.slice(0, 1000) })
    .where(eq(appKeys.id, id));
}

/**
 * The watch: marks keys that should have delivered by now. Run by the worker, so a collector that is dead,
 * logged out or never started is noticed too. Returns the keys that went silent in this run.
 */
export async function markSilentKeys(): Promise<AppKeyInfo[]> {
  const rows = await getDb()
    .update(appKeys)
    .set({ silentSince: sql`now()` })
    .where(
      sql`${appKeys.expectEveryHours} is not null and ${appKeys.silentSince} is null
        and coalesce(${appKeys.lastOkAt}, ${appKeys.createdAt}) < now() - (${appKeys.expectEveryHours} || ' hours')::interval`,
    )
    .returning();
  return rows.map(toInfo);
}

export interface AppAlert {
  keyId: string;
  keyName: string;
  appName: string;
  appPath: string;
  appUrl: string;
  silentSince: string;
  message: string;
}

/** Silent keys of the apps a user owns. */
export async function appAlerts(userId: string): Promise<AppAlert[]> {
  const rows = await getDb()
    .select()
    .from(appKeys)
    .where(and(eq(appKeys.createdBy, userId), isNotNull(appKeys.silentSince)))
    .orderBy(asc(appKeys.silentSince));
  const out: AppAlert[] = [];
  for (const r of rows) {
    const app = await findAppById(r.appNodeId);
    if (!app || app.folder.ownerId !== userId) continue;
    const why = r.lastError ? ` Last error: ${r.lastError}` : "";
    out.push({
      keyId: r.id,
      keyName: r.name,
      appName: app.meta.name,
      appPath: app.folder.path,
      appUrl: app.meta.url,
      silentSince: r.silentSince!.toISOString(),
      message: `${r.name} has ${r.lastOkAt ? "not delivered data" : "never delivered data"} to ${app.meta.name} (expected every ${r.expectEveryHours} h).${why}`,
    });
  }
  return out;
}
