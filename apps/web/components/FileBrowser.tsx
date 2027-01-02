"use client";
// The file browser. The layout of (main) keeps it mounted: the tree stays put, and the open item stays visible until the next one
// has loaded.
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorText } from "@/components/Dialogs";
import { FilesNav } from "@/components/FilesNav";
import { EntryIcon, LockIcon } from "@/components/Icons";
import { NameInput } from "@/components/NameInput";
import { AccessBadge } from "@/components/Sharing";
import { Alert, Badge, Skeleton, Spinner } from "@/components/ui";
import { FileView, FolderView } from "@/components/Views";
import { api, type Info, type ListEntry, type ReadResult } from "@/lib/api";
import { useFiles } from "@/lib/files";
import { canMove, isUnder, joinTo, parentOf } from "@/lib/paths";
import { useShell } from "@/lib/shell";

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
          <Link
            href={`/f/${parts
              .slice(0, i + 1)
              .map(encodeURIComponent)
              .join("/")}`}
            className="truncate rounded px-1 hover:bg-stone-100 hover:text-stone-900"
          >
            {p}
          </Link>
        </span>
      ))}
    </nav>
  );
}

function Header({ info, error, path }: { info: Info | null; error: string | null; path: string }) {
  const files = useFiles();
  const [naming, setNaming] = useState(false);
  useEffect(() => setNaming(false), [path]);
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
      <div className="appear-late mb-5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-3 h-7 w-64" />
        <Skeleton className="mt-2 h-4 w-96 max-w-full" />
      </div>
    );
  const n = info.node;
  const isRoot = n.path === "/";
  const movable = canMove({ path: n.path, access: info.canWrite ? info.access : "read", locked: n.locked });
  return (
    <div className="mb-5">
      <Breadcrumbs path={path} />
      <div className="mt-1 flex items-center gap-2.5">
        {!isRoot && (
          <span className="[&>svg]:h-6 [&>svg]:w-6 [&>span>svg]:h-6 [&>span>svg]:w-6">
            <EntryIcon entry={{ name: n.name, kind: n.kind, fileKind: n.fileKind, app: info.app }} />
          </span>
        )}
        {naming ? (
          <NameInput
            name={n.name}
            isFile={n.kind === "file"}
            className="text-2xl font-semibold tracking-tight"
            onDone={(name) => {
              setNaming(false);
              if (name) void files.move(n.path, joinTo(parentOf(n.path), name));
            }}
          />
        ) : (
          <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight" onDoubleClick={movable ? () => setNaming(true) : undefined} title={movable ? "Double-click to rename" : undefined}>
            {isRoot ? "All roots" : n.name}
          </h1>
        )}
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
          <AccessBadge access={info.access} sharing={info.sharing} sentence />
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
  node: {
    id: "",
    path: "/",
    name: "/",
    kind: "folder",
    purpose: "Every root you can see: your own, and folders others have shared with you.",
    fileKind: null,
    mimeType: null,
    version: 0,
    locked: false,
    meta: {},
    updatedAt: "",
  },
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
  /** Where an HTML file is served as a page. */
  pageUrl: string | null;
}

/** The same content: what shows it can stay as it is. */
const unchanged = (a: Item, b: Item) =>
  a.path === b.path && a.info?.node.id === b.info?.node.id && a.info?.node.version === b.info?.node.version && a.data?.text === b.data?.text && a.error === b.error;

async function fetchItem(path: string): Promise<Item> {
  const item: Item = { path, info: null, error: null, entries: null, data: null, pageUrl: null };
  try {
    item.info = path === "/" ? ALL_ROOTS : await api.get<Info>("/fs/info", { path });
    if (item.info.node.kind === "folder") item.entries = (await api.get<{ entries: ListEntry[] }>("/fs/list", { path, depth: 1 })).entries;
    else {
      const page = item.info.node.mimeType === "text/html" ? api.get<{ url: string }>("/page-url", { path }) : null;
      [item.data, item.pageUrl] = await Promise.all([api.get<ReadResult>("/fs/read", { path }), page?.then((r) => r.url) ?? null]);
    }
  } catch (err) {
    item.error = errorText(err);
  }
  return item;
}

