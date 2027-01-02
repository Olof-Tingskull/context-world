import { randomBytes } from "node:crypto";
import { aclEntries, type Access, type Db, getDb, nodes, shareLinks } from "@cw/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Actor } from "./actor";
import { FsError } from "./errors";
import { accessLabel, type AccessLabel } from "./listing";
import { normalizePath } from "./paths";
import { findLive, loadAcl, resolvePath } from "./repo";
import { schemaPathForRef } from "./schemas";
import { type NodeInfo, requireAccess, toInfo } from "./service";
import { loadLinked, type Sharing, sharingOf } from "./sharing";

export type ShareTarget = { type: "user"; userId: string } | { type: "everyone" };

const LEVELS: Access[] = ["read", "use", "write"];

function requireOwner(eff: { canShare: boolean }, path: string): void {
  if (!eff.canShare) throw new FsError("FORBIDDEN", `Only the owner of ${path} can change who it is shared with.`);
}

/** Grants a user or everyone (all logged-in users) access to a node and its subtree. */
export async function share(actor: Actor, path: string, target: ShareTarget, access: Access, db: Db = getDb()): Promise<void> {
  const p = normalizePath(path);
  if (!LEVELS.includes(access)) throw new FsError("INVALID", `access must be one of ${LEVELS.join(", ")}.`);
  const { node, eff } = await requireAccess(db, actor, p, "visible");
  requireOwner(eff, p);
  if (target.type === "user" && target.userId === node.ownerId) {
    throw new FsError("INVALID", `That user already owns ${p}.`);
  }
  const createdBy = actor.kind === "user" ? actor.userId : null;
  await db
    .insert(aclEntries)
    .values({
      nodeId: node.id,
      principalType: target.type,
      userId: target.type === "user" ? target.userId : null,
      access,
      createdBy,
    })
    .onConflictDoUpdate({ target: [aclEntries.nodeId, aclEntries.principalType, aclEntries.userId], set: { access } });
}

export async function unshare(actor: Actor, path: string, target: ShareTarget, db: Db = getDb()): Promise<boolean> {
  const p = normalizePath(path);
  const { node, eff } = await requireAccess(db, actor, p, "visible");
  requireOwner(eff, p);
  const res = await db
    .delete(aclEntries)
    .where(
      and(
        eq(aclEntries.nodeId, node.id),
        eq(aclEntries.principalType, target.type),
        target.type === "user" ? eq(aclEntries.userId, target.userId) : isNull(aclEntries.userId),
      ),
    )
    .returning({ id: aclEntries.id });
  return res.length > 0;
}

