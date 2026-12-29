// Web Push: the server's key pair and delivery of one message to one device.
import { createECDH, hkdfSync } from "node:crypto";
import { env } from "@cw/config";
import { sendNotification } from "web-push";

export interface PushMessage {
  title: string;
  body: string;
  /** Path on the main origin to open when tapped. */
  url: string;
  tag: string;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

let keys: { publicKey: string; privateKey: string } | undefined;

/**
 * The key pair devices subscribe to (VAPID), derived from INTERNAL_SECRET so there is no extra secret to set up.
 * Changing INTERNAL_SECRET therefore means that every device has to turn notifications on again.
 */
export function vapidKeys(): { publicKey: string; privateKey: string } {
  if (!keys) {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(hkdfSync("sha256", env.INTERNAL_SECRET, "", "context-world web push v1", 32)));
    // Padded: getPrivateKey() drops leading zero bytes.
    const priv = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
    keys = { publicKey: ecdh.getPublicKey().toString("base64url"), privateKey: priv.toString("base64url") };
  }
  return keys;
}

const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

/** The server posts to this URL, so only the browsers' own push services are accepted. */
export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && !url.username && PUSH_HOSTS.some((h) => h.test(url.hostname));
  } catch {
    return false;
  }
}

/** "gone": the device unsubscribed and should be forgotten. Throws on errors that may pass. */
export type Deliver = (to: PushTarget, message: PushMessage) => Promise<"ok" | "gone">;

export const deliver: Deliver = async (to, message) => {
  try {
    await sendNotification({ endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } }, JSON.stringify(message), {
      // Apple rejects subjects that are not https or mailto.
      vapidDetails: { subject: env.PUBLIC_URL.startsWith("https://") ? env.PUBLIC_URL : "mailto:dev@example.com", ...vapidKeys() },
      TTL: 24 * 3600,
      timeout: 10_000,
      urgency: "high",
    });
    return "ok";
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return "gone";
    // The error object carries the endpoint, which is a secret of the device: keep it out of logs.
    throw new Error(`push service ${new URL(to.endpoint).hostname} answered ${status ?? (err as Error).message}`);
  }
};
