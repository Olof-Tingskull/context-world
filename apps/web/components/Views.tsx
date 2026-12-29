"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatBytes, type Info, type ListEntry, rawUrl, type ReadResult } from "@/lib/api";
import { AppKeysDialog } from "./AppKeys";
import { errorText, Modal, PromptDialog, ShareDialog } from "./Dialogs";
import {
  AppIcon,
  CodeIcon,
  DownloadIcon,
  EditIcon,
  EntryIcon,
  ExternalIcon,
  EyeIcon,
  FilePlusIcon,
  FolderIcon,
  FolderPlusIcon,
  HistoryIcon,
  PageIcon,
  PlayIcon,
  ShareIcon,
  TagIcon,
  TrashIcon,
  PlugIcon,
  UploadIcon,
} from "./Icons";
import { Alert, Badge, EmptyState, Loading, Menu, relativeTime, Skeleton, Spinner } from "./ui";

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

/** A toolbar button label that hides on narrow screens (the icon stays). */
function L({ children }: { children: ReactNode }) {
  return <span className="hidden sm:inline">{children}</span>;
}

function AppPanel({ info }: { info: Info }) {
  const app = info.app!;
  const [busy, setBusy] = useState(false);
  const [keys, setKeys] = useState(false);
  const takesData = !!app.api?.length || !!app.files;
  const status = app.status ?? "pending";
  const tone = status === "live" ? "green" : status === "error" ? "red" : "neutral";
  return (
    <div className={`card mb-5 overflow-hidden ${status === "error" ? "border-red-200" : ""}`}>
      <div className="flex flex-wrap items-center gap-3 p-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 ring-1 ring-violet-100">
          <AppIcon className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-semibold">{app.name ?? info.node.name}</span>
            <Badge tone={tone}>
              <span className={`h-1.5 w-1.5 rounded-full ${status === "live" ? "bg-emerald-500" : status === "error" ? "bg-red-500" : "bg-stone-400"}`} />
              {status}
            </Badge>
          </div>
          <div className="mt-0.5 text-xs text-stone-500">App{app.version !== undefined ? ` · build ${app.version}` : ""}</div>
        </div>
        {takesData && info.access === "owner" && app.url && (
          <button className="btn" onClick={() => setKeys(true)}>
            <PlugIcon /> Service keys
          </button>
        )}
        {app.url && (
          <a className="btn-primary" href={app.url} target="_blank" rel="noreferrer" onClick={() => setBusy(true)}>
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <ExternalIcon />}
            {busy ? "Opening…" : "Open app"}
          </a>
        )}
      </div>
      {app.error && <pre className="max-h-60 overflow-auto border-t border-red-200 bg-red-50 px-4 py-3 font-mono text-xs whitespace-pre-wrap text-red-800">{app.error}</pre>}
      {keys && <AppKeysDialog path={info.node.path} url={app.url!} api={app.api ?? []} takesFiles={!!app.files} onClose={() => setKeys(false)} />}
    </div>
  );
}

function ListingSkeleton() {
  return (
    <div className="card divide-y divide-stone-100" aria-label="Loading">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3">
          <Skeleton className="h-4 w-4" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="ml-6 hidden h-4 w-72 md:block" />
        </div>
      ))}
    </div>
  );
}

function accessLabel(a: ListEntry["access"]) {
  if (a === "owner") return <span className="text-stone-400">owner</span>;
  return <Badge tone={a === "write" ? "indigo" : a === "none" ? "neutral" : "amber"}>{a}</Badge>;
}

