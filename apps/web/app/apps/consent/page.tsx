"use client";
// Consent before an app learns who you are and stores data in your appdata folder.
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { CheckIcon } from "@/components/Icons";
import { Alert, AuthCard, Loading, Spinner } from "@/components/ui";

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

  if (error)
    return (
      <AuthCard>
        <Alert>{error}</Alert>
      </AuthCard>
    );
  if (!info) return <Loading className="h-full" />;
  if (!info.canUse)
    return (
      <AuthCard>
        <h1 className="text-lg font-semibold">No access</h1>
        <p className="mt-2 text-sm text-stone-600">
          You do not have access to {info.name}. Ask @{info.owner} to share it with you.
        </p>
      </AuthCard>
    );
  return (
    <AuthCard wide>
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-2xl text-violet-600 ring-1 ring-violet-100">{info.icon ?? "▣"}</span>
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold">{info.name}</h1>
          <div className="text-sm text-stone-500">an app by @{info.owner}</div>
        </div>
      </div>
      {info.description && <p className="mt-4 text-sm text-stone-700">{info.description}</p>}
      <div className="mt-5 text-sm font-medium">If you continue, this app can:</div>
      <ul className="mt-2 space-y-2 text-sm text-stone-700">
        {[
          <>see your handle and name</>,
          <>
            keep its own data for you in <code className="rounded bg-stone-100 px-1 font-mono text-[0.9em]">{info.dataFolder}</code>
          </>,
          <>read and write its shared data</>,
        ].map((t, i) => (
          <li key={i} className="flex gap-2">
            <CheckIcon className="mt-0.5 text-emerald-600" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-500">It cannot read any of your other files. Its code runs in a sandbox on the server.</p>
      <div className="mt-6 flex gap-2">
        <button className="btn-primary h-9 flex-1" onClick={allow} disabled={busy}>
          {busy && <Spinner className="h-3.5 w-3.5" />}
          {busy ? "Opening…" : `Continue to ${info.name}`}
        </button>
        <a className="btn h-9" href="/">
          Cancel
        </a>
      </div>
    </AuthCard>
  );
}

export default function ConsentPage() {
  return (
    <Suspense fallback={<Loading className="h-full" />}>
      <Consent />
    </Suspense>
  );
}