export interface ShareLinkInfo {
  id: string;
  token: string;
  nodePath: string;
  access: "read" | "use";
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/** Creates a public link: anyone with the token can read (or use, for apps) the node and its subtree without logging in. */
export async function createShareLink(
  actor: Actor,
  path: string,
  access: "read" | "use" = "read",
  opts: { expiresAt?: Date } = {},
  db: Db = getDb(),
): Promise<ShareLinkInfo> {
  const p = normalizePath(path);
  const { node, eff } = await requireAccess(db, actor, p, "visible");
  requireOwner(eff, p);
  const token = randomBytes(18).toString("base64url");
  const rows = await db
    .insert(shareLinks)
    .values({ token, nodeId: node.id, access, createdBy: actor.kind === "user" ? actor.userId : null, expiresAt: opts.expiresAt })
    .returning();
  const r = rows[0]!;
  return {
    id: r.id,
    token,
    nodePath: node.path,
    access,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    revokedAt: null,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function listShareLinks(actor: Actor, path: string, db: Db = getDb()): Promise<ShareLinkInfo[]> {
  const p = normalizePath(path);
  const { node, eff } = await requireAccess(db, actor, p, "visible");
  requireOwner(eff, p);
  const rows = await db
    .select()
    .from(shareLinks)
    .where(and(eq(shareLinks.nodeId, node.id), isNull(shareLinks.revokedAt)));
  return rows.map((r) => ({
    id: r.id,
    token: r.token,
    nodePath: node.path,
    access: r.access,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    revokedAt: null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function revokeShareLink(actor: Actor, linkId: string, db: Db = getDb()): Promise<void> {
  const link = (await db.select().from(shareLinks).where(eq(shareLinks.id, linkId)))[0];
  if (!link) throw new FsError("NOT_FOUND", "No such link.");
  const node = (await db.select().from(nodes).where(eq(nodes.id, link.nodeId)))[0];
  if (!node) throw new FsError("NOT_FOUND", "No such link.");
  const { eff } = await requireAccess(db, actor, node.path, "visible");
  requireOwner(eff, node.path);
  await db.update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, linkId));
}

/** Turns a public link token into a link actor, or null when the link is unknown, revoked, expired or its node is gone. */
export async function resolveShareLink(token: string, db: Db = getDb()): Promise<{ actor: Actor; nodePath: string; access: "read" | "use" } | null> {
  if (!token || token.length > 100) return null;
  const rows = await db
    .select({ link: shareLinks, node: nodes })
    .from(shareLinks)
    .innerJoin(nodes, eq(nodes.id, shareLinks.nodeId))
    .where(and(eq(shareLinks.token, token), isNull(shareLinks.revokedAt), isNull(nodes.deletedAt), sql`(${shareLinks.expiresAt} is null or ${shareLinks.expiresAt} > now())`))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    actor: { kind: "link", linkId: row.link.id, nodeId: row.node.id, nodePath: row.node.path, access: row.link.access },
    nodePath: row.node.path,
    access: row.link.access,
  };
}

export interface InfoResult {
  node: NodeInfo;
  access: AccessLabel;
  canWrite: boolean;
  schema: string | null;
  /** Controller status for apps (from the app folder's meta.app). */
  app: Record<string, unknown> | null;
  /** Only for owners. principal is "everyone" or a user id. */
  acl?: { principal: string; principalType: "user" | "everyone"; access: Access }[];
  links?: ShareLinkInfo[];
  /** Only for owners, and only when someone else reaches it, also through a folder around it. */
  sharing?: Sharing;
}

export async function info(actor: Actor, path: string, db: Db = getDb()): Promise<InfoResult> {
  const p = normalizePath(path);
  const { node, eff } = await requireAccess(db, actor, p, "visible");
  let schema: string | null = null;
  if (node.schemaId) {
    const s = (await db.select({ path: nodes.path }).from(nodes).where(eq(nodes.id, node.schemaId)))[0];
    schema = s?.path ?? null;
  }
  let app: Record<string, unknown> | null = null;
  const meta = node.meta as Record<string, unknown>;
  if (meta.app && typeof meta.app === "object") app = meta.app as Record<string, unknown>;
  else if (node.kind === "file" && node.name.toLowerCase() === "app.json" && node.parentId) {
    const parent = (await db.select({ meta: nodes.meta }).from(nodes).where(eq(nodes.id, node.parentId)))[0];
    const pm = parent?.meta as Record<string, unknown> | undefined;
    if (pm?.app && typeof pm.app === "object") app = pm.app as Record<string, unknown>;
  }
  const out: InfoResult = { node: toInfo(node), access: accessLabel(eff), canWrite: eff.canWrite, schema, app };
  if (eff.canShare) {
    const rows = await db.select().from(aclEntries).where(eq(aclEntries.nodeId, node.id));
    out.acl = rows.map((r) => ({ principal: r.principalType === "everyone" ? "everyone" : r.userId!, principalType: r.principalType, access: r.access }));
    out.links = await listShareLinks(actor, p, db);
    const chain = (await resolvePath(db, actor, p))?.chain ?? [];
    const ids = chain.map((n) => n.id);
    out.sharing = sharingOf(chain, await loadAcl(db, ids), await loadLinked(db, ids));
  }
  return out;
}

/** Path of the schema a "$schema" reference points to (exported for adapters). */
export function schemaPath(ref: string): string {
  return schemaPathForRef(ref);
}

export { findLive };
