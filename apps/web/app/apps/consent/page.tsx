"use client";
// Consent before an app learns who you are and stores data in your appdata folder.
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";

interface AppInfo {
  host: string;
  url: string;
  name: string;
  description: string | null;
  icon: string | null;
  owner: string;
  canUse: boolean;
  isOwner: boolean;
  granted: boolean;
  dataFolder: string;
}

function Consent() {
  const search = useSearchParams();
  const host = search.get("host") ?? "";
  const ret = search.get("return") ?? "/";
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = `/api/app-session?host=${encodeURIComponent(host)}&return=${encodeURIComponent(ret)}`;

  useEffect(() => {
    api
      .get<AppInfo>("/app-info", { host })
      .then((i) => {
        if (i.granted || i.isOwner) window.location.href = next;
        else setInfo(i);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 403 && /Log in/.test(e.message)) window.location.href = `/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        else setError(e instanceof ApiError ? e.message : String(e));
      });
  }, [host, next]);

  async function allow() {
    setBusy(true);
    try {
      await api.send("POST", "/app-grants", { host });
      window.location.href = next;
    } catch (e) {
      setBusy(false);
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  if (error) return <div className="mx-auto mt-16 max-w-md text-sm text-red-700">{error}</div>;
  if (!info) return <div className="mx-auto mt-16 max-w-md text-stone-500">Loading…</div>;
  if (!info.canUse) return <div className="mx-auto mt-16 max-w-md text-sm">You do not have access to {info.name}. Ask @{info.owner} to share it with you.</div>;
  return (
    <div className="mx-auto mt-16 max-w-md rounded-lg border border-stone-200 bg-white p-6 shadow-sm">
      <div className="text-3xl">{info.icon ?? "▣"}</div>
      <h1 className="mt-2 text-lg font-semibold">{info.name}</h1>
      <div className="text-sm text-stone-500">an app by @{info.owner}</div>
      {info.description && <p className="mt-3 text-sm text-stone-700">{info.description}</p>}
      <div className="mt-5 text-sm font-medium">If you continue, this app can:</div>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-stone-700">
        <li>see your handle and name</li>
        <li>
          keep its own data for you in <code className="rounded bg-stone-100 px-1">{info.dataFolder}</code>
        </li>
        <li>read and write its shared data</li>
      </ul>
      <p className="mt-3 text-xs text-stone-500">It cannot read any of your other files. Its code runs in a sandbox on the server.</p>
      <div className="mt-6 flex gap-2">
        <button className="btn-primary" onClick={allow} disabled={busy}>
          {busy ? "Opening…" : `Continue to ${info.name}`}
        </button>
        <a className="btn" href="/">
          Cancel
        </a>
      </div>
    </div>
  );
}

export default function ConsentPage() {
  return (
    <Suspense fallback={<div className="mx-auto mt-16 max-w-md text-stone-500">Loading…</div>}>
      <Consent />
    </Suspense>
  );
}
