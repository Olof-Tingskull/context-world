import { randomUUID } from "node:crypto";
import { type Db, type FileKind, fileVersions, getDb, type NodeKind, nodes, type Tx, type Via } from "@cw/db";
import { getObject, putIfAbsent, sha256 } from "@cw/storage";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { type Actor, actorUserId } from "./actor";
import { FsError } from "./errors";
import { type ChangeEvent, emitChanges } from "./events";
import { capText, extensionOf, kindFromName } from "./kinds";
import { baseName, depthOf, isUnder, joinPath, normalizePath, parentPath } from "./paths";
import { findLive, likePrefix, type NodeRow, type Resolved, resolveMany, resolvePath } from "./repo";
import { declaredSchemaRef, validateWithSchema } from "./schemas";

export type ExpectedVersion = "new" | number;

/** Max size of a text file written through write/edit. */
export const MAX_TEXT_BYTES = 5 * 1024 * 1024;

export interface NodeInfo {
  id: string;
  path: string;
  name: string;
  kind: NodeKind;
  purpose: string;
  fileKind: FileKind | null;
  mimeType: string | null;
  version: number;
  locked: boolean;
  ownerId: string;
  schemaId: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export function toInfo(n: NodeRow): NodeInfo {
  return {
    id: n.id,
    path: n.path,
    name: n.name,
    kind: n.kind,
    purpose: n.purpose,
    fileKind: n.fileKind,
    mimeType: n.mimeType,
    version: n.currentVersion,
    locked: n.locked,
    ownerId: n.ownerId,
    schemaId: n.schemaId,
    meta: n.meta,
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}

export function parseExpectedVersion(v: unknown): ExpectedVersion {
  if (v === "new") return "new";
  if (typeof v === "number" && Number.isInteger(v) && v >= 1) return v;
  if (typeof v === "string" && /^\d+$/.test(v) && Number(v) >= 1) return Number(v);
  throw new FsError(
    "INVALID",
    `expectedVersion must be "new" (the file does not exist yet) or the current version number (see read/info), got ${JSON.stringify(v)}.`,
  );
}

function notFound(path: string): FsError {
  return new FsError("NOT_FOUND", `Nothing at ${path}, or you do not have access to it. Use list on the parent folder to see what exists.`);
}

export type Need = "visible" | "read" | "use" | "write";

/** Resolves a path and checks the actor's access. Throws agent-readable errors. */
export async function requireAccess(tx: Tx, actor: Actor, path: string, level: Need): Promise<Resolved> {
  const r = await resolvePath(tx, actor, path);
  if (!r) throw notFound(path);
  const e = r.eff;
  if (level === "visible" && (e.canRead || e.canUse)) return r;
  if (level === "read" && e.canRead) return r;
  if (level === "use" && e.canUse) return r;
  if (level === "write" && e.canWrite) return r;
  if (!e.canRead && !e.canUse) throw notFound(path);
  if (level === "read") throw new FsError("FORBIDDEN", `You can use the app at ${path} but cannot read its files.`);
  if (level === "write") {
    if (e.owner || e.level === "write") {
      throw new FsError("LOCKED", `${path} is locked (system-managed content). Only its owner can change it.`);
    }
    throw new FsError("FORBIDDEN", `You have ${e.level} access to ${path}, not write. Ask the owner to share it with write access.`);
  }
  throw notFound(path);
}

async function currentVersionRow(tx: Tx, node: NodeRow) {
  const rows = await tx
    .select()
    .from(fileVersions)
    .where(and(eq(fileVersions.nodeId, node.id), eq(fileVersions.version, node.currentVersion)))
    .limit(1);
  return rows[0];
}

async function fullText(row: { text: string | null; textComplete: boolean; originalKey: string }): Promise<string> {
  if (row.text !== null && row.textComplete) return row.text;
  return (await getObject(row.originalKey)).toString("utf8");
}

function conflict(path: string, expected: ExpectedVersion, current: number, currentContent: string | null): FsError {
  const tail =
    currentContent !== null
      ? ` The current content is included in this error: merge your change into it and write again with expectedVersion ${current}.`
      : ` Read the file again and retry with expectedVersion ${current}.`;
  return new FsError(
    "CONFLICT",
    expected === "new"
      ? `${path} already exists (version ${current}). Pass expectedVersion ${current} to replace it.${tail}`
      : `Version conflict on ${path}: you passed expectedVersion ${expected}, but the current version is ${current}.${tail}`,
    { currentVersion: current, currentContent },
  );
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export interface PutFileInput {
  path: string;
  bytes: Uint8Array;
  /** "any" skips the version check (system snapshots only). */
  expectedVersion: ExpectedVersion | "any";
  purpose?: string;
  via: Via;
  /** Text representation. Defaults to the content for text files and null for others. */
  text?: string | null;
  textComplete?: boolean;
  fileKind?: FileKind;
  mimeType?: string;
  requirePurposeWhenNew?: boolean;
}

export interface PutResult {
  node: NodeInfo;
  version: number;
  created: boolean;
  changed: boolean;
}

/** Creates a file or adds a version. Identical content creates no new version. */
export async function putFile(actor: Actor, input: PutFileInput, db: Db = getDb()): Promise<PutResult> {
  const path = normalizePath(input.path);
  const name = baseName(path);
  if (depthOf(path) < 2) throw new FsError("INVALID", `Files must live inside a root folder, e.g. /yourhandle/${name || "file.md"}.`);
  const detected = kindFromName(name);
  const kind = input.fileKind ? { fileKind: input.fileKind, mimeType: input.mimeType ?? detected.mimeType } : detected;
  const isText = kind.fileKind === "text";
  const hash = sha256(input.bytes);
  const contentString = isText || extensionOf(name) === "json" ? Buffer.from(input.bytes).toString("utf8") : null;
  let textRep: string | null = input.text !== undefined ? input.text : isText ? contentString : null;
  let textComplete = input.textComplete ?? true;
  if (textRep !== null) {
    const capped = capText(textRep);
    textRep = capped.text;
    textComplete = textComplete && capped.complete;
  }
  const purpose = input.purpose?.trim() ?? "";

  let event: ChangeEvent | undefined;
  let out: PutResult;
  try {
    out = await db.transaction(async (tx) => {
      const existing = await findLive(tx, path, true);
      let nodeId: string;
      let parentId: string | null = null;
      let ownerId = "";
      let nextVersion: number;
      let previousPurpose = "";

      if (existing) {
        if (existing.kind === "folder") throw new FsError("EXISTS", `${path} is a folder, not a file.`);
        await requireAccess(tx, actor, path, "write");
        const cur = await currentVersionRow(tx, existing);
        const expected = input.expectedVersion;
        if (expected !== "any" && (expected === "new" || expected !== existing.currentVersion)) {
          const content = cur && existing.fileKind === "text" ? await fullText(cur) : null;
          throw conflict(path, expected, existing.currentVersion, content);
        }
        if (cur && cur.contentHash === hash) {
          return { node: toInfo(existing), version: existing.currentVersion, created: false, changed: false };
        }
        nodeId = existing.id;
        nextVersion = existing.currentVersion + 1;
        previousPurpose = cur?.purpose ?? existing.purpose;
      } else {
        if (typeof input.expectedVersion === "number") {
          throw new FsError(
            "NOT_FOUND",
            `${path} does not exist (it may have been moved or deleted). To create it, pass expectedVersion "new".`,
          );
        }
        const parentP = parentPath(path);
        const parent = await resolvePath(tx, actor, parentP);
        if (!parent || (!parent.eff.canRead && !parent.eff.canUse)) {
          throw new FsError("NOT_FOUND", `Parent folder ${parentP} does not exist. Create it first with mkdir (folders need a purpose).`);
        }
        if (parent.node.kind !== "folder") throw new FsError("INVALID", `${parentP} is a file, so it cannot contain ${name}.`);
        await requireAccess(tx, actor, parentP, "write");
        if (input.requirePurposeWhenNew && !purpose) {
          throw new FsError("INVALID", `purpose is required when creating a file: one line saying what ${name} is for.`);
        }
        nodeId = randomUUID();
        parentId = parent.node.id;
        ownerId = parent.node.ownerId;
        nextVersion = 1;
      }

      // Schema: decided by the content ($schema) or the extension (.sqlite).
      let schemaId: string | null = null;
      const decl = declaredSchemaRef(name, contentString);
      if (decl) {
        const check = await validateWithSchema(tx, decl.ref, path, decl.parsed);
        schemaId = check.selfReference ? nodeId : (check.schemaNode?.id ?? null);
      }

      const key = `files/${nodeId}/${hash}`;
      await putIfAbsent(key, input.bytes, kind.mimeType);

      const now = new Date();
      if (!existing) {
        await tx.insert(nodes).values({
          id: nodeId,
          parentId,
          kind: "file",
          name,
          path,
          ownerId,
          purpose,
          fileKind: kind.fileKind,
          mimeType: kind.mimeType,
          schemaId,
          currentVersion: 1,
        });
      } else {
        await tx
          .update(nodes)
          .set({ currentVersion: nextVersion, schemaId, updatedAt: now, ...(purpose ? { purpose } : {}) })
          .where(eq(nodes.id, nodeId));
        await tx
          .update(fileVersions)
          .set({ isCurrent: false })
          .where(and(eq(fileVersions.nodeId, nodeId), eq(fileVersions.isCurrent, true)));
      }
      await tx.insert(fileVersions).values({
        nodeId,
        version: nextVersion,
        originalKey: key,
        text: textRep,
        textComplete,
        purpose: purpose || previousPurpose,
        contentHash: hash,
        bytes: input.bytes.length,
        createdBy: actorUserId(actor),
        via: input.via,
        isCurrent: true,
      });
      const fresh = (await tx.select().from(nodes).where(eq(nodes.id, nodeId)))[0]!;
      event = { type: "write", nodeId, path, via: input.via };
      return { node: toInfo(fresh), version: nextVersion, created: !existing, changed: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new FsError("CONFLICT", `${path} was created by someone else at the same time. Read it and retry.`);
    throw err;
  }
  if (event) await emitChanges([event]);
  return out;
}

export interface WriteTextOptions {
  purpose?: string;
  via: Via;
}

/** Creates or replaces a text file. `purpose` is required when the file is new. */
export async function writeText(
  actor: Actor,
  path: string,
  content: string,
  expectedVersion: ExpectedVersion,
  opts: WriteTextOptions,
): Promise<PutResult> {
  const p = normalizePath(path);
  const kind = kindFromName(baseName(p));
  if (kind.fileKind !== "text") {
    const hint =
      kind.fileKind === "sqlite"
        ? ".sqlite files are changed with execute (app databases: by app code) and read with query."
        : "PDFs and images are uploaded through the web UI, not written.";
    throw new FsError("UNSUPPORTED", `write only creates text files; ${baseName(p)} is a ${kind.fileKind} file. ${hint}`);
  }
  if (typeof content !== "string") throw new FsError("INVALID", "content must be a string.");
  if (Buffer.byteLength(content, "utf8") > MAX_TEXT_BYTES) {
    throw new FsError("TOO_LARGE", `Text files are limited to ${MAX_TEXT_BYTES / 1024 / 1024} MB.`);
  }
  return putFile(actor, {
    path: p,
    bytes: Buffer.from(content, "utf8"),
    expectedVersion,
    purpose: opts.purpose,
    via: opts.via,
    requirePurposeWhenNew: true,
  });
}

/** Replaces exactly one occurrence of oldStr with newStr. */
export async function editText(
  actor: Actor,
  path: string,
  oldStr: string,
  newStr: string,
  expectedVersion: ExpectedVersion,
  opts: { via: Via },
): Promise<PutResult> {
  const p = normalizePath(path);
  if (!oldStr) throw new FsError("INVALID", "oldStr must not be empty. To replace the whole file, use write.");
  const current = await readFile(actor, p, { full: true });
  if (current.node.fileKind !== "text") throw new FsError("UNSUPPORTED", `edit only works on text files; ${p} is ${current.node.fileKind}.`);
  if (expectedVersion === "new" || expectedVersion !== current.version) {
    throw conflict(p, expectedVersion, current.version, current.text);
  }
  const text = current.text ?? "";
  const first = text.indexOf(oldStr);
  if (first < 0) {
    throw new FsError("INVALID", `oldStr was not found in ${p} (version ${current.version}). Read the file and copy the exact text, including whitespace.`);
  }
  const count = text.split(oldStr).length - 1;
  if (count > 1) {
    throw new FsError("INVALID", `oldStr occurs ${count} times in ${p}. Include more surrounding text so it matches exactly once.`);
  }
  const next = text.slice(0, first) + newStr + text.slice(first + oldStr.length);
  return writeText(actor, p, next, current.version, { via: opts.via });
}

export interface ReadResult {
  node: NodeInfo;
  version: number;
  text: string | null;
  textComplete: boolean;
  purpose: string;
  bytes: number;
  contentHash: string;
  originalKey: string;
  via: Via;
  createdAt: string;
}

/** Reads the text representation of a file (optionally an older version). `full` loads the whole original for text files. */
export async function readFile(
  actor: Actor,
  path: string,
  opts: { version?: number; full?: boolean } = {},
  db: Db = getDb(),
): Promise<ReadResult> {
  const p = normalizePath(path);
  const { node } = await requireAccess(db, actor, p, "read");
  if (node.kind === "folder") throw new FsError("INVALID", `${p} is a folder. Use list to see its contents.`);
  const version = opts.version ?? node.currentVersion;
  const rows = await db
    .select()
    .from(fileVersions)
    .where(and(eq(fileVersions.nodeId, node.id), eq(fileVersions.version, version)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new FsError("NOT_FOUND", `${p} has no version ${version}. Current version is ${node.currentVersion}; see history.`);
  let text = row.text;
  let textComplete = row.textComplete;
  if (opts.full && node.fileKind === "text" && !row.textComplete) {
    text = await fullText(row);
    textComplete = true;
  }
  return {
    node: toInfo(node),
    version,
    text,
    textComplete,
    purpose: row.purpose,
    bytes: row.bytes,
    contentHash: row.contentHash,
    originalKey: row.originalKey,
    via: row.via,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Reads the original bytes of a file version. */
export async function readOriginal(
  actor: Actor,
  path: string,
  opts: { version?: number } = {},
  db: Db = getDb(),
): Promise<{ read: ReadResult; data: Buffer }> {
  const read = await readFile(actor, path, opts, db);
  return { read, data: await getObject(read.originalKey) };
}

export interface MkdirOptions {
  via: Via;
  /** Owner of a new top-level root (system actor only). */
  ownerId?: string;
  locked?: boolean;
}

/** Creates a folder. Every folder has a one-line purpose. An existing folder is returned with created=false. */
export async function mkdir(
  actor: Actor,
  path: string,
  purpose: string,
  opts: MkdirOptions,
  db: Db = getDb(),
): Promise<{ node: NodeInfo; created: boolean }> {
  const p = normalizePath(path);
  if (p === "/") throw new FsError("INVALID", "The root already exists.");
  const cleanPurpose = (purpose ?? "").trim();
  if (!cleanPurpose) throw new FsError("INVALID", `purpose is required: one line saying what ${p} is for.`);
  let event: ChangeEvent | undefined;
  let out: { node: NodeInfo; created: boolean };
  try {
    out = await db.transaction(async (tx) => {
      const existing = await findLive(tx, p);
      if (existing) {
        if (existing.kind === "file") throw new FsError("EXISTS", `${p} already exists as a file.`);
        await requireAccess(tx, actor, p, "visible");
        return { node: toInfo(existing), created: false };
      }
      let parentId: string | null = null;
      let ownerId: string;
      if (depthOf(p) === 1) {
        if (actor.kind !== "system" || !opts.ownerId) {
          throw new FsError("FORBIDDEN", `Top-level folders are user roots and cannot be created directly. Work inside your own root, e.g. /yourhandle/...`);
        }
        ownerId = opts.ownerId;
      } else {
        const parentP = parentPath(p);
        const parent = await resolvePath(tx, actor, parentP);
        if (!parent || (!parent.eff.canRead && !parent.eff.canUse)) {
          throw new FsError("NOT_FOUND", `Parent folder ${parentP} does not exist. Create it first.`);
        }
        if (parent.node.kind !== "folder") throw new FsError("INVALID", `${parentP} is a file, so it cannot contain folders.`);
        await requireAccess(tx, actor, parentP, "write");
        parentId = parent.node.id;
        ownerId = opts.ownerId && actor.kind === "system" ? opts.ownerId : parent.node.ownerId;
      }
      const inserted = await tx
        .insert(nodes)
        .values({ parentId, kind: "folder", name: baseName(p), path: p, ownerId, purpose: cleanPurpose, locked: opts.locked ?? false })
        .returning();
      const node = inserted[0]!;
      event = { type: "mkdir", nodeId: node.id, path: p, via: opts.via };
      return { node: toInfo(node), created: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new FsError("EXISTS", `${p} was created by someone else at the same time.`);
    throw err;
  }
  if (event) await emitChanges([event]);
  return out;
}

/** Files with a set purpose in every user's root: agents read memory.md, the web app shows dashboard.html. They can be edited, not removed or moved. */
export const SPECIAL_FILES = ["memory.md", "dashboard.html"];

function refuseSpecialFile(path: string): void {
  if (depthOf(path) === 2 && SPECIAL_FILES.includes(baseName(path).toLowerCase())) {
    throw new FsError("INVALID", `${path} has a set purpose and cannot be removed or moved. Edit it instead.`);
  }
}

/** Moves or renames a node. The whole subtree's paths are rewritten; ownership follows the destination. */
export async function move(actor: Actor, from: string, to: string, opts: { via: Via }, db: Db = getDb()): Promise<NodeInfo> {
  const src = normalizePath(from);
  const dest = normalizePath(to);
  if (depthOf(src) < 2) throw new FsError("INVALID", `${src} is a root folder and cannot be moved.`);
  if (depthOf(dest) < 2) throw new FsError("INVALID", `The destination must be inside a root folder, e.g. /yourhandle/new-name.`);
  if (src.toLowerCase() !== dest.toLowerCase()) refuseSpecialFile(src);
  if (src === dest) {
    const r = await requireAccess(db, actor, src, "visible");
    return toInfo(r.node);
  }
  if (isUnder(dest, src) && src.toLowerCase() !== dest.toLowerCase()) {
    throw new FsError("INVALID", `Cannot move ${src} into itself (${dest}).`);
  }
  const events: ChangeEvent[] = [];
  let result: NodeInfo;
  try {
    result = await db.transaction(async (tx) => {
      const source = await requireAccess(tx, actor, src, "write");
      const node = source.node;
      const taken = await findLive(tx, dest, true);
      if (taken && taken.id !== node.id) throw new FsError("EXISTS", `${dest} already exists. Remove it first or pick another name.`);
      const destParentP = parentPath(dest);
      const destParent = await resolvePath(tx, actor, destParentP);
      if (!destParent || (!destParent.eff.canRead && !destParent.eff.canUse)) {
        throw new FsError("NOT_FOUND", `Destination folder ${destParentP} does not exist.`);
      }
      if (destParent.node.kind !== "folder") throw new FsError("INVALID", `${destParentP} is a file.`);
      await requireAccess(tx, actor, destParentP, "write");
      const newName = baseName(dest);
      if (node.kind === "file" && kindFromName(newName).fileKind !== node.fileKind) {
        throw new FsError("UNSUPPORTED", `Renaming ${node.name} to ${newName} would change its kind (${node.fileKind}). Keep a matching extension.`);
      }
      const ownerId = destParent.node.ownerId;
      const now = new Date();
      // Descendants first (their prefix still matches the old path).
      await tx.execute(sql`
        update nodes
           set path = ${dest} || substr(path, ${src.length + 1}),
               owner_id = ${ownerId},
               updated_at = ${now}
         where deleted_at is null
           and lower(path) like ${likePrefix(src.toLowerCase() + "/")} escape '\\'`);
      const updated = await tx
        .update(nodes)
        .set({ parentId: destParent.node.id, name: newName, path: dest, ownerId, updatedAt: now })
        .where(eq(nodes.id, node.id))
        .returning();
      events.push({ type: "move", nodeId: node.id, path: dest, oldPath: node.path, via: opts.via });
      return toInfo(updated[0]!);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new FsError("EXISTS", `${dest} already exists.`);
    throw err;
  }
  await emitChanges(events);
  return result;
}

/** Soft-deletes a node and its subtree. Restore with restore(). */
export async function remove(actor: Actor, path: string, opts: { via: Via }, db: Db = getDb()): Promise<{ path: string; deletedAt: string; count: number }> {
  const p = normalizePath(path);
  if (depthOf(p) < 2) throw new FsError("INVALID", `${p} is a root folder and cannot be removed.`);
  refuseSpecialFile(p);
  let event: ChangeEvent | undefined;
  const out = await db.transaction(async (tx) => {
    const { node } = await requireAccess(tx, actor, p, "write");
    const now = new Date();
    const res = await tx.execute(sql`
      update nodes set deleted_at = ${now}
       where deleted_at is null
         and (id = ${node.id} or lower(path) like ${likePrefix(node.path.toLowerCase() + "/")} escape '\\')`);
    event = { type: "remove", nodeId: node.id, path: node.path, via: opts.via };
    return { path: node.path, deletedAt: now.toISOString(), count: res.rowCount ?? 1 };
  });
  if (event) await emitChanges([event]);
  return out;
}

/** Restores the most recently deleted node at `path` together with what was deleted with it. */
export async function restore(actor: Actor, path: string, opts: { via: Via }, db: Db = getDb()): Promise<NodeInfo> {
  const p = normalizePath(path);
  let event: ChangeEvent | undefined;
  const out = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(nodes)
      .where(and(sql`lower(${nodes.path}) = ${p.toLowerCase()}`, isNotNull(nodes.deletedAt)))
      .orderBy(desc(nodes.deletedAt))
      .limit(1);
    const node = rows[0];
    if (!node || !node.parentId) throw new FsError("NOT_FOUND", `Nothing deleted at ${p}. See trash for restorable items.`);
    const parent = (await tx.select().from(nodes).where(and(eq(nodes.id, node.parentId), isNull(nodes.deletedAt))))[0];
    if (!parent) throw new FsError("CONFLICT", `The parent folder of ${p} is deleted too. Restore the parent first.`);
    await requireAccess(tx, actor, parent.path, "write");
    const newPath = joinPath(parent.path, node.name);
    if (await findLive(tx, newPath)) throw new FsError("EXISTS", `${newPath} is taken by another node. Move or remove it first.`);
    await tx.execute(sql`
      update nodes
         set deleted_at = null,
             path = ${newPath} || substr(path, ${node.path.length + 1}),
             updated_at = now()
       where deleted_at = ${node.deletedAt}
         and (id = ${node.id} or lower(path) like ${likePrefix(node.path.toLowerCase() + "/")} escape '\\')`);
    const fresh = (await tx.select().from(nodes).where(eq(nodes.id, node.id)))[0]!;
    event = { type: "restore", nodeId: node.id, path: newPath, via: opts.via };
    return toInfo(fresh);
  });
  if (event) await emitChanges([event]);
  return out;
}

export interface TrashItem {
  path: string;
  kind: NodeKind;
  deletedAt: string;
}

/** Deleted items under `under` that the actor could restore. */
export async function trash(actor: Actor, under: string, db: Db = getDb()): Promise<TrashItem[]> {
  const p = normalizePath(under);
  const rows = await db
    .select()
    .from(nodes)
    .where(and(isNotNull(nodes.deletedAt), sql`lower(${nodes.path}) like ${likePrefix(p === "/" ? "/" : p.toLowerCase() + "/")} escape '\\'`))
    .orderBy(desc(nodes.deletedAt))
    .limit(500);
  // Only the top of each deletion batch.
  const tops = rows.filter(
    (r) => !rows.some((o) => o !== r && o.deletedAt?.getTime() === r.deletedAt?.getTime() && isUnder(r.path, o.path) && o.path !== r.path),
  );
  const parents = await resolveMany(db, actor, tops.map((t) => parentPath(t.path)).filter((x) => x !== "/"));
  return tops
    .filter((t) => parents.get(parentPath(t.path).toLowerCase())?.eff.canWrite)
    .slice(0, 100)
    .map((t) => ({ path: t.path, kind: t.kind, deletedAt: t.deletedAt!.toISOString() }));
}

export interface VersionInfo {
  version: number;
  purpose: string;
  bytes: number;
  contentHash: string;
  via: Via;
  createdBy: string | null;
  createdAt: string;
  current: boolean;
}

export async function history(actor: Actor, path: string, db: Db = getDb()): Promise<{ node: NodeInfo; versions: VersionInfo[] }> {
  const p = normalizePath(path);
  const { node } = await requireAccess(db, actor, p, "read");
  if (node.kind === "folder") throw new FsError("INVALID", `${p} is a folder; folders have no versions.`);
  const rows = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, node.id)).orderBy(desc(fileVersions.version));
  return {
    node: toInfo(node),
    versions: rows.map((r) => ({
      version: r.version,
      purpose: r.purpose,
      bytes: r.bytes,
      contentHash: r.contentHash,
      via: r.via,
      createdBy: r.createdBy,
      createdAt: r.createdAt.toISOString(),
      current: r.version === node.currentVersion,
    })),
  };
}

/** Changes the purpose of a folder or (via a new purpose on the current version) a file. Requires write. */
export async function setPurpose(actor: Actor, path: string, purpose: string, db: Db = getDb()): Promise<NodeInfo> {
  const p = normalizePath(path);
  const clean = purpose.trim();
  if (!clean) throw new FsError("INVALID", "purpose must not be empty.");
  return db.transaction(async (tx) => {
    const { node } = await requireAccess(tx, actor, p, "write");
    await tx.update(nodes).set({ purpose: clean, updatedAt: new Date() }).where(eq(nodes.id, node.id));
    if (node.kind === "file") {
      await tx
        .update(fileVersions)
        .set({ purpose: clean })
        .where(and(eq(fileVersions.nodeId, node.id), eq(fileVersions.version, node.currentVersion)));
    }
    return toInfo({ ...node, purpose: clean });
  });
}
