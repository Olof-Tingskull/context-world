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

/** What a new user sees under Dashboard until they or an agent change it. */
export const DASHBOARD_TEMPLATE = (handle: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dashboard</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; color: #1c1917; background: #fafaf9; max-width: 36rem; margin: 0 auto; padding: 2.5rem 1.25rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .5rem; }
  p { color: #57534e; }
</style>
<h1>This is your dashboard</h1>
<p>It is the file <b>/${handle}/dashboard.html</b>. Ask Claude to show what you want to see here: your to-dos, numbers from an app or shortcuts to files.</p>
</html>
`;

/** Creates /<handle> with its special files (SPECIAL_FILES) and appdata/ for a user. Idempotent. */
export async function createUserRoot(userId: string, handle: string, db: Db = getDb()): Promise<void> {
  const root = `/${handle}`;
  await mkdir(systemActor, root, `Home of @${handle}: everything they keep, build and share`, { via: "system", ownerId: userId }, db);
  if (!(await findLive(db, `${root}/memory.md`))) {
    await writeText(systemActor, `${root}/memory.md`, MEMORY_TEMPLATE(handle), "new", {
      via: "system",
      purpose: `Long-term memory for AI agents: preferences and facts about @${handle}`,
    });
  }
  if (!(await findLive(db, `${root}/dashboard.html`))) {
    await writeText(systemActor, `${root}/dashboard.html`, DASHBOARD_TEMPLATE(handle), "new", {
      via: "system",
      purpose: `The dashboard: what @${handle} sees first in context-world`,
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
