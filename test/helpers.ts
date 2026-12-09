// Shared test helpers. Tests run against a real Postgres (cw_test) and the S3 test bucket.
import path from "node:path";
import { chooseHandle, ensureSystemUser } from "@cw/auth";
import { repoRoot } from "@cw/config";
import { getDb, users } from "@cw/db";
import { ensureSystemTree, userActor, type Actor } from "@cw/fs";
import { sql } from "drizzle-orm";

/** Empties every table (keeps migrations) and recreates the system user and /system tree. */
export async function resetWorld(): Promise<void> {
  const db = getDb();
  const res = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const tables = (res.rows as { tablename: string }[]).map((r) => `"${r.tablename}"`);
  if (tables.length) await db.execute(sql.raw(`truncate ${tables.join(", ")} restart identity cascade`));
  await ensureSystemUser();
  await ensureSystemTree(path.join(repoRoot, "system"));
}

export interface TestUser {
  id: string;
  handle: string;
  actor: Actor;
}

/** Creates a user with a chosen handle and an initialized root. */
export async function createUser(handle: string): Promise<TestUser> {
  const id = `u_${handle}_${Math.random().toString(36).slice(2, 8)}`;
  await getDb().insert(users).values({ id, name: handle, email: `${handle}@test.local`, emailVerified: true });
  await chooseHandle(id, handle);
  return { id, handle, actor: userActor(id) };
}
