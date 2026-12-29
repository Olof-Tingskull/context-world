import { getDb, jobs, notifications } from "@cw/db";
import { drain } from "@cw/jobs";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { addDevice, cancel, countDevices, type Deliver, isPushEndpoint, notify, notifyHandlers, scheduled, send, vapidKeys } from "./index";

let anna: TestUser;
let bob: TestUser;
const device = (n: number) => ({ endpoint: `https://web.push.apple.com/${n}`, p256dh: vapidKeys().publicKey, auth: Buffer.alloc(16, n).toString("base64url") });
const status = async (id: string) => (await getDb().select().from(notifications).where(eq(notifications.id, id)))[0]!.status;

beforeEach(async () => {
  await resetWorld();
  anna = await createUser("anna");
  bob = await createUser("bob");
});

describe("notifications", () => {
  it("only accepts the browsers' push services", async () => {
    for (const bad of ["http://web.push.apple.com/x", "https://127.0.0.1/x", "https://push.apple.com.evil.com/x", "https://evilpush.apple.com/x", "https://fcm.googleapis.com:8080/x"]) expect(isPushEndpoint(bad), bad).toBe(false);
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    await expect(addDevice(anna.actor, { ...device(1), endpoint: "https://db:5432/x" })).rejects.toThrow("push service");
  });

  it("needs a device, a future time and a path the user can see", async () => {
    await expect(notify(anna.actor, { title: "x" })).rejects.toThrow("No device");
    await addDevice(anna.actor, device(1));
    await expect(notify(anna.actor, { title: "x", at: new Date(Date.now() - 3_600_000) })).rejects.toThrow("has passed");
    await expect(notify(anna.actor, { title: "x", path: "/bob/memory.md" })).rejects.toThrow();
  });

  it("sends to the user's own devices only and forgets those that are gone", async () => {
    expect(await addDevice(anna.actor, device(1))).toBe(true);
    expect(await addDevice(anna.actor, device(1))).toBe(false);
    await addDevice(anna.actor, device(2));
    await addDevice(bob.actor, device(3));
    const n = await notify(anna.actor, { title: "Hej", body: "Då", path: "/anna/memory.md" });
    const got: string[] = [];
    const via: Deliver = async (to, m) => {
      expect(m).toMatchObject({ title: "Hej", body: "Då", url: "/f/anna/memory.md" });
      got.push(to.endpoint);
      return to.endpoint.endsWith("1") ? "ok" : "gone";
    };
    await send(n.id, false, via);
    await send(n.id, false, via); // already sent
    expect(got.sort()).toEqual([device(1).endpoint, device(2).endpoint]);
    expect(await status(n.id)).toBe("sent");
    expect(await countDevices(anna.actor)).toBe(1);
  });

  it("retries while the push service is down and then gives up", async () => {
    await addDevice(anna.actor, device(1));
    const n = await notify(anna.actor, { title: "Hej" });
    const down: Deliver = async () => { throw new Error("503"); };
    await expect(send(n.id, false, down)).rejects.toThrow("503");
    expect(await status(n.id)).toBe("scheduled");
    await send(n.id, true, down);
    expect(await status(n.id)).toBe("failed");
  });

  it("keeps a reminder until its time, and only its owner can cancel it", async () => {
    await addDevice(anna.actor, device(1));
    const at = new Date(Date.now() + 3_600_000);
    const n = await notify(anna.actor, { title: "Ring", at });
    expect(await drain(notifyHandlers)).toBe(0);
    const [job] = await getDb().select().from(jobs).where(eq(jobs.kind, "send_notification"));
    expect(Math.abs(job!.runAfter.getTime() - at.getTime())).toBeLessThan(60_000);
    await expect(cancel(bob.actor, n.id)).rejects.toThrow("No waiting reminder");
    expect(await scheduled(bob.actor)).toEqual([]);
    await cancel(anna.actor, n.id);
    expect(await scheduled(anna.actor)).toEqual([]);
    await send(n.id, false, async () => { throw new Error("must not be sent"); });
  });
});
