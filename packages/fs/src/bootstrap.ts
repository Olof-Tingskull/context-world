import { readdir, readFile as readFileFs, stat } from "node:fs/promises";
import path from "node:path";
import { aclEntries, type Db, getDb } from "@cw/db";
import { systemActor, SYSTEM_USER_ID } from "./actor";
import { joinPath } from "./paths";
import { findLive } from "./repo";
import { META_SCHEMA_PATH } from "./schemas";
import { mkdir, putFile, writeText } from "./service";

export const MEMORY_TEMPLATE = (handle: string) => `# Memory

Facts and preferences AI agents should remember about @${handle}.
Agents: read this at the start of a session. Keep it short, current and true; edit rather than append.
`;

/** Creates /<handle> with memory.md and appdata/ for a new user. Idempotent. */
export async function createUserRoot(userId: string, handle: string, db: Db = getDb()): Promise<void> {
  const root = `/${handle}`;
  await mkdir(systemActor, root, `Home of @${handle}: everything they keep, build and share`, { via: "system", ownerId: userId }, db);
  if (!(await findLive(db, `${root}/memory.md`))) {
    await writeText(systemActor, `${root}/memory.md`, MEMORY_TEMPLATE(handle), "new", {
      via: "system",
      purpose: `Long-term memory for AI agents: preferences and facts about @${handle}`,
    });
  }
  await mkdir(systemActor, `${root}/appdata`, "Personal data stored by apps, one folder per app (<owner>--<app>)", { via: "system" }, db);
}

interface Manifest {
  folders?: Record<string, string>;
  files?: Record<string, string>;
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(full, ...(await walk(full)));
    else out.push(full);
  }
  return out;
}

/**
 * Ensures /system exists (owned by the system actor, locked, readable by everyone logged in)
 * and mirrors the repo's system/ folder into it: built-in schemas, docs for agents, examples.
 */
export async function ensureSystemTree(sourceDir: string, db: Db = getDb()): Promise<{ written: string[] }> {
  const manifestPath = path.join(sourceDir, "manifest.json");
  const manifest: Manifest = JSON.parse(await readFileFs(manifestPath, "utf8").catch(() => "{}"));
  const { node: root } = await mkdir(
    systemActor,
    "/system",
    "Built-in schemas, docs for agents and examples. Managed by the system.",
    { via: "system", ownerId: SYSTEM_USER_ID, locked: true },
    db,
  );
  await db
    .insert(aclEntries)
    .values({ nodeId: root.id, principalType: "everyone", userId: null, access: "read", createdBy: SYSTEM_USER_ID })
    .onConflictDoNothing();

  const entries = await walk(sourceDir);
  const rel = (full: string) => "/system/" + path.relative(sourceDir, full).split(path.sep).join("/");
  // Folders first, then the meta-schema, then everything else (sorted for determinism).
  const files: string[] = [];
  for (const full of entries.sort()) {
    if (full === manifestPath) continue;
    const s = await stat(full);
    if (s.isDirectory()) {
      const p = rel(full);
      await mkdir(systemActor, p, manifest.folders?.[p] ?? `System folder ${p}`, { via: "system" }, db);
    } else files.push(full);
  }
  // Schemas before the files that declare them: the meta-schema, then the other schemas, then everything else.
  const rank = (full: string) => (rel(full) === META_SCHEMA_PATH ? 0 : rel(full).startsWith("/system/schemas/") ? 1 : 2);
  files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const written: string[] = [];
  for (const full of files) {
    const p = rel(full);
    const bytes = await readFileFs(full);
    const res = await putFile(
      systemActor,
      { path: p, bytes, expectedVersion: "any", via: "system", purpose: manifest.files?.[p] ?? `System file ${p.split("/").pop()}` },
      db,
    );
    if (res.changed) written.push(p);
  }
  return { written };
}

export { joinPath };
