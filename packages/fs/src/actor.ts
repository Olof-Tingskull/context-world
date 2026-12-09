/** The system user owns /system and acts for background chores. */
export const SYSTEM_USER_ID = "system";
export const SYSTEM_HANDLE = "system";

export type Actor =
  | { kind: "user"; userId: string }
  | { kind: "system" }
  /** Anyone holding a public link token: access only inside the linked node's subtree. */
  | { kind: "link"; linkId: string; nodeId: string; nodePath: string; access: "read" | "use" }
  | { kind: "anonymous" };

export const systemActor: Actor = { kind: "system" };
export const anonymousActor: Actor = { kind: "anonymous" };
export function userActor(userId: string): Actor {
  return { kind: "user", userId };
}

/** The user id an actor writes as (for created_by), if any. */
export function actorUserId(actor: Actor): string | null {
  if (actor.kind === "user") return actor.userId;
  if (actor.kind === "system") return SYSTEM_USER_ID;
  return null;
}
