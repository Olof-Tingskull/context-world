import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { env } from "@cw/config";
import { type Actor, FsError, info, internal, normalizePath, putFile, readFile, systemActor } from "@cw/fs";
import type { NodeRow } from "@cw/fs";
import Database from "better-sqlite3";

type DB = Database.Database;

const SNAPSHOT_DEBOUNCE_MS = Number(process.env.SQLITE_SNAPSHOT_MS ?? 2000);
const MAX_ROWS = 500;

function localDir(): string {
  const dir = path.join(env.DATA_DIR, "sqlite");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function localPathFor(nodeId: string): string {
  return path.join(localDir(), `${nodeId}.sqlite`);
}

const open = new Map<string, DB>();
const timers = new Map<string, NodeJS.Timeout>();
const pending = new Map<string, Promise<void>>();

/**
 * Statements app code may not run: they reach outside the database file
 * (ATTACH/DETACH, VACUUM INTO) or change connection settings (PRAGMA, except read-only introspection).
 */
const ALLOWED_PRAGMAS = new Set(["table_info", "table_xinfo", "index_list", "index_info", "foreign_key_list", "user_version"]);

export function guardSql(sql: string): void {
  if (typeof sql !== "string" || !sql.trim()) throw new FsError("INVALID", "sql must be a non-empty string.");
  const stripped = sql.replace(/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, "");
  const first = stripped.match(/^[A-Za-z]+/)?.[0]?.toUpperCase() ?? "";
  if (first === "ATTACH" || first === "DETACH") throw new FsError("FORBIDDEN", "ATTACH/DETACH is not allowed: each app works only with its own database.");
  if (first === "VACUUM" && /\binto\b/i.test(stripped)) throw new FsError("FORBIDDEN", "VACUUM INTO is not allowed.");
  if (first === "PRAGMA") {
    const name = stripped.match(/^pragma\s+(?:\w+\.)?(\w+)/i)?.[1]?.toLowerCase() ?? "";
    if (!ALLOWED_PRAGMAS.has(name) || /=/.test(stripped)) throw new FsError("FORBIDDEN", `PRAGMA ${name} is not allowed.`);
  }
  if (/\bload_extension\s*\(/i.test(stripped)) throw new FsError("FORBIDDEN", "load_extension is not allowed.");
}

/** A short text summary of a database (tables, columns, row counts): the file's text representation. */
export function schemaSummary(db: DB): string {
  const objects = db.prepare("select type, name, sql from sqlite_master where type in ('table','view') and name not like 'sqlite_%' order by name").all() as {
    type: string;
    name: string;
    sql: string;
  }[];
  if (objects.length === 0) return "SQLite database (empty: no tables yet).";
  const lines = ["SQLite database."];
  for (const o of objects) {
    let count = "";
    if (o.type === "table") {
      try {
        const r = db.prepare(`select count(*) as n from "${o.name.replace(/"/g, '""')}"`).get() as { n: number };
        count = ` (${r.n} rows)`;
      } catch {
        count = "";
      }
    }
    lines.push(`${o.type} ${o.name}${count}: ${o.sql}`);
  }
  return lines.join("\n");
}

function emptyDatabaseBytes(): Buffer {
  const db = new Database(":memory:");
  const bytes = db.serialize();
  db.close();
  return bytes;
}

/** Opens (and caches) the writable local copy of a .sqlite node, restoring it from the bucket if needed. */
async function writable(node: NodeRow): Promise<DB> {
  const cached = open.get(node.id);
  if (cached) return cached;
  const file = localPathFor(node.id);
  if (!existsSync(file)) {
    const bytes = node.currentVersion > 0 ? await internal.readCurrentBytes(node) : emptyDatabaseBytes();
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, file);
  }
  if (open.has(node.id)) return open.get(node.id)!;
  const db = new Database(file);
  db.pragma("journal_mode = DELETE");
  db.pragma("foreign_keys = ON");
  open.set(node.id, db);
  return db;
}

async function snapshot(nodeId: string): Promise<void> {
  const db = open.get(nodeId);
  const node = await internal.getNodeById(nodeId);
  if (!db || !node || node.deletedAt) return;
  const bytes = db.serialize();
  await putFile(systemActor, {
    path: node.path,
    bytes,
    expectedVersion: "any",
    via: "app",
    fileKind: "sqlite",
    text: schemaSummary(db),
  });
}

function scheduleSnapshot(nodeId: string): void {
  const existing = timers.get(nodeId);
  if (existing) clearTimeout(existing);
  timers.set(
    nodeId,
    setTimeout(() => {
      timers.delete(nodeId);
      const p = snapshot(nodeId)
        .catch((err) => console.error(`[sqlite] snapshot of ${nodeId} failed`, err))
        .finally(() => pending.delete(nodeId));
      pending.set(nodeId, p);
    }, SNAPSHOT_DEBOUNCE_MS),
  );
}

/** Writes all pending snapshots now (used on shutdown and in tests). */
export async function flushSnapshots(): Promise<void> {
  const ids = [...timers.keys()];
  for (const id of ids) {
    clearTimeout(timers.get(id)!);
    timers.delete(id);
    await snapshot(id);
  }
  await Promise.all(pending.values());
}

export async function closeAll(): Promise<void> {
  await flushSnapshots();
  for (const db of open.values()) db.close();
  open.clear();
}

/** Ensures a .sqlite file exists at `path` (the folder must exist), creating an empty database owned like its folder. */
export async function ensureDatabase(path: string, purpose: string, actor: Actor = systemActor): Promise<NodeRow> {
  const existing = await internal.getLiveNodeByPath(path);
  if (existing) {
    if (existing.fileKind !== "sqlite") throw new FsError("INVALID", `${path} exists but is not a SQLite file.`);
    return existing;
  }
  try {
    await putFile(actor, { path, bytes: emptyDatabaseBytes(), expectedVersion: "new", via: "app", purpose, fileKind: "sqlite", text: "SQLite database (empty: no tables yet)." });
  } catch (err) {
    if (!(err instanceof FsError && err.code === "CONFLICT")) throw err;
  }
  const node = await internal.getLiveNodeByPath(path);
  if (!node) throw new Error(`Could not create ${path}`);
  return node;
}

export type SqlParams = unknown[] | Record<string, unknown>;

function bind(params: SqlParams | undefined): unknown[] {
  if (params === undefined || params === null) return [];
  if (Array.isArray(params)) return params.map(normalizeValue);
  return [Object.fromEntries(Object.entries(params).map(([k, v]) => [k, normalizeValue(v)]))];
}

function normalizeValue(v: unknown): unknown {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (v !== null && typeof v === "object" && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v;
}

function wrapSqliteError(err: unknown): never {
  if (err instanceof FsError) throw err;
  throw new FsError("INVALID", `SQLite error: ${(err as Error).message}`);
}

/** Runs a statement that changes data. Returns { changes, lastInsertRowid }. */
export async function run(node: NodeRow, sql: string, params?: SqlParams): Promise<{ changes: number; lastInsertRowid: number }> {
  guardSql(sql);
  const db = await writable(node);
  try {
    const res = db.prepare(sql).run(...bind(params));
    if (res.changes > 0 || !/^\s*select/i.test(sql)) scheduleSnapshot(node.id);
    return { changes: res.changes, lastInsertRowid: Number(res.lastInsertRowid) };
  } catch (err) {
    wrapSqliteError(err);
  }
}

export async function all(node: NodeRow, sql: string, params?: SqlParams): Promise<Record<string, unknown>[]> {
  guardSql(sql);
  const db = await writable(node);
  try {
    const stmt = db.prepare(sql);
    if (!stmt.reader) {
      stmt.run(...bind(params));
      scheduleSnapshot(node.id);
      return [];
    }
    const rows = stmt.all(...bind(params)) as Record<string, unknown>[];
    if (!stmt.readonly) scheduleSnapshot(node.id);
    return rows.slice(0, 10_000);
  } catch (err) {
    wrapSqliteError(err);
  }
}

export async function get(node: NodeRow, sql: string, params?: SqlParams): Promise<Record<string, unknown> | null> {
  const rows = await all(node, sql, params);
  return rows[0] ?? null;
}

/**
 * One statement for the execute tool: changes data or tables in a database the caller may write to.
 * With a purpose, a missing file is created. Databases that belong to apps are refused: their code relies on the contents.
 */
export async function execute(actor: Actor, filePath: string, sql: string, params?: SqlParams, purpose?: string): Promise<{ created: boolean; changes: number; lastInsertRowid: number; rows: Record<string, unknown>[] }> {
  const p = normalizePath(filePath);
  if (!p.toLowerCase().endsWith(".sqlite")) throw new FsError("INVALID", "The path must end in .sqlite.");
  if (/^\/[^/]+\/appdata\//i.test(p) || (await internal.governingManifests(p, "app.json", "/system/schemas/app.json")).length) {
    throw new FsError("FORBIDDEN", "This database belongs to an app and is changed only by the app's code. Read it with query.");
  }
  guardSql(sql);
  const existing = await internal.getLiveNodeByPath(p);
  if (!existing && !purpose) throw new FsError("NOT_FOUND", `${p} does not exist. To create it, pass purpose (one line saying what the database is for).`);
  // Both check the caller's access: putFile when creating, info when changing.
  const node = existing ?? (await ensureDatabase(p, purpose!, actor));
  const seen = await info(actor, p);
  if (seen.node.fileKind !== "sqlite") throw new FsError("INVALID", `${p} is not a .sqlite file.`);
  if (!seen.canWrite) throw new FsError("FORBIDDEN", `You can read ${p} but not change it.`);
  const db = await writable(node);
  try {
    const stmt = db.prepare(sql);
    if (stmt.reader && stmt.readonly) throw new FsError("INVALID", "execute is for changes. Read with query.");
    const before = db.prepare("select total_changes() as n").get() as { n: number };
    // RETURNING makes a changing statement also give rows.
    const rows = stmt.reader ? (stmt.all(...bind(params)) as Record<string, unknown>[]) : [];
    const res = stmt.reader ? null : stmt.run(...bind(params));
    const after = db.prepare("select total_changes() as n, last_insert_rowid() as id").get() as { n: number; id: number };
    scheduleSnapshot(node.id);
    return { created: !existing, changes: res?.changes ?? after.n - before.n, lastInsertRowid: Number(after.id), rows: rows.slice(0, MAX_ROWS) };
  } catch (err) {
    wrapSqliteError(err);
  }
}

/** Read-only SQL for the query tool. The caller must be able to read the file. */
export async function query(
  actor: Actor,
  filePath: string,
  sql: string,
  params?: SqlParams,
): Promise<{ columns: string[]; rows: unknown[][]; truncated: boolean }> {
  const read = await readFile(actor, filePath);
  if (read.node.fileKind !== "sqlite") throw new FsError("INVALID", `${filePath} is not a .sqlite file.`);
  guardSql(sql);
  const node = (await internal.getNodeById(read.node.id))!;
  // Read from the live local copy when the server has it open (sees writes not yet snapshotted).
  const live = open.get(node.id);
  const db = live ? new Database(localPathFor(node.id), { readonly: true }) : new Database(await internal.readCurrentBytes(node));
  try {
    db.pragma("query_only = ON");
    let stmt: Database.Statement;
    try {
      stmt = db.prepare(sql);
    } catch (err) {
      wrapSqliteError(err);
    }
    if (!stmt.readonly || !stmt.reader) throw new FsError("FORBIDDEN", "query only runs read-only SELECT statements. Change data with execute (app databases: through the app).");
    stmt.raw(true);
    const columns = stmt.columns().map((c) => c.name);
    const rows: unknown[][] = [];
    let truncated = false;
    for (const row of stmt.iterate(...bind(params)) as Iterable<unknown[]>) {
      if (rows.length >= MAX_ROWS) {
        truncated = true;
        break;
      }
      rows.push(row.map((v) => (v instanceof Uint8Array ? `<blob ${v.length} bytes>` : v)));
    }
    return { columns, rows, truncated };
  } finally {
    db.close();
  }
}
