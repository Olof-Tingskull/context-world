"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Alert, Spinner } from "./ui";

interface Reminder {
  id: string;
  title: string;
  body: string;
  dueAt: string;
}

/** loading; install: iPhone, not opened from the Home Screen; off/on: this browser's subscription. */
type State = "loading" | "unsupported" | "install" | "denied" | "off" | "on";

function toBytes(key: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

async function subscribe(reg: ServiceWorkerRegistration, publicKey: string): Promise<void> {
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) });
  await api.send("POST", "/notify/devices", sub.toJSON());
}

async function detect(publicKey: string): Promise<State> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    const apple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    return apple ? "install" : "unsupported";
  }
  const reg = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  if (Notification.permission === "denied") return "denied";
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return "off";
  // Also moves the device to the user who is logged in now. If the server did not know it, the push service has
  // probably declared it gone while the browser still believes in it: get a fresh subscription.
  const { added } = await api.send<{ added: boolean }>("POST", "/notify/devices", sub.toJSON());
  if (added) {
    await api.send("POST", "/notify/devices/remove", { endpoint: sub.endpoint });
    await sub.unsubscribe();
    await subscribe(reg, publicKey);
  }
  return "on";
}

/** Asks for permission and subscribes this browser. Must run straight from a tap: Safari only asks then. */
async function enable(publicKey: string): Promise<State> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  const reg = await navigator.serviceWorker.ready;
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  await subscribe(reg, publicKey);
  return "on";
}

const ASKED = "cw-notifications-asked";

/** Asks when the app is opened whether it may send notifications, until answered. Also reconnects a device the server has forgotten. */
export function NotificationPrompt() {
  const [ask, setAsk] = useState<"allow" | "install" | null>(null);
  const [publicKey, setPublicKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .get<{ publicKey: string }>("/notify")
      .then(async (r) => {
        setPublicKey(r.publicKey);
        const state = await detect(r.publicKey);
        if (localStorage.getItem(ASKED)) return;
        if (state === "install") setAsk("install");
        else if (state === "off" && Notification.permission === "default") setAsk("allow");
      })
      .catch(() => {}); // Settings shows what is wrong.
  }, []);

  if (!ask) return null;
  const close = () => {
    localStorage.setItem(ASKED, "1");
    setAsk(null);
  };
  const allow = async () => {
    setBusy(true);
    setError("");
    try {
      await enable(publicKey);
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-950" role="region" aria-label="Notifications">
      <p className="min-w-52 flex-1">
        {ask === "allow" ? (
          <>
            <span className="font-medium">May context-world send you notifications?</span> Claude can then remind you of things.
          </>
        ) : (
          <>
            <span className="font-medium">Get the app and notifications:</span> in Safari tap Share, then Add to Home Screen, and open it from there.
          </>
        )}
        {error && <span className="block text-red-700">{error}</span>}
      </p>
      <div className="flex gap-2">
        {ask === "allow" && (
          <button type="button" className="btn-primary" onClick={allow} disabled={busy}>
            Allow
          </button>
        )}
        <button type="button" className="btn" onClick={close} disabled={busy}>
          Not now
        </button>
      </div>
    </div>
  );
}

/** Turns push notifications on or off for this browser and lists the waiting reminders. */
export function Notifications() {
  const [state, setState] = useState<State>("loading");
  const [publicKey, setPublicKey] = useState("");
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const load = useCallback(async () => {
    const r = await api.get<{ publicKey: string; reminders: Reminder[] }>("/notify");
    setPublicKey(r.publicKey);
    setReminders(r.reminders);
    return r.publicKey;
  }, []);

  useEffect(() => {
    load()
      .then(detect)
      .then(setState)
      .catch((err: Error) => {
        setMessage({ tone: "error", text: err.message });
        setState("off");
      });
  }, [load]);

  const run = (fn: () => Promise<string | null>) => async () => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ tone: "success", text });
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const turnOn = run(async () => {
    setState(await enable(publicKey));
    return null;
  });

  const turnOff = run(async () => {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (sub) {
      await api.send("POST", "/notify/devices/remove", { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    setState("off");
    return null;
  });

  const test = run(async () => {
    await api.send("POST", "/notify/test");
    return "Sent. It should arrive on all your devices in a few seconds.";
  });

  const cancel = (id: string) =>
    run(async () => {
      await api.send("DELETE", `/notify/reminders/${id}`);
      await load();
      return null;
    });

  return (
    <section className="card p-5 sm:p-6" id="notifications">
      <h2 className="text-base font-semibold">Notifications</h2>
      <p className="mt-2 text-sm text-stone-600">Claude can send reminders to this device. Turn them on once on each phone and computer.</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {state === "loading" && <Spinner className="text-stone-400" />}
        {state === "off" && (
          <button type="button" className="btn-primary" onClick={turnOn} disabled={busy || !publicKey}>
            Turn on notifications
          </button>
        )}
        {state === "on" && (
          <>
            <button type="button" className="btn-primary" onClick={test} disabled={busy}>
              Send a test
            </button>
            <button type="button" className="btn" onClick={turnOff} disabled={busy}>
              Turn off
            </button>
          </>
        )}
        {state === "install" && (
          <Alert tone="info">On iPhone and iPad, add context-world to the Home Screen first: in Safari tap Share, then Add to Home Screen. Open it from there and come back to this page.</Alert>
        )}
        {state === "denied" && <Alert tone="warning">Notifications are blocked for this site. Allow them in the settings of your phone or browser and reload.</Alert>}
        {state === "unsupported" && <Alert tone="warning">This browser cannot receive notifications.</Alert>}
      </div>
      {message && (
        <Alert tone={message.tone} className="mt-3">
          {message.text}
        </Alert>
      )}
      {reminders.length > 0 && (
        <>
          <h3 className="label mt-5">Waiting reminders</h3>
          <ul className="mt-1 divide-y divide-stone-100">
            {reminders.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-stone-900">{r.title}</div>
                  <div className="text-xs text-stone-500">{new Date(r.dueAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</div>
                </div>
                <button type="button" className="btn" onClick={cancel(r.id)} disabled={busy}>
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
