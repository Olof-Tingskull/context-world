// Who else reaches a node, told to its owner. Access itself is decided in access.ts.
import { nodes, shareLinks, type Tx } from "@cw/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AclRow, ChainNode } from "./access";

export interface Sharing {
  /** public: anyone with a link, without logging in. shared: people or everyone who is logged in. */
  level: "public" | "shared";
  /** Set on the node itself, not only on a folder around it. */
  own: boolean;
  /** The node where it is set. */
  from: string;
  everyone: boolean;
  people: number;
}

/** Which of the nodes have a public link that works. */
export async function loadLinked(tx: Tx, nodeIds: string[]): Promise<Set<string>> {
  if (nodeIds.length === 0) return new Set();
  const rows = await tx
    .select({ nodeId: shareLinks.nodeId })
    .from(shareLinks)
    .innerJoin(nodes, eq(nodes.id, shareLinks.nodeId))
    .where(and(inArray(shareLinks.nodeId, nodeIds), isNull(shareLinks.revokedAt), sql`(${shareLinks.expiresAt} is null or ${shareLinks.expiresAt} > now())`));
  return new Set(rows.map((r) => r.nodeId));
}

/** For the last node of `chain` (outermost first). Undefined when only the owner reaches it. */
export function sharingOf(chain: ChainNode[], acl: Map<string, AclRow[]>, linked: Set<string>): Sharing | undefined {
  const node = chain.at(-1);
  // As in resolveAccess: the nearest node with ACL rows decides, while a link covers everything below it.
  const granted = chain.findLast((n) => !!acl.get(n.id)?.length);
  const open = chain.findLast((n) => linked.has(n.id));
  if (!node || (!granted && !open)) return undefined;
  const rows = granted ? acl.get(granted.id)! : [];
  return {
    level: open ? "public" : "shared",
    own: open?.id === node.id || granted?.id === node.id,
    from: (open ?? granted)!.path,
    everyone: rows.some((r) => r.principalType === "everyone"),
    people: rows.filter((r) => r.principalType === "user").length,
  };
}
