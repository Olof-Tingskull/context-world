// Consent: a user agreed that an app may know who they are and keep data in their appdata folder. Owns app_grants.
import { appGrants, getDb } from "@cw/db";
import { and, eq } from "drizzle-orm";

export async function hasGrant(appId: string, userId: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: appGrants.id })
    .from(appGrants)
    .where(and(eq(appGrants.appNodeId, appId), eq(appGrants.userId, userId)))
    .limit(1);
  return rows.length > 0;
}

export async function grantApp(appId: string, userId: string): Promise<void> {
  await getDb().insert(appGrants).values({ appNodeId: appId, userId }).onConflictDoNothing();
}

export async function revokeApp(appId: string, userId: string): Promise<void> {
  await getDb()
    .delete(appGrants)
    .where(and(eq(appGrants.appNodeId, appId), eq(appGrants.userId, userId)));
}
