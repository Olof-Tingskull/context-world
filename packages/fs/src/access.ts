import type { Access } from "@cw/db";
import type { Actor } from "./actor";
import { SYSTEM_USER_ID } from "./actor";
import { isUnder } from "./paths";

export interface ChainNode {
  id: string;
  path: string;
  ownerId: string;
  locked: boolean;
}

export interface AclRow {
  nodeId: string;
  principalType: "user" | "everyone";
  userId: string | null;
  access: Access;
}

export interface Effective {
  /** Owner of the node or of an ancestor (or the system actor). */
  owner: boolean;
  /** The granted level when not owner; "write" for owners. Null means no access. */
  level: Access | null;
  canRead: boolean;
  canWrite: boolean;
  /** Can load an app's public files and call its server functions. Read or write imply use. */
  canUse: boolean;
  canShare: boolean;
}

const RANK: Record<Access, number> = { use: 1, read: 2, write: 3 };

export function maxAccess(levels: Access[]): Access | null {
  let best: Access | null = null;
  for (const l of levels) if (!best || RANK[l] > RANK[best]) best = l;
  return best;
}

function rowMatches(actor: Actor, row: AclRow): boolean {
  if (actor.kind !== "user") return false;
  if (row.principalType === "everyone") return true;
  return row.userId === actor.userId;
}

export const NO_ACCESS: Effective = { owner: false, level: null, canRead: false, canWrite: false, canUse: false, canShare: false };
const FULL: Effective = { owner: true, level: "write", canRead: true, canWrite: true, canUse: true, canShare: true };

/**
 * Resolves access for the last node of `chain` (outermost first, the node itself last).
 * 1. Owner of the node or any ancestor: full access.
 * 2. Otherwise the nearest node upward that has ACL rows decides; none means no access.
 * 3. Locked nodes in the chain can only be changed by their own owner.
 */
export function resolveAccess(actor: Actor, chain: ChainNode[], aclByNode: Map<string, AclRow[]>): Effective {
  const target = chain[chain.length - 1];
  if (!target) return NO_ACCESS;
  if (actor.kind === "system") return FULL;
  if (actor.kind === "anonymous") return NO_ACCESS;
  if (actor.kind === "link") {
    if (!isUnder(target.path, actor.nodePath)) return NO_ACCESS;
    const read = actor.access === "read";
    return { owner: false, level: actor.access, canRead: read, canWrite: false, canUse: true, canShare: false };
  }

  let owner = false;
  let decided: Access | null | undefined; // undefined = no ACL seen yet
  for (const node of chain) {
    if (node.ownerId === actor.userId) owner = true;
    const rows = aclByNode.get(node.id);
    if (rows && rows.length > 0) decided = maxAccess(rows.filter((r) => rowMatches(actor, r)).map((r) => r.access));
  }
  const lockedByOther = chain.some((n) => n.locked && n.ownerId !== actor.userId);
  if (owner) return { ...FULL, canWrite: !lockedByOther };
  const level = decided ?? null;
  const canRead = level === "read" || level === "write";
  return {
    owner: false,
    level,
    canRead,
    canWrite: level === "write" && !lockedByOther,
    canUse: level !== null,
    canShare: false,
  };
}

/** For pages: the owner of the page's root can also read the file (prevents cross-tree leaks). */
export function systemReadableOnlyUnder(path: string): boolean {
  return isUnder(path, "/system");
}

export { SYSTEM_USER_ID };