/** What was just moved or uploaded, with a way back. */
function NoticeBar() {
  const { notice, setNotice } = useFiles();
  if (!notice) return null;
  const busy = notice.tone === "info" && notice.text.endsWith("…");
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
      <div
        className="pointer-events-auto flex max-h-[40vh] max-w-xl items-start gap-3 overflow-auto rounded-xl bg-stone-900 px-4 py-2.5 text-sm text-white shadow-xl"
        role={notice.tone === "error" ? "alert" : "status"}
      >
        {busy && <Spinner className="mt-0.5" />}
        <div className={`min-w-0 flex-1 break-words whitespace-pre-wrap ${notice.tone === "error" ? "text-red-200" : ""}`}>{notice.text}</div>
        {notice.undo && (
          <button className="shrink-0 font-medium text-indigo-300 hover:text-white" onClick={notice.undo}>
            Undo
          </button>
        )}
        {!busy && (
          <button className="-mr-1 shrink-0 px-1 leading-5 text-stone-400 hover:text-white" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        )}
      </div>
    </div>
  );
}

export function FileBrowser({ active, pathname }: { active: boolean; pathname: string }) {
  const { navOpen, setNavOpen } = useShell();
  const { revision, refresh, editing, moved } = useFiles();
  const search = useSearchParams();
  const path = "/" + pathname.split("/").slice(2).filter(Boolean).map(decodeURIComponent).join("/");
  // `load` counts the contents shown, so that a file that has changed starts afresh.
  const [item, setItem] = useState<(Item & { load: number }) | null>(null);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    if (editing.current === path) return;
    const last = moved.current;
    if (last && isUnder(path, last.from) && !`${path}/`.startsWith(`${last.to}/`)) return;
    moved.current = null;
    let stale = false;
    void fetchItem(path).then((next) => {
      if (stale) return;
      setItem((prev) => {
        if (prev && prev.path === path && editing.current === path) return prev;
        return prev && unchanged(prev, next) ? { ...next, pageUrl: prev.pageUrl, load: prev.load } : { ...next, load: (prev?.load ?? 0) + 1 };
      });
    });
    return () => {
      stale = true;
    };
  }, [path, revision, editing, moved]);

  // The scroll container stays mounted, so a new item has to start at its top.
  useLayoutEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [item?.path]);

  const waiting = item !== null && item.path !== path;
  return (
    <>
      <div className="relative flex min-h-0 flex-1">
        <FilesNav open={active && navOpen} onClose={() => setNavOpen(false)} selected={path} />
        <main ref={main} className="min-w-0 flex-1 overflow-auto" aria-busy={waiting}>
          {/* The previous item fades only if the next one is slow. */}
          <div className={`mx-auto flex min-h-full max-w-6xl flex-col px-4 py-5 sm:px-6 sm:py-6 lg:px-8 ${waiting ? "opacity-50 transition-opacity delay-300 duration-200" : ""}`}>
            <Header info={item?.info ?? null} error={item && !item.info ? item.error : null} path={item?.path ?? path} />
            {item?.info && (
              <div className="flex min-h-0 flex-1 flex-col">
                {item.info.node.kind === "folder" ? (
                  <FolderView key={item.path} path={item.path} info={item.info} entries={item.entries} loadError={item.error} onChanged={refresh} />
                ) : (
                  <FileView
                    key={`${item.load}:${item.path}`}
                    path={item.path}
                    info={item.info}
                    current={item.data}
                    pageUrl={item.pageUrl}
                    loadError={item.error}
                    onChanged={refresh}
                    startEditing={active && search.get("edit") === "1"}
                  />
                )}
              </div>
            )}
          </div>
        </main>
      </div>
      <NoticeBar />
    </>
  );
}
