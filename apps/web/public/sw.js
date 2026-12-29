// Service worker: shows push notifications and opens the right page when one is tapped. It caches nothing.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {};
  try {
    m = e.data.json();
  } catch {}
  // Browsers require that every push shows something.
  e.waitUntil(self.registration.showNotification(m.title || "context-world", { body: m.body || "", tag: m.tag, icon: "/icons/icon-192.png", data: { url: m.url || "/" } }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/", self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: "window" });
      if (open) {
        await open.focus();
        try {
          return await open.navigate(url.href);
        } catch {}
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});
