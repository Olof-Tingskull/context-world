// Low-level queries over nodes and ACL rows. Internal to @cw/fs.
import { aclEntries, nodes, type Tx } from "@cw/db";
import { and, inArray, isNull, sql } from "drizzle-orm";
import { type AclRow, type Effective, resolveAccess } from "./access";
import type { Actor } from "./actor";
import { ancestorPaths, depthOf } from "./paths";

export type NodeRow = typeof nodes.$inferSelect;

export const lowerPath = sql`lower(${nodes.path})`;

export async function findLive(tx: Tx, path: string, forUpdate = false): Promise<NodeRow | undefined> {
  const q = tx
    .select()
    .from(nodes)
    .where(and(sql`lower(${nodes.path}) = ${path.toLowerCase()}`, isNull(nodes.deletedAt)))
    .limit(1);
  const rows = forUpdate ? await q.for("update") : await q;
  return rows[0];
}

export async function loadAcl(tx: Tx, nodeIds: string[]): Promise<Map<string, AclRow[]>> {
  const map = new Map<string, AclRow[]>();
  if (nodeIds.length === 0) return map;
  const rows = await tx
    .select({ nodeId: aclEntries.nodeId, principalType: aclEntries.principalType, userId: aclEntries.userId, access: aclEntries.access })
    .from(aclEntries)
    .where(inArray(aclEntries.nodeId, nodeIds));
  for (const r of rows) {
    const list = map.get(r.nodeId) ?? [];
    list.push(r);
    map.set(r.nodeId, list);
  }
  return map;
}

export async function loadNodesByPaths(tx: Tx, paths: string[]): Promise<Map<string, NodeRow>> {
  const map = new Map<string, NodeRow>();
  const keys = [...new Set(paths.map((p) => p.toLowerCase()))];
  if (keys.length === 0) return map;
  const rows = await tx
    .select()
    .from(nodes)
    .where(and(inArray(lowerPath, keys), isNull(nodes.deletedAt)));
  for (const r of rows) map.set(r.path.toLowerCase(), r);
  return map;
}

export interface Resolved {
  node: NodeRow;
  chain: NodeRow[];
  eff: Effective;
}

/** Loads the node at `path` with its ancestors and resolves the actor's access. Undefined if the node does not exist. */
export async function resolvePath(tx: Tx, actor: Actor, path: string): Promise<Resolved | undefined> {
  const many = await resolveMany(tx, actor, [path]);
  return many.get(path.toLowerCase());
}

/** Batch version of resolvePath: two queries for any number of paths. Keyed by lowercased path. */
export async function resolveMany(tx: Tx, actor: Actor, paths: string[]): Promise<Map<string, Resolved>> {
  const all = new Set<string>();
  for (const p of paths) for (const a of ancestorPaths(p)) all.add(a);
  const byPath = await loadNodesByPaths(tx, [...all]);
  const acl = await loadAcl(tx, [...byPath.values()].map((n) => n.id));
  const out = new Map<string, Resolved>();
  for (const p of paths) {
    const chain: NodeRow[] = [];
    let complete = true;
    for (const a of ancestorPaths(p)) {
      const n = byPath.get(a.toLowerCase());
      if (!n) {
        complete = false;
        break;
      }
      chain.push(n);
    }
    if (!complete || chain.length === 0) continue;
    out.set(p.toLowerCase(), { node: chain[chain.length - 1]!, chain, eff: resolveAccess(actor, chain, acl) });
  }
  return out;
}

/** Live descendants of `path` down to `maxDepth` levels below it. */
export async function loadDescendants(tx: Tx, path: string, levels: number): Promise<NodeRow[]> {
  const base = depthOf(path);
  const prefix = path === "/" ? "/" : path.toLowerCase() + "/";
  return tx
    .select()
    .from(nodes)
    .where(
      and(
        isNull(nodes.deletedAt),
        sql`lower(${nodes.path}) like ${likePrefix(prefix)} escape '\\'`,
        sql`(length(${nodes.path}) - length(replace(${nodes.path}, '/', ''))) <= ${base + levels}`,
      ),
    );
}

export function likePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
}
