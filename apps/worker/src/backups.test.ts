import { addDevice, vapidKeys } from "@cw/notify";
import { env } from "@cw/config";
import { getDb } from "@cw/db";
import { sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { createUser, resetWorld } from "../../../test/helpers";
import { watchBackups } from "./backups";

const ran = (kind: string, ok: boolean, hoursAgo: number) => getDb().execute(sql`insert into backup_runs (kind, ok, created_at) values (${kind}, ${ok}, now() - make_interval(hours => ${hoursAgo}))`);

beforeEach(async () => {
  await resetWorld();
  await getDb().execute(sql`truncate backup_runs`);
  const anna = await createUser("anna");
  await addDevice(anna.actor, { endpoint: "https://web.push.apple.com/1", p256dh: vapidKeys().publicKey, auth: Buffer.alloc(16, 1).toString("base64url") });
  env.BACKUP_ALERT_HANDLE = "anna";
});

it("warns once a day when backups or the restore test have not succeeded for too long", async () => {
  expect(await watchBackups()).toBeNull(); // backups are not in use
  await ran("run", true, 20);
  await ran("run", false, 1);
  expect(await watchBackups()).toBeNull(); // one failure is retried first
  await ran("verify", true, 300);
  expect(await watchBackups()).toContain("återställer");
  expect(await watchBackups()).toBeNull(); // already told
  await getDb().execute(sql`truncate notifications, backup_runs`);
  await ran("run", false, 40);
  expect(await watchBackups()).toContain("Ingen backup");
});
