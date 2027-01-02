"use client";
// The file or folder that is open, in the middle panel. The layout of (main) keeps it mounted: the open item stays visible until the
// next one has loaded.
import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorText } from "@/components/Dialogs";
import { NodeBar } from "@/components/NodeBar";
import { Alert, Skeleton, Spinner } from "@/components/ui";
import { FileView, FolderView } from "@/components/Views";
import { api, type Info, type ListEntry, type ReadResult } from "@/lib/api";
import { changesIn } from "@/lib/chats";
import { useFiles } from "@/lib/files";
import { isUnder, parentOf } from "@/lib/paths";
import { pathOf, usePageBeside } from "@/lib/shell";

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

/** `address`: the path of the page, with ?view=info when what is known about the item is shown and not the item itself. */
export function FileBrowser({ active, address }: { active: boolean; address: string }) {
  const { revision, refresh, editing, moved } = useFiles();
  const search = useSearchParams();
  const [pathname, query] = address.split("?");
  const path = pathOf(pathname!);
  const mode = query ? "info" : "view";
  // Counts the changes to what an HTML page is made of, for which its frame is loaded again.
  const [parts, setParts] = useState(0);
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
  // The chat can be opened beside a page that it may change.
  const page = active && mode === "view" && item?.pageUrl && item.info?.canWrite ? item.path : null;
  usePageBeside(
    useMemo(
      () =>
        page
          ? {
              key: page,
              path: () => page,
              onTurnEnd: (said) => {
                const folder = `${parentOf(page)}/`.toLowerCase();
                // The page itself is loaded again when its new version is.
                if (changesIn(said).some((c) => c.path !== page.toLowerCase() && c.path.startsWith(folder))) setParts((n) => n + 1);
              },
            }
          : null,
      [page],
    ),
  );
  return (
    <>
      <main ref={main} className="min-h-0 min-w-0 flex-1 overflow-auto bg-white" aria-busy={waiting}>
        {/* The previous item fades only if the next one is slow. */}
        <div className={`flex min-h-full flex-col ${waiting ? "opacity-50 transition-opacity delay-300 duration-200" : ""}`}>
          {!item ? (
            <div className="appear-late p-6">
              <Skeleton className="h-5 w-64" />
              <Skeleton className="mt-4 h-4 w-96 max-w-full" />
            </div>
          ) : !item.info ? (
            <>
              <NodeBar path={item.path} mode={mode} />
              <Alert className="m-4">{item.error}</Alert>
            </>
          ) : item.info.node.kind === "folder" ? (
            <FolderView key={item.path} path={item.path} info={item.info} mode={mode} entries={item.entries} loadError={item.error} onChanged={refresh} />
          ) : (
            <FileView
              key={`${item.load}:${item.path}`}
              path={item.path}
              info={item.info}
              mode={mode}
              current={item.data}
              pageUrl={item.pageUrl}
              parts={parts}
              loadError={item.error}
              onChanged={refresh}
              startEditing={active && search.get("edit") === "1"}
            />
          )}
        </div>
      </main>
      <NoticeBar />
    </>
  );
}
