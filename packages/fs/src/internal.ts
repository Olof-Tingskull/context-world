// Trusted operations for system processes (worker jobs, controllers, the app host).
// No permission checks: callers must have decided access already.
import { type Db, fileVersions, getDb, nodes } from "@cw/db";
import { getObject } from "@cw/storage";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { capText } from "./kinds";
import { ancestorPaths, joinPath } from "./paths";
import { findLive, likePrefix, type NodeRow } from "./repo";

export type { NodeRow };

export async function getNodeById(id: string, db: Db = getDb()): Promise<NodeRow | undefined> {
  return (await db.select().from(nodes).where(eq(nodes.id, id)))[0];
}

export async function getLiveNodeByPath(path: string, db: Db = getDb()): Promise<NodeRow | undefined> {
  return findLive(db, path);
}

export async function getVersionRow(nodeId: string, version: number, db: Db = getDb()) {
  return (
    await db
      .select()
      .from(fileVersions)
      .where(and(eq(fileVersions.nodeId, nodeId), eq(fileVersions.version, version)))
  )[0];
}

export async function readCurrentBytes(node: NodeRow, db: Db = getDb()): Promise<Buffer> {
  const row = await getVersionRow(node.id, node.currentVersion, db);
  if (!row) throw new Error(`No current version for ${node.path}`);
  return getObject(row.originalKey);
}

/** Stores the text representation of an existing version (extraction results). */
export async function setVersionText(nodeId: string, version: number, text: string, complete = true, db: Db = getDb()): Promise<void> {
  const capped = capText(text);
  await db
    .update(fileVersions)
    .set({ text: capped.text, textComplete: complete && capped.complete })
    .where(and(eq(fileVersions.nodeId, nodeId), eq(fileVersions.version, version)));
}

/** Sets the purpose of a version (and the node) when none was given. */
export async function setPurposeIfEmpty(nodeId: string, version: number, purpose: string, db: Db = getDb()): Promise<boolean> {
  const clean = purpose.trim().replace(/\s+/g, " ").slice(0, 300);
  if (!clean) return false;
  const res = await db
    .update(fileVersions)
    .set({ purpose: clean })
    .where(and(eq(fileVersions.nodeId, nodeId), eq(fileVersions.version, version), eq(fileVersions.purpose, "")))
    .returning({ id: fileVersions.id });
  await db.update(nodes).set({ purpose: clean }).where(and(eq(nodes.id, nodeId), eq(nodes.purpose, "")));
  return res.length > 0;
}

/** Writes one key of nodes.meta (null removes it). Meta is keyed by owner: app, extract, ... */
export async function setMeta(nodeId: string, key: string, value: unknown, db: Db = getDb()): Promise<void> {
  if (value === null || value === undefined) {
    await db.execute(sql`update nodes set meta = meta - ${key} where id = ${nodeId}`);
  } else {
    await db.execute(sql`update nodes set meta = meta || jsonb_build_object(${key}::text, ${JSON.stringify(value)}::jsonb) where id = ${nodeId}`);
  }
}

/** Live nodes whose schema is the node at `schemaPath`. */
export async function nodesWithSchema(schemaPath: string, db: Db = getDb()): Promise<NodeRow[]> {
  const schemaNode = await findLive(db, schemaPath);
  if (!schemaNode) return [];
  return db
    .select()
    .from(nodes)
    .where(and(eq(nodes.schemaId, schemaNode.id), isNull(nodes.deletedAt)));
}

/**
 * Finds governing manifest files (e.g. app.json) for a changed path: a file named `manifestName`
 * with the given schema in the path's folder or any ancestor folder.
 */
export async function governingManifests(path: string, manifestName: string, schemaPath: string, db: Db = getDb()): Promise<NodeRow[]> {
  const schemaNode = await findLive(db, schemaPath);
  if (!schemaNode) return [];
  const candidates = ancestorPaths(path).map((a) => joinPath(a, manifestName).toLowerCase());
  candidates.push(path.toLowerCase());
  return db
    .select()
    .from(nodes)
    .where(and(isNull(nodes.deletedAt), eq(nodes.schemaId, schemaNode.id), inArray(sql`lower(${nodes.path})`, candidates)));
}

/** All live files in a folder's subtree with their current version keys. */
export async function subtreeFiles(folderPath: string, db: Db = getDb()) {
  return db
    .select({ id: nodes.id, path: nodes.path, fileKind: nodes.fileKind, originalKey: fileVersions.originalKey, contentHash: fileVersions.contentHash })
    .from(nodes)
    .innerJoin(fileVersions, and(eq(fileVersions.nodeId, nodes.id), eq(fileVersions.isCurrent, true)))
    .where(and(isNull(nodes.deletedAt), eq(nodes.kind, "file"), sql`lower(${nodes.path}) like ${likePrefix(folderPath.toLowerCase() + "/")} escape '\\'`));
}

/** The live files directly in a folder, newest first. */
export async function childFiles(folderId: string, limit: number, db: Db = getDb()): Promise<NodeRow[]> {
  return db
    .select()
    .from(nodes)
    .where(and(eq(nodes.parentId, folderId), eq(nodes.kind, "file"), isNull(nodes.deletedAt)))
    .orderBy(desc(nodes.createdAt))
    .limit(limit);
}

/** Folder nodes that carry meta under `key` (e.g. all apps). */
export async function nodesWithMetaKey(key: string, db: Db = getDb()): Promise<NodeRow[]> {
  return db
    .select()
    .from(nodes)
    .where(and(isNull(nodes.deletedAt), sql`${nodes.meta} ? ${key}`));
}

/** The node carrying meta.<key>.<field> = value, e.g. the app with a given host. */
export async function findByMetaField(key: string, field: string, value: string, db: Db = getDb()): Promise<NodeRow | undefined> {
  return (
    await db
      .select()
      .from(nodes)
      .where(and(isNull(nodes.deletedAt), sql`${nodes.meta} -> ${key} ->> ${field} = ${value}`))
      .limit(1)
  )[0];
}
