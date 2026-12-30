import { aclEntries, type Db, fileVersions, getDb, nodes } from "@cw/db";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { type Effective, resolveAccess } from "./access";
import type { Actor } from "./actor";
import { FsError } from "./errors";
import { ancestorPaths, isUnder, normalizePath } from "./paths";
import { likePrefix, loadAcl, loadDescendants, type NodeRow, resolvePath } from "./repo";
import { loadLinked, type Sharing, sharingOf } from "./sharing";

export type AccessLabel = "owner" | "write" | "read" | "use" | "none";

export function accessLabel(eff: Effective): AccessLabel {
  if (eff.owner) return "owner";
  return eff.level ?? "none";
}

export interface ListEntry {
  path: string;
  name: string;
  kind: "folder" | "file";
  purpose: string;
  fileKind?: string | null;
  version?: number;
  bytes?: number;
  access: AccessLabel;
  locked?: boolean;
  /** Only for the owner, and only when someone else reaches it. */
  sharing?: Sharing;
  updatedAt: string;
  /** App status (folders that are apps). */
  app?: { status?: unknown; url?: unknown; error?: unknown };
  children?: ListEntry[];
}

/** Paths of nodes under `under` whose ACL rows grant the user something (any level). */
export async function grantPaths(db: Db, actor: Actor, under: string): Promise<string[]> {
  if (actor.kind === "link") return [actor.nodePath];
  if (actor.kind !== "user") return [];
  const prefix = under === "/" ? "/" : under.toLowerCase() + "/";
  const rows = await db
    .select({ path: nodes.path })
    .from(aclEntries)
    .innerJoin(nodes, eq(nodes.id, aclEntries.nodeId))
    .where(
      and(
        isNull(nodes.deletedAt),
        or(eq(aclEntries.userId, actor.userId), eq(aclEntries.principalType, "everyone")),
        sql`lower(${nodes.path}) like ${likePrefix(prefix)} escape '\\'`,
      ),
    );
  return rows.map((r) => r.path);
}

export const MAX_LIST_DEPTH = 6;

/**
 * Lists a folder as a tree. Folders you cannot read but that contain readable descendants
 * are included with only the visible children.
 */
export async function list(actor: Actor, path = "/", depth = 1, db: Db = getDb()): Promise<{ path: string; entries: ListEntry[] }> {
  const p = normalizePath(path);
  const levels = Math.max(1, Math.min(MAX_LIST_DEPTH, Math.floor(depth)));
  const grants = actor.kind === "system" ? [] : await grantPaths(db, actor, p);
  const traversable = (path: string) => grants.some((g) => isUnder(g, path) && g.toLowerCase() !== path.toLowerCase());

  const byLower = new Map<string, NodeRow>();
  if (p !== "/") {
    const base = await resolvePath(db, actor, p);
    if (!base || (!base.eff.canRead && !base.eff.canUse && !traversable(p))) {
      throw new FsError("NOT_FOUND", `Nothing at ${p}, or you do not have access to it.`);
    }
    if (base.node.kind === "file") throw new FsError("INVALID", `${p} is a file. Use read to see its content.`);
    if (!base.eff.canRead && base.eff.canUse && !traversable(p)) {
      throw new FsError("FORBIDDEN", `You can use the app at ${p} but cannot list its files.`);
    }
    for (const n of base.chain) byLower.set(n.path.toLowerCase(), n);
  }

  const descendants = await loadDescendants(db, p, levels);
  for (const n of descendants) byLower.set(n.path.toLowerCase(), n);
  const ids = [...byLower.values()].map((n) => n.id);
  const acl = await loadAcl(db, ids);
  const linked = actor.kind === "user" ? await loadLinked(db, ids) : new Set<string>();

  const fileIds = descendants.filter((n) => n.kind === "file").map((n) => n.id);
  const sizes = new Map<string, number>();
  if (fileIds.length > 0) {
    const rows = await db
      .select({ nodeId: fileVersions.nodeId, bytes: fileVersions.bytes })
      .from(fileVersions)
      .where(and(inArray(fileVersions.nodeId, fileIds), eq(fileVersions.isCurrent, true)));
    for (const r of rows) sizes.set(r.nodeId, r.bytes);
  }

  const chainOf = (n: NodeRow) => ancestorPaths(n.path).map((a) => byLower.get(a.toLowerCase())!);
  const effOf = (n: NodeRow): Effective => resolveAccess(actor, chainOf(n), acl);

  const entries = new Map<string, ListEntry>();
  const roots: ListEntry[] = [];
  const sorted = [...descendants].sort((a, b) => a.path.localeCompare(b.path));
  const expandable = new Set<string>([p.toLowerCase()]);
  for (const n of sorted) {
    const parentKey = n.path.slice(0, n.path.lastIndexOf("/")).toLowerCase() || "/";
    if (!expandable.has(parentKey)) continue;
    const eff = effOf(n);
    const trav = traversable(n.path);
    if (!eff.canRead && !eff.canUse && !trav) continue;
    const meta = n.meta as Record<string, unknown>;
    const entry: ListEntry = {
      path: n.path,
      name: n.name,
      kind: n.kind,
      purpose: n.purpose,
      access: accessLabel(eff),
      updatedAt: n.updatedAt.toISOString(),
    };
    if (n.locked) entry.locked = true;
    if (eff.owner && actor.kind === "user") entry.sharing = sharingOf(chainOf(n), acl, linked);
    if (n.kind === "file") {
      entry.fileKind = n.fileKind;
      entry.version = n.currentVersion;
      entry.bytes = sizes.get(n.id);
    } else {
      entry.children = [];
      // Expand readable folders, and unreadable ones only for their visible children.
      if (eff.canRead || trav) expandable.add(n.path.toLowerCase());
    }
    if (meta.app && typeof meta.app === "object") {
      const a = meta.app as Record<string, unknown>;
      entry.app = { status: a.status, url: a.url, error: a.error };
    }
    entries.set(n.path.toLowerCase(), entry);
    const parentEntry = entries.get(parentKey);
    if (parentEntry) parentEntry.children!.push(entry);
    else roots.push(entry);
  }
  // Folders at the depth limit get no children array (unknown), others keep [] when empty.
  for (const e of entries.values()) {
    if (e.kind === "folder" && e.children && e.children.length === 0 && depthBelow(e.path, p) >= levels) delete e.children;
  }
  return { path: p, entries: roots };
}

function depthBelow(path: string, base: string): number {
  const a = path.split("/").filter(Boolean).length;
  const b = base.split("/").filter(Boolean).length;
  return a - b;
}
