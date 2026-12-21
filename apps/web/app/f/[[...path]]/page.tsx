"use client";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { EntryIcon, LockIcon, PlugIcon } from "@/components/Icons";
import { TopBar } from "@/components/TopBar";
import { Tree } from "@/components/Tree";
import { Alert, Badge, Loading, Logo, Skeleton } from "@/components/ui";
import { FileView, FolderView } from "@/components/Views";
import { api, ApiError, type Info, type Me } from "@/lib/api";

function Breadcrumbs({ path }: { path: string }) {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return null;
  return (
    <nav className="flex min-w-0 flex-wrap items-center gap-x-1 text-[13px] text-stone-500" aria-label="Breadcrumbs">
      <Link href="/f" className="rounded px-1 hover:bg-stone-100 hover:text-stone-900">
        /
      </Link>
      {parts.slice(0, -1).map((p, i) => (
        <span key={i} className="flex min-w-0 items-center gap-x-1">
          {i > 0 && <span className="text-stone-300">/</span>}
          <Link href={`/f/${parts.slice(0, i + 1).map(encodeURIComponent).join("/")}`} className="truncate rounded px-1 hover:bg-stone-100 hover:text-stone-900">
            {p}
          </Link>
        </span>
      ))}
    </nav>
  );
}

function Header({ info, error, path }: { info: Info | null; error: string | null; path: string }) {
  if (error)
    return (
      <div className="mb-5">
        <Breadcrumbs path={path} />
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{path.split("/").pop() || "/"}</h1>
        <Alert className="mt-4">{error}</Alert>
      </div>
    );
  if (!info)
    return (
      <div className="mb-5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-3 h-7 w-64" />
        <Skeleton className="mt-2 h-4 w-96 max-w-full" />
      </div>
    );
  const n = info.node;
  const isRoot = n.path === "/";
  return (
    <div className="mb-5">
      <Breadcrumbs path={path} />
      <div className="mt-1 flex items-center gap-2.5">
        {!isRoot && (
          <span className="[&>svg]:h-6 [&>svg]:w-6 [&>span>svg]:h-6 [&>span>svg]:w-6">
            <EntryIcon entry={{ name: n.name, kind: n.kind, fileKind: n.fileKind, app: info.app }} />
          </span>
        )}
        <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight">{isRoot ? "All roots" : n.name}</h1>
      </div>
      {n.purpose && <p className="mt-1 max-w-3xl text-[15px] text-stone-600">{n.purpose}</p>}
      {!isRoot && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {n.kind === "file" && (
            <Badge>
              {n.fileKind} · v{n.version}
            </Badge>
          )}
          <Badge>owner @{info.owner.replace(/^@/, "")}</Badge>
          <Badge tone={info.access === "owner" ? "neutral" : info.canWrite ? "indigo" : "amber"}>{info.access === "owner" ? "you own this" : `you can ${info.access}`}</Badge>
          {n.locked && (
            <Badge tone="amber">
              <LockIcon className="h-3 w-3" /> locked
            </Badge>
          )}
          {info.schema && <Badge className="font-mono">schema {info.schema}</Badge>}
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
  const [loaded, setLoaded] = useState<{ path: string; info: Info } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [navOpen, setNavOpen] = useState(false);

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
      setLoaded({ path, info: { node: { id: "", path: "/", name: "/", kind: "folder", purpose: "Every root you can see: your own, and folders others have shared with you.", fileKind: null, mimeType: null, version: 0, locked: false, meta: {}, updatedAt: "" }, access: "read", canWrite: false, schema: null, app: null, owner: "" } });
      return;
    }
    api
      .get<Info>("/fs/info", { path })
      .then((info) => setLoaded({ path, info }))
      .catch((e) => {
        setLoaded(null);
        setError(e instanceof ApiError ? e.message : String(e));
      });
  }, [path]);

  useEffect(() => {
    if (me) loadInfo();
  }, [me, loadInfo, refreshKey]);

  // Close the mobile drawer when navigating.
  useEffect(() => setNavOpen(false), [path]);

  const changed = useCallback(() => setRefreshKey((k) => k + 1), []);

  if (!me) return <Loading className="h-full" />;
  const handle = me.user!.handle!;
  // Show the info for this path only once it has loaded (avoids flashing the previous item).
  const current = loaded?.path === path ? loaded.info : null;
  return (
    <div className="flex h-full flex-col">
      <TopBar handle={handle} onMenu={() => setNavOpen(true)} />
      <div className="relative flex min-h-0 flex-1">
        {navOpen && <div className="fixed inset-0 z-30 bg-stone-900/30 md:hidden" onClick={() => setNavOpen(false)} />}
        <aside
          className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] shrink-0 flex-col border-r border-stone-200 bg-stone-50 shadow-xl transition-transform duration-200 md:static md:z-auto md:w-64 md:translate-x-0 md:shadow-none lg:w-72 ${navOpen ? "translate-x-0" : "-translate-x-full"}`}
          aria-label="File tree"
        >
          <div className="flex h-14 items-center justify-between border-b border-stone-200 px-3 md:hidden">
            <Logo />
            <button className="btn-icon" onClick={() => setNavOpen(false)} aria-label="Close navigation">
              <span className="text-lg leading-none">×</span>
            </button>
          </div>
          <div className="label px-4 pt-4 pb-1.5">Files</div>
          <div className="min-h-0 flex-1 overflow-auto px-2 pb-4">
            <Tree selected={path} refreshKey={refreshKey} />
          </div>
          <div className="border-t border-stone-200 p-2 lg:hidden">
            <Link href="/settings" className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-stone-600 hover:bg-stone-200/60 hover:text-stone-900">
              <PlugIcon /> Connect Claude
            </Link>
          </div>
        </aside>
        <main className="min-w-0 flex-1 overflow-auto">
          <div className="mx-auto flex min-h-full max-w-6xl flex-col px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
            <Header info={current} error={error} path={path} />
            {current && (
              <div className="flex min-h-0 flex-1 flex-col">
                {current.node.kind === "folder" ? (
                  <FolderView key={path} path={path} info={current} onChanged={changed} />
                ) : (
                  <FileView key={path + refreshKey} path={path} info={current} onChanged={changed} startEditing={search.get("edit") === "1"} />
                )}
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function BrowserPage() {
  return (
    <Suspense fallback={<Loading className="h-full" />}>
      <BrowserInner />
    </Suspense>
  );
}