export function FolderView({ path, info, onChanged }: { path: string; info: Info; onChanged: () => void }) {
  const router = useRouter();
  const [entries, setEntries] = useState<ListEntry[] | null>(null);
  const [dialog, setDialog] = useState<"folder" | "file" | "share" | "trash" | null>(null);
  const [drag, setDrag] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api
      .get<{ entries: ListEntry[] }>("/fs/list", { path, depth: 1 })
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(errorText(e)));
  }, [path]);
  useEffect(load, [load]);

  async function upload(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setError(null);
    setUploading(`Uploading ${list.length} file${list.length > 1 ? "s" : ""}…`);
    const form = new FormData();
    form.set("folder", path);
    for (const f of list) form.append("files", f, f.name);
    try {
      await api.upload("/fs/upload", form);
      load();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(null);
    }
  }

  const canWrite = info.canWrite;
  const isRoot = path === "/";
  const isOwner = info.access === "owner";
  return (
    <div
      className="relative flex min-h-full flex-1 flex-col"
      onDragOver={(e) => {
        if (!canWrite) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (canWrite) upload(e.dataTransfer.files);
      }}
    >
      {drag && (
        <div className="pointer-events-none absolute -inset-2 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-400 bg-indigo-50/80">
          <div className="flex items-center gap-2 text-sm font-medium text-indigo-700">
            <UploadIcon /> Drop to upload to {path}
          </div>
        </div>
      )}
      {info.app && <AppPanel info={info} />}
      {(canWrite || isOwner) && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {canWrite && (
            <>
              <button className="btn-primary" onClick={() => fileInput.current?.click()} title="Upload PDFs, images or text files (or drop them here)">
                <UploadIcon /> Upload
              </button>
              <button className="btn" onClick={() => setDialog("folder")} title="New folder">
                <FolderPlusIcon /> <L>New folder</L>
              </button>
              <button className="btn" onClick={() => setDialog("file")} title="New file">
                <FilePlusIcon /> <L>New file</L>
              </button>
              <input ref={fileInput} type="file" multiple hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.md,.txt,.csv,.json,.html,.css,.js,.ts" onChange={(e) => e.target.files && upload(e.target.files)} />
            </>
          )}
          <div className="ml-auto flex items-center gap-2">
            {isOwner && !isRoot && (
              <button className="btn" onClick={() => setDialog("share")} title="Share">
                <ShareIcon /> <L>Share</L>
              </button>
            )}
            {isOwner && (
              <button className="btn" onClick={() => setDialog("trash")} title="Deleted items in this folder">
                <TrashIcon /> <L>Trash</L>
              </button>
            )}
          </div>
        </div>
      )}
      {uploading && (
        <Alert tone="info" className="mb-3">
          <span className="flex items-center gap-2">
            <Spinner className="h-3.5 w-3.5" /> {uploading}
          </span>
        </Alert>
      )}
      {error && <Alert className="mb-3">{error}</Alert>}
      {!entries ? (
        error ? null : <ListingSkeleton />
      ) : entries.length === 0 ? (
        <EmptyState icon={<FolderIcon className="h-5 w-5" />} title="This folder is empty">
          {canWrite ? (
            <>
              Drop PDFs, images or text files here, or
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button className="btn" onClick={() => fileInput.current?.click()}>
                  <UploadIcon /> Upload
                </button>
                <button className="btn" onClick={() => setDialog("file")}>
                  <FilePlusIcon /> New file
                </button>
                <button className="btn" onClick={() => setDialog("folder")}>
                  <FolderPlusIcon /> New folder
                </button>
              </div>
            </>
          ) : (
            "Nothing here that you can see."
          )}
        </EmptyState>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-stone-200 bg-stone-50/80 text-left">
                <th className="label w-auto px-4 py-2 md:w-[30%]">Name</th>
                <th className="label hidden px-3 py-2 md:table-cell">Purpose</th>
                <th className="label hidden w-28 px-3 py-2 text-right sm:table-cell">Size</th>
                <th className="label hidden w-32 px-3 py-2 lg:table-cell">Modified</th>
                <th className="label hidden w-24 px-4 py-2 sm:table-cell">Access</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {entries.map((e) => (
                <tr
                  key={e.path}
                  className="group cursor-pointer transition-colors hover:bg-stone-50"
                  onClick={(ev) => {
                    if ((ev.target as HTMLElement).closest("a")) return;
                    router.push(`/f${e.path}`);
                  }}
                >
                  <td className="px-4 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <EntryIcon entry={e} />
                      <Link className="truncate font-medium text-stone-900 group-hover:underline" href={`/f${e.path}`} title={e.name}>
                        {e.name}
                      </Link>
                      {e.app && (
                        <Badge tone={e.app.status === "error" ? "red" : "violet"} className="hidden sm:inline-flex">
                          app {e.app.status}
                        </Badge>
                      )}
                    </div>
                    {e.purpose && <div className="mt-0.5 truncate pl-6.5 text-xs text-stone-500 md:hidden">{e.purpose}</div>}
                  </td>
                  <td className="hidden truncate px-3 py-2.5 text-stone-600 md:table-cell" title={e.purpose}>
                    {e.purpose}
                  </td>
                  <td className="hidden px-3 py-2.5 text-right whitespace-nowrap text-stone-500 tabular-nums sm:table-cell">
                    {e.kind === "file" ? (
                      <>
                        {formatBytes(e.bytes)} <span className="text-stone-300">·</span> v{e.version}
                      </>
                    ) : (
                      ""
                    )}
                  </td>
                  <td className="hidden px-3 py-2.5 whitespace-nowrap text-stone-500 lg:table-cell" title={e.updatedAt ? new Date(e.updatedAt).toLocaleString() : ""}>
                    {relativeTime(e.updatedAt)}
                  </td>
                  <td className="hidden px-4 py-2.5 text-xs sm:table-cell">{accessLabel(e.access)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {dialog === "folder" && (
        <PromptDialog
          title="New folder"
          submitLabel="Create"
          fields={[
            { name: "name", label: "Name" },
            { name: "purpose", label: "Purpose (one line)", placeholder: "What is this folder for?" },
          ]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            await api.send("POST", "/fs/mkdir", { path: `${path}/${v.name}`, purpose: v.purpose });
            load();
            onChanged();
          }}
        />
      )}
      {dialog === "file" && (
        <PromptDialog
          title="New text file"
          submitLabel="Create"
          fields={[
            { name: "name", label: "Name", placeholder: "notes.md, page.html, data.json…" },
            { name: "purpose", label: "Purpose (one line)", placeholder: "What is this file for?" },
          ]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            const p = `${path}/${v.name}`;
            await api.send("PUT", "/fs/write", { path: p, content: "", expectedVersion: "new", purpose: v.purpose });
            onChanged();
            router.push(`/f${p}?edit=1`);
          }}
        />
      )}
      {dialog === "share" && <ShareDialog path={path} onClose={() => setDialog(null)} />}
      {dialog === "trash" && <TrashDialog path={path} onClose={() => setDialog(null)} onRestored={() => (load(), onChanged())} />}
    </div>
  );
}

function TrashDialog({ path, onClose, onRestored }: { path: string; onClose: () => void; onRestored: () => void }) {
  const [items, setItems] = useState<{ path: string; kind: string; deletedAt: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.get<{ items: typeof items }>("/fs/trash", { path }).then((r) => setItems(r.items));
  }, [path]);
  useEffect(load, [load]);
  return (
    <Modal title="Trash" subtitle={`Deleted items in ${path}`} onClose={onClose}>
      {!items ? (
        <Loading className="py-8" />
      ) : items.length === 0 ? (
        <EmptyState icon={<TrashIcon className="h-5 w-5" />} title="Nothing deleted here" className="py-8" />
      ) : (
        <ul className="max-h-80 divide-y divide-stone-100 overflow-auto rounded-lg border border-stone-200 text-sm">
          {items.map((i) => (
            <li key={i.path + i.deletedAt} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {i.path}
                  {i.kind === "folder" ? "/" : ""}
                </div>
                <div className="text-xs text-stone-500">Deleted {relativeTime(i.deletedAt)}</div>
              </div>
              <button
                className="btn shrink-0"
                onClick={async () => {
                  try {
                    await api.send("POST", "/fs/restore", { path: i.path });
                    load();
                    onRestored();
                  } catch (err) {
                    setError(errorText(err));
                  }
                }}
              >
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <Alert className="mt-3">{error}</Alert>}
    </Modal>
  );
}

function PageFrame({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<{ url: string }>("/page-url", { path })
      .then((r) => setUrl(r.url))
      .catch((e) => setError(errorText(e)));
  }, [path]);
  if (error) return <Alert>{error}</Alert>;
  if (!url) return <Loading label="Loading page…" />;
  return (
    <div className="card flex h-full min-h-[70vh] flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-500">
        <PageIcon className="h-3.5 w-3.5 text-emerald-600" />
        <span className="truncate">Served from its own origin</span>
        <a className="btn-ghost ml-auto h-6 px-2 text-xs" href={url} target="_blank" rel="noreferrer">
          <ExternalIcon className="h-3.5 w-3.5" /> Open in new tab
        </a>
      </div>
      <iframe
        key={url}
        src={url}
        className="min-h-[65vh] w-full flex-1 bg-white"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock"
        allow="fullscreen; clipboard-write"
        referrerPolicy="no-referrer"
      />
    </div>
  );
}

function SqliteView({ path, summary }: { path: string; summary: string | null }) {
  const [sql, setSql] = useState("select name from sqlite_master where type = 'table'");
  const [result, setResult] = useState<{ columns: string[]; rows: unknown[][]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setError(null);
    setBusy(true);
    try {
      setResult(await api.send("POST", "/fs/query", { path, sql }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="label mb-1.5">Schema</div>
        <pre className="card overflow-auto p-4 font-mono text-xs leading-5 whitespace-pre-wrap text-stone-700">{summary}</pre>
      </div>
      <div>
        <div className="label mb-1.5">Query (read-only)</div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className="input flex-1 font-mono" value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} spellCheck={false} aria-label="SQL query" />
          <button className="btn-primary" onClick={run} disabled={busy}>
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <PlayIcon className="h-3.5 w-3.5" />} Run
          </button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {result && (
        <div>
          <div className="mb-1.5 text-xs text-stone-500">
            {result.rows.length} row{result.rows.length === 1 ? "" : "s"}
            {result.truncated ? " (showing the first 500)" : ""}
          </div>
          <div className="card max-h-[60vh] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0">
                <tr>
                  {result.columns.map((c) => (
                    <th key={c} className="border-b border-stone-200 bg-stone-50 px-3 py-2 text-left font-semibold whitespace-nowrap text-stone-600">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {result.rows.map((r, i) => (
                  <tr key={i} className="hover:bg-stone-50">
                    {r.map((v, j) => (
                      <td key={j} className="px-3 py-1.5 align-top font-mono">
                        {v === null ? <span className="text-stone-400">null</span> : String(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function HistoryDialog({ path, onPick, onClose }: { path: string; onPick: (v: number) => void; onClose: () => void }) {
  const [versions, setVersions] = useState<{ version: number; createdAt: string; via: string; createdBy: string | null; bytes: number; purpose: string; current: boolean }[] | null>(null);
  useEffect(() => {
    api.get<{ versions: NonNullable<typeof versions> }>("/fs/history", { path }).then((r) => setVersions(r.versions));
  }, [path]);
  return (
    <Modal title="Version history" subtitle="Pick a version to view it." onClose={onClose}>
      {!versions ? (
        <Loading className="py-8" />
      ) : (
        <ul className="max-h-96 divide-y divide-stone-100 overflow-auto rounded-lg border border-stone-200 text-sm">
          {versions.map((v) => (
            <li key={v.version}>
              <button className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-stone-50" onClick={() => (onPick(v.version), onClose())}>
                <span className="w-10 shrink-0 font-mono text-xs font-semibold text-stone-700">v{v.version}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate">{v.purpose || <span className="text-stone-400">no purpose</span>}</div>
                  <div className="text-xs text-stone-500">
                    {new Date(v.createdAt).toLocaleString()} · {v.via}
                    {v.createdBy ? ` · @${v.createdBy}` : ""} · {formatBytes(v.bytes)}
                  </div>
                </div>
                {v.current && <Badge tone="green">current</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function FileView({ path, info, onChanged, startEditing }: { path: string; info: Info; onChanged: () => void; startEditing: boolean }) {
  const router = useRouter();
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [data, setData] = useState<ReadResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState("");
  const [dialog, setDialog] = useState<"share" | "history" | "rename" | "purpose" | null>(null);
  const [mode, setMode] = useState<"rendered" | "source">("rendered");
  const node = info.node;
  const isHtml = node.mimeType === "text/html";
  const isMd = node.mimeType === "text/markdown";

  const load = useCallback(() => {
    setError(null);
    api
      .get<ReadResult>("/fs/read", { path, version })
      .then((r) => {
        setData(r);
        if (startEditing && version === undefined && node.fileKind === "text") {
          setDraft(r.text ?? "");
          setEditing(true);
        }
      })
      .catch((e) => setError(errorText(e)));
  }, [path, version, startEditing, node.fileKind]);
  useEffect(load, [load]);

  async function save() {
    if (!data || saving) return;
    setError(null);
    setSaving(true);
    try {
      await api.send("PUT", "/fs/write", { path, content: draft, expectedVersion: info.node.version });
      setEditing(false);
      onChanged();
      router.replace(`/f${path}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function del() {
    if (!confirm(`Move ${path} to the trash?`)) return;
    await api.send("POST", "/fs/remove", { path });
    onChanged();
    router.push(`/f${parentOf(path)}`);
  }

  const old = version !== undefined && version !== node.version;
  const more = info.canWrite
    ? [
        { label: "Rename or move", icon: <EditIcon />, onClick: () => setDialog("rename") },
        { label: "Edit purpose", icon: <TagIcon />, onClick: () => setDialog("purpose") },
        { label: "Move to trash", icon: <TrashIcon />, onClick: del, danger: true },
      ]
    : [];
  return (
    <div className="flex flex-1 flex-col">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <button className="btn-primary" onClick={save} disabled={saving} title="Save (⌘S)">
              {saving && <Spinner className="h-3.5 w-3.5" />} Save
            </button>
            <button className="btn" onClick={() => setEditing(false)} disabled={saving}>
              Cancel
            </button>
            <span className="hidden text-xs text-stone-400 sm:inline">
              <kbd className="kbd">⌘S</kbd> to save
            </span>
          </>
        ) : (
          <>
            {info.canWrite && node.fileKind === "text" && !old && (
              <button className="btn-primary" onClick={() => (setDraft(data?.text ?? ""), setEditing(true))}>
                <EditIcon /> Edit
              </button>
            )}
            {(isHtml || isMd) && (
              <div className="inline-flex rounded-md border border-stone-200 bg-stone-100 p-0.5" role="group" aria-label="View">
                {(["rendered", "source"] as const).map((m) => (
                  <button
                    key={m}
                    className={`inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-[13px] font-medium ${mode === m ? "bg-white text-stone-900 shadow-xs" : "text-stone-500 hover:text-stone-900"}`}
                    onClick={() => setMode(m)}
                    aria-pressed={mode === m}
                  >
                    {m === "rendered" ? <EyeIcon className="h-3.5 w-3.5" /> : <CodeIcon className="h-3.5 w-3.5" />}
                    {m === "rendered" ? (isHtml ? "Page" : "Rendered") : "Source"}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button className="btn" onClick={() => setDialog("history")} title="Version history">
            <HistoryIcon /> <L>History</L>
          </button>
          <a className="btn" href={rawUrl(path, version, true)} title="Download">
            <DownloadIcon /> <L>Download</L>
          </a>
          {info.access === "owner" && (
            <button className="btn" onClick={() => setDialog("share")} title="Share">
              <ShareIcon /> <L>Share</L>
            </button>
          )}
          <Menu items={more} />
        </div>
      </div>
      {old && (
        <Alert tone="warning" className="mb-3">
          Viewing v{version}. The current version is v{node.version}.{" "}
          <button className="font-medium underline" onClick={() => setVersion(undefined)}>
            Back to current
          </button>
        </Alert>
      )}
      {error && <Alert className="mb-3">{error}</Alert>}
      <div className="flex min-h-0 flex-1 flex-col">
        {!data ? (
          error ? null : (
            <div className="card flex flex-col gap-3 p-6">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          )
        ) : editing ? (
          <textarea
            className="card min-h-[60vh] w-full flex-1 resize-y p-4 font-mono text-[13px] leading-6 outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-100"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                e.preventDefault();
                save();
              }
            }}
            spellCheck={false}
            autoFocus
            aria-label="File content"
          />
        ) : node.fileKind === "image" ? (
          <div className="flex flex-col gap-4">
            <div className="card flex justify-center bg-[repeating-conic-gradient(#f5f5f4_0_25%,#fff_0_50%)] bg-[length:16px_16px] p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={rawUrl(path, version)} alt={node.name} className="max-h-[70vh] max-w-full rounded object-contain" />
            </div>
            <TextBlock title="Description (generated)" text={data.text} />
          </div>
        ) : node.fileKind === "pdf" ? (
          <div className="flex flex-col gap-4">
            <object data={rawUrl(path, version)} type="application/pdf" className="card h-[75vh] w-full overflow-hidden">
              <a href={rawUrl(path, version)}>Open PDF</a>
            </object>
            <TextBlock title="Extracted text" text={data.text} />
          </div>
        ) : node.fileKind === "sqlite" ? (
          <SqliteView path={path} summary={data.text} />
        ) : isHtml && mode === "rendered" && !old ? (
          <PageFrame path={path} />
        ) : isMd && mode === "rendered" ? (
          <article className="card px-5 py-6 sm:px-10 sm:py-8">
            <div className="prose-cw max-w-3xl">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{data.text ?? ""}</ReactMarkdown>
            </div>
          </article>
        ) : (
          <div className="card overflow-auto">
            <pre className="py-3 font-mono text-[13px] leading-6">
              {(data.text ?? "").split("\n").map((l, i) => (
                <div key={i} className="flex hover:bg-stone-50">
                  <span className="sticky left-0 w-12 shrink-0 bg-white pr-4 text-right text-stone-300 select-none">{i + 1}</span>
                  <span className="pr-4 break-all whitespace-pre-wrap text-stone-800">{l}</span>
                </div>
              ))}
            </pre>
          </div>
        )}
      </div>
      {dialog === "share" && <ShareDialog path={path} onClose={() => setDialog(null)} />}
      {dialog === "history" && <HistoryDialog path={path} onPick={setVersion} onClose={() => setDialog(null)} />}
      {dialog === "rename" && (
        <PromptDialog
          title="Rename or move"
          submitLabel="Move"
          fields={[{ name: "to", label: "New path", initial: path }]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            await api.send("POST", "/fs/move", { from: path, to: v.to });
            onChanged();
            router.push(`/f${v.to}`);
          }}
        />
      )}
      {dialog === "purpose" && (
        <PromptDialog
          title="Purpose"
          submitLabel="Save"
          fields={[{ name: "purpose", label: "One line saying what this is for", initial: node.purpose }]}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            await api.send("POST", "/fs/purpose", { path, purpose: v.purpose });
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function TextBlock({ title, text }: { title: string; text: string | null }) {
  return (
    <div>
      <div className="label mb-1.5">{title}</div>
      {text !== null ? (
        <pre className="card max-h-80 overflow-auto p-4 text-[13px] leading-6 whitespace-pre-wrap text-stone-700">{text}</pre>
      ) : (
        <Alert tone="info">Not extracted yet. Extraction runs in the background; reload in a moment.</Alert>
      )}
    </div>
  );
}
