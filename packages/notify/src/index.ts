// Notifications to a user's phone and computers (Web Push), now or at a set time. Owns push_devices and notifications.
import { getDb, notifications, pushDevices } from "@cw/db";
import { type Actor, FsError, info } from "@cw/fs";
import { enqueue, type Handler } from "@cw/jobs";
import { and, asc, eq } from "drizzle-orm";
import { type Deliver, deliver, isPushEndpoint, type PushTarget } from "./push";

export { type Deliver, isPushEndpoint, vapidKeys } from "./push";

export type Notification = typeof notifications.$inferSelect;

const MAX_DEVICES = 20;
const MAX_SCHEDULED = 200;
const JOB = "send_notification";

function userId(actor: Actor): string {
  if (actor.kind !== "user") throw new FsError("FORBIDDEN", "Only a logged-in user has notifications.");
  return actor.userId;
}

/** Returns whether the device was new, also when the push service had declared it gone and it was forgotten. */
export async function addDevice(actor: Actor, device: PushTarget): Promise<boolean> {
  const id = userId(actor);
  if (!isPushEndpoint(device.endpoint)) throw new FsError("INVALID", "Not a known push service (Apple, Google, Mozilla or Microsoft).");
  if (Buffer.from(device.p256dh, "base64url").length !== 65 || Buffer.from(device.auth, "base64url").length !== 16) {
    throw new FsError("INVALID", "The push subscription's keys are malformed.");
  }
  const known = (await getDb().$count(pushDevices, eq(pushDevices.endpoint, device.endpoint))) > 0;
  if (!known && (await countDevices(actor)) >= MAX_DEVICES) throw new FsError("INVALID", `At most ${MAX_DEVICES} devices. Turn notifications off on one of them first.`);
  // The endpoint belongs to the browser: whoever is logged in there now gets its notifications.
  await getDb()
    .insert(pushDevices)
    .values({ userId: id, ...device })
    .onConflictDoUpdate({ target: pushDevices.endpoint, set: { userId: id, p256dh: device.p256dh, auth: device.auth } });
  return !known;
}

export async function removeDevice(actor: Actor, endpoint: string): Promise<void> {
  await getDb()
    .delete(pushDevices)
    .where(and(eq(pushDevices.userId, userId(actor)), eq(pushDevices.endpoint, endpoint)));
}

export async function countDevices(actor: Actor): Promise<number> {
  return getDb().$count(pushDevices, eq(pushDevices.userId, userId(actor)));
}

/** Sends a notification to all the user's devices, now or at `at`. The worker delivers it. */
export async function notify(actor: Actor, input: { title: string; body?: string; path?: string; at?: Date }): Promise<Notification> {
  const id = userId(actor);
  if (!(await countDevices(actor))) {
    throw new FsError("INVALID", "No device has notifications turned on. Ask the user to open Settings in the context-world web app on their phone and turn them on.");
  }
  if (input.path) await info(actor, input.path); // NOT_FOUND unless the user can see it
  const now = Date.now();
  const at = input.at?.getTime() ?? now;
  if (at < now - 60_000) throw new FsError("INVALID", `That time has passed. It is ${new Date(now).toISOString()} now.`);
  if (at > now + 366 * 86_400_000) throw new FsError("INVALID", "At most one year ahead.");
  if ((await scheduled(actor)).length >= MAX_SCHEDULED) throw new FsError("INVALID", `At most ${MAX_SCHEDULED} reminders can wait at once. Cancel some first.`);
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .insert(notifications)
      .values({ userId: id, title: input.title, body: input.body ?? "", path: input.path, dueAt: new Date(at) })
      .returning();
    await enqueue(JOB, { id: row!.id }, { key: `notification:${row!.id}`, delayMs: at - now, maxAttempts: 6 }, tx as never);
    return row!;
  });
}

/** Reminders that have not been sent yet, soonest first. */
export async function scheduled(actor: Actor): Promise<Notification[]> {
  return getDb()
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId(actor)), eq(notifications.status, "scheduled")))
    .orderBy(asc(notifications.dueAt));
}

export async function cancel(actor: Actor, id: string): Promise<Notification> {
  const [row] = await getDb()
    .update(notifications)
    .set({ status: "cancelled" })
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId(actor)), eq(notifications.status, "scheduled")))
    .returning();
  if (!row) throw new FsError("NOT_FOUND", `No waiting reminder with id ${id}. List them with reminders.`);
  return row;
}

/** Delivers one notification. Throws, and so retries, only while no device has received it. */
export async function send(id: string, lastAttempt: boolean, via: Deliver = deliver): Promise<void> {
  const db = getDb();
  const [n] = await db.select().from(notifications).where(eq(notifications.id, id));
  if (n?.status !== "scheduled") return;
  const devices = await db.select().from(pushDevices).where(eq(pushDevices.userId, n.userId));
  const url = n.path ? `/f${n.path.split("/").map(encodeURIComponent).join("/")}` : "/";
  let ok = 0;
  const errors: string[] = [];
  await Promise.all(
    devices.map(async (d) => {
      try {
        if ((await via(d, { title: n.title, body: n.body, url, tag: n.id })) === "ok") ok++;
        else await db.delete(pushDevices).where(eq(pushDevices.id, d.id));
      } catch (err) {
        errors.push((err as Error).message);
      }
    }),
  );
  const error = errors.join("; ") || null;
  if (!ok && errors.length && !lastAttempt) throw new Error(error!);
  await db
    .update(notifications)
    .set(ok ? { status: "sent", error } : { status: "failed", error: error ?? (devices.length ? "The push service no longer knows the device. Open Settings on it to connect it again." : "No device has notifications turned on.") })
    .where(eq(notifications.id, id));
}

export const notifyHandlers: Record<string, Handler> = {
  [JOB]: (job) => send(job.payload.id as string, job.attempts >= job.maxAttempts),
};
