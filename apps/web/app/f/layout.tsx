"use client";
// The file browser. It lives in the layout, not the page, because Next mounts the page anew for every path:
// here the top bar and the tree stay put, and the open item stays visible until the next one has loaded.
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorText } from "@/components/Dialogs";
import { FilesNav } from "@/components/FilesNav";
import { EntryIcon, LockIcon } from "@/components/Icons";
import { TopBar } from "@/components/TopBar";
import { Alert, Badge, Loading, Skeleton } from "@/components/ui";
import { FileView, FolderView } from "@/components/Views";
import { api, type Info, type ListEntry, type Me, type ReadResult } from "@/lib/api";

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

const ALL_ROOTS: Info = {
  node: { id: "", path: "/", name: "/", kind: "folder", purpose: "Every root you can see: your own, and folders others have shared with you.", fileKind: null, mimeType: null, version: 0, locked: false, meta: {}, updatedAt: "" },
  access: "read",
  canWrite: false,
  schema: null,
  app: null,
  owner: "",
};

/** A file or folder with its content, fetched together so that it is shown in one step. */
interface Item {
  path: string;
  /** Null when the item could not be opened. */
  info: Info | null;
  /** Why the item could not be opened, or its content not read. */
  error: string | null;
  entries: ListEntry[] | null;
  data: ReadResult | null;
}

async function fetchItem(path: string): Promise<Item> {
  const item: Item = { path, info: null, error: null, entries: null, data: null };
  try {
    item.info = path === "/" ? ALL_ROOTS : await api.get<Info>("/fs/info", { path });
    if (item.info.node.kind === "folder") item.entries = (await api.get<{ entries: ListEntry[] }>("/fs/list", { path, depth: 1 })).entries;
    else item.data = await api.get<ReadResult>("/fs/read", { path });
  } catch (err) {
    item.error = errorText(err);
  }
  return item;
}

function Browser() {
  const router = useRouter();
  const params = useParams<{ path?: string[] }>();
  const search = useSearchParams();
  const path = "/" + (params.path ?? []).map((s) => decodeURIComponent(s)).join("/");
  const [me, setMe] = useState<Me | null>(null);
  // `load` counts the loads, so that a file loaded again starts afresh.
  const [item, setItem] = useState<(Item & { load: number }) | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    api.get<Me>("/me").then((m) => {
      if (!m.user) router.replace(`/login?return=${encodeURIComponent(window.location.pathname)}`);
      else if (!m.user.handle) router.replace("/");
      else setMe(m);
    });
  }, [router]);

  useEffect(() => {
    if (!me) return;
    let stale = false;
    void fetchItem(path).then((next) => {
      if (!stale) setItem((prev) => ({ ...next, load: (prev?.load ?? 0) + 1 }));
    });
    return () => {
      stale = true;
    };
  }, [me, path, refreshKey]);

  // Close the drawer when navigating.
  useEffect(() => setNavOpen(false), [path]);

  // The scroll container stays mounted, so a new item has to start at its top.
  useLayoutEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [item?.path]);

  const changed = useCallback(() => setRefreshKey((k) => k + 1), []);

  if (!me) return <Loading className="h-full" />;
  const waiting = item !== null && item.path !== path;
  return (
    <div className="flex h-full flex-col">
      <TopBar handle={me.user!.handle!} onMenu={() => setNavOpen(true)} />
      <div className="relative flex min-h-0 flex-1">
        <FilesNav open={navOpen} onClose={() => setNavOpen(false)} selected={path} refreshKey={`${refreshKey}:${path}`} />
        <main ref={main} className="min-w-0 flex-1 overflow-auto" aria-busy={waiting}>
          {/* The previous item fades only if the next one is slow. */}
          <div className={`mx-auto flex min-h-full max-w-6xl flex-col px-4 py-5 sm:px-6 sm:py-6 lg:px-8 ${waiting ? "opacity-50 transition-opacity delay-300 duration-200" : ""}`}>
            <Header info={item?.info ?? null} error={item && !item.info ? item.error : null} path={item?.path ?? path} />
            {item?.info && (
              <div className="flex min-h-0 flex-1 flex-col">
                {item.info.node.kind === "folder" ? (
                  <FolderView key={item.path} path={item.path} info={item.info} entries={item.entries} loadError={item.error} onChanged={changed} />
                ) : (
                  <FileView
                    key={`${item.load}:${item.path}`}
                    path={item.path}
                    info={item.info}
                    current={item.data}
                    loadError={item.error}
                    onChanged={changed}
                    startEditing={search.get("edit") === "1"}
                  />
                )}
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function FilesLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<Loading className="h-full" />}>
      <Browser />
      {children}
    </Suspense>
  );
}
