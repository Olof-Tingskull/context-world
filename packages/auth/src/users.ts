import { type Db, getDb, users } from "@cw/db";
import { createUserRoot, FsError, SYSTEM_HANDLE, SYSTEM_USER_ID } from "@cw/fs";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

export interface PublicUser {
  id: string;
  handle: string | null;
  name: string;
  avatarUrl: string | null;
}

export interface FullUser extends PublicUser {
  email: string;
}

const RESERVED = new Set([
  "system", "admin", "root", "api", "auth", "mcp", "www", "pages", "apps", "app", "share", "public", "everyone",
  "link", "me", "null", "undefined", "settings", "login", "logout", "consent", "oauth", "static", "assets", "help",
  "support", "internal", "sys", "fs", "context", "world", "new", "_next",
]);

/** Handles are lowercase DNS-safe labels (they appear in page and app origins): 2-30 chars, no "--". */
export function validateHandle(input: string): string {
  const h = (input ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,29}$/.test(h)) {
    throw new FsError("INVALID", "A handle is 2-30 characters: lowercase letters, digits and dashes, starting with a letter.");
  }
  if (h.includes("--") || h.endsWith("-")) throw new FsError("INVALID", "A handle cannot contain \"--\" or end with a dash.");
  if (RESERVED.has(h)) throw new FsError("INVALID", `"${h}" is reserved. Pick another handle.`);
  return h;
}

function toPublic(u: typeof users.$inferSelect): PublicUser {
  return { id: u.id, handle: u.handle, name: u.name, avatarUrl: u.avatarUrl };
}

export async function getUserById(id: string, db: Db = getDb()): Promise<FullUser | undefined> {
  const u = (await db.select().from(users).where(eq(users.id, id)))[0];
  return u ? { ...toPublic(u), email: u.email } : undefined;
}

export async function getUserByHandle(handle: string, db: Db = getDb()): Promise<PublicUser | undefined> {
  const u = (await db.select().from(users).where(eq(users.handle, handle.trim().toLowerCase().replace(/^@/, ""))))[0];
  return u ? toPublic(u) : undefined;
}

export async function getUsersByIds(ids: string[], db: Db = getDb()): Promise<Map<string, PublicUser>> {
  const map = new Map<string, PublicUser>();
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return map;
  for (const u of await db.select().from(users).where(inArray(users.id, unique))) map.set(u.id, toPublic(u));
  return map;
}

export async function isHandleAvailable(handle: string, db: Db = getDb()): Promise<boolean> {
  const h = validateHandle(handle);
  const rows = await db.select({ id: users.id }).from(users).where(sql`lower(${users.handle}) = ${h}`);
  return rows.length === 0;
}

/** Sets the handle chosen at first login and creates the user's root (/<handle>, memory.md, appdata/). */
export async function chooseHandle(userId: string, input: string, db: Db = getDb()): Promise<PublicUser> {
  const handle = validateHandle(input);
  const current = await getUserById(userId, db);
  if (!current) throw new FsError("NOT_FOUND", "Unknown user.");
  if (current.handle) throw new FsError("CONFLICT", `You already have the handle @${current.handle}.`);
  if (!(await isHandleAvailable(handle, db))) throw new FsError("EXISTS", `@${handle} is taken. Pick another handle.`);
  try {
    const updated = await db
      .update(users)
      .set({ handle, updatedAt: new Date() })
      .where(and(eq(users.id, userId), isNull(users.handle)))
      .returning();
    if (updated.length === 0) throw new FsError("CONFLICT", "Your handle was already set.");
  } catch (err) {
    if ((err as { code?: string }).code === "23505" || (err as { cause?: { code?: string } }).cause?.code === "23505") {
      throw new FsError("EXISTS", `@${handle} is taken. Pick another handle.`);
    }
    throw err;
  }
  await createUserRoot(userId, handle, db);
  return { ...toPublic((await db.select().from(users).where(eq(users.id, userId)))[0]!) };
}

/** The system actor's user row (owner of /system). Idempotent. */
export async function ensureSystemUser(db: Db = getDb()): Promise<void> {
  await db
    .insert(users)
    .values({ id: SYSTEM_USER_ID, name: "System", email: "system@context-world.invalid", emailVerified: true, handle: SYSTEM_HANDLE })
    .onConflictDoNothing();
}

/** Re-creates missing roots for users who have a handle (repairs partial first logins). */
export async function ensureUserRoots(db: Db = getDb()): Promise<void> {
  const rows = await db.select().from(users).where(sql`${users.handle} is not null and ${users.id} <> ${SYSTEM_USER_ID}`);
  for (const u of rows) await createUserRoot(u.id, u.handle!, db);
}
