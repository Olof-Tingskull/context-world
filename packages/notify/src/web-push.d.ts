// web-push ships no types. Only what @cw/notify uses.
declare module "web-push" {
  export function sendNotification(
    sub: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL?: number; timeout?: number; urgency?: "very-low" | "low" | "normal" | "high" },
  ): Promise<{ statusCode: number }>;
}
