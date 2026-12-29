"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { errorText, Modal } from "./Dialogs";
import { BellIcon } from "./Icons";
import { Alert, Badge, CopyButton, Loading, relativeTime, Spinner } from "./ui";

interface AppKey {
  id: string;
  name: string;
  expectEveryHours: number | null;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  silentSince: string | null;
}

/** Service keys of an app: create (shown once), see when each last delivered, remove. */
export function AppKeysDialog({ path, url, api: open, takesFiles, onClose }: { path: string; url: string; api: string[]; takesFiles: boolean; onClose: () => void }) {
  const [keys, setKeys] = useState<AppKey[] | null>(null);
  const [name, setName] = useState("");
  const [hours, setHours] = useState("");
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.get<{ keys: AppKey[] }>("/app-keys", { path }).then((r) => setKeys(r.keys)).catch((e) => setError(errorText(e)));
  }, [path]);
  useEffect(load, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await api.send<{ key: string; info: AppKey }>("POST", "/app-keys", { path, name: name.trim(), expectEveryHours: hours ? Number(hours) : null });
      setCreated({ name: r.info.name, key: r.key });
      setName("");
      setHours("");
      load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api.send("DELETE", `/app-keys/${id}`);
      setRemoving(null);
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const targets = [...open.map((fn) => `/__api/${fn}`), ...(takesFiles ? ["/__files"] : [])];
  return (
    <Modal title="Service keys" subtitle={path} onClose={onClose}>
      <p className="text-sm text-stone-600">A key lets a program outside context-world send data to this app. It cannot read your files or reach other apps.</p>
      <div className="mt-2 space-y-1">
        {targets.map((t) => (
          <code key={t} className="block truncate rounded bg-stone-100 px-2 py-1 font-mono text-xs text-stone-700">
            POST {url}
            {t}
          </code>
        ))}
      </div>
      {error && <Alert className="mt-3">{error}</Alert>}
      {created && (
        <Alert tone="success" className="mt-3">
          <div className="font-medium">Key for {created.name}. Copy it now: it is not shown again.</div>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1 font-mono text-xs">{created.key}</code>
            <CopyButton text={created.key} />
          </div>
        </Alert>
      )}
      {!keys && !error && <Loading className="py-6" />}
      {keys && keys.length > 0 && (
        <ul className="mt-4 divide-y divide-stone-100 rounded-lg border border-stone-200">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span className="truncate">{k.name}</span>
                  {k.silentSince && <Badge tone="amber">silent</Badge>}
                </div>
                <div className="text-xs text-stone-500">
                  {k.lastOkAt ? `Last delivery ${relativeTime(k.lastOkAt)}` : "Never used"}
                  {k.expectEveryHours ? ` · expected every ${k.expectEveryHours} h` : ""}
                </div>
                {k.lastError && <div className="mt-0.5 text-xs break-words text-red-700">{k.lastError}</div>}
              </div>
              {removing === k.id ? (
                <button className="btn text-red-700" onClick={() => remove(k.id)}>
                  Remove key?
                </button>
              ) : (
                <button className="btn-ghost" onClick={() => setRemoving(k.id)}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={create} className="mt-4 flex flex-wrap items-end gap-2">
        <label className="min-w-32 flex-1">
          <span className="label mb-1 block">Name</span>
          <input className="input w-full" placeholder="swedbank" value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label className="w-40">
          <span className="label mb-1 block">Warn after (hours)</span>
          <input className="input w-full" type="number" min={1} max={8784} placeholder="never" value={hours} onChange={(e) => setHours(e.target.value)} />
        </label>
        <button className="btn-primary" disabled={busy || !name.trim()}>
          {busy && <Spinner className="h-3.5 w-3.5" />} Create key
        </button>
      </form>
    </Modal>
  );
}

interface AppAlert {
  keyId: string;
  appName: string;
  appPath: string;
  silentSince: string;
  message: string;
}

/** The bell in the top bar: sources that should have delivered data by now. Hidden while all is well. */
export function AlertsBell() {
  const [alerts, setAlerts] = useState<AppAlert[]>([]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const load = () => void api.get<{ alerts: AppAlert[] }>("/app-alerts").then((r) => setAlerts(r.alerts)).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", click);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", click);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!alerts.length) return null;
  return (
    <div className="relative shrink-0" ref={box}>
      <button className="btn-icon relative" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${alerts.length} source${alerts.length > 1 ? "s" : ""} missing data`}>
        <BellIcon />
        <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-stone-900">{alerts.length}</span>
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-1.5 w-80 max-w-[90vw] rounded-xl border border-stone-200 bg-white p-1 shadow-xl">
          {alerts.map((a) => (
            <Link key={a.keyId} href={`/f${a.appPath}`} className="block rounded-lg px-3 py-2 hover:bg-stone-100" onClick={() => setOpen(false)}>
              <div className="text-sm text-stone-900">{a.message}</div>
              <div className="mt-0.5 text-xs text-stone-500">Noticed {relativeTime(a.silentSince)}</div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
