"use client";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Tree } from "@/components/Tree";
import { FileView, FolderView } from "@/components/Views";
import { api, ApiError, type Info, type Me } from "@/lib/api";

function Breadcrumbs({ path }: { path: string }) {
  const parts = path.split("/").filter(Boolean);
  return (
    <div className="flex flex-wrap items-center gap-1 text-sm">
      <Link href="/f" className="text-stone-500 hover:underline">
        /
      </Link>
      {parts.map((p, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 && <span className="text-stone-400">/</span>}
          <Link href={`/f/${parts.slice(0, i + 1).map(encodeURIComponent).join("/")}`} className="hover:underline">
            {p}
          </Link>
        </span>
      ))}
    </div>
  );
}

function Search() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ path: string; snippet: string; purpose: string }[] | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setHits(null);
    const t = setTimeout(() => api.get<{ hits: typeof hits }>("/fs/search", { q, limit: 12 }).then((r) => setHits(r.hits)).catch(() => setHits([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="relative">
      <input className="input w-72" placeholder="Search everything you can read…" value={q} onChange={(e) => setQ(e.target.value)} />
      {hits && (
        <div className="absolute right-0 z-40 mt-1 max-h-[70vh] w-[32rem] overflow-auto rounded border border-stone-200 bg-white shadow-lg">
          {hits.length === 0 ? (
            <div className="p-3 text-sm text-stone-500">No matches</div>
          ) : (
            hits.map((h) => (
              <Link key={h.path} href={`/f${h.path}`} className="block border-b border-stone-100 p-2 hover:bg-stone-50" onClick={() => setQ("")}>
                <div className="text-sm font-medium">{h.path}</div>
                <div className="text-xs text-stone-600">{h.snippet.replace(/[«»]/g, "")}</div>
              </Link>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function BrowserInner() {
  const router = useRouter();
  const params = useParams<{ path?: string[] }>();
  const search = useSearchParams();
  const path = "/" + (params.path ?? []).map((s) => decodeURIComponent(s)).join("/");
  const [me, setMe] = useState<Me | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    api.get<Me>("/me").then((m) => {
      if (!m.user) router.replace(`/login?return=${encodeURIComponent(window.location.pathname)}`);
      else if (!m.user.handle) router.replace("/");
      else setMe(m);
    });
  }, [router]);

  const loadInfo = useCallback(() => {
    setError(null);
    if (path === "/") {
      setInfo({ node: { id: "", path: "/", name: "/", kind: "folder", purpose: "All roots you can see", fileKind: null, mimeType: null, version: 0, locked: false, meta: {}, updatedAt: "" }, access: "read", canWrite: false, schema: null, app: null, owner: "" });
      return;
    }
    api
      .get<Info>("/fs/info", { path })
      .then(setInfo)
      .catch((e) => {
        setInfo(null);
        setError(e instanceof ApiError ? e.message : String(e));
      });
  }, [path]);

  useEffect(() => {
    if (me) loadInfo();
  }, [me, loadInfo, refreshKey]);

  const changed = useCallback(() => setRefreshKey((k) => k + 1), []);

  if (!me) return <div className="p-8 text-stone-500">Loading…</div>;
  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center gap-4 border-b border-stone-200 bg-white px-4 py-2">
        <Link href={`/f/${me.user!.handle}`} className="font-semibold">
          context-world
        </Link>
        <Breadcrumbs path={path} />
        <div className="ml-auto flex items-center gap-3">
          <Search />
          <Link href="/settings" className="text-sm text-stone-600 hover:underline">
            Connect Claude
          </Link>
          <span className="text-sm text-stone-500">@{me.user!.handle}</span>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="w-72 shrink-0 overflow-auto border-r border-stone-200 bg-white">
          <Tree selected={path} refreshKey={refreshKey} />
        </aside>
        <main className="min-w-0 flex-1 overflow-auto p-5">
          {error && <div className="text-sm text-red-700">{error}</div>}
          {info && (
            <>
              <div className="mb-3">
                <h1 className="text-lg font-semibold">{info.node.name}</h1>
                {info.node.purpose && <p className="text-sm text-stone-600">{info.node.purpose}</p>}
                {info.node.path !== "/" && (
                  <p className="mt-1 text-xs text-stone-400">
                    {info.node.kind === "file" ? `${info.node.fileKind} · v${info.node.version} · ` : ""}
                    owner {info.owner} · your access: {info.access}
                    {info.node.locked ? " · locked" : ""}
                    {info.schema ? ` · schema ${info.schema}` : ""}
                  </p>
                )}
              </div>
              {info.node.kind === "folder" ? (
                <FolderView key={path} path={path} info={info} onChanged={changed} />
              ) : (
                <FileView key={path + refreshKey} path={path} info={info} onChanged={changed} startEditing={search.get("edit") === "1"} />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

export default function BrowserPage() {
  return (
    <Suspense fallback={<div className="p-8 text-stone-500">Loading…</div>}>
      <BrowserInner />
    </Suspense>
  );
}
